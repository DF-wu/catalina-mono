import { expect, spyOn, test } from "bun:test";
import { mkdtempDisposable, readFile, readdir, writeFile } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { synthesize } from "../src/operations";
import { speechConfigSchema } from "../src/provider";
import { wave } from "./fixture";

test("Fish requires an operator, both confirmations, an explicit WAV and the free model", async () => {
  await using directory = await mkdtempDisposable(join(tmpdir(), "speech-fish-test-"));
  const service = { provider: "fish", model: "s3-pro-free", voice: "natsume" } as const;
  const text = "Quoted 'text'; $(example)\nSecond line";
  const input = {
    input: text,
    response_format: "wav",
    authorize_external: true,
    confirm_free_terms: true,
  } as const;
  const options = {
    context: { operator: true, safetyMode: "trusted", cwd: directory.path },
  } as const;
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
  const withoutOperator = { context: { ...options.context, operator: false } };
  expect(
    (await synthesize(input, service, withoutOperator)).match({
      ok: () => undefined,
      err: (error) => error.kind,
    }),
  ).toBe("denied");
  for (const denied of [{ authorize_external: false }, { confirm_free_terms: false }]) {
    expect(
      (await synthesize({ ...input, ...denied }, service, options)).match({
        ok: () => undefined,
        err: (error) => error.kind,
      }),
    ).toBe("denied");
  }
  expect(
    (await synthesize({ ...input, response_format: undefined }, service, options)).match({
      ok: () => undefined,
      err: (error) => error.kind,
    }),
  ).toBe("usage");
  expect(
    (await synthesize({ ...input, model: "s3-pro" }, service, options)).match({
      ok: () => undefined,
      err: (error) => error.kind,
    }),
  ).toBe("usage");
  expect(intercept).not.toHaveBeenCalled();
  expect(await readdir(directory.path)).toEqual(["mock.py"]);
  const wrongHelper = await synthesize(input, service, options);
  expect(wrongHelper).toMatchObject({ status: "error", error: { code: "speech_fish_failed" } });
  expect(await readdir(directory.path)).toEqual(["mock.py"]);
  await writeFile(script, 'MODEL = "s3-pro-free"\n' + fixture);
  const spoken = (await synthesize(input, service, options)).unwrap();
  expect(await readFile(spoken.path)).toEqual(wave);
  expect(intercept).toHaveBeenCalledTimes(2);
});
