import type { experimental_decide } from "ai";
import { z } from "zod";

function loadOpenAI(): typeof import("@ai-sdk/openai") {
  const mod: typeof import("@ai-sdk/openai") = require("@ai-sdk/openai");
  return mod;
}

type FetchInput = Parameters<typeof globalThis.fetch>[0];
type FetchInit = Parameters<typeof globalThis.fetch>[1];
type DecisionModel = Extract<
  Parameters<typeof experimental_decide>[0]["model"],
  { doDecide: unknown }
>;
type DecisionResult = ReturnType<DecisionModel["doDecide"]>;

const decisionRequestSchema = z
  .object({
    input: z.tuple([z.object({ role: z.literal("user"), content: z.array(z.json()) })]),
  })
  .catchall(z.json());

export function decodeOpenAIDecisionRequestBody(body: NonNullable<FetchInit>["body"]) {
  return decisionRequestSchema.parse(JSON.parse(z.string().parse(body)));
}

export function createOpenAIDecisionModel(input: {
  model: string;
  apiKey: string;
  baseUrl?: string;
  images?: readonly string[];
  fetch?: typeof globalThis.fetch;
}): DecisionModel {
  const fetchFn = input.fetch ?? globalThis.fetch;
  const images = input.images ?? [];
  const fetchWithImages = async (request: FetchInput, init?: FetchInit): Promise<Response> => {
    if (images.length === 0) return fetchFn(request, init);
    const body = decodeOpenAIDecisionRequestBody(init?.body);
    const content = [
      ...body.input[0].content,
      ...images.map((image_url) => ({ type: "input_image", image_url })),
    ];
    return fetchFn(request, {
      ...init,
      body: JSON.stringify({ ...body, input: [{ role: "user", content }] }),
    });
  };
  const fetch = Object.assign(fetchWithImages, {
    preconnect: fetchFn.preconnect?.bind(fetchFn) ?? (() => {}),
  });
  const model = loadOpenAI()
    .createOpenAI({ apiKey: input.apiKey, baseURL: input.baseUrl, fetch })
    .decisionModel(input.model);
  return {
    specificationVersion: "v4",
    provider: model.provider,
    modelId: model.modelId,
    supportedQuestionTypes: ["boolean", "choice", "score"],
    // The installed `ai` passes raw state and has no `box` answers, which OpenAI never returns.
    // The provider takes a list of state parts.
    doDecide: ({ state, ...call }) =>
      model.doDecide({
        ...call,
        state: [{ type: "text", text: typeof state === "string" ? state : JSON.stringify(state) }],
      }) as DecisionResult,
  };
}
