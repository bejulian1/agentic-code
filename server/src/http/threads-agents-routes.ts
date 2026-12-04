import type { IncomingMessage, ServerResponse } from "node:http";
import { GIT_HOST_CATALOG, normalizeGitHostSshHost, normalizeGitHostWebBase, parseGitReviewUrl } from "../../../shared/git-hosts.ts";
import type {
  AppSettings, BootstrapPayload, CustomGitHostConfig, Project, Thread, UpdateThread, WsServerEvent,
} from "../../../shared/protocol.ts";
import { defaultAgentRegistry, isAgentId, type AgentRegistry } from "../agents.ts";
import type { McpBridge } from "../mcp-bridge.ts";
import type { TurnRunner } from "../runner.ts";
import { AppError, asRecord, getProject, getThread, type AppStoreLike, type NewThread, type ThreadPatch } from "../store-types.ts";

export interface ThreadsAgentsContext {
  req: IncomingMessage;
  res: ServerResponse;
  url: URL;
  store: AppStoreLike;
  runner: Pick<TurnRunner, "startTurn" | "cancel" | "resolveApproval" | "regenerateThreadTitle" | "isRunning">;
  mcpBridge: Pick<McpBridge, "assertAuthorized" | "handleMcpCall" | "revokeToken">;
  agents?: Pick<AgentRegistry, "listAgents" | "probeAgent" | "autoDetectAgents">;
  version: string;
  readJson: (req: IncomingMessage) => unknown;
  sendJson: (res: ServerResponse, status: number, body: unknown) => void;
  sendError: (res: ServerResponse, status: number, code: string, message: string) => void;
  broadcast: (event: WsServerEvent) => void;
  createThread?: (input: NewThread, project: Project) => Thread | Promise<Thread>;
}

const threadFields = new Set(["title", "agentId", "modelId", "permissionMode", "planMode", "pinned", "archived", "unread", "snoozedUntil"]);
const createFields = new Set([...threadFields, "projectId", "workspaceMode", "branch", "parentThreadId"]);
const settingsFields = new Set(["theme", "composerStyle", "defaultAgentId", "fallbackAgentId", "favoriteModels", "enabledAgents", "customGitHosts"]);
const hostFields = new Set(["id", "hostId", "name", "webBaseUrl", "sshHost", "iconVariant"]);

function invalid(message: string): never {
  throw new AppError(400, "invalid_input", message);
}

function fields(value: unknown, allowed?: ReadonlySet<string>): Record<string, unknown> {
  const record = asRecord(value);
  if (!record) invalid("Forventet et JSON-objekt.");
  if (allowed && Object.keys(record).some((key) => !allowed.has(key))) invalid("Ukjent felt i forespørselen.");
  return record;
}

function string(value: unknown, name: string, max = 256): string {
  if (typeof value !== "string" || !value.trim() || value.length > max || value.includes("\0")) invalid(`Ugyldig verdi for ${name}.`);
  return value;
}

function agentId(value: unknown): string {
  const id = string(value, "agent-ID");
  if (!isAgentId(id)) invalid("Ukjent agent-ID.");
  return id;
}

function array<T>(value: unknown, name: string, parse: (item: unknown) => T): T[] {
  if (!Array.isArray(value) || value.length > 512) invalid(`Ugyldig verdi for ${name}.`);
  return value.map(parse);
}

function hostConfig(value: unknown): CustomGitHostConfig {
  const { id, hostId, name, webBaseUrl, sshHost, iconVariant } = fields(value, hostFields);
  if (hostId !== "gitea" && hostId !== "github-enterprise" && hostId !== "gitlab-self-managed" && hostId !== "gerrit") {
    invalid("Ugyldig type for egendefinert Git-vert.");
  }
  if (iconVariant !== undefined && iconVariant !== "gitea" && iconVariant !== "forgejo") invalid("Ugyldig ikon for Git-verten.");
  const base = normalizeGitHostWebBase(string(webBaseUrl, "nettadresse for Git-verten", 2048));
  const ssh = sshHost === undefined ? undefined : normalizeGitHostSshHost(string(sshHost, "SSH-navn for Git-verten"));
  if (!base || ssh === null) invalid("Ugyldig nettadresse eller SSH-vertsnavn.");
  return {
    id: string(id, "Git-vertens ID"), hostId, webBaseUrl: base,
    ...(name !== undefined && { name: string(name, "Git-vertens navn").trim() }),
    ...(ssh !== undefined && { sshHost: ssh }), ...(iconVariant !== undefined && { iconVariant }),
  };
}

function settingsPatch(value: unknown): Partial<AppSettings> {
  const { theme, composerStyle, defaultAgentId, fallbackAgentId, enabledAgents, favoriteModels, customGitHosts } = fields(value, settingsFields);
  if (theme !== undefined && theme !== "system" && theme !== "dark" && theme !== "light") invalid("Ugyldig tema.");
  if (composerStyle !== undefined && composerStyle !== "roomy" && composerStyle !== "compact") invalid("Ugyldig stil for skrivefeltet.");
  const favorite = (item: unknown) => {
    const key = string(item, "favorittmodell", 1024);
    const separator = key.indexOf("/");
    if (separator < 1 || !key.slice(separator + 1).trim()) invalid("Favorittmodeller krever en agent-ID og en modell-ID.");
    agentId(key.slice(0, separator));
    return key;
  };
  const hosts = customGitHosts === undefined ? undefined : array(customGitHosts, "egendefinerte Git-verter", hostConfig);
  if (hosts && new Set(hosts.map(({ id }) => id)).size !== hosts.length) invalid("Hver egendefinerte Git-vert må ha en unik ID.");
  return {
    ...(theme !== undefined && { theme }),
    ...(composerStyle !== undefined && { composerStyle }),
    ...(defaultAgentId !== undefined && { defaultAgentId: agentId(defaultAgentId) }),
    ...(fallbackAgentId !== undefined && { fallbackAgentId: fallbackAgentId === null ? null : agentId(fallbackAgentId) }),
    ...(enabledAgents !== undefined && { enabledAgents: [...new Set(array(enabledAgents, "aktiverte agenter", agentId))] }),
    ...(favoriteModels !== undefined && { favoriteModels: [...new Set(array(favoriteModels, "favorite models", favorite))] }),
    ...(hosts !== undefined && { customGitHosts: hosts }),
  };
}

function threadPatch(record: Record<string, unknown>): UpdateThread {
  const { title, modelId, permissionMode, snoozedUntil } = record;
  if (permissionMode !== undefined && permissionMode !== "ask" && permissionMode !== "auto" && permissionMode !== "full") {
    invalid("Ugyldig tilgangsmodus.");
  }
  if (snoozedUntil !== undefined && snoozedUntil !== null &&
      (typeof snoozedUntil !== "number" || !Number.isSafeInteger(snoozedUntil) || snoozedUntil < 0)) invalid("Ugyldig tidspunkt for utsettelse.");
  const patch: UpdateThread = {
    ...(title !== undefined && { title: string(title, "trådtittel", 512).trim() }),
    ...(record.agentId !== undefined && { agentId: agentId(record.agentId) }),
    ...(modelId !== undefined && { modelId: modelId === null ? null : string(modelId, "modell-ID", 768) }),
    ...(permissionMode !== undefined && { permissionMode }),
    ...(snoozedUntil !== undefined && { snoozedUntil }),
  };
  for (const key of ["planMode", "pinned", "archived", "unread"] as const) {
    const value = record[key];
    if (value === undefined) continue;
    if (typeof value !== "boolean") invalid(`${key} må være true eller false.`);
    patch[key] = value;
  }
  return patch;
}

function segment(value: string): string {
  let decoded: string;
  try {
    decoded = decodeURIComponent(value);
  } catch {
    invalid("Ugyldig URL-sti.");
  }
  return string(decoded, "stisegment");
}

function mcpBearer(req: IncomingMessage): string {
  if (!["127.0.0.1", "::1", "::ffff:127.0.0.1"].includes(req.socket.remoteAddress ?? "")) {
    throw new AppError(401, "invalid_mcp_peer", "Trådbroen godtar bare lokale loopback-tilkoblinger.");
  }
  const token = /^Bearer ([a-f0-9]{64})$/i.exec(req.headers.authorization ?? "")?.[1];
  return token ?? "";
}

export async function handleThreadsAndAgentsRoute(ctx: ThreadsAgentsContext): Promise<boolean> {
  const { req, res, url, store, runner, mcpBridge, version, broadcast, sendJson, sendError } = ctx;
  const registry = ctx.agents ?? defaultAgentRegistry;
  const path = url.pathname;
  const method = req.method;
  const json = (body: unknown, status = 200) => sendJson(res, status, body);
  const noContent = () => res.writeHead(204).end();
  const body = () => ctx.readJson(req);
  const sendThread = (thread: Thread, status = 200) => {
    json(thread, status);
    broadcast({ type: "thread.updated", thread });
  };
  const patchThread = (id: string, patch: ThreadPatch) => {
    const updated = store.updateThread(id, patch);
    if (!updated) throw new AppError(404, "thread_not_found", "Fant ikke tråden.");
    sendThread(updated);
  };
  try {
    if (path === "/api/bootstrap" && method === "GET") {
      const settings = store.getSettings();
      json({
        version, settings, projects: store.listProjects(), threads: store.listThreads(),
        agents: registry.listAgents(settings.enabledAgents), gitHosts: [...GIT_HOST_CATALOG],
      } satisfies BootstrapPayload);
    } else if (path === "/api/settings" && method === "GET") {
      json(store.getSettings());
    } else if (path === "/api/settings" && method === "PATCH") {
      const patch = settingsPatch(await body());
      const settings = store.patchSettings(patch);
      json(settings);
      broadcast({ type: "settings.updated", settings });
      if (patch.enabledAgents) {
        for (const agent of registry.listAgents(settings.enabledAgents)) broadcast({ type: "agent.updated", agent });
      }
    } else if (path === "/api/agents" && method === "GET") {
      json(registry.listAgents(store.getSettings().enabledAgents));
    } else if (path === "/api/agents/auto-detect" && method === "POST") {
      const result = await registry.autoDetectAgents(store.getSettings().enabledAgents);
      json(result);
      for (const agent of result.agents) broadcast({ type: "agent.updated", agent });
    } else if (/^\/api\/agents\/[^/]+\/probe$/.test(path) && method === "POST") {
      const agent = await registry.probeAgent(segment(path.split("/")[3]), store.getSettings().enabledAgents);
      json(agent);
      broadcast({ type: "agent.updated", agent });
    } else if (path === "/api/usage" && method === "GET") {
      json(store.getUsageSummary());
    } else if (path === "/api/threads" && method === "GET") {
      json(store.listThreads(url.searchParams.get("projectId") ?? undefined));
    } else if (path === "/api/threads" && method === "POST") {
      const record = fields(await body(), createFields);
      const project = getProject(store, string(record.projectId, "prosjekt-ID"));
      const patch = threadPatch(record);
      const workspaceMode = record.workspaceMode === undefined ? project.defaultWorkspaceMode : record.workspaceMode;
      if (workspaceMode !== "local" && workspaceMode !== "worktree") invalid("Ugyldig modus for arbeidsområdet.");
      const parentThreadId = record.parentThreadId === undefined ? undefined : string(record.parentThreadId, "ID for den overordnede tråden");
      if (parentThreadId && getThread(store, parentThreadId).projectId !== project.id) invalid("Den overordnede tråden tilhører et annet prosjekt.");
      const input: NewThread = {
        ...patch, projectId: project.id, workspaceMode, parentThreadId,
        agentId: patch.agentId ?? project.defaultAgentId ?? store.getSettings().defaultAgentId,
        modelId: patch.modelId === undefined ? project.defaultModelId : patch.modelId,
        permissionMode: patch.permissionMode ?? project.permissionMode,
        branch: record.branch === undefined ? undefined : string(record.branch, "gren"),
      };
      if (!ctx.createThread && workspaceMode === "worktree") throw new AppError(503, "worktree_unavailable", "Kan ikke opprette arbeidstrær her.");
      const thread = ctx.createThread ? await ctx.createThread(input, project) : store.createThread(input);
      sendThread(thread, 201);
    } else if (path === "/api/internal/mcp" && method === "POST") {
      const token = mcpBearer(req);
      mcpBridge.assertAuthorized(token);
      const result = mcpBridge.handleMcpCall(token, await body());
      if (result === undefined) res.writeHead(202).end();
      else json(result);
    } else {
      const resource = /^\/api\/threads\/([^/]+)(?:\/(review|regenerate-title|timeline|turns|cancel|approvals\/([^/]+)))?$/.exec(path);
      if (!resource) return false;
      const [, rawId, action, rawApprovalId] = resource;
      const threadId = segment(rawId);
      if (!action && method === "PATCH") {
        patchThread(threadId, threadPatch(fields(await body(), threadFields)));
      } else if (!action && method === "DELETE") {
        getThread(store, threadId);
        if (runner.isRunning(threadId)) throw new AppError(409, "turn_running", "Stopp den aktive turen før du sletter tråden.");
        store.deleteThread(threadId);
        mcpBridge.revokeToken(threadId);
        broadcast({ type: "thread.deleted", threadId });
        noContent();
      } else if (action === "review" && method === "PUT") {
        const { url: link } = fields(await body(), new Set(["url"]));
        const linkedReview = link === null ? null : parseGitReviewUrl(string(link, "adresse til kodegjennomgangen", 4096), store.getSettings().customGitHosts);
        if (link !== null && !linkedReview) invalid("Oppgi en adresse til en kodegjennomgang hos en støttet Git-vert.");
        patchThread(threadId, { linkedReview });
      } else if (action === "regenerate-title" && method === "POST") {
        json(runner.regenerateThreadTitle(threadId));
      } else if (action === "timeline" && method === "GET") {
        getThread(store, threadId);
        json(store.getTimeline(threadId));
      } else if (action === "turns" && method === "POST") {
        const { requestId, text } = fields(await body(), new Set(["requestId", "text"]));
        json(runner.startTurn(threadId, { requestId: string(requestId, "forespørsels-ID"), text: string(text, "melding", 256_000) }), 202);
      } else if (action === "cancel" && method === "POST") {
        const { turnId } = fields(await body(), new Set(["turnId"]));
        runner.cancel(threadId, string(turnId, "tur-ID"));
        noContent();
      } else if (rawApprovalId && method === "POST") {
        const { decision } = fields(await body(), new Set(["decision"]));
        if (decision !== "allow" && decision !== "deny") invalid("Velg Tillat eller Avslå.");
        runner.resolveApproval(threadId, segment(rawApprovalId), decision);
        noContent();
      } else {
        return false;
      }
    }
    return true;
  } catch (error) {
    if (error instanceof AppError) sendError(res, error.status, error.code, error.message);
    else if (error instanceof SyntaxError) sendError(res, 400, "invalid_json", "Ugyldig JSON i forespørselen.");
    else throw error;
    return true;
  }
}
