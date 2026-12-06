import test from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { McpServerConfig, McpServerTestResult } from "../../shared/protocol.ts";
import { MCP_CLIENT_INFO, parseServerInfo, parseTools, probeHttp, probeStdio, redactSecrets, stderrHint } from "../src/mcp-probe.ts";
import { fixture } from "./platform-fixture.ts";

/** A tiny newline-delimited JSON-RPC MCP server with startup noise and two pages of tools. */
const STDIO_SERVER = String.raw`
process.stdout.write("Starter demo-server …\n");
process.stderr.write("logg: klar\n");
let buffer = "";
const seen = [];
process.stdin.setEncoding("utf8");
process.stdin.on("data", chunk => {
  buffer += chunk;
  let index;
  while ((index = buffer.indexOf("\n")) >= 0) {
    const line = buffer.slice(0, index); buffer = buffer.slice(index + 1);
    if (!line.trim()) continue;
    const message = JSON.parse(line);
    seen.push(message.method);
    const reply = result => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: message.id, result }) + "\n");
    if (message.method === "initialize") {
      if (message.params.clientInfo.name !== "agentic-code") process.exit(9);
      // A server-initiated ping the client must answer.
      process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: "srv-1", method: "ping" }) + "\n");
      reply({ protocolVersion: message.params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: "demo", version: "1.2.3" } });
    } else if (message.method === "tools/list") {
      if (!seen.includes("notifications/initialized")) process.exit(8);
      if (!message.params.cursor) reply({ tools: [{ name: "les_fil", description: "Leser  en\nfil" }, { nope: true }], nextCursor: "side-2" });
      else reply({ tools: [{ name: "skriv_fil" }] });
    }
  }
});
`;

async function stubDir(t: import("node:test").TestContext) {
  const dir = await mkdtemp(join(tmpdir(), "ac-mcp-probe-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const server = join(dir, "server.cjs");
  await writeFile(server, STDIO_SERVER);
  return { dir, server };
}

test("parsers keep server info and valid tools only", () => {
  assert.deepEqual(parseServerInfo({ serverInfo: { name: " x ", version: "2" }, capabilities: { tools: {} }, protocolVersion: "2025-03-26" }),
    { serverName: "x", serverVersion: "2", protocolVersion: "2025-03-26", hasTools: true });
  assert.equal(parseServerInfo({ capabilities: { prompts: {} } }).hasTools, false);
  assert.equal(parseServerInfo({}).hasTools, true);
  assert.deepEqual(parseTools({ tools: [{ name: "a", description: "  b \n c " }, { name: "" }, null, { name: 3 }], nextCursor: "n" }),
    { tools: [{ name: "a", description: "b c" }], nextCursor: "n" });
  assert.deepEqual(parseTools(null), { tools: [] });
  assert.equal(redactSecrets("token=abcd1234\u0007 ok", ["abcd1234"]), "token=••• ok");
  assert.equal(stderrHint("første\n\n  Feil: hemmelig-verdi  \n", ["hemmelig-verdi"]), "Feil: •••");
  assert.deepEqual(MCP_CLIENT_INFO, { name: "agentic-code", version: "0.1.0" });
});

test("stdio probe completes initialize + tools/list across pages and ignores startup noise", async t => {
  const { server } = await stubDir(t);
  const result = await probeStdio({ command: process.execPath, args: [server], env: process.env });
  assert.deepEqual(result, {
    ok: true, message: "Koblet til MCP-serveren (2 verktøy).", serverName: "demo", serverVersion: "1.2.3",
    tools: [{ name: "les_fil", description: "Leser en fil" }, { name: "skriv_fil" }],
  });
});

test("stdio probe reports an early exit with a redacted stderr hint", async () => {
  const result = await probeStdio({
    command: process.execPath, args: ["-e", "console.error('Ugyldig nøkkel sk-hemmelig-123'); process.exit(3)"],
    env: process.env, secrets: ["sk-hemmelig-123"],
  });
  assert.equal(result.ok, false);
  assert.match(result.message, /avsluttet \(kode 3\) før håndtrykket/);
  assert.match(result.message, /Ugyldig nøkkel •••/);
  assert.ok(!result.message.includes("sk-hemmelig-123"));
});

test("stdio probe reports a JSON-RPC initialize error", async () => {
  const script = `process.stdin.on("data", d => { const m = JSON.parse(String(d).split("\\n")[0]);
    process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: m.id, error: { code: -32602, message: "Ukjent protokoll" } }) + "\\n"); });`;
  const result = await probeStdio({ command: process.execPath, args: ["-e", script], env: process.env });
  assert.deepEqual(result, { ok: false, message: "MCP-serveren avviste initialize: Ukjent protokoll" });
});

test("stdio probe times out and kills a silent process", async () => {
  const started = Date.now();
  const result = await probeStdio({ command: process.execPath, args: ["-e", "setInterval(() => {}, 1000)"], env: process.env, timeoutMs: 300 });
  assert.equal(result.ok, false);
  assert.match(result.message, /svarte ikke innen/);
  assert.ok(Date.now() - started < 3_000, "the probe must not wait for the process forever");
});

test("stdio probe explains a command that cannot start", async () => {
  const result = await probeStdio({ command: join(tmpdir(), "finnes-ikke-mcp"), args: [], env: process.env });
  assert.equal(result.ok, false);
  assert.match(result.message, /Kunne ikke starte MCP-serveren/);
});

async function httpServer(t: import("node:test").TestContext, handler: (req: IncomingMessage, res: ServerResponse, body: string) => void) {
  const server = createServer((req, res) => {
    let body = "";
    req.on("data", chunk => { body += chunk; });
    req.on("end", () => handler(req, res, body));
  });
  server.listen(0, "127.0.0.1");
  t.after(() => { server.closeAllConnections(); server.close(); });
  await once(server, "listening");
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  return `http://127.0.0.1:${address.port}/mcp`;
}

test("Streamable HTTP probe handles JSON and SSE replies, sessions and secret headers", async t => {
  const calls: Array<{ method: string; rpc?: string; session?: string; version?: string; auth?: string }> = [];
  const url = await httpServer(t, (req, res, body) => {
    const rpc = body ? JSON.parse(body) : undefined;
    calls.push({ method: req.method!, rpc: rpc?.method, session: req.headers["mcp-session-id"] as string | undefined,
      version: req.headers["mcp-protocol-version"] as string | undefined, auth: req.headers.authorization });
    if (req.headers.authorization !== "Bearer topp-hemmelig") return res.writeHead(401).end();
    if (req.method === "DELETE") return res.writeHead(204).end();
    if (rpc.method === "initialize") {
      assert.match(String(req.headers.accept), /application\/json/);
      assert.match(String(req.headers.accept), /text\/event-stream/);
      return res.writeHead(200, { "Content-Type": "application/json", "Mcp-Session-Id": "okt-1" }).end(JSON.stringify({
        jsonrpc: "2.0", id: rpc.id, result: { protocolVersion: "2025-03-26", capabilities: { tools: {} }, serverInfo: { name: "web", version: "0.9" } },
      }));
    }
    if (rpc.method === "notifications/initialized") return res.writeHead(202).end();
    res.writeHead(200, { "Content-Type": "text/event-stream" });
    res.write(": keepalive\n\n");
    res.write(`event: message\ndata: ${JSON.stringify({ jsonrpc: "2.0", method: "notifications/message", params: {} })}\n\n`);
    res.end(`data: ${JSON.stringify({ jsonrpc: "2.0", id: rpc.id, result: { tools: [{ name: "søk", description: "Søker" }] } })}\n\n`);
  });
  const result = await probeHttp({ url, headers: { Authorization: "Bearer topp-hemmelig" }, secrets: ["Bearer topp-hemmelig"] });
  assert.deepEqual(result, {
    ok: true, status: 200, serverName: "web", serverVersion: "0.9", tools: [{ name: "søk", description: "Søker" }],
    message: "Koblet til MCP-serveren (1 verktøy).",
  });
  assert.deepEqual(calls.map(({ method, rpc }) => rpc ?? method), ["initialize", "notifications/initialized", "tools/list", "DELETE"]);
  assert.equal(calls[0].session, undefined);
  assert.ok(calls.slice(1).every(call => call.session === "okt-1" && call.version === "2025-03-26"));
});

test("HTTP probe falls back to reachability with a warning for legacy endpoints", async t => {
  const url = await httpServer(t, (_req, res) => res.writeHead(405).end());
  const result = await probeHttp({ url, headers: {} });
  assert.equal(result.ok, true);
  assert.equal(result.status, 405);
  assert.match(result.message, /fullførte ikke tools\/list/);
  assert.match(result.warning ?? "", /JSON-RPC/);
  assert.equal(result.tools, undefined);

  const html = await httpServer(t, (_req, res) => res.writeHead(200, { "Content-Type": "text/html" }).end("<h1>Hei</h1>"));
  const page = await probeHttp({ url: html, headers: {} });
  assert.equal(page.ok, true);
  assert.ok(page.warning);
});

test("HTTP probe reports rejected credentials, unreachable hosts and timeouts", async t => {
  const denied = await httpServer(t, (_req, res) => res.writeHead(401).end());
  const result = await probeHttp({ url: denied, headers: { Authorization: "Bearer feil" } });
  assert.deepEqual({ ok: result.ok, status: result.status }, { ok: false, status: 401 });
  assert.match(result.message, /Sjekk HTTP-hodene/);
  assert.ok(!result.message.includes("Bearer feil"));

  const closed = createServer();
  closed.listen(0, "127.0.0.1");
  await once(closed, "listening");
  const port = (closed.address() as { port: number }).port;
  await new Promise(resolve => closed.close(resolve));
  assert.deepEqual(await probeHttp({ url: `http://127.0.0.1:${port}/mcp`, headers: {} }), { ok: false, message: "Kunne ikke koble til MCP-serveren." });

  const silent = await httpServer(t, () => {});
  const slow = await probeHttp({ url: silent, headers: {}, timeoutMs: 300 });
  assert.equal(slow.ok, false);
  assert.match(slow.message, /svarte ikke innen/);
});

test("POST /mcp-servers/:id/test runs the real handshake for stdio servers", async t => {
  const { json } = await fixture(t);
  const { server } = await stubDir(t);
  const created = await json<McpServerConfig>("/mcp-servers", "POST", {
    name: "Demo", transport: "stdio", command: process.execPath, args: [server], env: { DEMO_TOKEN: "hemmelig-demo" },
  }, 201);
  const result = await json<McpServerTestResult>(`/mcp-servers/${created.id}/test`, "POST");
  assert.equal(result.ok, true);
  assert.equal(result.serverName, "demo");
  assert.deepEqual(result.tools?.map(({ name }) => name), ["les_fil", "skriv_fil"]);
  const missing = await json<McpServerConfig>("/mcp-servers", "POST", { name: "Borte", transport: "stdio", command: "finnes-ikke-mcp-xyz" }, 201);
  assert.deepEqual(await json(`/mcp-servers/${missing.id}/test`, "POST"), { ok: false, message: "Fant ikke den kjørbare filen." });
});
