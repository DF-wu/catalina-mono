import type { ServerToolFailure, ServerToolResult } from "@stanley2058/lilac-plugin-runtime";
import { Result } from "better-result";
import { z } from "zod";
import { maxSpeechBytes, type SpeechResponse } from "./provider";

const speechEvent = z.discriminatedUnion("type", [
  z.object({ type: z.literal("speech.audio.delta"), audio: z.string().min(1) }),
  z.object({ type: z.literal("speech.audio.done") }),
]);

const invalidStream: ServerToolFailure = {
  kind: "unavailable",
  code: "speech_invalid_stream",
  message: "The speech service did not return a complete audio event stream.",
  retryable: false,
};

function decodeEvent(frame: string) {
  const data: string[] = [];
  let eventName: string | undefined;
  for (const [line] of frame.matchAll(/^(?:data|event):[^\n]*/gmu)) {
    if (line.startsWith("data:")) data.push(line.slice(5).replace(/^ /u, ""));
    if (line.startsWith("event:")) eventName = line.slice(6).replace(/^ /u, "");
  }
  if (!data.length && !eventName) return Result.ok(null);
  const parsed = Result.try({
    try: () => speechEvent.safeParse(JSON.parse(data.join("\n"))),
    catch: () => invalidStream,
  });
  if (parsed.isErr()) return Result.err(parsed.error);
  if (!parsed.value.success) return Result.err(invalidStream);
  if (eventName && eventName !== parsed.value.data.type) return Result.err(invalidStream);
  return Result.ok(parsed.value.data);
}

export function decodeSpeechEvents(response: SpeechResponse): ServerToolResult<SpeechResponse> {
  const mediaType = response.contentType.split(";", 1)[0]?.trim().toLowerCase();
  if (mediaType !== "text/event-stream") return Result.err(invalidStream);
  const decoded = Result.try({
    try: () => new TextDecoder("utf-8", { fatal: true }).decode(response.bytes),
    catch: () => invalidStream,
  });
  if (decoded.isErr()) return Result.err(decoded.error);
  const text = decoded.value.replace(/\r\n?/gu, "\n");
  const chunks: Buffer[] = [];
  let total = 0;
  let done = false;
  let start = 0;
  // Only a blank line dispatches an SSE event.
  for (const separator of text.matchAll(/\n\n+/gu)) {
    const event = decodeEvent(text.slice(start, separator.index));
    start = separator.index + separator[0].length;
    if (event.isErr()) return Result.err(event.error);
    if (!event.value) continue;
    if (done) return Result.err(invalidStream);
    if (event.value.type === "speech.audio.done") {
      done = true;
      continue;
    }
    const chunk = Buffer.from(event.value.audio, "base64");
    if (!chunk.length || chunk.toString("base64") !== event.value.audio)
      return Result.err(invalidStream);
    total += chunk.length;
    if (total > maxSpeechBytes) return Result.err(invalidStream);
    chunks.push(chunk);
  }
  if (/^[^:\n]/mu.test(text.slice(start))) return Result.err(invalidStream);
  if (!done || !total) return Result.err(invalidStream);
  return Result.ok({ bytes: Buffer.concat(chunks, total), contentType: "" });
}
