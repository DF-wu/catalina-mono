import { setTimeout as delay } from "node:timers/promises";
import { z } from "zod";
import type { JobOwner } from "../../../apps/core/src/jobs/job-domain";
import type { JobInProcessOutput } from "../../../apps/core/src/jobs/job-service";
import type {
  McpCatalogTool,
  McpConvertedTool,
  McpRegistryApi,
} from "../../../apps/core/src/mcp/registry-types";
import type { CoreLevel1ToolSpec, CoreToolPlugin } from "../../../apps/core/src/plugins/types";

const id = z
  .string()
  .max(256)
  .regex(/^[A-Za-z0-9_.:-]+$/);
const receipt = z.strictObject({
  environmentId: id
    .optional()
    .describe("Only for a linked environment. Copy from the launch or send target."),
  threadId: id,
  runId: id.describe("Exact non-null runId from t3_thread_launch or t3_thread_send."),
});
type Receipt = z.infer<typeof receipt>;

const terminal = z.enum(["completed", "failed", "interrupted", "cancelled", "rolled_back"]);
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

function readWait(value: unknown, target: Receipt) {
  const parsed = response.safeParse(value);
  if (!parsed.success)
    return outcome(
      "T3 wait failed or returned an invalid response. Check the receipt before reattaching.",
    );
  const run = parsed.data.structuredContent;
  if (run.threadId !== target.threadId || run.runId !== target.runId)
    return outcome("T3 returned a different thread or run. Verify the original receipt.");
  if (run.status === "waiting" || run.pendingQuestionRequestIds?.length)
    return outcome("T3 needs attention. Check pending input, then reattach if still active.", 2);
  if (run.timedOut) return null;
  if (!terminal.safeParse(run.status).success)
    return outcome("T3 returned an unsettled run. Check the receipt.");
  const final = run.resultRun ?? { runId: run.runId, status: run.status };
  return outcome(
    JSON.stringify({ status: run.status, resultRun: final }),
    run.status === "completed" && final.status === "completed" ? 0 : 1,
  );
}

async function waitForRun(
  execute: NonNullable<McpConvertedTool["execute"]>,
  target: Receipt,
  signal: AbortSignal,
) {
  let retry = true;
  for (;;) {
    signal.throwIfAborted();
    const abortSignal = AbortSignal.any([signal, AbortSignal.timeout(45_000)]);
    let value: unknown;
    try {
      value = await execute(
        { ...target, timeoutMs: 30_000, untilDelegatedWorkSettled: true },
        { toolCallId: crypto.randomUUID(), messages: [], context: {}, abortSignal },
      );
    } catch (error) {
      if (signal.aborted || !retry) throw error;
      retry = false;
      await delay(1_000, undefined, { signal });
      continue;
    }
    const result = readWait(value, target);
    if (result) return result;
    retry = true;
  }
}

async function watch(
  registry: McpRegistryApi,
  entry: McpCatalogTool,
  target: Receipt,
  signal: AbortSignal,
) {
  const unavailable = outcome(
    "T3 wait unavailable. Check the connection and reattach the same receipt.",
  );
  try {
    const scope = registry.acquireRun?.(crypto.randomUUID());
    if (!scope) return unavailable;
    try {
      const execute = scope.bindTool(entry).execute;
      if (!execute) return unavailable;
      return await waitForRun(execute, target, signal);
    } finally {
      await scope.release();
    }
  } catch {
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

function waitTool(registry?: McpRegistryApi) {
  return registry
    ?.getTools()
    .find((entry) => entry.serverId === "t3-code" && entry.rawName === "t3_thread_wait");
}

const attach: CoreLevel1ToolSpec = {
  name: "attach",
  isEnabled(run) {
    const { jobs, config, mcpRegistry } = run.runtime;
    const disabled = config?.plugins.disabled ?? [];
    return !!(
      ownerFor(run) &&
      jobs &&
      !disabled.includes("builtin-job") &&
      !disabled.includes("builtin-local-tools") &&
      mcpRegistry?.acquireRun &&
      waitTool(mcpRegistry)
    );
  },
  createTool(run) {
    const { jobs, mcpRegistry } = run.runtime;
    return {
      description:
        "After each T3 launch or send, watch its exact run through delegated completion. Returns a service job. End the request without polling. On job_event verify the result with t3_thread_read. If lost, reattach the same receipt, never relaunch. Job stop only detaches.",
      inputSchema: receipt,
      async execute(
        input: unknown,
        options: { toolCallId: string; context: unknown; abortSignal?: AbortSignal },
      ) {
        const owner = ownerFor(run);
        const entry = waitTool(mcpRegistry);
        if (
          !owner ||
          !jobs ||
          !mcpRegistry ||
          !entry ||
          !run.getLevel1ToolSpecs().has("job") ||
          options.context !== run.requestContext ||
          !options.toolCallId ||
          options.abortSignal?.aborted
        )
          throw new Error(
            "T3 attach requires a trusted primary request with service jobs and T3 available.",
          );
        const parsed = receipt.safeParse(input);
        if (!parsed.success)
          throw new Error("Copy only the threadId, runId and optional environmentId from T3.");
        const target = parsed.data;
        const label = `T3 attach (if lost, reattach without relaunching) ${JSON.stringify(target)}`;
        const listed = jobs.list(owner.sessionId);
        if (listed.isErr()) throw new Error("Cannot check active T3 jobs.");
        const active = listed.value.find(
          (job) =>
            job.command === "t3_thread_wait" &&
            job.label === label &&
            job.userId === owner.userId &&
            (job.status === "starting" || job.status === "running"),
        );
        if (active) return { jobId: active.jobId, status: active.status };
        const started = await jobs.start({
          owner,
          toolCallId: options.toolCallId,
          mode: "service",
          label,
          launch: {
            kind: "in-process",
            cwd: run.cwd,
            redactedCommand: "t3_thread_wait",
            run: (signal) => watch(mcpRegistry, entry, target, signal),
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

export default {
  meta: { id: "t3-completion", name: "T3 completion" },
  create: () => ({ level1: [attach] }),
} satisfies CoreToolPlugin;
