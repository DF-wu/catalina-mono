import { createRequire } from "node:module";
import type { ServerToolFailure, ServerToolResult } from "@stanley2058/lilac-plugin-runtime";
import { Result } from "better-result";
import type { CoreToolPluginRuntime } from "../../../../apps/core/src/plugins/types";
import type { CoreConfig, ResolvedTranscriptionModel } from "../../../../packages/utils";
import { httpFailure, speechTimeoutMs, transportFailure } from "./provider";

export type SpeechRuntime = Pick<CoreToolPluginRuntime, "config" | "getConfig">;

const unavailable: ServerToolFailure = {
  kind: "unavailable",
  code: "speech_core_asr_unavailable",
  message: "Core transcription is unavailable. Check voice.transcription and its provider.",
  retryable: false,
};

export function readCoreConfig(runtime: SpeechRuntime) {
  return Result.tryPromise({
    try: async () => (await runtime.getConfig?.()) ?? runtime.config,
    catch: () => unavailable,
  });
}

// Resolve from the running Core entrypoint so the bundle shares Core's SDK and provider state.
const host = createRequire(Bun.main);

type Transcribe = (options: {
  model: ResolvedTranscriptionModel["model"];
  audio: Uint8Array;
  providerOptions: ResolvedTranscriptionModel["providerOptions"];
  maxRetries: number;
  abortSignal: AbortSignal;
}) => Promise<{ text: string }>;

export async function transcribeWithCore(
  runtime: SpeechRuntime,
  file: File,
  hints: { language?: string; prompt?: string },
  caller?: AbortSignal,
): Promise<ServerToolResult<{ text: string }>> {
  const timeout = AbortSignal.timeout(speechTimeoutMs);
  const signal = caller ? AbortSignal.any([caller, timeout]) : timeout;
  const loaded = await Result.tryPromise({
    try: async () => {
      const utils: typeof import("../../../../packages/utils") = await import(
        host.resolve("@stanley2058/lilac-utils")
      );
      const sdk: { transcribe: Transcribe } = await import(host.resolve("ai"));
      return { utils, sdk };
    },
    catch: () => unavailable,
  });
  if (loaded.isErr()) return Result.err(loaded.error);
  const { utils, sdk } = loaded.value;
  const settings = await readCoreConfig(runtime);
  if (settings.isErr()) return Result.err(settings.error);
  const config = settings.value;
  if (!config?.voice?.transcription.model) return Result.err(unavailable);
  const resolved = await Result.tryPromise({
    try: async () => utils.resolveTranscriptionModelResult(withHints(config, hints)),
    catch: () => unavailable,
  });
  if (resolved.isErr()) return Result.err(resolved.error);
  const model = resolved.value.unwrapOr(null);
  if (!model || missingNamedServerKey(config, model.spec)) return Result.err(unavailable);
  if (signal.aborted) return Result.err(transportFailure(caller, timeout));
  const result = await Result.tryPromise({
    try: async () =>
      sdk.transcribe({
        model: model.model,
        audio: new Uint8Array(await file.arrayBuffer()),
        providerOptions: model.providerOptions,
        maxRetries: 1,
        abortSignal: signal,
      }),
    catch: (cause) => {
      if (signal.aborted) return transportFailure(caller, timeout);
      const status = utils.extractAiErrorLogDetails(cause)?.statusCode;
      return status ? httpFailure(status) : transportFailure(caller, timeout);
    },
  });
  if (signal.aborted) return Result.err(transportFailure(caller, timeout));
  return result.map(({ text }) => ({ text: text.trim().slice(0, 50_000) }));
}

function missingNamedServerKey(config: CoreConfig, spec: string): boolean {
  const name = /^openai-compatible\/([^/]+)\//u.exec(spec)?.[1];
  const servers = config.models.providers?.openaiCompatible;
  if (!name || !servers || !Object.hasOwn(servers, name)) return false;
  const variable = servers[name]?.apiKeyEnv;
  // Core allows keyless servers. A named credential on this tool must be present before upload.
  return variable ? !process.env[variable]?.trim() : false;
}

function withHints(
  config: CoreConfig,
  { language, prompt }: { language?: string; prompt?: string },
) {
  if (!config.voice || (!language && !prompt)) return config;
  const transcription = { ...config.voice.transcription };
  if (language) transcription.language = language;
  if (prompt) transcription.prompt = prompt;
  return { ...config, voice: { ...config.voice, transcription } };
}
