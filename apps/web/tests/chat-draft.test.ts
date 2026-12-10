import { describe, expect, test } from "bun:test";
import { shallow } from "zustand/shallow";
import {
  emptyDraft,
  hasComposerDraft,
  localDraftSummary,
  localThreadSettings,
  queuedComposerDraft,
} from "../src/components/chat-draft";
import {
  resolveComposerAttachments,
  restoreMessageAttachments,
} from "../src/components/composer-markdown";
import { newDraftThread } from "../src/draft-thread";

test("a queued message requires an empty composer", () => {
  expect(hasComposerDraft(emptyDraft)).toBe(false);
  for (const draft of [
    { text: "Keep this draft" },
    { attachments: ["photo"] },
    { skillIds: ["skill"] },
    { commandId: "command" },
    { savedText: "Prior text" },
  ])
    expect(hasComposerDraft({ ...emptyDraft, ...draft })).toBe(true);
});

test("a withdrawn draft retains full text, selections, and editable file chips", () => {
  const text = "Full queued text ".repeat(300).trim();
  const attachment = {
    id: "paste",
    name: "pasted-text.txt",
    mediaType: "text/plain",
    size: 80_000,
  };
  const sent = `${text}\n\n[pasted-text.txt](/api/resources/paste)`;
  const draft = queuedComposerDraft(
    {
      text: sent,
      skillIds: ["example-skill"],
      command: { id: "operation", arguments: "" },
      attachments: [attachment],
    },
    { restoreMessageAttachments, resolveComposerAttachments },
  );
  const key = draft.attachments[0]!;
  expect(draft.attachmentReferences).toEqual([
    { key, resourceId: "paste", name: "pasted-text.txt", type: "text/plain", size: 80_000 },
  ]);
  expect(draft.skillIds).toEqual(["example-skill"]);
  expect(draft.commandId).toBe("operation");
  expect(resolveComposerAttachments(draft.text, new Map([[key, "paste"]]))).toBe(sent);

  const attachmentOnly = queuedComposerDraft(
    { text: "", skillIds: [], attachments: [attachment] },
    { restoreMessageAttachments, resolveComposerAttachments },
  );
  expect(
    resolveComposerAttachments(
      attachmentOnly.text,
      new Map([[attachmentOnly.attachments[0]!, "paste"]]),
    ).trim(),
  ).toBe("[pasted-text.txt](/api/resources/paste)");
});

test("a cap-sized Native message holds its file outside the editor's text", () => {
  const text = "x".repeat(65_536);
  const attachment = { id: "file", name: "notes.txt", mediaType: "text/plain", size: 12 };
  const draft = queuedComposerDraft(
    { text, skillIds: [], attachments: [attachment] },
    { restoreMessageAttachments, resolveComposerAttachments },
  );
  expect(draft.text).toBe(text);
  expect(draft.attachmentReferences).toMatchObject([{ resourceId: "file", separate: true }]);
});

describe("local conversation selectors", () => {
  test("typing more text keeps both selections shallow-equal", () => {
    const thread = { ...newDraftThread(), draft: { text: "h", skillIds: [], attachments: [] } };
    const typed = { ...thread, draft: { ...thread.draft, text: "hello" } };
    expect(shallow(localThreadSettings(thread), localThreadSettings(typed))).toBe(true);
    expect(shallow(localDraftSummary(thread), localDraftSummary(typed))).toBe(true);
  });

  test("the summary changes when the draft gains its first text", () => {
    const thread = newDraftThread();
    const typed = { ...thread, draft: { ...thread.draft, text: "h" } };
    expect(shallow(localDraftSummary(thread), localDraftSummary(typed))).toBe(false);
  });
});
