import { BlobReadSourceFailure } from "@stanley2058/lilac-blob-storage";
import { RequestDeliverySqliteFailure } from "@stanley2058/lilac-request-delivery";
import { withBusDeadline } from "../../../../../packages/request-delivery/tests/helpers/real-core-bus";
import { Result } from "better-result";
import {
  EventPublishTransportFailed,
  lilacEventTypes,
  type NativeOutputEvent,
} from "@stanley2058/lilac-event-bus";
import type { NativeStore } from "@stanley2058/lilac-native-store/store";
import { NativeStoreFailure } from "@stanley2058/lilac-native-store/errors";
import { createNativeBusOutputSink } from "@stanley2058/lilac-surface-native/output";
import { projectNativeOutput } from "@stanley2058/lilac-surface-native/output-projection";
import { SqliteTranscriptStore } from "@stanley2058/lilac-transcript/transcript-store";
import { Attachment } from "../../../src/tool-server/tools/attachment";
import { readFile, rm } from "node:fs/promises";
import { MockLanguageModelV4, simulateReadableStream } from "ai/test";
import type { Database } from "bun:sqlite";
import { describe, expect, spyOn, test } from "bun:test";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import {
  completed,
  createNativeIntegrationFixture,
  nativeFixtureTextResponse,
  nativePrompt,
  turnSettled,
  waitForStore,
} from "./integration-fixture";
import { serializeCitation } from "@stanley2058/lilac-client-protocol";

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
        const snapshot = fixture.store.sync(viewer.id, thread.id).unwrap();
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
      const { requestId } = fixture.store.getInput(receipt.inputId).unwrap();
      const links = fixture.store.listProjectedMessageLinks(requestId).unwrap();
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
      const reserved = fixture.runtime.resources
        .reserve(viewer.id, {
          threadId: thread.id,
          filename: "notes.txt",
          mediaType: "text/plain",
          size: bytes.byteLength,
        })
        .unwrap();
      const ready = (
        await fixture.runtime.resources.upload(viewer.id, reserved.id, new Response(bytes).body!)
      ).unwrap();
      fixture.store
        .upsertUser({
          id: "bob",
          role: "participant",
          providerId: "bob",
          displayName: "bob",
          toolMode: "full",
        })
        .unwrap();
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

  test("startup links the deferred sends that Core delivered but did not link", async () => {
    let requestId = "";
    const fixture = await createNativeIntegrationFixture({
      realBus: true,
      seed: (store, transcript) => {
        const answered = store.createThread("owner", { commandId: "answered" }).unwrap();
        const receipt = store
          .acceptInput("owner", nativePrompt(answered.id, "Old question"))
          .unwrap();
        requestId = store.getInput(receipt.inputId).unwrap().requestId;
        store.settleInput(receipt.inputId, "admitted").unwrap();
        store.markInputCompleted(receipt.inputId).unwrap();
        store
          .appendMessage(answered.id, 0, receipt.turnId!, {
            id: "answer",
            role: "assistant",
            metadata: { authorId: "lilac" },
            parts: [{ type: "text", text: "Old answer" }],
          })
          .unwrap();
        const target = store.createThread("owner", { commandId: "target" }).unwrap();
        for (const id of ["kept", "deleted"])
          store
            .queueSurfaceSend(
              "owner",
              target.id,
              "heartbeat",
              {
                id,
                role: "assistant",
                metadata: { authorId: "lilac" },
                parts: [{ type: "text", text: id }],
              },
              true,
            )
            .unwrap();
        store.settleSurfaceSends("heartbeat").unwrap();
        store.deliverSurfaceSends().unwrap();
        store.updateSurfaceMessage("owner", target.id, "deleted", null).unwrap();
        for (const id of [requestId, "heartbeat"])
          transcript
            .saveRequestTranscript({
              requestId: id,
              sessionId: `native:${answered.id}`,
              requestClient: "native",
              messages: [],
              finalText: "Old answer",
            })
            .unwrap();
      },
    });
    const linked = (id: string) =>
      fixture.transcript
        .listSurfaceMessagesForRequest({ requestId: id })
        .map(({ messageId }) => messageId);
    try {
      (await fixture.runtime.maintain()).unwrap();
      expect(linked("heartbeat")).toEqual([]);
      for (let start = 0; start < 2; start += 1) {
        await fixture.runtime.stopOutput();
        (await fixture.runtime.startOutput()).unwrap();
        expect(linked("heartbeat")).toEqual(["kept"]);
        expect(linked(requestId)).toEqual([]);
      }
    } finally {
      await fixture.close();
    }
  });

  test("lists only DMs as direct sessions", async () => {
    const fixture = await createNativeIntegrationFixture();
    try {
      fixture.store.createThread("owner", { commandId: "thread" }).unwrap();
      const direct = fixture.store.ensureDirectThread("owner").unwrap();
      expect(fixture.runtime.listDirectSessionIds().unwrap()).toEqual([`native:${direct.id}`]);
    } finally {
      await fixture.close();
    }
  });

  test("startup keeps the links of a reply and of other sends, and removes the link of a deleted send", async () => {
    const fixture = await createNativeIntegrationFixture({ realBus: true });
    const { runtime, store, transcript } = fixture;
    try {
      const thread = store.createThread("owner", { commandId: "mixed" }).unwrap();
      const receipt = store.acceptInput("owner", nativePrompt(thread.id, "Question")).unwrap();
      const { requestId } = store.getInput(receipt.inputId).unwrap();
      store.settleInput(receipt.inputId, "admitted").unwrap();
      store.markInputCompleted(receipt.inputId).unwrap();
      const message = (id: string) => ({
        id,
        role: "assistant" as const,
        parts: [{ type: "text" as const, text: id }],
      });
      store.appendMessage(thread.id, 0, receipt.turnId!, message("reply")).unwrap();
      const reply = { platform: "native", channelId: thread.id, messageId: "reply" } as const;
      transcript.linkSurfaceMessagesToRequest({ requestId, created: [reply], last: reply });
      for (const id of ["first", "deleted", "last"]) {
        store
          .queueSurfaceSend("owner", thread.id, id, message(id), true, {
            transcriptRequestId: requestId,
          })
          .unwrap();
        store.settleSurfaceSends(id).unwrap();
      }
      runtime.flushSurfaceSends().unwrap();
      const linked = () =>
        transcript
          .listSurfaceMessagesForRequest({ requestId })
          .map(({ messageId }) => messageId)
          .sort();
      expect(linked()).toEqual(["deleted", "first", "last", "reply"]);

      store.updateSurfaceMessage("owner", thread.id, "deleted", null).unwrap();
      await runtime.stopOutput();
      (await runtime.startOutput()).unwrap();
      expect(linked()).toEqual(["first", "last", "reply"]);
    } finally {
      await fixture.close();
    }
  });

  test("an event delivered again after a stop links the messages it had projected", async () => {
    const fixture = await createNativeIntegrationFixture();
    const linking = spyOn(fixture.transcript, "linkSurfaceMessagesToRequest");
    try {
      const { store } = fixture;
      const thread = store.createThread("owner", { commandId: "stopped" }).unwrap();
      const receipt = store.acceptInput("owner", nativePrompt(thread.id, "Question")).unwrap();
      const { requestId } = store.getInput(receipt.inputId).unwrap();
      store.settleInput(receipt.inputId, "admitted").unwrap();
      store.markInputCompleted(receipt.inputId).unwrap();
      const output = (sequence: number, text: string): NativeOutputEvent => ({
        threadId: thread.id,
        turnId: receipt.turnId!,
        generation: 0,
        requestId,
        attemptId: "attempt",
        sequence,
        ordinal: sequence,
        eventId: `event-${sequence}`,
        occurredAt: 100,
        payload: {
          type: "text",
          stepId: "step",
          position: 1,
          partId: "part",
          phase: "final_answer",
          text,
          incomplete: false,
        },
      });
      const shows = (text: string) => () =>
        JSON.stringify(store.sync("owner", thread.id).unwrap()).includes(text);
      const publish = createNativeBusOutputSink(fixture.bus);
      const linked = Promise.withResolvers<void>();
      const { linkSurfaceMessagesToRequest } = SqliteTranscriptStore.prototype;
      linking.mockImplementation((input) => {
        linkSurfaceMessagesToRequest.call(fixture.transcript, input);
        linked.resolve();
      });

      // Core stopped here: the projection is stored, the link and the acknowledgement are not.
      const first = output(1, "First.");
      store
        .projectTurn(thread.id, 0, first.eventId, first.turnId, (slot, projection) =>
          Result.ok(projectNativeOutput(slot, first, projection)),
        )
        .unwrap();
      (await publish(first)).unwrap();
      await linked.promise;
      expect(
        fixture.transcript.listSurfaceMessagesForRequest({ requestId }).map((ref) => ref.messageId),
      ).toEqual(store.listProjectedMessageLinks(requestId).unwrap()[0]!.messageIds);
      expect(linking).toHaveBeenCalledTimes(1);

      (await publish(output(2, "Second."))).unwrap();
      await waitForStore(store, shows("Second."));
      (await publish(output(3, "Third."))).unwrap();
      await waitForStore(store, shows("Third."));
      expect(linking).toHaveBeenCalledTimes(1);
    } finally {
      linking.mockRestore();
      await fixture.close();
    }
  });

  test("output waits for a store that has no room, and a stop ends the wait", async () => {
    const fixture = await createNativeIntegrationFixture();
    const { store, runtime } = fixture;
    const projecting = spyOn(store, "projectTurn");
    const sleeping = spyOn(Bun, "sleep").mockResolvedValue(undefined);
    try {
      const thread = store.createThread("owner", { commandId: "full" }).unwrap();
      const { inputId } = store.acceptInput("owner", nativePrompt(thread.id, "Question")).unwrap();
      const { requestId } = store.getInput(inputId).unwrap();
      store.settleInput(inputId, "admitted").unwrap();
      const attempt = store.beginOutputAttempt(requestId).unwrap();
      const publish = (sequence: number, text: string) =>
        createNativeBusOutputSink(fixture.bus)({
          threadId: thread.id,
          turnId: attempt.turnId,
          generation: attempt.generation,
          requestId,
          attemptId: attempt.attemptId,
          sequence,
          ordinal: sequence,
          eventId: `full-${sequence}`,
          occurredAt: 100,
          payload: {
            type: "text",
            stepId: "step",
            position: 1,
            partId: "part",
            phase: "final_answer",
            text,
            incomplete: false,
          },
        });
      const shown = () => JSON.stringify(store.sync("owner", thread.id).unwrap());
      const full = Result.err(
        new NativeStoreFailure({ code: "sqlite", message: "SQLITE_FULL", temporary: true }),
      );

      // One more than the bus delivers an event before it gives the event up.
      for (let refused = 0; refused < 6; refused += 1) projecting.mockReturnValueOnce(full);
      (await publish(1, "Kept.")).unwrap();
      expect(shown()).toContain("Kept.");
      expect(projecting).toHaveBeenCalledTimes(7);

      const waiting = Promise.withResolvers<void>();
      sleeping.mockImplementation(() => {
        waiting.resolve();
        return new Promise<void>(() => {});
      });
      projecting.mockReturnValueOnce(full);
      const published = publish(2, "Later.");
      await waiting.promise;
      await runtime.stopOutput();
      (await published).unwrap();
      expect(shown()).not.toContain("Later.");
      expect(fixture.fatalErrors).toEqual([]);
    } finally {
      sleeping.mockRestore();
      projecting.mockRestore();
      await fixture.close();
    }
  });

  test("an attachment on its way to a kept turn is shown after a rewind", async () => {
    const fixture = await createNativeIntegrationFixture();
    try {
      const { store, runtime } = fixture;
      const thread = store.createThread("owner", { commandId: "rewound" }).unwrap();
      const run = (text: string) => {
        const { inputId } = store.acceptInput("owner", nativePrompt(thread.id, text)).unwrap();
        const { requestId } = store.getInput(inputId).unwrap();
        store.settleInput(inputId, "admitted").unwrap();
        const attempt = store.beginOutputAttempt(requestId).unwrap();
        store.markInputCompleted(inputId).unwrap();
        store.setActiveRun(thread.id, 0).unwrap();
        return { ...attempt, requestId };
      };
      const kept = run("Kept");
      const discarded = run("Discarded");
      const upload = async (filename: string) => {
        const bytes = new TextEncoder().encode(filename);
        const input = {
          threadId: thread.id,
          filename,
          mediaType: "text/plain",
          size: bytes.byteLength,
        };
        const { id } = runtime.resources.reserve("owner", input).unwrap();
        return (await runtime.resources.upload("owner", id, new Response(bytes).body!)).unwrap();
      };
      const lost = await upload("discarded.txt");
      const report = await upload("kept.txt");
      const { revision } = store.getThreadRecord(thread.id).unwrap();
      const rewind = { threadId: thread.id, commandId: "rewind", historyGeneration: 0, revision };
      store.beginRewind("owner", { ...rewind, turnId: discarded.turnId }).unwrap();

      const attach = async (turn: typeof kept, { id, filename, mediaType, size }: typeof report) =>
        (
          await createNativeBusOutputSink(fixture.bus)({
            threadId: thread.id,
            turnId: turn.turnId,
            generation: turn.generation,
            requestId: turn.requestId,
            attemptId: turn.attemptId,
            sequence: 1,
            ordinal: 1,
            eventId: `attach-${id}`,
            occurredAt: 100,
            payload: {
              type: "resource",
              stepId: "step",
              position: 1,
              resourceId: id,
              filename,
              mediaType,
              size,
            },
          })
        ).unwrap();
      await attach(discarded, lost);
      await attach(kept, report);
      await waitForStore(store, () => store.getUpload(report.id).unwrap().published);
      store.finishMutation(thread.id, 1).unwrap();

      expect(store.getUpload(lost.id).unwrap().published).toBe(false);
      expect(JSON.stringify(store.sync("owner", thread.id).unwrap())).toContain(report.id);
      expect(fixture.fatalErrors).toEqual([]);
    } finally {
      await fixture.close();
    }
  });

  test("delivery, startup and maintenance get past deferred sends that cannot be delivered or linked", async () => {
    let database!: Database;
    const fixture = await createNativeIntegrationFixture({
      realBus: true,
      seed: (_store, _transcript, opened) => {
        database = opened;
      },
    });
    const { store, runtime } = fixture;
    const queue = (commandId: string, starterId = "owner") => {
      const threadId = store.createThread(starterId, { commandId }).unwrap().id;
      for (const id of [commandId, `${commandId}-later`]) {
        const parts = [{ type: "text" as const, text: "Report" }];
        store
          .queueSurfaceSend("owner", threadId, id, { id, role: "assistant", parts }, true, {
            transcriptRequestId: `${commandId}-run`,
          })
          .unwrap();
        store.settleSurfaceSends(id).unwrap();
      }
      return (id: string) => store.readDisplayMessage("owner", threadId, id).isOk();
    };
    try {
      await runtime.stopOutput();
      store
        .upsertUser({
          id: "former",
          providerId: "former",
          displayName: "Former",
          role: "participant",
          toolMode: "full",
        })
        .unwrap();
      const refused = queue("refused");
      const unlinked = queue("unlinked", "former");
      const healthy = queue("healthy");
      database.run("DELETE FROM native_records WHERE kind='user' AND id='former'");
      database.run(
        `UPDATE native_records SET data_json=json_set(data_json,'$.value.messages[0].message.parts[0]',json('{"type":"data-resource","id":"gone","data":{"resourceId":"gone","name":"a.txt","mediaType":"text/plain","size":1,"state":"ready"}}')) WHERE kind='send-group' AND json_extract(data_json,'$.value.requestId')='refused'`,
      );

      runtime.flushSurfaceSends().unwrap();
      (await runtime.startOutput()).unwrap();
      (await runtime.maintain()).unwrap();
      expect(refused("refused")).toBe(false);
      expect(refused("refused-later")).toBe(true);
      expect(unlinked("unlinked-later")).toBe(true);
      expect(healthy("healthy")).toBe(true);
      expect(fixture.fatalErrors).toEqual([]);
    } finally {
      await fixture.close();
    }
  });

  test("startup skips and logs a deferred send that does not decode", async () => {
    const fixture = await createNativeIntegrationFixture({
      seed: (store, _transcript, database) => {
        const thread = store.createThread("owner", { commandId: "target" }).unwrap();
        for (const id of ["broken", "kept"]) {
          store
            .queueSurfaceSend(
              "owner",
              thread.id,
              id,
              { id, role: "assistant", parts: [{ type: "text", text: id }] },
              true,
            )
            .unwrap();
          store.settleSurfaceSends(id).unwrap();
        }
        store.deliverSurfaceSends().unwrap();
        database.run(
          "UPDATE native_records SET data_json=json_set(data_json,'$.value.messages[0].silent','maybe') WHERE kind='send-group' AND json_extract(data_json,'$.value.requestId')='broken'",
        );
      },
    });
    try {
      await fixture.runtime.stopOutput();
      (await fixture.runtime.startOutput()).unwrap();
      const [link] = fixture.transcript.listSurfaceMessagesForRequest({ requestId: "kept" });
      expect(link?.messageId).toBe("kept");
      expect(fixture.warnings.map(({ message }) => message)).toEqual([
        "Native deferred send was not linked to its request",
      ]);
    } finally {
      await fixture.close();
    }
  });

  test("startup skips stored rows that do not decode and finishes the work of the others", async () => {
    const serve = Bun.serve;
    using _listener = spyOn(Bun, "serve").mockImplementation((options) => {
      if (options.port === 8788) options.port = 0;
      return serve(options);
    });
    let accepted = "";
    const threads: Record<string, string> = {};
    const fixture = await createNativeIntegrationFixture({
      realBus: true,
      operatorTokenSha256: "0".repeat(64),
      seed: (store, _transcript, database) => {
        const broken: [kind: string, id: string, field: string][] = [];
        const create = (name: string, ephemeralSessionId?: string) => {
          threads[name] = store
            .createThread("owner", { commandId: name, title: name, ephemeralSessionId })
            .unwrap().id;
          return threads[name];
        };
        const accept = (threadId: string) =>
          store.acceptInput("owner", nativePrompt(threadId, "Answer this")).unwrap().inputId;

        broken.push(["input", accept(create("input-broken")), "text"]);
        accepted = accept(create("input"));

        for (const name of ["deleted-row", "deleted-input", "deleted"]) {
          const id = create(name);
          const input = accept(id);
          store.deleteThread("owner", { threadId: id, commandId: `delete-${name}` }).unwrap();
          if (name === "deleted-row") broken.push(["thread", id, "title"]);
          if (name === "deleted-input") broken.push(["input", input, "text"]);
        }

        broken.push(["thread", create("temporary-broken", crypto.randomUUID()), "title"]);
        create("temporary", crypto.randomUUID());

        for (const name of ["sends-row", "sends-thread", "sends-turn", "sends"]) {
          const id = create(name);
          const message = {
            id: name,
            role: "assistant" as const,
            parts: [{ type: "text" as const, text: name }],
          };
          store.queueSurfaceSend("owner", id, name, message, true).unwrap();
          if (name !== "sends-row") store.settleSurfaceSends(name).unwrap();
          if (name === "sends-turn") {
            store.postMessage("owner", id, message).unwrap();
            broken.push(["turn", name, "messages[0].role"]);
          }
          if (name === "sends-thread") broken.push(["thread", id, "title"]);
        }
        for (const [kind, id, field] of broken)
          database
            .query(
              "UPDATE native_records SET data_json=json_set(data_json,?,7) WHERE kind=? AND id=?",
            )
            .run(`$.value.${field}`, kind, id);
        database.run(
          "UPDATE native_records SET data_json=json_set(data_json,'$.value.messages[0].silent',7) WHERE kind='send-group' AND thread_id=?",
          [threads["sends-row"]!],
        );
      },
    });
    try {
      const { store, runtime } = fixture;
      expect(store.getInput(accepted).unwrap().state).not.toBe("queued");
      (await runtime.recoverOperator()).unwrap();
      await runtime.stopOutput();
      (await runtime.startOutput()).unwrap();
      expect(store.getThreadRecord(threads.deleted!).unwrap().mutationPending).toBe(false);
      expect(store.getThreadRecord(threads["deleted-input"]!).unwrap().mutationPending).toBe(true);
      expect(store.getThreadRecord(threads.temporary!).unwrap().deleted).toBe(true);
      expect(store.readDisplayMessage("owner", threads.sends!, "sends").unwrap().id).toBe("sends");
      expect(fixture.fatalErrors).toEqual([]);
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
      const receipt = await first.client.inputs.submit(nativePrompt(thread.id, "Hello native"));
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

function publishedAttachment(store: NativeStore) {
  const origin = store
    .createThread("owner", { commandId: crypto.randomUUID(), title: "Attachment source" })
    .unwrap();
  const upload = store
    .reserveUpload("owner", {
      threadId: origin.id,
      filename: "notes.txt",
      mediaType: "text/plain",
      size: 1,
    })
    .unwrap();
  store
    .settleUpload(upload.id, {
      attempt: upload.attempt,
      historyGeneration: 0,
      state: "ready",
      resourceUri: "resource://notes",
    })
    .unwrap();
  store.publishUpload("owner", upload.id).unwrap();
  return upload;
}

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
    const upload = publishedAttachment(fixture.store);
    const thread = await client.threads.create({ commandId: crypto.randomUUID(), title: "Queue" });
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
      threadId: upload.threadId,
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
        runId: fixture.store.getInput(initial.inputId).unwrap().requestId,
        inputId: affected.inputId,
      }),
    ).rejects.toMatchObject({ code: "CONFLICT" });
    release.resolve();
    await completed(fixture.store, later.inputId);
    expect(fixture.store.getInput(affected.inputId).unwrap().state).toBe("failed");
    expect(prompts).toEqual([expect.stringContaining("Begin"), expect.stringContaining("Later")]);
  } finally {
    release.resolve();
    await fixture.close();
  }
});

test("two sockets deliver only the selected follow-up to the active run", async () => {
  const received = Promise.withResolvers<void>();
  const finish = Promise.withResolvers<void>();
  const started = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const prompts: string[] = [];
  const histories: string[] = [];
  const fixture = await createNativeIntegrationFixture({
    realBus: true,
    model: new MockLanguageModelV4({
      doStream: async ({ prompt }) => {
        prompts.push(JSON.stringify(prompt.at(-1)));
        histories.push(JSON.stringify(prompt));
        if (prompts.length === 2) {
          received.resolve();
          await finish.promise;
        }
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
    const later = await first.inputs.submit(nativePrompt(thread.id, "Later", "followup"));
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
    const input = fixture.store.getInput(selected.inputId).unwrap();
    const runId = fixture.store.getInput(initial.inputId).unwrap().requestId;
    expect(selected.state).toBe("uploading");
    expect(
      (await first.runs.queue({ threadId: thread.id, includeSendNow: true })).items[2]?.canSendNow,
    ).toBeUndefined();
    const response = await fetch(new URL(`api/uploads/${upload.id}`, fixture.url), {
      method: "PUT",
      headers: { authorization: `Bearer ${fixture.token}` },
      body: bytes,
    });
    expect(response.status).toBe(200);
    const { items } = await first.runs.queue({ threadId: thread.id, includeSendNow: true });
    expect(items[2]).toMatchObject({
      inputId: selected.inputId,
      text: text.slice(0, 4096),
      canSendNow: true,
    });
    expect((await first.runs.queue({ threadId: thread.id })).items[2]?.canSendNow).toBeUndefined();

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
    expect(fixture.store.getThreadRecord(thread.id).unwrap().activeRunId).toBe(runId);
    await expect(
      first.runs.withdrawQueued({
        threadId: thread.id,
        historyGeneration: 0,
        inputId: selected.inputId,
        commandId: crypto.randomUUID(),
      }),
    ).rejects.toMatchObject({ code: "CONFLICT" });
    const streamId = await withBusDeadline(published.promise, "selected steer publication", 2000);
    await bus.waitForCommit(streamId, "cmd.request");
    bus.publisher.publish = publish;
    release.resolve();
    await withBusDeadline(received.promise, "selected message reached the active model");
    expect(prompts).toEqual([expect.stringContaining("Begin"), expect.stringContaining(text)]);
    expect(fixture.store.getThreadRecord(thread.id).unwrap().activeRunId).toBe(runId);
    expect(fixture.store.getInput(initial.inputId).unwrap().completedAt).toBeUndefined();
    expect(
      (await first.runs.queue({ threadId: thread.id })).items.map((item) => item.inputId),
    ).toEqual([earlier.inputId, later.inputId]);
    expect(fixture.store.getInput(selected.inputId).unwrap().attachmentIds).toEqual([upload.id]);
    finish.resolve();
    await withBusDeadline(completed(fixture.store, later.inputId), "remaining follow-ups", 2500);
    expect(fixture.store.getInput(selected.inputId).unwrap()).toMatchObject({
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
    await withBusDeadline(completed(fixture.store, selected.inputId), "steer completion");
    fixture.transcript.applyRetention(Date.now() + 365 * 86_400_000);
    expect(fixture.transcript.getRequestTranscript({ requestId: runId }).unwrap()).toBeNull();
    const next = await first.inputs.submit(nativePrompt(thread.id, "After retention"));
    await withBusDeadline(completed(fixture.store, next.inputId), "reconstructed history");
    expect(histories.at(-1)!.split("Keep the tail.")).toHaveLength(2);
    expect(fixture.fatalErrors).toEqual([]);
  } finally {
    finish.resolve();
    release.resolve();
    await fixture.close();
  }
});

async function createPausedNativeRun(realBus: true | "session" = true) {
  const started = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const prompts: string[] = [];
  const fixture = await createNativeIntegrationFixture({
    realBus,
    model: new MockLanguageModelV4({
      doStream: async ({ prompt }) => {
        prompts.push(JSON.stringify(prompt.at(-1)));
        started.resolve();
        await release.promise;
        return nativeFixtureTextResponse("Done.");
      },
    }),
  });
  return { fixture, started, release, prompts };
}

async function failStoredBlobRead(
  fixture: Awaited<ReturnType<typeof createNativeIntegrationFixture>>,
  runId: string,
) {
  const bus = fixture.realBus!;
  const open = bus.blobs.open.bind(bus.blobs);
  const upload = (
    await bus.blobs.startUpload({
      source: new TextEncoder().encode("retained history"),
      retention: { kind: "durable" },
    })
  ).unwrap();
  const ref = (await upload.completion).unwrap();
  const save = fixture.transcript.saveRequestTranscript.bind(fixture.transcript);
  fixture.transcript.saveRequestTranscript = (input) =>
    input.requestId !== runId
      ? save(input)
      : save({
          ...input,
          messages: [
            ...input.messages,
            {
              role: "assistant",
              content: [{ type: "blob", blob: ref, mediaType: "text/plain" }],
            },
          ],
        });
  bus.blobs.open = async (blob) =>
    blob.objectId !== ref.objectId
      ? open(blob)
      : Result.ok({
          ref,
          stream: new ReadableStream<Uint8Array>({
            start(controller) {
              controller.close();
            },
          }),
          completion: Promise.resolve(
            Result.err(new BlobReadSourceFailure({ message: "blob read" })),
          ),
        });
}

const preparationCases = [
  "missing",
  "retry follow-up",
  "delivery lookup",
  "blob read",
  "completed",
  "retry",
  "direct steer",
  "shutdown",
] as const;

test.each(preparationCases)(
  "Native retries a steer after SQLite preparation fails (%s)",
  async (state) => {
    const { fixture, started, release, prompts } = await createPausedNativeRun("session");
    const observed = Promise.withResolvers<void>();
    try {
      const bus = fixture.realBus!;
      const { client } = fixture.connect();
      const thread = await client.threads.create({ commandId: crypto.randomUUID(), title: state });
      const initial = await client.inputs.submit(nativePrompt(thread.id, "Begin"));
      await started.promise;
      const prepare = bus.store.prepare.bind(bus.store);
      const retryFollowUp = state === "retry follow-up";
      const readFault = state === "delivery lookup" || state === "blob read";
      const targetEnds = state === "missing" || retryFollowUp || readFault;
      bus.store.prepare = (input) => {
        if (!retryFollowUp && input.envelope.data.queue !== "steer") return prepare(input);
        observed.resolve();
        return Result.err(
          new RequestDeliverySqliteFailure({
            code: "SQLITE_BUSY",
            message: "Fixture preparation failure",
          }),
        );
      };
      const direct = state === "direct steer";
      const selected = await client.inputs.submit(
        nativePrompt(thread.id, "Selected", direct ? "steer" : "followup"),
      );
      const later = await client.inputs.submit(nativePrompt(thread.id, "Later", "followup"));
      const { deliveryId } = fixture.store.getInput(selected.inputId).unwrap();
      if (!direct)
        await client.runs.sendQueuedNow({
          threadId: thread.id,
          historyGeneration: 0,
          runId: fixture.store.getInput(initial.inputId).unwrap().requestId,
          inputId: selected.inputId,
        });
      await withBusDeadline(observed.promise, "steer handoff");
      expect(fixture.store.getInput(selected.inputId).unwrap().state).toBe("admitted");
      expect((await fixture.runtime.execution.kick(thread.id)).isErr()).toBeTrue();
      expect(bus.store.state(deliveryId).isErr()).toBeTrue();
      expect(bus.store.hasReceipt(deliveryId).unwrap()).toBeFalse();
      const lookup = bus.store.state.bind(bus.store);
      const open = bus.blobs.open.bind(bus.blobs);
      if (state === "delivery lookup") {
        bus.store.state = (id) =>
          id === deliveryId
            ? Result.err(new RequestDeliverySqliteFailure({ code: "SQLITE_BUSY", message: state }))
            : lookup(id);
      }
      if (state === "blob read")
        await failStoredBlobRead(
          fixture,
          fixture.store.getInput(initial.inputId).unwrap().requestId,
        );
      if (!targetEnds) bus.store.prepare = prepare;
      if (state === "shutdown") {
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
        const maintenance = fixture.runtime.maintain();
        const joining = Promise.withResolvers<void>();
        const drain = fixture.runtime.execution.drainPublications;
        let joined = false;
        fixture.runtime.execution.drainPublications = async () => {
          joining.resolve();
          const result = await drain();
          joined = true;
          return result;
        };
        try {
          await withBusDeadline(entered.promise, "maintenance publication");
          const stopping = fixture.runtime.stopIngress();
          await withBusDeadline(joining.promise, "ingress publication drain");
          expect(joined).toBeFalse();
          expect(bus.store.state(deliveryId).unwrap().state).toBe("prepared");
          unblock.resolve();
          await withBusDeadline(stopping, "publication joined");
          expect(joined).toBeTrue();
        } finally {
          unblock.resolve();
          (await maintenance).unwrap();
        }
        return;
      }
      if (!targetEnds) {
        (await fixture.runtime.maintain()).unwrap();
        await bus.waitForCommit(
          bus.store.load(deliveryId).unwrap().publication!.streamId,
          "cmd.request",
        );
      }
      release.resolve();
      await completed(fixture.store, initial.inputId);
      if (retryFollowUp || readFault) {
        await fixture.runner.waitForIdle();
        if (readFault) {
          expect(fixture.warnings).toContainEqual(
            expect.objectContaining({
              message:
                state === "delivery lookup"
                  ? "Native input could not be moved on"
                  : "Native input admission deferred",
              error: expect.objectContaining({ message: state }),
            }),
          );
          expect(prompts).toEqual([expect.stringContaining("Begin")]);
          expect(fixture.store.getInput(selected.inputId).unwrap().state).toBe("admitted");
          const retry = await fixture.runtime.execution.kick(thread.id);
          expect(retry.match({ ok: () => null, err: (error) => error.message })).toBe(
            state === "delivery lookup" ? null : state,
          );
          bus.store.state = lookup;
          bus.blobs.open = open;
        }
        expect(fixture.runner.getActiveLevel1Work()).toHaveLength(0);
        expect(fixture.store.getInput(later.inputId).unwrap().state).toBe("queued");
        bus.store.prepare = prepare;
        (await fixture.runtime.maintain()).unwrap();
        (await fixture.runtime.maintain()).unwrap();
      }
      await withBusDeadline(completed(fixture.store, later.inputId), "queue progression");
      (await fixture.runtime.maintain()).unwrap();
      expect(fixture.fatalErrors).toEqual([]);
      const final = fixture.store.getInput(selected.inputId).unwrap();
      expect(final.completedAt).toBeDefined();
      if (state === "completed") {
        expect(bus.store.state(deliveryId).unwrap()).toMatchObject({
          state: "terminal",
          outcome: { kind: "completed" },
        });
        expect(bus.store.hasReceipt(deliveryId).unwrap()).toBeTrue();
      }
      if (targetEnds) {
        expect(final.mode).toBe("followup");
        expect(final.deliveryId).not.toBe(deliveryId);
        expect(bus.store.hasReceipt(deliveryId).unwrap()).toBeFalse();
      } else {
        expect(final.deliveryId).toBe(deliveryId);
      }
      expect(prompts).toEqual([
        expect.stringContaining("Begin"),
        expect.stringContaining("Selected"),
        expect.stringContaining("Later"),
      ]);
    } finally {
      release.resolve();
      await fixture.close();
    }
  },
);

test.each([
  "prepared",
  "prepared second",
  "both pending",
  "accepted",
  "second steer",
  "parked",
] as const)("Send Now preserves queue order while delivery is unresolved (%s)", async (state) => {
  const { fixture, started, release, prompts } = await createPausedNativeRun();
  const observed = Promise.withResolvers<string>();
  const project = Promise.withResolvers<void>();
  try {
    const bus = fixture.realBus!;
    const { client } = fixture.connect();
    const thread = await client.threads.create({ commandId: crypto.randomUUID(), title: state });
    const initial = await client.inputs.submit(nativePrompt(thread.id, "Begin"));
    await started.promise;
    const enqueue = (text: string) =>
      client.inputs.submit(nativePrompt(thread.id, text, "followup"));
    const second = state === "prepared second" || state === "both pending";
    const first = await enqueue(second ? "Earlier" : "Selected");
    const last = await enqueue(second ? "Selected" : "Later");
    const selected = second ? last : first;
    const { deliveryId } = fixture.store.getInput(selected.inputId).unwrap();
    const prepared = state === "prepared" || second;
    const publish = bus.publisher.publish.bind(bus.publisher);
    const abandon = bus.publisher.abandon.bind(bus.publisher);
    if (prepared) {
      bus.publisher.publish = async (request) =>
        request.requestDeliveryId === deliveryId || state === "both pending"
          ? Result.err(
              new EventPublishTransportFailed({
                cause: new Error("Fixture transport failure"),
                eventType: lilacEventTypes.CmdRequestMessage,
                message: "Fixture transport unavailable",
              }),
            )
          : publish(request);
      bus.publisher.abandon = async (request) => {
        const result = await abandon(request);
        if (request.claim.requestDeliveryId === deliveryId) observed.resolve("prepared");
        return result;
      };
    }
    const accept = bus.store.accept.bind(bus.store);
    let attempts = 0;
    bus.store.accept = (input) => {
      if (input.requestDeliveryId === deliveryId && ++attempts === 1 && state === "parked")
        return Result.err(
          new RequestDeliverySqliteFailure({
            code: "SQLITE_BUSY",
            message: "Fixture admission failure",
          }),
        );
      return accept(input);
    };
    const handle = bus.coordinator.handleDelivery.bind(bus.coordinator);
    bus.coordinator.handleDelivery = async (id) => {
      const result = await handle(id);
      if (id === deliveryId && !prepared) {
        observed.resolve(result.disposition);
        await project.promise;
      }
      return result;
    };
    const target = {
      threadId: thread.id,
      historyGeneration: 0,
      runId: fixture.store.getInput(initial.inputId).unwrap().requestId,
    };
    await client.runs.sendQueuedNow({ ...target, inputId: selected.inputId });
    expect(await withBusDeadline(observed.promise, "steer handoff")).toBe(
      prepared ? "prepared" : state === "parked" ? "park" : "accepted",
    );
    expect(fixture.store.getInput(selected.inputId).unwrap().state).toBe("admitted");
    expect(bus.store.state(deliveryId).unwrap().state).toBe(
      prepared || state === "parked" ? "prepared" : "accepted",
    );
    if (state === "second steer") {
      const complete = fixture.store.markInputCompleted.bind(fixture.store);
      fixture.store.markInputCompleted = (id) => {
        if (id === initial.inputId) {
          fixture.store.markInputCompleted = complete;
          fixture.store.sendQueuedNow("owner", { ...target, inputId: last.inputId }).unwrap();
        }
        return complete(id);
      };
    }
    release.resolve();
    await completed(fixture.store, initial.inputId);
    await fixture.runner.waitForIdle();
    (await fixture.runtime.maintain()).unwrap();
    if (state === "both pending") {
      expect(fixture.runner.getActiveLevel1Work()).toHaveLength(0);
      expect(fixture.store.getInput(first.inputId).unwrap().state).toBe("admitted");
      expect(prompts).toEqual([expect.stringContaining("Begin")]);
    } else if (second) {
      await withBusDeadline(completed(fixture.store, first.inputId), "earlier follow-up");
      expect(prompts).toEqual([
        expect.stringContaining("Begin"),
        expect.stringContaining("Earlier"),
      ]);
    } else {
      expect(fixture.store.getInput(last.inputId).unwrap().state).toBe("queued");
      expect(prompts).toEqual([expect.stringContaining("Begin")]);
    }
    if (prepared) {
      bus.publisher.publish = publish;
      bus.publisher.abandon = abandon;
      (
        await bus.coordinator.recoverPreparedPublications(bus.publisher, {
          unpublishedOnly: true,
        })
      ).unwrap();
    }
    project.resolve();
    await bus.waitForCommit(
      bus.store.load(deliveryId).unwrap().publication!.streamId,
      "cmd.request",
    );
    (await fixture.runtime.maintain()).unwrap();
    await withBusDeadline(completed(fixture.store, last.inputId), "queue progression");
    (await fixture.runtime.maintain()).unwrap();
    expect(fixture.fatalErrors).toEqual([]);
    const final = fixture.store.getInput(selected.inputId).unwrap();
    expect(final.completedAt).toBeDefined();
    expect(final.deliveryId).not.toBe(deliveryId);
    expect(attempts).toBe(prepared ? 0 : 1);
    expect(bus.store.state(deliveryId).unwrap()).toMatchObject({
      state: "terminal",
      outcome: { kind: prepared || state === "parked" ? "cancelled" : "abandoned" },
    });
    expect(prompts).toEqual([
      expect.stringContaining("Begin"),
      expect.stringContaining(second ? "Earlier" : "Selected"),
      expect.stringContaining(second ? "Selected" : "Later"),
    ]);
  } finally {
    project.resolve();
    release.resolve();
    await fixture.close();
  }
});

test.each([
  ["queued", "retained", "first"],
  ["admitted", "retained", "first"],
  ["queued", "retained", "fourth"],
  ["admitted", "retained", "fourth"],
  ["queued", "expired", "fourth"],
  ["admitted", "expired", "fourth"],
  ["queued", "retained", "revoked"],
  ["admitted", "retained", "revoked"],
  ["queued", "expired", "revoked"],
  ["admitted", "expired", "revoked"],
  ["queued", "expired", "attachment removed"],
  ["admitted", "expired", "attachment removed"],
] as const)(
  "Native startup reconciles unpublished Send Now (%s, transcript %s, %s)",
  async (state, retention, scenario) => {
    const revoked = scenario === "revoked";
    const author = revoked ? "editor" : "owner";
    const rejected = revoked || scenario === "attachment removed";
    const text = "Recover this follow-up";
    let selected!: { inputId: string; deliveryId: string };
    let lastEarlierId: string | undefined;
    const counts: number[] = [];
    const prompts: string[] = [];
    const fixture = await createNativeIntegrationFixture({
      realBus: true,
      model: new MockLanguageModelV4({
        doStream: async ({ prompt }) => {
          counts.push(JSON.stringify(prompt).split(text).length - 1);
          prompts.push(JSON.stringify(prompt.at(-1)));
          return nativeFixtureTextResponse("Done.");
        },
      }),
      seed: (store, transcript) => {
        const thread = store
          .createThread("owner", {
            commandId: crypto.randomUUID(),
            title: "Restarted queue",
          })
          .unwrap();
        const access = { threadId: thread.id, userId: author };
        if (revoked) {
          store
            .upsertUser({
              id: author,
              providerId: author,
              displayName: "Guest",
              role: "participant",
              toolMode: "full",
            })
            .unwrap();
          store.shareThread("owner", { ...access, grant: "edit" }).unwrap();
        }
        const accept = (
          text: string,
          mode: "prompt" | "followup",
          actor = "owner",
          attachmentIds: string[] = [],
        ) =>
          store
            .acceptInput(
              actor,
              { ...nativePrompt(thread.id, text, mode), attachmentIds },
              {
                resolvedModelRequest: {
                  alias: "main",
                  spec: "openai/native-fixture",
                  provider: "openai",
                  modelId: "native-fixture",
                  reasoningDisplay: "simple",
                },
              },
            )
            .unwrap();
        const initial = accept("Finished prompt", "prompt");
        const active = store.prepareInput(initial.inputId).unwrap()!;
        store.settleInput(initial.inputId, "admitted").unwrap();
        store.setActiveRun(thread.id, 0, active.requestId).unwrap();
        if (scenario !== "first") {
          accept("B-marker", "followup");
          lastEarlierId = accept("C-marker", "followup").inputId;
        }
        const origin = scenario === "attachment removed" ? publishedAttachment(store) : undefined;
        const receipt = accept(text, "followup", author, origin ? [origin.id] : []);
        store
          .sendQueuedNow(author, {
            threadId: thread.id,
            historyGeneration: 0,
            inputId: receipt.inputId,
            runId: active.requestId,
          })
          .unwrap();
        if (state === "admitted" || scenario === "first") {
          const prepared = store.prepareInput(receipt.inputId).unwrap()!;
          expect(prepared.turnId).toBe(active.turnId);
        }
        if (state === "admitted") store.settleInput(receipt.inputId, state).unwrap();
        selected = {
          inputId: receipt.inputId,
          deliveryId: store.getInput(receipt.inputId).unwrap().deliveryId,
        };
        if (revoked) store.shareThread("owner", { ...access, grant: null }).unwrap();
        if (origin)
          store
            .deleteThread("owner", { threadId: origin.threadId, commandId: crypto.randomUUID() })
            .unwrap();
        transcript
          .saveRequestTranscript({
            requestId: active.requestId,
            sessionId: `native:${thread.id}`,
            requestClient: "native",
            messages: [
              { role: "user", content: "Finished prompt" },
              { role: "assistant", content: "Done." },
            ],
          })
          .unwrap();
        store.markInputCompleted(initial.inputId).unwrap();
        store.setActiveRun(thread.id, 0, undefined).unwrap();
        const expired = retention === "expired";
        if (expired) transcript.applyRetention(Date.now() + 365 * 86_400_000);
        expect(
          transcript.getRequestTranscript({ requestId: active.requestId }).unwrap() === null,
        ).toBe(expired);
      },
    });
    try {
      if (lastEarlierId)
        await withBusDeadline(completed(fixture.store, lastEarlierId), "earlier follow-ups");
      const ended = rejected
        ? waitForStore(
            fixture.store,
            () => fixture.store.getInput(selected.inputId).unwrap().state === "failed",
          )
        : completed(fixture.store, selected.inputId);
      await withBusDeadline(ended, "startup recovery");
      const recovered = fixture.store.getInput(selected.inputId).unwrap();
      expect(recovered.mode).toBe("followup");
      expect(recovered.deliveryId).not.toBe(selected.deliveryId);
      expect(fixture.realBus!.store.hasReceipt(selected.deliveryId).unwrap()).toBeFalse();
      expect(fixture.fatalErrors).toEqual([]);
      const before = lastEarlierId ? ["B-marker", "C-marker"] : [];
      const order = rejected ? before : [...before, text];
      expect(prompts).toEqual(order.map((message) => expect.stringContaining(message)));
      expect(counts).toEqual(order.map((message) => (message === text ? 1 : 0)));
    } finally {
      await fixture.close();
    }
  },
);
