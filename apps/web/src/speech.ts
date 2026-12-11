import { Result } from "better-result";
import { createStore } from "zustand/vanilla";
import { playPcmStream } from "./speech-pcm";

export const speechFormats = ["mp3", "wav", "opus", "aac", "flac", "pcm"] as const;
export type SpeechFormat = (typeof speechFormats)[number];

export type SpeechConfig = {
  endpoint: string;
  token: string;
  model: string;
  voice: string;
  speed: string;
  format: SpeechFormat;
  instructions: string;
};

export const speechDefaults = {
  model: "",
  voice: "alloy",
  speed: "1",
  format: "mp3",
  instructions: "",
} satisfies Omit<SpeechConfig, "endpoint" | "token">;

export type SpeechPlayback = { messageId: string } & (
  | { phase: "loading" | "playing" | "ready"; error?: never }
  | { phase: "error"; error: string }
);

const inputLimit = 4_096;
const audioTypes: Record<Exclude<SpeechFormat, "pcm">, string> = {
  mp3: "audio/mpeg",
  wav: "audio/wav",
  opus: "audio/ogg",
  aac: "audio/aac",
  flac: "audio/flac",
};

export function validateSpeechEndpoint(value: string, token = ""): string | undefined {
  const parsed = Result.try({ try: () => new URL(value), catch: () => "Invalid URL" });
  if (parsed.isErr()) return "Enter a full HTTP(S) speech URL.";
  const url = parsed.value;
  if (
    !["http:", "https:"].includes(url.protocol) ||
    url.username ||
    url.password ||
    url.hash ||
    url.search
  )
    return "Use an HTTP(S) URL without credentials, query, or fragment.";
  const loopback = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
  if (token.trim() && url.protocol === "http:" && !loopback)
    return "Service API keys require HTTPS outside localhost, 127.0.0.1, or [::1].";
  return undefined;
}

function speechSpeed(value: string) {
  return Number(value.trim() || speechDefaults.speed);
}

export function validateSpeechConfig(config: SpeechConfig): string | undefined {
  const invalidUrl = validateSpeechEndpoint(config.endpoint, config.token);
  if (invalidUrl) return invalidUrl;
  if (!config.model.trim()) return "Enter a speech model supported by your service.";
  if (!config.voice.trim()) return "Enter a voice supported by your service.";
  const speed = speechSpeed(config.speed);
  if (!(speed >= 0.25 && speed <= 4)) return "Enter a speech speed between 0.25 and 4.";
  if (!speechFormats.includes(config.format)) return "Choose a supported audio format.";
  if (config.instructions.trim().length > inputLimit)
    return "Speech instructions must be 4,096 characters or fewer.";
  return undefined;
}

function resolveSpeechEndpoint(endpoint: string) {
  const url = new URL(endpoint);
  if (url.pathname === "/v1" || url.pathname === "/v1/") url.pathname = "/v1/audio/speech";
  return url.href;
}

function lastBoundary(text: string, pattern: RegExp) {
  let end = 0;
  for (const match of text.matchAll(pattern)) end = match.index + match[0].length;
  return end;
}

function* speechChunks(text: string): Generator<string, void> {
  for (let offset = 0; offset < text.length; ) {
    const limit = offset + inputLimit;
    let end = Math.min(limit, text.length);
    if (limit < text.length) {
      const window = text.slice(offset, limit);
      const sentence = lastBoundary(window, /(?:[。！？]+|[.!?]+(?=\s)|\n+)/gu);
      const word = lastBoundary(window, /\s+/gu);
      if (sentence >= inputLimit / 2) end = offset + sentence;
      else if (word >= inputLimit / 2) end = offset + word;
      else if ((text.codePointAt(limit - 1) ?? 0) > 0xffff) end = limit - 1;
    }
    const input = text.slice(offset, end).trim();
    offset = end;
    if (input) yield input;
  }
}

type SpeechFetch = (url: string, init: RequestInit) => Promise<Response>;

async function requestSpeech(
  fetchSpeech: SpeechFetch,
  input: string,
  config: SpeechConfig,
  signal: AbortSignal,
): Promise<Result<Response, string>> {
  const token = config.token.trim();
  const speed = speechSpeed(config.speed);
  const instructions = config.instructions.trim();
  const response = await Result.tryPromise({
    try: () =>
      fetchSpeech(config.endpoint, {
        method: "POST",
        credentials: "omit",
        redirect: "error",
        referrerPolicy: "no-referrer",
        cache: "no-store",
        signal,
        headers: {
          "Content-Type": "application/json",
          ...(token ? { Authorization: "Bearer " + token } : {}),
        },
        body: JSON.stringify({
          input,
          model: config.model.trim(),
          voice: config.voice.trim(),
          response_format: config.format,
          speed: speed === 1 ? undefined : speed,
          instructions: instructions || undefined,
        }),
      }),
    catch: () => "Speech generation failed. Check the service URL, CORS, and network permissions.",
  });
  if (response.isErr()) return response;
  if (!response.value.ok)
    return Result.err(
      "Speech generation failed (HTTP " +
        response.value.status +
        "). Check the API key and service settings.",
    );

  const type = audioContentType(response.value);
  const genericType = !type || type === "application/octet-stream";
  if (config.format === "pcm") {
    if (!genericType && type !== "audio/pcm")
      return Result.err("The speech service did not return PCM audio.");
    return response;
  }
  if (!genericType && !type.startsWith("audio/") && type !== "application/ogg")
    return Result.err("The speech service did not return audio.");
  return response;
}

function audioContentType(response: Response) {
  return response.headers.get("Content-Type")?.split(";")[0]?.trim().toLowerCase();
}

async function readAudioFile(response: Response, format: Exclude<SpeechFormat, "pcm">) {
  const blob = await Result.tryPromise({
    try: () => response.blob(),
    catch: () => "The speech service returned unreadable audio.",
  });
  if (blob.isErr()) return blob;
  if (!blob.value.size) return Result.err("The speech service returned empty audio.");
  const type = audioContentType(response);
  return Result.ok(
    !type || type === "application/octet-stream"
      ? blob.value.slice(0, blob.value.size, audioTypes[format])
      : blob.value,
  );
}

type FileAudio = {
  kind: "file";
  element: HTMLAudioElement;
  format: Exclude<SpeechFormat, "pcm">;
  url?: string;
};
type PcmAudio = { kind: "pcm"; context: AudioContext };

type Playback = {
  messageId: string;
  config: SpeechConfig;
  controller: AbortController;
  audio: FileAudio | PcmAudio;
  chunks: Generator<string, void>;
};

const playbackError = "Audio could not be played. Check the format supported by your browser.";

export function createSpeechPlayer(fetchSpeech: SpeechFetch = (url, init) => fetch(url, init)) {
  const { getState, getInitialState, setState, subscribe } = createStore<
    SpeechPlayback | undefined
  >(() => undefined);
  let active: Playback | undefined;

  function releaseUrl(audio: FileAudio) {
    if (!audio.url) return;
    URL.revokeObjectURL(audio.url);
    audio.url = undefined;
  }

  function release() {
    const current = active;
    active = undefined;
    if (!current) return;
    current.controller.abort();
    const { audio } = current;
    if (audio.kind === "pcm") {
      audio.context.onstatechange = null;
      void Result.tryPromise({ try: () => audio.context.close(), catch: () => undefined });
      return;
    }
    audio.element.onended = null;
    audio.element.onerror = null;
    audio.element.pause();
    audio.element.removeAttribute("src");
    audio.element.load();
    releaseUrl(audio);
  }

  function stop() {
    release();
    setState(undefined, true);
  }

  function fail(messageId: string, error: string) {
    release();
    setState({ messageId, phase: "error", error }, true);
  }

  async function play(current: Playback, audio: FileAudio) {
    const url = audio.url;
    const played = await Result.tryPromise({
      try: () => audio.element.play(),
      catch: (cause) =>
        cause instanceof DOMException && cause.name === "NotAllowedError" ? "blocked" : "failed",
    });
    if (active !== current || audio.url !== url) return;
    if (played.isErr()) {
      if (played.error === "blocked") {
        setState({ messageId: current.messageId, phase: "ready" }, true);
        return;
      }
      fail(current.messageId, playbackError);
      return;
    }
    setState({ messageId: current.messageId, phase: "playing" }, true);
  }

  function updatePcmPhase(current: Playback, context: AudioContext) {
    if (active !== current) return;
    const phase = context.state === "running" ? "playing" : "ready";
    if (getState()?.phase !== phase) setState({ messageId: current.messageId, phase }, true);
  }

  async function resumePcm(current: Playback, context: AudioContext) {
    if (context.state === "running") return;
    const resumed = await Result.tryPromise({
      try: () => context.resume(),
      catch: (cause) =>
        cause instanceof DOMException && cause.name === "NotAllowedError" ? "blocked" : "failed",
    });
    const error = resumed.match({ ok: () => undefined, err: (value) => value });
    if (active === current && error === "failed") {
      fail(current.messageId, playbackError);
    }
  }

  async function playPcm(current: Playback, context: AudioContext, response: Response) {
    const { body } = response;
    if (!body) {
      fail(current.messageId, "The speech service returned empty audio.");
      return;
    }
    const started = () => {
      if (active !== current) return;
      context.onstatechange = () => updatePcmPhase(current, context);
      updatePcmPhase(current, context);
    };
    const played = await playPcmStream(context, body, current.controller.signal, started);
    if (active !== current) return;
    context.onstatechange = null;
    const error = played.match({ ok: () => undefined, err: (value) => value });
    if (error) {
      fail(current.messageId, error);
      return;
    }
    await advance(current);
  }

  async function playFile(current: Playback, audio: FileAudio, response: Response) {
    const blob = await readAudioFile(response, audio.format);
    if (active !== current) return;
    if (blob.isErr()) {
      fail(current.messageId, blob.error);
      return;
    }

    const url = URL.createObjectURL(blob.value);
    audio.url = url;
    audio.element.onended = () => {
      if (active !== current || audio.url !== url) return;
      audio.element.onended = null;
      audio.element.onerror = null;
      releaseUrl(audio);
      void advance(current);
    };
    audio.element.onerror = () => {
      if (active === current && audio.url === url) fail(current.messageId, playbackError);
    };
    audio.element.src = url;
    await play(current, audio);
  }

  async function advance(current: Playback) {
    const next = current.chunks.next();
    if (next.done) {
      stop();
      return;
    }
    setState({ messageId: current.messageId, phase: "loading" }, true);
    const response = await requestSpeech(
      fetchSpeech,
      next.value,
      current.config,
      current.controller.signal,
    );
    if (active !== current) return;
    if (response.isErr()) {
      fail(current.messageId, response.error);
      return;
    }
    if (current.audio.kind === "pcm") {
      void playPcm(current, current.audio.context, response.value);
      return;
    }
    await playFile(current, current.audio, response.value);
  }

  async function toggle(messageId: string, text: string, config: SpeechConfig) {
    if (active?.messageId === messageId) {
      if (getState()?.phase === "ready") {
        const current = active;
        if (current.audio.kind === "pcm") {
          await resumePcm(current, current.audio.context);
          return;
        }
        setState({ messageId, phase: "loading" }, true);
        await play(current, current.audio);
        return;
      }
      stop();
      return;
    }

    release();
    const validationError = validateSpeechConfig(config);
    if (validationError) {
      fail(messageId, validationError);
      return;
    }
    const audio = Result.try<FileAudio | PcmAudio, string>({
      try: () =>
        config.format === "pcm"
          ? { kind: "pcm", context: new AudioContext() }
          : { kind: "file", element: new Audio(), format: config.format },
      catch: () => "This browser does not support audio playback.",
    });
    if (audio.isErr()) {
      fail(messageId, audio.error);
      return;
    }

    const current: Playback = {
      messageId,
      config: { ...config, endpoint: resolveSpeechEndpoint(config.endpoint) },
      controller: new AbortController(),
      audio: audio.value,
      chunks: speechChunks(text),
    };
    active = current;
    if (current.audio.kind === "pcm") void resumePcm(current, current.audio.context);
    await advance(current);
  }

  return { getState, getInitialState, subscribe, toggle, stop };
}
