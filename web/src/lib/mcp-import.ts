/**
 * «Importer JSON» in Settings › Verktøy og MCP: turns the MCP config formats people copy around (`.mcp.json`,
 * Claude Desktop, Cursor, VS Code) into `McpServerInput`s for `api.addMcpServer`, with a warning for every entry
 * that is skipped or changed. Pure, so it is easy to test.
 */
import type { McpServerConfig, McpServerInput } from "../../../shared/protocol.ts";

export const RESERVED_MCP_NAMES = ["agentic-code-threads", "agentic_code_threads"] as const;
export const MAX_IMPORTED_MCP_SERVERS = 64;

export interface ParsedMcpServer {
  input: McpServerInput;
  envCount: number;
  headerCount: number;
  warnings: string[];
}

export interface McpImportResult {
  servers: ParsedMcpServer[];
  /** Entries that were skipped, and other notes about the whole import. */
  warnings: string[];
  /** Set when nothing could be read at all (invalid JSON, wrong shape). */
  error?: string;
}

type Json = Record<string, unknown>;
const isObject = (value: unknown): value is Json => !!value && typeof value === "object" && !Array.isArray(value);
const looksLikeServer = (value: Json) => typeof value.command === "string" || typeof value.url === "string" || typeof value.serverUrl === "string";
const PLACEHOLDER = /\$\{[^}]+\}|\$\{\{|\{\{[^}]+\}\}/;

/** Keeps string values (numbers and booleans become text); anything else is reported and dropped. */
function stringMap(value: unknown, label: string, warnings: string[]): Record<string, string> {
  if (value === undefined || value === null) return {};
  if (!isObject(value)) {
    warnings.push(`«${label}» må være et objekt og ble hoppet over.`);
    return {};
  }
  const result: Record<string, string> = {};
  for (const [key, raw] of Object.entries(value)) {
    const name = key.trim();
    if (!name) continue;
    if (typeof raw === "string" || typeof raw === "number" || typeof raw === "boolean") {
      const text = String(raw);
      if (PLACEHOLDER.test(text)) warnings.push(`${label} «${name}» inneholder en plassholder (\${…}) som ikke utvides. Lim inn den faktiske verdien.`);
      result[name] = text;
    } else {
      warnings.push(`${label} «${name}» har ingen tekstverdi og ble hoppet over.`);
    }
  }
  return result;
}

function transportOf(spec: Json): "stdio" | "http" | "sse" | null {
  const declared = String(spec.type ?? spec.transport ?? "").toLowerCase().replace(/[^a-z]/g, "");
  if (typeof spec.command === "string" && spec.command.trim()) return "stdio";
  if (typeof (spec.url ?? spec.serverUrl) === "string") return declared === "sse" ? "sse" : "http";
  return null;
}

/** One named entry → a server, or `null` with the reason in `warnings`. */
export function parseMcpEntry(rawName: string, spec: unknown, warnings: string[]): ParsedMcpServer | null {
  const name = rawName.trim();
  if (!name) {
    warnings.push("En server uten navn ble hoppet over.");
    return null;
  }
  if ((RESERVED_MCP_NAMES as readonly string[]).includes(name)) {
    warnings.push(`«${name}» er reservert for den innebygde trådbroen og ble hoppet over.`);
    return null;
  }
  if (!isObject(spec)) {
    warnings.push(`«${name}» er ikke et serverobjekt og ble hoppet over.`);
    return null;
  }
  const transport = transportOf(spec);
  if (!transport) {
    warnings.push(`«${name}» mangler «command» eller «url» og ble hoppet over.`);
    return null;
  }
  const own: string[] = [];
  const enabled = spec.disabled === true || spec.enabled === false ? false : undefined;
  if (transport === "stdio") {
    const args = Array.isArray(spec.args) ? spec.args.flatMap(arg => {
      if (typeof arg === "string" || typeof arg === "number" || typeof arg === "boolean") return [String(arg)];
      own.push("Et argument som ikke er tekst ble hoppet over.");
      return [];
    }) : [];
    if (spec.args !== undefined && !Array.isArray(spec.args)) own.push("«args» må være en liste og ble hoppet over.");
    if (spec.url !== undefined) own.push("«url» brukes ikke når «command» er satt.");
    if (isObject(spec.headers)) own.push("HTTP-hoder brukes ikke for stdio-servere.");
    const env = stringMap(spec.env, "Miljøvariabel", own);
    return {
      input: { name, transport, command: (spec.command as string).trim(), args, env, ...(enabled === false && { enabled }) },
      envCount: Object.keys(env).length, headerCount: 0, warnings: own,
    };
  }
  const url = String(spec.url ?? spec.serverUrl).trim();
  let valid = false;
  try { valid = ["http:", "https:"].includes(new URL(url).protocol); } catch { valid = false; }
  if (!valid) {
    warnings.push(`«${name}» har en ugyldig nettadresse (${url || "tom"}) og ble hoppet over.`);
    return null;
  }
  if (transport === "sse") own.push("SSE støttes bare av ACP-agenter og Claude. Codex og Pi hopper over serveren – bruk Streamable HTTP om mulig.");
  if (isObject(spec.env)) own.push("Miljøvariabler brukes ikke for HTTP-servere.");
  const headers = stringMap(spec.headers, "HTTP-hode", own);
  return {
    input: { name, transport, url, headers, ...(enabled === false && { enabled }) },
    envCount: 0, headerCount: Object.keys(headers).length, warnings: own,
  };
}

/**
 * Accepts `{ "mcpServers": { name: spec } }` (also VS Code's `servers`), a bare `{ name: spec }` map, a single server
 * object with `name`, or a list of those single objects.
 */
export function parseMcpImport(text: string): McpImportResult {
  const warnings: string[] = [];
  if (!text.trim()) return { servers: [], warnings };
  let data: unknown;
  try { data = JSON.parse(text); } catch (error) {
    return { servers: [], warnings, error: `Ugyldig JSON: ${error instanceof Error ? error.message : "kunne ikke lese teksten"}` };
  }
  let entries: Array<[string, unknown]>;
  if (Array.isArray(data)) {
    entries = data.map((spec, index) => [isObject(spec) && typeof spec.name === "string" ? spec.name : `server-${index + 1}`, spec]);
  } else if (!isObject(data)) {
    return { servers: [], warnings, error: "Forventet et JSON-objekt med «mcpServers» eller servere." };
  } else if (isObject(data.mcpServers) || isObject(data.servers)) {
    entries = Object.entries((isObject(data.mcpServers) ? data.mcpServers : data.servers) as Json);
  } else if (looksLikeServer(data)) {
    if (typeof data.name !== "string" || !data.name.trim()) {
      return { servers: [], warnings, error: "Et enkelt serverobjekt må ha «name»." };
    }
    entries = [[data.name, data]];
  } else {
    entries = Object.entries(data);
  }
  if (!entries.length) return { servers: [], warnings, error: "Fant ingen MCP-servere i JSON-en." };
  const byName = new Map<string, ParsedMcpServer>();
  for (const [name, spec] of entries) {
    const parsed = parseMcpEntry(name, spec, warnings);
    if (!parsed) continue;
    if (byName.has(parsed.input.name)) warnings.push(`«${parsed.input.name}» finnes flere ganger; den siste brukes.`);
    byName.set(parsed.input.name, parsed);
  }
  let servers = [...byName.values()];
  if (servers.length > MAX_IMPORTED_MCP_SERVERS) {
    warnings.push(`Bare de første ${MAX_IMPORTED_MCP_SERVERS} serverne importeres.`);
    servers = servers.slice(0, MAX_IMPORTED_MCP_SERVERS);
  }
  return { servers, warnings };
}

/** The saved server an import entry replaces: same name in the same scope (global or the chosen project). */
export function existingMcpServer(servers: readonly McpServerConfig[], name: string, projectId?: string) {
  return servers.find(server => server.name === name && (server.projectId ?? undefined) === projectId);
}

/** «stdio» / «Streamable HTTP» / «SSE» for previews and badges. */
export function transportLabel(transport: McpServerInput["transport"]) {
  return transport === "stdio" ? "stdio" : transport === "http" ? "Streamable HTTP" : "SSE";
}
