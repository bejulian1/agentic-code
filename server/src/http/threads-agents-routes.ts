import type { IncomingMessage, ServerResponse } from "node:http";
import { GIT_HOST_CATALOG, parseGitReviewUrl } from "../../../shared/git-hosts.ts";
import type {
  BootstrapPayload, Project, Thread, UpdateThread, WsServerEvent,
} from "../../../shared/protocol.ts";
import { defaultAgentRegistry, type AgentRegistry } from "../agents.ts";
import type { AuthSessions } from "../agents/auth-sessions.ts";
import type { McpBridge } from "../mcp-bridge.ts";
import type { TurnRunner } from "../runner.ts";
import { AppError, getProject, getThread, type AppStoreLike, type NewThread, type ThreadPatch } from "../store-types.ts";

import { agentId, fields, invalid, reasoningEffort, settingsPatch, string, strings } from "./settings-patch.ts";

export interface ThreadsAgentsContext {
  req: IncomingMessage;
  res: ServerResponse;
  url: URL;
  store: AppStoreLike & { getPublicSettings?: () => ReturnType<AppStoreLike["getSettings"]> };
  runner: Pick<TurnRunner, "queue" | "editQueued" | "promoteQueued" | "cancelTree" | "deliver" | "cancel" | "resolveApproval" | "regenerateThreadTitle" | "hasRunningDescendant" | "isRunning"> & Partial<Pick<TurnRunner, "isProjectLocked">>;
  mcpBridge: Pick<McpBridge, "assertAuthorized" | "handleMcpCall" | "revokeToken">;
  agents?: Pick<AgentRegistry, "listAgents" | "probeAgent" | "autoDetectAgents">;
  auth?: AuthSessions;
  version: string;
  readJson: (req: IncomingMessage) => unknown;
  sendJson: (res: ServerResponse, status: number, body: unknown) => void;
  sendError: (res: ServerResponse, status: number, code: string, message: string) => void;
  broadcast: (event: WsServerEvent) => void;
  pruneWorktree?: (thread: Thread) => Promise<void>;
  createThread?: (input: NewThread, project: Project) => Thread | Promise<Thread>;
}

const threadFields = new Set(["title", "agentId", "modelId", "permissionMode", "planMode", "goalMode", "goalSummary", "reasoningEffort", "pinned", "archived", "unread", "snoozedUntil", "tags"]);
const createFields = new Set([...threadFields, "projectId", "workspaceMode", "branch", "parentThreadId"]);
const patchFields = new Set([...threadFields, "projectId"]);
function threadPatch(record: Record<string, unknown>, settings: ReturnType<AppStoreLike["getSettings"]>): UpdateThread {
  const { title, modelId, permissionMode, snoozedUntil } = record;
  if (permissionMode !== undefined && permissionMode !== "ask" && permissionMode !== "auto" && permissionMode !== "full") {
    invalid("Ugyldig tilgangsmodus.");
  }
  if (snoozedUntil !== undefined && snoozedUntil !== null &&
      (typeof snoozedUntil !== "number" || !Number.isSafeInteger(snoozedUntil) || snoozedUntil < 0)) invalid("Ugyldig tidspunkt for utsettelse.");
  const patch: UpdateThread = {
    ...(record.goalSummary !== undefined && { goalSummary: record.goalSummary === null ? null : string(record.goalSummary, "mål", 8192) }),
    ...(record.tags !== undefined && { tags: strings(record.tags, "trådmerker") }),
    ...(title !== undefined && { title: string(title, "trådtittel", 512).trim() }),
    ...(record.agentId !== undefined && { agentId: agentId(record.agentId, [...settings.customAgents ?? [], ...settings.providerInstances ?? []]) }),
    ...(modelId !== undefined && { modelId: modelId === null ? null : string(modelId, "modell-ID", 768) }),
    ...(permissionMode !== undefined && { permissionMode }),
    ...(snoozedUntil !== undefined && { snoozedUntil }),
    ...(record.reasoningEffort !== undefined && { reasoningEffort: reasoningEffort(record.reasoningEffort) }),
  };
  for (const key of ["planMode", "goalMode", "pinned", "archived", "unread"] as const) {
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
  /**
   * «Flytt til prosjekt…»: the thread and its subagent threads that move to `target`, or `[]` when it already lives
   * there. Refuses (409) while anything runs, for subagent threads on their own, and for threads in a worktree,
   * whose checkout belongs to the original project's repository.
   */
  const threadMove = (thread: Thread, target: Project): Thread[] => {
    if (thread.projectId === target.id) return [];
    if (target.archived) invalid("Kan ikke flytte tråden til et arkivert prosjekt.");
    if (thread.parentThreadId) throw new AppError(409, "subagent_thread", "Undertråder følger den overordnede tråden og kan ikke flyttes alene.");
    const all = store.listThreads();
    const tree: Thread[] = [thread];
    for (let index = 0; index < tree.length; index++) tree.push(...all.filter(child => child.parentThreadId === tree[index].id));
    for (const item of tree) {
      if (item.running || item.awaitingApproval || runner.isRunning(item.id)) {
        throw new AppError(409, "turn_running", "Stopp den aktive turen før du flytter tråden til et annet prosjekt.");
      }
      if (item.worktreePath) {
        throw new AppError(409, "worktree_thread", "Tråder i et eget arbeidstre kan ikke flyttes: arbeidstreet hører til Git-repoet i det opprinnelige prosjektet. Start en ny tråd i målprosjektet i stedet.");
      }
    }
    return tree;
  };
  const registry = ctx.agents ?? defaultAgentRegistry;
  const path = url.pathname;
  const method = req.method;
  const auth = /^\/api\/agents\/([^/]+)\/auth\/(start|code|status|cancel)$/.exec(path);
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
      const settings = store.getPublicSettings?.() ?? store.getSettings();
      json({
        version, settings, projects: store.listProjects(), threads: store.listThreads(),
        agents: registry.listAgents(settings.enabledAgents), gitHosts: [...GIT_HOST_CATALOG],
      } satisfies BootstrapPayload);
    } else if (path === "/api/settings" && method === "GET") {
      json(store.getPublicSettings?.() ?? store.getSettings());
    } else if (path === "/api/settings" && method === "PATCH") {
      const patch = settingsPatch(await body(), store.getPublicSettings?.() ?? store.getSettings());
      const patched = store.patchSettings(patch);
      const settings = store.getPublicSettings?.() ?? patched;
      json(settings);
      broadcast({ type: "settings.updated", settings });
      if (patch.enabledAgents || patch.agentConfigs || patch.customAgents) {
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
    } else if (auth && ctx.auth && method === (auth[2] === "status" ? "GET" : "POST")) {
      const id = segment(auth[1]);
      if (auth[2] === "start") {
        json(await ctx.auth.start(id));
      } else if (auth[2] === "status") {
        json(await ctx.auth.status(id, string(url.searchParams.get("sessionId"), "innloggingsøkt")));
      } else if (auth[2] === "code") {
        const { sessionId, code } = fields(await body(), new Set(["sessionId", "code"]));
        json(await ctx.auth.submit(id, string(sessionId, "innloggingsøkt"), string(code, "autorisasjonskode", 4096).trim()));
      } else {
        const { sessionId } = fields(await body(), new Set(["sessionId"]));
        await ctx.auth.cancel(id, string(sessionId, "innloggingsøkt"));
        noContent();
      }
    } else if (path === "/api/usage" && method === "GET") {
      json(store.getUsageSummary());
    } else if (path === "/api/threads" && method === "GET") {
      json(store.listThreads(url.searchParams.get("projectId") ?? undefined));
    } else if (path === "/api/threads" && method === "POST") {
      const record = fields(await body(), createFields);
      const project = getProject(store, string(record.projectId, "prosjekt-ID"));
      const settings = store.getSettings();
      const patch = threadPatch(record, settings);
      const workspaceMode = record.workspaceMode === undefined ? project.defaultWorkspaceMode : record.workspaceMode;
      if (workspaceMode !== "local" && workspaceMode !== "worktree") invalid("Ugyldig modus for arbeidsområdet.");
      const parentThreadId = record.parentThreadId === undefined ? undefined : string(record.parentThreadId, "ID for den overordnede tråden");
      if (parentThreadId && getThread(store, parentThreadId).projectId !== project.id) invalid("Den overordnede tråden tilhører et annet prosjekt.");
      const input: NewThread = {
        ...patch, projectId: project.id, workspaceMode, parentThreadId,
        agentId: patch.agentId ?? project.defaultAgentId ?? settings.defaultAgentId,
        modelId: patch.modelId === undefined ? project.defaultModelId : patch.modelId,
        permissionMode: patch.permissionMode ?? project.permissionMode,
        reasoningEffort: patch.reasoningEffort ?? settings.defaultReasoningEffort,
        branch: record.branch === undefined ? undefined : string(record.branch, "gren"),
      };
      if (!ctx.createThread && workspaceMode === "worktree") throw new AppError(503, "worktree_unavailable", "Kan ikke opprette arbeidstrær her.");
      const thread = ctx.createThread ? await ctx.createThread(input, project) : store.createThread(input);
      sendThread(thread, 201);
    } else if (path === "/api/internal/mcp" && (method === "GET" || method === "DELETE")) {
      mcpBridge.assertAuthorized(mcpBearer(req));
      res.writeHead(405, { Allow: "POST" }).end();
    } else if (path === "/api/internal/mcp" && method === "POST") {
      const token = mcpBearer(req);
      mcpBridge.assertAuthorized(token);
      const result = await mcpBridge.handleMcpCall(token, await body());
      if (result === undefined) res.writeHead(202).end();
      else json(result);
    } else {
      const queue = /^\/api\/threads\/([^/]+)\/queue(?:\/([^/]+)(\/steer)?)?$/.exec(path);
      if (queue) {
        const threadId = segment(queue[1]);
        const id = queue[2] && segment(queue[2]);
        if (!id && method === "GET") json(runner.queue(threadId));
        else if (id && queue[3] && method === "POST") json(await runner.promoteQueued(threadId, id), 202);
        else if (id && !queue[3] && method === "PATCH") {
          const { text } = fields(await body(), new Set(["text"]));
          json(runner.editQueued(threadId, id, string(text, "melding", 256_000)));
        } else if (id && !queue[3] && method === "DELETE") {
          runner.editQueued(threadId, id);
          noContent();
        } else return false;
        return true;
      }
      const resource = /^\/api\/threads\/([^/]+)(?:\/(review|regenerate-title|timeline|turns|cancel|stop|approvals\/([^/]+)))?$/.exec(path);
      if (!resource) return false;
      const [, rawId, action, rawApprovalId] = resource;
      const threadId = segment(rawId);
      if (!action && method === "PATCH") {
        const record = fields(await body(), patchFields);
        const patch: ThreadPatch = threadPatch(record, store.getSettings());
        if (record.projectId !== undefined) {
          const target = getProject(store, string(record.projectId, "prosjekt-ID"));
          const moves = threadMove(getThread(store, threadId), target);
          if (moves.length) {
            // Subagent threads follow their parent so lineage never spans two projects.
            for (const child of moves.slice(1)) {
              const moved = store.updateThread(child.id, { projectId: target.id });
              if (moved) broadcast({ type: "thread.updated", thread: moved });
            }
            patch.projectId = target.id;
          }
        }
        patchThread(threadId, patch);
      } else if (!action && method === "DELETE") {
        const thread = getThread(store, threadId);
        if (runner.isRunning(threadId) || runner.isProjectLocked?.(thread.projectId)) throw new AppError(409, "turn_running", "Stopp den aktive turen før du sletter tråden.");
        if (runner.hasRunningDescendant(threadId)) throw new AppError(409, "turn_running", "Stopp undertrådene før du sletter tråden.");
        store.deleteThread(threadId);
        mcpBridge.revokeToken(threadId);
        await ctx.pruneWorktree?.(thread);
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
        const { requestId, text, reasoningEffort: effort, attachmentIds, delivery, agentId: agent, modelId } = fields(await body(),
          new Set(["requestId", "text", "reasoningEffort", "attachmentIds", "delivery", "agentId", "modelId"]));
        const ids = attachmentIds === undefined ? undefined : strings(attachmentIds, "vedleggs-ID");
        const message = (text === undefined || text === "") && ids?.length ? "" : string(text, "melding", 256_000);
        if (delivery !== undefined && delivery !== "send" && delivery !== "queue" && delivery !== "steer") invalid("Ugyldig leveringsmåte.");
        json(await runner.deliver(threadId, {
          requestId: string(requestId, "forespørsels-ID"), text: message, attachmentIds: ids, delivery,
          ...(agent !== undefined && { agentId: agentId(agent, registry.listAgents(store.getSettings().enabledAgents)) }),
          ...(modelId !== undefined && { modelId: modelId === null ? null : string(modelId, "modell-ID", 768) }),
          ...(effort !== undefined && { reasoningEffort: reasoningEffort(effort) }),
        }), 202);
      } else if (action === "stop" && method === "POST") {
        getThread(store, threadId);
        runner.cancelTree(threadId);
        noContent();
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
