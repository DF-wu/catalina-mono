import { setTimeout as delay } from "node:timers/promises";
import { z } from "zod";
import type { JobOwner } from "../../../packages/execution/src/jobs/job-domain";
import type { JobInProcessOutput } from "../../../packages/execution/src/jobs/job-service";
import type {
  McpCatalogTool,
  McpConvertedTool,
  McpRegistryApi,
} from "../../../packages/mcp/src/registry-types";
import type { CoreLevel1ToolSpec, CoreToolPlugin } from "../../../apps/core/src/plugins/types";

const id = z
  .string()
  .max(256)
  .regex(/^(?:[A-Za-z0-9_.:-]|%[0-9a-fA-F]{2})+$/);
const receipt = z.strictObject({
  environmentId: id
    .optional()
    .describe("Only for a linked environment. Copy from the launch or send target."),
  threadId: id,
  runId: id.describe("Exact non-null runId from t3_thread_launch or t3_thread_send."),
});
type Receipt = z.infer<typeof receipt>;

const terminal = z.enum(["completed", "failed", "interrupted", "cancelled", "rolled_back"]);
const threadResponse = z.object({
  isError: z.literal(false).optional(),
  structuredContent: z.object({
    thread: z.object({
      threadId: id,
      activeRunId: id.nullable(),
      latestRunId: id.nullable(),
      pendingRequestCount: z.int().nonnegative(),
    }),
  }),
});
const response = z.object({
  isError: z.literal(false).optional(),
  structuredContent: z.object({
    threadId: id,
    runId: id,
    status: terminal.or(z.enum(["queued", "preparing", "starting", "running", "waiting"])),
    timedOut: z.boolean(),
    pendingQuestionRequestIds: z.array(z.string()).optional(),
    resultRun: z.object({ runId: id, status: terminal }).optional(),
  }),
});

function outcome(stdout: string, exitCode = 1): JobInProcessOutput {
  return { stdout, stderr: "", exitCode };
}

function isThreadRun(threadId: string, runId: string) {
  const prefix = `run:thread:${encodeURIComponent(threadId)}:ordinal:`;
  return runId.startsWith(prefix) && /^\d+$/.test(runId.slice(prefix.length));
}

function readWait(value: unknown, target: Receipt) {
  const parsed = response.safeParse(value);
  if (!parsed.success)
    return outcome(
      "T3 wait failed or returned an invalid response. Check the receipt before reattaching.",
    );
  const run = parsed.data.structuredContent;
  if (run.threadId !== target.threadId)
    return outcome("T3 returned a different thread. Verify the original receipt.");
  if (run.runId !== target.runId) {
    if (!isThreadRun(target.threadId, run.runId))
      return outcome("T3 returned a different run. Verify the original receipt.");
    const candidate = { ...target, runId: run.runId };
    return outcome(
      `T3 returned a different run. Check the original message and continuation in T3. Only if verified, attach ${JSON.stringify(candidate)}`,
    );
  }
  if (run.status === "waiting" || run.pendingQuestionRequestIds?.length)
    return outcome("T3 needs attention. Check pending input, then reattach if still active.", 2);
  if (run.timedOut) return null;
  if (!terminal.safeParse(run.status).success)
    return outcome("T3 returned an unsettled run. Check the receipt.");
  if (
    run.resultRun &&
    run.resultRun.runId !== target.runId &&
    !isThreadRun(target.threadId, run.resultRun.runId)
  )
    return outcome("T3 returned an unverified result run. Verify the original receipt.");
  const final = run.resultRun ?? { runId: run.runId, status: run.status };
  return outcome(
    JSON.stringify({ status: run.status, resultRun: final }),
    run.status === "completed" && final.status === "completed" ? 0 : 1,
  );
}

type Execute = NonNullable<McpConvertedTool["execute"]>;

// Core and a bundled plugin have different Panic constructors. Preserve the original host error.
function rethrowPanic(error: unknown) {
  if (error instanceof Error && "_tag" in error && error._tag === "Panic") throw error;
}

async function call(
  execute: Execute,
  input: Record<string, unknown>,
  signal: AbortSignal,
  isCurrent?: () => boolean,
) {
  for (let attempt = 0; ; attempt++) {
    signal.throwIfAborted();
    if (isCurrent && !isCurrent()) return;
    try {
      const value = await execute(input, {
        toolCallId: crypto.randomUUID(),
        messages: [],
        context: {},
        abortSignal: AbortSignal.any([signal, AbortSignal.timeout(45_000)]),
      });
      if (isCurrent && !isCurrent()) return;
      return value;
    } catch (error) {
      rethrowPanic(error);
      if (signal.aborted || attempt > 0) throw error;
      await delay(1_000, undefined, { signal });
    }
  }
}

async function waitForRun(wait: Execute, read: Execute, target: Receipt, signal: AbortSignal) {
  const { environmentId, threadId } = target;
  for (;;) {
    const value = await call(
      wait,
      { ...target, timeoutMs: 30_000, untilDelegatedWorkSettled: true },
      signal,
    );
    const result = readWait(value, target);
    if (result) return result;

    // External MCP waits lack a question cursor. A completed parent can still have a blocked delegate.
    const page = await call(
      read,
      { environmentId, threadId, limit: 1, runLimit: 1, maxCharsPerItem: 1 },
      signal,
    );
    const parsed = threadResponse.safeParse(page);
    if (!parsed.success || parsed.data.structuredContent.thread.threadId !== threadId)
      return outcome("T3 pending input check failed. Verify the thread and receipt.");
    const thread = parsed.data.structuredContent.thread;
    if (
      thread.pendingRequestCount > 0 &&
      (thread.activeRunId ?? thread.latestRunId) === target.runId
    )
      return outcome(
        "T3 reports pending input in the watched thread. Verify the request before responding, then reattach if needed.",
        2,
      );
  }
}

const workflowReceipt = z.strictObject({
  runId: z
    .string()
    .regex(/^[a-f0-9]{32}$/)
    .describe("Exact run.runId from t3_workflow start."),
});
const workflowResponse = z.object({
  isError: z.literal(false).optional(),
  structuredContent: z.object({
    run: z.object({
      runId: workflowReceipt.shape.runId,
      status: z.enum([
        "running",
        "waiting",
        "paused",
        "completed",
        "stopped",
        "skipped",
        "cancelled",
      ]),
      retired: z.boolean(),
      resumesAt: z.iso.datetime().nullable(),
      endedAt: z.iso.datetime().nullable(),
    }),
    steps: z.array(
      z.object({
        kind: z.enum(["step", "wait", "agent", "ask", "sleep", "queue"]),
        status: z.enum(["running", "completed", "failed"]),
      }),
    ),
  }),
});

function readWorkflow(value: unknown, runId: string) {
  const parsed = workflowResponse.safeParse(value);
  const invalid = outcome(
    "Cannot verify T3 workflow state. Check the run in T3 before reattaching.",
  );
  if (!parsed.success) return invalid;
  const { run, steps } = parsed.data.structuredContent;
  if (run.runId !== runId) return invalid;
  const active = run.status === "running" || run.status === "waiting" || run.status === "paused";
  if (active !== (run.endedAt === null) || (run.status !== "paused" && run.resumesAt !== null))
    return invalid;
  if (run.retired) return outcome("T3 workflow definition retired. Check the run in T3.", 2);
  if (run.status === "completed" && steps.some((step) => step.status !== "completed"))
    return invalid;
  if (!active)
    return outcome(
      JSON.stringify({ runId, status: run.status }),
      run.status === "completed" ? 0 : 1,
    );
  if (steps.some((step) => step.kind === "ask" && step.status === "running"))
    return outcome("T3 workflow needs input. Verify the open question in T3.", 2);
  // A failed step can pause the run until T3's scheduled retry.
  if (
    run.status === "paused" &&
    (!run.resumesAt || Date.parse(run.resumesAt) + 60_000 < Date.now())
  )
    return outcome("T3 workflow paused. Check the run and retry schedule in T3.", 2);
  return null;
}

async function waitForWorkflow(
  read: Execute,
  runId: string,
  signal: AbortSignal,
  isCurrent: () => boolean,
) {
  for (let ms = 1_000; ; ms = Math.min(ms * 2, 30_000)) {
    const value = await call(read, { action: "read", runId }, signal, isCurrent);
    const result = readWorkflow(value, runId);
    if (result) return result;
    await delay(ms, undefined, { signal });
  }
}

async function watch(
  registry: McpRegistryApi,
  tools: { wait: McpCatalogTool; read: McpCatalogTool } | { workflow: McpCatalogTool },
  target: Receipt | z.infer<typeof workflowReceipt>,
  signal: AbortSignal,
) {
  const unavailable = outcome(
    "T3 wait unavailable. Check the connection and reattach the same receipt.",
  );
  try {
    const scope = registry.acquireRun?.(crypto.randomUUID());
    if (!scope) return unavailable;
    try {
      if ("workflow" in tools) {
        const read = scope.bindTool(tools.workflow).execute;
        if (!read) return unavailable;
        // The registry can retarget a bound tool on reload. Workflow IDs are server-local.
        return await waitForWorkflow(read, target.runId, signal, () =>
          registry.getTools().includes(tools.workflow),
        );
      }
      if (!("threadId" in target)) return unavailable;
      const wait = scope.bindTool(tools.wait).execute;
      const read = scope.bindTool(tools.read).execute;
      if (!wait || !read) return unavailable;
      return await waitForRun(wait, read, target, signal);
    } finally {
      await scope.release().catch(rethrowPanic);
    }
  } catch (error) {
    rethrowPanic(error);
    return unavailable;
  }
}

type Run = Parameters<CoreLevel1ToolSpec["isEnabled"]>[0];

function ownerFor({
  runProfile,
  subagentDepth,
  requestContext: request,
}: Run): JobOwner | undefined {
  if (
    runProfile !== "primary" ||
    subagentDepth !== 0 ||
    !request?.requestDeliveryId ||
    request.subagentProfile !== "primary" ||
    request.subagentDepth !== 0 ||
    request.safetyMode !== "trusted"
  )
    return;
  const {
    requestClient: platform,
    requestId,
    sessionId,
    currentTurnUserId: userId,
    currentTurnMessageRef: ref,
  } = request;
  if (
    !requestId ||
    !sessionId ||
    !userId ||
    !ref?.messageId ||
    request.requestInitiatorSessionId !== sessionId ||
    request.requestInitiator?.platform !== platform ||
    request.requestInitiator.userId !== userId ||
    ref.platform !== platform
  )
    return;
  if (platform !== "discord" && platform !== "native") return;
  if (
    platform === "native"
      ? !request.serverOwnedRequest || sessionId !== `native:${ref.channelId}`
      : sessionId !== ref.channelId
  )
    return;
  return {
    requestId,
    requestDeliveryId: request.requestDeliveryId,
    sessionId,
    platform,
    userId,
    originMessageId: ref.messageId,
    runProfile,
  };
}

function t3Tools(workflowRun: boolean, registry?: McpRegistryApi) {
  const entries = registry?.getTools().filter((entry) => entry.serverId === "t3code");
  if (workflowRun) {
    const workflow = entries?.find((entry) => entry.rawName === "t3_workflow");
    return workflow ? { workflow } : undefined;
  }
  const wait = entries?.find((entry) => entry.rawName === "t3_thread_wait");
  const read = entries?.find((entry) => entry.rawName === "t3_thread_read");
  return wait && read ? { wait, read } : undefined;
}

function completionTool(name: "attach" | "watch_workflow"): CoreLevel1ToolSpec {
  const workflow = name === "watch_workflow";
  const inputSchema = workflow ? workflowReceipt : receipt;
  return {
    name,
    isEnabled(run) {
      const { jobs, config, mcpRegistry } = run.runtime;
      const disabled = config?.plugins.disabled ?? [];
      return !!(
        ownerFor(run) &&
        jobs &&
        !disabled.includes("builtin-job") &&
        !disabled.includes("builtin-local-tools") &&
        mcpRegistry?.acquireRun &&
        t3Tools(workflow, mcpRegistry)
      );
    },
    createTool(run) {
      const { jobs, mcpRegistry } = run.runtime;
      return {
        description: workflow
          ? "Watch one existing local T3 workflow by run.runId. Await job keeps this request open. Yield without polling. On job_event verify the run or question in T3. Stop only detaches. Reattach a lost watch without restarting work."
          : "Attach once per T3 run after launch or send. A new call starts a new watch through delegated completion. Returns a service job. End the request without polling. On job_event verify the result with t3_thread_read. If lost, reattach the same receipt, never relaunch. Job stop only detaches.",
        inputSchema,
        async execute(
          input: unknown,
          options: { toolCallId: string; context: unknown; abortSignal?: AbortSignal },
        ) {
          const owner = ownerFor(run);
          const tools = t3Tools(workflow, mcpRegistry);
          if (
            !owner ||
            !jobs ||
            !mcpRegistry ||
            !tools ||
            !run.getLevel1ToolSpecs().has("job") ||
            options.context !== run.requestContext ||
            !options.toolCallId ||
            options.abortSignal?.aborted
          )
            throw new Error(
              "T3 completion requires a trusted primary request with jobs and T3 available.",
            );
          const parsed = inputSchema.safeParse(input);
          if (!parsed.success)
            throw new Error(
              workflow
                ? "Copy only run.runId from t3_workflow."
                : "Copy only the threadId, runId and optional environmentId from T3.",
            );
          const target = parsed.data;
          const label = `T3 ${name} (if lost, reattach without relaunching) ${JSON.stringify(target)}`;
          const started = await jobs.start({
            owner,
            toolCallId: options.toolCallId,
            mode: workflow ? "await" : "service",
            timeoutMs: workflow ? 4 * 60 * 60 * 1000 : undefined,
            label,
            launch: {
              kind: "in-process",
              cwd: run.cwd,
              redactedCommand: workflow ? "t3_workflow read" : "t3_thread_wait",
              run: (signal) => watch(mcpRegistry, tools, target, signal),
            },
          });
          if (started.isErr())
            throw new Error("T3 watch could not start. Check job capacity before reattaching.");
          const job = started.value;
          if (
            job.label !== label ||
            job.sessionId !== owner.sessionId ||
            job.userId !== owner.userId ||
            job.originMessageId !== owner.originMessageId ||
            job.requestDeliveryId !== owner.requestDeliveryId
          )
            throw new Error("Job replay does not match this T3 receipt or origin.");
          return { jobId: job.jobId, status: job.status };
        },
      };
    },
  };
}

export default {
  meta: { id: "t3-completion", name: "T3 completion" },
  create: () => ({ level1: [completionTool("attach"), completionTool("watch_workflow")] }),
} satisfies CoreToolPlugin;
