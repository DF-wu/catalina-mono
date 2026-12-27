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
        if (cut === "repeat") return await run("start", 0);
        await run("start", 77);
        if (cut === "after") await run("interrupt", 78);
        await run("recover", 0);
      } finally {
        await f.close();
      }
    },
    40000,
  );
}
