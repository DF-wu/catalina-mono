import type { NativeRpcOutputs } from "@stanley2058/lilac-client-protocol";
import { referencedAttachment } from "../attachment-reference";
import { DRAFT_TEXT_LIMIT, type WithdrawnInput } from "../cache";
import { memo } from "react";
import { useStore } from "zustand";
import { useQuery } from "@tanstack/react-query";
import type { DraftThread } from "../draft-thread";
import { composerDraftOptions } from "../queries";
import { useWorkspace } from "../workspace-context";
import { Composer, type ComposerProps } from "./Composer";
import type { UploadReference } from "../types";

export type Draft = {
  text: string;
  skillIds: string[];
  commandId?: string;
  withdrawnInput?: WithdrawnInput;
  attachments: string[];
  attachmentReferences?: readonly UploadReference[];
  savedText?: string;
};

export const emptyDraft: Draft = { text: "", skillIds: [], attachments: [] };

export function hasComposerDraft(draft: Draft): boolean {
  return !!(
    draft.text ||
    draft.attachments.length ||
    draft.skillIds.length ||
    draft.commandId ||
    draft.savedText
  );
}

export function queuedComposerDraft(
  input: NativeRpcOutputs["runs"]["withdrawQueued"],
  editor: Pick<
    typeof import("./composer-markdown"),
    "restoreLinkedMessageAttachments" | "resolveComposerAttachments"
  >,
): Draft {
  const references = input.attachments.map((resource) => ({
    key: crypto.randomUUID(),
    resourceId: resource.id,
    name: resource.name,
    type: resource.mediaType,
    size: resource.size,
  }));
  const byResource = new Map(
    references.map((reference) => [reference.resourceId, referencedAttachment(reference)]),
  );
  const { text, linkedKeys } = references.length
    ? editor.restoreLinkedMessageAttachments(input.text, byResource)
    : { text: input.text, linkedKeys: new Set<string>() };
  const overflow =
    linkedKeys.size > 0 &&
    (text.length > DRAFT_TEXT_LIMIT ||
      editor.resolveComposerAttachments(
        text,
        new Map(references.map((reference) => [reference.key, reference.resourceId])),
      ).length > DRAFT_TEXT_LIMIT);
  return {
    text: overflow ? input.text : text,
    skillIds: input.skillIds,
    commandId: input.command?.id,
    withdrawnInput: { text: input.text, commandArguments: input.command?.arguments },
    attachments: references.map((reference) => reference.key),
    attachmentReferences: references.map((reference) =>
      overflow || !linkedKeys.has(reference.key) ? { ...reference, separate: true } : reference,
    ),
  };
}
/** What the conversation needs from a draft. Typing changes only the text, which the composer reads. */
export type DraftSummary = Omit<Draft, "text"> & { hasText: boolean };
export const summarizeDraft = ({ text, ...draft }: Draft): DraftSummary => ({
  ...draft,
  hasText: !!text.trim(),
});
export const emptySummary = summarizeDraft(emptyDraft);

/**
 * Typing replaces the draft on every keystroke, so a shallow-compared selector over this keeps the
 * conversation from rerendering.
 */
export const localThreadSettings = (thread: DraftThread | undefined) => {
  if (!thread) return undefined;
  const { draft: _draft, ...settings } = thread;
  return settings;
};
export const localDraftSummary = (thread: DraftThread | undefined) =>
  thread && summarizeDraft(thread.draft);

export function useDraftSource(
  threadId: string,
  draftKey: string,
  local: boolean,
  initial?: Draft,
) {
  const { scope, draftCache } = useWorkspace();
  return {
    local,
    threadId,
    options: {
      ...composerDraftOptions(scope, draftKey, draftCache),
      initialData: draftKey === threadId ? initial : undefined,
      enabled: !local,
    },
  };
}

/** Reads the draft text, so typing rerenders the composer instead of the whole conversation. */
export const DraftComposer = memo(function DraftComposer({
  source,
  ...props
}: Omit<ComposerProps, "draft"> & { source: ReturnType<typeof useDraftSource> }) {
  const { drafts } = useWorkspace();
  const localDraft = useStore(drafts, (state) =>
    source.local ? state.localDrafts.get(source.threadId)?.draft : undefined,
  );
  const saved = useQuery(source.options);
  // A paste and immediate send can both finish before Query notifies React.
  // Keep the new draft's identity even when the text is empty before and after.
  const draft = source.local ? localDraft : saved.data;
  return <Composer {...props} draft={draft ?? emptyDraft} />;
});
