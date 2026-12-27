import { createRequire } from "node:module";
import type { ServerToolFailure, ServerToolResult } from "@stanley2058/lilac-plugin-runtime";
import { Result } from "better-result";
import type { CoreToolPluginRuntime } from "../../../../apps/core/src/plugins/types";
import type { CoreConfig, ResolvedTranscriptionModel } from "../../../../packages/utils";
import { httpFailure, speechConfigSchema, speechTimeoutMs, transportFailure } from "./provider";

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
  // A retained generation must check override precedence in the same snapshot as voice.
  const speech = speechConfigSchema.safeParse(config.plugins?.config?.speech ?? {});
  if (!speech.success || speech.data.asr || config.plugins?.disabled?.includes("speech"))
    return Result.err(unavailable);
  const resolved = await Result.tryPromise({
    try: async () => {
      const route = utils.resolveTranscriptionModelResult(withHints(config, hints)).unwrapOr(null);
      if (!route) return undefined;
      const model = await transcriptionTransport(
        config,
        route,
        utils.env.providers.openaiCompatible,
      );
      if (!model) return undefined;
      return { model, providerOptions: route.providerOptions };
    },
    catch: () => unavailable,
  });
  const transcription = resolved.unwrapOr(undefined);
  if (!transcription) return Result.err(unavailable);
  if (signal.aborted) return Result.err(transportFailure(caller, timeout));
  const result = await Result.tryPromise({
    try: async () =>
      sdk.transcribe({
        ...transcription,
        audio: new Uint8Array(await file.arrayBuffer()),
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

// The SDK accepts fetch at client creation. Keep Core's resolved model ID and
// options and scope the redirect policy to this compatible client.
async function transcriptionTransport(
  config: CoreConfig,
  { spec, model }: ResolvedTranscriptionModel,
  fallback: { baseUrl?: string; apiKey?: string },
) {
  if (!spec.startsWith("openai-compatible/")) return model;
  if (typeof model === "string") return undefined;
  const name = /^openai-compatible\/([^/]+)\//u.exec(spec)?.[1];
  const servers = config.models.providers?.openaiCompatible;
  const server = name && servers && Object.hasOwn(servers, name) ? servers[name] : undefined;
  if (spec !== `openai-compatible/${server ? name + "/" : ""}${model.modelId}`) return undefined;
  const baseURL = server ? server.baseUrl : fallback.baseUrl;
  const variable = server?.apiKeyEnv;
  const apiKey = server ? variable && process.env[variable]?.trim() : fallback.apiKey;
  if (!baseURL || (variable && !apiKey)) return undefined;
  const fromUtils = createRequire(host.resolve("@stanley2058/lilac-utils"));
  const {
    createOpenAI,
  }: {
    createOpenAI(options: {
      baseURL: string;
      apiKey: string;
      fetch: (...args: Parameters<typeof fetch>) => Promise<Response>;
    }): { transcription(id: string): ResolvedTranscriptionModel["model"] };
  } = await import(fromUtils.resolve("@ai-sdk/openai"));
  return createOpenAI({
    baseURL,
    apiKey: apiKey ?? "",
    fetch: (url, init) => fetch(url, { ...init, redirect: "manual" }),
  }).transcription(model.modelId);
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
