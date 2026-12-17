import { Result } from "better-result";

const bytesPerSample = 2;
const blockDuration = 0.02;
const maxScheduledBlocks = 20;
const initialLead = 0.02;
const maxLead = 0.15;

export type PcmStream = {
  context: AudioContext;
  body: ReadableStream<Uint8Array>;
  sampleRate: number;
};

async function* readBlocks(reader: ReadableStreamDefaultReader<Uint8Array>, sampleRate: number) {
  const block = new Uint8Array(Math.round(sampleRate * blockDuration) * bytesPerSample);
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

function decodeBlock(context: AudioContext, block: Uint8Array, sampleRate: number) {
  const samples = new DataView(block.buffer, block.byteOffset, block.byteLength);
  const buffer = context.createBuffer(1, block.byteLength / bytesPerSample, sampleRate);
  const channel = buffer.getChannelData(0);
  for (let index = 0; index < channel.length; index++) {
    channel[index] = samples.getInt16(index * bytesPerSample, true) / 32_768;
  }
  return buffer;
}

export async function playPcmStream(
  { context, body, sampleRate }: PcmStream,
  signal: AbortSignal,
  started: () => void,
): Promise<Result<void, string>> {
  const reader = body.getReader();
  const scheduled = new Map<() => void, Promise<void>>();
  let endTime: number | undefined;
  let lead = initialLead;

  function nextStart(now: number) {
    if (endTime === undefined) return now + lead;
    // Never insert a gap into continuous audio. Grow the restart buffer only on
    // underrun, and let steady playback bring it back down for the next restart.
    const lateBy = now - endTime;
    const change = lateBy < 0 ? -blockDuration * 0.05 : Math.max(initialLead, lateBy);
    lead = Math.min(maxLead, Math.max(initialLead, lead + change));
    return lateBy < 0 ? endTime : now + lead;
  }

  function cancel() {
    void Result.tryPromise({ try: () => reader.cancel(), catch: () => undefined });
    for (const finish of scheduled.keys()) finish();
  }

  async function playBlocks() {
    for await (const block of readBlocks(reader, sampleRate)) {
      if (signal.aborted) return Result.ok();
      if (block.byteLength % bytesPerSample)
        return Result.err("The speech service returned an incomplete PCM sample.");

      const source = context.createBufferSource();
      const buffer = decodeBlock(context, block, sampleRate);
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

      const startTime = nextStart(context.currentTime);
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
