import { createToolServer } from "../../../../apps/core/src/tool-server/create-tool-server";
import { RequestControlAuthority } from "../../../../apps/core/src/tool-server/request-control-authority";
import { ToolPluginManager } from "../../../../packages/plugin-runtime";

const principal = { platform: "native", userId: "fixture-user" } as const;
const sessionRef = { platform: principal.platform, channelId: "fixture-thread" };
const origin = { ...principal, sessionRef };

function requestHeaders(
  authority: RequestControlAuthority,
  cwd: string,
  safetyMode: "trusted" | "restricted",
) {
  const requestId = "fixture-" + safetyMode;
  const capability = authority.issue({
    kind: "primary",
    profile: "primary",
    requestId,
    sessionId: "native:fixture-thread",
    platform: "native",
    principal,
    authenticatedOrigin: origin,
    safetyMode,
    allowedCallables: null,
    canonicalCwd: cwd,
    expiresAt: Date.now() + 60_000,
  });
  return {
    "x-lilac-request-id": requestId,
    "x-lilac-session-id": "native:fixture-thread",
    "x-lilac-request-client": "native",
    "x-lilac-control-capability": capability,
    "x-lilac-cwd": cwd,
  };
}

export function call(
  server: ReturnType<typeof createToolServer>,
  callableId: string,
  input: Record<string, unknown>,
  headers: Record<string, string>,
) {
  return server.app
    .handle(
      new Request("http://localhost/call", {
        method: "POST",
        headers: { ...headers, "content-type": "application/json" },
        body: JSON.stringify({ callableId, input }),
      }),
    )
    .then((response) => response.json());
}

export async function startSpeechServer(dataDir: string, cwd: string, config: unknown) {
  const manager = new ToolPluginManager({
    dataDir,
    runtime: {},
    getPluginConfig: (pluginId) => (pluginId === "speech" ? config : undefined),
    adaptLevel1Item: (item) => item,
    adaptLevel2Item: (item) => item,
  });
  const authority = new RequestControlAuthority();
  const trusted = requestHeaders(authority, cwd, "trusted");
  const restricted = requestHeaders(authority, cwd, "restricted");
  const server = createToolServer({
    pluginManager: Object.assign(manager, { getLevel2Tools: () => manager.getLevel2Items() }),
    authorizeControlRequest: (request) => authority.authorize(request),
    requestMessageCache: {
      get: () => [],
      getOrigin: (requestId) => ({
        requestId,
        requestClient: "native",
        sessionId: "native:fixture-thread",
        source: "external",
        authenticatedActor: principal,
        authenticatedOrigin: origin,
        authenticationMetadataKind: "actor-origin",
        verifiedIngress: true,
      }),
    },
  });
  await server.init();
  return { manager, server, trusted, restricted };
}
