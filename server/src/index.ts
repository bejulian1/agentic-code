import { randomUUID } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { homedir, tmpdir } from "node:os";
import { dirname, extname, join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import metadata from "../../package.json" with { type: "json" };
import { worktreeBranchName } from "../../shared/worktrees.ts";
import { ANTIGRAVITY_API_KEY, type ApiError, type Project, type Thread, type WsServerEvent } from "../../shared/protocol.ts";
import { AntigravityRuntime } from "./agents/antigravity.ts";
import { sweepMcpDirectories } from "./agents/native-cli.ts";
import { AuthSessions } from "./agents/auth-sessions.ts";
import { AgentRegistry } from "./agents.ts";
import { AppStore } from "./db.ts";
import { createGitWorktree, GitConflictError, GitInputError, removeGitWorktree, rollbackGitWorktree } from "./git.ts";
import { cleanWorktree } from "./maintenance.ts";
import { sweepTombstones } from "./http/provider-instances.ts";
import { handlePlatformRoute } from "./http/platform-routes.ts";
import { handleThreadPowerRoute } from "./http/thread-power-routes.ts";
import { handleProjectsAndGitRoute, runProjectAction } from "./http/projects-git-routes.ts";
import { handleStorageRoute } from "./http/storage-routes.ts";
import { handleThreadsAndAgentsRoute } from "./http/threads-agents-routes.ts";
import { McpBridge } from "./mcp-bridge.ts";
import { Subagents } from "./subagents.ts";
import { TurnRunner } from "./runner.ts";
import { AppError, type NewThread } from "./store-types.ts";
import { Terminals } from "./terminal.ts";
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
  const limit = req.method === "PUT" && /^\/api\/projects\/[^/]+\/files\/content(?:\?|$)/.test(req.url ?? "") ? 13 * 1024 ** 2 : 2 * 1024 ** 2;
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > limit) throw new AppError(413, "body_too_large", "Forespørselen inneholder for mye data.");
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
  antigravityFetcher?: typeof fetch;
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
  const memoryDir = dbPath === ":memory:" ? mkdtempSync(join(tmpdir(), "agentic-code-")) : undefined;
  const dataDir = memoryDir ?? dirname(dbPath);
  sweepMcpDirectories();
  const store = new AppStore(dbPath, dataDir);
  sweepTombstones(store);
  const antigravity = new AntigravityRuntime({
    managedRoot: join(dataDir, "tools", "antigravity-acp"), profileRoot: join(dataDir, "profiles", "antigravity"),
    fetcher: options.antigravityFetcher,
    onStatus: runtime => {
      if (closing) return;
      if (!runtime.installing && !runtime.installError) {
        agents.invalidate("acp:antigravity");
        if (!closing) void agents.probeAgent("acp:antigravity", store.getSettings().enabledAgents).then(agent => {
          if (!closing) hub.broadcastGlobal({ type: "agent.updated", agent });
        }).catch(() => {});
      }
      hub.broadcastGlobal({ type: "antigravity.runtime", runtime });
    },
  });
  const agents: AgentRegistry = new AgentRegistry(() => store.getRuntimeSettings(), antigravity, () => store.secrets.get(ANTIGRAVITY_API_KEY));
  const server = createServer();
  const terminals = new Terminals((event, threadId) => hub.broadcastTerminal(event, threadId));
  const runner: TurnRunner = new TurnRunner(store, {
    agents, onError: () => console.warn("Kunne ikke fullføre en operasjon i den aktive turen."),
    broadcastGlobal: event => hub.broadcastGlobal(event),
    broadcastThread: (id, event) => hub.broadcastThread(id, event),
    attachments: store.attachments,
    saveCheckpoint: checkpoint => store.saveCheckpoint(checkpoint),
    releaseMcp: id => mcpBridge.revokeToken(id),
    bridgeServer: id => {
      const address = server.address();
      if (!address || typeof address === "string") throw new Error("HTTP-serveren lytter ikke.");
      const hostname = address.family === "IPv6" ? "[::1]" : "127.0.0.1";
      return mcpBridge.serverForThread(id, `http://${hostname}:${address.port}`);
    },
    mcpServers: id => {
      const thread = store.getThread(id);
      if (!thread) return [];
      const project = store.getProject(thread.projectId);
      return project && !thread.planMode && thread.permissionMode !== "ask" ? store.mcpServers.forProject(project.id, thread.worktreePath ?? project.path) : [];
    },
  });
  const hub = new WebSocketHub(server, store, runner, terminals);
  const broadcast = (event: WsServerEvent) => {
    if (event.type === "thread.deleted") {
      void terminals.removeWhere(session => session.threadId === event.threadId).catch(() => {});
    } else if (event.type === "project.deleted") {
      void terminals.removeWhere(session => session.projectId === event.projectId).catch(() => {});
    }
    hub.broadcastGlobal(event);
  };
  const auth = new AuthSessions(agents, () => store.getSettings().enabledAgents, agent => hub.broadcastGlobal({ type: "agent.updated", agent }), terminals);
  const creatingWorktrees = new Map<string, number>();
  async function createThread(input: NewThread, project: Project, base?: string) {
    if (runner.isProjectLocked(project.id)) throw new AppError(409, "workspace_busy", "Arbeidsområdet oppdateres.");
    if (input.workspaceMode !== "worktree") return store.createThread(input);
    creatingWorktrees.set(project.id, (creatingWorktrees.get(project.id) ?? 0) + 1);
    try {
      const settings = store.getSettings();
      const name = input.branch ?? worktreeBranchName(settings.worktreePrefix ?? "ac/", input.title ?? "Tråd",
        randomUUID().slice(0, 8), settings.branchNamingTemplate);
      const { path, branch } = await createGitWorktree(base ?? project.path, name, undefined, {
        location: settings.worktreeLocation,
        // Only brand-new threads start from the remote; forks and subagents must keep the parent's local commits.
        startFromRemote: base === undefined && !input.parentThreadId && (settings.worktreeStartFromRemote ?? true),
      });
      let thread;
      try {
        if (settings.worktreeSetupScript?.trim()) {
          const result = await runProjectAction({ id: "worktree-setup", name: "Oppsettsskript", command: settings.worktreeSetupScript }, path);
          if (result.exitCode !== 0) throw new AppError(409, "worktree_setup_failed", `Oppsettsskriptet avsluttet med kode ${result.exitCode}.`);
        }
        thread = store.createThread({ ...input, branch, worktreePath: path });
      } catch (error) {
        await rollbackGitWorktree(project.path, path, branch).catch(() => {});
        throw error;
      }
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

  async function pruneWorktree(thread: Thread) {
    const path = thread.worktreePath;
    const settings = store.getSettings();
    if (!path || !(settings.worktreeAutoPrune || settings.worktreeCleanupDeletedThreads) || creatingWorktrees.has(thread.projectId)) return;
    const project = store.getProject(thread.projectId);
    if (!project) return;
    await runner.withIdleProject(project.id, async () => {
      if (store.listThreads(project.id).some(other => other.worktreePath === path)) return;
      if (terminals.list().some(session => session.cwd === path && !session.exited)) return;
      if (settings.worktreeCleanupDeletedThreads && !await cleanWorktree(path, settings.worktreeKeepLocalChanges)) return;
      await removeGitWorktree(project.path, path);
      await terminals.removeWhere(session => session.cwd === path);
      broadcast({ type: "git.changed", projectId: project.id });
    }).catch(() => undefined);
  }

  function settleInactiveThreads() {
    const days = store.getSettings().sidebarAutoSettleDays;
    if (!days) return;
    const now = Date.now();
    for (const thread of store.listThreads()) {
      if (thread.archived || thread.pinned || thread.unread || thread.running || thread.awaitingApproval
        || (thread.snoozedUntil ?? 0) > now || now - thread.updatedAt < days * 86_400_000) continue;
      const updated = store.updateThread(thread.id, { archived: true });
      if (updated) broadcast({ type: "thread.updated", thread: updated });
    }
  }

  const subagents = new Subagents(store, runner, agents, createThread, broadcast, hub.broadcastThread,
    () => console.warn("Kunne ikke oppdatere en delegert oppgave."));
  const mcpBridge = new McpBridge(store, runner, subagents);
  subagents.recover();
  settleInactiveThreads();
  const autoSettle = setInterval(settleInactiveThreads, 60_000);
  autoSettle.unref();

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
        hub.broadcastGlobal({ type: "settings.updated", settings: store.getPublicSettings() });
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
        const ctx = { req, res, url: new URL(raw, "http://localhost"), store, readJson, sendJson, sendError, broadcast };
        const version = metadata.version;
        if (await handleProjectsAndGitRoute({ ...ctx,
          projectBusy: id => creatingWorktrees.has(id) || runner.isProjectLocked(id) || store.listThreads(id).some(t => runner.isRunning(t.id)),
          withIdleProject: (id, action) => runner.withIdleProject(id, action),
          onWorktreeRemoved: path => terminals.removeWhere(session => session.cwd === path),
        })) return;
        if (await handlePlatformRoute({ ...ctx, agents, auth, terminals, runner, version, creatingWorktrees, wsClients: hub.clientCount })) return;
        if (await handleThreadPowerRoute({ ...ctx, runner, subagents, createThread, broadcastThread: hub.broadcastThread })) return;
        if (handleStorageRoute({ ...ctx, version, isRunning: id => {
          const thread = store.getThread(id);
          return runner.isRunning(id) || Boolean(thread && runner.isProjectLocked(thread.projectId));
        }, revokeToken: id => mcpBridge.revokeToken(id) })) return;
        if (await handleThreadsAndAgentsRoute({ ...ctx, agents, auth, runner, mcpBridge, createThread, pruneWorktree, version })) return;
      } else if (!/^\/ws(?:\/|$)/.test(path)) {
        return await serveWeb(req, res, root, path);
      }
      sendError(res, 404, "not_found", "Ukjent endepunkt.");
    } catch (error) {
      if (res.headersSent) return res.destroy();
      if (error instanceof SyntaxError) sendError(res, 400, "invalid_json", "Ugyldig JSON i forespørselen.");
      else if (error instanceof AppError) sendError(res, error.status, error.code, error.message);
      else sendError(res, 500, "internal_error", "Kunne ikke fullføre forespørselen.");
    }
  });

  const closeHttp = server.close.bind(server);
  function close(callback?: (error?: Error) => void) {
    if (!closing) {
      clearInterval(autoSettle);
      hub.close();
      const drained = new Promise<void>((resolve, reject) => closeHttp(error =>
        error && (error as NodeJS.ErrnoException).code !== "ERR_SERVER_NOT_RUNNING" ? reject(error) : resolve()));
      closing = Promise.all([runner.close(), auth.close(), agents.close(), antigravity.close(), terminals.close(), drained]).then(() => {
        store.close();
        for (const directory of [testDir, memoryDir]) if (directory) rmSync(directory, { recursive: true, force: true });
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
