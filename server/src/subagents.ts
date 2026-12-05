import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { REASONING_EFFORTS, type DelegateTaskRequest, type DelegateTaskResult, type Project, type ReasoningEffort,
  type SubagentSummary, type Thread, type ThreadDetails, type TimelineItem, type WsServerEvent } from "../../shared/protocol.ts";
import { canonicalAgentId, type AgentRegistry } from "./agents.ts";
import { publicCheckpoint } from "./checkpoints.ts";
import type { AppStore } from "./db.ts";
import { rollbackGitWorktree } from "./git.ts";
import type { TurnRunner } from "./runner.ts";
import { AppError, getProject, getThread, type NewThread } from "./store-types.ts";
import { fields, invalid, string } from "./http/settings-patch.ts";

type SubagentItem = Extract<TimelineItem, { type: "subagent" }>;
type Store = Pick<AppStore, "getProject" | "getThread" | "listThreads" | "listChildThreads" | "getSettings" | "getTimeline" |
  "htmlPreviewCounts" | "getTimelineItem" | "upsertTimelineItem" | "findDelegation" | "getTurnReceipt" | "listCheckpoints" | "getThreadUsage" | "updateThread" | "deleteThread">;

const maxDepth = 3;

function text(value: unknown, label: string, max: number) {
  return value === undefined ? undefined : string(value, label, max).trim() || invalid(`Oppgi ${label}.`);
}

function parseRequest(value: unknown): DelegateTaskRequest {
  const { task, title, role, target, isolation = "shared", branch, mode = "async", timeoutMs, clientRequestId } =
    fields(value, new Set(["task", "title", "role", "target", "isolation", "branch", "mode", "timeoutMs", "clientRequestId"]));
  if (isolation !== "shared" && isolation !== "worktree") invalid("Velg delt arbeidsområde eller eget arbeidstre.");
  if (mode !== "async" && mode !== "wait") invalid("Velg om forespørselen skal vente på resultatet.");
  if (branch !== undefined && isolation !== "worktree") invalid("Gren kan bare velges for et eget arbeidstre.");
  if (timeoutMs !== undefined && (typeof timeoutMs !== "number" || !Number.isSafeInteger(timeoutMs) || timeoutMs < 0)) invalid("Ugyldig ventetid.");
  const { agentId, modelId, reasoningEffort } = target === undefined ? {} :
    fields(target, new Set(["agentId", "modelId", "reasoningEffort"]));
  if (reasoningEffort !== undefined && !REASONING_EFFORTS.includes(reasoningEffort as ReasoningEffort)) invalid("Ugyldig tenkeinnsats.");
  return {
    task: text(task, "oppgave", 256_000) ?? invalid("Oppgi en oppgave."),
    title: text(title, "tittel", 512), role: text(role, "rolle", 80), isolation, branch: text(branch, "gren", 120),
    mode, timeoutMs, clientRequestId: text(clientRequestId, "forespørsels-ID", 256),
    target: { agentId: text(agentId, "agent-ID", 256), modelId: modelId === null ? null : text(modelId, "modell-ID", 512),
      reasoningEffort: reasoningEffort as ReasoningEffort | undefined },
  };
}

export class Subagents {
  private readonly creating = new Map<string, Promise<Thread>>();
  private readonly completing = new Map<string, Promise<void>>();

  private readonly store: Store;
  private readonly runner: Pick<TurnRunner, "startTurn" | "cancelTree" | "reserveChild" | "waitForIdle" | "turnContext">;
  private readonly agents: Pick<AgentRegistry, "listAgents">;
  private readonly createThread: (input: NewThread, project: Project, base?: string) => Promise<Thread>;
  private readonly broadcast: (event: WsServerEvent) => void;
  private readonly broadcastThread: (id: string, event: WsServerEvent) => void;
  private readonly onError: (error: unknown) => void;

  constructor(store: Store, runner: Subagents["runner"], agents: Subagents["agents"], createThread: Subagents["createThread"],
    broadcast: Subagents["broadcast"], broadcastThread: Subagents["broadcastThread"], onError: Subagents["onError"]) {
    this.store = store;
    this.runner = runner;
    this.agents = agents;
    this.createThread = createThread;
    this.broadcast = broadcast;
    this.broadcastThread = broadcastThread;
    this.onError = onError;
  }

  recover() {
    for (const child of this.store.listThreads()) {
      if (!child.isolation || !child.parentThreadId) continue;
      const item = this.store.getTimelineItem(child.parentThreadId, child.id);
      if (child.running) {
        this.store.updateThread(child.id, { running: false, awaitingApproval: false, lastStatus: "stopped" });
        for (const entry of this.store.getTimeline(child.id)) {
          if (entry.type === "approval" && entry.status === "pending") this.store.upsertTimelineItem({ ...entry, status: "cancelled" });
        }
      }
      if (item?.type === "subagent" && item.status === "running") this.finish(getThread(this.store, child.id), item);
    }
  }

  capabilities(parentThreadId: string) {
    const thread = getThread(this.store, parentThreadId);
    const context = this.runner.turnContext(parentThreadId);
    return {
      parentThreadId, projectId: thread.projectId, inheritedAgentId: context?.agentId ?? thread.agentId,
      inheritedModelId: context ? context.modelId : thread.modelId,
      providers: this.agents.listAgents(this.store.getSettings().enabledAgents).filter(agent => agent.installed || agent.ready)
        .map(({ id, name, brand, driverMode, ready, enabled, models, reasoningEfforts }) => ({
          id, name, brand, driverMode, ready, enabled, models, reasoningEfforts: reasoningEfforts ?? [],
        })),
    };
  }

  children(threadId: string): SubagentSummary[] {
    getThread(this.store, threadId);
    return this.store.listChildThreads(threadId).filter(child => child.isolation).map(child => this.describe(child));
  }

  details(threadId: string): ThreadDetails {
    const thread = getThread(this.store, threadId);
    return { threadId, parentThreadId: thread.parentThreadId ?? null, children: this.children(threadId),
      agentId: thread.agentId, modelId: thread.modelId, worktreePath: thread.worktreePath ?? null, branch: thread.branch ?? null,
      tags: thread.tags, linkedReview: thread.linkedReview ?? null,
      checkpoints: this.store.listCheckpoints(threadId).map(publicCheckpoint), usage: this.store.getThreadUsage(threadId) };
  }

  status(parentThreadId: string, taskId: string) {
    return this.describe(this.task(parentThreadId, taskId));
  }

  cancel(parentThreadId: string, taskId: string) {
    const child = this.task(parentThreadId, taskId);
    this.runner.cancelTree(child.id);
    return this.describe(child);
  }

  async delegate(parentThreadId: string, value: unknown): Promise<DelegateTaskResult> {
    const parent = getThread(this.store, parentThreadId);
    const request = parseRequest(value);
    if (parent.planMode && request.isolation === "worktree") {
      throw new AppError(403, "plan_mode", "I planmodus kan underagenter bare bruke det delte arbeidsområdet.");
    }
    if (parent.permissionMode === "ask" && request.isolation === "worktree") {
      throw new AppError(403, "worktree_forbidden", "I spørremodus kan underagenter bare bruke det delte arbeidsområdet.");
    }
    const key = request.clientRequestId ? JSON.stringify([parentThreadId, request.clientRequestId]) : undefined;
    let creation = key ? this.creating.get(key) : undefined;
    if (!creation) {
      const existing = request.clientRequestId && this.store.findDelegation(parent.id, request.clientRequestId);
      creation = existing ? Promise.resolve(existing) : this.launch(parent, request);
      if (key) this.creating.set(key, creation);
    }
    let child: Thread;
    try { child = await creation; }
    finally {
      if (key && this.creating.get(key) === creation) this.creating.delete(key);
    }
    let waitTimedOut = false;
    const completion = this.completing.get(child.id);
    if (request.mode === "wait" && completion) {
      const timer = new AbortController();
      try {
        waitTimedOut = await Promise.race([completion.then(() => false),
          delay(Math.min(request.timeoutMs ?? 45_000, 45_000), true, { signal: timer.signal })]);
      } finally { timer.abort(); }
    }
    return { ...this.describe(getThread(this.store, child.id)), waitTimedOut };
  }

  renderHtml(threadId: string, value: unknown) {
    const { html, title, height } = fields(value, new Set(["html", "title", "height"]));
    if (typeof html !== "string" || !html.trim() || Buffer.byteLength(html) > 256 * 1024) {
      invalid("Oppgi HTML på opptil 256 KiB.");
    }
    if (height !== undefined && (typeof height !== "number" || !Number.isInteger(height) || height < 1 || height > 2_000)) {
      invalid("Høyden må være mellom 1 og 2000 piksler.");
    }
    const turnId = this.runner.turnContext(threadId)?.turnId ?? null;
    const counts = this.store.htmlPreviewCounts(threadId, turnId);
    if (counts.turn >= 12 || counts.thread >= 50) {
      throw new AppError(429, "html_preview_limit", "Du kan vise opptil 12 HTML-forhåndsvisninger per tur og 50 per tråd.");
    }
    const id = randomUUID();
    this.write({ id, threadId, turnId, createdAt: Date.now(),
      type: "html_preview", html, title: text(title, "tittel", 256), height });
    return { id };
  }

  private task(parentThreadId: string, taskId: string) {
    const child = this.store.getThread(taskId);
    if (!child?.isolation || child.parentThreadId !== parentThreadId) {
      throw new AppError(404, "task_not_found", "Fant ikke den delegerte oppgaven.");
    }
    return child;
  }

  private async launch(parent: Thread, request: DelegateTaskRequest) {
    const reservation = this.runner.reserveChild(parent.id);
    try { return await this.createChild(parent, request, reservation); }
    finally { reservation.release(); }
  }

  private async createChild(parent: Thread, request: DelegateTaskRequest, reservation: ReturnType<TurnRunner["reserveChild"]>) {
    let ancestor: Thread | null = parent;
    let depth = 0;
    while (ancestor?.parentThreadId) {
      if (ancestor.isolation && ++depth >= maxDepth) throw new AppError(409, "delegation_depth", "Tråder kan delegeres i opptil tre nivåer.");
      ancestor = this.store.getThread(ancestor.parentThreadId);
    }
    const inherited = this.runner.turnContext(parent.id);
    const inheritedAgentId = inherited?.agentId ?? parent.agentId;
    const target = request.target;
    const agentId = canonicalAgentId(target?.agentId ?? inheritedAgentId);
    const agent = this.agents.listAgents(this.store.getSettings().enabledAgents).find(agent => agent.id === agentId);
    if (!agent?.enabled || !agent.installed || !agent.ready) {
      throw new AppError(409, "agent_unavailable", "Den valgte leverandøren må være aktivert, installert og klar.");
    }
    const modelId = target?.modelId !== undefined ? target.modelId
      : agentId === inheritedAgentId ? inherited ? inherited.modelId : parent.modelId : null;
    if (modelId && target?.modelId !== undefined && agent.models.length && !agent.models.some(model => model.id === modelId)) {
      invalid("Modellen finnes ikke hos den valgte leverandøren.");
    }
    if (target?.reasoningEffort && !agent.reasoningEfforts?.includes(target.reasoningEffort)) invalid("Leverandøren støtter ikke den valgte tenkeinnsatsen.");
    const project = getProject(this.store, parent.projectId);
    const shared = request.isolation !== "worktree";
    const child = await this.createThread({
      projectId: parent.projectId, parentThreadId: parent.id, isolation: request.isolation, role: request.role,
      title: request.title ?? request.task.replace(/\s+/g, " ").slice(0, 72),
      agentId, modelId, reasoningEffort: target?.reasoningEffort ?? parent.reasoningEffort,
      planMode: parent.planMode, permissionMode: parent.permissionMode, delegationRequestId: request.clientRequestId,
      workspaceMode: shared ? "local" : "worktree", branch: shared ? parent.branch : request.branch,
      worktreePath: shared ? parent.worktreePath : null,
    }, project, parent.worktreePath ?? undefined);
    const item: SubagentItem = {
      id: child.id, taskId: child.id, childThreadId: child.id, threadId: parent.id, turnId: inherited?.turnId ?? null,
      createdAt: Date.now(), type: "subagent", title: child.title, role: request.role, isolation: request.isolation ?? "shared",
      agentId, modelId, worktreePath: child.worktreePath ?? null, branch: child.branch ?? null, status: "running",
    };
    try {
      reservation.signal.throwIfAborted();
      getThread(this.store, parent.id);
      this.write(item);
    } catch (error) {
      this.store.deleteThread(child.id);
      if (!shared && child.worktreePath && child.branch) await rollbackGitWorktree(project.path, child.worktreePath, child.branch).catch(this.onError);
      throw error;
    }
    this.broadcast({ type: "thread.updated", thread: child });
    try {
      reservation.release();
      this.runner.startTurn(child.id, { requestId: child.id, text: request.task });
    } catch (error) {
      const failed = this.store.updateThread(child.id, { lastStatus: "error", running: false, awaitingApproval: false }) ?? child;
      this.broadcast({ type: "thread.updated", thread: failed });
      this.write({ ...item, status: "error", summary: error instanceof AppError ? error.message : "Kunne ikke starte underagenten." });
      return failed;
    }
    const completion = this.runner.waitForIdle(child.id).then(() => {
      const current = this.store.getThread(child.id);
      const entry = this.store.getTimelineItem(parent.id, item.id);
      if (current && entry?.type === "subagent") this.finish(current, entry);
    }).catch(this.onError).finally(() => this.completing.delete(child.id));
    this.completing.set(child.id, completion);
    return child;
  }

  private describe(child: Thread): SubagentSummary {
    const item = child.parentThreadId && this.store.getTimelineItem(child.parentThreadId, child.id);
    const entry = item && item.type === "subagent" ? item : undefined;
    const running = child.running;
    const lastStatus = child.lastStatus;
    const status = running ? "running" : lastStatus && lastStatus !== "idle" ? lastStatus
      : entry && entry.status !== "running" ? entry.status : "stopped";
    return {
      taskId: child.id, childThreadId: child.id, title: child.title, role: child.role ?? undefined,
      agentId: entry?.agentId ?? child.agentId, modelId: entry ? entry.modelId : child.modelId, isolation: child.isolation ?? (child.worktreePath ? "worktree" : "shared"),
      worktreePath: child.worktreePath ?? null, branch: child.branch ?? null, status, running,
      awaitingApproval: running && child.awaitingApproval, summary: entry?.summary,
      error: status === "error" ? entry?.summary ?? "Kunne ikke fullføre oppgaven." : undefined,
    };
  }

  private finish(child: Thread, item: SubagentItem) {
    const turn = this.store.getTurnReceipt(child.id, child.id);
    const timeline = turn ? this.store.getTimeline(child.id).filter(entry => entry.turnId === turn.turnId) : [];
    const status = child.lastStatus === "done" || child.lastStatus === "error" ? child.lastStatus : "stopped";
    const final = timeline.findLast(entry => status === "done" ? entry.type === "assistant" : entry.type === "notice");
    const summary = final && "text" in final ? final.text.trim().slice(-4_000) : undefined;
    this.write({ ...item, status, summary });
  }

  private write(item: TimelineItem) {
    this.store.upsertTimelineItem(item);
    this.broadcastThread(item.threadId, { type: "timeline.upsert", threadId: item.threadId, item });
  }
}
