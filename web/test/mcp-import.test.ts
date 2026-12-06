import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { after, test } from "node:test";
import type { McpServerConfig, McpServerTestResult } from "../../shared/protocol.ts";
import { existingMcpServer, parseMcpImport, transportLabel } from "../src/lib/mcp-import.ts";
import { activeMcpServerNames, mcpStatus } from "../src/lib/mcp-status.ts";
import { closeSsr, loadModule, render } from "./ssr-render.ts";

const source = (path: string) => readFileSync(new URL(path, import.meta.url), "utf8");
after(closeSsr);

test("parses the standard mcpServers format with stdio and HTTP servers", () => {
  const result = parseMcpImport(JSON.stringify({
    mcpServers: {
      filsystem: { command: "npx", args: ["-y", "@modelcontextprotocol/server-filesystem", 3], env: { ROOT: ".", DEBUG: true } },
      docs: { url: "https://example.com/mcp", headers: { Authorization: "Bearer abc" } },
      eldre: { type: "sse", url: "http://127.0.0.1:9000/sse" },
      strom: { type: "streamable-http", url: "http://127.0.0.1:9000/mcp", disabled: true },
    },
  }));
  assert.equal(result.error, undefined);
  assert.deepEqual(result.servers.map(({ input }) => input), [
    { name: "filsystem", transport: "stdio", command: "npx", args: ["-y", "@modelcontextprotocol/server-filesystem", "3"], env: { ROOT: ".", DEBUG: "true" } },
    { name: "docs", transport: "http", url: "https://example.com/mcp", headers: { Authorization: "Bearer abc" } },
    { name: "eldre", transport: "sse", url: "http://127.0.0.1:9000/sse", headers: {} },
    { name: "strom", transport: "http", url: "http://127.0.0.1:9000/mcp", headers: {}, enabled: false },
  ]);
  assert.deepEqual(result.servers.map(({ envCount, headerCount }) => [envCount, headerCount]), [[2, 0], [0, 1], [0, 0], [0, 0]]);
  assert.match(result.servers[2].warnings[0], /Codex og Pi/);
  assert.deepEqual(result.warnings, []);
});

test("accepts a bare map, a single server object, a list and VS Code's «servers»", () => {
  assert.deepEqual(parseMcpImport('{ "git": { "command": "uvx", "args": ["mcp-server-git"] } }').servers.map(({ input }) => input.name), ["git"]);
  const single = parseMcpImport('{ "name": "solo", "url": "https://mcp.example.com" }');
  assert.deepEqual(single.servers.map(({ input }) => [input.name, input.transport]), [["solo", "http"]]);
  assert.match(parseMcpImport('{ "url": "https://mcp.example.com" }').error ?? "", /«name»/);
  assert.deepEqual(parseMcpImport('[{ "name": "a", "command": "a" }, { "command": "b" }]').servers.map(({ input }) => input.name), ["a", "server-2"]);
  assert.deepEqual(parseMcpImport('{ "servers": { "vs": { "type": "http", "url": "http://localhost:1/mcp" } } }').servers.map(({ input }) => input.name), ["vs"]);
});

test("skips reserved, invalid and incomplete entries with clear warnings", () => {
  const result = parseMcpImport(JSON.stringify({ mcpServers: {
    "agentic-code-threads": { command: "x" }, agentic_code_threads: { url: "http://x" },
    tom: {}, feil: { url: "ftp://example.com" }, tekst: "npx", ok: { command: " node ", url: "http://ignored", env: { KEY: "${API_KEY}", BAD: {} } },
  } }));
  assert.deepEqual(result.servers.map(({ input }) => input.name), ["ok"]);
  assert.equal(result.servers[0].input.command, "node");
  assert.equal(result.warnings.filter(warning => /reservert/.test(warning)).length, 2);
  assert.ok(result.warnings.some(warning => /«tom» mangler «command» eller «url»/.test(warning)));
  assert.ok(result.warnings.some(warning => /«feil» har en ugyldig nettadresse/.test(warning)));
  assert.ok(result.warnings.some(warning => /«tekst» er ikke et serverobjekt/.test(warning)));
  const own = result.servers[0].warnings.join(" ");
  assert.match(own, /«url» brukes ikke/);
  assert.match(own, /plassholder/);
  assert.match(own, /«BAD» har ingen tekstverdi/);
});

test("reports invalid JSON and empty input without throwing", () => {
  assert.deepEqual(parseMcpImport("   "), { servers: [], warnings: [] });
  assert.match(parseMcpImport("{ nope").error ?? "", /^Ugyldig JSON/);
  assert.match(parseMcpImport("42").error ?? "", /JSON-objekt/);
  assert.match(parseMcpImport("{}").error ?? "", /Fant ingen MCP-servere/);
  const duplicate = parseMcpImport('[{ "name": "a", "command": "one" }, { "name": "a", "command": "two" }]');
  assert.equal(duplicate.servers[0].input.command, "two");
  assert.match(duplicate.warnings[0], /flere ganger/);
});

test("matches existing servers by name within the chosen scope", () => {
  const server = (id: string, name: string, projectId?: string) => ({ id, name, projectId, transport: "stdio", enabled: true } as McpServerConfig);
  const list = [server("g", "git"), server("p", "git", "p1")];
  assert.equal(existingMcpServer(list, "git")?.id, "g");
  assert.equal(existingMcpServer(list, "git", "p1")?.id, "p");
  assert.equal(existingMcpServer(list, "git", "p2"), undefined);
  assert.equal(transportLabel("http"), "Streamable HTTP");
});

test("MCP status pill counts enabled servers once and pauses in ask and plan mode", () => {
  const servers = [
    { name: "git", enabled: true }, { name: "git", enabled: true, projectId: "p1" }, { name: "av", enabled: false },
    { name: "annen", enabled: true, projectId: "p2" }, { name: "agentic-code-threads", enabled: true }, { name: "docs", enabled: true },
  ];
  const names = activeMcpServerNames(servers, "p1");
  assert.deepEqual(names, ["git", "docs"]);
  assert.equal(mcpStatus([], "full", false), null);
  assert.deepEqual(mcpStatus(names, "auto", false), { count: 2, paused: false, label: "MCP · 2", title: "Aktive MCP-servere: git, docs. Klikk for å åpne Verktøy og MCP." });
  assert.match(mcpStatus(names, "ask", false)!.title, /pause i Spør først/);
  assert.equal(mcpStatus(names, "full", true)!.label, "MCP · pauset");
  assert.match(mcpStatus(names, "full", true)!.title, /Planmodus/);
});

test("per-server test results render status, server info and the discovered tools", async () => {
  const { McpTestResultView, McpModesBanner, MCP_TRANSPORT_HINTS } = await loadModule<typeof import("../src/components/ToolsSettings.tsx")>("/src/components/ToolsSettings.tsx");
  const ok: McpServerTestResult = { ok: true, message: "Koblet til MCP-serveren (2 verktøy).", serverName: "demo", serverVersion: "1.2.3",
    tools: [{ name: "les_fil", description: "Leser en fil" }, { name: "skriv_fil" }] };
  const html = render(McpTestResultView, { result: ok });
  assert.match(html, /data-state="ok"/);
  assert.match(html, /Tilkoblet/);
  assert.match(html, /demo v1\.2\.3/);
  assert.match(html, /2 verktøy/);
  assert.match(html, /Vis verktøy \(2\)/);
  assert.match(html, /<code>les_fil<\/code><span>Leser en fil<\/span>/);
  const warned = render(McpTestResultView, { result: { ok: true, status: 405, message: "Svarte", warning: "Fullførte ikke tools/list" } });
  assert.match(warned, /data-state="warning"/);
  assert.match(warned, /HTTP 405/);
  assert.doesNotMatch(warned, /Vis verktøy/);
  const failed = render(McpTestResultView, { result: { ok: false, message: "Fant ikke den kjørbare filen." } });
  assert.match(failed, /data-state="error"/);
  assert.match(failed, /role="alert"/);
  const banner = render(McpModesBanner, {});
  assert.match(banner, /Automatisk og Full tilgang/);
  assert.match(banner, /Spør først og Planmodus/);
  assert.match(MCP_TRANSPORT_HINTS.sse, /Codex og Pi hopper over/);
  assert.match(MCP_TRANSPORT_HINTS.stdio, /Antigravity, Claude, Codex og Pi/);
});

test("Tools settings wire import, .mcp.json, per-row results and the composer pill", () => {
  const tools = source("../src/components/ToolsSettings.tsx");
  assert.match(tools, /Importer JSON/);
  assert.match(tools, /Hent fra \.mcp\.json/);
  assert.match(tools, /api\.readWorkspaceFile\(projectId, "\.mcp\.json"\)/);
  assert.match(tools, /api\.addMcpServer\(\{ \.\.\.input, projectId: projectId \?\? null \}\)/);
  assert.match(tools, /Kun ACP\/Claude/);
  assert.match(tools, /results\[server\.id\] && <McpTestResultView/);
  assert.match(tools, /MCP_SERVERS_CHANGED_EVENT/);
  const composer = source("../src/components/Composer.tsx");
  assert.match(composer, /mcpStatus\(mcp\.names, permissionMode, planMode\)/);
  assert.match(composer, /onClick=\{onOpenMcpSettings\}/);
  assert.match(source("../src/App.tsx"), /onOpenMcpSettings=\{\(\) => show\(\{ kind: "settings", section: "tools" \}\)\}/);
});
