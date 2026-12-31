import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { streamText } from "ai";

import { parseCoreConfig } from "../core-config";
import { createOpenAIResponsesSseModelProvider, providers } from "../model-provider";
import { resolveModelRefResult } from "../model-slot";

const ALIAS = "heartbeat-gpt-model";
const SSE_RESPONSE = [
  { type: "response.created", response: { id: "resp_1", created_at: 1, model: "gpt-6.3-astra" } },
  {
    type: "response.completed",
    response: {
      id: "resp_1",
      incomplete_details: null,
      usage: {
        input_tokens: 1,
        input_tokens_details: { cached_tokens: 0 },
        output_tokens: 0,
        output_tokens_details: { reasoning_tokens: 0 },
      },
    },
  },
]
  .map((event) => `data: ${JSON.stringify(event)}\n\n`)
  .join("");

async function streamAlias(promptCacheOptions?: { mode: string; ttl: string }) {
  const config = await parseCoreConfig({
    configVersion: 3,
    models: {
      def: {
        [ALIAS]: {
          model: "openai/gpt-6.3-astra",
          reasoning: "medium",
          options: {
            openai: {
              ...(promptCacheOptions ? { promptCacheOptions } : {}),
              parallelToolCalls: true,
              store: false,
              textVerbosity: "medium",
            },
          },
        },
      },
    },
  });
  const resolved = resolveModelRefResult(config, { model: ALIAS }, "test").unwrap();
  const errors: unknown[] = [];
  const result = streamText({
    model: resolved.model,
    prompt: "check in",
    providerOptions: resolved.providerOptions,
    reasoning: resolved.reasoning,
    maxRetries: 0,
    onError: ({ error }) => void errors.push(error),
  });
  await result.consumeStream();
  return errors;
}

describe("OpenAI prompt cache options over SSE", () => {
  const originalFetch = globalThis.fetch;
  const originalProvider = providers.openai;
  const originalApiKey = process.env.OPENAI_API_KEY;
  let bodies: Record<string, unknown>[];

  beforeEach(() => {
    bodies = [];
    process.env.OPENAI_API_KEY = "test";
    globalThis.fetch = Object.assign(
      async (_input: Parameters<typeof fetch>[0], init?: RequestInit) => {
        bodies.push(JSON.parse(String(init?.body)));
        return new Response(SSE_RESPONSE, { headers: { "content-type": "text/event-stream" } });
      },
      { preconnect: () => {} },
    );
    providers.openai = createOpenAIResponsesSseModelProvider();
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    providers.openai = originalProvider;
    if (originalApiKey === undefined) delete process.env.OPENAI_API_KEY;
    else process.env.OPENAI_API_KEY = originalApiKey;
  });

  it.each(["12h", "30m"])("sends an implicit %s cache from a configured alias", async (ttl) => {
    expect(await streamAlias({ mode: "implicit", ttl })).toEqual([]);
    expect(bodies).toHaveLength(1);
    expect(bodies[0]).toMatchObject({
      model: "gpt-6.3-astra",
      stream: true,
      store: false,
      parallel_tool_calls: true,
      reasoning: { effort: "medium" },
      text: { verbosity: "medium" },
      prompt_cache_options: { mode: "implicit", ttl },
    });
  });

  it("leaves the cache lifetime to OpenAI when the option is unset", async () => {
    expect(await streamAlias()).toEqual([]);
    expect(bodies).toHaveLength(1);
    expect(bodies[0]).not.toHaveProperty("prompt_cache_options");
  });

  it("rejects an unsupported lifetime before sending a request", async () => {
    const errors = await streamAlias({ mode: "implicit", ttl: "24h" });
    expect(errors).toHaveLength(1);
    expect(String(errors[0])).toContain("invalid openai provider options");
    expect(bodies).toEqual([]);
  });
});
