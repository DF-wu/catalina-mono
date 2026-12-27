import assert from "node:assert/strict";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { ToolPluginManager } from "../../../../packages/plugin-runtime";
import { installPlugin, wave } from "./fixture";

export async function verifyCoreASR(dataDir: string) {
  const calls: { path: string; auth: string | null; form: FormData }[] = [];
  let redirect: 307 | 308 | undefined;
  let forwarded = 0;
  using target = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch() {
      forwarded++;
      return Response.json({ text: "Unexpected redirect" });
    },
  });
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
      if (redirect) return Response.redirect(target.url.href, redirect);
      return Response.json({ text: "  Raw transcript.  " });
    },
  });
  process.env.SPEECH_TEST_FIRST = "mock-first";
  process.env.SPEECH_TEST_SECOND = "mock-second";
  process.env.OPENAI_COMPATIBLE_BASE_URL = provider.url.href + "fallback/v1";
  process.env.OPENAI_COMPATIBLE_API_KEY = "mock-fallback";
  process.env.OPENAI_BASE_URL = provider.url.href + "native/v1";
  process.env.OPENAI_API_KEY = "mock-native";
  const { getCoreConfig, resolveCoreConfigPath } =
    await import("../../../../packages/utils/core-config");
  const configPath = resolveCoreConfigPath({ dataDir });
  const routes = ["first", "second"].map((server) => [
    server,
    {
      baseUrl: `${provider.url.origin}/${server}/v1`,
      apiKeyEnv: `SPEECH_TEST_${server.toUpperCase()}`,
    },
  ]);
  const compatible = (server: string) => `openai-compatible/${server}/fixture-asr`;
  const configure = (model?: string, legacy = false) =>
    Bun.write(
      configPath,
      Bun.YAML.stringify({
        configVersion: 3,
        plugins: {
          config: {
            speech: legacy ? { asr: { baseUrl: provider.url.href + "legacy", model: "old" } } : {},
          },
        },
        models: {
          providers: { openaiCompatible: Object.fromEntries(routes) },
          ...(model ? { def: { asr: { model } } } : {}),
        },
        voice: {
          transcription: model ? { model: "asr", language: "en", prompt: "Core" } : {},
          cleanup: { enabled: true },
        },
      }),
    );
  await configure(compatible("first"));
  await writeFile(join(dataDir, "recording.wav"), wave);
  await installPlugin(dataDir);
  const manager = new ToolPluginManager({
    dataDir,
    runtime: { getConfig: () => getCoreConfig() },
    getPluginConfig: async (id) => (await getCoreConfig()).plugins.config[id],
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

  await configure(compatible("second"));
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

  await configure(compatible("first"));
  await getCoreConfig({ forceReload: true });
  (await manager.reload()).unwrap();
  const retained = manager.acquireGeneration();
  await configure(compatible("second"), true);
  process.env.SPEECH_TEST_SECOND = "mock-second";
  await getCoreConfig({ forceReload: true });
  (await manager.reload()).unwrap();
  const stale = await retained.level2[0]!.call("speech.transcribe", input, { context });
  (await retained.release()).unwrap();
  assert.equal(
    calls.length,
    2,
    "a retained Core generation must not upload to the new voice server",
  );
  assert.equal(stale.isErr(), true);
  (await speech().call("speech.transcribe", input, { context })).unwrap();
  assert.equal(calls[2]?.path, "/legacy/audio/transcriptions");
  assert.equal(calls[2]?.form.get("model"), "old");

  await configure("openai/gpt-4o-mini-transcribe");
  await getCoreConfig({ forceReload: true });
  (await manager.reload()).unwrap();
  (await speech().call("speech.transcribe", input, { context })).unwrap();
  assert.equal(calls[3]?.path, "/native/v1/audio/transcriptions");
  assert.equal(calls[3]?.auth, "Bearer mock-native");
  assert.equal(calls[3]?.form.get("model"), "gpt-4o-mini-transcribe");
  assert.equal(calls[3]?.form.get("prompt"), "Core");

  for (const server of ["second", "fallback"]) {
    await configure(compatible(server));
    await getCoreConfig({ forceReload: true });
    (await manager.reload()).unwrap();
    for (redirect of [undefined, 307, 308] as const) {
      const before: number = calls.length;
      const result = await speech().call("speech.transcribe", input, { context });
      assert.equal(calls.length, before + 1);
      const upload = calls.at(-1);
      assert(upload);
      assert.equal(upload.path, `/${server}/v1/audio/transcriptions`);
      assert.equal(upload.auth, `Bearer mock-${server}`);
      assert.equal(
        upload.form.get("model"),
        server === "second" ? "fixture-asr" : "fallback/fixture-asr",
      );
      assert.equal(forwarded, 0, `must not follow ${redirect}`);
      assert.equal(result.isErr(), redirect !== undefined);
    }
  }
}
