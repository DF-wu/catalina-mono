import type { ServerToolFailure, ServerToolResult } from "@stanley2058/lilac-plugin-runtime";
import { Result } from "better-result";
import { z } from "zod";

function isBaseUrl(value: string): boolean {
  const url = URL.parse(value);
  return (
    !!url &&
    /^https?:\/\//iu.test(value) &&
    !/[?#\\\s]/u.test(value) &&
    !url.username &&
    !url.password
  );
}

const serviceSchema = z.strictObject({
  baseUrl: z
    .string()
    .trim()
    .refine(isBaseUrl, "Use an HTTP(S) API base URL without credentials, query or fragment."),
  model: z.string().trim().min(1),
  apiKeyEnv: z
    .string()
    .regex(/^[A-Za-z_][A-Za-z0-9_]*$/u)
    .optional(),
});

export const speechVoice = z.union([
  z.string().trim().min(1),
  z.strictObject({ id: z.string().trim().min(1).max(256) }),
]);
export const fishVoices = z.enum(["natsume", "kanna"]);

export const speechConfigSchema = z.strictObject({
  asr: serviceSchema.optional(),
  tts: z
    .union([
      serviceSchema.extend({ voice: speechVoice }),
      z.strictObject({
        provider: z.literal("fish"),
        model: z.literal("s3-pro-free"),
        voice: fishVoices,
      }),
    ])
    .optional(),
});

export type SpeechConfig = z.infer<typeof speechConfigSchema>;
export type SpeechService = z.infer<typeof serviceSchema>;
type Route = "transcriptions" | "speech";
export type SpeechResponse = { bytes: Uint8Array<ArrayBuffer>; contentType: string };

export const maxSpeechBytes = 25 * 1024 * 1024;
export const speechTimeoutMs = 120_000;
const responseLimits: Record<Route, number> = {
  transcriptions: 1024 * 1024,
  speech: maxSpeechBytes,
};

export function transportFailure(
  caller: AbortSignal | undefined,
  deadline: AbortSignal,
): ServerToolFailure {
  if (caller?.aborted)
    return {
      kind: "cancelled",
      code: "speech_cancelled",
      message: "Speech request cancelled.",
      retryable: false,
    };
  if (deadline.aborted)
    return {
      kind: "timeout",
      code: "speech_timeout",
      message: "Speech service timed out.",
      retryable: true,
    };
  return {
    kind: "unavailable",
    code: "speech_connection",
    message: "Could not communicate with the speech service.",
    retryable: true,
  };
}

export function httpFailure(status: number): ServerToolFailure {
  return {
    kind: "unavailable",
    code: "speech_http_error",
    message: `Speech service returned HTTP ${status}.`,
    retryable: status === 408 || status === 429 || status >= 500,
  };
}

function tooLarge(limit: number): ServerToolFailure {
  return {
    kind: "unavailable",
    code: "speech_response_too_large",
    message: `Speech service response exceeds ${limit} bytes.`,
    retryable: false,
  };
}

export async function requestSpeech(
  service: SpeechService,
  route: Route,
  body: FormData | string,
  caller?: AbortSignal,
  sse = false,
): Promise<ServerToolResult<SpeechResponse>> {
  const deadline = AbortSignal.timeout(speechTimeoutMs);
  if (caller?.aborted) return Result.err(transportFailure(caller, deadline));
  const headers: Record<string, string> = {};
  if (typeof body === "string") headers["Content-Type"] = "application/json";
  if (sse) headers.Accept = "text/event-stream";
  if (service.apiKeyEnv) {
    const key = process.env[service.apiKeyEnv]?.trim();
    if (!key)
      return Result.err({
        kind: "unavailable",
        code: "speech_missing_key",
        message: "The configured speech service key is unavailable.",
        retryable: false,
      });
    headers.Authorization = `Bearer ${key}`;
  }

  const endpoint = service.baseUrl.replace(/\/+$/u, "") + "/audio/" + route;
  const controller = new AbortController();
  const signals = [deadline, controller.signal];
  if (caller) signals.push(caller);
  const signal = AbortSignal.any(signals);
  // End the body on every exit, including an HTTP error or an oversized chunked response.
  using _request = { [Symbol.dispose]: () => controller.abort() };
  const response = await Result.tryPromise({
    try: () => fetch(endpoint, { method: "POST", headers, body, signal, redirect: "manual" }),
    catch: () => transportFailure(caller, deadline),
  });
  if (response.isErr()) return Result.err(response.error);
  const reply = response.value;
  if (!reply.ok || reply.status === 206) return Result.err(httpFailure(reply.status));
  const limit = sse ? 2 * maxSpeechBytes : responseLimits[route];
  if (Number(reply.headers.get("content-length")) > limit) return Result.err(tooLarge(limit));
  if (!reply.body)
    return Result.err({
      kind: "unavailable",
      code: "speech_empty_response",
      message: "Speech service returned no body.",
      retryable: false,
    });

  const reader = reply.body.getReader();
  using _lock = { [Symbol.dispose]: () => reader.releaseLock() };
  const chunks: Uint8Array[] = [];
  let total = 0;
  while (true) {
    const chunk = await Result.tryPromise({
      try: () => reader.read(),
      catch: () => transportFailure(caller, deadline),
    });
    if (chunk.isErr()) return Result.err(chunk.error);
    if (signal.aborted) return Result.err(transportFailure(caller, deadline));
    if (chunk.value.done) break;
    total += chunk.value.value.byteLength;
    if (total > limit) return Result.err(tooLarge(limit));
    chunks.push(chunk.value.value);
  }
  return Result.ok({
    bytes: Buffer.concat(chunks, total),
    contentType: reply.headers.get("content-type") ?? "",
  });
}
