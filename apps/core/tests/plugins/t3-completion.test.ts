import { afterEach, beforeEach, expect, it } from "bun:test";
import { mkdtemp, rm, copyFile, mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { asSchema } from "ai";
import { Result } from "better-result";
import { parseCoreConfigV1ToUniversal } from "@stanley2058/lilac-utils";
import { JobService, type JobWakePort } from "../../src/jobs/job-service";
import { SqliteJobStore } from "../../src/jobs/job-store";
import { buildJobEventMessage } from "../../src/jobs/job-events";
import { McpRegistry } from "../../src/mcp/registry";
import {
  createCoreToolPluginManager,
  type BuildLevel1ToolsetParams,
} from "../../src/plugins/manager";
import {
  configSnapshot,
  httpDefinition,
  mcpConfig,
  mcpToolDefinition,
} from "../mcp/fixtures/registry-fixture";

const receipt = { environmentId: "linked-machine", threadId: "thread-1", runId: "run-1" };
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
let dir: string;
let store: SqliteJobStore;
let jobs: JobService;
let registry: McpRegistry;
let manager: ReturnType<typeof createCoreToolPluginManager>;
let calls: unknown[];
let wait: (signal: AbortSignal) => Promise<object>;
let wake: PromiseWithResolvers<Wake>;

function openJobs() {
  store = new SqliteJobStore({ dbPath: path.join(dir, "jobs.db") });
  jobs = new JobService({ store, logDir: path.join(dir, "logs") });
  jobs.reconcileAfterRestart();
  wake = Promise.withResolvers<Wake>();
  jobs.startWakes({
    isSessionBusy: () => false,
    port: {
      deliver: async (input) => {
        wake.resolve(input);
        return Result.ok("accepted" as const);
      },
    },
  });
  manager = createCoreToolPluginManager({
    dataDir: dir,
    runtime: { config, jobs, mcpRegistry: registry },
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
      tools: ["t3_thread_launch", "t3_thread_wait"].map((name) => mcpToolDefinition(name)),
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
  return reply(await wait(request.signal));
}

beforeEach(async () => {
  dir = await mkdtemp(path.join(tmpdir(), "t3-completion-"));
  calls = [];
  serverId = "t3-code";
  wait = async () => ({ content: [], structuredContent: completed });
  registry = new McpRegistry({
    configPath: path.join(dir, "mcp-config.yaml"),
    reportFatalError: (error) => {
      throw error;
    },
    dependencies: {
      readConfig: async () => configSnapshot(mcpConfig([httpDefinition(serverId)])),
      createTransport: () => ({
        type: "http",
        url: "https://example.invalid/mcp",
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
  const launch = tools.tools["mcp_t3_code_t3_thread_launch"]!;
  await launch.execute!(
    { projectId: "project", message: "test", notifyOnCompletion: true },
    { messages: [], toolCallId: "launch", context: native },
  );
  await tools.release();
  await jobs.onRunSettled({ ...native, isPrimary: true });
  expect(calls).toHaveLength(1);
  expect(jobs.list(native.sessionId)).toEqual(Result.ok([]));
  expect(jobs.hasPendingEvents(native.sessionId)).toBeFalse();
});

const name = "plugin_t3_completion_attach";
const source = path.resolve(import.meta.dir, "../../../../examples/plugins/t3-completion");

async function install() {
  const outdir = path.join(dir, "plugins", "t3-completion");
  await mkdir(outdir, { recursive: true });
  await copyFile(path.join(source, "package.json"), path.join(outdir, "package.json"));
  const built = await Bun.build({
    entrypoints: [path.join(source, "index.ts")],
    target: "bun",
    outdir,
  });
  if (!built.success) throw new AggregateError(built.logs);
}

async function client(context: Context = native) {
  const tools = await build(context);
  const tool = tools.tools[name];
  if (!tool?.execute) throw new Error("T3 attach missing");
  expect(await asSchema(tool.inputSchema).jsonSchema).toMatchObject({
    required: ["threadId", "runId"],
    additionalProperties: false,
  });
  return {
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
          resultRun: { runId: "answer", status: "completed" },
          output: "private output",
        },
      };
    };
    const { attach, settle } = await client(context);
    const first = await attach(receipt, "first");
    await started.promise;
    expect(await attach()).toEqual(first);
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
    expect(calls).toMatchObject([expected, expected]);
    const [event] = await jobs.pendingEvents(context.sessionId);
    expect(event!.outputTail).toContain("answer");
    const message = JSON.stringify(buildJobEventMessage(event!));
    expect(message).not.toContain("worker prose");
    expect(message).not.toContain("private output");
    expect(await jobs.pendingEvents("other")).toEqual([]);
  });
}

it("does not allow borrowed authority, unsupported requests, restricted profiles or caller-selected owners", async () => {
  await install();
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
    [{ ...completed, resultRun: { runId: "answer", status: "cancelled" } }, 1, "cancelled"],
    [{ ...completed, runId: "wrong" }, 1, "different"],
    [{ ...completed, threadId: "wrong" }, 1, "different"],
    [{ ...completed, timedOut: "private" }, 1, "invalid"],
    [null, 1, "failed"],
  ] as const) {
    wait = async () => ({
      content: [{ type: "text", text: "private" }],
      isError: result === null,
      structuredContent: result ?? completed,
    });
    const done = Promise.withResolvers<void>();
    const unsubscribe = jobs.subscribe(() => {
      if (jobs.hasPendingEvents(native.sessionId)) done.resolve();
    });
    const { jobId } = await attach({ threadId: receipt.threadId, runId: receipt.runId });
    await done.promise;
    unsubscribe();
    const [event] = await jobs.pendingEvents(native.sessionId);
    expect(event!.job.jobId).toBe(jobId);
    expect(event!.job.exitCode).toBe(code);
    expect(event!.outputTail).toContain(text);
    expect(event!.outputTail).not.toContain("private");
    jobs.acknowledgeEvents([jobId]);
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
  const target = { ...receipt, runId: "follow-up" };
  wait = async () => {
    if (calls.length === 1) throw new Error("disconnected");
    return { content: [], structuredContent: { ...completed, runId: target.runId } };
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
  const [event] = await jobs.pendingEvents(native.sessionId);
  expect(event!.outputTail).toContain("unavailable");
  expect(event!.outputTail).not.toContain("private");
});
