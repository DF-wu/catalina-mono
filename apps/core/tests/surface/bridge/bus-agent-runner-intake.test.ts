import { TemporaryTranscriptStore } from "../../helpers/migrated-native-dbs";
import { migratedWorkflowDb } from "../../helpers/migrated-workflow-db";
import { createNativeOutputPublisher } from "../../../src/surface/native/output";
import { DurableWorkflowStore } from "../../../src/workflow/durable-workflow-store";
import { WorkflowLiveParentBridge } from "../../../src/workflow/workflow-live-parent-bridge";
import { WorkflowSubagentDispatcher } from "../../../src/workflow/workflow-subagent-dispatcher";
import { WorkflowEngine } from "../../../src/workflow/workflow-engine";
import { subagentTools } from "../../../src/tools/subagent";
import { describe, expect, it, spyOn } from "bun:test";
import path from "node:path";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import {
  createLilacBus,
  lilacEventTypes,
  type NativeOutputEvent,
} from "@stanley2058/lilac-event-bus";
import { parseCoreConfigV2ToUniversal } from "@stanley2058/lilac-utils";
import { APICallError, jsonSchema, tool, type ModelMessage } from "ai";
import { MockLanguageModelV4 } from "ai/test";
import { Result } from "better-result";
import { AiSdkPiAgent } from "@stanley2058/lilac-agent";
import type { CoreToolPluginManager } from "../../../src/plugins";
import { createRequestMessageCache } from "../../../src/tool-server/request-message-cache";
import { testDeliveriesRemainOpenOnPolicyStop } from "../../helpers/result-raw-bus";
import {
  fictionalModelConfig,
  originCapability,
  startScriptedRunner,
  throwPanic,
  FICTIONAL_OPENAI_MODELS,
  TEST_BLOB_STORE,
  startBusAgentRunner,
  level1TestToolset,
  level1TextStep,
  level1ToolCallStep,
  createInMemoryRawBus,
  deferred,
  observeRequestLifecycle,
  publishRunnerRequest,
  getRequestTranscript,
  corePrimaryTestPluginManager,
} from "./bus-agent-runner-test-support";
import { useTestBlobStore } from "./bus-agent-runner-test-support";

useTestBlobStore();

describe("startBusAgentRunner production path", () => {
  it.each([
    ["restricted", "deferred"],
    ["full", "sync"],
  ] as const)(
    "delegates heartbeat work with inherited %s authority in %s mode",
    async (profile, mode) => {
      const root = await mkdtemp(path.join(tmpdir(), "heartbeat-delegation-"));
      const config = parseCoreConfigV2ToUniversal({});
      config.models.main = { model: "openai/heartbeat-test" };
      config.models.capability = FICTIONAL_OPENAI_MODELS;
      const bus = createLilacBus(createInMemoryRawBus());
      const store = new DurableWorkflowStore(migratedWorkflowDb(path.join(root, "workflow.db")));
      const bridge = new WorkflowLiveParentBridge({
        bus,
        blobStore: TEST_BLOB_STORE,
        store,
        subscriptionId: "heartbeat-parent",
      });
      await bridge.start();
      const dispatcher = WorkflowSubagentDispatcher.create({
        store,
        blobStore: TEST_BLOB_STORE,
        dataDir: root,
      });
      const issuedProfiles: string[] = [];
      let currentContext: Parameters<
        CoreToolPluginManager["buildLevel1ToolsetResult"]
      >[0]["requestContext"];
      const pluginManager = corePrimaryTestPluginManager((context) => {
        currentContext = context;
      });
      let delegated = false;
      let resumed = false;
      const runner = await startBusAgentRunner({
        bus,
        config,
        pluginManager,
        cwd: root,
        subscriptionId: "heartbeat-delegation",
        reportFatalPanic: throwPanic,
        durableWorkflowStore: store,
        workflowLiveParentBridge: bridge,
        workflowSubagentDispatcher: dispatcher,
        issueHeartbeatCapability: ({ profile }) => {
          issuedProfiles.push(profile);
          return `heartbeat-${profile}`;
        },
        issueControlCapability: () => {
          throw new Error("Heartbeat child requested primary authority");
        },
        createAgent: (options) => {
          const context = currentContext!;
          return new AiSdkPiAgent({
            ...options,
            model: new MockLanguageModelV4({
              modelId: "heartbeat-test",
              doStream: async ({ prompt }) => {
                expect(context.requestInitiator).toBeUndefined();
                if (context.sessionId !== "__heartbeat__") {
                  expect(context.metadata?.controlCapability).toBe(`heartbeat-${profile}`);
                  return level1TextStep("child research complete");
                }
                if (delegated) {
                  expect(JSON.stringify(prompt)).toContain("child research complete");
                  resumed = true;
                  return level1TextStep("HEARTBEAT_OK");
                }
                delegated = true;
                const onDelegate = context.metadata?.onSubagentDelegate as NonNullable<
                  Parameters<typeof subagentTools>[0]["onDelegate"]
                >;
                expect(onDelegate).toBeFunction();
                const tool = subagentTools({
                  idleTimeoutMs: 10_000,
                  maxDepth: 2,
                  runProfile: "primary",
                  config,
                  onDelegate,
                }).subagent_delegate;
                const result = await tool.execute!(
                  { task: "Research the watch", permissions: profile, mode },
                  {
                    toolCallId: "heartbeat-delegate",
                    messages: [],
                    context,
                  },
                );
                if (mode === "sync") {
                  expect(result).toMatchObject({
                    status: "resolved",
                    finalText: "child research complete",
                  });
                  resumed = true;
                  return level1TextStep("HEARTBEAT_OK");
                }
                return level1TextStep("NO_REPLY");
              },
            }),
          });
        },
      });
      const engine = new WorkflowEngine({
        bus,
        blobStore: TEST_BLOB_STORE,
        store,
        dataDir: root,
        subscriptionId: "heartbeat-engine",
        pollMs: 5,
        validateAgentSelection: () => ({
          model: "openai/heartbeat-test",
          reasoning: null,
          request: {
            spec: "openai/heartbeat-test",
            provider: "openai",
            modelId: "heartbeat-test",
            reasoningDisplay: "simple",
          },
        }),
      });
      await engine.start();
      const lifecycle = await observeRequestLifecycle(bus, "heartbeat:delegation-test");
      try {
        await bus.publish(
          lilacEventTypes.CmdRequestMessage,
          {
            requestDeliveryId: crypto.randomUUID(),
            queue: "prompt",
            runPolicy: "idle_only_global",
            origin: { kind: "heartbeat", reason: "interval" },
            messages: [{ role: "user", content: "Check the watch" }],
          },
          {
            headers: {
              request_id: "heartbeat:delegation-test",
              session_id: "__heartbeat__",
              request_client: "unknown",
            },
          },
        );
        expect(await lifecycle.terminal, JSON.stringify(lifecycle.details)).toBe("resolved");
        expect(resumed).toBe(true);
        expect(issuedProfiles).toEqual(["primary", profile]);
      } finally {
        await lifecycle.stop();
        await runner.stop();
        await engine.stop();
        await bridge.stop();
        await pluginManager.destroy();
        await bus.close();
        store.close();
        await rm(root, { recursive: true, force: true });
      }
    },
  );

  it.each(["discord", "github"] as const)(
    "normalizes native links in %s model input",
    async (requestClient) => {
      const config = fictionalModelConfig("openai/reference-input");
      config.surface.native.publicUrl = "https://chat.example/";
      let modelInput = "";
      await using harness = await startScriptedRunner({
        config,
        doStream: async ({ prompt }) => {
          modelInput = JSON.stringify(prompt);
          return level1TextStep("reference received");
        },
      });
      const requestId = `${requestClient}:reference-session:reference-message`;
      const lifecycle = await harness.observe(requestId);
      await harness.publish({
        requestId,
        sessionId: "reference-session",
        requestClient,
        text: "Read https://chat.example/?ref=native%3Atarget&message=anchor",
      });
      expect(await lifecycle.terminal, JSON.stringify(lifecycle.details)).toBe("resolved");
      expect(modelInput).toContain("Conversation references (coordinates only");
      expect(modelInput).toContain("native:target");
      expect(modelInput).toContain('\\"client\\":\\"native\\"');
      expect(modelInput).toContain('\\"messageId\\":\\"anchor\\"');
    },
  );

  it("carries one projected origin through capability issuance and Level 1 context", async () => {
    const requestMessageCache = createRequestMessageCache();
    let level1RequestContext:
      | Parameters<CoreToolPluginManager["buildLevel1ToolsetResult"]>[0]["requestContext"]
      | undefined;
    const pluginManager = corePrimaryTestPluginManager((requestContext) => {
      level1RequestContext = requestContext;
    });
    let issuedOrigin: Parameters<
      NonNullable<Parameters<typeof startBusAgentRunner>[0]["issueControlCapability"]>
    >[0]["authenticatedOrigin"];
    await using harness = await startScriptedRunner({
      config: fictionalModelConfig("openai/identity-propagation"),
      pluginManager,
      requestMessageCache,
      resolveDiscordSessionContext: () => ({
        parentChannelId: null,
        guildId: null,
      }),
      issueControlCapability: (input) => {
        issuedOrigin = input.authenticatedOrigin;
        return {
          capability: "identity-capability",
          principal: input.authenticatedOrigin
            ? {
                platform: input.authenticatedOrigin.platform,
                userId: input.authenticatedOrigin.userId,
              }
            : null,
          authenticatedOrigin: input.authenticatedOrigin ?? null,
          safetyMode: input.safetyMode,
        };
      },
      doStream: async () => level1TextStep("identity propagated"),
    });
    const { runner } = harness;
    const requestId = "discord:identity-session:identity-message";
    const lifecycle = await harness.observe(requestId);
    await harness.publish({
      requestId,
      sessionId: "identity-session",
      requestClient: "discord",
      text: "propagate identity",
      raw: {
        authenticatedOrigin: {
          platform: "discord",
          userId: "identity-user",
          messageRef: {
            platform: "discord",
            channelId: "identity-session",
            messageId: "identity-message",
          },
        },
      },
    });
    await expect(lifecycle.terminal).resolves.toBe("resolved");
    expect(issuedOrigin).toEqual({
      platform: "discord",
      userId: "identity-user",
      sessionRef: { platform: "discord", channelId: "identity-session" },
      messageRef: {
        platform: "discord",
        channelId: "identity-session",
        messageId: "identity-message",
      },
    });
    expect(level1RequestContext).toMatchObject({
      requestId,
      sessionId: "identity-session",
      requestClient: "discord",
      requestInitiator: { platform: "discord", userId: "identity-user" },
      requestInitiatorSessionId: "identity-session",
      currentTurnUserId: "identity-user",
    });
    await runner.waitForIdle();
    expect(requestMessageCache.getOrigin(requestId)).toBeUndefined();
  });

  it.each([true, false])(
    "keeps canonical media durable when PDF support is known: %s",
    async (knownCapability) => {
      const config = parseCoreConfigV2ToUniversal({
        configVersion: 2,
        models: {
          main: { model: "openai/media-view-fixture" },
          ...(knownCapability
            ? {
                capability: {
                  overrides: {
                    "openai/media-view-fixture": {
                      inherit: "openai/gpt-4o",
                      attachment: true,
                      modalities: { input: ["text", "image"] },
                    },
                  },
                },
              }
            : {}),
        },
      });
      const store = new TemporaryTranscriptStore();
      const bus = createLilacBus(createInMemoryRawBus());
      const pluginManager = corePrimaryTestPluginManager(() => undefined);
      const prompts: string[] = [];
      const imageData = "iVBORw0KGgo=";
      const pdfData = "JVBERi0=";
      let activeAgent: AiSdkPiAgent | undefined;
      const runner = await startBusAgentRunner({
        bus,
        config,
        pluginManager,
        transcriptStore: store,
        subscriptionId: "durable-media-view",
        nativeExecution: {
          validate: () => Result.ok({ safetyMode: "trusted" }),
          settled: async () => Result.ok(undefined),
        },
        reportFatalPanic: () => undefined,
        issueControlCapability: () => ({ capability: "test", principal: null }),
        createAgent: (options) => {
          activeAgent = new AiSdkPiAgent({
            ...options,
            messages: [
              {
                role: "user",
                content: [
                  { type: "image", image: imageData, mediaType: "image/png" },
                  {
                    type: "file",
                    data: pdfData,
                    mediaType: "application/pdf",
                    filename: "fixture.pdf",
                  },
                ],
              },
              ...(options.messages ?? []),
            ],
            model: new MockLanguageModelV4({
              doStream: async (call) => {
                prompts.push(JSON.stringify(call.prompt));
                return level1TextStep("Media view checked");
              },
            }),
          });
          return activeAgent;
        },
      });
      const requestId = "native:durable-media-view:1";
      const requestDeliveryId = crypto.randomUUID();
      const lifecycle = await observeRequestLifecycle(bus, requestId);
      try {
        await publishRunnerRequest({
          bus,
          requestId,
          requestDeliveryId,
          sessionId: "native:durable-media-view",
          requestClient: "native",
          text: "Review the attachments",
          raw: {
            native: {
              requestId,
              requestDeliveryId,
              threadId: "durable-media-view",
              authorUserId: "owner",
              starterUserId: "owner",
              turnId: "turn",
              inputId: "input",
              historyGeneration: 0,
            },
            authenticatedActor: { platform: "native", userId: "owner" },
            authenticatedOrigin: {
              platform: "native",
              userId: "owner",
              messageRef: {
                platform: "native",
                channelId: "durable-media-view",
                messageId: "input",
              },
            },
          },
        });
        await expect(lifecycle.terminal).resolves.toBe("resolved");
        await runner.waitForIdle();
        expect(prompts).toHaveLength(1);
        expect(prompts[0]).toContain(imageData);
        expect(prompts[0]?.includes(pdfData)).toBe(!knownCapability);
        expect(prompts[0]?.includes("unsupported_provider")).toBe(knownCapability);
        expect(JSON.stringify(activeAgent?.state.messages)).toContain(pdfData);
        const saved = getRequestTranscript(store, { requestId });
        expect(saved).not.toBeNull();
        expect(JSON.stringify(saved?.messages)).not.toContain("attachment_omitted");
        expect(JSON.stringify(saved?.messages)).toContain("fixture.pdf");
      } finally {
        await lifecycle.stop();
        await runner.stop();
        await pluginManager.destroy();
        await bus.close();
        store.close();
      }
    },
  );

  it.each([
    {
      name: "an unrelated HTTP 400",
      statusCode: 400,
      message: "Invalid request option",
      withPdf: false,
    },
    {
      name: "an ambiguous PDF rejection",
      statusCode: 415,
      message: "This PDF input is unsupported",
      withPdf: true,
    },
  ])(
    "preserves canonical media after $name without retrying stripped input",
    async ({ statusCode, message, withPdf }) => {
      const config = parseCoreConfigV2ToUniversal({});
      config.models.main = { model: "openai/rejected-media" };
      config.agent.retry = { enabled: false, maxRetries: 0, baseDelayMs: 0, maxDelayMs: 0 };
      const bus = createLilacBus(createInMemoryRawBus());
      const pluginManager = corePrimaryTestPluginManager(() => undefined);
      const imageData =
        "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAAC0lEQVR4nGP4DwQACfsD/fteaysAAAAASUVORK5CYII=";
      const media: ModelMessage[] = [
        {
          role: "user",
          content: [
            { type: "text", text: "Retain the image and inspect any document" },
            {
              type: "file",
              mediaType: "image/png",
              filename: "supported.png",
              data: { type: "data", data: imageData },
            },
            ...(withPdf
              ? [
                  {
                    type: "file" as const,
                    mediaType: "application/pdf",
                    filename: "rejected.pdf",
                    data: { type: "data" as const, data: "JVBERi0=" },
                  },
                ]
              : []),
          ],
        },
      ];
      const prompts: string[] = [];
      let activeAgent: AiSdkPiAgent | undefined;
      let canonicalAtFirstCall: ModelMessage[] | undefined;
      const runner = await startBusAgentRunner({
        bus,
        subscriptionId: "preserve-rejected-media",
        reportFatalPanic: () => undefined,
        issueControlCapability: () => ({ capability: "test-capability", principal: null }),
        config,
        pluginManager,
        createAgent: (options) => {
          activeAgent = new AiSdkPiAgent({
            ...options,
            messages: [
              ...structuredClone(media),
              { role: "assistant", content: "noted" },
              ...(options.messages ?? []),
            ],
            model: new MockLanguageModelV4({
              modelId: "rejected-media",
              doStream: async (call) => {
                canonicalAtFirstCall ??= structuredClone(activeAgent!.state.messages);
                prompts.push(JSON.stringify(call.prompt));
                throw new APICallError({
                  message,
                  url: "https://api.openai.com/v1/responses",
                  requestBodyValues: {},
                  statusCode,
                  isRetryable: false,
                });
              },
            }),
          });
          return activeAgent;
        },
      });
      const requestId = "discord:preserve-rejected-media:message";
      const lifecycle = await observeRequestLifecycle(bus, requestId);
      try {
        await publishRunnerRequest({
          bus,
          requestId,
          sessionId: "preserve-rejected-media",
          requestClient: "discord",
          text: "inspect the attachments",
        });
        await expect(lifecycle.terminal).resolves.toBe("failed");
        await runner.waitForIdle();
        expect(prompts).toHaveLength(1);
        expect(prompts[0]).toContain(imageData);
        if (withPdf) expect(prompts[0]).toContain("JVBERi0=");
        expect(canonicalAtFirstCall).toBeDefined();
        expect(activeAgent?.state.messages).toEqual(canonicalAtFirstCall);
      } finally {
        await lifecycle.stop();
        await runner.stop();
        await pluginManager.destroy();
        await bus.close();
      }
    },
  );

  it.each(["followUp", "steer"] as const)(
    "keeps the initiator and updates tool context for different-user %s",
    async (queue) => {
      const requestMessageCache = createRequestMessageCache();
      const firstCallStarted = deferred<void>();
      const releaseFirstCall = deferred<void>();
      const inputApplied = deferred<void>();
      const toolContexts: unknown[] = [];
      let level1RequestContext:
        | Parameters<CoreToolPluginManager["buildLevel1ToolsetResult"]>[0]["requestContext"]
        | undefined;
      const toolset = level1TestToolset();
      toolset.tools.builtin = tool({
        inputSchema: jsonSchema<Record<string, never>>({
          type: "object",
          properties: {},
          additionalProperties: false,
        }),
        execute: (_input, options) => {
          toolContexts.push(options.context);
          const metadata = (
            options.context as {
              readonly metadata?: {
                readonly onActivity?: (source: "tool" | "subagent") => void;
              };
            }
          ).metadata;
          metadata?.onActivity?.("tool");
          return "ok";
        },
      });
      const pluginManager = corePrimaryTestPluginManager((requestContext) => {
        level1RequestContext = requestContext;
      }, toolset);
      let modelCalls = 0;
      await using harness = await startScriptedRunner({
        config: fictionalModelConfig("openai/current-turn-user"),
        pluginManager,
        requestMessageCache,
        resolveDiscordSessionContext: () => ({
          parentChannelId: null,
          guildId: null,
        }),
        issueControlCapability: originCapability,
        createAgent: (options) => {
          const agent = new AiSdkPiAgent({
            ...options,
            model: new MockLanguageModelV4({
              modelId: "current-turn-user",
              doStream: async () => {
                modelCalls += 1;
                if (modelCalls === 1) {
                  firstCallStarted.resolve(undefined);
                  await releaseFirstCall.promise;
                  return level1TextStep("first response");
                }
                return modelCalls === 2
                  ? level1ToolCallStep([{ toolCallId: "current-turn", toolName: "builtin" }])
                  : level1TextStep("done");
              },
            }),
          });
          const enqueue = agent[queue].bind(agent);
          spyOn(agent, queue).mockImplementation((message) => {
            const id = enqueue(message);
            inputApplied.resolve(undefined);
            return id;
          });
          return agent;
        },
      });
      const requestId = "discord:turn-session:first-message";
      const lifecycle = await harness.observe(requestId);
      try {
        await harness.publish({
          requestId,
          sessionId: "turn-session",
          requestClient: "discord",
          text: "first",
          raw: {
            authenticatedOrigin: {
              platform: "discord",
              userId: "user-a",
              messageRef: {
                platform: "discord",
                channelId: "turn-session",
                messageId: "first-message",
              },
            },
          },
        });
        await firstCallStarted.promise;
        await harness.publish({
          requestId,
          sessionId: "turn-session",
          requestClient: "discord",
          queue,
          text: "second",
          raw: {
            authenticatedOrigin: {
              platform: "discord",
              userId: "user-b",
              messageRef: {
                platform: "discord",
                channelId: "turn-session",
                messageId: "second-message",
              },
            },
          },
        });
        expect(requestMessageCache.getOrigin(requestId)?.authenticatedOrigin?.userId).toBe(
          "user-a",
        );
        await inputApplied.promise;
        releaseFirstCall.resolve(undefined);

        await expect(lifecycle.terminal).resolves.toBe("resolved");
        expect(level1RequestContext).toMatchObject({
          requestInitiator: { platform: "discord", userId: "user-a" },
          requestInitiatorSessionId: "turn-session",
          currentTurnUserId: "user-b",
          currentTurnMessageRef: {
            platform: "discord",
            channelId: "turn-session",
            messageId: "second-message",
          },
        });
        expect(toolContexts).toEqual([
          expect.objectContaining({
            requestInitiator: { platform: "discord", userId: "user-a" },
            requestInitiatorSessionId: "turn-session",
            currentTurnUserId: "user-b",
            currentTurnMessageRef: {
              platform: "discord",
              channelId: "turn-session",
              messageId: "second-message",
            },
            metadata: expect.objectContaining({
              onActivity: expect.any(Function),
            }),
          }),
        ]);
      } finally {
        releaseFirstCall.resolve(undefined);
      }
    },
  );

  it("admits the work subscription while paused and releases retained delivery synchronously", async () => {
    const requestMessageCache = createRequestMessageCache();
    let modelCalls = 0;
    await using harness = await startScriptedRunner({
      config: fictionalModelConfig("openai/paused-admission"),
      requestMessageCache,
      startPaused: true,
      doStream: async () => {
        modelCalls += 1;
        return level1TextStep("released");
      },
    });
    const { runner } = harness;
    const requestId = "github:paused-admission:request";
    const publication = harness.publish({
      requestId,
      sessionId: "paused-admission",
      text: "retained",
    });
    await Promise.resolve();
    expect(modelCalls).toBe(0);
    expect(requestMessageCache.get(requestId)).toBeUndefined();

    expect(runner.activate()).toBeUndefined();
    await publication;
    await runner.waitForIdle();
    expect(modelCalls).toBe(1);
  });

  it("releases paused delivery before stopping a host that waits for active callbacks", async () => {
    const deliveryStarted = deferred<void>();
    const rawBus = createInMemoryRawBus({
      waitForActiveHandlersOnStop: true,
      onWorkDeliveryStarted: () => deliveryStarted.resolve(undefined),
    });
    const bus = createLilacBus(rawBus);
    const requestMessageCache = createRequestMessageCache();
    let modelCalls = 0;
    await using harness = await startScriptedRunner({
      bus,
      config: fictionalModelConfig("openai/paused-stop"),
      requestMessageCache,
      startPaused: true,
      createAgent: (agentOptions) =>
        new AiSdkPiAgent({
          ...agentOptions,
          model: new MockLanguageModelV4({
            modelId: "paused-stop",
            doStream: async () => {
              modelCalls += 1;
              return level1TextStep("must not run");
            },
          }),
        }),
    });
    const { runner } = harness;
    const requestId = "github:paused-stop:request";
    const publication = harness.publish({
      requestId,
      sessionId: "paused-stop",
      text: "retained until shutdown",
    });
    await deliveryStarted.promise;

    await runner.stop();
    await publication;

    expect(modelCalls).toBe(0);
    expect(requestMessageCache.get(requestId)).toBeUndefined();
  });

  it("retains identity and cache state across park-pending intake redelivery", async () => {
    const rawBus = createInMemoryRawBus();
    testDeliveriesRemainOpenOnPolicyStop.add(rawBus);
    const bus = createLilacBus(rawBus);
    const requestMessageCache = createRequestMessageCache();
    let intakeAttempts = 0;
    await using harness = await startScriptedRunner({
      bus,
      config: fictionalModelConfig("openai/park-redelivery"),
      requestMessageCache,
      beforeRequestIntake: () => {
        intakeAttempts += 1;
        if (intakeAttempts === 1) throw new Error("transient intake failure");
      },
      doStream: async () => level1TextStep("recovered"),
    });
    const { runner } = harness;
    const requestId = "discord:park-session:park-message";
    await harness.publish({
      requestId,
      sessionId: "park-session",
      requestClient: "discord",
      text: "first attempt",
    });
    expect(requestMessageCache.snapshot(requestId)?.parkedEventIds).toHaveLength(1);
    expect(requestMessageCache.get(requestId)).toHaveLength(1);

    const lifecycle = await harness.observe(requestId);
    await rawBus.redeliverRequest(requestId);
    await expect(lifecycle.terminal).resolves.toBe("resolved");
    await runner.waitForIdle();
    expect(intakeAttempts).toBe(2);
    expect(requestMessageCache.getOrigin(requestId)).toBeUndefined();
  });

  it("rolls back an ordinary queued owner when lifecycle publication fails", async () => {
    const rawBus = createInMemoryRawBus();
    testDeliveriesRemainOpenOnPolicyStop.add(rawBus);
    const bus = createLilacBus(rawBus);
    const requestMessageCache = createRequestMessageCache();
    const firstStarted = deferred<void>();
    const releaseFirst = deferred<void>();
    const secondStarted = deferred<void>();
    let modelCalls = 0;
    await using harness = await startScriptedRunner({
      bus,
      config: fictionalModelConfig("openai/queue-rollback"),
      requestMessageCache,
      resolveDiscordSessionContext: (sessionId) => ({
        parentChannelId: sessionId,
        guildId: null,
      }),
      doStream: async () => {
        modelCalls += 1;
        if (modelCalls === 1) {
          firstStarted.resolve(undefined);
          await releaseFirst.promise;
        } else {
          secondStarted.resolve(undefined);
        }
        return level1TextStep("rollback complete");
      },
    });
    const { runner } = harness;
    const firstRequestId = "discord:rollback-session:first";
    const queuedRequestId = "discord:rollback-session:queued";
    try {
      await harness.publish({
        requestId: firstRequestId,
        sessionId: "rollback-session",
        requestClient: "discord",
        text: "first",
      });
      await firstStarted.promise;
      rawBus.failNextQueuedLifecycle();
      await harness.publish({
        requestId: queuedRequestId,
        sessionId: "rollback-session",
        requestClient: "discord",
        text: "queued",
      });
      expect(requestMessageCache.snapshot(queuedRequestId)).toMatchObject({
        ownerCount: 0,
        parkedEventIds: [expect.any(String)],
      });

      await rawBus.redeliverRequest(queuedRequestId);
      expect(requestMessageCache.snapshot(queuedRequestId)?.ownerCount).toBe(1);
      releaseFirst.resolve(undefined);
      await secondStarted.promise;
      await runner.waitForIdle();
      expect(modelCalls).toBe(2);
    } finally {
      releaseFirst.resolve(undefined);
    }
  });

  it("releases every coalesced buffered-prompt owner", async () => {
    const requestMessageCache = createRequestMessageCache();
    const firstStarted = deferred<void>();
    const releaseFirst = deferred<void>();
    await using harness = await startScriptedRunner({
      config: fictionalModelConfig("openai/coalesced-owner"),
      requestMessageCache,
      resolveDiscordSessionContext: (sessionId) => ({
        parentChannelId: sessionId,
        guildId: null,
      }),
      doStream: async () => {
        firstStarted.resolve(undefined);
        await releaseFirst.promise;
        return level1TextStep("coalesced complete");
      },
    });
    const activeRequestId = "discord:coalesce-session:active";
    const bufferedRequestIds = [
      "discord:coalesce-session:buffered-1",
      "discord:coalesce-session:buffered-2",
    ];
    try {
      await harness.publish({
        requestId: activeRequestId,
        sessionId: "coalesce-session",
        requestClient: "discord",
        text: "active",
      });
      await firstStarted.promise;
      for (const requestId of bufferedRequestIds) {
        await harness.publish({
          requestId,
          sessionId: "coalesce-session",
          requestClient: "discord",
          text: requestId,
          raw: { bufferedForActiveRequestId: activeRequestId },
        });
        expect(requestMessageCache.snapshot(requestId)?.ownerCount).toBe(1);
      }
      await harness.publish({
        requestId: activeRequestId,
        sessionId: "coalesce-session",
        requestClient: "discord",
        queue: "steer",
        text: "absorb buffered",
      });
      for (const requestId of bufferedRequestIds) {
        expect(requestMessageCache.get(requestId)).toBeUndefined();
      }
    } finally {
      releaseFirst.resolve(undefined);
    }
  });

  it("keeps the tool call paired with its result when steering during tool execution", async () => {
    const requestMessageCache = createRequestMessageCache();
    const toolEntered = deferred<void>();
    const releaseTool = deferred<void>();
    const pluginManager = corePrimaryTestPluginManager(
      undefined,
      level1TestToolset({
        builtinExecute: async () => {
          toolEntered.resolve(undefined);
          await releaseTool.promise;
          return "tool complete";
        },
      }),
    );
    const modelPrompts: ModelMessage[][] = [];
    let modelCalls = 0;
    await using harness = await startScriptedRunner({
      config: fictionalModelConfig("openai/steer-during-tool"),
      pluginManager,
      requestMessageCache,
      doStream: async (call) => {
        modelPrompts.push([...call.prompt]);
        modelCalls += 1;
        return modelCalls === 1
          ? level1ToolCallStep([{ toolCallId: "active-tool", toolName: "builtin" }])
          : level1TextStep("steered response");
      },
    });
    const sessionId = "steer-during-tool";
    const requestId = `discord:${sessionId}:input`;
    const lifecycle = await harness.observe(requestId);
    try {
      await harness.publish({
        requestId,
        sessionId,
        requestClient: "discord",
        text: "run the tool",
      });
      await toolEntered.promise;

      await harness.publish({
        requestId,
        sessionId,
        requestClient: "discord",
        queue: "steer",
        text: "use the result carefully",
      });
      releaseTool.resolve(undefined);

      await expect(lifecycle.terminal).resolves.toBe("resolved");
      expect(modelPrompts).toHaveLength(2);
      const secondPrompt = modelPrompts[1] ?? [];
      const toolCallIndex = secondPrompt.findIndex(
        (message) =>
          message.role === "assistant" &&
          Array.isArray(message.content) &&
          message.content.some(
            (part) => part.type === "tool-call" && part.toolCallId === "active-tool",
          ),
      );
      const toolResultIndex = secondPrompt.findIndex(
        (message) =>
          message.role === "tool" &&
          message.content.some(
            (part) => part.type === "tool-result" && part.toolCallId === "active-tool",
          ),
      );
      const steeringIndex = secondPrompt.findIndex(
        (message) =>
          message.role === "user" &&
          JSON.stringify(message.content).includes("use the result carefully"),
      );
      expect(toolCallIndex).toBeGreaterThanOrEqual(0);
      expect(toolResultIndex).toBeGreaterThan(toolCallIndex);
      expect(steeringIndex).toBeGreaterThan(toolResultIndex);
    } finally {
      releaseTool.resolve(undefined);
    }
  });

  it("shows a steer in native output where the agent reads it", async () => {
    const toolEntered = deferred<void>();
    const releaseTool = deferred<void>();
    const pluginManager = corePrimaryTestPluginManager(
      undefined,
      level1TestToolset({
        builtinExecute: async () => {
          toolEntered.resolve(undefined);
          await releaseTool.promise;
          return "tool complete";
        },
      }),
    );
    const payloads: NativeOutputEvent["payload"][] = [];
    let modelCalls = 0;
    await using harness = await startScriptedRunner({
      config: fictionalModelConfig("openai/steer-native-output"),
      pluginManager,
      createNativeOutput: ({ requestId }) =>
        createNativeOutputPublisher({
          requestId,
          threadId: "thread",
          turnId: "turn",
          generation: 0,
          attemptId: "attempt",
          mode: "complete",
          publish: async (event) => {
            payloads.push(event.payload);
            return Result.ok(undefined);
          },
        }),
      doStream: async () => {
        modelCalls += 1;
        return modelCalls === 1
          ? level1ToolCallStep([{ toolCallId: "active-tool", toolName: "builtin" }])
          : level1TextStep("steered response");
      },
    });
    const sessionId = "steer-native-output";
    const requestId = `github:${sessionId}:input`;
    const lifecycle = await harness.observe(requestId);
    try {
      await harness.publish({ requestId, sessionId, text: "run the tool" });
      await toolEntered.promise;
      await harness.publish({
        requestId,
        sessionId,
        queue: "steer",
        text: "use the result carefully",
      });
      releaseTool.resolve(undefined);

      await expect(lifecycle.terminal).resolves.toBe("resolved");
      const order = payloads.flatMap((payload) => {
        if (payload.type === "activity" && payload.state !== "start") return ["tool"];
        if (payload.type === "input" || payload.type === "text") return [payload.text];
        return [];
      });
      expect(order).toEqual(["tool", "use the result carefully", "steered response"]);
    } finally {
      releaseTool.resolve(undefined);
    }
  });

  it("releases queue-drain coalescing owners after terminal completion", async () => {
    const requestMessageCache = createRequestMessageCache();
    const contexts: Array<
      Parameters<CoreToolPluginManager["buildLevel1ToolsetResult"]>[0]["requestContext"]
    > = [];
    const pluginManager = corePrimaryTestPluginManager((context) => contexts.push(context));
    const firstStarted = deferred<void>();
    const releaseFirst = deferred<void>();
    const coalescedStarted = deferred<void>();
    const releaseCoalesced = deferred<void>();
    const prompts: string[] = [];
    let modelCalls = 0;
    await using harness = await startScriptedRunner({
      config: fictionalModelConfig("openai/drain-coalescing"),
      pluginManager,
      requestMessageCache,
      issueControlCapability: originCapability,
      doStream: async (modelInput) => {
        modelCalls += 1;
        prompts.push(JSON.stringify(modelInput.prompt));
        if (modelCalls === 1) {
          firstStarted.resolve(undefined);
          await releaseFirst.promise;
        } else {
          coalescedStarted.resolve(undefined);
          await releaseCoalesced.promise;
        }
        return level1TextStep("complete");
      },
    });
    const { runner } = harness;
    const activeRequestId = "github:drain-coalescing:active";
    const coalescedRequestId = "discord:drain-coalescing:first-message";
    const lifecycle = await harness.observe(coalescedRequestId);
    try {
      await harness.publish({
        requestId: activeRequestId,
        sessionId: "drain-coalescing",
        text: "active",
      });
      await firstStarted.promise;
      await harness.publish({
        requestId: coalescedRequestId,
        sessionId: "drain-coalescing",
        requestClient: "discord",
        text: "coalesced first",
        raw: {
          authenticatedOrigin: {
            platform: "discord",
            userId: "user-a",
            messageRef: {
              platform: "discord",
              channelId: "drain-coalescing",
              messageId: "first-message",
            },
          },
        },
      });
      await harness.publish({
        requestId: coalescedRequestId,
        sessionId: "drain-coalescing",
        requestClient: "discord",
        text: "coalesced second",
        raw: {
          authenticatedOrigin: {
            platform: "discord",
            userId: "user-b",
            messageRef: {
              platform: "discord",
              channelId: "drain-coalescing",
              messageId: "second-message",
            },
          },
        },
      });
      expect(requestMessageCache.snapshot(coalescedRequestId)?.ownerCount).toBe(2);

      releaseFirst.resolve(undefined);
      await coalescedStarted.promise;
      expect(requestMessageCache.snapshot(coalescedRequestId)?.ownerCount).toBe(1);
      expect(prompts[1]).toContain("coalesced first");
      expect(prompts[1]).toContain("coalesced second");
      expect(contexts[1]).toMatchObject({
        requestInitiator: { platform: "discord", userId: "user-a" },
        currentTurnUserId: "user-b",
        currentTurnMessageRef: {
          platform: "discord",
          channelId: "drain-coalescing",
          messageId: "second-message",
        },
      });
      releaseCoalesced.resolve(undefined);
      await expect(lifecycle.terminal).resolves.toBe("resolved");
      await runner.waitForIdle();
      expect(requestMessageCache.get(coalescedRequestId)).toBeUndefined();
    } finally {
      releaseFirst.resolve(undefined);
      releaseCoalesced.resolve(undefined);
    }
  });
});
