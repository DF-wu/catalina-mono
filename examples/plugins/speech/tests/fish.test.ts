import { expect, spyOn, test } from "bun:test";
import { mkdir, mkdtempDisposable, readFile, readdir, writeFile } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { speechConfigSchema } from "../src/provider";
import { installPlugin, wave } from "./fixture";
import { call, startSpeechServer } from "./tool-server.fixture";

test("an authorized primary request can use configured Fish with both confirmations", async () => {
  await using directory = await mkdtempDisposable(join(tmpdir(), "speech-fish-test-"));
  const cwd = join(directory.path, "workspace");
  await mkdir(cwd);
  await installPlugin(directory.path);
  const service = { provider: "fish", model: "s3-pro-free", voice: "natsume" } as const;
  const { manager, server, trusted, restricted } = await startSpeechServer(directory.path, cwd, {
    tts: service,
  });
  await using _core = { [Symbol.asyncDispose]: () => server.stop() };
  const text = "  Quoted 'text'; $(example)\nSecond line\t ";
  const input = {
    input: text,
    response_format: "wav",
    authorize_external: true,
    confirm_free_terms: true,
  } as const;
  const synthesize = (args: Record<string, unknown>, headers = trusted) =>
    call(server, "speech.synthesize", args, headers);
  const spawn = Bun.spawn.bind(Bun);
  const desiredScript = join(homedir(), ".agents/skills/fish-audio-free-api/scripts/speak.py");
  const script = join(directory.path, "mock.py");
  const fixture = `
import base64, os, resource, sys

def main():
    assert os.environ["FISH_API_KEY"] == "fixture-fish"
    assert resource.getrlimit(resource.RLIMIT_FSIZE)[0] == 25 * 1024 * 1024
    assert sys.argv[1:-1] == ["--voice", "natsume", "--text-file", "-", "--send", "--confirm-free-terms", "--output"]
    assert sys.stdin.read() == ${JSON.stringify(text)}
    with open(sys.argv[-1], "xb") as output:
        output.write(base64.b64decode("${wave.toString("base64")}"))
`;
  await writeFile(script, 'MODEL = "s3-pro"\n' + fixture);
  using intercept = spyOn(Bun, "spawn").mockImplementation((cmd, opts?) => {
    if (!Array.isArray(cmd) || cmd[4] !== desiredScript) throw new Error("Unexpected executable");
    return Reflect.apply(spawn, Bun, [[...cmd.slice(0, 4), script, ...cmd.slice(5)], opts]);
  });
  const oldKey = process.env.FISH_API_KEY;
  process.env.FISH_API_KEY = "fixture-fish";
  using _env = {
    [Symbol.dispose]: () => {
      if (oldKey === undefined) delete process.env.FISH_API_KEY;
      else process.env.FISH_API_KEY = oldKey;
    },
  };
  expect(speechConfigSchema.safeParse({ tts: service }).success).toBe(true);
  expect(speechConfigSchema.safeParse({ tts: { ...service, model: "s3-pro" } }).success).toBe(
    false,
  );
  expect(speechConfigSchema.safeParse({ tts: { ...service, executable: "python" } }).success).toBe(
    false,
  );
  expect(await synthesize(input, restricted)).toMatchObject({
    status: "error",
    error: { code: "restricted_mode_denied" },
  });
  expect(
    await synthesize(input, { ...trusted, "x-lilac-control-capability": "invalid" }),
  ).toMatchObject({
    status: "error",
    error: { code: "authentication_failed" },
  });
  const tool = manager.getLevel2Items()[0]!;
  const context = { cwd, safetyMode: "trusted", serverOwnedRequest: true } as const;
  for (const caller of [
    {
      ...context,
      serverOwnedRequest: false,
      controlPolicy: { kind: "primary", allowedCallables: null },
    },
    { ...context, controlPolicy: { kind: "heartbeat", allowedCallables: ["speech.synthesize"] } },
    {
      ...context,
      controlPolicy: { kind: "primary", allowedCallables: null },
      subagentProfile: "full",
    },
  ] as const) {
    expect(await tool.call("speech.synthesize", input, { context: caller })).toMatchObject({
      status: "error",
      error: { code: "speech_fish_authorization" },
    });
  }
  for (const denied of [{ authorize_external: false }, { confirm_free_terms: false }]) {
    expect(await synthesize({ ...input, ...denied })).toMatchObject({
      status: "error",
      error: { kind: "denied" },
    });
  }
  for (const invalid of [
    { response_format: undefined },
    { model: "s3-pro" },
    { voice: { id: "voice_other" } },
    { instructions: "Speak softly" },
    { speed: 1 },
    { stream_format: "sse" },
    { operator: true },
  ]) {
    expect(await synthesize({ ...input, ...invalid })).toMatchObject({
      status: "error",
      error: { kind: "usage" },
    });
  }
  expect(intercept).not.toHaveBeenCalled();
  expect(await readdir(cwd)).toEqual([]);
  const wrongHelper = await synthesize(input);
  expect(wrongHelper).toMatchObject({ status: "error", error: { code: "speech_fish_failed" } });
  expect(await readdir(cwd)).toEqual([]);
  const freeHelper = 'MODEL = "s3-pro-free"\n' + fixture;
  await writeFile(script, freeHelper + "    return 1\n");
  expect(await synthesize(input)).toMatchObject({
    status: "error",
    error: { code: "speech_fish_failed" },
  });
  expect(await readdir(cwd)).toEqual([]);
  await writeFile(script, freeHelper);
  const spoken = await synthesize(input);
  expect(spoken).toMatchObject({ status: "ok", value: { mimeType: "audio/wav" } });
  expect(await readFile(spoken.value.path)).toEqual(wave);
  expect(intercept).toHaveBeenCalledTimes(3);
});
