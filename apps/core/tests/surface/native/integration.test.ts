import { Result } from "better-result";
import { projectNativeOutput } from "../../../src/surface/native/output-projection";
import { Attachment } from "../../../src/tool-server/tools/attachment";
import { readFile, rm } from "node:fs/promises";
import { MockLanguageModelV4, simulateReadableStream } from "ai/test";
import { describe, expect, spyOn, test } from "bun:test";
import type { NativeStore } from "../../../src/surface/native/store";
import { NativeSurfaceStore } from "../../../src/surface/native/store-surface";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import {
  completed,
  createNativeIntegrationFixture,
  integrationValue,
  nativeFixtureTextResponse,
  nativePrompt,
  turnSettled,
  waitForStore,
} from "./integration-fixture";
import { serializeCitation } from "@stanley2058/lilac-client-protocol";
import {
  nativeDeliveryState,
  recoverPreparedNativeSteers,
  RequestDeliverySqliteFailure,
} from "../../../src/surface/bridge/request-delivery";
import { EventPublishTransportFailed, lilacEventTypes } from "@stanley2058/lilac-event-bus";
import { withBusDeadline } from "../../helpers/real-core-bus";
import { projectAuthenticatedRequest } from "../../../src/surface/authenticated-request";

test("a skipped reply is silent and the next prompt retains its reason", async () => {
  const prompts: string[] = [];
  const reason = "The question was addressed to another participant.";
  const fixture = await createNativeIntegrationFixture({
    realBus: true,
    model: new MockLanguageModelV4({
      doStream: async ({ prompt }) => {
        prompts.push(JSON.stringify(prompt));
        if (prompts.length > 1)
          return nativeFixtureTextResponse("It was addressed to someone else.");
        return {
          stream: simulateReadableStream({
            chunks: [
              { type: "reasoning-start" as const, id: "thinking" },
              {
                type: "reasoning-delta" as const,
                id: "thinking",
                delta: "Another participant is answering.",
              },
              { type: "reasoning-end" as const, id: "thinking" },
              { type: "text-start" as const, id: "draft" },
              { type: "text-delta" as const, id: "draft", delta: "Draft reply." },
              { type: "text-end" as const, id: "draft" },
              {
                type: "tool-call" as const,
                toolName: "skip_reply",
                toolCallId: "skip-1",
                input: JSON.stringify({ reason }),
              },
              {
                type: "finish" as const,
                finishReason: { unified: "tool-calls" as const, raw: "tool-calls" },
                usage: {
                  inputTokens: { total: 0, noCache: 0, cacheRead: 0, cacheWrite: 0 },
                  outputTokens: { total: 0, text: 0, reasoning: 0 },
                },
              },
            ],
          }),
        };
      },
    }),
  });
  try {
    const { client } = fixture.connect();
    const thread = await client.threads.create({
      commandId: crypto.randomUUID(),
      title: "Silent turn",
    });
    const first = await client.inputs.submit(nativePrompt(thread.id, "Alex, can you check?"));
    await completed(fixture.store, first.inputId);
    await turnSettled(fixture.store, thread.id, first.turnId);
    expect(prompts).toHaveLength(1);
    const view = await client.threads.sync({ threadId: thread.id });
    expect(view.kind).toBe("window");
    if (view.kind === "window") {
      const parts = view.slots.flatMap((slot) =>
        slot.kind === "ready"
          ? slot.messages.filter((m) => m.role === "assistant").flatMap((m) => m.parts)
          : [],
      );
      expect(parts).toContainEqual(
        expect.objectContaining({
          type: "data-activity",
          data: expect.objectContaining({ kind: "thinking", state: "complete" }),
        }),
      );
      expect(parts.filter((part) => part.type === "text")).toEqual([]);
    }
    const next = await client.inputs.submit(nativePrompt(thread.id, "Why did you skip that?"));
    await completed(fixture.store, next.inputId);
    expect(prompts).toHaveLength(2);
    expect(prompts[1]!.split(reason)).toHaveLength(2);
  } finally {
    await fixture.close();
  }
});

test.each(["prompt", "followup"] as const)(
  "%s expands saved citations for the model while retaining the original display input",
  async (mode) => {
    const prompts: string[] = [];
    const started = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    const fixture = await createNativeIntegrationFixture({
      realBus: true,
      model: new MockLanguageModelV4({
        modelId: "citation-fixture",
        doStream: async ({ prompt }) => {
          prompts.push(JSON.stringify(prompt));
          if (mode === "followup" && prompts.length === 1) {
            started.resolve();
            await release.promise;
          }
          return nativeFixtureTextResponse("Quoted reply.");
        },
      }),
    });
    try {
      const { client } = fixture.connect();
      const thread = await client.threads.create({
        commandId: crypto.randomUUID(),
        title: "Citations",
      });
      if (mode === "followup") {
        await client.inputs.submit(nativePrompt(thread.id, "Begin"));
        await started.promise;
      }
      const link = serializeCitation({
        version: 1,
        threadId: thread.id,
        messageId: "removed-response",
        text: "The original saved claim.",
        comment: "Explain this claim.",
        start: 0,
        end: 25,
        prefix: "",
        suffix: "",
      });
      const receipt = await client.inputs.submit(nativePrompt(thread.id, link, mode));
      release.resolve();
      await completed(fixture.store, receipt.inputId);
      expect(prompts).toHaveLength(mode === "prompt" ? 1 : 2);
      expect(prompts.at(-1)).toContain("The original saved claim.");
      expect(prompts.at(-1)).toContain("Explain this claim.");
      expect(prompts.at(-1)).toContain("assistant_citations");
      expect(prompts.at(-1)).not.toContain("lilac-citation:");
      expect(fixture.store.getInput(receipt.inputId).unwrap().text).toBe(link);
    } finally {
      release.resolve();
      await fixture.close();
    }
  },
);

function maintenanceInputs(store: NativeStore, threadId: string, count = 17) {
  return Array.from({ length: count }, () => {
    const receipt = store.acceptInput("owner", nativePrompt(threadId, "Question")).unwrap();
    const input = store.getInput(receipt.inputId).unwrap();
    store.settleInput(input.id, "admitted").unwrap();
    store.markInputCompleted(input.id).unwrap();
    return input;
  }).sort((left, right) => (left.id < right.id ? -1 : left.id > right.id ? 1 : 0));
}

describe("native runtime integration", () => {
  test("routes model usage through native output into the synced turn", async () => {
    const fixture = await createNativeIntegrationFixture();
    try {
      const { client } = fixture.connect();
      const viewer = (await client.bootstrap.get({})).viewer;
      const thread = await client.threads.create({
        commandId: crypto.randomUUID(),
        title: "Token usage",
      });
      await client.inputs.submit(nativePrompt(thread.id, "Reply with usage"));
      await waitForStore(fixture.store, () => {
        const snapshot = integrationValue(fixture.store.sync(viewer.id, thread.id));
        return (
          snapshot.kind === "window" &&
          snapshot.slots.some((slot) => slot.kind === "ready" && slot.state === "complete")
        );
      });

      const snapshot = await client.threads.sync({ threadId: thread.id });
      if (snapshot.kind !== "window") throw new Error("Expected native window");
      expect(snapshot.slots).toContainEqual(
        expect.objectContaining({
          kind: "ready",
          state: "complete",
          usage: expect.objectContaining({ inputTokens: 0, outputTokens: 0, cacheReadTokens: 0 }),
        }),
      );
    } finally {
      await fixture.close();
    }
  });

  test("attachment.add_files stores native resources and links projected replies", async () => {
    let fixture: Awaited<ReturnType<typeof createNativeIntegrationFixture>>;
    let threadId = "";
    const model = new MockLanguageModelV4({
      doStream: async () => {
        const thread = fixture.store.getThreadRecord(threadId).unwrap();
        const tool = new Attachment({
          bus: fixture.bus,
          blobStore: fixture.blobs,
          outputLifecycle: {
            registerOutputHandle: () => {
              throw new Error("Native attachments must use native resources");
            },
          },
          nativeOutput: fixture.runtime.attachmentOutput,
        });
        const filename = path.join(fixture.workspaceRoot, "report.txt");
        await writeFile(filename, "native attachment bytes");
        const context = {
          requestId: thread.activeRunId!,
          requestClient: "native",
          sessionId: `native:${threadId}`,
          serverOwnedRequest: true,
          requestInitiator: { platform: "native" as const, userId: thread.starterId },
          requestInitiatorSessionId: threadId,
          cwd: fixture.workspaceRoot,
        };
        const denied = await tool.call(
          "attachment.add_files",
          { paths: [filename] },
          { context: { ...context, serverOwnedRequest: false } },
        );
        expect(denied.isErr()).toBe(true);
        const sent = await tool.call("attachment.add_files", { paths: [filename] }, { context });
        expect(sent.match({ ok: () => null, err: (error) => error })).toBeNull();
        await rm(filename);
        return nativeFixtureTextResponse("Attached report.");
      },
    });
    fixture = await createNativeIntegrationFixture({ realBus: true, model });
    try {
      const { client } = fixture.connect();
      const viewer = (await client.bootstrap.get({})).viewer;
      const thread = await client.threads.create({
        commandId: crypto.randomUUID(),
        title: "Attachments",
      });
      threadId = thread.id;
      const receipt = await client.inputs.submit(nativePrompt(threadId, "Create a report"));
      await completed(fixture.store, receipt.inputId);
      await waitForStore(fixture.store, () => {
        const snapshot = fixture.store.sync(viewer.id, threadId).unwrap();
        return (
          snapshot.kind === "window" &&
          snapshot.slots.some((slot) => slot.kind === "ready" && slot.state === "complete")
        );
      });
      const snapshot = await client.threads.sync({ threadId });
      if (snapshot.kind !== "window") throw new Error("Expected native window");
      const parts = snapshot.slots.flatMap((slot) =>
        slot.kind === "ready" ? slot.messages.flatMap((message) => message.parts) : [],
      );
      const resource = parts.find((part) => part.type === "data-resource");
      expect(resource?.data).toMatchObject({ name: "report.txt", state: "ready" });
      if (!resource) throw new Error("Missing native resource");
      const upload = fixture.store.readUpload(viewer.id, resource.data.resourceId).unwrap();
      expect(upload.published).toBe(true);
      const access = fixture.runtime.resources.scopedAccess(viewer.id);
      await mkdir(path.join(fixture.workspaceRoot, "downloads"));
      const materialized = (
        await access.materialize(upload.resourceUri!, {
          targetDirectory: path.join(fixture.workspaceRoot, "downloads"),
          maxBytes: 1024,
        })
      ).unwrap();
      expect(await readFile(materialized.path, "utf8")).toBe("native attachment bytes");
      const links = fixture.store.listProjectedMessageLinks().unwrap();
      expect(links).toHaveLength(1);
      expect(links[0]!.messageIds).toHaveLength(2);
      expect(fixture.transcript.listRecentAgentWrites({ client: "native" })).toHaveLength(1);
      expect(fixture.fatalErrors).toEqual([]);
    } finally {
      await fixture.close();
    }
  });

  test("a subagent reads resources from its user's thread without verified ingress", async () => {
    const fixture = await createNativeIntegrationFixture();
    try {
      const { client } = fixture.connect();
      const viewer = (await client.bootstrap.get({})).viewer;
      const thread = await client.threads.create({
        commandId: crypto.randomUUID(),
        title: "Parent files",
      });
      const bytes = new TextEncoder().encode("parent file");
      const reserved = integrationValue(
        fixture.runtime.resources.reserve(viewer.id, {
          threadId: thread.id,
          filename: "notes.txt",
          mediaType: "text/plain",
          size: bytes.byteLength,
        }),
      );
      const ready = integrationValue(
        await fixture.runtime.resources.upload(viewer.id, reserved.id, new Response(bytes).body!),
      );
      integrationValue(
        fixture.store.upsertUser({
          id: "bob",
          role: "participant",
          providerId: "bob",
          displayName: "bob",
          toolMode: "full",
        }),
      );
      const child = {
        requestId: `sub:native:${thread.id}:parent:child`,
        sessionId: `sub:native:${thread.id}:named:reader`,
        requestClient: "unknown",
        subagentProfile: "full",
        requestInitiator: { platform: "native" as const, userId: viewer.id },
        requestInitiatorSessionId: thread.id,
      };

      const access = fixture.runtime.resourceAccessForContext(child);
      if (!access) throw new Error("Expected subagent resource access");
      expect(access.describe(ready.resourceUri!).isOk()).toBe(true);
      expect(
        fixture.runtime.resourceAccessForContext({
          ...child,
          requestInitiator: { platform: "native", userId: "bob" },
        }),
      ).toBeUndefined();
      expect(
        fixture.runtime.resourceAccessForContext({
          ...child,
          requestClient: "native",
          sessionId: `native:${thread.id}`,
          subagentProfile: undefined,
          serverOwnedRequest: false,
        }),
      ).toBeUndefined();
    } finally {
      await fixture.close();
    }
  });

  test("maintenance yields between pages, finishes one pass and prunes only missing refs", async () => {
    const fixture = await createNativeIntegrationFixture();
    const { store, transcript, runtime } = fixture;
    const read = spyOn(NativeSurfaceStore.prototype, "readMessage");
    try {
      const replies = Array.from({ length: 35 }, (_, index) => {
        const thread = store.createThread("owner", { commandId: `create-${index}` }).unwrap();
        const receipt = store.acceptInput("owner", nativePrompt(thread.id, "Question")).unwrap();
        const input = store.getInput(receipt.inputId).unwrap();
        store.settleInput(input.id, "admitted").unwrap();
        store.markInputCompleted(input.id).unwrap();
        const messageId = `answer-${index}`;
        store
          .appendMessage(thread.id, 0, input.turnId!, {
            id: messageId,
            role: "assistant",
            metadata: { authorId: "lilac" },
            parts: [{ type: "text", text: "Answer" }],
          })
          .unwrap();
        return { requestId: input.requestId, channelId: thread.id, messageId };
      });
      const progress: (number | string)[] = [];
      const readPage = store.projectedMessageLinkPage.bind(store);
      spyOn(store, "projectedMessageLinkPage").mockImplementation((cursor) => {
        const page = readPage(cursor);
        if (page.isErr()) return page;
        progress.push(page.value.links.length);
        if (page.value.next) setImmediate(() => progress.push("yield"));
        return page;
      });
      const refs = () => replies.map((entry) => transcript.listSurfaceMessagesForRequest(entry));
      const write = spyOn(transcript, "linkSurfaceMessagesToRequest");
      (await runtime.maintain()).unwrap();
      expect(write).toHaveBeenCalledTimes(35);
      expect(progress).toEqual([16, "yield", 16, "yield", 3]);
      const expected = replies.map(({ channelId, messageId }) => [
        { platform: "native" as const, channelId, messageId },
      ]);
      expect(refs()).toEqual(expected);
      progress.length = 0;
      write.mockClear();
      (await runtime.maintain()).unwrap();
      expect(write).not.toHaveBeenCalled();
      expect(progress).toEqual([16, "yield", 16, "yield", 3]);
      expect(refs()).toEqual(expected);
      expect(read).not.toHaveBeenCalled();

      const { requestId, channelId, messageId } = replies[0]!;
      transcript
        .saveRequestTranscript({
          requestId,
          sessionId: `native:${channelId}`,
          requestClient: "native",
          messages: [],
          finalText: "Answer",
        })
        .unwrap();
      const ref = { platform: "native" as const, channelId, messageId };
      expect(transcript.getTranscriptBySurfaceMessage(ref).unwrap()?.requestId).toBe(requestId);
      store.updateSurfaceMessage("owner", channelId, messageId, null).unwrap();
      store
        .postMessage("owner", channelId, {
          id: "standalone",
          role: "assistant",
          parts: [{ type: "text", text: "Keep" }],
        })
        .unwrap();
      const last = { ...ref, messageId: "standalone" };
      transcript.linkSurfaceMessagesToRequest({ requestId, created: [last], last });
      (await runtime.maintain()).unwrap();
      expect(transcript.listSurfaceMessagesForRequest({ requestId })).toEqual([last]);
    } finally {
      read.mockRestore();
      await fixture.close();
    }
  });

  test("maintenance prunes a later-page reply deleted while yielding between pages", async () => {
    const fixture = await createNativeIntegrationFixture();
    const { store, transcript, runtime } = fixture;
    try {
      const thread = store.createThread("owner", { commandId: "source" }).unwrap();
      const replies = maintenanceInputs(store, thread.id, 33).map((input, index) => {
        const messageId = `answer-${index}`;
        store
          .appendMessage(thread.id, 0, input.turnId!, {
            id: messageId,
            role: "assistant",
            metadata: { authorId: "lilac" },
            parts: [{ type: "text", text: "Answer" }],
          })
          .unwrap();
        return { requestId: input.requestId, channelId: thread.id, messageId };
      });
      (await runtime.maintain()).unwrap();
      const last = replies.at(-1)!;
      transcript
        .saveRequestTranscript({
          requestId: last.requestId,
          sessionId: `native:${thread.id}`,
          requestClient: "native",
          messages: [],
          finalText: "Answer",
        })
        .unwrap();
      const ref = { platform: "native" as const, channelId: thread.id, messageId: last.messageId };
      expect(transcript.getTranscriptBySurfaceMessage(ref).unwrap()?.requestId).toBe(
        last.requestId,
      );
      const page = store.projectedMessageLinkPage.bind(store);
      spyOn(store, "projectedMessageLinkPage").mockImplementationOnce((cursor) => {
        const result = page(cursor);
        setImmediate(() =>
          store.updateSurfaceMessage("owner", thread.id, last.messageId, null).unwrap(),
        );
        return result;
      });
      (await runtime.maintain()).unwrap();
      expect(transcript.listSurfaceMessagesForRequest({ requestId: last.requestId })).toEqual([]);
    } finally {
      await fixture.close();
    }
  });

  test("maintenance matches active refs by channel and never revives a tombstoned reply", async () => {
    const fixture = await createNativeIntegrationFixture();
    const { store, transcript, runtime } = fixture;
    try {
      const thread = store.createThread("owner", { commandId: "source" }).unwrap();
      const other = store.createThread("owner", { commandId: "other" }).unwrap();
      const receipt = store.acceptInput("owner", nativePrompt(thread.id, "Question")).unwrap();
      const input = store.getInput(receipt.inputId).unwrap();
      const { requestId } = input;
      store.settleInput(input.id, "admitted").unwrap();
      store.markInputCompleted(input.id).unwrap();
      store
        .appendMessage(thread.id, 0, input.turnId!, {
          id: "reply",
          role: "assistant",
          metadata: { authorId: "lilac" },
          parts: [{ type: "text", text: "Answer" }],
        })
        .unwrap();
      const unrelated = { platform: "native" as const, channelId: other.id, messageId: "reply" };
      const current = { ...unrelated, channelId: thread.id };
      transcript.linkSurfaceMessagesToRequest({ requestId, created: [unrelated], last: unrelated });
      (await runtime.maintain()).unwrap();
      expect(transcript.listSurfaceMessagesForRequest({ requestId })).toEqual([unrelated, current]);
      transcript.unlinkSurfaceMessage(current).unwrap();
      (await runtime.maintain()).unwrap();
      expect(transcript.listSurfaceMessagesForRequest({ requestId })).toEqual([unrelated]);
    } finally {
      await fixture.close();
    }
  });

  test("maintenance stops at the page boundary before accessing closed stores", async () => {
    const fixture = await createNativeIntegrationFixture();
    const { store, runtime } = fixture;
    const schedule = globalThis.setImmediate;
    const paused = Promise.withResolvers<() => void>();
    let closing: Promise<void> | undefined;
    try {
      const thread = store.createThread("owner", { commandId: "source" }).unwrap();
      maintenanceInputs(store, thread.id);
      const page = spyOn(store, "projectedMessageLinkPage");
      const reconcile = spyOn(runtime.resources, "reconcileReferences");
      const prune = spyOn(store, "pruneReplay");
      const immediate = spyOn(globalThis, "setImmediate").mockImplementationOnce(
        Object.assign((resume: () => void) => schedule(() => paused.resolve(resume)), schedule),
      );
      const maintenance = runtime.maintain();
      const resume = await paused.promise.finally(() => immediate.mockRestore());
      closing = fixture.close();
      await closing;
      resume();
      (await maintenance).unwrap();
      (await runtime.maintain()).unwrap();
      expect(page).toHaveBeenCalledTimes(1);
      expect(reconcile).not.toHaveBeenCalled();
      expect(prune).not.toHaveBeenCalled();
    } finally {
      if (!closing) await fixture.close();
    }
  });

  test("maintenance checks a mixed send before its input page and catches a late reply next pass", async () => {
    const fixture = await createNativeIntegrationFixture();
    const { store, transcript, runtime } = fixture;
    const clock = spyOn(performance, "now").mockReturnValue(0);
    const lookup = spyOn(NativeSurfaceStore.prototype, "missingMessageIds");
    try {
      const thread = store.createThread("owner", { commandId: "source" }).unwrap();
      const inputs = maintenanceInputs(store, thread.id);
      const first = inputs[0]!;
      const last = inputs.at(-1)!;
      const message = (id: string) => ({
        id,
        role: "assistant" as const,
        metadata: { authorId: "lilac" },
        parts: [{ type: "text" as const, text: id }],
      });
      store.appendMessage(thread.id, 0, last.turnId!, message("reply")).unwrap();
      store.queueSurfaceSend("owner", thread.id, last.requestId, message("send"), true).unwrap();
      store.settleSurfaceSends(last.requestId).unwrap();
      runtime.flushSurfaceSends().unwrap();
      lookup.mockClear();
      const refs = (requestId: string) =>
        transcript.listSurfaceMessagesForRequest({ requestId }).map((ref) => ref.messageId);
      const page = store.projectedMessageLinkPage.bind(store);
      spyOn(store, "projectedMessageLinkPage").mockImplementationOnce((cursor) => {
        clock.mockReturnValue(6_000);
        return page(cursor);
      });
      (await runtime.maintain()).unwrap();
      expect(lookup).toHaveBeenCalledWith(
        "owner",
        thread.id,
        new Map([
          ["reply", last.requestId],
          ["send", last.requestId],
        ]),
      );
      expect(refs(last.requestId).sort()).toEqual(["reply", "send"]);
      store.appendMessage(thread.id, 0, first.turnId!, message("late")).unwrap();
      (await runtime.maintain()).unwrap();
      expect(refs(first.requestId)).toEqual([]);
      (await runtime.maintain()).unwrap();
      expect(refs(first.requestId)).toEqual(["late"]);
      expect(refs(last.requestId).sort()).toEqual(["reply", "send"]);
    } finally {
      lookup.mockRestore();
      clock.mockRestore();
      await fixture.close();
    }
  });

  test("maintenance resolves a send and a later-page reply without parsing unrelated turns", async () => {
    let db!: import("bun:sqlite").Database;
    const fixture = await createNativeIntegrationFixture({
      seed: (_store, _transcript, database) => {
        db = database;
      },
    });
    const { store, transcript, runtime } = fixture;
    try {
      const thread = store.createThread("owner", { commandId: "mixed" }).unwrap();
      const { requestId, turnId } = maintenanceInputs(store, thread.id).at(-1)!;
      store
        .appendMessage(thread.id, 0, turnId!, {
          id: "reply",
          role: "assistant",
          metadata: { authorId: "lilac" },
          parts: [{ type: "text", text: "Answer" }],
        })
        .unwrap();
      store
        .queueSurfaceSend(
          "owner",
          thread.id,
          "send-origin",
          {
            id: "send",
            role: "assistant",
            parts: [{ type: "text", text: "Send" }],
          },
          false,
          { transcriptRequestId: requestId },
        )
        .unwrap();
      store.settleSurfaceSends("send-origin").unwrap();
      runtime.flushSurfaceSends().unwrap();
      const ids = () =>
        transcript.listSurfaceMessagesForRequest({ requestId }).map((ref) => ref.messageId);
      expect(ids()).toEqual(["reply", "send"]);
      db.run(
        "INSERT INTO native_records VALUES ('turn','unrelated',?,-1,9007199254740991,1,'{malformed')",
        [thread.id],
      );
      (await runtime.maintain()).unwrap();
      expect(ids()).toEqual(["reply", "send"]);
      db.run("DELETE FROM native_records WHERE kind='turn' AND id='unrelated'");
      store.updateSurfaceMessage("owner", thread.id, "send", null).unwrap();
      (await runtime.maintain()).unwrap();
      expect(ids()).toEqual(["reply"]);
      (await runtime.maintain()).unwrap();
      expect(ids()).toEqual(["reply"]);
    } finally {
      await fixture.close();
    }
  });

  test.each(["maintenance", "immediate alias"])("%s protects a live checkpoint", async (mode) => {
    const fixture = await createNativeIntegrationFixture();
    const { store, transcript, runtime } = fixture;
    const clock = spyOn(performance, "now").mockReturnValue(0);
    try {
      const source = store.createThread("owner", { commandId: "source" }).unwrap();
      const destination = store.createThread("owner", { commandId: "destination" }).unwrap();
      const { requestId, turnId } = maintenanceInputs(store, source.id).at(-1)!;
      const sessionId = `native:${source.id}`;
      transcript
        .saveRequestTranscript({
          requestId,
          sessionId,
          requestClient: "native",
          messages: [],
          contextMeta: { type: "compaction", formatVersion: 1 },
        })
        .unwrap();
      transcript.reconcileNativeTranscriptReferences({ sessionId, requestIds: [] }).unwrap();
      store
        .queueSurfaceSend(
          "owner",
          destination.id,
          "send-origin",
          {
            id: "stale",
            role: "assistant",
            parts: [{ type: "text", text: "Send" }],
          },
          false,
          { transcriptRequestId: requestId },
        )
        .unwrap();
      store.settleSurfaceSends("send-origin").unwrap();
      runtime.flushSurfaceSends().unwrap();
      store.updateSurfaceMessage("owner", destination.id, "stale", null).unwrap();
      store
        .appendMessage(source.id, 0, turnId!, {
          id: "reply",
          role: "assistant",
          metadata: { authorId: "lilac" },
          parts: [{ type: "text", text: "Answer" }],
        })
        .unwrap();
      const refs = () => transcript.listSurfaceMessagesForRequest({ requestId });
      expect(refs()).toEqual([
        { platform: "native", channelId: destination.id, messageId: "stale" },
      ]);
      if (mode === "immediate alias") {
        store
          .queueSurfaceSend(
            "owner",
            source.id,
            "send-origin",
            {
              id: "other",
              role: "assistant",
              parts: [{ type: "text", text: "Other" }],
            },
            false,
          )
          .unwrap();
        store.settleSurfaceSends("send-origin").unwrap();
        runtime.flushSurfaceSends().unwrap();
        expect(transcript.getLatestTranscriptBySession({ sessionId }).unwrap()?.requestId).toBe(
          requestId,
        );
        expect(refs()).toEqual([{ platform: "native", channelId: source.id, messageId: "reply" }]);
        return;
      }
      const readPage = store.projectedMessageLinkPage.bind(store);
      const groupsPerPage: number[] = [];
      spyOn(store, "projectedMessageLinkPage").mockImplementation((cursor) => {
        const page = readPage(cursor);
        if (page.isErr()) return page;
        groupsPerPage.push(page.value.links.filter((link) => !link.currentTurn).length);
        clock.mockReturnValue(6_000);
        return page;
      });
      (await runtime.maintain()).unwrap();
      expect(groupsPerPage).toEqual([1]);
      expect(transcript.getLatestTranscriptBySession({ sessionId }).unwrap()?.requestId).toBe(
        requestId,
      );
      expect(refs()).toEqual([{ platform: "native", channelId: source.id, messageId: "reply" }]);

      store.updateSurfaceMessage("owner", source.id, "reply", null).unwrap();
      (await runtime.maintain()).unwrap();
      expect(groupsPerPage).toEqual([1, 0]);
      expect(refs()).toEqual([]);
      expect(transcript.getLatestTranscriptBySession({ sessionId }).unwrap()).toBeNull();
    } finally {
      clock.mockRestore();
      await fixture.close();
    }
  });

  test("maintenance does not trust deleted messages in delivered send groups", async () => {
    const fixture = await createNativeIntegrationFixture();
    const { store, transcript, runtime } = fixture;
    try {
      const thread = store.createThread("owner", { commandId: "destination" }).unwrap();
      const requestId = "transcript-request";
      for (const id of ["first", "last"]) {
        store
          .queueSurfaceSend(
            "owner",
            thread.id,
            "origin",
            { id, role: "assistant", parts: [{ type: "text", text: id }] },
            false,
            { transcriptRequestId: requestId },
          )
          .unwrap();
      }
      store.settleSurfaceSends("origin").unwrap();
      runtime.flushSurfaceSends().unwrap();
      const ids = () =>
        transcript.listSurfaceMessagesForRequest({ requestId }).map((ref) => ref.messageId);
      expect(ids()).toEqual(["first", "last"]);
      store.updateSurfaceMessage("owner", thread.id, "last", null).unwrap();
      (await runtime.maintain()).unwrap();
      expect(ids()).toEqual(["first"]);
      store.updateSurfaceMessage("owner", thread.id, "first", null).unwrap();
      (await runtime.maintain()).unwrap();
      expect(ids()).toEqual([]);
    } finally {
      await fixture.close();
    }
  });

  test("startup restores only historical replies with known request ownership", async () => {
    let requestId = "";
    let projectedId = "";
    const fixture = await createNativeIntegrationFixture({
      realBus: true,
      seed: (store, transcript) => {
        const thread = store.createThread("owner", { commandId: "legacy-thread" }).unwrap();
        const receipt = store
          .acceptInput("owner", nativePrompt(thread.id, "Old question"))
          .unwrap();
        const input = store.getInput(receipt.inputId).unwrap();
        requestId = input.requestId;
        store.settleInput(input.id, "admitted").unwrap();
        store.markInputCompleted(input.id).unwrap();
        store
          .projectTurn(thread.id, 0, "old-event", input.turnId!, (slot, projection) => {
            const next = projectNativeOutput(
              slot,
              {
                threadId: thread.id,
                turnId: input.turnId!,
                generation: 0,
                requestId,
                attemptId: "old-attempt",
                sequence: 1,
                ordinal: 1,
                eventId: "old-event",
                occurredAt: 100,
                payload: {
                  type: "text",
                  stepId: "old-step",
                  position: 1,
                  partId: "text",
                  phase: "final_answer",
                  text: "Legacy answer",
                  incomplete: false,
                },
              },
              projection,
            );
            const answer = next.slot.messages.at(-1)!;
            projectedId = answer.id;
            delete answer.metadata!.authorId;
            return Result.ok(next);
          })
          .unwrap();
        store
          .postMessage("owner", thread.id, {
            id: "unknown-standalone",
            role: "assistant",
            metadata: { authorId: "lilac" },
            parts: [{ type: "text", text: "No known request" }],
          })
          .unwrap();
        transcript
          .saveRequestTranscript({
            requestId,
            sessionId: `native:${thread.id}`,
            requestClient: "native",
            messages: [],
            finalText: "Legacy answer",
          })
          .unwrap();
        expect(transcript.listSurfaceMessagesForRequest({ requestId })).toEqual([]);
      },
    });
    try {
      await fixture.runtime.stopOutput();
      (await fixture.runtime.startOutput()).unwrap();
      expect(
        fixture.transcript.listSurfaceMessagesForRequest({ requestId }).map((ref) => ref.messageId),
      ).toEqual([projectedId]);
      await fixture.runtime.stopOutput();
      (await fixture.runtime.startOutput()).unwrap();
      expect(
        fixture.transcript.listSurfaceMessagesForRequest({ requestId }).map((ref) => ref.messageId),
      ).toEqual([projectedId]);
    } finally {
      await fixture.close();
    }
  });

  test("sidebar pagination crosses the RPC boundary with more than 100 conversations", async () => {
    const fixture = await createNativeIntegrationFixture({ realBus: true });
    try {
      const { client } = fixture.connect();
      const bootstrap = await client.bootstrap.get({});
      const ids = Array.from(
        { length: 101 },
        (_, index) =>
          fixture.store
            .createThread(bootstrap.viewer.id, {
              commandId: `page-${index}`,
              title: `Thread ${index}`,
            })
            .unwrap().id,
      );
      const first = await client.sidebar.list({ section: "active", limit: 100 });
      expect(first.items).toHaveLength(100);
      expect(first.total).toBe(101);
      expect(first.nextCursor).toMatch(/^[A-Za-z0-9_-]+$/);
      const second = await client.sidebar.list({
        section: "active",
        limit: 100,
        cursor: first.nextCursor,
      });
      expect(second.items).toHaveLength(1);
      expect(second.nextCursor).toBeUndefined();
      expect([...first.items, ...second.items].map((thread) => thread.id).sort()).toEqual(
        ids.sort(),
      );
    } finally {
      await fixture.close();
    }
  });

  test("local login, socket prompt, durable output and unchanged two-device replay", async () => {
    const fixture = await createNativeIntegrationFixture({ realBus: true });
    try {
      const first = fixture.connect();
      const bootstrap = await first.client.bootstrap.get({});
      expect(bootstrap.viewer.role).toBe("owner");
      const thread = await first.client.threads.create({
        commandId: crypto.randomUUID(),
        title: "Integration",
      });
      const events = await first.client.threads.watch({ threadId: thread.id });
      await events.next();
      const committedText: string[] = [];
      const observe = (async () => {
        for await (const event of events) {
          const changes =
            event.kind === "update"
              ? event.update.changes
              : event.kind === "replay" && event.reply.kind === "delta"
                ? event.reply.changes
                : [];
          for (const change of changes) {
            if (change.kind === "set-part" && change.part.type === "text")
              committedText.push(change.part.text);
            if (change.kind === "append-text") committedText.push(change.text);
          }
          if (changes.some((change) => change.kind === "turn-state" && change.state === "complete"))
            return;
        }
      })();
      const receipt = await first.client.inputs.submit({
        threadId: thread.id,
        commandId: crypto.randomUUID(),
        historyGeneration: 0,
        text: "Hello native",
        mode: "prompt",
        attachmentIds: [],
        skillIds: [],
      });
      await completed(fixture.store, receipt.inputId);
      await observe;
      expect(committedText).toEqual(["Fixture response.\n\n", "Ready for the next message."]);
      const snapshot = await first.client.threads.sync({ threadId: thread.id });
      expect(snapshot.kind).toBe("window");
      if (snapshot.kind !== "window") throw new Error("Expected initial native window");
      expect(JSON.stringify(snapshot)).toContain("Fixture response.");
      expect(
        snapshot.slots.some((slot) => slot.kind === "ready" && slot.state === "complete"),
      ).toBe(true);
      first.socket.close();
      const second = fixture.connect();
      await second.client.bootstrap.get({});
      second.resetTraffic();
      const replay = await second.client.threads.sync({
        threadId: thread.id,
        checkpoint: snapshot.checkpoint,
      });
      expect(replay.kind).toBe("unchanged");
      expect(second.traffic.sent + second.traffic.received).toBeLessThan(1024);
      expect(fixture.fatalErrors).toEqual([]);
      expect(fixture.warnings).toEqual([]);
    } finally {
      await fixture.close();
    }
  });
});

test("a fresh accepted steer with a failed runner projection returns to the Native queue", async () => {
  const started = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const fixture = await createNativeIntegrationFixture({
    realBus: true,
    projectAuthenticatedRequest: (message) =>
      message.data.queue === "steer" ? Result.ok(undefined) : projectAuthenticatedRequest(message),
    model: new MockLanguageModelV4({
      doStream: async () => {
        started.resolve();
        await release.promise;
        return nativeFixtureTextResponse("Done.");
      },
    }),
  });
  try {
    const { client } = fixture.connect();
    const thread = await client.threads.create({
      commandId: crypto.randomUUID(),
      title: "Unread input",
    });
    const initial = await client.inputs.submit(nativePrompt(thread.id, "Begin"));
    await started.promise;
    const selected = await client.inputs.submit(nativePrompt(thread.id, "Selected", "followup"));
    const deliveryId = integrationValue(fixture.store.getInput(selected.inputId)).deliveryId;
    await client.runs.sendQueuedNow({
      threadId: thread.id,
      historyGeneration: 0,
      runId: integrationValue(fixture.store.getInput(initial.inputId)).requestId,
      inputId: selected.inputId,
    });
    await waitForStore(fixture.store, () => {
      const input = integrationValue(fixture.store.getInput(selected.inputId));
      return input.mode === "followup" && input.deliveryId !== deliveryId;
    });
    expect(integrationValue(fixture.realBus!.store.load(deliveryId))).toMatchObject({
      state: "terminal",
      outcome: { kind: "abandoned", code: "control-projection-failed" },
    });
    expect(
      (await client.runs.queue({ threadId: thread.id })).items.map((item) => item.inputId),
    ).toEqual([selected.inputId]);
    release.resolve();
    await completed(fixture.store, selected.inputId);
    expect(fixture.fatalErrors).toEqual([]);
  } finally {
    release.resolve();
    await fixture.close();
  }
});

test("accepted unread Native steers return to their queue positions after a run fails", async () => {
  const started = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const prompts: string[] = [];
  const fixture = await createNativeIntegrationFixture({
    realBus: true,
    model: new MockLanguageModelV4({
      doStream: async ({ prompt }) => {
        prompts.push(JSON.stringify(prompt.at(-1)));
        if (prompts.length === 1) {
          started.resolve();
          await release.promise;
          throw new Error("Fixture provider rejected the first prompt");
        }
        return nativeFixtureTextResponse("Done.");
      },
    }),
  });
  try {
    const bus = fixture.realBus!;
    const { client } = fixture.connect();
    const thread = await client.threads.create({
      commandId: crypto.randomUUID(),
      title: "Unread steers",
    });
    const initial = await client.inputs.submit(nativePrompt(thread.id, "Begin"));
    await started.promise;
    const earlier = await client.inputs.submit(nativePrompt(thread.id, "Earlier", "followup"));
    const selected = await client.inputs.submit(nativePrompt(thread.id, "Selected", "followup"));
    const runId = integrationValue(fixture.store.getInput(initial.inputId)).requestId;
    const selectedDelivery = integrationValue(fixture.store.getInput(selected.inputId)).deliveryId;
    const failure = Promise.withResolvers<void>();
    const ordinaryStream = Promise.withResolvers<string>();
    const publish = bus.publisher.publish.bind(bus.publisher);
    const abandon = bus.publisher.abandon.bind(bus.publisher);
    bus.publisher.abandon = async (request) => {
      const outcome = await abandon(request);
      if (request.claim.requestDeliveryId === selectedDelivery) failure.resolve();
      return outcome;
    };
    bus.publisher.publish = async (request) => {
      if (request.requestDeliveryId !== selectedDelivery) return publish(request);
      return Result.err(
        new EventPublishTransportFailed({
          cause: new Error("Fixture Redis timeout"),
          eventType: lilacEventTypes.CmdRequestMessage,
          topic: "cmd.request",
          message: "Fixture Redis timeout after preparation",
        }),
      );
    };
    await client.runs.sendQueuedNow({
      threadId: thread.id,
      historyGeneration: 0,
      runId,
      inputId: selected.inputId,
    });
    await failure.promise;
    const prepared = integrationValue(bus.store.load(selectedDelivery));
    expect(prepared.state).toBe("prepared");
    expect(prepared.publication).toBeUndefined();

    bus.publisher.publish = publish;
    const retried = integrationValue(
      await recoverPreparedNativeSteers(bus.coordinator, bus.publisher),
    );
    expect(retried).toMatchObject({ published: 1, failures: [] });
    const selectedPublication = integrationValue(bus.store.load(selectedDelivery)).publication!;
    await bus.waitForCommit(selectedPublication.streamId, "cmd.request");
    expect(integrationValue(bus.store.load(selectedDelivery)).state).toBe("accepted");

    bus.publisher.publish = async (request) => {
      const outcome = await publish(request);
      if (outcome.isOk()) ordinaryStream.resolve(outcome.value.streamId);
      return outcome;
    };
    const plain = await client.inputs.submit(nativePrompt(thread.id, "Ordinary steer", "steer"));
    const plainDelivery = integrationValue(fixture.store.getInput(plain.inputId)).deliveryId;
    await bus.waitForCommit(await ordinaryStream.promise, "cmd.request");
    bus.publisher.publish = publish;
    bus.publisher.abandon = abandon;
    release.resolve();
    await completed(fixture.store, plain.inputId);
    await fixture.runner.waitForIdle();
    expect(prompts).toEqual([
      expect.stringContaining("Begin"),
      expect.stringContaining("Earlier"),
      expect.stringContaining("Selected"),
      expect.stringContaining("Ordinary steer"),
    ]);
    expect(integrationValue(fixture.store.getInput(earlier.inputId)).mode).toBe("followup");
    for (const [inputId, originalDelivery] of [
      [selected.inputId, selectedDelivery],
      [plain.inputId, plainDelivery],
    ] as const) {
      expect(integrationValue(fixture.store.getInput(inputId)).mode).toBe("followup");
      expect(integrationValue(bus.store.load(originalDelivery))).toMatchObject({
        state: "terminal",
        outcome: { kind: "abandoned", code: "control-unconsumed" },
      });
    }
    expect(fixture.fatalErrors).toEqual([]);
  } finally {
    release.resolve();
    await fixture.close();
  }
});

test("a deleted published attachment only fails its queued follow-up", async () => {
  const started = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const prompts: string[] = [];
  const fixture = await createNativeIntegrationFixture({
    model: new MockLanguageModelV4({
      doStream: async ({ prompt }) => {
        prompts.push(JSON.stringify(prompt.at(-1)));
        started.resolve();
        await release.promise;
        return nativeFixtureTextResponse("Done.");
      },
    }),
  });
  try {
    const { client } = fixture.connect();
    const create = (title: string) =>
      client.threads.create({ commandId: crypto.randomUUID(), title });
    const origin = await create("Attachment source");
    const thread = await create("Queue");
    const upload = integrationValue(
      fixture.store.reserveUpload("owner", {
        threadId: origin.id,
        filename: "notes.txt",
        mediaType: "text/plain",
        size: 1,
      }),
    );
    integrationValue(
      fixture.store.settleUpload(upload.id, {
        attempt: upload.attempt,
        historyGeneration: 0,
        state: "ready",
        resourceUri: "resource://notes",
      }),
    );
    integrationValue(fixture.store.publishUpload("owner", upload.id));
    const initial = await client.inputs.submit(nativePrompt(thread.id, "Begin"));
    await started.promise;
    const affected = await client.inputs.submit({
      ...nativePrompt(thread.id, "Missing attachment", "followup"),
      attachmentIds: [upload.id],
    });
    const later = await client.inputs.submit(nativePrompt(thread.id, "Later", "followup"));
    const queue = async () =>
      (await client.runs.queue({ threadId: thread.id, includeSendNow: true })).items;
    expect((await queue()).find((item) => item.inputId === affected.inputId)?.canSendNow).toBe(
      true,
    );
    await client.threads.delete({
      threadId: origin.id,
      historyGeneration: 0,
      commandId: crypto.randomUUID(),
    });
    const items = await queue();
    expect(items.map(({ inputId, canSendNow }) => [inputId, canSendNow])).toEqual([
      [affected.inputId, undefined],
      [later.inputId, true],
    ]);
    await expect(
      client.runs.sendQueuedNow({
        threadId: thread.id,
        historyGeneration: 0,
        runId: integrationValue(fixture.store.getInput(initial.inputId)).requestId,
        inputId: affected.inputId,
      }),
    ).rejects.toMatchObject({ code: "CONFLICT" });
    release.resolve();
    await completed(fixture.store, later.inputId);
    expect(integrationValue(fixture.store.getInput(affected.inputId)).state).toBe("failed");
    expect(prompts).toEqual([expect.stringContaining("Begin"), expect.stringContaining("Later")]);
  } finally {
    release.resolve();
    await fixture.close();
  }
});

test.each(["steer", "Send Now", "Send Now during shutdown"] as const)(
  "Native maintenance retries %s after SQLite fails before durable preparation",
  async (mode) => {
    const started = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    const prompts: string[] = [];
    const fixture = await createNativeIntegrationFixture({
      realBus: true,
      model: new MockLanguageModelV4({
        doStream: async ({ prompt }) => {
          prompts.push(JSON.stringify(prompt.at(-1)));
          started.resolve();
          await release.promise;
          return nativeFixtureTextResponse("Done.");
        },
      }),
    });
    let closing: Promise<void> | undefined;
    try {
      const bus = fixture.realBus!;
      const { client } = fixture.connect();
      const thread = await client.threads.create({ commandId: crypto.randomUUID(), title: mode });
      const initial = await client.inputs.submit(nativePrompt(thread.id, "Begin"));
      await started.promise;
      const failed = Promise.withResolvers<string>();
      const prepare = bus.store.prepare.bind(bus.store);
      bus.store.prepare = (input) => {
        if (input.envelope.data.queue !== "steer") return prepare(input);
        failed.resolve(input.requestDeliveryId);
        return Result.err(
          new RequestDeliverySqliteFailure({
            operation: "prepare",
            code: "SQLITE_BUSY",
            message: "Fixture preparation failure",
          }),
        );
      };
      const selected = await client.inputs.submit(
        nativePrompt(thread.id, "Steer after retry", mode === "steer" ? "steer" : "followup"),
      );
      const runId = integrationValue(fixture.store.getInput(initial.inputId)).requestId;
      if (mode !== "steer")
        await client.runs.sendQueuedNow({
          threadId: thread.id,
          historyGeneration: 0,
          runId,
          inputId: selected.inputId,
        });
      const deliveryId = await withBusDeadline(failed.promise, "first preparation attempt");
      expect(integrationValue(nativeDeliveryState(bus.store, deliveryId))).toBe("missing");
      expect(integrationValue(fixture.store.getInput(selected.inputId)).state).toBe("admitted");
      expect((await fixture.runtime.execution.kick(thread.id)).isErr()).toBe(true);
      bus.store.prepare = prepare;
      if (mode === "Send Now during shutdown") {
        const entered = Promise.withResolvers<void>();
        const unblock = Promise.withResolvers<void>();
        const publish = bus.publisher.publish.bind(bus.publisher);
        bus.publisher.publish = async (request) => {
          if (request.requestDeliveryId === deliveryId) {
            entered.resolve();
            await unblock.promise;
          }
          return publish(request);
        };
        const maintenance = fixture.runtime.retrySteers();
        let stopping: Promise<void> | undefined;
        try {
          await withBusDeadline(entered.promise, "Native maintenance publication");
          stopping = fixture.runtime.stopIngress().then(() => fixture.runner.beginDrain());
          release.resolve();
          await withBusDeadline(stopping, "agent drain while Native publication is held", 1_500);
          expect(
            integrationValue(fixture.store.getInput(initial.inputId)).completedAt,
          ).toBeDefined();
          const closeWaiting = Promise.withResolvers<void>();
          const stopPublications = fixture.runtime.stopPublications;
          let joined = false;
          fixture.runtime.stopPublications = async () => {
            closeWaiting.resolve();
            await stopPublications();
            joined = true;
          };
          closing = fixture.close();
          await withBusDeadline(closeWaiting.promise, "publication join during teardown");
          expect(joined).toBe(false);
          expect(integrationValue(nativeDeliveryState(bus.store, deliveryId))).toBe("prepared");
        } finally {
          unblock.resolve();
          integrationValue(await maintenance);
          await stopping;
        }
        return;
      }
      const publication = Promise.withResolvers<string>();
      const publish = bus.publisher.publish.bind(bus.publisher);
      bus.publisher.publish = async (request) => {
        const result = await publish(request);
        if (request.requestDeliveryId === deliveryId && result.isOk())
          publication.resolve(result.value.streamId);
        return result;
      };
      integrationValue(await fixture.runtime.retrySteers());
      await bus.waitForCommit(
        await withBusDeadline(publication.promise, "retried steering publication"),
        "cmd.request",
      );
      release.resolve();
      await completed(fixture.store, selected.inputId);
      expect(prompts).toEqual([
        expect.stringContaining("Begin"),
        expect.stringContaining("Steer after retry"),
      ]);
      expect(integrationValue(fixture.store.getInput(selected.inputId)).deliveryId).toBe(
        deliveryId,
      );
      expect(fixture.fatalErrors).toEqual([]);
    } finally {
      release.resolve();
      await (closing ?? fixture.close());
    }
  },
);

test.each(["queued", "admitted"] as const)(
  "Native startup restores an unpublished Send Now claim in state %s",
  async (state) => {
    let selected!: { inputId: string; deliveryId: string };
    const fixture = await createNativeIntegrationFixture({
      realBus: true,
      seed: (store, transcript) => {
        const thread = integrationValue(
          store.createThread("owner", {
            commandId: crypto.randomUUID(),
            title: "Restarted queue",
          }),
        );
        const resolvedModelRequest = {
          alias: "main",
          spec: "openai/native-fixture",
          provider: "openai",
          modelId: "native-fixture",
          reasoningDisplay: "simple",
        } as const;
        const accept = (text: string, mode: "prompt" | "followup") =>
          integrationValue(
            store.acceptInput("owner", nativePrompt(thread.id, text, mode), {
              resolvedModelRequest,
            }),
          );
        const initial = accept("Finished prompt", "prompt");
        const active = integrationValue(store.prepareInput(initial.inputId))!;
        integrationValue(store.settleInput(initial.inputId, "admitted"));
        integrationValue(store.setActiveRun(thread.id, 0, active.requestId));
        const receipt = accept("Recover this follow-up", "followup");
        integrationValue(
          store.sendQueuedNow("owner", {
            threadId: thread.id,
            historyGeneration: 0,
            inputId: receipt.inputId,
            runId: active.requestId,
          }),
        );
        const prepared = integrationValue(store.prepareInput(receipt.inputId))!;
        expect(prepared.turnId).toBe(active.turnId);
        if (state === "admitted") integrationValue(store.settleInput(receipt.inputId, state));
        selected = { inputId: receipt.inputId, deliveryId: prepared.deliveryId };
        integrationValue(
          transcript.saveRequestTranscript({
            requestId: active.requestId,
            sessionId: `native:${thread.id}`,
            requestClient: "native",
            messages: [
              { role: "user", content: "Finished prompt" },
              { role: "assistant", content: "Done." },
            ],
          }),
        );
        integrationValue(store.markInputCompleted(initial.inputId));
        integrationValue(store.setActiveRun(thread.id, 0, undefined));
      },
    });
    try {
      await completed(fixture.store, selected.inputId);
      const recovered = integrationValue(fixture.store.getInput(selected.inputId));
      expect(recovered.mode).toBe("followup");
      expect(recovered.deliveryId).not.toBe(selected.deliveryId);
      expect(
        integrationValue(nativeDeliveryState(fixture.realBus!.store, selected.deliveryId)),
      ).toBe("missing");
      expect(fixture.fatalErrors).toEqual([]);
    } finally {
      await fixture.close();
    }
  },
);

test.each([true, false])(
  "a missed prepared steer keeps queue order when Send Now was first (%s)",
  async (selectedFirst) => {
    const started = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    const prompts: string[] = [];
    const fixture = await createNativeIntegrationFixture({
      realBus: true,
      model: new MockLanguageModelV4({
        doStream: async ({ prompt }) => {
          prompts.push(JSON.stringify(prompt.at(-1)));
          started.resolve();
          await release.promise;
          return nativeFixtureTextResponse("Done.");
        },
      }),
    });
    try {
      const bus = fixture.realBus!;
      const { client } = fixture.connect();
      const thread = await client.threads.create({
        commandId: crypto.randomUUID(),
        title: "Queue order",
      });
      const initial = await client.inputs.submit(nativePrompt(thread.id, "Begin"));
      await started.promise;
      const enqueue = (text: string) =>
        client.inputs.submit(nativePrompt(thread.id, text, "followup"));
      const first = await enqueue(selectedFirst ? "Selected" : "Other");
      const second = await enqueue(selectedFirst ? "Other" : "Selected");
      const selected = selectedFirst ? first : second;
      const other = selectedFirst ? second : first;
      const deliveryId = integrationValue(fixture.store.getInput(selected.inputId)).deliveryId;
      const failed = Promise.withResolvers<void>();
      const publish = bus.publisher.publish.bind(bus.publisher);
      const abandon = bus.publisher.abandon.bind(bus.publisher);
      bus.publisher.abandon = async (request) => {
        const result = await abandon(request);
        if (request.claim.requestDeliveryId === deliveryId) failed.resolve();
        return result;
      };
      bus.publisher.publish = async (request) =>
        request.requestDeliveryId === deliveryId
          ? Result.err(
              new EventPublishTransportFailed({
                cause: new Error("Fixture transport failure"),
                eventType: lilacEventTypes.CmdRequestMessage,
                topic: "cmd.request",
                message: "Fixture transport unavailable",
              }),
            )
          : publish(request);
      await client.runs.sendQueuedNow({
        threadId: thread.id,
        historyGeneration: 0,
        runId: integrationValue(fixture.store.getInput(initial.inputId)).requestId,
        inputId: selected.inputId,
      });
      await withBusDeadline(failed.promise, "prepared steer publication failure");
      expect(integrationValue(nativeDeliveryState(bus.store, deliveryId))).toBe("prepared");
      // Ensure admission observes the record before ending the active run.
      await fixture.runtime.execution.kick(thread.id);
      release.resolve();
      await completed(fixture.store, initial.inputId);
      await fixture.runner.waitForIdle();
      if (selectedFirst) {
        expect(prompts).toEqual([expect.stringContaining("Begin")]);
        expect(integrationValue(fixture.store.getInput(other.inputId)).state).toBe("queued");
      } else {
        await completed(fixture.store, other.inputId);
        expect(prompts).toEqual([
          expect.stringContaining("Begin"),
          expect.stringContaining("Other"),
        ]);
      }
      bus.publisher.publish = publish;
      bus.publisher.abandon = abandon;
      integrationValue(await recoverPreparedNativeSteers(bus.coordinator, bus.publisher));
      await completed(fixture.store, second.inputId);
      expect(prompts).toEqual([
        expect.stringContaining("Begin"),
        expect.stringContaining(selectedFirst ? "Selected" : "Other"),
        expect.stringContaining(selectedFirst ? "Other" : "Selected"),
      ]);
      expect(fixture.fatalErrors).toEqual([]);
    } finally {
      release.resolve();
      await fixture.close();
    }
  },
);

test.each(["accepted", "accepted with a second promotion", "parked"] as const)(
  "later Native turns wait for an earlier %s steer",
  async (state) => {
    const started = Promise.withResolvers<void>();
    const releaseTurn = Promise.withResolvers<void>();
    const releaseProjection = Promise.withResolvers<void>();
    const intake = Promise.withResolvers<string>();
    const prompts: string[] = [];
    const fixture = await createNativeIntegrationFixture({
      realBus: true,
      model: new MockLanguageModelV4({
        doStream: async ({ prompt }) => {
          prompts.push(JSON.stringify(prompt.at(-1)));
          if (prompts.length === 1) {
            started.resolve();
            await releaseTurn.promise;
          }
          return nativeFixtureTextResponse("Done.");
        },
      }),
    });
    try {
      const bus = fixture.realBus!;
      const { client } = fixture.connect();
      const thread = await client.threads.create({
        commandId: crypto.randomUUID(),
        title: "Steer settlement order",
      });
      const initial = await client.inputs.submit(nativePrompt(thread.id, "Begin"));
      await started.promise;
      const selected = await client.inputs.submit(nativePrompt(thread.id, "Selected", "followup"));
      const later = await client.inputs.submit(nativePrompt(thread.id, "Later", "followup"));
      const deliveryId = integrationValue(fixture.store.getInput(selected.inputId)).deliveryId;
      const handleDelivery = bus.coordinator.handleDelivery.bind(bus.coordinator);
      bus.coordinator.handleDelivery = async (id) => {
        const result = await handleDelivery(id);
        if (id === deliveryId) {
          intake.resolve(integrationValue(result).disposition);
          if (state !== "parked") await releaseProjection.promise;
        }
        return result;
      };
      let attempts = 0;
      const accept = bus.store.accept.bind(bus.store);
      bus.store.accept = (input) => {
        if (input.requestDeliveryId === deliveryId && ++attempts === 1 && state === "parked")
          return Result.err(
            new RequestDeliverySqliteFailure({
              operation: "accept",
              code: "SQLITE_BUSY",
              message: "Fixture acceptance failure",
            }),
          );
        return accept(input);
      };
      await client.runs.sendQueuedNow({
        threadId: thread.id,
        historyGeneration: 0,
        runId: integrationValue(fixture.store.getInput(initial.inputId)).requestId,
        inputId: selected.inputId,
      });
      expect(await withBusDeadline(intake.promise, "steer acceptance")).toBe(
        state === "parked" ? "park" : "accepted",
      );
      expect(integrationValue(nativeDeliveryState(bus.store, deliveryId))).toBe(
        state === "parked" ? "prepared" : "owned",
      );
      if (state === "accepted with a second promotion") {
        const markInputCompleted = fixture.store.markInputCompleted.bind(fixture.store);
        fixture.store.markInputCompleted = (inputId) => {
          if (inputId === initial.inputId) {
            fixture.store.markInputCompleted = markInputCompleted;
            integrationValue(
              fixture.store.sendQueuedNow("owner", {
                threadId: thread.id,
                historyGeneration: 0,
                runId: integrationValue(fixture.store.getInput(initial.inputId)).requestId,
                inputId: later.inputId,
              }),
            );
          }
          return markInputCompleted(inputId);
        };
      }
      if (state === "parked") {
        const recovered = integrationValue(
          await recoverPreparedNativeSteers(bus.coordinator, bus.publisher),
        );
        expect(recovered.alreadyPublished).toBe(1);
        expect(attempts).toBe(1);
      }
      releaseTurn.resolve();
      await completed(fixture.store, initial.inputId);
      if (state !== "parked") {
        // The runner can finish the original run while projection is still gated.
        await fixture.runner.waitForIdle();
        expect(
          integrationValue(fixture.store.getThreadRecord(thread.id)).activeRunId,
        ).toBeUndefined();
        integrationValue(await fixture.runtime.retrySteers());
        expect(integrationValue(fixture.store.getInput(later.inputId)).state).toBe("queued");
        expect(prompts).toEqual([expect.stringContaining("Begin")]);
        releaseProjection.resolve();
      }
      await completed(fixture.store, later.inputId);
      expect(prompts).toEqual([
        expect.stringContaining("Begin"),
        expect.stringContaining("Selected"),
        expect.stringContaining("Later"),
      ]);
      expect(integrationValue(bus.store.load(deliveryId))).toMatchObject({
        state: "terminal",
        outcome: { kind: "abandoned" },
      });
      expect(attempts).toBe(1);
      expect(fixture.fatalErrors).toEqual([]);
    } finally {
      releaseTurn.resolve();
      releaseProjection.resolve();
      await fixture.close();
    }
  },
);

test("two sockets deliver only the selected follow-up to the active run", async () => {
  const started = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const prompts: string[] = [];
  const fixture = await createNativeIntegrationFixture({
    realBus: true,
    model: new MockLanguageModelV4({
      doStream: async ({ prompt }) => {
        prompts.push(JSON.stringify(prompt.at(-1)));
        started.resolve();
        await release.promise;
        return nativeFixtureTextResponse("Done.");
      },
    }),
  });
  try {
    const first = fixture.connect().client;
    const second = fixture.connect().client;
    const thread = await first.threads.create({ commandId: crypto.randomUUID(), title: "Queue" });
    const initial = await first.inputs.submit(nativePrompt(thread.id, "Begin"));
    await started.promise;
    const earlier = await first.inputs.submit(nativePrompt(thread.id, "Earlier", "followup"));
    const text = "Full queued message. ".repeat(220) + "Keep the tail.";
    const bytes = new TextEncoder().encode("Native queue attachment");
    const upload = await first.resources.reserve({
      threadId: thread.id,
      commandId: crypto.randomUUID(),
      name: "queue.txt",
      mediaType: "text/plain",
      size: bytes.byteLength,
    });
    const selected = await first.inputs.submit({
      ...nativePrompt(thread.id, text, "followup"),
      attachmentIds: [upload.id],
    });
    const later = await first.inputs.submit(nativePrompt(thread.id, "Later", "followup"));
    const input = integrationValue(fixture.store.getInput(selected.inputId));
    const runId = integrationValue(fixture.store.getInput(initial.inputId)).requestId;
    expect(selected.state).toBe("uploading");
    expect(
      (await first.runs.queue({ threadId: thread.id, includeSendNow: true })).items[1]?.canSendNow,
    ).toBeUndefined();
    const events = await second.threads.watch({ threadId: thread.id });
    await events.next();
    const queued = (async () => {
      for await (const event of events)
        if (
          event.kind === "input" &&
          event.receipt.inputId === selected.inputId &&
          event.receipt.state === "queued"
        )
          return;
      throw new Error("Queue subscription ended before upload completion");
    })();
    const response = await fetch(new URL(`api/uploads/${upload.id}`, fixture.url), {
      method: "PUT",
      headers: { authorization: `Bearer ${fixture.token}` },
      body: bytes,
    });
    expect(response.status).toBe(200);
    await queued;
    const { items } = await first.runs.queue({ threadId: thread.id, includeSendNow: true });
    expect(items[1]).toMatchObject({
      inputId: selected.inputId,
      text: text.slice(0, 4096),
      canSendNow: true,
    });
    expect((await first.runs.queue({ threadId: thread.id })).items[1]?.canSendNow).toBeUndefined();

    const bus = fixture.realBus!;
    const published = Promise.withResolvers<string>();
    const publish = bus.publisher.publish.bind(bus.publisher);
    bus.publisher.publish = async (request) => {
      const result = await publish(request);
      if (request.requestDeliveryId === input.deliveryId && result.isOk())
        published.resolve(result.value.streamId);
      return result;
    };
    const request = { threadId: thread.id, historyGeneration: 0, runId, inputId: selected.inputId };
    const attempts = await Promise.allSettled([
      first.runs.sendQueuedNow(request),
      second.runs.sendQueuedNow(request),
    ]);
    expect(attempts.map((attempt) => attempt.status).sort()).toEqual(["fulfilled", "rejected"]);
    expect(
      (await first.runs.queue({ threadId: thread.id })).items.map((item) => item.inputId),
    ).toEqual([earlier.inputId, later.inputId]);
    expect(integrationValue(fixture.store.getThreadRecord(thread.id)).activeRunId).toBe(runId);
    await expect(
      first.runs.withdrawQueued({
        threadId: thread.id,
        historyGeneration: 0,
        inputId: selected.inputId,
        commandId: crypto.randomUUID(),
      }),
    ).rejects.toMatchObject({ code: "CONFLICT" });
    const disposition = Promise.withResolvers<{
      outcome: string;
      retained: boolean;
      stateAfterPruning: string;
    }>();
    const streamId = await withBusDeadline(published.promise, "selected steer publication", 2000);
    await bus.waitForCommit(streamId, "cmd.request");
    bus.publisher.publish = publish;
    const terminalize = bus.coordinator.terminalize.bind(bus.coordinator);
    bus.coordinator.terminalize = async (request) => {
      const result = await terminalize(request);
      if (request.requestDeliveryId === input.deliveryId) {
        const retainedIds = [input.deliveryId];
        const now = Date.now() + 8 * 24 * 60 * 60 * 1000;
        integrationValue(
          await bus.coordinator.maintain({
            now,
            readRetainedDeliveryIds: () => retainedIds,
          }),
        );
        const retained =
          integrationValue(nativeDeliveryState(bus.store, input.deliveryId)) === "completed" &&
          integrationValue(bus.store.hasReceipt(input.deliveryId));
        // Exercise a tombstone pruned by an older build while its receipt was retained.
        integrationValue(bus.store.deleteEligibleTombstones());
        disposition.resolve({
          outcome: request.outcome.kind,
          retained,
          stateAfterPruning: integrationValue(nativeDeliveryState(bus.store, input.deliveryId)),
        });
      }
      return result;
    };
    release.resolve();
    await withBusDeadline(disposition.promise, "retained steer terminalization", 1500);
    await withBusDeadline(completed(fixture.store, later.inputId), "remaining follow-ups", 2500);
    expect(await disposition.promise).toEqual({
      outcome: "completed",
      retained: true,
      stateAfterPruning: "pruned",
    });
    expect(integrationValue(fixture.store.getInput(selected.inputId))).toMatchObject({
      deliveryId: input.deliveryId,
      messageId: input.messageId,
      mode: "steer",
      turnId: initial.turnId,
    });
    expect(prompts).toEqual([
      expect.stringContaining("Begin"),
      expect.stringContaining(text),
      expect.stringContaining("Earlier"),
      expect.stringContaining("Later"),
    ]);
    expect(fixture.fatalErrors).toEqual([]);
  } finally {
    release.resolve();
    await fixture.close();
  }
});
