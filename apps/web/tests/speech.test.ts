import { afterEach, beforeEach, expect, mock, spyOn, test } from "bun:test";
import {
  createSpeechPlayer,
  speechDefaults,
  validateSpeechConfig,
  validateSpeechEndpoint,
  type SpeechConfig,
  type SpeechPlayback,
} from "../src/speech";

const config: SpeechConfig = {
  ...speechDefaults,
  endpoint: "https://speech.example.test/v1",
  model: "compatible-tts",
  token: "example-key",
};

class AudioDouble {
  static last: AudioDouble;
  static play: () => Promise<void>;
  src = "";
  onended: (() => Promise<void> | void) | null = null;
  onerror: (() => void) | null = null;
  pause = mock(() => {});
  load() {}
  play = mock(() => AudioDouble.play());
  removeAttribute(name: string) {
    if (name === "src") this.src = "";
  }
  constructor() {
    AudioDouble.last = this;
  }
}

class AudioBufferDouble {
  readonly samples: Float32Array;
  readonly duration: number;

  constructor(
    readonly numberOfChannels: number,
    length: number,
    readonly sampleRate: number,
  ) {
    this.samples = new Float32Array(length);
    this.duration = length / sampleRate;
  }

  getChannelData() {
    return this.samples;
  }
}

class AudioSourceDouble {
  buffer!: AudioBufferDouble;
  onended: (() => void) | null = null;
  startTime = 0;

  constructor(private readonly onStart: () => void) {}

  connect() {}
  disconnect() {}

  start(time: number) {
    this.startTime = time;
    this.onStart();
  }
}

class AudioContextDouble {
  static last: AudioContextDouble;
  static initialState: AudioContextState = "running";
  state = AudioContextDouble.initialState;
  canResume = false;
  currentTime = 0;
  destination = {};
  onstatechange: (() => void) | null = null;
  onStart: (() => void) | undefined;
  readonly sources: AudioSourceDouble[] = [];
  close = mock(async () => {
    this.state = "closed";
  });

  async resume() {
    if (!this.canResume) throw new DOMException("user gesture needed", "NotAllowedError");
    this.state = "running";
    this.onstatechange?.();
  }

  constructor() {
    AudioContextDouble.last = this;
  }

  createBuffer(channels: number, length: number, sampleRate: number) {
    return new AudioBufferDouble(channels, length, sampleRate);
  }

  createBufferSource() {
    const source = new AudioSourceDouble(() => this.onStart?.());
    this.sources.push(source);
    return source;
  }
}

const audioDescriptor = Object.getOwnPropertyDescriptor(globalThis, "Audio");
const audioContextDescriptor = Object.getOwnPropertyDescriptor(globalThis, "AudioContext");
let player: ReturnType<typeof createSpeechPlayer>;
const audioResponse = () =>
  new Response("audio bytes", { headers: { "Content-Type": "audio/mpeg" } });

function setFetch(implementation: (url: string, init: RequestInit) => Promise<Response>) {
  const fetcher = mock(implementation);
  globalThis.fetch = fetcher as unknown as typeof fetch;
  return fetcher;
}

function whenPhase(phase: SpeechPlayback["phase"] | undefined) {
  const { promise, resolve } = Promise.withResolvers<void>();
  const unsubscribe = player.subscribe((state) => {
    if (state?.phase !== phase) return;
    unsubscribe();
    resolve();
  });
  return promise;
}

function pcmStream(contentType: string) {
  const stream = new TransformStream<Uint8Array, Uint8Array>();
  const response = new Response(stream.readable, { headers: { "Content-Type": contentType } });
  return { response, writer: stream.writable.getWriter() };
}

function spokenText(init: RequestInit) {
  if (typeof init.body !== "string") throw new Error("Expected JSON body");
  return JSON.parse(init.body).input as string;
}

const originalFetch = globalThis.fetch;
beforeEach(() => {
  player = createSpeechPlayer();
  AudioDouble.play = async () => {};
  AudioContextDouble.initialState = "running";
  Object.defineProperty(globalThis, "Audio", { configurable: true, value: AudioDouble });
  Object.defineProperty(globalThis, "AudioContext", {
    configurable: true,
    value: AudioContextDouble,
  });
});

afterEach(() => {
  player.stop();
  globalThis.fetch = originalFetch;
  if (audioDescriptor) Object.defineProperty(globalThis, "Audio", audioDescriptor);
  else Reflect.deleteProperty(globalThis, "Audio");
  if (audioContextDescriptor)
    Object.defineProperty(globalThis, "AudioContext", audioContextDescriptor);
  else Reflect.deleteProperty(globalThis, "AudioContext");
  mock.restore();
});

test("sends standard speech options and only the speech service key", async () => {
  const fetcher = setFetch(async () => audioResponse());
  await player.toggle("reply-one", "明天帶一把傘。", {
    ...config,
    endpoint: "https://speech.example.test/v1/",
    format: "wav",
    voice: "custom-voice",
    speed: "1.2",
    instructions: "Speak naturally.",
  });
  expect(player.getState()).toEqual({ messageId: "reply-one", phase: "playing" });
  const [url, options] = fetcher.mock.calls[0]!;
  expect(url).toBe("https://speech.example.test/v1/audio/speech");
  expect(options).toMatchObject({
    method: "POST",
    credentials: "omit",
    redirect: "error",
    referrerPolicy: "no-referrer",
    cache: "no-store",
    headers: { "Content-Type": "application/json", Authorization: "Bearer example-key" },
  });
  expect(JSON.parse(String(options.body))).toEqual({
    input: "明天帶一把傘。",
    model: "compatible-tts",
    voice: "custom-voice",
    response_format: "wav",
    speed: 1.2,
    instructions: "Speak naturally.",
  });
});

test("preserves explicit custom paths and omits default optional values", async () => {
  const fetcher = setFetch(async () => audioResponse());
  await player.toggle("reply", "Hello", {
    ...config,
    endpoint: "http://localhost:9080/prefix/v1/audio/speech",
    token: "",
  });
  const [url, options] = fetcher.mock.calls[0]!;
  expect(url).toBe("http://localhost:9080/prefix/v1/audio/speech");
  expect(options.headers).toEqual({ "Content-Type": "application/json" });
  expect(JSON.parse(String(options.body))).toEqual({
    input: "Hello",
    model: "compatible-tts",
    voice: "alloy",
    response_format: "mp3",
  });
});

test("fetches the same absolute speech destination that was validated", async () => {
  const fetcher = setFetch(async () => audioResponse());
  await player.toggle("reply", "Hello", {
    ...config,
    endpoint: "https:speech.example.test/custom",
  });
  expect(fetcher.mock.calls[0]?.[0]).toBe("https://speech.example.test/custom");
});

test("rejects unsafe destinations and accepts local development with a service key", async () => {
  for (const endpoint of [
    "http://speech.example.test/v1",
    "http://127.0.0.1.example.test/v1",
    "file:///v1",
    "https://user:password@example.test/v1",
    "https://speech.example.test/v1?access=secret",
    "https://speech.example.test/v1#secret",
  ]) {
    expect(validateSpeechEndpoint(endpoint, config.token)).toBeDefined();
  }
  for (const host of ["localhost", "127.0.0.1", "[::1]"]) {
    expect(validateSpeechEndpoint("http://" + host + ":8000/v1", config.token)).toBeUndefined();
  }
  const fetcher = setFetch(async () => audioResponse());
  await player.toggle("reply", "Hello", { ...config, endpoint: "http://speech.example.test/v1" });
  expect(fetcher).not.toHaveBeenCalled();
  expect(player.getState()?.error).toContain("HTTPS");
});

test("validates required fields and compatible speed bounds", () => {
  expect(validateSpeechConfig({ ...config, model: " " })).toContain("model");
  expect(validateSpeechConfig({ ...config, voice: "" })).toContain("voice");
  expect(validateSpeechConfig({ ...config, speed: "0.24" })).toBeDefined();
  expect(validateSpeechConfig({ ...config, speed: "4.1" })).toBeDefined();
  expect(validateSpeechConfig({ ...config, speed: "0.25" })).toBeUndefined();
  expect(validateSpeechConfig({ ...config, speed: "4" })).toBeUndefined();
});

test("prefetches the next audio file and plays it only after the current file ends", async () => {
  const fetcher = setFetch(async () => audioResponse());
  const revoke = spyOn(URL, "revokeObjectURL");
  const first = "字".repeat(2_201) + "。";
  const second = "語".repeat(2_100);
  await player.toggle("reply", first + second, config);
  expect(fetcher).toHaveBeenCalledTimes(2);
  expect(spokenText(fetcher.mock.calls[0]![1])).toBe(first);
  const audio = AudioDouble.last;
  expect(audio.play).toHaveBeenCalledTimes(1);
  const url = audio.src;
  const nextPlaying = whenPhase("playing");
  await audio.onended?.();
  await nextPlaying;
  expect(AudioDouble.last).toBe(audio);
  expect(fetcher).toHaveBeenCalledTimes(2);
  expect(spokenText(fetcher.mock.calls[1]![1])).toBe(second);
  expect(revoke).toHaveBeenCalledWith(url);
  const nextUrl = audio.src;
  await audio.onended?.();
  expect(player.getState()).toBeUndefined();
  expect(revoke).toHaveBeenCalledWith(nextUrl);
});

test("keeps short replies together and starts long replies with the first sentence", async () => {
  const fetcher = setFetch(async () => audioResponse());
  const short = "One. Two.";
  await player.toggle("short", short, config);
  expect(fetcher).toHaveBeenCalledTimes(1);
  expect(spokenText(fetcher.mock.calls[0]![1])).toBe(short);

  const first = "「這是 3.14 嗎？」";
  const next = "第二句。".repeat(200);
  await player.toggle("long", first + next, config);
  expect(spokenText(fetcher.mock.calls[1]![1])).toBe(first);
  expect(fetcher).toHaveBeenCalledTimes(3);
  const playing = whenPhase("playing");
  await AudioDouble.last.onended?.();
  await playing;
  expect(fetcher).toHaveBeenCalledTimes(4);
  expect(
    fetcher.mock.calls
      .slice(2)
      .map(([, init]) => spokenText(init))
      .join(""),
  ).toBe(next);
});

test.each(["... Actually, this is a good idea.", "你好!", "「走嗎?」"])(
  "keeps leading punctuation with the first spoken sentence %s",
  async (first) => {
    const fetcher = setFetch(async () => audioResponse());
    const rest = "下一句。".repeat(80);
    await player.toggle("reply", first + rest, config);
    expect(fetcher.mock.calls.map(([, init]) => spokenText(init))).toEqual([first, rest]);
  },
);

test("a failed prefetch is reported only when playback reaches that segment", async () => {
  const fetcher = setFetch(async (_, init) =>
    spokenText(init) === "First." ? audioResponse() : new Response(null, { status: 429 }),
  );
  await player.toggle("reply", "First. " + "more ".repeat(60), config);
  expect(fetcher).toHaveBeenCalledTimes(2);
  expect(player.getState()?.phase).toBe("playing");
  const failed = whenPhase("error");
  await AudioDouble.last.onended?.();
  await failed;
  expect(player.getState()?.error).toContain("429");
  expect(fetcher).toHaveBeenCalledTimes(2);
});

test("rejecting a PCM prefetch cancels its body while the current segment plays", async () => {
  const cancelled = Promise.withResolvers<void>();
  const rejected = new Response(new ReadableStream({ cancel: () => cancelled.resolve() }), {
    headers: { "Content-Type": "audio/mpeg" },
  });
  const fetcher = setFetch(async (_, init) =>
    spokenText(init) === "First." ? new Response(Uint8Array.of(0, 0)) : rejected,
  );
  await player.toggle("reply", "First. " + "more ".repeat(60), { ...config, format: "pcm" });
  await cancelled.promise;
  expect(fetcher.mock.calls[0]![1].signal?.aborted).toBe(false);
  expect(player.getState()?.phase).toBe("playing");

  const failed = whenPhase("error");
  AudioContextDouble.last.sources[0]!.onended?.();
  await failed;
  expect(player.getState()?.error).toContain("PCM audio");
});

test("switching rows cancels prefetch and ignores its late response", async () => {
  const pending = Promise.withResolvers<Response>();
  const fetcher = setFetch(async (_, init) =>
    spokenText(init).startsWith("more") ? pending.promise : audioResponse(),
  );
  await player.toggle("old", "First. " + "more ".repeat(60), config);
  const advancing = AudioDouble.last.onended?.();
  expect(player.getState()?.phase).toBe("loading");
  await player.toggle("new", "New", config);
  expect(fetcher.mock.calls[1]![1].signal?.aborted).toBe(true);
  pending.resolve(audioResponse());
  await advancing;
  expect(player.getState()).toEqual({ messageId: "new", phase: "playing" });
  expect(AudioDouble.last.play).toHaveBeenCalledTimes(1);
  expect(fetcher).toHaveBeenCalledTimes(3);
});

test("keeps astral characters intact when a long uninterrupted input needs a hard split", async () => {
  const fetcher = setFetch(async () => audioResponse());
  const first = "語".repeat(4_095);
  const second = "😀" + "語".repeat(20);
  await player.toggle("reply", first + second, config);
  expect(spokenText(fetcher.mock.calls[0]![1])).toBe(first);
  const nextPlaying = whenPhase("playing");
  await AudioDouble.last.onended?.();
  await nextPlaying;
  expect(spokenText(fetcher.mock.calls[1]![1])).toBe(second);
});

test("switching rows aborts the previous request and ignores its late completion", async () => {
  const slow = Promise.withResolvers<Response>();
  const fetcher = setFetch(async (_url, options) => {
    if (spokenText(options) === "first") return slow.promise;
    return audioResponse();
  });
  const previous = player.toggle("old", "first", config);
  expect(player.getState()).toEqual({ messageId: "old", phase: "loading" });
  await player.toggle("new", "second", config);
  expect(fetcher.mock.calls[0]![1].signal?.aborted).toBe(true);
  slow.resolve(audioResponse());
  await previous;
  expect(player.getState()).toEqual({ messageId: "new", phase: "playing" });
  expect(AudioDouble.last.play).toHaveBeenCalledTimes(1);
});

test("a second click cancels loading or stops active playback", async () => {
  const slow = Promise.withResolvers<Response>();
  const fetcher = setFetch(async () => slow.promise);
  const pending = player.toggle("reply", "Hello", config);
  await player.toggle("reply", "Hello", config);
  expect(fetcher.mock.calls[0]![1].signal?.aborted).toBe(true);
  expect(player.getState()).toBeUndefined();
  slow.resolve(audioResponse());
  await pending;

  setFetch(async () => audioResponse());
  await player.toggle("reply", "Hello", config);
  const audio = AudioDouble.last;
  const revoke = spyOn(URL, "revokeObjectURL");
  const url = audio.src;
  await player.toggle("reply", "Hello", config);
  expect(audio.pause).toHaveBeenCalledTimes(1);
  expect(revoke).toHaveBeenCalledWith(url);
  expect(player.getState()).toBeUndefined();
});

test("a browser autoplay block keeps the audio available for a second click", async () => {
  const fetcher = setFetch(async () => audioResponse());
  AudioDouble.play = async () => {
    throw new DOMException("user gesture needed", "NotAllowedError");
  };
  await player.toggle("reply", "Hello", config);
  expect(player.getState()).toEqual({ messageId: "reply", phase: "ready" });
  AudioDouble.play = async () => {};
  await player.toggle("reply", "Hello", config);
  expect(player.getState()).toEqual({ messageId: "reply", phase: "playing" });
  expect(fetcher).toHaveBeenCalledTimes(1);
});

test("reports only sanitized service errors and permits retry", async () => {
  setFetch(async () => new Response("sensitive provider text", { status: 401 }));
  await player.toggle("reply", "private message", config);
  expect(player.getState()?.phase).toBe("error");
  expect(player.getState()?.error).toContain("401");
  expect(player.getState()?.error).not.toContain("sensitive provider text");
  expect(player.getState()?.error).not.toContain(config.token);
  expect(player.getState()?.error).not.toContain("private message");

  setFetch(async () => audioResponse());
  await player.toggle("reply", "private message", config);
  expect(player.getState()?.phase).toBe("playing");
});

test.each([
  new Response("sensitive provider text", { headers: { "Content-Type": "application/json" } }),
  new Response(null, { headers: { "Content-Type": "audio/mpeg" } }),
])("surfaces invalid or empty successful audio responses as errors", async (response) => {
  setFetch(async () => response);
  await player.toggle("reply", "Hello", config);
  expect(player.getState()?.phase).toBe("error");
  expect(player.getState()?.error).toContain("audio");
});

test("starts PCM playback before EOF and preserves samples split across network chunks", async () => {
  const { response, writer } = pcmStream("application/octet-stream");
  const fetcher = setFetch(async () => response);
  const playing = whenPhase("playing");
  const toggled = player.toggle("reply", "Stream this", { ...config, format: "pcm" });

  const first = new Uint8Array(4_801);
  first.set([0x00, 0x40]);
  await writer.write(first);
  await playing;
  await toggled;
  expect(JSON.parse(String(fetcher.mock.calls[0]?.[1].body))).toMatchObject({
    response_format: "pcm",
    stream_format: "audio",
  });

  const context = AudioContextDouble.last;
  const tailScheduled = Promise.withResolvers<void>();
  context.onStart = () => tailScheduled.resolve();
  await writer.write(Uint8Array.of(0x80, 0xff, 0x7f));
  await writer.close();
  await tailScheduled.promise;

  const samples = context.sources.flatMap(({ buffer }) => Array.from(buffer.samples));
  expect(samples).toEqual([0.5, ...Array<number>(2_399).fill(0), -1, 32_767 / 32_768]);
  for (const { buffer } of context.sources) {
    expect(buffer.numberOfChannels).toBe(1);
    expect(buffer.sampleRate).toBe(24_000);
  }
  for (const [index, source] of context.sources.entries()) {
    const previous = context.sources[index - 1];
    if (!previous) continue;
    expect(source.startTime).toBeCloseTo(previous.startTime + previous.buffer.duration, 6);
  }
  expect(player.getState()).toEqual({ messageId: "reply", phase: "playing" });
  const idle = whenPhase(undefined);
  for (const source of context.sources) source.onended?.();
  await idle;
  expect(context.close).toHaveBeenCalledTimes(1);
});

test("stopping a playing PCM stream cancels its body and closes its audio context", async () => {
  const { response, writer } = pcmStream("audio/pcm");
  const cancelled = writer.closed.then(
    () => false,
    () => true,
  );
  const fetcher = setFetch(async () => response);
  const playing = whenPhase("playing");
  const toggled = player.toggle("reply", "Stop this stream", { ...config, format: "pcm" });
  await writer.write(new Uint8Array(4_800));
  await playing;
  await toggled;

  const context = AudioContextDouble.last;
  await player.toggle("reply", "", { ...config, format: "pcm" });
  expect(await cancelled).toBe(true);
  expect(fetcher.mock.calls[0]?.[1].signal?.aborted).toBe(true);
  expect(context.close).toHaveBeenCalledTimes(1);
  expect(player.getState()).toBeUndefined();
});

test("prefetches only one PCM segment and decodes each at its own sample rate", async () => {
  const first = "你好。";
  const second = "字".repeat(600) + "。";
  const third = "語".repeat(300);
  const fetcher = setFetch(
    async (_, init) =>
      new Response(Uint8Array.of(0, 0), {
        headers: {
          "Content-Type":
            spokenText(init) === first ? "audio/pcm;rate=16000" : "audio/pcm;rate=44100",
        },
      }),
  );
  const playing = whenPhase("playing");
  await player.toggle("reply", first + second + third, { ...config, format: "pcm" });
  await playing;

  expect(fetcher.mock.calls.map(([, init]) => spokenText(init))).toEqual([first, second]);
  const { sources } = AudioContextDouble.last;
  expect(sources).toHaveLength(1);
  expect(sources[0]!.buffer.sampleRate).toBe(16_000);
  const nextPlaying = whenPhase("playing");
  sources[0]!.onended?.();
  await nextPlaying;

  expect(sources[1]!.buffer.sampleRate).toBe(44_100);
  expect(fetcher.mock.calls.map(([, init]) => spokenText(init))).toEqual([first, second, third]);
});

test("PCM starts with 20 ms and increases bounded restart lead after late audio", async () => {
  const { response, writer } = pcmStream("audio/pcm;rate=16000");
  setFetch(async () => response);
  const playing = whenPhase("playing");
  await player.toggle("reply", "Hello", { ...config, format: "pcm" });
  const context = AudioContextDouble.last;
  await writer.write(new Uint8Array(640));
  await playing;
  const [first] = context.sources;
  expect(first!.buffer.duration).toBeCloseTo(0.02);

  async function deliverBlock(at: number) {
    const scheduled = Promise.withResolvers<void>();
    context.onStart = () => scheduled.resolve();
    context.currentTime = at;
    await writer.write(new Uint8Array(640));
    await scheduled.promise;
    return context.sources.at(-1)!;
  }

  const steady = await deliverBlock(0.02);
  expect(steady.startTime).toBeCloseTo(first!.startTime + first!.buffer.duration);
  const late = await deliverBlock(0.1);
  expect(late.startTime - 0.1).toBeGreaterThan(first!.startTime);
  const onTime = await deliverBlock(0.11);
  expect(onTime.startTime).toBeCloseTo(late.startTime + late.buffer.duration);
  const stalled = await deliverBlock(2);
  expect(stalled.startTime - 2).toBeCloseTo(0.15);
  await writer.close();
});

test("a suspended PCM context can start the received audio on a second click", async () => {
  AudioContextDouble.initialState = "suspended";
  const fetcher = setFetch(async () => new Response(Uint8Array.of(0, 0)));
  const ready = whenPhase("ready");
  await player.toggle("reply", "Hello. " + "more ".repeat(60), { ...config, format: "pcm" });
  await ready;
  expect(fetcher).toHaveBeenCalledTimes(1);

  AudioContextDouble.last.canResume = true;
  await player.toggle("reply", "", { ...config, format: "pcm" });
  expect(player.getState()).toEqual({ messageId: "reply", phase: "playing" });
  expect(fetcher).toHaveBeenCalledTimes(2);
});

test("reports an incomplete final PCM sample as an audio error", async () => {
  setFetch(async () => new Response(Uint8Array.of(0, 0, 1)));
  const failed = whenPhase("error");
  await player.toggle("reply", "Hello", { ...config, format: "pcm" });
  await failed;

  expect(AudioContextDouble.last.close).toHaveBeenCalledTimes(1);
  expect(player.getState()?.error).toContain("incomplete PCM sample");
});
