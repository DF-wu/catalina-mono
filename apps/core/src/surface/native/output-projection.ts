import { createHash } from "node:crypto";
import type {
  DisplayMessage,
  DisplayPart,
  LiveUpdate,
  ReadyTurnSlot,
} from "@stanley2058/lilac-client-protocol";
import type { NativeOutputEvent, NativeOutputPayload } from "@stanley2058/lilac-event-bus";

import type { NativeOutputProjectionState, NativePartProvenance } from "./output-projection-codec";

interface ProjectedTurn {
  readonly slot: ReadyTurnSlot;
  readonly changes: LiveUpdate["changes"];
}

type ActivityPart = Extract<DisplayPart, { type: "data-activity" }>;
type ActivityPayload = Omit<
  Extract<NativeOutputPayload, { type: "activity" }>,
  "type" | "position" | "activityId" | "stepId"
>;
type PositionedPayload = Extract<NativeOutputPayload, { position: number }>;
const TEXT_PART_LIMIT = 8_192;
const DETAIL_LIMIT = 8_192;
const OUTPUT_LIMIT = 4_096;

function digest(value: string): string {
  return createHash("sha256").update(value).digest("hex").slice(0, 24);
}

function attemptPrefix(requestId: string, attemptId: string): string {
  return `np_${digest(JSON.stringify([requestId, attemptId]))}_`;
}

function stepIdentity(payload: PositionedPayload): string {
  if (payload.type === "compaction") return "compaction";
  return payload.stepId;
}

function messageIdentity(event: NativeOutputEvent, payload: PositionedPayload): string {
  return `${attemptPrefix(event.requestId, event.attemptId)}${digest(stepIdentity(payload))}_${String(payload.position).padStart(16, "0")}_${digest(payload.type)}`;
}

function existingActivityMessage(
  slot: ReadyTurnSlot,
  payload: PositionedPayload,
): string | undefined {
  if (payload.type !== "activity") return undefined;
  const activityId = digest(payload.activityId);
  return slot.messages.find((message) =>
    message.parts.some(
      (part) =>
        part.type === "data-activity" && part.id === activityId && part.data.kind === payload.kind,
    ),
  )?.id;
}

function messagePosition(message: DisplayMessage): number | undefined {
  const match = /^np_[a-f0-9]{24}_[a-f0-9]{24}_(\d{16})_[a-f0-9]{24}$/.exec(message.id);
  return match?.[1] === undefined ? undefined : Number(match[1]);
}

function createMessage(event: NativeOutputEvent, payload: PositionedPayload): DisplayMessage {
  if (payload.type === "input")
    return {
      id: messageIdentity(event, payload),
      role: "user",
      metadata: { createdAt: Math.floor(event.occurredAt), inputMode: "steer" },
      parts: [],
    };
  const metadata: NonNullable<DisplayMessage["metadata"]> = {
    createdAt: Math.floor(event.occurredAt),
    authorId: "lilac",
  };
  if (payload.type === "text" && payload.phase !== "final_answer") metadata.phase = "commentary";
  if (payload.type === "text" && payload.phase === "final_answer") metadata.phase = "final";
  return { id: messageIdentity(event, payload), role: "assistant", metadata, parts: [] };
}

function insertMessage(
  projection: ProjectedTurn,
  event: NativeOutputEvent,
  payload: PositionedPayload,
): ProjectedTurn {
  const message = createMessage(event, payload);
  const before = projection.slot.messages.findIndex((item) => {
    const position = messagePosition(item);
    return position !== undefined && position > payload.position;
  });
  const beforeMessageId = projection.slot.messages[before]?.id;
  const index = before === -1 ? projection.slot.messages.length : before;
  return {
    slot: { ...projection.slot, messages: projection.slot.messages.toSpliced(index, 0, message) },
    changes: [
      ...projection.changes,
      {
        kind: "append-message",
        turnId: projection.slot.turnId,
        position: projection.slot.position,
        message,
        ...(beforeMessageId ? { beforeMessageId } : {}),
      },
    ],
  };
}

function updatePart(
  projection: ProjectedTurn,
  messageId: string,
  partIndex: number,
  part: DisplayPart,
): ProjectedTurn {
  const index = projection.slot.messages.findIndex((message) => message.id === messageId);
  const message = projection.slot.messages[index];
  if (!message) return projection;
  const parts = [...message.parts];
  parts[partIndex] = part;
  return {
    slot: {
      ...projection.slot,
      messages: projection.slot.messages.with(index, { ...message, parts }),
    },
    changes: [
      ...projection.changes,
      {
        kind: "set-part",
        turnId: projection.slot.turnId,
        position: projection.slot.position,
        messageId,
        partIndex,
        part,
      },
    ],
  };
}

function appendTextPart(
  projection: ProjectedTurn,
  messageId: string,
  partIndex: number,
  text: string,
): ProjectedTurn {
  const index = projection.slot.messages.findIndex((message) => message.id === messageId);
  const message = projection.slot.messages[index];
  const part = message?.parts[partIndex];
  if (!message || part?.type !== "text") return projection;
  return {
    slot: {
      ...projection.slot,
      messages: projection.slot.messages.with(index, {
        ...message,
        parts: message.parts.with(partIndex, { ...part, text: part.text + text }),
      }),
    },
    changes: [
      ...projection.changes,
      {
        kind: "append-text",
        turnId: projection.slot.turnId,
        position: projection.slot.position,
        messageId,
        partIndex,
        text,
      },
    ],
  };
}

function textSliceEnd(text: string, available: number): number {
  const end = Math.min(text.length, available);
  if (end === text.length || end === 0) return end;
  const character = text.charCodeAt(end - 1);
  return character >= 0xd800 && character <= 0xdbff ? end - 1 : end;
}

function appendableTextEnd(message: DisplayMessage, remaining: string): number {
  const lastPart = message.parts.at(-1);
  if (lastPart?.type !== "text" || lastPart.text.length >= TEXT_PART_LIMIT) return 0;
  return textSliceEnd(remaining, TEXT_PART_LIMIT - lastPart.text.length);
}

function projectText(projection: ProjectedTurn, messageId: string, text: string): ProjectedTurn {
  let projected = projection;
  let remaining = text;
  while (remaining.length > 0) {
    const message = projected.slot.messages.find((item) => item.id === messageId);
    if (!message) return projected;
    const appendEnd = appendableTextEnd(message, remaining);
    const end = appendEnd > 0 ? appendEnd : textSliceEnd(remaining, TEXT_PART_LIMIT);
    const chunk = remaining.slice(0, end);
    projected =
      appendEnd > 0
        ? appendTextPart(projected, messageId, message.parts.length - 1, chunk)
        : updatePart(projected, messageId, message.parts.length, { type: "text", text: chunk });
    remaining = remaining.slice(end);
  }
  return projected;
}

function projectActivity(
  projection: ProjectedTurn,
  messageId: string,
  payload: Extract<NativeOutputPayload, { type: "activity" }>,
): ProjectedTurn {
  const previous = projection.slot.messages.find((message) => message.id === messageId)?.parts[0];
  const previousLabel = previous?.type === "data-activity" ? previous.data.label : undefined;
  return updatePart(projection, messageId, 0, {
    type: "data-activity",
    id: digest(payload.activityId),
    data: activityPartData(payload, previousLabel),
  });
}

export function activityPartData(
  payload: ActivityPayload,
  previousLabel?: string,
): ActivityPart["data"] {
  return {
    kind: payload.kind,
    label: (
      payload.label ??
      previousLabel ??
      (payload.kind === "thinking" ? "Thinking" : "Tool call")
    ).slice(0, 256),
    state: payload.state === "start" ? "running" : payload.state,
    ...activityDetail(payload),
    ...(payload.output === undefined ? {} : { output: payload.output.slice(0, OUTPUT_LIMIT) }),
    ...(payload.exitCode === undefined ? {} : { exitCode: payload.exitCode }),
    ...(payload.file === undefined || payload.file.path.length > 4096
      ? {}
      : { file: payload.file }),
    ...(payload.durationMs === undefined ? {} : { durationMs: payload.durationMs }),
  };
}

function activityDetail(payload: ActivityPayload): {
  detail?: string;
} {
  if (payload.detail) return { detail: payload.detail.slice(0, DETAIL_LIMIT) };
  if (payload.kind === "tool" && payload.label)
    return { detail: payload.label.slice(0, DETAIL_LIMIT) };
  return {};
}

function projectCompaction(
  projection: ProjectedTurn,
  messageId: string,
  payload: Extract<NativeOutputPayload, { type: "compaction" }>,
): ProjectedTurn {
  const previous = projection.slot.messages.find((message) => message.id === messageId)?.parts[0];
  const priorData = previous?.type === "data-compaction" ? previous.data : {};
  return updatePart(projection, messageId, 0, {
    type: "data-compaction",
    id: digest(payload.compactionId),
    data: {
      ...priorData,
      state: payload.state === "start" ? "running" : payload.state,
      ...(payload.beforeCount === undefined ? {} : { beforeCount: payload.beforeCount }),
      ...(payload.afterCount === undefined ? {} : { afterCount: payload.afterCount }),
    },
  });
}

function resetAttempt(
  slot: ReadyTurnSlot,
  event: NativeOutputEvent,
  payload: Extract<NativeOutputPayload, { type: "reset" }>,
): ProjectedTurn {
  const prefix = attemptPrefix(event.requestId, payload.previousAttemptId);
  const selectedPrefix =
    payload.stepId === undefined ? prefix : `${prefix}${digest(payload.stepId)}_`;
  const matches = (message: DisplayMessage) =>
    message.id.startsWith(selectedPrefix) &&
    (!payload.textOnly || message.parts.some((part) => part.type === "text"));
  const removed = slot.messages.filter(matches);
  return {
    slot: {
      ...slot,
      messages: slot.messages.filter((message) => !matches(message)),
    },
    changes: removed.map((message) => ({
      kind: "remove-message",
      turnId: slot.turnId,
      position: slot.position,
      messageId: message.id,
    })),
  };
}

function settleTurn(
  slot: ReadyTurnSlot,
  event: NativeOutputEvent,
  payload: Extract<NativeOutputPayload, { type: "terminal" }>,
): ProjectedTurn {
  const settledAt = Math.floor(event.occurredAt);
  const { state, usage } = payload;
  const usageField = usage === undefined ? {} : { usage };
  return {
    slot: { ...slot, state, settledAt, ...usageField },
    changes: [
      {
        kind: "turn-state",
        turnId: slot.turnId,
        position: slot.position,
        state,
        settledAt,
        ...usageField,
      },
    ],
  };
}

function projectEvent(slot: ReadyTurnSlot, event: NativeOutputEvent): ProjectedTurn {
  if (slot.turnId !== event.turnId) return { slot, changes: [] };
  const payload = event.payload;
  if (payload.type === "model") return { slot, changes: [] };
  if (payload.type === "reset") return resetAttempt(slot, event, payload);
  if (payload.type === "terminal") return settleTurn(slot, event, payload);
  const startedAt = slot.startedAt ?? Math.floor(event.occurredAt);
  let projection: ProjectedTurn =
    slot.startedAt === undefined
      ? {
          slot: { ...slot, startedAt },
          changes: [
            {
              kind: "turn-state",
              turnId: slot.turnId,
              position: slot.position,
              state: slot.state ?? "running",
              startedAt,
            },
          ],
        }
      : { slot, changes: [] };
  const messageId = existingActivityMessage(slot, payload) ?? messageIdentity(event, payload);
  if (!slot.messages.some((message) => message.id === messageId))
    projection = insertMessage(projection, event, payload);
  switch (payload.type) {
    case "resource":
      return updatePart(projection, messageId, 0, {
        type: "data-resource",
        id: payload.resourceId,
        data: {
          resourceId: payload.resourceId,
          name: payload.filename,
          mediaType: payload.mediaType,
          size: payload.size,
          state: "ready",
        },
      });
    case "text":
    case "input":
      return projectText(projection, messageId, payload.text);
    case "activity":
      return projectActivity(projection, messageId, payload);
    case "compaction":
      return projectCompaction(projection, messageId, payload);
  }
}

export interface NativeOutputProjection extends ProjectedTurn {
  readonly projection: NativeOutputProjectionState;
}

function recordPart(
  parts: NativePartProvenance[],
  partIndex: number,
  part: DisplayPart,
  ordinal: number,
  incomplete: boolean,
): NativePartProvenance[] {
  const previous = parts.find((entry) => entry.partIndex === partIndex);
  if (part.type === "text")
    return [
      ...parts.filter((entry) => entry.partIndex !== partIndex),
      {
        kind: "text",
        partIndex,
        createdOrdinal: ordinal,
        ...(incomplete ? { incomplete: true } : {}),
      },
    ];
  const versions = previous?.kind === "data" ? previous.versions : [];
  return [
    ...parts.filter((entry) => entry.partIndex !== partIndex),
    { kind: "data", partIndex, versions: [...versions, { ordinal, part }] },
  ];
}

function recordAppendText(
  parts: NativePartProvenance[],
  partIndex: number,
  priorLength: number,
  appendedLength: number,
  ordinal: number,
  incomplete: boolean,
): NativePartProvenance[] {
  const previous = parts.find((entry) => entry.partIndex === partIndex);
  if (previous?.kind !== "text") return parts;
  const baseSegments = previous.segments ?? [
    {
      ordinal: previous.createdOrdinal,
      length: priorLength,
      ...(previous.incomplete ? { incomplete: true } : {}),
    },
  ];
  const segments = [
    ...baseSegments,
    { ordinal, length: appendedLength, ...(incomplete ? { incomplete: true } : {}) },
  ];
  const anyIncomplete = previous.incomplete === true || incomplete;
  return [
    ...parts.filter((entry) => entry.partIndex !== partIndex),
    {
      kind: "text",
      partIndex,
      createdOrdinal: previous.createdOrdinal,
      ...(anyIncomplete ? { incomplete: true } : {}),
      segments,
    },
  ];
}

function recordAppendTextChange(
  messages: NativeOutputProjectionState["messages"],
  priorSlot: ReadyTurnSlot,
  change: Extract<LiveUpdate["changes"][number], { kind: "append-text" }>,
  ordinal: number,
  incomplete: boolean,
): NativeOutputProjectionState["messages"] {
  const priorPart = priorSlot.messages.find((item) => item.id === change.messageId)?.parts[
    change.partIndex
  ];
  const priorLength = priorPart?.type === "text" ? priorPart.text.length : 0;
  return messages.map((message) =>
    message.messageId === change.messageId
      ? {
          ...message,
          createdOrdinal: Math.min(message.createdOrdinal, ordinal),
          parts: recordAppendText(
            message.parts,
            change.partIndex,
            priorLength,
            change.text.length,
            ordinal,
            incomplete,
          ),
        }
      : message,
  );
}

function recordProjection(
  prior: NativeOutputProjectionState,
  priorSlot: ReadyTurnSlot,
  changes: LiveUpdate["changes"],
  event: NativeOutputEvent,
): NativeOutputProjectionState {
  const ordinal = event.ordinal;
  const incomplete = event.payload.type === "text" && event.payload.incomplete;
  let messages = prior.messages;
  for (const change of changes) {
    if (change.kind === "append-message") {
      messages = [
        ...messages,
        {
          messageId: change.message.id,
          createdOrdinal: ordinal,
          parts: [],
          initialPhase: change.message.metadata?.phase,
          unspecifiedPhase: event.payload.type === "text" && event.payload.phase === "unspecified",
        },
      ];
      continue;
    }
    if (change.kind === "remove-message") {
      messages = messages.filter((message) => message.messageId !== change.messageId);
      continue;
    }
    if (change.kind === "append-text") {
      messages = recordAppendTextChange(messages, priorSlot, change, ordinal, incomplete);
      continue;
    }
    if (change.kind !== "set-part") continue;
    messages = messages.map((message) =>
      message.messageId === change.messageId
        ? {
            ...message,
            createdOrdinal: Math.min(message.createdOrdinal, ordinal),
            parts: recordPart(message.parts, change.partIndex, change.part, ordinal, incomplete),
          }
        : message,
    );
  }
  return { version: 1, messages };
}

function retainedPart(
  part: NativePartProvenance,
  ordinal: number,
): NativePartProvenance | undefined {
  if (part.kind === "text") {
    if (!part.segments) return part.createdOrdinal <= ordinal ? part : undefined;
    const segments = part.segments.filter((segment) => segment.ordinal <= ordinal);
    const first = segments[0];
    if (!first) return undefined;
    const incomplete = segments.some((segment) => segment.incomplete === true);
    return {
      kind: "text",
      partIndex: part.partIndex,
      createdOrdinal: first.ordinal,
      ...(incomplete ? { incomplete: true } : {}),
      ...(segments.length > 1 ? { segments } : {}),
    };
  }
  const versions = part.versions.filter((version) => version.ordinal <= ordinal);
  if (versions.length === 0) return undefined;
  return { ...part, versions };
}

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

function sliceRetainedText(
  text: string,
  segments: NonNullable<Extract<NativePartProvenance, { kind: "text" }>["segments"]>,
  ordinal: number,
): string | undefined {
  let offset = 0;
  let dropped = false;
  let kept = "";
  for (const segment of segments) {
    const end = offset + segment.length;
    if (segment.ordinal <= ordinal) kept += text.slice(offset, end);
    else dropped = true;
    offset = end;
  }
  return dropped ? kept : undefined;
}

function rollbackPartValue(
  current: DisplayPart,
  previous: NativePartProvenance,
  part: NativePartProvenance,
  ordinal: number,
): DisplayPart {
  if (part.kind === "text") {
    if (previous.kind !== "text" || !previous.segments || current.type !== "text") return current;
    const retainedText = sliceRetainedText(current.text, previous.segments, ordinal);
    if (retainedText === undefined || retainedText === current.text) return current;
    return { type: "text", text: retainedText };
  }
  if (previous.kind === "data" && previous.versions.length === part.versions.length) return current;
  return part.versions.at(-1)?.part ?? current;
}

function rollbackMessageParts(
  message: DisplayMessage,
  provenance: NativeOutputProjectionState["messages"][number],
  ordinal: number,
): { parts: DisplayPart[]; retained: NativePartProvenance[] } {
  const tracked = new Map(provenance.parts.map((part) => [part.partIndex, part]));
  const parts: DisplayPart[] = [];
  const retained: NativePartProvenance[] = [];
  for (const [index, current] of message.parts.entries()) {
    const previous = tracked.get(index);
    if (!previous) {
      parts.push(current);
      continue;
    }
    const part = retainedPart(previous, ordinal);
    if (!part) continue;
    retained.push({ ...part, partIndex: parts.length });
    parts.push(rollbackPartValue(current, previous, part, ordinal));
  }
  const last = retained.at(-1);
  if (!last) return { parts: [], retained };
  const end = last.partIndex + 1;
  return {
    parts: [
      ...parts.slice(0, end),
      ...parts.slice(end).filter((part) => part.type === "data-reactions"),
    ],
    retained,
  };
}

function applyRolledBackParts(
  output: ProjectedTurn,
  index: number,
  message: DisplayMessage,
  parts: DisplayPart[],
): ProjectedTurn {
  const changes: LiveUpdate["changes"] = [];
  const target = {
    turnId: output.slot.turnId,
    position: output.slot.position,
    messageId: message.id,
  };
  if (parts.length < message.parts.length)
    changes.push({ kind: "truncate-parts", ...target, length: parts.length });
  for (const [partIndex, part] of parts.entries()) {
    if (part === message.parts[partIndex]) continue;
    changes.push({ kind: "set-part", ...target, partIndex, part });
  }
  if (changes.length === 0) return output;
  return {
    slot: {
      ...output.slot,
      messages: output.slot.messages.with(index, { ...message, parts }),
    },
    changes: [...output.changes, ...changes],
  };
}

function rollbackToFrontier(
  slot: ReadyTurnSlot,
  prior: NativeOutputProjectionState,
  ordinal: number,
): NativeOutputProjection {
  let output: ProjectedTurn = { slot, changes: [] };
  const messages: NativeOutputProjectionState["messages"] = [];
  for (const provenance of prior.messages) {
    const index = output.slot.messages.findIndex((message) => message.id === provenance.messageId);
    const message = output.slot.messages[index];
    if (!message) continue;
    if (provenance.createdOrdinal > ordinal) {
      output = {
        slot: { ...output.slot, messages: output.slot.messages.toSpliced(index, 1) },
        changes: [
          ...output.changes,
          {
            kind: "remove-message",
            turnId: slot.turnId,
            position: slot.position,
            messageId: message.id,
          },
        ],
      };
      continue;
    }
    const { parts, retained } = rollbackMessageParts(message, provenance, ordinal);
    output = applyRolledBackParts(output, index, message, parts);
    output = updateMetadata(output, message.id, {
      ...(provenance.initialPhase ? { phase: provenance.initialPhase } : {}),
      incomplete: retained.some((part) => part.kind === "text" && part.incomplete === true),
    });
    messages.push({ ...provenance, parts: retained });
  }
  const { settledAt: _settledAt, usage: _usage, ...runningSlot } = output.slot;
  return {
    slot: { ...runningSlot, state: "running" },
    changes: [
      ...output.changes,
      { kind: "turn-state", turnId: slot.turnId, position: slot.position, state: "running" },
    ],
    projection: { version: 1, messages },
  };
}

function updateMetadata(
  projection: ProjectedTurn,
  messageId: string,
  metadata: { phase?: "commentary" | "final"; incomplete?: boolean },
): ProjectedTurn {
  const index = projection.slot.messages.findIndex((message) => message.id === messageId);
  const message = projection.slot.messages[index];
  if (!message) return projection;
  const phaseChanged = metadata.phase !== undefined && metadata.phase !== message.metadata?.phase;
  const incompleteChanged =
    metadata.incomplete !== undefined &&
    metadata.incomplete !== (message.metadata?.incomplete ?? false);
  if (!phaseChanged && !incompleteChanged) return projection;
  const patch = {
    ...(phaseChanged ? { phase: metadata.phase } : {}),
    ...(incompleteChanged ? { incomplete: metadata.incomplete } : {}),
  };
  return {
    slot: {
      ...projection.slot,
      messages: projection.slot.messages.with(index, {
        ...message,
        metadata: { ...message.metadata, ...patch },
      }),
    },
    changes: [
      ...projection.changes,
      {
        kind: "message-meta",
        turnId: projection.slot.turnId,
        position: projection.slot.position,
        messageId,
        metadata: patch,
      },
    ],
  };
}

function splitBySteer(messages: readonly DisplayMessage[]): DisplayMessage[][] {
  const segments: DisplayMessage[][] = [[]];
  for (const message of messages) {
    if (message.role === "user" && message.metadata?.inputMode === "steer") {
      segments.push([]);
      continue;
    }
    segments.at(-1)!.push(message);
  }
  return segments;
}

function normalizeSegmentFinalPhase(
  projection: ProjectedTurn,
  segment: readonly DisplayMessage[],
  unspecified: ReadonlySet<string>,
  trailingOnly: boolean,
): ProjectedTurn {
  if (
    segment.some(
      (message) =>
        message.role === "assistant" &&
        message.metadata?.phase === "final" &&
        !message.metadata.inputId,
    )
  )
    return projection;
  let candidates = segment;
  if (trailingOnly) {
    const lastActivity = segment.findLastIndex((message) =>
      message.parts.some((part) => part.type === "data-activity"),
    );
    candidates = segment.slice(lastActivity + 1);
  }
  const last = candidates.findLast(
    (message) => unspecified.has(message.id) && message.parts.some((part) => part.type === "text"),
  );
  return last ? updateMetadata(projection, last.id, { phase: "final" }) : projection;
}

function normalizeFinalPhase(
  projection: ProjectedTurn,
  prior: NativeOutputProjectionState,
): ProjectedTurn {
  const unspecified = new Set(
    prior.messages
      .filter((message) => message.unspecifiedPhase)
      .map((message) => message.messageId),
  );
  if (unspecified.size === 0) return projection;
  const segments = splitBySteer(projection.slot.messages);
  let output = projection;
  for (const [index, segment] of segments.entries()) {
    output = normalizeSegmentFinalPhase(output, segment, unspecified, index < segments.length - 1);
  }
  return output;
}

export function projectNativeOutput(
  slot: ReadyTurnSlot,
  event: NativeOutputEvent,
  prior: NativeOutputProjectionState = { version: 1, messages: [] },
): NativeOutputProjection {
  if (slot.turnId !== event.turnId) return { slot, changes: [], projection: prior };
  if (event.payload.type === "reset" && event.payload.retainThroughOrdinal !== undefined)
    return rollbackToFrontier(slot, prior, event.payload.retainThroughOrdinal);
  if (event.payload.type === "text" && event.payload.text.length === 0)
    return { slot, changes: [], projection: prior };
  let output = projectEvent(slot, event);
  if (event.payload.type === "text" && event.payload.incomplete)
    output = updateMetadata(output, messageIdentity(event, event.payload), { incomplete: true });
  if (event.payload.type === "terminal" && event.payload.state === "complete")
    output = normalizeFinalPhase(output, prior);
  return { ...output, projection: recordProjection(prior, slot, output.changes, event) };
}
