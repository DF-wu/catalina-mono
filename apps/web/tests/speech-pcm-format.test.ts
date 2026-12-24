import { expect, test } from "bun:test";
import { Result } from "better-result";
import { pcmSampleRate } from "../src/speech-pcm-format";

test.each([
  [undefined, 24_000],
  ["application/octet-stream", 24_000],
  ["audio/pcm", 24_000],
  ['Audio/PCM; RATE = "22050"; channels=1', 22_050],
  ["audio/pcm;sample_rate=44100", 44_100],
  ["audio/l16;rate=24000;endianness=little-endian", 24_000],
] as const)("reads PCM sample rate from %s", (type, rate) => {
  const headers = new Headers();
  if (type) headers.set("Content-Type", type);
  expect(pcmSampleRate(headers)).toEqual(Result.ok(rate));
});

test.each(["X-Sample-Rate", "X-Audio-Sample-Rate", "X-MOSS-Sample-Rate"])(
  "reads %s and checks it against the MIME rate",
  (name) => {
    const headers = new Headers({ [name]: "16000" });
    expect(pcmSampleRate(headers)).toEqual(Result.ok(16_000));
    headers.set("Content-Type", "audio/pcm; rate=16000");
    expect(pcmSampleRate(headers)).toEqual(Result.ok(16_000));
    headers.set("Content-Type", "audio/pcm; rate=24000");
    expect(pcmSampleRate(headers).isErr()).toBe(true);
  },
);

test.each([
  "audio/mpeg",
  "audio/l16;rate=24000",
  "audio/l16;endianness=little-endian",
  "audio/pcm;rate=16000;rate=24000",
  "audio/pcm;rate=22050Hz",
  "audio/pcm;rate=0",
  "audio/pcm;rate=96001",
  "audio/pcm;channels=2",
  "audio/pcm;bits=32",
  "audio/pcm;endian=big",
])("rejects incompatible PCM metadata %s", (type) => {
  expect(pcmSampleRate(new Headers({ "Content-Type": type })).isErr()).toBe(true);
});

test("rejects stereo in provider headers even when the rate is supported", () => {
  const headers = new Headers({ "X-MOSS-Channels": "2", "X-MOSS-Sample-Rate": "48000" });
  expect(pcmSampleRate(headers).isErr()).toBe(true);
});
