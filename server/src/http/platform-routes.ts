import type { IncomingMessage, ServerResponse } from "node:http";
import { ANTIGRAVITY_API_KEY, type McpServerPatch, type WsServerEvent } from "../../../shared/protocol.ts";
import { checkProviderIsolation } from "../agents/runtime.ts";
import { canonicalAgentId, type AgentRegistry } from "../agents.ts";
import type { AuthSessions } from "../agents/auth-sessions.ts";
import type { AppStore } from "../db.ts";
import { cleanupWorkspaces } from "../maintenance.ts";
import { diagnostics } from "../diagnostics.ts";
import { listWorkspaceFiles, readWorkspaceFile, searchWorkspaceFiles, writeWorkspaceFile, FileConflict, editorLimit } from "../files.ts";
import type { TurnRunner } from "../runner.ts";
import { validateSecretKey } from "../secrets.ts";
import { discoverSkills } from "../skills.ts";
import { AppError, getProject, getThread } from "../store-types.ts";
import type { Terminals } from "../terminal.ts";
import { array, fields, invalid, string, strings } from "./settings-patch.ts";
import { deleteInstance, resetInstanceProfile, saveInstance } from "./provider-instances.ts";
import { workspaceFor } from "./workspace.ts";

export interface PlatformContext {
  req: IncomingMessage;
  res: ServerResponse;
  url: URL;
  store: AppStore;
  readJson: (req: IncomingMessage) => unknown;
  sendJson: (res: ServerResponse, status: number, body: unknown) => void;
  broadcast: (event: WsServerEvent) => void;
}

interface Context extends PlatformContext {
  agents: AgentRegistry;
  auth: AuthSessions;
  terminals: Terminals;
  runner: TurnRunner;
  creatingWorktrees: ReadonlyMap<string, number>;
  wsClients: number;
  version: string;
}

const mcpFields = new Set(["name", "projectId", "transport", "command", "url", "args", "env", "headers", "enabled", "keepEnv", "keepHeaders"]);
function mcpPatch(input: unknown): McpServerPatch {
  const { name, projectId, transport, command, url, args, env, headers, enabled, keepEnv, keepHeaders } = fields(input, mcpFields);
  const result: McpServerPatch = {};
  if (name !== undefined) result.name = string(name, "MCP-navn").trim();
  if (projectId !== undefined) result.projectId = projectId === null ? null : string(projectId, "prosjekt-ID");
  if (transport !== undefined) {
    if (transport !== "stdio" && transport !== "http" && transport !== "sse") invalid("Ugyldig MCP-transport.");
    result.transport = transport;
  }
  if (command !== undefined) result.command = string(command, "MCP-kommando", 4_096).trim();
  if (url !== undefined) {
    const address = URL.parse(string(url, "MCP-adresse", 4_096));
    if (!address || !["http:", "https:"].includes(address.protocol) || address.username || address.password || address.hash ||
        [...address.searchParams.keys()].some(key => /token|secret|password|api.?key|credential|authorization/i.test(key))) {
      invalid("Oppgi en HTTP- eller HTTPS-adresse. Legg inn påloggingsinformasjon som HTTP-hoder.");
    }
    result.url = address.toString();
  }
  if (enabled !== undefined) {
    if (typeof enabled !== "boolean") invalid("Velg om MCP-serveren skal være aktivert.");
    result.enabled = enabled;
  }
  if (args !== undefined) result.args = array(args, "MCP-argumenter", entry => {
    if (typeof entry !== "string" || entry.length > 4_096 || entry.includes("\0")) invalid("Ugyldig MCP-argument.");
    return entry;
  });
  const map = (value: unknown, pattern: RegExp) => {
    const entries = Object.entries(fields(value));
    if (entries.length > 128) invalid("For mange MCP-verdier.");
    return Object.fromEntries(entries.map(([key, entry]) => {
      if (!pattern.test(key) || Object.hasOwn(Object.prototype, key)) invalid("Ugyldig navn på MCP-verdi.");
      if (entry === null) return [key, null];
      if (typeof entry !== "string" || entry.length > 32_768 || entry.includes("\0")) invalid("Ugyldig MCP-verdi.");
      return [key, entry];
    }));
  };
  if (keepEnv !== undefined) result.keepEnv = strings(keepEnv, "lagrede miljøvariabler", 128);
  if (keepHeaders !== undefined) result.keepHeaders = strings(keepHeaders, "lagrede HTTP-hoder", 128);
  if (env !== undefined) result.env = map(env, /^[a-z_][a-z_0-9]{0,127}$/i);
  if (headers !== undefined) {
    result.headers = map(headers, /^[a-z0-9!#$%&'*+.^_`|~-]{1,128}$/i);
    const values = Object.values(result.headers);
    if (values.some(value => value !== null && /[^\t\x20-\x7e\x80-\xff]/.test(value))) invalid("Ugyldig verdi for HTTP-hode.");
  }
  return result;
}

export async function handlePlatformRoute(ctx: Context): Promise<boolean> {
  const { url, req, res, store, agents, terminals, runner, auth, broadcast } = ctx;
  const path = url.pathname;
  const method = req.method;
  const json = (value: unknown, status = 200) => ctx.sendJson(res, status, value);
  const noContent = () => res.writeHead(204).end();
  const body = () => ctx.readJson(req);
  const secret = /^\/api\/secrets\/([^/]+)$/.exec(path);
  const mcp = /^\/api\/mcp-servers\/([^/]+)(\/test)?$/.exec(path);
  const terminal = /^\/api\/terminal\/sessions\/([^/]+)(?:\/(input|interrupt|resize|adopt))?$/.exec(path);
  const files = /^\/api\/projects\/([^/]+)\/(files(?:\/(?:search|content))?|file)$/.exec(path);
  const logout = /^\/api\/agents\/([^/]+)\/auth\/logout$/.exec(path);

  const instanceRoute = /^\/api\/agents\/instances(?:\/([^/]+))?$/.exec(path);
  if (instanceRoute && ((!instanceRoute[1] && method === "POST") || (instanceRoute[1] && (method === "PATCH" || method === "DELETE")))) {
    const id = instanceRoute[1] && decodeURIComponent(instanceRoute[1]);
    const input = method === "DELETE" ? undefined : await body();
    if (id && (runner.isAgentRunning(id) || auth.isActive(id) || agents.isProbing(id))) throw new AppError(409, "instance_busy", "Instansen er i bruk.");
    if (id && method === "DELETE") {
      deleteInstance(store, id);
      await auth.cancelAgent(id);
      noContent();
    } else json(saveInstance(store, input, id), method === "POST" ? 201 : 200);
    if (id) agents.invalidate(id);
    broadcast({ type: "settings.updated", settings: store.getPublicSettings() });
  } else if (path === "/api/agents/antigravity/runtime" && method === "GET") {
    json(await agents.antigravityStatus());
  } else if (path === "/api/agents/antigravity/install" && method === "POST") {
    agents.installAntigravity();
    json(await agents.antigravityStatus(false), 202);
  } else if (path === "/api/agents/antigravity/runtime" && method === "DELETE") {
    const ids = ["acp:antigravity", ...store.getSettings().providerInstances.filter(item => item.baseAgentId === "acp:antigravity").map(item => item.id)];
    if (ids.some(id => runner.isAgentRunning(id) || auth.isActive(id) || agents.isProbing(id))) {
      throw new AppError(409, "runtime_busy", "Stopp Antigravity-øktene før du fjerner kjøremiljøet.");
    }
    await agents.antigravity.remove();
    for (const id of ids) agents.invalidate(id);
    const runtime = await agents.antigravityStatus(false);
    broadcast({ type: "antigravity.runtime", runtime });
    json(runtime);
  } else if (logout && method === "POST") {
    const id = canonicalAgentId(decodeURIComponent(logout[1]));
    if (runner.isAgentRunning(id)) throw new AppError(409, "agent_busy", "Stopp aktive turer før du logger ut.");
    let removePrimaryKey = false;
    try { removePrimaryKey = await auth.logout(id); }
    catch (error) {
      if (!id.startsWith("inst:") || !(error instanceof AppError) || !["logout_failed", "logout_unavailable"].includes(error.code)) throw error;
      resetInstanceProfile(store, id);
    }
    if (id.startsWith("inst:")) {
      store.clearInstanceCredentials(id);
      agents.invalidate(id);
    }
    else if (removePrimaryKey) store.secrets.remove(ANTIGRAVITY_API_KEY);
    const settings = store.getPublicSettings();
    const agent = agents.listAgents(settings.enabledAgents).find(agent => agent.id === id);
    if (agent) broadcast({ type: "agent.updated", agent });
    broadcast({ type: "settings.updated", settings });
    noContent();
  } else if (path === "/api/secrets" && method === "GET") {
    json(store.secrets.list());
  } else if (secret && (method === "PUT" || method === "DELETE")) {
    const key = validateSecretKey(decodeURIComponent(secret[1]));
    let result;
    if (method === "PUT") {
      const value = string(fields(await body(), new Set(["value"])).value, "hemmelig verdi", 32_768);
      const environment = /^env\.(agent|custom|instance)\.(.+)\.([a-z_][a-z0-9_]*)$/i.exec(key);
      if (environment) {
        const [, scope, id, name] = environment;
        const instances = store.getSettings().providerInstances;
        const instance = scope === "instance" ? instances.find(item => item.id === id) : undefined;
        if (scope === "instance" && !instance) invalid("Ukjent leverandørinstans.");
        checkProviderIsolation(instance?.baseAgentId ?? canonicalAgentId(id), { envVars: { [name]: value } }, instance?.profileDir,
          instances.filter(item => item !== instance).map(item => item.profileDir));
      }
      result = store.secrets.put(key, value);
    } else store.secrets.remove(key);
    if (key === ANTIGRAVITY_API_KEY || key.startsWith("env.")) {
      if (key === ANTIGRAVITY_API_KEY) agents.invalidate("acp:antigravity");
      const settings = store.getPublicSettings();
      broadcast({ type: "settings.updated", settings });
      for (const agent of agents.listAgents(settings.enabledAgents)) broadcast({ type: "agent.updated", agent });
    }
    if (method === "PUT") json(result);
    else noContent();
  } else if (path === "/api/mcp-servers" && method === "GET") {
    const projectId = url.searchParams.get("projectId");
    if (projectId !== null) getProject(store, projectId);
    json(store.mcpServers.list(projectId ?? undefined));
  } else if ((path === "/api/mcp-servers" && method === "POST") || (mcp && !mcp[2] && method === "PATCH")) {
    const patch = mcpPatch(await body());
    if (patch.projectId) getProject(store, patch.projectId);
    json(store.mcpServers.save(patch, mcp && method === "PATCH" ? decodeURIComponent(mcp[1]) : undefined), method === "POST" ? 201 : 200);
  } else if (mcp && !mcp[2] && method === "DELETE") {
    store.mcpServers.delete(decodeURIComponent(mcp[1]));
    noContent();
  } else if (mcp?.[2] && method === "POST") {
    json(await store.mcpServers.test(decodeURIComponent(mcp[1]), id => getProject(store, id).path));
  } else if (path === "/api/skills" && method === "GET") {
    const projectId = url.searchParams.get("projectId");
    json(await discoverSkills(projectId === null ? undefined : getProject(store, projectId).path, store.getSettings().disabledSkills ?? []));
  } else if (path === "/api/skills/disabled" && method === "PATCH") {
    const { disabledSkills } = fields(await body(), new Set(["disabledSkills"]));
    store.patchSettings({ disabledSkills: strings(disabledSkills, "deaktiverte ferdigheter", 4_096) });
    const settings = store.getPublicSettings();
    broadcast({ type: "settings.updated", settings });
    json({ disabledSkills: settings.disabledSkills });
  } else if (files?.[2] === "files/content" && method === "PUT") {
    const project = getProject(store, decodeURIComponent(files[1]));
    const { path, content, threadId, expectedMtimeMs, expectedSize } = fields(await body(), new Set(["path", "content", "threadId", "expectedMtimeMs", "expectedSize"]));
    if ((expectedSize !== undefined && (typeof expectedSize !== "number" || !Number.isSafeInteger(expectedSize) || expectedSize < 0)) ||
        typeof content !== "string" || (expectedMtimeMs !== undefined && (typeof expectedMtimeMs !== "number" || !Number.isFinite(expectedMtimeMs)))) {
      invalid("Ugyldig filinnhold eller endringstid.");
    }
    const cwd = workspaceFor(store, project, threadId === undefined ? null : string(threadId, "tråd-ID"));
    try {
      json(await runner.withIdleWorkspace(project.id, cwd, () => writeWorkspaceFile(cwd, string(path, "filsti", 4096), content, expectedMtimeMs, expectedSize)));
      broadcast({ type: "git.changed", projectId: project.id });
    } catch (error) {
      if (!(error instanceof FileConflict)) throw error;
      json({ error: { code: error.code, message: error.message }, mtimeMs: error.mtimeMs }, 409);
    }
  } else if (files && method === "GET") {
    const project = getProject(store, decodeURIComponent(files[1]));
    const cwd = workspaceFor(store, project, url.searchParams.get("threadId"));
    const relative = url.searchParams.get("path") ?? "";
    if (files[2] === "files") {
      const depth = Number(url.searchParams.get("depth") ?? 2);
      if (!Number.isInteger(depth) || depth < 1 || depth > 8) invalid("Velg en mappedybde mellom 1 og 8.");
      json(await listWorkspaceFiles(cwd, relative, depth));
    } else if (files[2] === "file" || files[2] === "files/content") {
      json(await readWorkspaceFile(cwd, relative, files[2] === "file" ? undefined : editorLimit));
    } else {
      const query = url.searchParams.get("q") ?? "";
      if (query.length > 256) invalid("Søket etter filer er for langt.");
      const controller = new AbortController();
      const cancel = () => controller.abort();
      res.once("close", cancel);
      try {
        json(await searchWorkspaceFiles(cwd, query.trim(), controller.signal));
      } finally {
        res.off("close", cancel);
      }
    }
  } else if (path === "/api/terminal/sessions" && method === "POST") {
    const { threadId, projectId, command } = fields(await body(), new Set(["threadId", "projectId", "command"]));
    const thread = threadId === undefined || threadId === null ? undefined : getThread(store, string(threadId, "tråd-ID"));
    const project = getProject(store, projectId === undefined && thread ? thread.projectId : string(projectId, "prosjekt-ID"));
    if (runner.isProjectLocked(project.id)) throw new AppError(409, "workspace_busy", "Arbeidsområdet oppdateres.");
    json(terminals.create(project.id, thread?.id ?? null, workspaceFor(store, project, thread?.id ?? null),
      command === undefined ? undefined : string(command, "terminalkommando", 32_768)), 201);
  } else if (path === "/api/terminal/sessions" && method === "GET") {
    const id = url.searchParams.get("threadId");
    if (id !== null) getThread(store, id);
    json(terminals.list(id ?? undefined));
  } else if (terminal && method === "POST" && terminal[2]) {
    const id = decodeURIComponent(terminal[1]);
    if (terminal[2] === "adopt") {
      // A draft's shell moves to the thread the draft became on its first send.
      const { threadId } = fields(await body(), new Set(["threadId"]));
      const thread = getThread(store, string(threadId, "tråd-ID"));
      json(terminals.adopt(id, thread.projectId, thread.id));
      return true;
    }
    if (terminal[2] === "resize") {
      const { cols, rows } = fields(await body(), new Set(["cols", "rows"]));
      const dimension = (value: unknown) => {
        if (typeof value !== "number" || !Number.isInteger(value) || value < 1 || value > 65535) invalid("Ugyldig terminalstørrelse.");
        return value;
      };
      const size = await terminals.resize(id, dimension(cols), dimension(rows));
      json({ ...size, resized: size.applied });
      return true;
    }
    if (terminal[2] === "interrupt") await terminals.interrupt(id);
    else {
      const { data } = fields(await body(), new Set(["data"]));
      if (typeof data !== "string" || data.length === 0) invalid("Oppgi inndata til terminalen.");
      await terminals.input(id, data);
    }
    noContent();
  } else if (terminal && method === "DELETE" && !terminal[2]) {
    await terminals.remove(decodeURIComponent(terminal[1]));
    noContent();
  } else if (path === "/api/maintenance/cleanup" && method === "POST") {
    const result = await cleanupWorkspaces(store, runner, terminals, ctx.creatingWorktrees, broadcast);
    store.patchSettings({ maintenanceLastRun: result });
    broadcast({ type: "settings.updated", settings: store.getPublicSettings() });
    json(result);
  } else if (path === "/api/diagnostics" && method === "GET") {
    json(await diagnostics(ctx.version, store, agents, {
      wsClients: ctx.wsClients, runningTurns: runner.runningCount, terminalSessions: terminals.activeCount,
    }));
  } else {
    return false;
  }
  return true;
}
