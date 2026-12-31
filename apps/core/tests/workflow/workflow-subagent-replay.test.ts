import { it, expect } from "bun:test";
import { join } from "node:path";
import { TEST_REDIS_URL } from "@stanley2058/lilac-event-bus/tests/helpers/test-redis";
import {
  createRealCoreBusFixture,
  withBusDeadline,
} from "../../../../packages/request-delivery/tests/helpers/real-core-bus";

for (const [cut, name] of [
  ["before", "creates the missed follow-up after a crash before its commit"],
  ["after", "reuses the committed follow-up across two restarts"],
  ["init-failure", "reuses the committed follow-up when the next child initialization fails"],
  ["finalizing", "keeps a committed follow-up out of its still-finalizing target on restart"],
  ["active", "reapplies the steer to its active target when there is no follow-up receipt"],
  ["cancel", "respects an interrupted workflow without a request terminal receipt"],
  ["cancel-resolved", "respects interruption after a resolved receipt before engine adoption"],
  ["cancel-failed", "respects interruption after a failed receipt before engine adoption"],
  ["cancel-operation-succeeded", "respects run cancellation after the agent operation succeeds"],
  ["cancel-operation-failed", "respects run cancellation after the agent operation fails"],
  ["live-cancel-resolved", "cancels delayed admission before result adoption"],
  ["live-cancel-operation-succeeded", "cancels delayed admission during result publication"],
  [
    "prepared-cancel-resolved",
    "cancels redelivery after a crash before admission and result adoption",
  ],
  [
    "prepared-cancel-operation-succeeded",
    "cancels redelivery after a crash before admission during result publication",
  ],
  ["race-cancel-resolved", "cancels dispatch interrupted during follow-up preparation"],
  ["cancel-committed", "preserves a follow-up committed before interruption of its target"],
  ["retry", "leaves a missed steer accepted through transient read and capacity failures"],
  ["unconsumed", "recovers an unconsumed steer after follow-up dispatch failed during cleanup"],
  ["notify", "records a committed follow-up even if its creation notification fails"],
  ["repeat", "delivers two identical intentional sends to separate follow-ups"],
] as const) {
  it(
    name,
    async () => {
      const f = await createRealCoreBusFixture();
      async function run(phase: string, expected: number) {
        const child = Bun.spawn(
          [
            process.execPath,
            join(import.meta.dir, "subagent-replay-process.ts"),
            phase,
            cut,
            f.keyPrefix,
          ],
          {
            env: { ...process.env, DATA_DIR: f.directory, REDIS_URL: TEST_REDIS_URL },
            stdout: "pipe",
            stderr: "pipe",
          },
        );
        const out = new Response(child.stdout).text();
        const err = new Response(child.stderr).text();
        try {
          const code = await withBusDeadline(child.exited, phase, 15000);
          expect(code, (await err) + (await out)).toBe(expected);
        } finally {
          if (child.exitCode === null) child.kill("SIGKILL");
          await child.exited;
        }
      }
      try {
        if (cut === "repeat" || cut.startsWith("live-") || cut.startsWith("race-"))
          return await run("start", 0);
        await run("start", 77);
        if (cut === "after") await run("interrupt", 78);
        if (cut === "cancel-operation-succeeded") await run("run-lookup", 79);
        if (cut === "retry") {
          await run("lookup", 79);
          await run("capacity", 79);
        }
        await run("recover", 0);
      } finally {
        await f.close();
      }
    },
    40000,
  );
}
