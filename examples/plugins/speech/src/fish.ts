import { mkdtempDisposable } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import type { ServerToolFailure, ServerToolResult } from "@stanley2058/lilac-plugin-runtime";
import { Result } from "better-result";
import {
  type fishVoices,
  maxSpeechBytes,
  type SpeechResponse,
  speechTimeoutMs,
  transportFailure,
} from "./provider";
import type { z } from "zod";

const fishFailed: ServerToolFailure = {
  kind: "unavailable",
  code: "speech_fish_failed",
  message: "Fish synthesis failed. Check the operator script, service environment and free terms.",
  retryable: false,
};

export async function requestFishSpeech(
  input: string,
  voice: z.infer<typeof fishVoices>,
  caller?: AbortSignal,
): Promise<ServerToolResult<SpeechResponse>> {
  const deadline = AbortSignal.timeout(speechTimeoutMs);
  const signal = caller ? AbortSignal.any([caller, deadline]) : deadline;
  if (signal.aborted) return Result.err(transportFailure(caller, deadline));
  const key = process.env.FISH_API_KEY;
  if (!key) return Result.err(fishFailed);
  const result = await Result.tryPromise({
    try: async (): Promise<SpeechResponse | undefined> => {
      await using directory = await mkdtempDisposable(join(tmpdir(), "speech-fish-"));
      const output = join(directory.path, "speech.wav");
      const script = join(homedir(), ".agents/skills/fish-audio-free-api/scripts/speak.py");
      // Limit the helper's temporary WAV on disk, before it can publish or return it.
      const run = [
        "import resource, runpy, sys",
        `resource.setrlimit(resource.RLIMIT_FSIZE, (${maxSpeechBytes}, ${maxSpeechBytes}))`,
        "sys.argv = sys.argv[1:]",
        "script = runpy.run_path(sys.argv[0])",
        'if script.get("MODEL") != "s3-pro-free": sys.exit(1)',
        'sys.exit(script["main"]())',
      ].join("\n");
      const child = Bun.spawn(
        [
          "/usr/bin/python3",
          "-I",
          "-c",
          run,
          script,
          "--voice",
          voice,
          "--text-file",
          "-",
          "--send",
          "--confirm-free-terms",
          "--output",
          output,
        ],
        {
          cwd: directory.path,
          env: { FISH_API_KEY: key },
          stdin: new Blob([input]),
          stdout: "ignore",
          stderr: "ignore",
          signal,
          killSignal: "SIGKILL",
        },
      );
      if ((await child.exited) !== 0 || signal.aborted) return undefined;
      const file = Bun.file(output);
      const size = (await file.stat()).size;
      if (size < 1 || size > maxSpeechBytes) return undefined;
      return { bytes: await file.bytes(), contentType: "audio/wav" };
    },
    catch: () => fishFailed,
  });
  if (signal.aborted) return Result.err(transportFailure(caller, deadline));
  return result.andThen((response) => (response ? Result.ok(response) : Result.err(fishFailed)));
}
