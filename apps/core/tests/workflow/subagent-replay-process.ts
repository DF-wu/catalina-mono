import { mkdirSync } from "node:fs";
import { waitFor } from "../../../../packages/workflow/tests/helpers/workflow-wait";
import {
  fictionalModelConfig,
  level1TextStep,
  scriptedAgent,
} from "../surface/bridge/bus-agent-runner-test-support";
import { strict as assert } from "node:assert";
import Redis from "ioredis";
import {
  createLilacBus,
  createRedisStreamsBus,
  lilacEventTypes,
  RedisManagedDelivery,
  managedRedisPhysicalGroup,
} from "@stanley2058/lilac-event-bus";
import { parseCoreConfigV3ToUniversal, toDurableResolvedModelPlan } from "@stanley2058/lilac-utils";
import { createLocalBlobStore } from "@stanley2058/lilac-blob-storage";
import {
  createCoreRequestDelivery,
  createDurableCoreRequestBus,
  createLilacBusRequestDeliveryPublisher,
  createRequestDeliveryPostCommitObserver,
} from "@stanley2058/lilac-request-delivery";
import { SqliteAgentRunJournal } from "@stanley2058/lilac-request-delivery/agent-run-journal";
import { createCoreToolPluginManager } from "../../src/plugins";
import {
  resolveAgentRunModel,
  startBusAgentRunner,
} from "../../src/surface/bridge/bus-agent-runner";
import {
  joinAgentRunRecoveryHeads,
  selectAgentRunAcceptedRecovery,
  removeFullyReconciledAgentRunTerminalHeads,
} from "../../src/runtime/agent-run-recovery";

import { createOrchestrateTool } from "../../src/tools/orchestrate";
import {
  DurableWorkflowStore,
  DurableWorkflowSqliteDriverFailure,
} from "@stanley2058/lilac-workflow/durable-workflow-store";
import { Result } from "better-result";
import { WorkflowEngine } from "@stanley2058/lilac-workflow/workflow-engine";
import { WorkflowLiveParentBridge } from "@stanley2058/lilac-workflow/workflow-live-parent-bridge";
import {
  missedSteerInvocationKey,
  WorkflowSubagentDispatcher,
} from "@stanley2058/lilac-workflow/workflow-subagent-dispatcher";
const [phase, scenario, keyPrefix] = process.argv.slice(2);
assert(scenario);
const cut = scenario.replace(/^(prepared|live|race)-/, "");
const delayed = cut !== scenario;
const crashPrepared = scenario.startsWith("prepared-");
const dispatchRace = scenario.startsWith("race-");
const preparing = Promise.withResolvers<void>();
const finishPreparation = Promise.withResolvers<void>();
const arrival = Promise.withResolvers<{ id: string; streamId: string }>();
const dataDir = process.env.DATA_DIR!;
const projectRoot = dataDir + "/project";
mkdirSync(projectRoot, { recursive: true });
const start = phase === "start";
const interrupt = cut === "cancel" || cut.startsWith("cancel-");
const interruptAfterReceipt = interrupt && cut !== "cancel";
const expectedReceipt = cut.endsWith("-failed") ? "failed" : "resolved";
const terminalOperation = cut.startsWith("cancel-operation-")
  ? expectedReceipt === "failed"
    ? "failed"
    : "succeeded"
  : undefined;
const publishingOperation = Promise.withResolvers<void>();
const committedBeforeInterrupt = cut === "cancel-committed";
const followUpCommitted = Promise.withResolvers<void>();
const first = Promise.withResolvers<void>();
const releaseFirst = Promise.withResolvers<void>();
const admitSteer = Promise.withResolvers<void>();
const other = Promise.withResolvers<void>();
const deferredSteer = Promise.withResolvers<void>();
const busy = () =>
  new DurableWorkflowSqliteDriverFailure({
    code: "SQLITE_BUSY",
    message: "workflow database busy",
  });
const store = new DurableWorkflowStore(dataDir + "/workflow.sqlite");
store.releaseClaimsOfEndedProcess();
const dbPath = dataDir + "/delivery.sqlite";
const journal = new SqliteAgentRunJournal({ dbPath });
const blobStore = (await createLocalBlobStore({ root: dataDir + "/blobs" })).unwrap();
const { store: deliveryStore, coordinator } = createCoreRequestDelivery({ dbPath, blobStore });
const redis = new Redis(process.env.REDIS_URL!);
if (!start && crashPrepared) {
  // Release only this fixture's dead runner lease so Redis redelivers the original stream entry.
  await new RedisManagedDelivery(
    redis,
    `${keyPrefix}:v2:cmd.request`,
    managedRedisPhysicalGroup("work", "steer-runner"),
    "fixture-restart",
    "fixture-restart",
  ).endLeases("other");
}
const raw = createRedisStreamsBus({ redis, keyPrefix });
const transportBus = createLilacBus(raw, {
  postCommitObserver: createRequestDeliveryPostCommitObserver({
    observeTransportCommit: (id, s) => coordinator.observeTransportCommit(id, s),
  }),
});
const publisher = createLilacBusRequestDeliveryPublisher(transportBus);
const bus = createDurableCoreRequestBus({ transportBus, coordinator, publisher });
// Hold publication after the model finishes or after the engine commits the operation.
if (start && (cut === "finalizing" || terminalOperation)) {
  const publish = bus.publish.bind(bus);
  bus.publish = async (...args) => {
    if (
      terminalOperation &&
      args[0] === lilacEventTypes.EvtWorkflowOperationChanged &&
      "state" in args[1] &&
      args[1].state === terminalOperation
    ) {
      publishingOperation.resolve();
      await new Promise<never>(() => {});
    }
    if (cut === "finalizing" && args[0] === lilacEventTypes.EvtAgentOutputDeltaText) {
      admitSteer.resolve();
      await new Promise<never>(() => {});
    }
    return publish(...args);
  };
}
const config = fictionalModelConfig("openai/subagent-steer");
const pluginManager = createCoreToolPluginManager({ runtime: { config }, dataDir });
(await pluginManager.init()).unwrap();
const runs = () => store.listSubagentRuns("channel:1").unwrap();
const heads = () => journal.loadRecoveryHeads().unwrap().heads;
const bridge = new WorkflowLiveParentBridge({
  bus,
  store,
  subscriptionId: "steer-live",
  blobStore,
});
await bridge.start();
const accepted = () => deliveryStore.listAcceptedForRecovery({ limit: 10 }).unwrap();
const steer = () => accepted().find((r) => r.record.unwrap().work.data.queue === "steer");
const pendingSteer = steer();
let notifications = 0;
const dispatcher = WorkflowSubagentDispatcher.create({
  store,
  blobStore,
  dataDir,
  getMaxActiveRuns: async () => {
    if (dispatchRace && steer()) {
      preparing.resolve();
      await finishPreparation.promise;
    }
    return phase === "capacity" ? 1 : 64;
  },
  onRunCreated: async (run) => {
    if (
      run.completionTarget.kind !== "live_parent" ||
      run.completionTarget.parentToolCallId !== "tool:late"
    )
      return;
    notifications++;
    assert(steer());
    if (start && committedBeforeInterrupt) {
      followUpCommitted.resolve();
      await new Promise<never>(() => {});
    }
    if (cut === "notify") throw new Error("notification transport unavailable");
    if (start && cut === "finalizing") {
      const target = steer()!.record.unwrap().requestId;
      assert.equal(store.getWorkflowRequestTerminalReceipt(target).unwrap(), null);
      assert(
        heads().some((h) => h.handle.requestId === target && h.state === "active" && h.checkpoint),
      );
      assert.equal(runs().length, 2);
      process.exit(77);
    }
    if (start && (cut === "after" || cut === "init-failure")) {
      process.exit(77);
    }
  },
});
const handle = coordinator.handleDelivery.bind(coordinator);
coordinator.handleDelivery = async (id, streamId) => {
  const row = deliveryStore.load(id).unwrap();
  if (row.state !== "prepared" || row.envelope.data.queue !== "steer") return handle(id, streamId);
  if (delayed) {
    assert(streamId);
    arrival.resolve({ id, streamId });
  }
  if (!start) return handle(id, streamId);
  await admitSteer.promise;
  const result = await handle(id, streamId);
  assert.equal(steer()?.requestDeliveryId, id);
  if (
    ["before", "active", "notify"].includes(cut) ||
    (interrupt && !committedBeforeInterrupt && !delayed)
  )
    process.exit(77);
  if (cut === "retry" || cut === "unconsumed") store.createInvocation = () => Result.err(busy());
  return result;
};
// Interrupt recovery after dispatch too, while the accepted delivery still owns the work.
if (phase === "interrupt") {
  const terminalize = coordinator.terminalize.bind(coordinator);
  coordinator.terminalize = async (input) => {
    if (input.requestDeliveryId !== pendingSteer?.requestDeliveryId) return terminalize(input);
    assert.equal(input.outcome.code, "continued-as-follow-up");
    assert.equal(notifications, 0);
    process.exit(78);
  };
}
const join = joinAgentRunRecoveryHeads({
  heads: heads(),
  requestDeliveryStore: deliveryStore,
  journal,
  workflowAuthority: store,
  logger: { warn: (message) => assert.fail(message) },
});
const calls: string[][] = [];
let failInitialization = !start && cut === "init-failure";
const createAgent = scriptedAgent("subagent-steer", async ({ prompt }) => {
  const text = JSON.stringify(prompt);
  const tags = ["first audit", "second audit", "late instruction"].filter((tag) =>
    text.includes(tag),
  );
  calls.push(tags);
  if (start && tags.includes("first audit")) {
    first.resolve();
    await releaseFirst.promise;
    if (cut === "unconsumed" || expectedReceipt === "failed")
      throw new Error("provider rejected the request");
  }
  if (start && tags.includes("second audit")) {
    other.resolve();
    await new Promise<never>(() => {});
  }
  return level1TextStep("done");
});
const runner = await startBusAgentRunner({
  bus,
  blobStore,
  subscriptionId: "steer-runner",
  config,
  pluginManager,
  durableWorkflowStore: store,
  workflowSubagentDispatcher: dispatcher,
  workflowLiveParentBridge: bridge,
  requestDelivery: coordinator,
  agentRunJournal: journal,
  startPaused: true,
  onRequestSettled: (id) => {
    if (start && id === steer()?.requestDeliveryId) deferredSteer.resolve();
  },
  reportFatalPanic: (p) => {
    throw p;
  },
  issueControlCapability: () => ({ capability: "steer-test", principal: null }),
  createAgent: (options) => {
    if (failInitialization) {
      failInitialization = false;
      throw new Error("agent initialization failed before the model request");
    }
    return createAgent(options);
  },
});
if (phase === "lookup") store.getOperationByRequestId = () => Result.err(busy());
if (phase === "run-lookup") store.getRun = () => Result.err(busy());
const recovered = (
  await coordinator.recoverAccepted(
    (record) => {
      const decision = selectAgentRunAcceptedRecovery(join, record.requestDeliveryId);
      return decision.kind === "retained-active"
        ? Promise.resolve(Result.ok(undefined))
        : runner.resumeAcceptedDelivery(
            record,
            decision.kind === "resume" ? decision.head : undefined,
          );
    },
    {
      terminalRecovery: (record) => {
        const d = selectAgentRunAcceptedRecovery(join, record.requestDeliveryId);
        if (d.kind === "terminal")
          return { outcome: d.outcome, finalReplayDeadline: d.finalReplayDeadline };
      },
      prepareTerminalRecovery: (record) =>
        Promise.resolve(runner.discardPausedRecoveredDelivery(record.requestDeliveryId)),
    },
  )
).unwrap();
if (phase === "lookup" || phase === "run-lookup" || phase === "capacity") {
  assert(pendingSteer);
  assert.equal(deliveryStore.load(pendingSteer.requestDeliveryId).unwrap().state, "accepted");
  assert.equal(recovered.failures.length, 1);
  assert.equal(notifications, 0);
  process.exit(79);
}
assert.deepEqual(recovered.failures, []);
function assertInterruptedTarget(requestId: string) {
  const operation = store.getOperationByRequestId(requestId).unwrap();
  assert(operation);
  assert.equal(operation.state, terminalOperation ?? "cancelled");
  assert.equal(store.getRun(operation.runId).unwrap()?.state, "cancelled");
  const receipt = store.getWorkflowRequestTerminalReceipt(requestId).unwrap();
  if (interruptAfterReceipt) assert.equal(receipt?.state, expectedReceipt);
  else assert.equal(receipt, null);
  assert.deepEqual(
    runs()
      .map((run) => run.state)
      .sort(),
    committedBeforeInterrupt ? ["cancelled", "queued"] : ["cancelled"],
  );
  assert.equal(notifications, 0);
}
if (!start && interrupt && !crashPrepared) {
  assert(pendingSteer);
  assertInterruptedTarget(pendingSteer.record.unwrap().requestId);
  const result = deliveryStore.load(pendingSteer.requestDeliveryId).unwrap();
  assert(result.state === "terminal");
  assert.deepEqual(
    result.outcome,
    committedBeforeInterrupt
      ? { kind: "completed", code: "continued-as-follow-up" }
      : { kind: "cancelled" },
  );
}
removeFullyReconciledAgentRunTerminalHeads({
  heads: join.heads,
  requestDeliveryStore: deliveryStore,
  journal,
});
await bridge.registerParent({ parentRequestId: "parent:1" }).ready;
await bridge.enableOrphanHandling();
const engine = new WorkflowEngine({
  bus,
  store,
  blobStore,
  dataDir,
  subscriptionId: "steer-engine",
  pollMs: 10,
  validateAgentSelection: ({ profile, model, reasoning }) => {
    const resolved = resolveAgentRunModel({
      cfg: config,
      runProfile: profile,
      requestModelOverride: model ?? undefined,
      reasoningOverride: reasoning ?? undefined,
    });
    return {
      model: resolved.head.spec,
      reasoning: resolved.head.reasoning ?? null,
      request: toDurableResolvedModelPlan(resolved, config.agent.reasoningDisplay),
    };
  },
});
function preparedSteer() {
  const rows = deliveryStore.listPreparedForPublication().unwrap();
  assert.equal(rows.length, 1);
  const record = rows[0]!.record.unwrap();
  assert.equal(record.envelope.data.queue, "steer");
  assert(record.publication);
  return {
    id: record.requestDeliveryId,
    streamId: record.publication.streamId,
    requestId: record.requestId,
  };
}
async function verifyDelayedCancellation({
  id,
  streamId,
  requestId,
}: ReturnType<typeof preparedSteer>) {
  assert.deepEqual(await arrival.promise, { id, streamId });
  await waitFor(() => deliveryStore.load(id).unwrap().state === "terminal");
  const result = deliveryStore.load(id).unwrap();
  assert(result.state === "terminal");
  assert.deepEqual(result.outcome, { kind: "cancelled" });
  assertInterruptedTarget(requestId);
  assert.equal(store.hasInvocationReceipt(missedSteerInvocationKey(id)).unwrap(), false);
  assert.deepEqual(calls, start ? [["first audit"]] : []);
  process.exit(0);
}
const redelivery = !start && crashPrepared ? preparedSteer() : undefined;
await engine.start();
runner.activate();
if (redelivery) await verifyDelayedCancellation(redelivery);

if (start) {
  const handle = await dispatcher.delegate({
    mode: "deferred",
    profile: "full",
    sessionName: "audit",
    stableNamedContinuation: true,
    task: "first audit",
    idleTimeoutMs: 60000,
    depth: 1,
    parentRequestId: "parent:1",
    parentSessionId: "channel:1",
    parentToolCallId: "tool:delegate",
    childRequestId: "sub:child:1",
    childSessionId: "sub:channel:1:named:audit",
    projectRoot,
    fallbackSurface: { platform: "discord", userId: "user-1", sessionId: "channel:1" },
  });
  await first.promise;

  const tool = createOrchestrateTool({
    config: parseCoreConfigV3ToUniversal({ configVersion: 3 }),
    cwd: projectRoot,
    runProfile: "primary",
    idleTimeoutMs: 60000,
    maxDepth: 1,
    workflows: store,
    bus,
    liveSubagents: () => runner,
    delegate: (registration) =>
      dispatcher.delegate({
        ...registration,
        projectRoot,
        fallbackSurface: { platform: "discord", userId: "user-1", sessionId: "channel:1" },
      }),
    requestContext: {
      requestId: "parent:1",
      sessionId: "channel:1",
      requestClient: "discord",
      subagentDepth: 0,
      subagentProfile: "primary",
    },
  });

  const send = async (message: string, mode: "auto" | "queue", toolCallId: string) =>
    (await tool.execute!(
      { action: "send", ref: handle.runId, message, mode } as never,
      { toolCallId, messages: [] } as never,
    )) as { disposition: string; runId: string };
  if (cut === "repeat") {
    for (const call of ["tool:one", "tool:two"]) {
      const sent = await send("late instruction", "auto", call);
      assert.equal(sent.disposition, "steered");
    }
    releaseFirst.resolve();
    await waitFor(() => store.getRun(handle.runId).unwrap()?.state === "succeeded");
    admitSteer.resolve();
    await waitFor(() => runs().length === 3 && runs().every((r) => r.state === "succeeded"));
    assert.deepEqual(calls, [["first audit"], ["late instruction"], ["late instruction"]]);
    process.exit(0);
  }
  if (cut === "unconsumed") {
    assert.equal((await send("late instruction", "auto", "tool:late")).disposition, "steered");
    admitSteer.resolve();
    await waitFor(() => steer()?.record.unwrap().transportCommittedAt !== undefined);
    releaseFirst.resolve();
    await deferredSteer.promise;
    await waitFor(
      () => accepted().length === 1 && store.getRun(handle.runId).unwrap()?.state === "failed",
    );
    assert(steer());
    process.exit(77);
  }
  if (cut === "finalizing" || cut === "active" || interrupt) {
    assert.equal((await send("late instruction", "auto", "tool:late")).disposition, "steered");
    if (cut === "finalizing") {
      releaseFirst.resolve();
      await waitFor(() => !steer() && runs().length === 2);
      assert.fail("expected process exit after the follow-up commit");
    }
    await waitFor(() => heads().some((h) => h.checkpoint));
    if (interruptAfterReceipt) {
      // Interrupt either before the engine adopts the receipt or while it publishes the result.
      if (!terminalOperation) await engine.stop();
      releaseFirst.resolve();
      if (terminalOperation) await publishingOperation.promise;
      await waitFor(() => accepted().length === 0);
      const operation = store
        .listOperations(handle.runId)
        .unwrap()
        .find((op) => op.kind === "agent");
      assert(operation?.requestId);
      assert.equal(operation.state, terminalOperation ?? "running");
      assert.equal(store.getRun(handle.runId).unwrap()?.state, "running");
      assert.equal(
        store.getWorkflowRequestTerminalReceipt(operation.requestId).unwrap()?.state,
        expectedReceipt,
      );
      if (committedBeforeInterrupt) {
        admitSteer.resolve();
        await followUpCommitted.promise;
      }
    }
    const held = delayed ? preparedSteer() : undefined;
    if (held) assert.deepEqual(await arrival.promise, { id: held.id, streamId: held.streamId });
    if (dispatchRace) {
      admitSteer.resolve();
      await preparing.promise;
    }
    if (interrupt) {
      const stopped = (await tool.execute!(
        { action: "interrupt", ref: handle.runId } as never,
        { toolCallId: "tool:interrupt", messages: [] } as never,
      )) as { status: string };
      assert.equal(stopped.status, "cancelled");
      if (held) {
        if (crashPrepared) {
          assert.deepEqual(preparedSteer(), held);
          assertInterruptedTarget(held.requestId);
          assert.deepEqual(calls, [["first audit"]]);
          process.exit(77);
        }
        admitSteer.resolve();
        finishPreparation.resolve();
        await verifyDelayedCancellation(held);
      }
      if (committedBeforeInterrupt) {
        assert(steer());
        process.exit(77);
      }
    }
    admitSteer.resolve();
    await waitFor(() => !!steer());
    assert.fail("expected process exit after the steer was accepted");
  }
  // Queue B behind A, then hold the steer in transport until B owns the child session.
  const next = await send("second audit", "queue", "tool:next");
  assert.equal(next.disposition, "started");
  await waitFor(() => accepted().length === 2);
  const late = await send("late instruction", "auto", "tool:late");
  assert.equal(late.disposition, "steered");
  releaseFirst.resolve();
  await other.promise;
  const nextRequest = store
    .listOperations(next.runId)
    .unwrap()
    .find((op) => op.kind === "agent")?.requestId;
  await waitFor(
    () =>
      store.getRun(handle.runId).unwrap()?.state === "succeeded" &&
      heads().some((h) => h.handle.requestId === nextRequest && h.checkpoint),
  );
  admitSteer.resolve();
  if (cut === "retry") {
    await deferredSteer.promise;
    assert(steer());
    assert.equal(runs().length, 2);
    process.exit(77);
  }
  await waitFor(() => runs().length === 3 && !steer());
  assert.fail("expected to stop at the follow-up boundary");
}
assert(pendingSteer);
if (cut === "init-failure") {
  await waitFor(
    () => !steer() && runs().every((r) => r.state === "succeeded" || r.state === "failed"),
  );
  assert.equal(failInitialization, false);
  assert.equal(runs().length, 3);
  assert.equal(runs().filter((r) => r.state === "failed").length, 1);
  assert.deepEqual(calls, [["late instruction"]]);
  assert.equal(notifications, 0);
  const terminal = deliveryStore.load(pendingSteer.requestDeliveryId).unwrap();
  assert(terminal.state === "terminal");
  assert.deepEqual(terminal.outcome, { kind: "completed", code: "continued-as-follow-up" });
  process.exit(0);
}
if (cut === "active") {
  await waitFor(() => !steer() && runs().every((r) => r.state === "succeeded"));
  assert.equal(runs().length, 1);
  assert.deepEqual(calls, [["first audit", "late instruction"]]);
  assert.equal(notifications, 0);
  process.exit(0);
}
if (committedBeforeInterrupt) {
  await waitFor(() => runs().some((r) => r.state === "succeeded"));
  assert.deepEqual(calls, [["late instruction"]]);
  assert.equal(runs().length, 2);
  process.exit(0);
}
if (interrupt) {
  assert.deepEqual(calls, []);
  process.exit(0);
}
await waitFor(
  () =>
    !steer() &&
    runs().every((r) => r.state === "succeeded" || (cut === "unconsumed" && r.state === "failed")),
);
switch (cut) {
  case "unconsumed":
    assert.deepEqual(calls, [["late instruction"]]);
    assert.equal(runs().length, 2);
    break;
  case "finalizing":
    assert.deepEqual(
      calls.filter((tags) => tags.includes("late instruction")),
      [["late instruction"]],
    );
    assert.equal(runs().length, 2);
    break;
  default:
    assert.deepEqual(calls, [["second audit"], ["late instruction"]]);
    assert.equal(runs().length, 3);
}
assert.equal(notifications, cut === "after" || cut === "finalizing" ? 0 : 1);
const terminal = deliveryStore.load(pendingSteer.requestDeliveryId).unwrap();
assert(terminal.state === "terminal");
assert.deepEqual(terminal.outcome, { kind: "completed", code: "continued-as-follow-up" });
process.exit(0);
