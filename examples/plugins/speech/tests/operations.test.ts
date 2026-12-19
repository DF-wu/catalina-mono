import { expect, spyOn, test } from "bun:test";
import fs, { type FileHandle } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { synthesize, synthesizeInput, transcribe } from "../src/operations";
import { wave } from "./fixture";

// Five milliseconds of mono silence encoded by ffmpeg. The MP3 has no ID3 tag.
const samples = {
  mp3: "/+MYxAAAAANIAAAAAExBTUU0LjBVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVV/+MYxDsAAANIAAAAAFVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVV/+MYxHYAAANIAAAAAFVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVV",
  wav: "UklGRnQAAABXQVZFZm10IBAAAAABAAEAQB8AAIA+AAACABAAZGF0YVAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA==",
  aac: "//FsQAF//AAAIAf/8WxAAX/8AAAgBw==",
  flac: "ZkxhQwAAACIAKAAoAAAMAAAMAfQA8AAAACi798YHeWKnwoEU29EL6UfNhAAADgYAAABmZm1wZWcAAAAA//hkCAAnFgAAAGJi",
  opus: "T2dnUwACAAAAAAAAAACnwdhfAAAAANq4X8ABE09wdXNIZWFkAQE4AUAfAAAAAABPZ2dTAAAAAAAAAAAAAKfB2F8BAAAA+/X/eQEuT3B1c1RhZ3MGAAAAZmZtcGVnAQAAABQAAABlbmNvZGVyPUxhdmMgbGlib3B1c09nZ1MABCgCAAAAAAAAp8HYXwIAAACf4DggAQcIC+S5oLyE",
};

const temporaryDirectory = () => fs.mkdtempDisposable(path.join(tmpdir(), "lilac-speech-test-"));

test("TTS accepts standard Speech fields and saves a complete SSE response", async () => {
  await using temporary = await temporaryDirectory();
  const input = synthesizeInput.parse({
    input: "example",
    model: "tts",
    voice: { id: "voice_fixture" },
    response_format: "wav",
    instructions: "Speak clearly",
    speed: 1.25,
    stream_format: "sse",
  });
  const delta = (bytes: Buffer) =>
    `data: ${JSON.stringify({ type: "speech.audio.delta", audio: bytes.toString("base64") })}\r\n\r\n`;
  const events =
    delta(wave.subarray(0, 9)) +
    delta(wave.subarray(9)) +
    'event: speech.audio.done\r\ndata: {"type":"speech.audio.done"}\r\n\r\n';
  let calls = 0;
  using server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(request) {
      calls++;
      expect(request.headers.get("accept")).toBe("text/event-stream");
      expect(await request.json()).toEqual(input);
      return new Response(new Blob([events.slice(0, 39), events.slice(39)]).stream(), {
        headers: { "content-type": "text/event-stream; charset=utf-8" },
      });
    },
  });
  const service = { baseUrl: server.url.href, model: "tts", voice: "voice" };
  const options = { context: { cwd: temporary.path } };
  const mismatch = await synthesize({ ...input, model: "other" }, service, options);
  expect(mismatch.match({ ok: () => undefined, err: (error) => error.code })).toBe(
    "speech_model_mismatch",
  );
  expect(calls).toBe(0);
  const spoken = (await synthesize(input, service, options)).unwrap();
  expect(await fs.readFile(spoken.path)).toEqual(wave);
  expect(calls).toBe(1);
});

test("TTS rejects incomplete, malformed or failed SSE without saving audio", async () => {
  await using temporary = await temporaryDirectory();
  const delta = `data: ${JSON.stringify({ type: "speech.audio.delta", audio: wave.toString("base64") })}\n\n`;
  const done = 'data: {"type":"speech.audio.done"}\n\n';
  for (const body of [
    delta,
    delta + done.trimEnd(),
    delta + 'data: {"type":"error"}\n\n' + done,
    delta + done + delta,
    delta.replace("UklG", "*klG") + done,
  ]) {
    using server = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch: () => new Response(body, { headers: { "content-type": "text/event-stream" } }),
    });
    const result = await synthesize(
      { input: "example", response_format: "wav", stream_format: "sse" },
      { baseUrl: server.url.href, model: "tts", voice: "voice" },
      { context: { cwd: temporary.path } },
    );
    expect(result.match({ ok: () => undefined, err: (error) => error.code })).toBe(
      "speech_invalid_stream",
    );
  }
  expect(await fs.readdir(temporary.path)).toEqual([]);
});

test("TTS validates aliases and speed", () => {
  for (const fields of [
    { text: "different" },
    { format: "mp3", response_format: "wav" },
    { speed: 0.249 },
    { speed: 4.01 },
    { endpoint: "http://127.0.0.1" },
  ]) {
    expect(synthesizeInput.safeParse({ input: "example", ...fields }).success).toBe(false);
  }
  expect(synthesizeInput.safeParse({ input: "example", speed: 0.25 }).success).toBe(true);
  expect(synthesizeInput.safeParse({ input: "example", speed: 4 }).success).toBe(true);
});

test.each(["audio", "sse"] as const)("TTS rejects WAV returned as PCM via %s", async (stream) => {
  await using temporary = await temporaryDirectory();
  expect(wave.length).toBe(46);
  const events =
    `data: {"type":"speech.audio.delta","audio":"${wave.toString("base64")}"}\n\n` +
    'data: {"type":"speech.audio.done"}\n\n';
  using server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch: () =>
      stream === "sse"
        ? new Response(events, { headers: { "content-type": "text/event-stream" } })
        : new Response(wave, { headers: { "content-type": "application/octet-stream" } }),
  });
  const result = await synthesize(
    { input: "example", response_format: "pcm", stream_format: stream },
    { baseUrl: server.url.href, model: "tts", voice: "voice" },
    { context: { cwd: temporary.path } },
  );
  expect(result).toMatchObject({ status: "error", error: { code: "speech_invalid_audio" } });
  expect(await fs.readdir(temporary.path)).toEqual([]);
});

test.each([-7169, -3585])("TTS accepts whole PCM16 samples starting with %i", async (sample) => {
  await using temporary = await temporaryDirectory();
  // Little-endian FF E3 and FF F1 can also begin MP3 and AAC frames.
  let bytes = Buffer.from([0, 0, 0, 0, 1, 0, 255, 127]);
  bytes.writeInt16LE(sample);
  using server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch: () => new Response(bytes, { headers: { "content-type": "audio/pcm" } }),
  });
  const service = { baseUrl: server.url.href, model: "tts", voice: "voice" };
  const input = { input: "example", response_format: "pcm", stream_format: "audio" } as const;
  const options = { context: { cwd: temporary.path } };
  const output = (await synthesize(input, service, options)).unwrap();
  expect(output.mimeType).toBe("audio/pcm");
  expect(path.extname(output.path)).toBe(".pcm");
  expect(await fs.readFile(output.path)).toEqual(bytes);
  bytes = bytes.subarray(0, 3);
  expect(
    (await synthesize(input, service, options)).match({
      ok: () => undefined,
      err: (error) => error.code,
    }),
  ).toBe("speech_invalid_audio");
  expect(await fs.readdir(temporary.path)).toEqual([path.basename(output.path)]);
});

test("ASR rejects empty, oversized, and non-regular files before uploading", async () => {
  await using temporary = await temporaryDirectory();
  const cwd = temporary.path;
  await fs.writeFile(path.join(cwd, "empty.wav"), "");
  await fs.writeFile(path.join(cwd, "large.wav"), "");
  await fs.truncate(path.join(cwd, "large.wav"), 25 * 1024 * 1024 + 1);
  await fs.mkdir(path.join(cwd, "directory.wav"));
  let calls = 0;
  using server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch() {
      calls++;
      return Response.json({ text: "unexpected upload" });
    },
  });
  const service = { baseUrl: server.url.href, model: "asr" };
  for (const file of ["empty.wav", "large.wav", "directory.wav"]) {
    const result = await transcribe({ path: file }, service, { context: { cwd } });
    expect(result.isErr()).toBe(true);
  }
  expect(calls).toBe(0);
});

test("ASR rejects malformed provider bodies without echoing their contents", async () => {
  await using temporary = await temporaryDirectory();
  const file = path.join(temporary.path, "sample.wav");
  await fs.writeFile(file, Buffer.from(samples.wav, "base64"));
  for (const body of [
    "invalid-json-provider-detail",
    JSON.stringify({ detail: "provider-detail" }),
    JSON.stringify({ text: null, detail: "provider-detail" }),
  ]) {
    using server = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch: () => new Response(body, { headers: { "content-type": "application/json" } }),
    });
    const result = await transcribe(
      { path: file },
      { baseUrl: server.url.href, model: "asr" },
      {
        context: { cwd: temporary.path },
      },
    );
    expect(result).toMatchObject({ status: "error", error: { kind: "unavailable" } });
    expect(JSON.stringify(result)).not.toContain("provider-detail");
  }
});

test("ASR preserves an empty transcript for a recording with no recognized speech", async () => {
  await using temporary = await temporaryDirectory();
  const file = path.join(temporary.path, "silence.wav");
  await fs.writeFile(file, Buffer.from(samples.wav, "base64"));
  using server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch: () => Response.json({ text: "" }),
  });
  const result = await transcribe({ path: file }, { baseUrl: server.url.href, model: "asr" });
  expect(result.unwrap()).toEqual({ text: "" });
});

test.each([
  ["mp3", "audio/mpeg", ".mp3"],
  ["wav", "audio/wav", ".wav"],
  ["aac", "audio/aac", ".aac"],
  ["flac", "audio/flac", ".flac"],
  ["opus", "audio/ogg", ".ogg"],
] as const)(
  "TTS saves %s from a generic binary response with its matching file type",
  async (format, mimeType, extension) => {
    await using temporary = await temporaryDirectory();
    const bytes = Buffer.from(samples[format], "base64");
    using server = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch: () => new Response(bytes, { headers: { "content-type": "application/octet-stream" } }),
    });
    const result = (
      await synthesize(
        { text: "example", format },
        { baseUrl: server.url.href, model: "tts", voice: "voice" },
        { context: { cwd: temporary.path } },
      )
    ).unwrap();
    expect(result).toMatchObject({ mimeType, bytes: bytes.length });
    expect(path.extname(result.path)).toBe(extension);
    expect(await fs.readFile(result.path)).toEqual(bytes);
  },
);

test("TTS rejects an unexpected container or media type and leaves no artifact", async () => {
  await using temporary = await temporaryDirectory();
  for (const [type, body] of [
    ["audio/mpeg", Buffer.from(samples.wav, "base64")],
    ["audio/mpeg", Buffer.from(samples.aac, "base64")],
    ["audio/mpeg", Buffer.from("provider-generated error page")],
    ["text/html", Buffer.from(samples.mp3, "base64")],
  ] as const) {
    using server = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch: () => new Response(body, { headers: { "content-type": type } }),
    });
    const service = { baseUrl: server.url.href, model: "tts", voice: "voice" };
    const result = await synthesize({ text: "example", format: "mp3" }, service, {
      context: { cwd: temporary.path },
    });
    expect(result).toMatchObject({ status: "error", error: { kind: "unavailable" } });
  }
  expect(await fs.readdir(temporary.path)).toEqual([]);
});

test("TTS uses the configured voice and defaults to MP3 at the text limit", async () => {
  await using temporary = await temporaryDirectory();
  const text = "字".repeat(4096);
  using server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(request) {
      expect(await request.json()).toEqual({
        model: "tts",
        input: text,
        voice: "configured",
        response_format: "mp3",
      });
      return new Response(Buffer.from(samples.mp3, "base64"));
    },
  });
  const service = { baseUrl: server.url.href, model: "tts", voice: "configured" };
  const result = await synthesize({ text }, service, { context: { cwd: temporary.path } });
  expect(result.unwrap().mimeType).toBe("audio/mpeg");
});

test("concurrent syntheses create distinct private outputs in the request cwd", async () => {
  await using temporary = await temporaryDirectory();
  const bytes = Buffer.from(samples.wav, "base64");
  using server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch: () => new Response(bytes, { headers: { "content-type": "audio/wav" } }),
  });
  const service = { baseUrl: server.url.href, model: "tts", voice: "voice" };
  const options = { context: { cwd: temporary.path } };
  const results = await Promise.all([
    synthesize({ text: "first", format: "wav" }, service, options),
    synthesize({ text: "second", format: "wav" }, service, options),
  ]);
  const outputs = results.map((result) => result.unwrap().path);
  expect(new Set(outputs).size).toBe(2);
  for (const output of outputs) {
    expect(path.dirname(output)).toBe(temporary.path);
    expect((await fs.stat(output)).mode & 0o777).toBe(0o600);
    expect(await fs.readFile(output)).toEqual(bytes);
  }
});

test.each(["cancelled", "unavailable"] as const)(
  "TTS cleans up a partial write on %s",
  async (failureKind) => {
    await using temporary = await temporaryDirectory();
    const bytes = Buffer.from(samples.wav, "base64");
    using server = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch: () => new Response(bytes, { headers: { "content-type": "audio/wav" } }),
    });
    const service = { baseUrl: server.url.href, model: "tts", voice: "voice" };
    const controller = new AbortController();
    // Inject the failure after bytes have reached the real destination file.
    await using probe = await fs.open(path.join(temporary.path, "unrelated"), "wx");
    const prototype: FileHandle = Object.getPrototypeOf(probe);
    using write = spyOn(prototype, "writeFile").mockImplementationOnce(
      async function (this: FileHandle) {
        await this.write(bytes.subarray(0, 8));
        expect((await fs.readdir(temporary.path)).some((name) => name.endsWith(".wav"))).toBe(
          false,
        );
        if (failureKind === "cancelled") controller.abort();
        throw new Error("simulated write failure");
      },
    );
    const result = await synthesize({ text: "example", format: "wav" }, service, {
      context: { cwd: temporary.path },
      signal: controller.signal,
    });
    expect(write).toHaveBeenCalledTimes(1);
    expect(result).toMatchObject({ status: "error", error: { kind: failureKind } });
    expect(await fs.readdir(temporary.path)).toEqual(["unrelated"]);
  },
);
