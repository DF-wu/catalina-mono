import { Result } from "better-result";

const sampleRate = 24_000;
const bytesPerSample = 2;
const blockBytes = (sampleRate / 20) * bytesPerSample;
const maxScheduledBlocks = 8;

async function* readBlocks(reader: ReadableStreamDefaultReader<Uint8Array>) {
  const block = new Uint8Array(blockBytes);
  let size = 0;
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    for (let offset = 0; offset < value.length; ) {
      const length = Math.min(block.length - size, value.length - offset);
      block.set(value.subarray(offset, offset + length), size);
      offset += length;
      size += length;
      if (size < block.length) continue;
      yield block;
      size = 0;
    }
  }
  if (size) yield block.subarray(0, size);
}

function decodeBlock(context: AudioContext, block: Uint8Array) {
  const samples = new DataView(block.buffer, block.byteOffset, block.byteLength);
  const buffer = context.createBuffer(1, block.byteLength / bytesPerSample, sampleRate);
  const channel = buffer.getChannelData(0);
  for (let index = 0; index < channel.length; index++) {
    channel[index] = samples.getInt16(index * bytesPerSample, true) / 32_768;
  }
  return buffer;
}

export async function playPcmStream(
  context: AudioContext,
  body: ReadableStream<Uint8Array>,
  signal: AbortSignal,
  started: () => void,
): Promise<Result<void, string>> {
  const reader = body.getReader();
  const scheduled = new Map<() => void, Promise<void>>();
  let endTime: number | undefined;

  function cancel() {
    void Result.tryPromise({ try: () => reader.cancel(), catch: () => undefined });
    for (const finish of scheduled.keys()) finish();
  }

  async function playBlocks() {
    for await (const block of readBlocks(reader)) {
      if (signal.aborted) return Result.ok();
      if (block.byteLength % bytesPerSample)
        return Result.err("The speech service returned an incomplete PCM sample.");

      const source = context.createBufferSource();
      const buffer = decodeBlock(context, block);
      source.buffer = buffer;
      source.connect(context.destination);
      const { promise, resolve } = Promise.withResolvers<void>();
      const finish = () => {
        source.onended = null;
        source.disconnect();
        scheduled.delete(finish);
        resolve();
      };
      scheduled.set(finish, promise);
      source.onended = finish;

      const now = context.currentTime;
      const startTime = endTime !== undefined && endTime > now ? endTime : now + 0.02;
      source.start(startTime);
      const firstBlock = endTime === undefined;
      endTime = startTime + buffer.duration;
      if (firstBlock) started();
      if (scheduled.size >= maxScheduledBlocks) await scheduled.values().next().value;
    }
    if (signal.aborted) return Result.ok();
    if (endTime === undefined) return Result.err("The speech service returned empty audio.");
    await Promise.all(scheduled.values());
    return Result.ok();
  }

  signal.addEventListener("abort", cancel, { once: true });
  const played = await Result.tryPromise({
    try: playBlocks,
    catch: () => "The speech service returned unreadable PCM audio.",
  });
  signal.removeEventListener("abort", cancel);
  cancel();
  reader.releaseLock();
  return played.andThen((result) => result);
}
