/**
 * Real MCP handshakes for «Test» in Settings › Verktøy og MCP: `initialize`, `notifications/initialized` and
 * `tools/list` over stdio (newline-delimited JSON-RPC) or Streamable HTTP (JSON or `text/event-stream` replies).
 * Every probe is bounded in time and never returns secret values in its messages.
 */
import { spawn } from "node:child_process";
import type { McpServerTestResult, McpToolInfo } from "../../shared/protocol.ts";

export const MCP_PROTOCOL_VERSION = "2025-03-26";
export const MCP_CLIENT_INFO = { name: "agentic-code", version: "0.1.0" } as const;
export const MAX_PROBED_TOOLS = 200;
const MAX_TOOL_PAGES = 10;
const MAX_LINE_BYTES = 4 * 1024 * 1024;

type Json = Record<string, unknown>;
interface Handshake { serverName?: string; serverVersion?: string; tools: McpToolInfo[]; toolsSkipped?: boolean; toolsError?: string }

const isObject = (value: unknown): value is Json => !!value && typeof value === "object" && !Array.isArray(value);
const clip = (text: string, max: number) => text.length > max ? `${text.slice(0, max - 1)}…` : text;

/** Replaces every secret value (and control characters) so stderr hints and server errors stay safe to show. */
export function redactSecrets(text: string, secrets: readonly string[]): string {
  let safe = text;
  for (const secret of secrets) if (secret.length >= 4) safe = safe.split(secret).join("•••");
  // eslint-disable-next-line no-control-regex
  return safe.replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, "");
}

function initializeParams() {
  return { protocolVersion: MCP_PROTOCOL_VERSION, capabilities: {}, clientInfo: MCP_CLIENT_INFO };
}

/** `serverInfo.name` / `version` from an `initialize` result. */
export function parseServerInfo(result: unknown): { serverName?: string; serverVersion?: string; protocolVersion?: string; hasTools: boolean } {
  const info = isObject(result) && isObject(result.serverInfo) ? result.serverInfo : {};
  const text = (value: unknown) => typeof value === "string" && value.trim() ? clip(value.trim(), 120) : undefined;
  const capabilities = isObject(result) && isObject(result.capabilities) ? result.capabilities : undefined;
  return {
    serverName: text(info.name), serverVersion: text(info.version),
    protocolVersion: isObject(result) ? text(result.protocolVersion) : undefined,
    // Servers that leave out `capabilities` entirely still get asked for tools.
    hasTools: !capabilities || "tools" in capabilities,
  };
}

/** Tool names and descriptions from a `tools/list` result; malformed entries are skipped. */
export function parseTools(result: unknown): { tools: McpToolInfo[]; nextCursor?: string } {
  const list = isObject(result) && Array.isArray(result.tools) ? result.tools : [];
  const tools = list.flatMap((tool): McpToolInfo[] => {
    if (!isObject(tool) || typeof tool.name !== "string" || !tool.name.trim()) return [];
    const description = typeof tool.description === "string" && tool.description.trim()
      ? clip(tool.description.trim().replace(/\s+/g, " "), 400) : undefined;
    return [{ name: clip(tool.name.trim(), 160), ...(description && { description }) }];
  });
  const cursor = isObject(result) && typeof result.nextCursor === "string" && result.nextCursor ? result.nextCursor : undefined;
  return { tools, ...(cursor && { nextCursor: cursor }) };
}

function rpcErrorText(error: unknown) {
  if (isObject(error) && typeof error.message === "string") return clip(error.message, 200);
  return "ukjent feil";
}

class ProbeError extends Error {}
class RpcError extends Error {}

/** Runs initialize → notifications/initialized → tools/list (with pagination) on any request function. */
async function handshake(
  request: (method: string, params: Json) => Promise<unknown>, notify: (method: string) => Promise<void>, secrets: readonly string[],
): Promise<Handshake> {
  let initialized: unknown;
  try {
    initialized = await request("initialize", initializeParams());
  } catch (error) {
    if (error instanceof RpcError) throw new ProbeError(`MCP-serveren avviste initialize: ${redactSecrets(error.message, secrets)}`);
    throw error;
  }
  const info = parseServerInfo(initialized);
  await notify("notifications/initialized");
  const result: Handshake = { serverName: info.serverName, serverVersion: info.serverVersion, tools: [] };
  if (!info.hasTools) return { ...result, toolsSkipped: true };
  let cursor: string | undefined;
  try {
    for (let page = 0; page < MAX_TOOL_PAGES && result.tools.length < MAX_PROBED_TOOLS; page++) {
      const listed = parseTools(await request("tools/list", cursor ? { cursor } : {}));
      result.tools.push(...listed.tools.slice(0, MAX_PROBED_TOOLS - result.tools.length));
      cursor = listed.nextCursor;
      if (!cursor) break;
    }
  } catch (error) {
    if (!(error instanceof RpcError)) throw error;
    result.toolsError = redactSecrets(error.message, secrets);
  }
  return result;
}

function success(handshake: Handshake, status?: number): McpServerTestResult {
  const { serverName, serverVersion, tools } = handshake;
  const base = { ok: true, ...(status !== undefined && { status }), ...(serverName && { serverName }), ...(serverVersion && { serverVersion }), tools };
  if (handshake.toolsError) {
    return { ...base, message: "Koblet til MCP-serveren, men tools/list feilet.", warning: `tools/list: ${handshake.toolsError}` };
  }
  if (handshake.toolsSkipped) {
    return { ...base, message: "Koblet til MCP-serveren (ingen verktøy).", warning: "Serveren oppgir ikke verktøy i sine capabilities." };
  }
  return { ...base, message: `Koblet til MCP-serveren (${tools.length} verktøy).` };
}

export interface StdioProbeOptions {
  command: string;
  args: readonly string[];
  env: NodeJS.ProcessEnv;
  cwd?: string;
  timeoutMs?: number;
  /** Values that must never appear in a returned message (env secrets). */
  secrets?: readonly string[];
}

/** Starts the stdio server, completes the handshake and always tears the process down again. */
export async function probeStdio({ command, args, env, cwd, timeoutMs = 6_000, secrets = [] }: StdioProbeOptions): Promise<McpServerTestResult> {
  const child = spawn(command, [...args], { cwd, env, stdio: ["pipe", "pipe", "pipe"], windowsHide: true });
  const pending = new Map<number, { resolve: (value: unknown) => void; reject: (error: Error) => void }>();
  let stdout = "";
  let stderr = "";
  let nextId = 1;
  let exited: { code: number | null; signal: NodeJS.Signals | null } | null = null;
  let failure: Error | null = null;
  const exit = new Promise<void>(resolve => child.once("exit", () => resolve()));

  const failAll = (error: Error) => {
    failure ??= error;
    for (const entry of pending.values()) entry.reject(error);
    pending.clear();
  };
  const write = (message: Json) => new Promise<void>((resolve, reject) => {
    if (failure) return reject(failure);
    child.stdin.write(JSON.stringify(message) + "\n", error => error ? reject(failure ?? new ProbeError("Kunne ikke skrive til MCP-serveren.")) : resolve());
  });
  const handle = (message: unknown) => {
    if (!isObject(message)) return;
    // Requests from the server (ping, roots/list …): answer so it does not wait on us.
    if (typeof message.method === "string" && message.id !== undefined) {
      const reply = message.method === "ping" ? { result: {} } : { error: { code: -32601, message: "Method not found" } };
      void write({ jsonrpc: "2.0", id: message.id, ...reply }).catch(() => {});
      return;
    }
    if (typeof message.id !== "number") return;
    const entry = pending.get(message.id);
    if (!entry) return;
    pending.delete(message.id);
    if ("error" in message) entry.reject(new RpcError(rpcErrorText(message.error)));
    else entry.resolve(message.result);
  };

  child.stdout.setEncoding("utf8");
  child.stderr.setEncoding("utf8");
  child.stdout.on("data", (chunk: string) => {
    stdout += chunk;
    let newline: number;
    while ((newline = stdout.indexOf("\n")) >= 0) {
      const line = stdout.slice(0, newline).trim();
      stdout = stdout.slice(newline + 1);
      if (!line.startsWith("{")) continue; // Startup banners and logs on stdout are not JSON-RPC.
      try { handle(JSON.parse(line)); } catch { /* Not JSON after all. */ }
    }
    if (stdout.length > MAX_LINE_BYTES) stdout = "";
  });
  child.stderr.on("data", (chunk: string) => { stderr = (stderr + chunk).slice(-4096); });
  child.stdin.on("error", () => {});
  child.once("error", error => failAll(new ProbeError(`Kunne ikke starte MCP-serveren: ${redactSecrets(error.message, secrets)}`)));
  child.once("exit", (code, signal) => { exited = { code, signal }; });
  // «close» waits for stdout to drain, so a reply written just before exiting is still read.
  child.once("close", (code, signal) => {
    failAll(new ProbeError(code === null ? `MCP-serveren ble stoppet (${signal ?? "ukjent signal"}) før håndtrykket var ferdig.`
      : `MCP-serveren avsluttet (kode ${code}) før håndtrykket var ferdig.`));
  });

  const request = (method: string, params: Json) => {
    const id = nextId++;
    const reply = new Promise<unknown>((resolve, reject) => pending.set(id, { resolve, reject }));
    reply.catch(() => {}); // A failed write rejects first; the reply's own rejection must not go unhandled.
    return write({ jsonrpc: "2.0", id, method, params }).then(() => reply);
  };
  const notify = (method: string) => write({ jsonrpc: "2.0", method });

  let timer: NodeJS.Timeout | undefined;
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      const seconds = Math.round(timeoutMs / 1000);
      const error = new ProbeError(`MCP-serveren svarte ikke innen ${seconds} s. Første oppstart (for eksempel npx som laster ned pakken) kan ta lengre tid – prøv igjen.`);
      failAll(error);
      reject(error);
    }, timeoutMs);
  });
  try {
    return success(await Promise.race([handshake(request, notify, secrets), deadline]));
  } catch (error) {
    const message = error instanceof Error ? error.message : "MCP-håndtrykket feilet.";
    const hint = stderrHint(stderr, secrets);
    return { ok: false, message: hint ? `${message} Siste melding fra serveren: «${hint}»` : message };
  } finally {
    clearTimeout(timer);
    child.stdin.end();
    if (!exited) {
      child.kill("SIGTERM");
      const killer = setTimeout(() => { if (!exited) child.kill("SIGKILL"); }, 1_000);
      await Promise.race([exit, new Promise(resolve => setTimeout(resolve, 1_500))]);
      clearTimeout(killer);
    }
    child.stdout.removeAllListeners("data");
    child.stderr.removeAllListeners("data");
  }
}

/** The last meaningful stderr line, shortened and with secrets removed. */
export function stderrHint(stderr: string, secrets: readonly string[]): string {
  const line = stderr.split(/\r?\n/).map(entry => entry.trim()).filter(Boolean).at(-1) ?? "";
  return clip(redactSecrets(line, secrets), 200);
}

export interface HttpProbeOptions {
  url: string;
  headers: Record<string, string>;
  timeoutMs?: number;
  secrets?: readonly string[];
}

/** Status codes that mean «this endpoint does not take Streamable HTTP POSTs» (legacy SSE, plain pages …). */
const NOT_STREAMABLE = new Set([404, 405, 406, 415]);

class NotStreamable extends Error {
  readonly status: number;
  constructor(status: number) { super("not streamable"); this.status = status; }
}

class HttpRejected extends Error {
  readonly status: number;
  constructor(status: number) { super("rejected"); this.status = status; }
}

/** Reads one JSON-RPC reply with `id` from a JSON body or an SSE stream (`data:` lines). */
async function readReply(response: Response, id: number): Promise<unknown> {
  const type = response.headers.get("content-type")?.toLowerCase() ?? "";
  const pick = (message: unknown): Json | undefined => {
    const list = Array.isArray(message) ? message : [message];
    return list.find((entry): entry is Json => isObject(entry) && entry.id === id && ("result" in entry || "error" in entry));
  };
  const settle = (message: Json) => {
    if ("error" in message) throw new RpcError(rpcErrorText(message.error));
    return message.result;
  };
  if (type.includes("application/json")) {
    const text = await response.text();
    let parsed: unknown;
    try { parsed = JSON.parse(text); } catch { throw new NotStreamable(response.status); }
    const message = pick(parsed);
    if (!message) throw new NotStreamable(response.status);
    return settle(message);
  }
  if (!type.includes("text/event-stream") || !response.body) {
    await response.body?.cancel().catch(() => {});
    throw new NotStreamable(response.status);
  }
  const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
  let buffer = "";
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (value) buffer += value;
      let boundary: RegExpExecArray | null;
      while ((boundary = /\r?\n\r?\n/.exec(buffer))) {
        const event = buffer.slice(0, boundary.index);
        buffer = buffer.slice(boundary.index + boundary[0].length);
        const data = event.split(/\r?\n/).filter(line => line.startsWith("data:")).map(line => line.slice(5).replace(/^ /, "")).join("\n");
        if (!data) continue;
        let parsed: unknown;
        try { parsed = JSON.parse(data); } catch { continue; }
        const message = pick(parsed);
        if (message) return settle(message);
      }
      if (buffer.length > MAX_LINE_BYTES) buffer = "";
      if (done) throw new NotStreamable(response.status);
    }
  } finally {
    await reader.cancel().catch(() => {});
  }
}

/**
 * Streamable HTTP probe. Endpoints that refuse the POST or answer without JSON-RPC (legacy SSE servers and plain
 * pages) fall back to a reachability check with a warning that the handshake was not completed.
 */
export async function probeHttp({ url, headers, timeoutMs = 5_000, secrets = [] }: HttpProbeOptions): Promise<McpServerTestResult> {
  const signal = AbortSignal.timeout(timeoutMs);
  let sessionId: string | undefined;
  let protocolVersion: string | undefined;
  let lastStatus: number | undefined;
  let nextId = 1;
  const post = (body: Json) => fetch(url, {
    method: "POST", redirect: "manual", signal,
    headers: {
      ...headers, Accept: "application/json, text/event-stream", "Content-Type": "application/json",
      ...(sessionId && { "Mcp-Session-Id": sessionId }), ...(protocolVersion && { "MCP-Protocol-Version": protocolVersion }),
    },
    body: JSON.stringify(body),
  });
  const request = async (method: string, params: Json) => {
    const id = nextId++;
    const response = await post({ jsonrpc: "2.0", id, method, params });
    lastStatus = response.status;
    if (!response.ok) {
      await response.body?.cancel().catch(() => {});
      if (NOT_STREAMABLE.has(response.status) && method === "initialize") throw new NotStreamable(response.status);
      throw new HttpRejected(response.status);
    }
    if (method === "initialize") {
      sessionId = response.headers.get("mcp-session-id") ?? undefined;
      const result = await readReply(response, id);
      protocolVersion = parseServerInfo(result).protocolVersion ?? MCP_PROTOCOL_VERSION;
      return result;
    }
    try {
      return await readReply(response, id);
    } catch (error) {
      // After a good initialize a reply without JSON-RPC is a tools/list failure, not a legacy endpoint.
      if (error instanceof NotStreamable) throw new RpcError("svaret var ikke JSON-RPC");
      throw error;
    }
  };
  const notify = async (method: string) => {
    const response = await post({ jsonrpc: "2.0", method });
    await response.body?.cancel().catch(() => {});
  };
  try {
    return success(await handshake(request, notify, secrets), lastStatus);
  } catch (error) {
    if (error instanceof NotStreamable) return reachability(url, headers, error.status);
    if (error instanceof HttpRejected) {
      const auth = error.status === 401 || error.status === 403;
      return { ok: false, status: error.status, message: auth
        ? `MCP-serveren avviste tilkoblingen (HTTP ${error.status}). Sjekk HTTP-hodene, for eksempel Authorization.`
        : `MCP-serveren svarte med HTTP ${error.status}.` };
    }
    if (error instanceof ProbeError) return { ok: false, ...(lastStatus !== undefined && { status: lastStatus }), message: error.message };
    if (signal.aborted) return { ok: false, message: `MCP-serveren svarte ikke innen ${Math.round(timeoutMs / 1000)} s.` };
    return { ok: false, message: "Kunne ikke koble til MCP-serveren." };
  } finally {
    // Ends the session the probe opened; failures here do not matter.
    if (sessionId) {
      await fetch(url, { method: "DELETE", redirect: "manual", signal: AbortSignal.timeout(1_000),
        headers: { ...headers, "Mcp-Session-Id": sessionId, ...(protocolVersion && { "MCP-Protocol-Version": protocolVersion }) } }).then(response => response.body?.cancel()).catch(() => {});
    }
  }
}

/** The older probe: does the URL answer at all? 405 counts, since Streamable HTTP servers may decline GET. */
async function reachability(url: string, headers: Record<string, string>, postStatus: number): Promise<McpServerTestResult> {
  const warning = "Endepunktet svarte over HTTP, men fullførte ikke JSON-RPC initialize og tools/list. Det kan være en eldre SSE-server; " +
    "verktøyene blir likevel tilgjengelige når en agent som støtter transporten kobler til.";
  try {
    const response = await fetch(url, { headers, redirect: "manual", signal: AbortSignal.timeout(5_000) });
    await response.body?.cancel().catch(() => {});
    const status = response.status;
    const ok = response.ok || status === 405;
    return ok
      ? { ok, status, message: "MCP-serveren svarte over HTTP, men fullførte ikke tools/list.", warning }
      : { ok, status, message: `MCP-serveren svarte med HTTP ${status}.` };
  } catch {
    return { ok: false, status: postStatus, message: "Kunne ikke koble til MCP-serveren." };
  }
}
