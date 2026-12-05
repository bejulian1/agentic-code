import { fileURLToPath } from "node:url";
import type { AcpMcpServer } from "./acp-client.ts";

export const localBridgeName = "agentic-code-threads";
export const bridgeTokenEnv = "AGENTIC_CODE_MCP_TOKEN";
export const bridgeUrlEnv = "AGENTIC_CODE_MCP_URL";

export function bridgeEnvironment(server: AcpMcpServer) {
  if (!("type" in server) || server.type !== "http" || server.name !== localBridgeName) return;
  const bearer = server.headers.find(header => header.name.toLowerCase() === "authorization")?.value;
  if (bearer?.startsWith("Bearer ")) return {
    [bridgeUrlEnv]: server.url,
    [bridgeTokenEnv]: bearer.slice("Bearer ".length),
  };
}

export function localBridgeStdio(server: AcpMcpServer): AcpMcpServer | undefined {
  const env = bridgeEnvironment(server);
  if (env) return {
    name: server.name, command: process.execPath, args: [fileURLToPath(new URL("./mcp-stdio.mjs", import.meta.url))],
    env: Object.entries(env).map(([name, value]) => ({ name, value })),
  };
}
