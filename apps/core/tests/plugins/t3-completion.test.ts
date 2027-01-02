import { afterEach, beforeEach, expect, it, spyOn } from "bun:test";
import { copyFile, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { asSchema } from "ai";
import { MockLanguageModelV4, simulateReadableStream } from "ai/test";
import {
  completed as inputCompleted,
  createNativeIntegrationFixture,
  nativeFixtureTextResponse,
  nativePrompt,
  waitForStore,
} from "../surface/native/integration-fixture";
import {
  nativeThreadId,
  nativeSessionId,
} from "@stanley2058/lilac-surface-contracts/native/native-protocol";
import { Panic, Result } from "better-result";
import { parseCoreConfigV1ToUniversal } from "@stanley2058/lilac-utils";
import { JobService, type JobWakePort } from "@stanley2058/lilac-execution/jobs/job-service";
import { SqliteJobStore } from "@stanley2058/lilac-execution/jobs/job-store";
import {
  buildJobEventMessage,
  formatJobWakeText,
} from "@stanley2058/lilac-execution/jobs/job-events";
import { McpRegistry } from "@stanley2058/lilac-mcp";
import {
  createCoreToolPluginManager,
  type BuildLevel1ToolsetParams,
} from "../../src/plugins/manager";
import type { CoreToolPluginRuntime } from "../../src/plugins/types";
import {
  configSnapshot,
  httpDefinition,
  mcpConfig,
  mcpToolDefinition,
} from "../../../../packages/mcp/tests/fixtures/registry-fixture";

const threadId = `mcp:launch:${"a1".repeat(32)}`;
const runId = (ordinal: number, thread = threadId) =>
  `run:thread:${encodeURIComponent(thread)}:ordinal:${ordinal}`;
const receipt = { environmentId: "linked-machine", threadId, runId: runId(1) };
const completed = {
  threadId: receipt.threadId,
  runId: receipt.runId,
  status: "completed",
  timedOut: false,
};
const native = {
  requestId: "native:thread:message",
  requestDeliveryId: "delivery",
  sessionId: "native:thread",
  requestClient: "native",
  subagentDepth: 0,
  subagentProfile: "primary",
  safetyMode: "trusted",
  serverOwnedRequest: true,
  requestInitiator: { platform: "native", userId: "user" },
  requestInitiatorSessionId: "native:thread",
  currentTurnUserId: "user",
  currentTurnMessageRef: { platform: "native", channelId: "thread", messageId: "message" },
} as const;
type Context = NonNullable<BuildLevel1ToolsetParams["requestContext"]>;
type Wake = Parameters<JobWakePort["deliver"]>[0];
const config = parseCoreConfigV1ToUniversal({});
let serverId: string;
let serverUrl: string;
let advertised: string[];
let dir: string;
let store: SqliteJobStore;
let jobs: JobService;
let registry: McpRegistry;
let manager: ReturnType<typeof createCoreToolPluginManager>;
let runtime: CoreToolPluginRuntime;
let calls: unknown[];
let wait: (signal: AbortSignal) => Promise<object>;
let wake: PromiseWithResolvers<Wake>;
let read: object;
let reported: PromiseWithResolvers<Panic>;

function openJobs() {
  store = new SqliteJobStore({ dbPath: path.join(dir, "jobs.db") });
  reported = Promise.withResolvers<Panic>();
  jobs = new JobService({ store, logDir: path.join(dir, "logs"), reportPanic: reported.resolve });
  jobs.reconcileAfterRestart();
  wake = Promise.withResolvers<Wake>();
  jobs.startWakes({
    isSessionBusy: () => false,
    port: {
      isUnfinished: () => Result.ok(false),
      deliver: async (input) => {
        wake.resolve(input);
        return Result.ok("accepted" as const);
      },
    },
  });
  runtime = { config, jobs, mcpRegistry: registry };
  manager = createCoreToolPluginManager({
    dataDir: dir,
    bundledPluginsDir: path.join(dir, "image"),
    runtime,
  });
}

async function fakeT3(request: Request) {
  const { method, id, params } = await request.json();
  const reply = (result: object) =>
    Response.json({
      jsonrpc: "2.0",
      id,
      result: {
        resultType: "complete",
        _meta: { "io.modelcontextprotocol/serverInfo": { name: "T3 Code", version: "0.1.18" } },
        ...result,
      },
    });
  if (method === "server/discover")
    return reply({
      supportedVersions: ["2026-07-28"],
      capabilities: { tools: {} },
      ttlMs: 0,
      cacheScope: "private",
    });
  if (method === "tools/list")
    return reply({
      tools: advertised.map((name) => mcpToolDefinition(name)),
      ttlMs: 0,
      cacheScope: "private",
    });
  calls.push(params);
  if (params.name === "t3_thread_launch")
    return reply({
      content: [],
      structuredContent: {
        threadId: receipt.threadId,
        runId: receipt.runId,
        status: "running",
        projectId: "project",
        modelSelection: { instanceId: "fixture", model: "test" },
      },
    });
  if (params.name === "t3_thread_read") return reply(read);
  return reply(await wait(request.signal));
}

beforeEach(async () => {
  dir = await mkdtemp(path.join(tmpdir(), "t3-completion-"));
  calls = [];
  serverId = "t3code";
  serverUrl = "https://example.invalid/mcp";
  advertised = ["t3_thread_launch", "t3_thread_wait", "t3_thread_read", "t3_workflow"];
  read = {
    content: [],
    structuredContent: {
      thread: { threadId, activeRunId: null, latestRunId: receipt.runId, pendingRequestCount: 0 },
    },
  };
  wait = async () => ({ content: [], structuredContent: completed });
  registry = new McpRegistry({
    configPath: path.join(dir, "mcp-config.yaml"),
    reportFatalError: (error) => {
      throw error;
    },
    dependencies: {
      readConfig: async () => configSnapshot(mcpConfig([httpDefinition(serverId, serverUrl)])),
      createTransport: () => ({
        type: "http",
        url: serverUrl,
        fetch: Object.assign(
          async (...args: Parameters<typeof fetch>) => fakeT3(new Request(...args)),
          { preconnect() {} },
        ),
      }),
    },
  });
  await registry.init();
  openJobs();
});

async function closeJobs() {
  await manager.destroy();
  await jobs.close();
  store.close();
}

afterEach(async () => {
  await closeJobs();
  await registry.shutdown();
  await rm(dir, { recursive: true, force: true });
});

async function build(context: Context = native) {
  const result = await manager.buildLevel1ToolsetResult({
    cwd: dir,
    runProfile: context.subagentProfile,
    editingToolMode: "none",
    subagentDepth: context.subagentDepth,
    subagentConfig: config.agent.subagents,
    requestContext: context,
  });
  if (result.isErr()) throw result.error;
  return result.value;
}

it("an external launch alone creates no Mono job or wake, even with notifyOnCompletion", async () => {
  const tools = await build();
  expect(tools.tools[name]).toBeUndefined();
  expect(tools.tools[workflowName]).toBeUndefined();
  const launch = tools.tools["mcp_t3code_t3_thread_launch"]!;
  await launch.execute!(
    { projectId: "project", message: "test", notifyOnCompletion: true },
    { messages: [], toolCallId: "launch", context: native },
  );
  await tools.release();
  await jobs.onRunSettled({ ...native, isPrimary: true });
  expect(calls).toHaveLength(1);
  expect(jobs.list(native.sessionId)).toEqual(Result.ok({ jobs: [] }));
  expect(jobs.hasPendingEvents(native.sessionId)).toBeFalse();
});

const name = "plugin_t3_completion_attach";
const workflowName = "plugin_t3_completion_watch_workflow";
const workflow = { runId: "abc123ef".repeat(4) };
const finished = {
  ...workflow,
  status: "completed",
  retired: false,
  resumesAt: null,
  endedAt: "2027-01-01T00:00:00.000Z",
  result: "private answer",
};
const waiting = { ...finished, status: "waiting", endedAt: null };
function snapshot(run: object, steps: object[] = []) {
  return { content: [{ type: "text", text: "private answer" }], structuredContent: { run, steps } };
}
const source = path.resolve(import.meta.dir, "../../../../examples/plugins/t3-completion");

async function install(root = "plugins") {
  const outdir = path.join(dir, root, "t3-completion");
  await mkdir(outdir, { recursive: true });
  await copyFile(path.join(source, "package.json"), path.join(outdir, "package.json"));
  const built = await Bun.build({
    entrypoints: [path.join(source, "index.ts")],
    target: "bun",
    outdir,
  });
  if (!built.success) throw new AggregateError(built.logs);
}

it("loads the image plugin once across reloads and leaves a manual install untouched", async () => {
  await install("image");
  const image = path.join(dir, "image", "t3-completion");
  const legacy = path.join(dir, "plugins", "t3-completion");
  const statuses = () => manager.getStatuses().filter((p) => p.pluginId === "t3-completion");
  const tools = await build();
  expect(tools.tools[name]).toBeDefined();
  expect(await Bun.file(path.join(legacy, "index.js")).exists()).toBeFalse();
  await tools.release();

  await install();
  const stale = 'throw new Error("stale plugin imported");';
  await writeFile(path.join(legacy, "index.js"), stale);
  expect((await manager.reload()).isOk()).toBeTrue();
  expect(statuses()).toHaveLength(1);
  expect(statuses()).toMatchObject([
    {
      source: "external",
      pluginDir: image,
      state: "loaded",
      level1Names: ["attach", "watch_workflow"],
    },
  ]);
  const reloaded = await build();
  expect(reloaded.tools[name]).toBeDefined();
  await reloaded.release();
  expect(await readFile(path.join(legacy, "index.js"), "utf8")).toBe(stale);
  for (const folder of [image, legacy]) {
    expect((await readdir(folder)).sort()).toEqual(["index.js", "package.json"]);
  }
});

it("keeps the image and manual copies disabled together", async () => {
  await install("image");
  await install();
  const disabled = parseCoreConfigV1ToUniversal({});
  disabled.plugins.disabled.push("t3-completion");
  runtime.config = disabled;
  const tools = await build();
  expect(tools.tools[name]).toBeUndefined();
  expect(tools.tools[workflowName]).toBeUndefined();
  expect(manager.getStatuses().filter((p) => p.pluginId === "t3-completion")).toMatchObject([
    { state: "disabled", pluginDir: path.join(dir, "image", "t3-completion") },
  ]);
  await tools.release();
});

it("loads safely without an MCP registry and offers no attach tool", async () => {
  await install("image");
  runtime.mcpRegistry = undefined;
  const tools = await build();
  expect(manager.getStatuses()).toContainEqual(
    expect.objectContaining({ pluginId: "t3-completion", state: "loaded" }),
  );
  expect(tools.tools[name]).toBeUndefined();
  expect(tools.tools[workflowName]).toBeUndefined();
  expect(jobs.list(native.sessionId)).toEqual(Result.ok({ jobs: [] }));
  await tools.release();
});

async function client(context: Context = native, toolName = name) {
  const tools = await build(context);
  const tool = tools.tools[toolName];
  if (!tool?.execute) throw new Error("T3 attach missing");
  expect(await asSchema(tool.inputSchema).jsonSchema).toMatchObject({
    required: toolName === name ? ["threadId", "runId"] : ["runId"],
    additionalProperties: false,
  });
  return {
    release: tools.release,
    attach: async (
      target: unknown = receipt,
      toolCallId: string = crypto.randomUUID(),
      caller = context,
    ) =>
      (await tool.execute!(target, { messages: [], toolCallId, context: caller })) as {
        jobId: string;
        status: string;
      },
    async settle() {
      await tools.release();
      await jobs.onRunSettled({ ...context, isPrimary: true });
    },
  };
}

const discord = {
  ...native,
  requestId: "discord:channel:message",
  sessionId: "channel",
  requestClient: "discord",
  serverOwnedRequest: false,
  requestInitiator: { platform: "discord", userId: "user" },
  requestInitiatorSessionId: "channel",
  currentTurnMessageRef: { platform: "discord", channelId: "channel", messageId: "message" },
} as const;

for (const context of [native, discord]) {
  it(`waits past ${context.requestClient} release and parent timeout, then wakes the owner once with the delegated result`, async () => {
    await install();
    const started = Promise.withResolvers<void>();
    const finish = Promise.withResolvers<void>();
    wait = async () => {
      started.resolve();
      await finish.promise;
      if (calls.length === 1)
        return { content: [], structuredContent: { ...completed, timedOut: true } };
      return {
        content: [{ type: "text", text: "worker prose" }],
        structuredContent: {
          ...completed,
          resultRun: { runId: runId(2), status: "completed" },
          output: "private output",
        },
      };
    };
    const { attach, settle } = await client(context);
    const first = await attach(receipt, "first");
    await started.promise;
    expect(await attach(receipt, "first")).toEqual(first);
    await expect(attach({ ...receipt, runId: "another" }, "first")).rejects.toThrow("replay");
    expect(jobs.hasActiveAwait(context.requestId)).toBeFalse();
    await settle();
    expect(jobs.hasPendingEvents(context.sessionId)).toBeFalse();
    finish.resolve();
    const delivered = await wake.promise;
    expect(delivered.sessionId).toBe(context.sessionId);
    expect(delivered.jobs).toMatchObject([
      {
        jobId: first.jobId,
        mode: "service",
        userId: "user",
        platform: context.requestClient,
        originMessageId: "message",
        requestDeliveryId: "delivery",
        exitCode: 0,
      },
    ]);
    const expected = {
      name: "t3_thread_wait",
      arguments: { ...receipt, timeoutMs: 30000, untilDelegatedWorkSettled: true },
    };
    expect(calls).toMatchObject([
      expected,
      {
        name: "t3_thread_read",
        arguments: {
          environmentId: receipt.environmentId,
          threadId,
          limit: 1,
          runLimit: 1,
          maxCharsPerItem: 1,
        },
      },
      expected,
    ]);
    const [event] = (await jobs.pendingEvents(context.sessionId))!;
    expect(event!.outputTail).toContain(runId(2));
    const message = JSON.stringify(buildJobEventMessage(event!));
    expect(message).not.toContain("worker prose");
    expect(message).not.toContain("private output");
    expect(await jobs.pendingEvents("other")).toEqual([]);
  });
}

it("does not allow borrowed authority, unsupported requests, restricted profiles or caller-selected owners", async () => {
  await install("image");
  for (const override of [
    { requestInitiatorSessionId: "other" },
    { serverOwnedRequest: false },
    { requestDeliveryId: undefined },
    { requestClient: "github" },
    { safetyMode: "restricted" as const },
    { subagentProfile: "general", subagentDepth: 1 },
    { currentTurnUserId: "other" },
    { currentTurnMessageRef: discord.currentTurnMessageRef },
    { ...discord, currentTurnMessageRef: { ...discord.currentTurnMessageRef, channelId: "other" } },
    { ...discord, currentTurnMessageRef: undefined },
  ]) {
    const tools = await build({ ...native, ...override });
    expect(tools.tools[name]).toBeUndefined();
    expect(tools.tools[workflowName]).toBeUndefined();
    await tools.release();
  }
  const { attach, settle } = await client();
  await expect(attach(receipt, "call", discord)).rejects.toThrow("trusted primary");
  await expect(attach({ ...receipt, sessionId: "other" })).rejects.toThrow("Copy only");
  await expect(attach({ ...receipt, runId: null })).rejects.toThrow("Copy only");
  await settle();
  expect(calls).toEqual([]);
});

it("does not route a receipt to a different server advertising the same tool", async () => {
  await install();
  serverId = "other";
  expect((await registry.reload()).isOk()).toBeTrue();
  const tools = await build();
  expect(tools.tools["mcp_other_t3_thread_wait"]).toBeDefined();
  expect(tools.tools[name]).toBeUndefined();
  expect(tools.tools[workflowName]).toBeUndefined();
  await tools.release();
});

it("handles immediate results, input, invalid correlation and MCP errors without forwarding free text", async () => {
  await install();
  const { attach, settle } = await client();
  for (const [result, code, text] of [
    [completed, 0, "completed"],
    [{ ...completed, status: "waiting", timedOut: true }, 2, "attention"],
    [{ ...completed, pendingQuestionRequestIds: ["private"] }, 2, "attention"],
    [{ ...completed, status: "failed" }, 1, "failed"],
    [{ ...completed, status: "running" }, 1, "unsettled"],
    [{ ...completed, resultRun: { runId: "private text", status: "completed" } }, 1, "invalid"],
    [{ ...completed, status: "interrupted" }, 1, "interrupted"],
    [{ ...completed, status: "rolled_back" }, 1, "rolled_back"],
    [{ ...completed, resultRun: { runId: runId(2), status: "cancelled" } }, 1, "cancelled"],
    [{ ...completed, runId: "wrong" }, 1, "different"],
    [{ ...completed, runId: runId(1, "other") }, 1, "different"],
    [
      { ...completed, resultRun: { runId: runId(1, "other"), status: "completed" } },
      1,
      "unverified",
    ],
    [{ ...completed, threadId: "wrong" }, 1, "different"],
    [{ ...completed, timedOut: "private" }, 1, "invalid"],
    [null, 1, "failed"],
  ] as const) {
    wait = async () => ({
      content: [{ type: "text", text: "private" }],
      isError: result === null,
      structuredContent: result ?? completed,
    });
    const event = await nextJobEvent(() => attach({ threadId, runId: receipt.runId }));
    expect(event.job.exitCode).toBe(code);
    expect(event.outputTail).toContain(text);
    expect(event.outputTail).not.toContain("private");
  }
  await settle();
});

function block() {
  const started = Promise.withResolvers<AbortSignal>();
  wait = (signal) => {
    started.resolve(signal);
    return new Promise((_, reject) =>
      signal.addEventListener("abort", () => reject(signal.reason), { once: true }),
    );
  };
  return started.promise;
}

it("stops the MCP wait without stopping T3 or waking the session", async () => {
  await install();
  const signal = block();
  const { attach, settle } = await client();
  const { jobId } = await attach();
  const request = await signal;
  await settle();
  expect((await jobs.stop(native.sessionId, jobId)).isOk()).toBeTrue();
  expect(request.aborted).toBeTrue();
  expect(calls).toHaveLength(1);
  expect(jobs.hasPendingEvents(native.sessionId)).toBeFalse();
});

it("reports a lost watch after reopening SQLite and can reattach an already finished run", async () => {
  await install();
  const signal = block();
  const first = await client();
  const original = await first.attach(receipt, "original");
  await signal;
  await first.settle();
  await closeJobs();
  openJobs();
  const [lost] = (await wake.promise).jobs;
  expect(lost).toMatchObject({ jobId: original.jobId, status: "lost", stopReason: "core_restart" });
  expect(lost!.label).toContain(JSON.stringify(receipt));
  jobs.acknowledgeEvents([original.jobId]);
  wait = async () => ({ content: [], structuredContent: completed });
  wake = Promise.withResolvers<Wake>();
  const second = await client();
  expect((await second.attach(receipt, "original")).status).toBe("lost");
  const attached = await second.attach();
  expect(attached.jobId).not.toBe(original.jobId);
  await second.settle();
  expect((await wake.promise).jobs).toMatchObject([{ jobId: attached.jobId, exitCode: 0 }]);
  expect(calls).toHaveLength(2);
});

it("recovers a transient error on a later send to the same thread", async () => {
  await install();
  const thread = "mcp:41379ca3-d22f-442d-a4ab-2c765062a47d";
  const target = { threadId: thread, runId: runId(1, thread) };
  wait = async () => {
    if (calls.length === 1) throw new Error("disconnected");
    return {
      content: [],
      structuredContent: {
        ...completed,
        ...target,
        resultRun: { runId: runId(2, thread), status: "completed" },
      },
    };
  };
  const { attach, settle } = await client();
  await attach(target);
  await settle();
  expect((await wake.promise).jobs).toMatchObject([{ exitCode: 0 }]);
  expect(calls).toMatchObject([{ arguments: target }, { arguments: target }]);
});

it("retries a dropped connection once and reports persistent transport failure safely", async () => {
  await install();
  wait = async () => {
    throw new Error("private transport details");
  };
  const { attach, settle } = await client();
  await attach();
  await settle();
  const [job] = (await wake.promise).jobs;
  expect(job!.exitCode).toBe(1);
  expect(calls).toHaveLength(2);
  const [event] = (await jobs.pendingEvents(native.sessionId))!;
  expect(event!.outputTail).toContain("unavailable");
  expect(event!.outputTail).not.toContain("private");
});

it("surfaces a pending request only for the watched thread and run after a timeout", async () => {
  await install();
  const { attach, settle } = await client();
  const pending = {
    threadId,
    pendingRequestCount: 1,
    latestRunId: receipt.runId,
    activeRunId: null,
  };
  for (const [thread, code] of [
    [pending, 2],
    [{ ...pending, activeRunId: runId(3) }, 0],
    [{ ...pending, latestRunId: runId(3) }, 0],
    [{ ...pending, threadId: "different" }, 1],
  ] as const) {
    read = {
      content: [{ type: "text", text: "private" }],
      structuredContent: { thread, items: [{ text: "private" }] },
    };
    let first = true;
    wait = async () => {
      const timedOut = first;
      first = false;
      return { content: [], structuredContent: { ...completed, timedOut } };
    };
    wake = Promise.withResolvers<Wake>();
    await attach();
    const [job] = (await wake.promise).jobs;
    expect(job!.exitCode).toBe(code);
    const [event] = (await jobs.pendingEvents(native.sessionId))!;
    expect(event!.outputTail).not.toContain("private");
    if (code === 2) expect(event!.outputTail).toContain("pending input");
    jobs.acknowledgeEvents([job!.jobId]);
  }
  await settle();
});

it("gives a candidate receipt for a transferred or continued run without accepting it as the answer", async () => {
  await install();
  const { attach, settle } = await client();
  const candidate = { ...receipt, runId: runId(3) };
  wait = async () => ({
    content: [],
    structuredContent: { ...completed, runId: candidate.runId, output: "private" },
  });
  await attach();
  await settle();
  expect((await wake.promise).jobs[0]!.exitCode).toBe(1);
  const [event] = (await jobs.pendingEvents(native.sessionId))!;
  expect(event!.outputTail).toContain(JSON.stringify(candidate));
  expect(event!.outputTail).not.toContain("private");
  expect(calls).toHaveLength(1);
});

it("preserves each durable launch key even when a new watch is active", async () => {
  await install();
  const { attach, settle } = await client();
  const signal = block();
  const a = await attach(receipt, "a");
  await signal;
  const b = await attach(receipt, "b");
  expect(b.jobId).not.toBe(a.jobId);
  await jobs.stop(native.sessionId, a.jobId);
  expect((await attach(receipt, "a")).jobId).toBe(a.jobId);
  await jobs.stop(native.sessionId, b.jobId);
  expect((await attach(receipt, "b")).status).toBe("stopped");
  await settle();
});

it("passes the host Panic to Core without retrying or delivering an ordinary failure", async () => {
  await install();
  const { attach, settle } = await client();
  const defect = new Panic({ message: "invariant" });
  let attempts = 0;
  const acquire = spyOn(registry, "acquireRun").mockReturnValue({
    bindTool: (entry) => ({
      ...entry.tool,
      execute: async () => {
        attempts++;
        throw defect;
      },
    }),
    release: async () => {
      throw new Error("cleanup failure");
    },
  });
  try {
    await attach();
    expect(await reported.promise).toBe(defect);
    expect(attempts).toBe(1);
    expect(jobs.hasPendingEvents(native.sessionId)).toBeFalse();
  } finally {
    acquire.mockRestore();
    await settle();
  }
});

it("discovers each T3 capability independently and only accepts an exact workflow receipt", async () => {
  await install();
  advertised = ["t3_thread_wait", "t3_thread_read"];
  (await registry.reload()).unwrap();
  const threads = await build();
  expect(threads.tools[name]).toBeDefined();
  expect(threads.tools[workflowName]).toBeUndefined();
  await threads.release();
  advertised = ["t3_workflow"];
  (await registry.reload()).unwrap();
  const { attach, settle } = await client(native, workflowName);
  for (const input of [
    receipt,
    { runId: receipt.runId },
    { ...workflow, action: "cancel" },
    { ...workflow, environmentId: "other" },
  ])
    await expect(attach(input)).rejects.toThrow("Copy only");
  await expect(attach(workflow, "borrowed", discord)).rejects.toThrow("trusted primary");
  expect(calls).toEqual([]);
  await settle();
});

async function nextJobEvent(start: () => Promise<{ jobId: string }>) {
  const done = Promise.withResolvers<void>();
  const unsubscribe = jobs.subscribe(() => {
    if (jobs.hasPendingEvents(native.sessionId)) done.resolve();
  });
  const { jobId } = await start();
  await done.promise;
  unsubscribe();
  const [event] = (await jobs.pendingEvents(native.sessionId))!;
  expect(event!.job.jobId).toBe(jobId);
  jobs.acknowledgeEvents([jobId]);
  return event!;
}

it("returns only actionable workflow state, failing closed on inconsistent and unknown reads", async () => {
  await install();
  const { attach, settle } = await client(native, workflowName);
  const ask = { kind: "ask", status: "running", name: "private answer" };
  for (const [value, code, text] of [
    [snapshot(finished, [{ ...ask, status: "completed" }]), 0, "completed"],
    ...["stopped", "cancelled", "skipped"].map(
      (status) => [snapshot({ ...finished, status }), 1, status] as const,
    ),
    [snapshot(waiting, [ask]), 2, "input"],
    [snapshot({ ...waiting, status: "running" }, [ask]), 2, "input"],
    [snapshot({ ...waiting, status: "paused" }), 2, "paused"],
    [
      snapshot({
        ...waiting,
        status: "paused",
        resumesAt: "2000-01-01T00:00:00.000Z",
      }),
      2,
      "paused",
    ],
    [snapshot({ ...waiting, retired: true }), 2, "retired"],
    [snapshot({ ...finished, runId: "f".repeat(32) }), 1, "verify"],
    [snapshot({ ...finished, status: "unknown" }), 1, "verify"],
    [snapshot({ ...waiting, status: "paused", resumesAt: "broken" }), 1, "verify"],
    [snapshot({ ...finished, endedAt: null }), 1, "verify"],
    [snapshot({ ...finished, resumesAt: finished.endedAt }), 1, "verify"],
    [snapshot(finished, [ask]), 1, "verify"],
    [snapshot(waiting, [{ ...ask, kind: "unknown" }]), 1, "verify"],
    [{ ...snapshot(finished), isError: true }, 1, "verify"],
    [{ content: [], structuredContent: { run: finished } }, 1, "verify"],
  ] as const) {
    wait = async () => value;
    const event = await nextJobEvent(() => attach(workflow));
    expect(event.job.mode).toBe("await");
    expect(event.job.exitCode).toBe(code);
    expect(event.outputTail).toContain(text);
    expect(JSON.stringify(buildJobEventMessage(event))).not.toContain("private answer");
  }
  await settle();
});

it("does not follow a replaced t3code server to a matching workflow ID", async () => {
  await install();
  const { attach, settle } = await client(native, workflowName);
  wait = async () => {
    if (calls.length > 1) return snapshot(finished);
    serverUrl = "https://replacement.invalid/mcp";
    (await registry.reload()).unwrap();
    return snapshot(waiting, [{ kind: "sleep", status: "running" }]);
  };
  const event = await nextJobEvent(() => attach(workflow));
  expect(event.job.exitCode).toBe(1);
  expect(event.outputTail).toContain("verify");
  expect(calls).toHaveLength(1);
  await settle();
});

it("detaches workflow reads on stop, recovers lost watches and never restarts T3", async () => {
  await install();
  const first = await client(native, workflowName);
  const blocked = block();
  const stopped = await first.attach(workflow);
  const signal = await blocked;
  (await jobs.stop(native.sessionId, stopped.jobId)).unwrap();
  expect(signal.aborted).toBeTrue();
  expect(jobs.hasPendingEvents(native.sessionId)).toBeFalse();
  const pending = block();
  const lost = await first.attach(workflow, "original");
  await pending;
  await expect(first.attach({ runId: "f".repeat(32) }, "original")).rejects.toThrow("replay");
  await first.release();
  await closeJobs();
  openJobs();
  const [event] = (await jobs.pendingEvents(native.sessionId))!;
  expect(event!.job).toMatchObject({ jobId: lost.jobId, status: "lost", mode: "await" });
  expect(event!.job.label).toContain(workflow.runId);
  jobs.acknowledgeEvents([lost.jobId]);
  const second = await client(native, workflowName);
  expect((await second.attach(workflow, "original")).status).toBe("lost");
  wait = async () => snapshot(finished);
  expect((await nextJobEvent(() => second.attach(workflow))).job.exitCode).toBe(0);
  expect(calls).toMatchObject(
    Array(3).fill({ name: "t3_workflow", arguments: { action: "read", ...workflow } }),
  );
  await second.settle();
});

it("twelve consecutive service completions wake the same idle thread until Stop", async () => {
  await install();
  const { attach, settle } = await client();
  for (let i = 1; i <= 12; i++) {
    wake = Promise.withResolvers<Wake>();
    const target = { ...receipt, runId: runId(i) };
    wait = async () => ({ content: [], structuredContent: { ...completed, ...target } });
    const { jobId } = await attach(target);
    expect((await wake.promise).jobs.map((job) => job.jobId)).toEqual([jobId]);
    jobs.acknowledgeEvents([jobId]);
  }
  jobs.holdWakes(native.sessionId);
  const held = Promise.withResolvers<void>();
  const claim = store.claimWake.bind(store);
  spyOn(store, "claimWake").mockImplementation((input) => {
    const result = claim(input);
    if (!result.unwrap()) held.resolve();
    return result;
  });
  wait = async () => ({ content: [], structuredContent: { ...completed, runId: runId(13) } });
  await attach({ ...receipt, runId: runId(13) });
  await held.promise;
  expect(jobs.hasPendingEvents(native.sessionId)).toBeTrue();
  await settle();
}, 10_000);

it("a real Native turn can discover and attach, finish, then receive the job event on the same thread", async () => {
  await install("image");
  const finish = Promise.withResolvers<void>();
  wait = async () => {
    await finish.promise;
    return {
      content: [],
      structuredContent: {
        ...completed,
        resultRun: { runId: runId(4), status: "completed" },
        output: "private answer",
      },
    };
  };
  await nativeWatch(name, receipt, finish, runId(4));
}, 15_000);

it("parks one Native request through twelve steps, a timer and automatic retry, then resumes once", async () => {
  await install("image");
  const finish = Promise.withResolvers<void>();
  const steps = Array.from({ length: 12 }, () => ({ kind: "step", status: "completed" }));
  wait = async () => {
    await finish.promise;
    if (calls.length === 1)
      return snapshot(waiting, [
        ...steps,
        ...["sleep", "queue", "wait", "agent"].map((kind) => ({ kind, status: "running" })),
      ]);
    if (calls.length === 2)
      return snapshot(
        { ...waiting, status: "paused", resumesAt: new Date(Date.now() + 60_000).toISOString() },
        [...steps, { kind: "step", status: "failed" }],
      );
    return snapshot(finished, steps);
  };
  await nativeWatch(workflowName, workflow, finish, workflow.runId);
  expect(calls).toMatchObject(
    Array(3).fill({ name: "t3_workflow", arguments: { action: "read", ...workflow } }),
  );
}, 15_000);

async function nativeWatch(
  toolName: string,
  target: object,
  finish: PromiseWithResolvers<void>,
  expected: string,
) {
  const received = Promise.withResolvers<string>();
  const yielded = Promise.withResolvers<void>();
  let deliveries = 0;
  let step = 0;
  const fixture = await createNativeIntegrationFixture({
    realBus: true,
    jobs,
    pluginManager: manager,
    model: new MockLanguageModelV4({
      doStream: async ({ prompt }) => {
        step++;
        if (step === 3) yielded.resolve();
        if (step > 3) received.resolve(JSON.stringify(prompt));
        if (step > 2) return nativeFixtureTextResponse("NO_REPLY");
        const search = step === 1;
        return {
          stream: simulateReadableStream({
            chunks: [
              {
                type: "tool-call" as const,
                toolCallId: search ? "search" : "attach",
                toolName: search ? "find_tools" : toolName,
                input: JSON.stringify(search ? { query: `select:${toolName}` } : target),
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
    jobs.startWakes({
      isSessionBusy: fixture.runner.isSessionBusy,
      port: {
        isUnfinished: ({ wakeId, sessionId }) =>
          fixture.runtime.isJobWakeUnfinished({ wakeId, threadId: nativeThreadId(sessionId) }),
        deliver: async ({ wakeId, sessionId, jobs }) => {
          deliveries++;
          return fixture.runtime.deliverJobWake({
            wakeId,
            threadId: nativeThreadId(sessionId),
            userId: jobs[0]!.userId,
            text: formatJobWakeText(jobs),
          });
        },
      },
    });
    const { client } = fixture.connect();
    const thread = await client.threads.create({ commandId: crypto.randomUUID(), title: "T3" });
    const input = await client.inputs.submit(nativePrompt(thread.id, "Attach"));
    await yielded.promise;
    const idle = () =>
      waitForStore(
        fixture.store,
        () => fixture.store.getThreadRecord(thread.id).unwrap().activeRunId === undefined,
      );
    if (toolName === name) {
      await inputCompleted(fixture.store, input.inputId);
      await idle();
    }
    const [job] = jobs.list(nativeSessionId(thread.id)).unwrap().jobs;
    expect(job).toMatchObject({
      status: "running",
      userId: thread.starterId,
      toolCallId: "attach",
    });
    expect(job!.mode).toBe(toolName === name ? "service" : "await");
    expect(step).toBe(3);
    finish.resolve();
    const prompt = await received.promise;
    expect(prompt).toContain(job!.jobId);
    expect(prompt).toContain(expected);
    if (toolName === workflowName) expect(prompt).toContain("completed");
    expect(prompt).not.toContain("private answer");
    await idle();
    expect(step).toBe(4);
    expect(deliveries).toBe(toolName === name ? 1 : 0);
    expect(fixture.fatalErrors).toEqual([]);
    expect(jobs.hasPendingEvents(nativeSessionId(thread.id))).toBeFalse();
  } finally {
    finish.resolve();
    await fixture.close();
  }
}
