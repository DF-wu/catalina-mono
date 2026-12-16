import { Result } from "better-result";
import { projectNativeOutput } from "../../../src/surface/native/output-projection";
import { Attachment } from "../../../src/tool-server/tools/attachment";
import { readFile, rm } from "node:fs/promises";
import { MockLanguageModelV4, simulateReadableStream } from "ai/test";
import { describe, expect, test } from "bun:test";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";
import {
  createNativeIntegrationFixture,
  integrationValue,
  nativeFixtureTextResponse,
} from "./integration-fixture";
import { waitForStore } from "./turn-fixture";
import type { NativeStore } from "../../../src/surface/native/store";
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
    await waitForStore(fixture.store, () => {
      const snapshot = integrationValue(fixture.store.sync("owner", thread.id));
      return (
        snapshot.kind === "window" &&
        snapshot.slots.some(
          (slot) =>
            slot.kind === "ready" && slot.turnId === first.turnId && slot.state === "complete",
        )
      );
    });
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

function completed(store: NativeStore, inputId: string) {
  return waitForStore(
    store,
    () => integrationValue(store.getInput(inputId)).completedAt !== undefined,
  );
}

function nativePrompt(
  threadId: string,
  text: string,
  mode: "prompt" | "steer" | "followup" = "prompt",
) {
  return {
    threadId,
    text,
    mode,
    commandId: crypto.randomUUID(),
    historyGeneration: 0,
    attachmentIds: [],
    skillIds: [],
  };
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

test("rewind removes discarded model context and reconnect cannot restore its suffix", async () => {
  const prompts: string[] = [];
  const fixture = await createNativeIntegrationFixture({
    realBus: true,
    model: new MockLanguageModelV4({
      modelId: "rewind-fixture",
      doStream: async ({ prompt }) => {
        prompts.push(JSON.stringify(prompt));
        return nativeFixtureTextResponse(`reply-${prompts.length}`);
      },
    }),
  });
  try {
    const { client } = fixture.connect();
    const thread = await client.threads.create({ commandId: crypto.randomUUID(), title: "Rewind" });
    const first = await client.inputs.submit({
      threadId: thread.id,
      commandId: crypto.randomUUID(),
      historyGeneration: 0,
      text: "keep-first",
      mode: "prompt",
      attachmentIds: [],
      skillIds: [],
    });
    await completed(fixture.store, first.inputId);
    const second = await client.inputs.submit({
      threadId: thread.id,
      commandId: crypto.randomUUID(),
      historyGeneration: 0,
      text: "erase-second",
      mode: "prompt",
      attachmentIds: [],
      skillIds: [],
    });
    await completed(fixture.store, second.inputId);
    await fixture.runner.waitForIdle();
    await waitForStore(fixture.store, () => {
      const snapshot = integrationValue(fixture.store.sync("owner", thread.id));
      return (
        snapshot.kind === "window" &&
        snapshot.slots.some(
          (slot) =>
            slot.kind === "ready" && slot.turnId === second.turnId && slot.state === "complete",
        )
      );
    });
    const before = await client.threads.sync({ threadId: thread.id });
    if (!second.turnId) throw new Error("Full turn missing stable identity");
    const rewind = await client.threads.rewind({
      threadId: thread.id,
      commandId: crypto.randomUUID(),
      historyGeneration: 0,
      expectedRevision: before.checkpoint.projectionRevision,
      turnId: second.turnId,
    });
    expect(rewind.text).toBe("erase-second");
    expect(rewind.checkpoint.historyGeneration).toBe(1);
    const staleReplay = await fixture
      .connect()
      .client.threads.sync({ threadId: thread.id, checkpoint: before.checkpoint });
    expect(staleReplay.kind).toBe("window");
    expect(staleReplay.checkpoint.historyGeneration).toBe(1);
    expect(JSON.stringify(staleReplay)).not.toContain("erase-second");
    const replacement = await client.inputs.submit({
      threadId: thread.id,
      commandId: crypto.randomUUID(),
      historyGeneration: 1,
      text: "replacement-third",
      mode: "prompt",
      attachmentIds: [],
      skillIds: [],
    });
    await completed(fixture.store, replacement.inputId);
    expect(prompts).toHaveLength(3);
    expect(prompts[2]).toContain("keep-first");
    expect(prompts[2]).toContain("reply-1");
    expect(prompts[2]).toContain("replacement-third");
    expect(prompts[2]).not.toContain("erase-second");
    expect(prompts[2]).not.toContain("reply-2");
    expect(fixture.fatalErrors).toEqual([]);
  } finally {
    await fixture.close();
  }
});

test("file input is acknowledged before upload and model admission waits for its resource URI", async () => {
  const prompts: string[] = [];
  const fixture = await createNativeIntegrationFixture({
    realBus: true,
    model: new MockLanguageModelV4({
      modelId: "upload-fixture",
      doStream: async ({ prompt }) => {
        prompts.push(JSON.stringify(prompt));
        return nativeFixtureTextResponse("File received.");
      },
    }),
  });
  try {
    const { client } = fixture.connect();
    const thread = await client.threads.create({ commandId: crypto.randomUUID(), title: "Upload" });
    const bytes = new TextEncoder().encode("native attachment contents");
    const upload = await client.resources.reserve({
      threadId: thread.id,
      commandId: crypto.randomUUID(),
      name: "report.txt",
      mediaType: "text/plain",
      size: bytes.byteLength,
    });
    const receipt = await client.inputs.submit({
      threadId: thread.id,
      commandId: crypto.randomUUID(),
      historyGeneration: 0,
      text: "Inspect upload",
      mode: "prompt",
      attachmentIds: [upload.id],
      skillIds: [],
    });
    expect(receipt.state).toBe("uploading");
    expect(prompts).toHaveLength(0);
    const pending = await client.threads.sync({ threadId: thread.id });
    expect(JSON.stringify(pending)).toContain("report.txt");
    expect(JSON.stringify(pending)).toContain("pending");
    const response = await fetch(new URL(`api/uploads/${upload.id}`, fixture.url), {
      method: "PUT",
      headers: { authorization: `Bearer ${fixture.token}` },
      body: bytes,
    });
    expect(response.status).toBe(200);
    await completed(fixture.store, receipt.inputId);
    expect(prompts).toHaveLength(1);
    expect(prompts[0]).toContain("resource://");
    const final = await client.resources.get({ resourceId: upload.id });
    expect(final.state).toBe("ready");
    expect(fixture.fatalErrors).toEqual([]);
  } finally {
    await fixture.close();
  }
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

test("two sockets steer the active turn, compete to withdraw a follow-up, remove and cancel", async () => {
  const started = Promise.withResolvers<void>();
  let modelCalls = 0;
  const fixture = await createNativeIntegrationFixture({
    realBus: true,
    model: new MockLanguageModelV4({
      modelId: "cancel-fixture",
      doStream: async ({ abortSignal }) => {
        modelCalls += 1;
        started.resolve();
        await new Promise<void>((resolve) => {
          if (abortSignal?.aborted) return resolve();
          abortSignal?.addEventListener("abort", () => resolve(), { once: true });
        });
        throw Object.assign(new Error("Fixture canceled"), { name: "AbortError" });
      },
    }),
  });
  try {
    const first = fixture.connect().client;
    const second = fixture.connect().client;
    const thread = await first.threads.create({ commandId: crypto.randomUUID(), title: "Queue" });
    const active = await first.inputs.submit(nativePrompt(thread.id, "Begin"));
    await started.promise;
    const steer = await second.inputs.submit(nativePrompt(thread.id, "Adjust direction", "steer"));
    expect(steer.turnId).toBe(active.turnId);
    expect(steer.runId).toBe(integrationValue(fixture.store.getInput(active.inputId)).requestId);
    const removed = await first.inputs.submit(nativePrompt(thread.id, "Remove this", "followup"));
    const withdrawn = await first.inputs.submit(nativePrompt(thread.id, "Edit this", "followup"));
    const dropped = await second.inputs.submit(
      nativePrompt(thread.id, "Drop on cancel", "followup"),
    );
    expect(
      (await first.runs.queue({ threadId: thread.id })).items.map((item) => item.inputId),
    ).toEqual([removed.inputId, withdrawn.inputId, dropped.inputId]);
    const withdrawal = { threadId: thread.id, historyGeneration: 0, inputId: withdrawn.inputId };
    const attempts = await Promise.allSettled([
      first.runs.withdrawQueued({ ...withdrawal, commandId: crypto.randomUUID() }),
      second.runs.withdrawQueued({ ...withdrawal, commandId: crypto.randomUUID() }),
    ]);
    expect(attempts.filter((attempt) => attempt.status === "fulfilled")).toEqual([
      { status: "fulfilled", value: { text: "Edit this", skillIds: [], attachments: [] } },
    ]);
    expect(attempts.filter((attempt) => attempt.status === "rejected")).toEqual([
      { status: "rejected", reason: expect.objectContaining({ code: "CONFLICT" }) },
    ]);
    await second.runs.removeQueued({
      threadId: thread.id,
      commandId: crypto.randomUUID(),
      historyGeneration: 0,
      inputId: removed.inputId,
    });
    expect(
      (await first.runs.queue({ threadId: thread.id })).items.map((item) => item.inputId),
    ).toEqual([dropped.inputId]);
    await second.runs.cancel({
      threadId: thread.id,
      commandId: crypto.randomUUID(),
      historyGeneration: 0,
      runId: active.runId,
    });
    expect((await first.runs.queue({ threadId: thread.id })).items).toEqual([]);
    expect(integrationValue(fixture.store.getInput(removed.inputId)).state).toBe("canceled");
    expect(integrationValue(fixture.store.getInput(dropped.inputId)).state).toBe("canceled");
    expect(fixture.runner.getActiveLevel1Work()).toEqual([]);
    expect(modelCalls).toBe(1);
    expect(fixture.fatalErrors).toEqual([]);
  } finally {
    await fixture.close();
  }
});

test("shared reader sees only shared threads and cannot mutate their owner history or configuration", async () => {
  const fixture = await createNativeIntegrationFixture({
    realBus: true,
    additionalLocalUsers: [
      { userId: "reader", username: "reader", password: "reader-fixture-password" },
    ],
  });
  try {
    const owner = fixture.connect().client;
    const reader = fixture.connect(
      await fixture.loginAs("reader", "reader-fixture-password"),
    ).client;
    const shared = await owner.threads.create({ commandId: crypto.randomUUID(), title: "Shared" });
    const hidden = await owner.threads.create({ commandId: crypto.randomUUID(), title: "Private" });
    const receipt = await owner.inputs.submit(nativePrompt(shared.id, "Visible conversation"));
    await completed(fixture.store, receipt.inputId);
    expect((await reader.threads.list({})).items).toEqual([]);
    await owner.participants.set({ threadId: shared.id, userId: "reader", role: "read" });
    const list = await reader.threads.list({});
    expect(list.items.map((item) => item.id)).toEqual([shared.id]);
    expect(list.items[0]?.capabilities).toEqual({ read: true, edit: false, share: false });
    const history = await reader.threads.sync({ threadId: shared.id });
    expect(JSON.stringify(history)).toContain("Visible conversation");
    await expect(reader.threads.sync({ threadId: hidden.id })).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
    await expect(
      reader.inputs.submit(nativePrompt(shared.id, "Cannot write")),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(
      reader.runs.cancel({
        threadId: shared.id,
        commandId: crypto.randomUUID(),
        historyGeneration: 0,
      }),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    if (!receipt.turnId) throw new Error("Missing full turn identity");
    await expect(
      reader.threads.rewind({
        threadId: shared.id,
        commandId: crypto.randomUUID(),
        historyGeneration: 0,
        expectedRevision: history.checkpoint.projectionRevision,
        turnId: receipt.turnId,
      }),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(reader.config.read({ kind: "core" })).rejects.toMatchObject({ code: "FORBIDDEN" });
    const own = await reader.threads.create({
      commandId: crypto.randomUUID(),
      title: "Participant started",
    });
    expect(own.starterId).toBe("reader");
    expect((await owner.threads.list({})).items).toHaveLength(3);
    await owner.participants.remove({ threadId: shared.id, userId: "reader" });
    await expect(reader.threads.sync({ threadId: shared.id })).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
    expect(fixture.fatalErrors).toEqual([]);
  } finally {
    await fixture.close();
  }
});

test.each(["success", "error", "cancel"] as const)(
  "custom command publishes durable running and settled activity on %s",
  async (outcome) => {
    let commandModule: { release: { resolve: () => void } } | undefined;
    const modelPrompts: string[] = [];
    const fixture = await createNativeIntegrationFixture({
      realBus: true,
      prepare: async ({ dataDir }) => {
        const directory = path.join(dataDir, "cmds", "activity-fixture");
        await mkdir(directory, { recursive: true });
        await writeFile(
          path.join(directory, "def.json"),
          JSON.stringify({
            name: "activity-fixture",
            description: "Controlled integration command",
            args: [],
          }),
        );
        const entrypoint = path.join(directory, "index.ts");
        await writeFile(
          entrypoint,
          `
export const release = Promise.withResolvers();
export async function execute(_args, context) {
  await Promise.race([release.promise, new Promise(resolve => {
    if (context.abortSignal.aborted) return resolve();
    context.abortSignal.addEventListener("abort", resolve, { once: true });
  })]);
  ${outcome === "error" ? 'throw new Error("Controlled command failure");' : 'return { type: "text", value: "Controlled command result" };'}
}
`,
        );
        commandModule = await import(pathToFileURL(entrypoint).href);
      },
      model: new MockLanguageModelV4({
        doStream: async ({ prompt }) => {
          modelPrompts.push(JSON.stringify(prompt));
          return nativeFixtureTextResponse("Command handled.");
        },
      }),
    });
    try {
      const client = fixture.connect().client;
      const thread = await client.threads.create({
        commandId: crypto.randomUUID(),
        title: "Command activity",
      });
      const events = await client.threads.watch({ threadId: thread.id });
      await events.next();
      const running = Promise.withResolvers<void>();
      const activityStates: string[] = [];
      let terminalSeen = false;
      const observe = (async () => {
        for await (const event of events) {
          const changes =
            event.kind === "update"
              ? event.update.changes
              : event.kind === "replay" && event.reply.kind === "delta"
                ? event.reply.changes
                : [];
          for (const change of changes) {
            if (change.kind !== "set-part" || change.part.type !== "data-activity") continue;
            expect(change.part.data.label).toContain("activity-fixture");
            activityStates.push(change.part.data.state);
            if (change.part.data.state === "running") running.resolve();
          }
          terminalSeen ||= changes.some(
            (change) => change.kind === "turn-state" && change.state !== "running",
          );
          if (terminalSeen && activityStates.some((state) => state !== "running")) return;
        }
      })();
      const receipt = await client.inputs.submit({
        ...nativePrompt(thread.id, "Handle the command result"),
        command: { id: "custom:activity-fixture", arguments: "" },
      });
      await running.promise;
      const active = await client.threads.sync({ threadId: thread.id });
      expect(JSON.stringify(active)).toContain('"state":"running"');
      if (outcome === "cancel")
        await client.runs.cancel({
          threadId: thread.id,
          commandId: crypto.randomUUID(),
          historyGeneration: 0,
        });
      else commandModule?.release.resolve();
      await observe;
      if (outcome !== "cancel") await completed(fixture.store, receipt.inputId);
      expect(activityStates).toEqual(["running", outcome === "success" ? "complete" : "failed"]);
      const replay = await fixture.connect().client.threads.sync({ threadId: thread.id });
      expect(JSON.stringify(replay)).toContain("activity-fixture");
      expect(modelPrompts).toHaveLength(outcome === "success" ? 1 : 0);
      if (outcome === "success") expect(modelPrompts[0]).toContain("Controlled command result");
      expect(fixture.fatalErrors).toEqual([]);
    } finally {
      commandModule?.release.resolve();
      await fixture.close();
    }
  },
);

test("custom command submissions with invalid arguments are rejected before admission", async () => {
  const fixture = await createNativeIntegrationFixture({
    realBus: true,
    prepare: async ({ dataDir }) => {
      const directory = path.join(dataDir, "cmds", "typed-fixture");
      await mkdir(directory, { recursive: true });
      await writeFile(
        path.join(directory, "def.json"),
        JSON.stringify({
          name: "typed-fixture",
          description: "Typed integration command",
          args: [
            { key: "count", type: "number", required: true },
            { key: "mode", type: "string", choices: ["single", "spread"] },
          ],
        }),
      );
      await writeFile(
        path.join(directory, "index.ts"),
        'export function execute() { return { type: "text", value: "unused" }; }\n',
      );
    },
  });
  try {
    const client = fixture.connect().client;
    const thread = await client.threads.create({
      commandId: crypto.randomUUID(),
      title: "Typed command",
    });
    for (const [args, message] of [
      ["", "Missing required argument 'count'."],
      ["three", "Expected a number, got 'three'."],
      ["3 mode=triple", "Argument 'mode' must be one of: single, spread."],
    ] as const)
      await expect(
        client.inputs.submit({
          ...nativePrompt(thread.id, ""),
          command: { id: "custom:typed-fixture", arguments: args },
        }),
      ).rejects.toMatchObject({ message });
    expect((await client.runs.queue({ threadId: thread.id })).items).toEqual([]);
    expect(fixture.fatalErrors).toEqual([]);
  } finally {
    await fixture.close();
  }
});

test("a custom command submitted as steering queues and executes in its own full turn", async () => {
  const firstStarted = Promise.withResolvers<void>();
  const releaseFirst = Promise.withResolvers<void>();
  const modelPrompts: string[] = [];
  let commandModule: { calls: number } | undefined;
  const fixture = await createNativeIntegrationFixture({
    realBus: true,
    prepare: async ({ dataDir }) => {
      const directory = path.join(dataDir, "cmds", "queued-fixture");
      await mkdir(directory, { recursive: true });
      await writeFile(
        path.join(directory, "def.json"),
        JSON.stringify({
          name: "queued-fixture",
          description: "Queued integration command",
          args: [],
        }),
      );
      const entrypoint = path.join(directory, "index.ts");
      await writeFile(
        entrypoint,
        'export let calls = 0; export function execute() { calls += 1; return { type: "text", value: "Queued command result" }; }\n',
      );
      commandModule = await import(pathToFileURL(entrypoint).href);
    },
    model: new MockLanguageModelV4({
      doStream: async ({ prompt }) => {
        modelPrompts.push(JSON.stringify(prompt));
        if (modelPrompts.length === 1) {
          firstStarted.resolve();
          await releaseFirst.promise;
        }
        return nativeFixtureTextResponse(`Finished full turn ${modelPrompts.length}`);
      },
    }),
  });
  try {
    const client = fixture.connect().client;
    const thread = await client.threads.create({
      commandId: crypto.randomUUID(),
      title: "Queued command",
    });
    const first = await client.inputs.submit(
      nativePrompt(thread.id, "Keep the first turn running"),
    );
    await firstStarted.promise;
    const command = await client.inputs.submit({
      ...nativePrompt(thread.id, "Use the queued command result", "steer"),
      command: { id: "custom:queued-fixture", arguments: "" },
    });
    expect(command.state).toBe("queued");
    expect(commandModule?.calls).toBe(0);
    const queue = await client.runs.queue({ threadId: thread.id });
    expect(queue.items).toHaveLength(1);
    expect(queue.items[0]?.mode).toBe("followup");
    expect(queue.items[0]?.inputId).toBe(command.inputId);
    releaseFirst.resolve();
    await completed(fixture.store, command.inputId);
    const accepted = integrationValue(fixture.store.getInput(command.inputId));
    expect(accepted.mode).toBe("followup");
    expect(accepted.turnId).toBeDefined();
    expect(accepted.turnId).not.toBe(first.turnId);
    expect(commandModule?.calls).toBe(1);
    expect(modelPrompts).toHaveLength(2);
    expect(modelPrompts[0]).not.toContain("Use the queued command result");
    expect(modelPrompts[1]).toContain("Finished full turn 1");
    expect(modelPrompts[1]).toContain("Use the queued command result");
    expect(modelPrompts[1]).toContain("Queued command result");
    expect((await client.runs.queue({ threadId: thread.id })).items).toEqual([]);
    expect(fixture.fatalErrors).toEqual([]);
  } finally {
    releaseFirst.resolve();
    await fixture.close();
  }
});

test("permanent DM compacts through the real runner without removing display history", async () => {
  const fixture = await createNativeIntegrationFixture({ realBus: true });
  try {
    const { client } = fixture.connect();
    const bootstrap = await client.bootstrap.get({});
    const dm = bootstrap.threads.items.find((thread) => thread.kind === "dm")!;
    expect(dm).toBeDefined();
    for (const text of ["Remember project A", "Now discuss dinner", "Return to project A"]) {
      const receipt = await client.inputs.submit(nativePrompt(dm.id, text));
      await completed(fixture.store, receipt.inputId);
    }
    const before = await client.threads.sync({ threadId: dm.id });
    const command = {
      ...nativePrompt(dm.id, "/compact"),
      command: { id: "compact", arguments: "" },
    };
    const receipt = await client.inputs.submit(command);
    await completed(fixture.store, receipt.inputId);
    expect((await client.inputs.submit(command)).inputId).toEqual(receipt.inputId);
    const after = await client.threads.sync({ threadId: dm.id });
    expect(after.kind).toBe("window");
    if (before.kind !== "window" || after.kind !== "window") throw new Error("Expected windows");
    expect(after.slots.length).toBe(before.slots.length + 1);
    const parts = after.slots.flatMap((slot) =>
      slot.kind === "ready" ? slot.messages.flatMap((message) => message.parts) : [],
    );
    expect(
      parts.some((part) => part.type === "data-compaction" && part.data.state === "complete"),
    ).toBe(true);
    expect((await client.threads.context({ threadId: dm.id })).hasSummary).toBe(true);
    const followup = await client.inputs.submit(nativePrompt(dm.id, "Next subject"));
    await completed(fixture.store, followup.inputId);
    expect((await client.threads.context({ threadId: dm.id })).hasSummary).toBe(true);
    await expect(
      client.threads.delete({
        threadId: dm.id,
        commandId: crypto.randomUUID(),
        historyGeneration: 0,
      }),
    ).rejects.toThrow();
    expect(fixture.fatalErrors).toEqual([]);
  } finally {
    await fixture.close();
  }
}, 30_000);
