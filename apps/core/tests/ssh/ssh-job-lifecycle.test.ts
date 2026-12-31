import { expect, it } from "bun:test";
import { readFile } from "node:fs/promises";
import path from "node:path";

import { sshExecBash } from "@stanley2058/lilac-execution/ssh/ssh-exec";
import {
  TEST_TIMEOUT_MS,
  useRemoteRunnerHosts,
  writeExecutable,
} from "../../../../packages/execution/tests/ssh/remote-runner-hosts";

const hosts = useRemoteRunnerHosts("launch");

for (const marked of [true, false]) {
  it(
    `${marked ? "retries" : "does not retry"} a runner launch that closes stdin and exits 127 ${marked ? "with" : "without"} the current token`,
    async () => {
      const host = hosts.freshHost();
      const ssh = path.join(hosts.tempDir, "bin", "ssh");
      const original = await readFile(ssh, "utf8");
      const launches = path.join(hosts.tempDir, host + ".launches");
      const counter = path.join(hosts.tempDir, host + ".commands");
      const intercept = `#!/bin/bash
if [[ "$*" == *'exec "$0" serve'* ]]; then
  echo launch >> "${launches}"
  if [[ ! -f "${launches}.failed" ]]; then
    touch "${launches}.failed"
    exec <&-
    echo "lilac-remote-runner-missing:${marked ? "${!#}" : "old-token"}" >&2
    exit 127
  fi
fi
`;
      await writeExecutable(ssh, intercept + original);
      try {
        const result = await sshExecBash({
          host,
          cmd: `echo ran >> "${counter}"; exit 127`,
          maxOutputChars: 100,
        });
        expect(await readFile(launches, "utf8")).toBe("launch\n".repeat(marked ? 2 : 1));
        if (!marked) {
          expect(result.errors?.start).toContain("old-token");
          expect(await Bun.file(counter).exists()).toBeFalse();
          return;
        }
        expect(result.exitCode).toBe(127);
        expect(await readFile(counter, "utf8")).toBe("ran\n");
      } finally {
        await writeExecutable(ssh, original);
      }
    },
    TEST_TIMEOUT_MS,
  );
}
