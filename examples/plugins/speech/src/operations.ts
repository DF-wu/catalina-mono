import { randomUUID } from "node:crypto";
import { constants } from "node:fs";
import { link, mkdtempDisposable, open, unlink } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import type {
  ServerToolCallOptions,
  ServerToolFailure,
  ServerToolResult,
} from "@stanley2058/lilac-plugin-runtime";
import { Result } from "better-result";
import { z } from "zod";
import { audioFiles, audioUpload, matchesSpeechFormat, speechFormats } from "./audio-formats";
import { transcribeWithCore, type SpeechRuntime } from "./core-asr";
import { requestFishSpeech } from "./fish";
import {
  fishVoices,
  requestSpeech,
  speechVoice,
  type SpeechConfig,
  type SpeechService,
} from "./provider";
import { decodeSpeechEvents } from "./speech-events";

export const transcribeInput = z.strictObject({
  path: z.string().min(1).describe("File path on the Core host"),
  language: z.string().trim().min(1).max(64).optional().describe("Language hint, e.g. zh"),
  prompt: z
    .string()
    .trim()
    .min(1)
    .max(2000)
    .optional()
    .describe("Transcription hint sent to the ASR provider"),
});
const speechText = z.string().trim().min(1).max(4096);
export const synthesizeInput = z
  .strictObject({
    text: speechText.optional().describe("Text to speak, alias for input"),
    input: z
      .string()
      .max(4096)
      .refine((value) => value.trim().length > 0, "Supply nonblank speech input.")
      .optional()
      .describe("Text to speak verbatim. Use --stdin for JSON input."),
    voice: speechVoice.optional().describe("Voice name or custom voice ID object"),
    format: z.enum(speechFormats).optional().describe("Alias for response_format"),
    response_format: z.enum(speechFormats).optional().describe("Output encoding (default: mp3)"),
    model: z.string().trim().min(1).optional().describe("Must match the configured model"),
    instructions: speechText.optional(),
    speed: z.number().min(0.25).max(4).optional(),
    stream_format: z.enum(["audio", "sse"]).optional(),
    authorize_external: z
      .boolean()
      .optional()
      .describe("Confirm authorization to send this text to Fish"),
    confirm_free_terms: z.boolean().optional().describe("Confirm the current Fish free terms"),
  })
  .refine(({ input, text }) => !!(input ?? text) && !(input && text && input.trim() !== text), {
    message: "Supply input or text. If both are supplied, they must match.",
    path: ["input"],
  })
  .refine(
    ({ response_format, format }) => !response_format || !format || response_format === format,
    {
      message: "response_format and format must match when both are supplied.",
      path: ["response_format"],
    },
  );

const maxInputBytes = 25 * 1024 * 1024;
const transcript = z.object({ text: z.string() });

function failure(
  kind: ServerToolFailure["kind"],
  code: string,
  message: string,
): ServerToolFailure {
  return { kind, code, message, retryable: false };
}
const cancelled = failure("cancelled", "speech_cancelled", "Speech request cancelled.");
const invalidFile = failure(
  "usage",
  "speech_input_file",
  "Provide a readable, nonempty, regular audio file of at most 25 MiB.",
);
const invalidTranscript = failure(
  "unavailable",
  "speech_invalid_transcript",
  "The speech service returned an invalid transcript.",
);
const writeFailed = failure(
  "unavailable",
  "speech_write_failed",
  "Could not save synthesized audio in the working directory.",
);

function requestDirectory(options?: ServerToolCallOptions): ServerToolResult<string> {
  if (options?.context?.safetyMode === "restricted")
    return Result.err(
      failure("denied", "speech_restricted", "Speech tools require a trusted request."),
    );
  if (options?.signal?.aborted) return Result.err(cancelled);
  return Result.ok(options?.context?.cwd ?? process.cwd());
}

async function readAudio(path: string, signal?: AbortSignal): Promise<ServerToolResult<File>> {
  const captured = await Result.tryPromise({
    try: async (): Promise<ServerToolResult<File>> => {
      // Nonblocking open lets fstat reject FIFOs even when no writer is present.
      await using file = await open(
        path,
        constants.O_RDONLY | constants.O_NONBLOCK | constants.O_NOCTTY,
      );
      const stat = await file.stat();
      if (!stat.isFile() || stat.size < 1 || stat.size > maxInputBytes)
        return Result.err(invalidFile);
      // The extra byte detects growth after fstat without reading an unbounded file.
      const bytes = new Uint8Array(stat.size + 1);
      let offset = 0;
      while (offset < bytes.length) {
        if (signal?.aborted) return Result.err(cancelled);
        const { bytesRead } = await file.read(bytes, offset, bytes.length - offset, offset);
        if (!bytesRead) break;
        offset += bytesRead;
      }
      if (signal?.aborted) return Result.err(cancelled);
      if (offset !== stat.size) return Result.err(invalidFile);
      const upload = audioUpload(path, bytes.subarray(0, offset));
      if (!upload)
        return Result.err(
          failure(
            "usage",
            "speech_input_format",
            "Provide an audio file with a recognizable format.",
          ),
        );
      return Result.ok(upload);
    },
    catch: () => invalidFile,
  });
  return captured.andThen((result) => result);
}

export function transcribe(
  input: z.infer<typeof transcribeInput>,
  service: SpeechService | SpeechRuntime,
  options?: ServerToolCallOptions,
): Promise<ServerToolResult<{ text: string }>> {
  return Result.gen(async function* () {
    const cwd = yield* requestDirectory(options);
    if (
      !input.path.trim() ||
      input.path.includes("\0") ||
      /^[a-z][a-z\d+.-]*:\/\//iu.test(input.path)
    )
      return Result.err(
        failure(
          "usage",
          "speech_local_path",
          "Provide a local audio path. Use resource.materialize for a resource URI.",
        ),
      );
    const file = yield* Result.await(readAudio(resolve(cwd, input.path), options?.signal));
    if (!("baseUrl" in service))
      return await transcribeWithCore(service, file, input, options?.signal);
    const form = new FormData();
    form.set("file", file);
    form.set("model", service.model);
    form.set("response_format", "json");
    if (input.language) form.set("language", input.language);
    if (input.prompt) form.set("prompt", input.prompt);
    const response = yield* Result.await(
      requestSpeech(service, "transcriptions", form, options?.signal),
    );
    const decoded = yield* Result.try({
      try: (): unknown =>
        JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(response.bytes)),
      catch: () => invalidTranscript,
    });
    const parsed = transcript.safeParse(decoded);
    if (!parsed.success) return Result.err(invalidTranscript);
    return Result.ok(parsed.data);
  });
}

async function writeAudio(
  path: string,
  bytes: Uint8Array,
  signal?: AbortSignal,
): Promise<ServerToolResult<void>> {
  if (signal?.aborted) return Result.err(cancelled);
  let published = false;
  const written = await Result.tryPromise({
    try: async () => {
      await using directory = await mkdtempDisposable(join(dirname(path), ".speech-"));
      const staged = join(directory.path, "audio");
      await writeStagedAudio(staged, bytes, signal);
      if (signal?.aborted) return;
      // Publish the complete file atomically and require the destination to be new.
      await link(staged, path);
      published = true;
    },
    catch: () => writeFailed,
  });
  if (written.isOk() && !signal?.aborted) return Result.ok(undefined);
  const failure = signal?.aborted ? cancelled : writeFailed;
  if (!published) return Result.err(failure);
  const removed = await Result.tryPromise({ try: () => unlink(path), catch: () => writeFailed });
  if (removed.isErr()) return Result.err(removed.error);
  return Result.err(failure);
}

async function writeStagedAudio(path: string, bytes: Uint8Array, signal?: AbortSignal) {
  await using file = await open(path, "wx", 0o600);
  await file.writeFile(bytes, { signal });
}

export function synthesize(
  input: z.infer<typeof synthesizeInput>,
  service: NonNullable<SpeechConfig["tts"]>,
  options?: ServerToolCallOptions,
): Promise<ServerToolResult<{ path: string; mimeType: string; bytes: number }>> {
  return Result.gen(async function* () {
    const cwd = yield* requestDirectory(options);
    const text = input.input ?? input.text;
    if (!text?.trim())
      return Result.err(failure("usage", "speech_text_required", "Supply input or text."));
    if (input.model !== undefined && input.model !== service.model)
      return Result.err(
        failure("usage", "speech_model_mismatch", "Use the configured speech synthesis model."),
      );
    const requestedFormat = input.response_format ?? input.format;
    const format = requestedFormat ?? "mp3";
    const response = yield* Result.await(
      "provider" in service
        ? synthesizeWithFish(input, text, requestedFormat, service, options)
        : synthesizeWithEndpoint(input, text, format, service, options?.signal),
    );
    if (!matchesSpeechFormat(response.bytes, response.contentType, format))
      return Result.err(
        failure(
          "unavailable",
          "speech_invalid_audio",
          "The speech service did not return audio in the requested format.",
        ),
      );
    const file = audioFiles[format];
    const path = resolve(cwd, `speech-${randomUUID()}.${file.ext}`);
    yield* Result.await(writeAudio(path, response.bytes, options?.signal));
    return Result.ok({ path, mimeType: file.mime, bytes: response.bytes.byteLength });
  });
}

type SynthesisInput = z.infer<typeof synthesizeInput>;
type SynthesisService = NonNullable<SpeechConfig["tts"]>;
type SpeechFormat = (typeof speechFormats)[number];

async function synthesizeWithFish(
  input: SynthesisInput,
  text: string,
  format: SpeechFormat | undefined,
  service: Extract<SynthesisService, { provider: "fish" }>,
  options?: ServerToolCallOptions,
) {
  const context = options?.context;
  const primaryRequest =
    context?.serverOwnedRequest === true &&
    context.controlPolicy?.kind === "primary" &&
    context.subagentProfile === undefined;
  if (context?.safetyMode !== "trusted" || !(context.operator === true || primaryRequest))
    return Result.err(
      failure(
        "denied",
        "speech_fish_authorization",
        "Fish requires a trusted primary request or operator call.",
      ),
    );
  if (input.authorize_external !== true || input.confirm_free_terms !== true)
    return Result.err(
      failure(
        "denied",
        "speech_fish_authorization",
        "Authorize sending this text to Fish and confirm the current free terms.",
      ),
    );
  const voice = fishVoices.safeParse(input.voice ?? service.voice);
  if (
    !voice.success ||
    format !== "wav" ||
    input.stream_format === "sse" ||
    input.instructions !== undefined ||
    input.speed !== undefined
  )
    return Result.err(
      failure(
        "usage",
        "speech_fish_options",
        "Fish requires explicit WAV and a supported voice. Omit instructions, speed and SSE.",
      ),
    );
  return requestFishSpeech(text, voice.data, options?.signal);
}

async function synthesizeWithEndpoint(
  input: SynthesisInput,
  text: string,
  format: SpeechFormat,
  service: Extract<SynthesisService, SpeechService>,
  signal?: AbortSignal,
) {
  const body = JSON.stringify({
    model: service.model,
    input: text,
    voice: input.voice ?? service.voice,
    response_format: format,
    instructions: input.instructions,
    speed: input.speed,
    stream_format: input.stream_format,
  });
  const sse = input.stream_format === "sse";
  const response = await requestSpeech(service, "speech", body, signal, sse);
  return sse ? response.andThen(decodeSpeechEvents) : response;
}
