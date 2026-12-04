import { randomUUID } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { homedir, tmpdir } from "node:os";
import { dirname, extname, join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import metadata from "../../package.json" with { type: "json" };
import type { ApiError, Project } from "../../shared/protocol.ts";
import { AuthSessions } from "./agents/auth-sessions.ts";
import { AgentRegistry } from "./agents.ts";
import { AppStore } from "./db.ts";
import { createGitWorktree, GitConflictError, GitInputError } from "./git.ts";
import { handleProjectsAndGitRoute } from "./http/projects-git-routes.ts";
import { handleStorageRoute } from "./http/storage-routes.ts";
import { handleThreadsAndAgentsRoute } from "./http/threads-agents-routes.ts";
import { McpBridge } from "./mcp-bridge.ts";
import { TurnRunner } from "./runner.ts";
import { AppError, type NewThread } from "./store-types.ts";
import { WebSocketHub } from "./ws.ts";

const webDist = fileURLToPath(new URL("../../web/dist", import.meta.url));
const favicon = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><rect width="32" height="32" rx="7" fill="#252b55"/><path d="m8 10 6 6-6 6m10 0h6" fill="none" stroke="#b0bbff" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"/></svg>';
const mime: Record<string, string> = {
  ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8", ".json": "application/json", ".svg": "image/svg+xml",
  ".png": "image/png", ".ico": "image/x-icon", ".woff2": "font/woff2",
};

function sendJson(res: ServerResponse, status: number, body: unknown) {
  res.writeHead(status, { "Content-Type": "application/json", "Cache-Control": "no-store" }).end(JSON.stringify(body));
}

function sendError(res: ServerResponse, status: number, code: string, message: string) {
  sendJson(res, status, { error: { code, message } } satisfies ApiError);
}

async function readJson(req: IncomingMessage) {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > 2 * 1024 * 1024) throw new AppError(413, "body_too_large", "Forespørselen inneholder for mye data.");
    chunks.push(chunk);
  }
  return JSON.parse(Buffer.concat(chunks).toString("utf8"));
}

async function serveWeb(req: IncomingMessage, res: ServerResponse, root: string, path: string) {
  if (req.method !== "GET" && req.method !== "HEAD") {
    res.setHeader("Allow", "GET, HEAD");
    return sendError(res, 405, "method_not_allowed", "HTTP-metoden støttes ikke.");
  }
  if (path === "/favicon.svg" || path === "/favicon.ico") {
    return res.writeHead(200, {
      "Content-Type": "image/svg+xml", "Content-Length": Buffer.byteLength(favicon),
      "Cache-Control": "public, max-age=86400", "X-Content-Type-Options": "nosniff",
    }).end(req.method === "HEAD" ? undefined : favicon);
  }
  const file = resolve(root, "." + path);
  if (file !== root && !file.startsWith(root + sep)) return sendError(res, 404, "not_found", "Fant ikke filen.");
  async function serve(asset: string) {
    const data = await readFile(asset);
    res.writeHead(200, {
      "Content-Type": mime[extname(asset)] ?? "application/octet-stream",
      "Content-Length": data.byteLength, "X-Content-Type-Options": "nosniff",
    }).end(req.method === "HEAD" ? undefined : data);
  }
  try {
    if (path !== "/") {
      try { return await serve(file); }
      catch (error) {
        if (!["ENOENT", "EISDIR", "ENOTDIR"].includes((error as NodeJS.ErrnoException).code ?? "")) throw error;
        if (extname(path)) return sendError(res, 404, "not_found", "Fant ikke filen.");
      }
    }
    await serve(join(root, "index.html"));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    sendError(res, 503, "build_missing", "Kjør npm run build for å bygge nettappen.");
  }
}

interface ServerOptions {
  dbPath?: string;
  port?: number;
  host?: string;
  webDistDir?: string;
  skipStartupAutoDetect?: boolean;
}

export function createAppServer(options: ServerOptions | string = {}) {
  // The original HTTP factory also accepted the web directory directly.
  if (typeof options === "string") options = { webDistDir: options };
  const { host = "127.0.0.1", port = Number(process.env.PORT ?? 4321), webDistDir = webDist } = options;
  if (!Number.isInteger(port) || port < 0 || port > 65535) throw new Error("PORT må være mellom 0 og 65535.");
  const testDir = !options.dbPath && !process.env.AGENTIC_CODE_DATA_DIR &&
    (process.env.NODE_TEST_CONTEXT || process.env.NODE_ENV === "test") ? mkdtempSync(join(tmpdir(), "agentic-code-")) : null;
  const dbPath = options.dbPath ?? join(process.env.AGENTIC_CODE_DATA_DIR || testDir || join(homedir(), ".local/share/agentic-code"), "agentic-code.db");
  if (dbPath !== ":memory:") mkdirSync(dirname(dbPath), { recursive: true, mode: 0o700 });
  const store = new AppStore(dbPath);
  const agents = new AgentRegistry(() => store.getSettings());
  const server = createServer();
  const runner: TurnRunner = new TurnRunner(store, {
    agents, broadcastGlobal: event => hub.broadcastGlobal(event),
    broadcastThread: (id, event) => hub.broadcastThread(id, event),
    mcpServers: id => {
      const address = server.address();
      if (!address || typeof address === "string") throw new Error("HTTP-serveren lytter ikke.");
      const hostname = address.family === "IPv6" ? "[::1]" : "127.0.0.1";
      return [mcpBridge.serverForThread(id, `http://${hostname}:${address.port}`)];
    },
  });
  const mcpBridge = new McpBridge(store, runner);
  const hub = new WebSocketHub(server, store, runner);
  const auth = new AuthSessions(agents, () => store.getSettings().enabledAgents, agent => hub.broadcastGlobal({ type: "agent.updated", agent }));
  const creatingWorktrees = new Map<string, number>();
  async function createThread(input: NewThread, project: Project) {
    if (input.workspaceMode !== "worktree") return store.createThread(input);
    creatingWorktrees.set(project.id, (creatingWorktrees.get(project.id) ?? 0) + 1);
    try {
      const { path, branch } = await createGitWorktree(project.path, input.branch ?? (store.getSettings().worktreePrefix ?? "ac/") + randomUUID());
      const thread = store.createThread({ ...input, branch, worktreePath: path });
      hub.broadcastGlobal({ type: "git.changed", projectId: project.id });
      return thread;
    } catch (error) {
      if (error instanceof GitInputError) throw new AppError(400, "invalid_branch", error.message);
      if (error instanceof GitConflictError) throw new AppError(409, "git_conflict", error.message);
      if (typeof (error as NodeJS.ErrnoException).code === "number") throw new AppError(409, "git_failed", "Git kunne ikke opprette arbeidstreet.");
      throw error;
    } finally {
      const remaining = creatingWorktrees.get(project.id)! - 1;
      if (remaining) creatingWorktrees.set(project.id, remaining);
      else creatingWorktrees.delete(project.id);
    }
  }

  const root = resolve(webDistDir);
  let closing: Promise<void> | undefined;
  if (!options.skipStartupAutoDetect) {
    server.once("listening", () => {
      void agents.autoDetectAgents(store.getSettings().enabledAgents, (agent) => {
        if (closing || !agent.installed || agent.id === "demo") return;
        const enabled = store.getSettings().enabledAgents.includes(agent.id);
        hub.broadcastGlobal({ type: "agent.updated", agent: { ...agent, enabled } });
      }).then(({ agents: detected }) => {
        if (closing) return;
        const settings = store.getSettings();
        const fresh = detected.filter(({ id, ready }) => ready && id !== "demo" && !settings.autoEnabledAgents.includes(id)).map(({ id }) => id);
        if (!fresh.length) return;
        const enabledAgents = [...new Set([...settings.enabledAgents, ...fresh])];
        const updated = store.patchSettings({
          enabledAgents,
          autoEnabledAgents: [...settings.autoEnabledAgents, ...fresh],
          ...(settings.defaultAgentId === "demo" && { defaultAgentId: fresh[0] }),
        });
        hub.broadcastGlobal({ type: "settings.updated", settings: updated });
        for (const agent of agents.listAgents(updated.enabledAgents)) {
          if (fresh.includes(agent.id)) hub.broadcastGlobal({ type: "agent.updated", agent });
        }
      }).catch(() => {
        if (!closing) console.warn("Kunne ikke fullføre søket etter installerte agenter.");
      });
    });
  }
  server.on("request", async (req, res) => {
    try {
      if (closing) return sendError(res, 503, "server_stopping", "Serveren avsluttes.");
      const raw = req.url ?? "/";
      let path: string;
      try { path = decodeURIComponent(raw.split("?", 1)[0]); }
      catch { throw new AppError(400, "invalid_path", "Ugyldig sti i forespørselen."); }
      if (!path.startsWith("/") || path.startsWith("//") || /[\\\x00-\x1f]/.test(path) || path.split("/").some(part => part.startsWith("."))) {
        throw new AppError(400, "invalid_path", "Ugyldig sti i forespørselen.");
      }
      if (/^\/api(?:\/|$)/.test(path)) {
        const authority = req.headers.host ?? "";
        const localHost = /^(?:127\.0\.0\.1|localhost|\[::1\])(?::\d+)?$/i.test(authority);
        const localPeer = ["127.0.0.1", "::1", "::ffff:127.0.0.1"].includes(req.socket.remoteAddress ?? "");
        if (!localPeer || !localHost || (req.headers.origin !== undefined && req.headers.origin !== `http://${authority}`)) {
          throw new AppError(403, "invalid_origin", "API-et krever lokal opprinnelse.");
        }
        if (path === "/api/health" && (req.method === "GET" || req.method === "HEAD")) return sendJson(res, 200, { ok: true, version: metadata.version });
        const ctx = { req, res, url: new URL(raw, "http://localhost"), store, readJson, sendJson, sendError, broadcast: hub.broadcastGlobal };
        if (await handleProjectsAndGitRoute({ ...ctx, projectBusy: id => creatingWorktrees.has(id) || store.listThreads(id).some(t => runner.isRunning(t.id)) })) return;
        const version = metadata.version;
        if (handleStorageRoute({ ...ctx, version, isRunning: id => runner.isRunning(id), revokeToken: id => mcpBridge.revokeToken(id) })) return;
        if (await handleThreadsAndAgentsRoute({ ...ctx, agents, auth, runner, mcpBridge, createThread, version })) return;
      } else if (!/^\/ws(?:\/|$)/.test(path)) {
        return await serveWeb(req, res, root, path);
      }
      sendError(res, 404, "not_found", "Ukjent endepunkt.");
    } catch (error) {
      if (error instanceof AppError) sendError(res, error.status, error.code, error.message);
      else sendError(res, 500, "internal_error", "Kunne ikke fullføre forespørselen.");
    }
  });

  const closeHttp = server.close.bind(server);
  function close(callback?: (error?: Error) => void) {
    if (!closing) {
      hub.close();
      const drained = new Promise<void>((resolve, reject) => closeHttp(error =>
        error && (error as NodeJS.ErrnoException).code !== "ERR_SERVER_NOT_RUNNING" ? reject(error) : resolve()));
      closing = Promise.all([runner.close(), auth.close(), agents.close(), drained]).then(() => {
        store.close();
        if (testDir) rmSync(testDir, { recursive: true, force: true });
      });
    }
    if (callback) void closing.then(() => callback(), callback);
    return closing;
  }
  return Object.assign(server, { start: () => server.listen(port, host), close });
}

export function listenLocal() {
  const app = createAppServer();
  app.once("listening", () => {
    const address = app.address();
    if (address && typeof address !== "string") console.log(`Agentic Code lytter på http://127.0.0.1:${address.port}`);
  });
  app.start();
  return app;
}

if (import.meta.main) {
  const app = listenLocal();
  for (const signal of ["SIGINT", "SIGTERM"] as const) process.once(signal, () => { void app.close(); });
}
