import { afterEach, describe, expect, it, mock, spyOn } from "bun:test";
import { Panic, Result } from "better-result";

import * as deployment from "../../../../packages/execution/src/ssh/remote-runner-deploy";
import * as command from "../../../../packages/execution/src/ssh/ssh-command";
import * as config from "../../../../packages/execution/src/ssh/ssh-config";
import { sshCallRunner, sshExecBash } from "../../../../packages/execution/src/ssh/ssh-exec";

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

function fakeChild(stderr: string, exited = Promise.resolve(127)) {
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
    exited,
  } as unknown as ReturnType<typeof Bun.spawn>;
  return { child, stdin };
}

describe("SSH job lifecycle", () => {
  for (const boundary of ["arguments", "spawn"] as const) {
    for (const reason of ["abort", "deadline"] as const) {
      it(`does not send a write after ${reason} during ${boundary}`, async () => {
        const args = configureRunner();
        const controller = new AbortController();
        const clock = spyOn(Date, "now").mockReturnValue(1000);
        const stop = () => {
          if (reason === "abort") return controller.abort();
          clock.mockReturnValue(1500);
        };
        const { child, stdin } = fakeChild("", Promise.resolve(0));
        args.mockImplementation(async () => {
          if (boundary === "arguments") stop();
          return ["host", "runner"];
        });
        const spawn = spyOn(Bun, "spawn").mockImplementation(() => {
          if (boundary === "spawn") stop();
          return child;
        });
        const outcome = await sshCallRunner({
          host: "host",
          request: { op: "write_text", path: "/target", content: "fixture", createParents: false },
          timeoutMs: 500,
          signal: controller.signal,
          maxOutputChars: 100,
        });
        expect(outcome).toMatchObject({
          kind: "completed",
          result: { aborted: reason === "abort", timedOut: reason === "deadline" },
        });
        expect(stdin.write).not.toHaveBeenCalled();
        expect(spawn).toHaveBeenCalledTimes(boundary === "arguments" ? 0 : 1);
        expect(stdin.end).toHaveBeenCalledTimes(boundary === "arguments" ? 0 : 1);
      });
    }
  }

  for (const operation of ["write", "flush"] as const) {
    it(`closes stdin and fails a zero exit when ${operation} rejects`, async () => {
      configureRunner();
      const exit = Promise.withResolvers<number>();
      const { child, stdin } = fakeChild("", exit.promise);
      spyOn(Bun, "spawn").mockImplementation(() => child);
      stdin[operation].mockImplementation(() => handledRejection(new Error("broken pipe")));
      stdin.end.mockImplementation(() => {
        exit.resolve(0);
        return 0;
      });
      const result = await sshExecBash({ host: "host", cmd: "true", maxOutputChars: 100 });
      expect(result).toMatchObject({
        exitCode: -1,
        aborted: false,
        timedOut: false,
        errors: { exitRead: "Failed to send the remote command" },
      });
      expect(stdin.end).toHaveBeenCalledTimes(1);
      expect(Bun.spawn).toHaveBeenCalledTimes(1);
    });
  }

  it("does not wait for an unfinished write after client exit or report it as sent", async () => {
    configureRunner();
    const { child, stdin } = fakeChild("", Promise.resolve(0));
    spyOn(Bun, "spawn").mockImplementation(() => child);
    const pending = Promise.withResolvers<number>();
    stdin.write.mockReturnValue(pending.promise);
    const result = await sshExecBash({ host: "host", cmd: "true", maxOutputChars: 100 });
    pending.reject(new Error("broken pipe"));
    expect(result.exitCode).toBe(-1);
    expect(result.errors?.exitRead).toContain("before the request was sent");
    expect(stdin.end).toHaveBeenCalledTimes(1);
  });

  it("closes stdin when sending panics and preserves the Panic", async () => {
    configureRunner();
    const { child, stdin } = fakeChild("", Promise.resolve(0));
    spyOn(Bun, "spawn").mockImplementation(() => child);
    const panic = new Panic({ message: "stdin invariant" });
    stdin.write.mockImplementation(() => Promise.reject(panic));
    await expect(sshExecBash({ host: "host", cmd: "true", maxOutputChars: 100 })).rejects.toBe(
      panic,
    );
    expect(stdin.end).toHaveBeenCalledTimes(1);
  });

  it("observes a rejected post-exit close without replaying a delivered command", async () => {
    configureRunner();
    const { child, stdin } = fakeChild("", Promise.resolve(0));
    spyOn(Bun, "spawn").mockImplementation(() => child);
    stdin.end.mockImplementation(() => Promise.reject(new Error("broken pipe")));
    const result = await sshExecBash({ host: "host", cmd: "true", maxOutputChars: 100 });
    expect(result.exitCode).toBe(0);
    expect(stdin.end).toHaveBeenCalledTimes(1);
    expect(Bun.spawn).toHaveBeenCalledTimes(1);
  });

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
