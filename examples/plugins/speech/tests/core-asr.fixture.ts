import assert from "node:assert/strict";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { ToolPluginManager } from "../../../../packages/plugin-runtime";
import { getCoreConfig, resolveCoreConfigPath } from "../../../../packages/utils/core-config";
import { installPlugin, wave } from "./fixture";

export async function verifyCoreASR(dataDir: string) {
  const calls: { path: string; auth: string | null; form: FormData }[] = [];
  using provider = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(request) {
      const path = new URL(request.url).pathname;
      calls.push({
        path,
        auth: request.headers.get("authorization"),
        form: await request.formData(),
      });
      return Response.json({ text: "  Raw transcript.  " });
    },
  });
  process.env.SPEECH_TEST_FIRST = "mock-first";
  process.env.SPEECH_TEST_SECOND = "mock-second";
  const configPath = resolveCoreConfigPath({ dataDir });
  const routes = ["first", "second"].map((server) => [
    server,
    {
      baseUrl: `${provider.url.origin}/${server}/v1`,
      apiKeyEnv: `SPEECH_TEST_${server.toUpperCase()}`,
    },
  ]);
  const configure = (server?: string) =>
    Bun.write(
      configPath,
      Bun.YAML.stringify({
        configVersion: 3,
        models: {
          providers: { openaiCompatible: Object.fromEntries(routes) },
          ...(server ? { def: { asr: { model: `openai-compatible/${server}/fixture-asr` } } } : {}),
        },
        voice: {
          transcription: server ? { model: "asr", language: "en", prompt: "Core" } : {},
          cleanup: { enabled: true },
        },
      }),
    );
  await configure("first");
  await writeFile(join(dataDir, "recording.wav"), wave);
  await installPlugin(dataDir);
  const manager = new ToolPluginManager({
    dataDir,
    runtime: { getConfig: () => getCoreConfig() },
    adaptLevel1Item: (item) => item,
    adaptLevel2Item: (item) => item,
  });
  await using _manager = { [Symbol.asyncDispose]: async () => (await manager.destroy()).unwrap() };
  (await manager.init()).unwrap();
  const speech = () => {
    const [tool] = manager.getLevel2Items();
    assert.equal(tool?.id, "speech");
    return tool;
  };
  const context = { cwd: dataDir, safetyMode: "trusted" } as const;
  const input = { path: "recording.wav" };
  assert.deepEqual(
    (await speech().list()).map(({ callableId }) => callableId),
    ["speech.transcribe"],
  );
  const restricted = await speech().call("speech.transcribe", input, {
    context: { ...context, safetyMode: "restricted" },
  });
  assert.equal(restricted.match({ ok: () => undefined, err: (error) => error.kind }), "denied");
  const signal = AbortSignal.abort();
  assert.equal(
    (await speech().call("speech.transcribe", input, { context, signal })).match({
      ok: () => undefined,
      err: (error) => error.kind,
    }),
    "cancelled",
  );
  assert.equal(calls.length, 0);
  const text = await speech().call("speech.transcribe", input, { context });
  assert.deepEqual(text.unwrap(), { text: "Raw transcript." });
  assert.equal(calls.length, 1);
  assert.equal(calls[0]?.path, "/first/v1/audio/transcriptions");
  assert.equal(calls[0]?.auth, "Bearer mock-first");
  assert.equal(calls[0]?.form.get("language"), "en");
  assert.equal(calls[0]?.form.get("prompt"), "Core");
  assert.equal(calls[0]?.form.get("model"), "fixture-asr");
  const file = calls[0]?.form.get("file");
  assert(file instanceof File);
  assert.deepEqual(Buffer.from(await file.arrayBuffer()), wave);

  await configure("second");
  await getCoreConfig({ forceReload: true });
  (await manager.reload()).unwrap();
  (
    await speech().call(
      "speech.transcribe",
      { ...input, prompt: "Caller", language: "zh" },
      { context },
    )
  ).unwrap();
  assert.equal(calls[1]?.path, "/second/v1/audio/transcriptions");
  assert.equal(calls[1]?.auth, "Bearer mock-second");
  assert.equal(calls[1]?.form.get("language"), "zh");
  assert.equal(calls[1]?.form.get("prompt"), "Caller");

  delete process.env.SPEECH_TEST_SECOND;
  const missingKey = await speech().call("speech.transcribe", input, { context });
  assert.equal(
    missingKey.match({ ok: () => undefined, err: (error) => error.kind }),
    "unavailable",
  );
  await configure();
  await getCoreConfig({ forceReload: true });
  assert.equal(
    (await speech().call("speech.transcribe", input, { context })).match({
      ok: () => undefined,
      err: (error) => error.kind,
    }),
    "unavailable",
  );
  (await manager.reload()).unwrap();
  assert.deepEqual(await speech().list(), []);
  assert.equal(calls.length, 2);
}
