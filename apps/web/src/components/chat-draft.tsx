import type { NativeRpcOutputs } from "@stanley2058/lilac-client-protocol";
import { referencedAttachment } from "../attachment-reference";
import { DRAFT_TEXT_LIMIT, type WithdrawnInput } from "../cache";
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

export const draftText = (draft: Draft) => draft.text;

/**
 * A local conversation without its draft. Typing replaces the draft on every keystroke, so a
 * shallow-compared selector over this keeps the conversation from rerendering.
 */
export const localThreadSettings = (thread: DraftThread | undefined) => {
  if (!thread) return undefined;
  const { draft: _draft, ...settings } = thread;
  return settings;
};
export const localDraftSummary = (thread: DraftThread | undefined) =>
  thread && summarizeDraft(thread.draft);

export type DraftTextSource = {
  local: boolean;
  threadId: string;
  options: ReturnType<typeof composerDraftOptions>;
  initialData?: Draft;
};

/** Reads the draft text, so typing rerenders the composer instead of the whole conversation. */
export function DraftComposer({
  source,
  ...props
}: Omit<ComposerProps, "text"> & { source: DraftTextSource }) {
  const { drafts } = useWorkspace();
  const localText = useStore(drafts, (state) =>
    source.local ? (state.localDrafts.get(source.threadId)?.draft.text ?? "") : "",
  );
  const saved = useQuery({
    ...source.options,
    initialData: source.initialData,
    enabled: !source.local,
    select: draftText,
  });
  return <Composer {...props} text={source.local ? localText : (saved.data ?? "")} />;
}
