import { Result } from "better-result";
import { createStore } from "zustand/vanilla";
import type { CacheScope } from "@stanley2058/lilac-client";
import { speechDefaults, speechFormats, validateSpeechEndpoint, type SpeechConfig } from "./speech";

export type AnimationSpeed = "off" | "fast" | "slow";

type SpeechOptions = Omit<SpeechConfig, "endpoint" | "token">;

export function createPreferences(scope: Pick<CacheScope, "installationId" | "principalId">) {
  const scopeKey = JSON.stringify([scope.installationId, scope.principalId]);
  const key = `lilac-animation-v1:${scopeKey}`;
  const animation = Result.try({
    try: () => localStorage.getItem(key),
    catch: () => "Storage unavailable",
  }).match({
    ok: (value): AnimationSpeed => (value === "off" || value === "slow" ? value : "fast"),
    err: (): AnimationSpeed => "fast",
  });
  const speechKey = `lilac-speech-v1:${scopeKey}`;
  const tokenUsageKey = `lilac-show-token-usage-v1:${scopeKey}`;
  const read = (key: string, fallback: string) =>
    Result.try({
      try: () => localStorage.getItem(key),
      catch: () => "Storage unavailable",
    }).match({ ok: (value) => value ?? fallback, err: () => fallback });
  const save = (key: string, value: string) =>
    Result.try({
      try: () => localStorage.setItem(key, value),
      catch: () => "Storage unavailable",
    }).match({ ok: () => {}, err: () => {} });
  const readSpeech = (field: keyof SpeechOptions | "endpoint", fallback: string) =>
    read(`${speechKey}:${field}`, fallback);
  const speechEndpoint = readSpeech("endpoint", "");
  const speechFormat = readSpeech("format", speechDefaults.format);

  return createStore<{
    animation: AnimationSpeed;
    setAnimation: (animation: AnimationSpeed) => void;
    showTokenUsage: boolean;
    setShowTokenUsage: (visible: boolean) => void;
    speech: SpeechConfig;
    setSpeechEndpoint: (value: string) => void;
    setSpeechToken: (value: string) => void;
    setSpeechOptions: (patch: Partial<SpeechOptions>) => void;
  }>((set, get) => ({
    animation,
    showTokenUsage: read(tokenUsageKey, "true") !== "false",
    setShowTokenUsage(value) {
      set({ showTokenUsage: value });
      save(tokenUsageKey, String(value));
    },
    speech: {
      endpoint: speechEndpoint && !validateSpeechEndpoint(speechEndpoint) ? speechEndpoint : "",
      token: "",
      model: readSpeech("model", speechDefaults.model),
      voice: readSpeech("voice", speechDefaults.voice),
      speed: readSpeech("speed", speechDefaults.speed),
      format: speechFormats.find((format) => format === speechFormat) ?? speechDefaults.format,
      instructions: readSpeech("instructions", speechDefaults.instructions),
    },
    setSpeechEndpoint(value) {
      const { speech } = get();
      if (value === speech.endpoint) return;
      set({ speech: { ...speech, endpoint: value, token: "" } });
      save(`${speechKey}:endpoint`, value && !validateSpeechEndpoint(value) ? value : "");
    },
    setSpeechToken(value) {
      const { speech } = get();
      if (value === speech.token) return;
      set({ speech: { ...speech, token: value } });
    },
    setSpeechOptions(patch) {
      const { speech } = get();
      const next = {
        ...speech,
        model: patch.model ?? speech.model,
        voice: patch.voice ?? speech.voice,
        speed: patch.speed ?? speech.speed,
        format: patch.format ?? speech.format,
        instructions: patch.instructions ?? speech.instructions,
      };
      const changed = (["model", "voice", "speed", "format", "instructions"] as const).filter(
        (field) => next[field] !== speech[field],
      );
      if (changed.length === 0) return;
      for (const field of changed) save(`${speechKey}:${field}`, next[field]);
      set({ speech: next });
    },
    setAnimation(value) {
      set({ animation: value });
      save(key, value);
    },
  }));
}

export const previewPreferences = createPreferences({
  installationId: "design-system",
  principalId: "preview",
});
