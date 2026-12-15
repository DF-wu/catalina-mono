import { Result } from "better-result";
import { createStore } from "zustand/vanilla";
import { playPcmStream, type PcmStream } from "./speech-pcm";
import { pcmSampleRate } from "./speech-pcm-format";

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
const shortMessageLimit = 256;
const segmentTarget = 768;
const sentenceBoundary = /(?:[。！？]+[」』”’"）)]*|[.!?]+[」』”’"')]*(?=\s|\p{Script=Han})|\n+)/gu;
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

function sentenceEnd(text: string, first: boolean) {
  const start = text.search(/[\p{L}\p{N}]/u);
  if (start === -1) return 0;
  let end = 0;
  for (const match of text.matchAll(sentenceBoundary)) {
    if (match.index < start) continue;
    end = match.index + match[0].length;
    if (first) break;
  }
  return end;
}

function segmentLength(text: string, offset: number) {
  const remaining = text.length - offset;
  if (remaining <= shortMessageLimit) return remaining;
  const window = text.slice(offset, offset + inputLimit);
  const first = offset === 0 ? sentenceEnd(window, true) : 0;
  if (first) return first;
  if (remaining <= segmentTarget) return remaining;
  const sentence = sentenceEnd(window.slice(0, segmentTarget), false);
  if (sentence) return sentence;
  if (remaining <= inputLimit) return remaining;
  const laterSentence = sentenceEnd(window, false);
  if (laterSentence) return laterSentence;
  let word = 0;
  for (const match of window.matchAll(/\s+/gu)) word = match.index + match[0].length;
  if (word >= inputLimit / 2) return word;
  return (text.codePointAt(offset + inputLimit - 1) ?? 0) > 0xffff ? inputLimit - 1 : inputLimit;
}

function* speechChunks(text: string): Generator<string, void> {
  for (let offset = 0; offset < text.length; ) {
    const length = segmentLength(text, offset);
    const input = text.slice(offset, offset + length).trim();
    offset += length;
    if (input) yield input;
  }
}

type SpeechFetch = (url: string, init: RequestInit) => Promise<Response>;

function rejectSpeechResponse(response: Response, error: string) {
  // A failed prefetch shares its abort signal with the segment still playing.
  const { body } = response;
  if (body) void Result.tryPromise({ try: () => body.cancel(), catch: () => undefined });
  return Result.err(error);
}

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
          stream_format: config.format === "pcm" ? "audio" : undefined,
          speed: speed === 1 ? undefined : speed,
          instructions: instructions || undefined,
        }),
      }),
    catch: () => "Speech generation failed. Check the service URL, CORS, and network permissions.",
  });
  if (response.isErr()) return response;
  if (!response.value.ok)
    return rejectSpeechResponse(
      response.value,
      "Speech generation failed (HTTP " +
        response.value.status +
        "). Check the API key and service settings.",
    );

  return response;
}

function audioContentType(response: Response) {
  const type = response.headers.get("Content-Type")?.split(";")[0]?.trim().toLowerCase();
  return type === "application/octet-stream" ? undefined : type;
}

async function readAudioFile(
  response: Response,
  audio: FileAudio,
): Promise<Result<Segment, string>> {
  const type = audioContentType(response);
  if (type && !type.startsWith("audio/") && type !== "application/ogg")
    return rejectSpeechResponse(response, "The speech service did not return audio.");
  const blob = await Result.tryPromise({
    try: () => response.blob(),
    catch: () => "The speech service returned unreadable audio.",
  });
  if (blob.isErr()) return blob;
  if (!blob.value.size) return Result.err("The speech service returned empty audio.");
  return Result.ok({
    kind: "file",
    audio,
    blob: type ? blob.value : blob.value.slice(0, blob.value.size, audioTypes[audio.format]),
  });
}

type FileAudio = {
  kind: "file";
  element: HTMLAudioElement;
  format: Exclude<SpeechFormat, "pcm">;
  url?: string;
};
type PcmAudio = { kind: "pcm"; context: AudioContext };

type Segment = { kind: "file"; audio: FileAudio; blob: Blob } | ({ kind: "pcm" } & PcmStream);

type Playback = {
  messageId: string;
  config: SpeechConfig;
  controller: AbortController;
  audio: FileAudio | PcmAudio;
  chunks: Generator<string, void>;
  pending?: Promise<Result<Segment, string>>;
};

const playbackError = "Audio could not be played. Check the format supported by your browser.";

function playbackFailure(cause: unknown) {
  return cause instanceof DOMException && cause.name === "NotAllowedError" ? "blocked" : "failed";
}

function closePcmContext(context: AudioContext) {
  context.onstatechange = null;
  void Result.tryPromise({ try: () => context.close(), catch: () => undefined });
}

export function createSpeechPlayer(fetchSpeech: SpeechFetch = (url, init) => fetch(url, init)) {
  const { getState, getInitialState, setState, subscribe } = createStore<
    SpeechPlayback | undefined
  >(() => undefined);
  let active: Playback | undefined;

  async function prepare(current: Playback, input: string): Promise<Result<Segment, string>> {
    const { audio, config, controller } = current;
    const response = await requestSpeech(fetchSpeech, input, config, controller.signal);
    if (response.isErr()) return response;
    if (audio.kind === "file") return readAudioFile(response.value, audio);

    const { body, headers } = response.value;
    if (!body) return Result.err("The speech service returned empty audio.");
    const rate = pcmSampleRate(headers);
    if (rate.isErr()) return rejectSpeechResponse(response.value, rate.error);
    return Result.ok({
      kind: "pcm",
      context: audio.context,
      body,
      sampleRate: rate.value,
    });
  }

  function prefetch(current: Playback) {
    if (active !== current || current.pending) return;
    const next = current.chunks.next();
    if (!next.done) current.pending = prepare(current, next.value);
  }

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
    if (audio.kind === "pcm") return closePcmContext(audio.context);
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
      catch: playbackFailure,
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
    prefetch(current);
  }

  function updatePcmPhase(current: Playback, context: AudioContext) {
    if (active !== current) return;
    const phase = context.state === "running" ? "playing" : "ready";
    if (getState()?.phase !== phase) setState({ messageId: current.messageId, phase }, true);
    if (phase === "playing") prefetch(current);
  }

  async function resumePcm(current: Playback, context: AudioContext) {
    if (context.state === "running") return;
    const resumed = await Result.tryPromise({
      try: () => context.resume(),
      catch: playbackFailure,
    });
    const error = resumed.match({ ok: () => undefined, err: (value) => value });
    if (active === current && error === "failed") {
      fail(current.messageId, playbackError);
    }
  }

  async function playPcm(current: Playback, segment: PcmStream) {
    const { context } = segment;
    const started = () => {
      if (active !== current) return;
      context.onstatechange = () => updatePcmPhase(current, context);
      updatePcmPhase(current, context);
    };
    const played = await playPcmStream(segment, current.controller.signal, started);
    if (active !== current) return;
    context.onstatechange = null;
    const error = played.match({ ok: () => undefined, err: (value) => value });
    if (error) {
      fail(current.messageId, error);
      return;
    }
    await advance(current);
  }

  async function playFile(current: Playback, audio: FileAudio, blob: Blob) {
    const url = URL.createObjectURL(blob);
    audio.url = url;
    audio.element.onended = () => {
      if (active !== current || audio.url !== url) return;
      audio.element.onended = null;
      audio.element.onerror = null;
      releaseUrl(audio);
      return advance(current);
    };
    audio.element.onerror = () => {
      if (active === current && audio.url === url) fail(current.messageId, playbackError);
    };
    audio.element.src = url;
    await play(current, audio);
  }

  async function advance(current: Playback) {
    prefetch(current);
    const pending = current.pending;
    if (!pending) return stop();
    current.pending = undefined;
    setState({ messageId: current.messageId, phase: "loading" }, true);
    const response = await pending;
    if (active !== current) return;
    if (response.isErr()) {
      fail(current.messageId, response.error);
      return;
    }
    const segment = response.value;
    if (segment.kind === "pcm") {
      void playPcm(current, segment);
      return;
    }
    await playFile(current, segment.audio, segment.blob);
  }

  async function toggleActive(current: Playback) {
    if (getState()?.phase !== "ready") return stop();
    const { audio } = current;
    if (audio.kind === "pcm") return resumePcm(current, audio.context);
    setState({ messageId: current.messageId, phase: "loading" }, true);
    await play(current, audio);
  }

  async function toggle(messageId: string, text: string, config: SpeechConfig) {
    if (active?.messageId === messageId) return toggleActive(active);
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
      chunks: speechChunks(text.trim()),
    };
    active = current;
    if (current.audio.kind === "pcm") void resumePcm(current, current.audio.context);
    await advance(current);
  }

  return { getState, getInitialState, subscribe, toggle, stop };
}
