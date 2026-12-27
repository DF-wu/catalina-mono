import type { DisplayMessage } from "@stanley2058/lilac-client-protocol";
import type { NativeOutputProjectionState, NativePartProvenance } from "./output-projection-codec";

function moveReactionProvenance(
  previous: DisplayMessage,
  provenance: NativePartProvenance[],
): NativePartProvenance[] {
  const indexes = new Map<number, number>();
  for (const [index, part] of previous.parts.entries()) {
    if (part.type !== "data-reactions") indexes.set(index, indexes.size);
  }
  return provenance.flatMap((part) => {
    const partIndex = indexes.get(part.partIndex);
    return partIndex === undefined ? [] : [{ ...part, partIndex }];
  });
}

function replaceTextProvenance(
  previous: DisplayMessage,
  next: DisplayMessage,
  provenance: NativePartProvenance[],
): NativePartProvenance[] {
  let earliest = Infinity;
  const parts: NativePartProvenance[] = [];
  for (const part of provenance) {
    const visible = previous.parts[part.partIndex];
    if (!visible) continue;
    if (part.kind === "text" && visible.type === "text") {
      earliest = Math.min(earliest, part.createdOrdinal);
      for (const segment of part.segments ?? []) earliest = Math.min(earliest, segment.ordinal);
      continue;
    }
    if (part.kind !== "data" || visible.type === "text") continue;
    const partIndex = next.parts.findIndex(
      (candidate) => candidate.type === visible.type && candidate.id === visible.id,
    );
    if (partIndex >= 0) parts.push({ ...part, partIndex });
  }
  const partIndex = next.parts.findIndex((part) => part.type === "text");
  if (partIndex >= 0 && earliest !== Infinity)
    parts.push({ kind: "text", partIndex, createdOrdinal: earliest });
  return parts;
}

function revisePartProvenance(
  previous: DisplayMessage,
  next: DisplayMessage,
  provenance: NativePartProvenance[],
  partUpdate?: "reactions" | "replace-text",
): NativePartProvenance[] {
  if (partUpdate === "reactions") return moveReactionProvenance(previous, provenance);
  if (partUpdate === "replace-text") return replaceTextProvenance(previous, next, provenance);
  return provenance.map((part) => {
    if (part.kind !== "text" || !part.segments) return part;
    const prevPart = previous.parts[part.partIndex];
    const nextPart = next.parts[part.partIndex];
    if (prevPart?.type === "text" && nextPart?.type === "text" && prevPart.text === nextPart.text)
      return part;
    const { segments: _segments, ...withoutSegments } = part;
    return withoutSegments;
  });
}

export function reviseSurfaceMessageProjection(
  projection: NativeOutputProjectionState | undefined,
  previous: DisplayMessage | undefined,
  next: DisplayMessage | null,
  partUpdate?: "reactions" | "replace-text",
): NativeOutputProjectionState | undefined {
  if (!projection || !previous || !next) return projection;
  return {
    ...projection,
    messages: projection.messages.map((entry) =>
      entry.messageId === previous.id
        ? { ...entry, parts: revisePartProvenance(previous, next, entry.parts, partUpdate) }
        : entry,
    ),
  };
}
