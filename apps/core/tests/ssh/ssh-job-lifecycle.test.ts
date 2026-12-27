import { afterEach, describe, expect, it, mock, spyOn } from "bun:test";
import { Result } from "better-result";

import * as deployment from "../../../../packages/execution/src/ssh/remote-runner-deploy";
import * as command from "../../../../packages/execution/src/ssh/ssh-command";
import * as config from "../../../../packages/execution/src/ssh/ssh-config";
import { sshExecBash } from "../../../../packages/execution/src/ssh/ssh-exec";

afterEach(() => mock.restore());

function configureRunner() {
  spyOn(config, "requireConfiguredSshHost").mockResolvedValue(undefined);
  spyOn(config, "requireConfiguredSshHostResult").mockResolvedValue(Result.ok(undefined));
  spyOn(deployment, "resolveRemoteRunner").mockResolvedValue(
    Result.ok({ kind: "runner", target: "x86_64-unknown-linux-musl", command: ["runner"] }),
  );
  return spyOn(command, "buildSshArgs").mockResolvedValue(["host", "runner"]);
}

function closedOutput(text = "") {
  return new ReadableStream<Uint8Array>({
    start(controller) {
      if (text) controller.enqueue(Buffer.from(text));
      controller.close();
    },
  });
}

function handledRejection(error: Error) {
  const promise = Promise.reject(error);
  // The assertion must detect a lost rejection without making the test runner own it.
  void promise.catch(() => undefined);
  return promise;
}

function fakeChild(stderr: string) {
  const stdin = {
    write: mock((): number | Promise<number> => 1),
    flush: mock((): number | Promise<number> => 1),
    end: mock((): number | Promise<number> => 0),
  };
  const child = {
    pid: 0,
    stdin,
    stdout: closedOutput(),
    stderr: closedOutput(stderr),
    exited: Promise.resolve(127),
  } as unknown as ReturnType<typeof Bun.spawn>;
  return { child, stdin };
}

describe("SSH job lifecycle", () => {
  for (const operation of ["write", "flush", "end"] as const) {
    for (const marked of [true, false]) {
      it(`${marked ? "retries" : "does not retry"} exit 127 ${marked ? "with" : "without"} the per-call marker when stdin ${operation} fails`, async () => {
        configureRunner();
        const token = "11111111-1111-4111-8111-111111111111";
        spyOn(crypto, "randomUUID").mockReturnValue(token);
        const invalidated = spyOn(deployment, "invalidateRemoteRunner").mockImplementation(
          () => {},
        );
        const { child, stdin } = fakeChild(
          marked
            ? `${deployment.REMOTE_RUNNER_MISSING_MARKER}:${token}\n`
            : "ordinary command failure",
        );
        stdin[operation].mockImplementation(() => handledRejection(new Error("broken pipe")));
        const nextStdin = { write: mock(() => 1), flush: mock(() => 1), end: mock(() => 0) };
        const nextChild = {
          ...child,
          stdin: nextStdin,
          stderr: closedOutput(),
          exited: Promise.resolve(0),
        } as unknown as ReturnType<typeof Bun.spawn>;
        spyOn(Bun, "spawn")
          .mockImplementationOnce(() => child)
          .mockImplementation(() => nextChild);
        const result = await sshExecBash({ host: "host", cmd: "true", maxOutputChars: 100 });
        expect(result.exitCode).toBe(marked ? 0 : 127);
        expect(invalidated).toHaveBeenCalledTimes(marked ? 1 : 0);
        expect(Bun.spawn).toHaveBeenCalledTimes(marked ? 2 : 1);
      });
    }
  }
});
