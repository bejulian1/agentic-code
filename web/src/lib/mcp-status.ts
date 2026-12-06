/**
 * The «MCP · N» pill in the composer: how many custom MCP servers reach the agent in the active project, and
 * whether the current permission mode pauses them (mirrors `configuredServers` in server/src/runner.ts).
 */
import type { McpServerConfig, PermissionMode } from "../../../shared/protocol.ts";

/** ToolsSettings dispatches this on window after any MCP change so the pill can refresh. */
export const MCP_SERVERS_CHANGED_EVENT = "agentic:mcp-servers-changed";

const RESERVED = new Set(["agentic-code-threads", "agentic_code_threads"]);

/** Enabled servers for a project, one per name (a project server overrides a global one with the same name). */
export function activeMcpServerNames(servers: readonly Pick<McpServerConfig, "name" | "enabled" | "projectId">[], projectId: string): string[] {
  const names = new Set<string>();
  for (const server of servers) {
    if (!server.enabled || RESERVED.has(server.name)) continue;
    if (server.projectId && server.projectId !== projectId) continue;
    names.add(server.name);
  }
  return [...names];
}

export interface McpStatus { count: number; paused: boolean; label: string; title: string }

export function mcpStatus(names: readonly string[], permissionMode: PermissionMode, planMode: boolean): McpStatus | null {
  if (!names.length) return null;
  const paused = planMode || permissionMode === "ask";
  const list = names.slice(0, 8).join(", ") + (names.length > 8 ? ` og ${names.length - 8} til` : "");
  return paused
    ? {
      count: names.length, paused, label: "MCP · pauset",
      title: `${names.length} MCP-server${names.length === 1 ? "" : "e"} (${list}) er satt på pause i ${planMode ? "Planmodus" : "Spør først"}. ` +
        "Bytt til Automatisk eller Full tilgang for å bruke dem. Klikk for å åpne Verktøy og MCP.",
    }
    : {
      count: names.length, paused, label: `MCP · ${names.length}`,
      title: `Aktive MCP-servere: ${list}. Klikk for å åpne Verktøy og MCP.`,
    };
}
