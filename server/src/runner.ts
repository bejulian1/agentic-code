import { randomUUID } from "node:crypto";
import { fileURLToPath, pathToFileURL } from "node:url";
import { setTimeout as delay } from "node:timers/promises";
import type {
  AgentStatus, Attachment, ApprovalResponse, PlanStep, Project, QueuedTurnItem, StartTurnRequest, Thread, TimelineItem, TurnReceipt, WsServerEvent,
} from "../../shared/protocol.ts";
import { AcpClient, AcpFailure, classifyAgentError, findSessionConfig, sessionReasoningOptions, type AcpMcpServer } from "./acp-client.ts";
import { canonicalAgentId, defaultAgentRegistry, type AgentRegistry } from "./agents.ts";
import { localBridgeStdio } from "./mcp-transport.ts";
import { findCommands, type AgentCommand } from "./agents/runtime.ts";
import { runNativeTurn } from "./agents/native-cli.ts";
import type { Attachments } from "./attachments.ts";
import { beginCheckpoint, finishCheckpoint, releaseCheckpoint, type StoredCheckpoint } from "./checkpoints.ts";
import { AppError, asRecord, getProject, getThread, type AppStoreLike, type ThreadPatch } from "./store-types.ts";

type Store = Pick<AppStoreLike, "getThread" | "getProject" | "getSettings" | "updateThread" | "getTimeline" |
  "upsertTimelineItem" | "recordUsage" | "getUsageSummary" | "getTurnReceipt" | "beginTurn">;
type Decision = ApprovalResponse["decision"];
type Item<T extends TimelineItem["type"]> = Extract<TimelineItem, { type: T }>;
type ItemFields<T> = T extends TimelineItem ? Omit<T, "id" | "threadId" | "turnId" | "createdAt"> : never;
type TimelineFields = ItemFields<TimelineItem>;
type Usage = { inputTokens: number; outputTokens: number };

export interface TurnRunnerOptions {
  agents?: Pick<AgentRegistry, "listAgents" | "probeAgent" | "commandFor"> & Partial<Pick<AgentRegistry, "failureFor">>;
  broadcastGlobal?: (event: WsServerEvent) => void;
  broadcastThread?: (threadId: string, event: WsServerEvent) => void;
  bridgeServer?: (threadId: string) => AcpMcpServer;
  mcpServers?: (threadId: string) => readonly AcpMcpServer[];
  releaseMcp?: (threadId: string) => void;
  attachments?: Attachments;
  saveCheckpoint?: (checkpoint: StoredCheckpoint) => void;
  onError?: (error: unknown) => void;
}

interface Run {
  ancestors: string[];
  attachments: Attachment[];
  agentId: string;
  modelId: string | null;
  thread: Thread;
  project: Project;
  receipt: TurnReceipt;
  controller: AbortController;
  approvals: Set<string>;
  emittedOutput: boolean;
  compactHistory: boolean;
  completion?: Promise<void>;
  steerId?: string;
}

interface PendingApproval {
  threadId: string;
  decide: (decision: Decision | null) => void;
}

const noUsage: Usage = { inputTokens: 0, outputTokens: 0 };
const tokenCount = (value: unknown) => typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : 0;
const textValue = (value: unknown) => typeof value === "string" ? value : "";
const asList = (value: unknown): unknown[] => Array.isArray(value) ? value : [];
const userVisibleText = (value: unknown) => {
  if (value === undefined || value === null) return undefined;
  return (typeof value === "string" ? value : JSON.stringify(value)).slice(0, 16_000);
};

function isRetryable(error: unknown): error is AcpFailure {
  return error instanceof AcpFailure && ["usage-limit", "timeout", "crash", "retryable"].includes(error.kind);
}

function cleanTitle(text: string, maxLength = 72): string {
  const clean = text
    .replace(/^[ \t]*(?:```|~~~)[^\n]*\n[\s\S]*?(?:^[ \t]*(?:```|~~~)[^\n]*(?:\n|$)|(?![\s\S]))/gm, " ")
    .replace(/<!--[^]*?(?:-->|$)/g, " ")
    .replace(/!\[[^\]]*\]\([^)]*\)/g, " ")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/^[ \t]*(?:[#>*+-]+[ \t]+|\d+[.)][ \t]+)/gm, "")
    .replace(/(?:^|\n)(?:hi|hello|hey|hei)(?:[!,. ]*\n|[!,.]+\s+)/gi, " ")
    .replace(/[`*_~]/g, "")
    .replace(/[\x00-\x1f\x7f\s]+/g, " ")
    .trim();
  const sentence = clean.split(/(?<=[.!?])\s/u, 1)[0].replace(/[.!?]+$/u, "");
  if (!sentence) return "";
  if (sentence.length <= maxLength) return sentence;
  const prefix = sentence.slice(0, maxLength - 1).replace(/[\uD800-\uDBFF]$/u, "");
  const boundary = prefix.lastIndexOf(" ");
  return `${boundary >= maxLength - 22 ? prefix.slice(0, boundary) : prefix.trimEnd()}…`;
}

function planSteps(value: unknown): PlanStep[] {
  return asList(value).flatMap((entry) => {
    const step = asRecord(entry);
    const text = textValue(step?.content ?? step?.text);
    if (!text) return [];
    const status = step?.status;
    return [{ text, status: status === "completed" || status === "in_progress" ? status : "pending" }];
  });
}

type ItemStreams = ReturnType<TurnRunner["itemStreams"]>;

export class TurnRunner {
  private readonly store: Store;
  private readonly options: TurnRunnerOptions;
  private readonly agents: NonNullable<TurnRunnerOptions["agents"]>;
  private readonly active = new Map<string, Run>();
  private readonly pendingChildren = new Map<AbortController, string[]>();
  private readonly lockedWorkspaces = new Map<string, string>();
  private readonly lockedProjects = new Set<string>();
  private readonly pendingApprovals = new Map<string, PendingApproval>();
  private closing = false;

  constructor(store: Store, options: TurnRunnerOptions = {}) {
    this.store = store;
    this.options = options;
    this.agents = options.agents ?? defaultAgentRegistry;
  }

  isRunning(threadId: string): boolean { return this.active.has(threadId); }

  turnContext(threadId: string) {
    const run = this.active.get(threadId);
    if (run) return { turnId: run.receipt.turnId, agentId: run.agentId, modelId: run.modelId };
  }

  private ancestors(parentId?: string | null) {
    const ids: string[] = [];
    while (parentId && !ids.includes(parentId)) {
      ids.push(parentId);
      parentId = this.store.getThread(parentId)?.parentThreadId;
    }
    return ids;
  }

  private checkCapacity(ancestors: string[]) {
    const paths = [...this.pendingChildren.values()];
    for (const run of this.active.values()) if (run.thread.isolation) paths.push(run.ancestors);
    if (paths.filter(path => path[0] === ancestors[0]).length >= 8 ||
        paths.filter(path => path.at(-1) === ancestors.at(-1)).length >= 16) {
      throw new AppError(409, "delegation_limit", "Du kan kjøre opptil åtte underagenter per tråd og seksten i hele trådtreet samtidig.");
    }
    if (this.closing || ancestors.some(id => this.active.get(id)?.controller.signal.aborted)) {
      throw new AppError(409, "delegation_stopped", "Den overordnede turen er stoppet.");
    }
  }

  reserveChild(parentId: string) {
    const ancestors = this.ancestors(parentId);
    this.checkCapacity(ancestors);
    const controller = new AbortController();
    this.pendingChildren.set(controller, ancestors);
    return { signal: controller.signal, release: () => this.pendingChildren.delete(controller) };
  }

  hasRunningDescendant(threadId: string) {
    return [...this.active.values()].some(run => run.ancestors.includes(threadId)) ||
      [...this.pendingChildren.values()].some(path => path.includes(threadId));
  }

  cancelTree(threadId: string) {
    for (const [controller, path] of this.pendingChildren) {
      if (path.includes(threadId)) controller.abort(new AppError(409, "delegation_stopped", "Delegeringen ble stoppet."));
    }
    for (const run of this.active.values()) {
      if (run.thread.id === threadId || run.ancestors.includes(threadId)) {
        run.steerId = undefined;
        run.controller.abort(new AcpFailure("aborted"));
      }
    }
  }

  get runningCount() { return this.active.size; }

  isAgentRunning(agentId: string) {
    return [...this.active.values()].some(run => canonicalAgentId(run.agentId) === canonicalAgentId(agentId));
  }

  isProjectLocked(projectId: string) {
    return this.lockedProjects.has(projectId) || [...this.lockedWorkspaces.values()].includes(projectId);
  }

  async withIdleWorkspace<T>(projectId: string, cwd: string, action: () => Promise<T>) {
    if (this.lockedProjects.has(projectId) || this.lockedWorkspaces.has(cwd) ||
        [...this.active.values()].some(run => (run.thread.worktreePath ?? run.project.path) === cwd)) {
      throw new AppError(409, "workspace_busy", "Arbeidsområdet er i bruk.");
    }
    this.lockedWorkspaces.set(cwd, projectId);
    try { return await action(); }
    finally { this.lockedWorkspaces.delete(cwd); }
  }

  async withIdleProject<T>(projectId: string, action: () => Promise<T>) {
    if (this.isProjectLocked(projectId) || [...this.active.values()].some(run => run.project.id === projectId)) {
      throw new AppError(409, "workspace_busy", "Stopp aktive turer før du endrer arbeidsområdet.");
    }
    this.lockedProjects.add(projectId);
    try { return await action(); }
    finally { this.lockedProjects.delete(projectId); }
  }

  private saveQueue(threadId: string, queue: QueuedTurnItem[]) {
    this.store.updateThread(threadId, { queuedTurns: queue });
    this.options.broadcastThread?.(threadId, { type: "thread.queue.updated", threadId, queue });
  }

  queue(threadId: string) { return getThread(this.store, threadId).queuedTurns ?? []; }

  editQueued(threadId: string, id: string, text?: string) {
    const items = this.queue(threadId);
    const item = items.find(item => item.id === id);
    if (!item) throw new AppError(404, "queue_item_not_found", "Fant ikke meldingen.");
    const queue = text === undefined ? items.filter(item => item.id !== id)
      : items.map(item => item.id === id ? { ...item, text } : item);
    this.saveQueue(threadId, queue);
    return queue;
  }

  async promoteQueued(threadId: string, id: string) {
    const item = this.queue(threadId).find(item => item.id === id);
    if (!item) throw new AppError(404, "queue_item_not_found", "Fant ikke meldingen.");
    const run = this.active.get(threadId);
    if (!run) return this.startTurn(threadId, item);
    if (run.steerId && run.steerId !== id) throw new AppError(409, "steer_pending", "Tråden bytter melding.");
    this.cancelTree(threadId);
    run.steerId = id;
    await run.completion;
    const receipt = this.store.getTurnReceipt(threadId, item.requestId);
    if (!receipt) throw new AppError(409, "steer_paused", "Den nye turen ble satt på pause.");
    return receipt;
  }

  async deliver(threadId: string, input: StartTurnRequest) {
    const receipt = this.store.getTurnReceipt(threadId, input.requestId);
    if (receipt) return receipt;
    const items = this.queue(threadId);
    const existing = items.find(item => item.requestId === input.requestId);
    if (existing) {
      if (input.delivery === "steer" || (!this.isRunning(threadId) && input.delivery !== "queue")) return this.promoteQueued(threadId, existing.id);
      return { queued: existing };
    }
    if (!input.delivery || input.delivery === "send" || (!this.isRunning(threadId) && !(input.delivery === "queue" && items.length))) return this.startTurn(threadId, input);
    if (items.length >= 20) throw new AppError(409, "queue_full", "Køen er full.");
    if (input.delivery === "steer" && this.active.get(threadId)?.steerId) throw new AppError(409, "steer_pending", "Tråden bytter melding.");
    this.turnAttachments(threadId, input.attachmentIds);
    const { delivery: mode, ...message } = input;
    const id = randomUUID();
    const queued = { ...message, mode, id, threadId, createdAt: Date.now() };
    this.saveQueue(threadId, [...items, queued]);
    return mode === "steer" ? this.promoteQueued(threadId, id) : { queued };
  }

  private turnAttachments(threadId: string, ids?: string[]) {
    const attachments = this.options.attachments?.forThread(threadId, ids ?? []) ?? [];
    if (attachments.reduce((count, attachment) => count + attachment.size, 0) > 32 * 1024 * 1024) {
      throw new AppError(413, "attachments_too_large", "Vedleggene kan til sammen være opptil 32 MiB per melding.");
    }
    return attachments;
  }

  startTurn(threadId: string, input: StartTurnRequest): TurnReceipt {
    const stored = getThread(this.store, threadId);
    const selection = { ...(input.agentId && { agentId: input.agentId }), ...(input.modelId !== undefined && { modelId: input.modelId }),
      ...(input.reasoningEffort && { reasoningEffort: input.reasoningEffort }) };
    const thread = { ...stored, ...selection };
    if (typeof input.requestId !== "string" || !input.requestId.trim() || input.requestId.length > 256 ||
        typeof input.text !== "string" || (!input.text.trim() && !input.attachmentIds?.length) || input.text.length > 256_000) {
      throw new AppError(400, "invalid_turn", "Oppgi en forespørsels-ID og en melding.");
    }
    const previous = this.store.getTurnReceipt(threadId, input.requestId);
    if (previous) return previous;
    if (this.closing) throw new AppError(503, "server_stopping", "Serveren avsluttes.");
    if (this.isRunning(threadId)) throw new AppError(409, "turn_running", "Det pågår allerede en tur i denne tråden.");
    const project = getProject(this.store, thread.projectId);
    if (this.lockedProjects.has(project.id) || this.lockedWorkspaces.has(thread.worktreePath ?? project.path)) throw new AppError(409, "workspace_busy", "Arbeidsområdet oppdateres.");
    const attachments = this.turnAttachments(threadId, input.attachmentIds);
    const receipt = { threadId, requestId: input.requestId, turnId: randomUUID() };
    const interval = (this.store.getSettings().idleCompactionMinutes ?? 0) * 60_000;
    const compactHistory = interval > 0 && Date.now() - thread.updatedAt >= interval;
    const ancestors = this.ancestors(thread.parentThreadId);
    if (thread.isolation) this.checkCapacity(ancestors);
    const run: Run = { ancestors, thread, project, receipt, attachments, compactHistory, agentId: thread.agentId, modelId: thread.modelId, controller: new AbortController(), emittedOutput: false, approvals: new Set() };
    this.active.set(threadId, run);
    try {
      const message = this.item(run, { type: "user", text: input.text,
        ...(attachments.length && { attachmentIds: attachments.map(({ id }) => id) }) });
      const title = thread.title === "Ny tråd" || thread.title === "New thread"
        ? this.applyTitleTemplate(cleanTitle(input.text, 64) || "Kodeforespørsel", project.name)
        : thread.title;
      const queue = thread.queuedTurns?.filter(item => item.requestId !== input.requestId);
      const dequeued = queue?.length !== thread.queuedTurns?.length;
      const updated = this.store.beginTurn(receipt, message, { ...selection, title, running: true,
        awaitingApproval: false, lastStatus: "idle", ...(dequeued && { queuedTurns: queue }) });
      this.options.broadcastThread?.(threadId, { type: "timeline.upsert", threadId, item: message });
      if (dequeued) this.options.broadcastThread?.(threadId, { type: "thread.queue.updated", threadId, queue: queue! });
      this.options.broadcastGlobal?.({ type: "thread.updated", thread: updated });
    } catch (error) {
      this.active.delete(threadId);
      throw error;
    }
    run.completion = Promise.resolve().then(() => this.execute(run, input.text)).catch((error) => this.options.onError?.(error));
    return receipt;
  }

  cancel(threadId: string, turnId: string): void {
    getThread(this.store, threadId);
    const run = this.active.get(threadId);
    if (run?.receipt.turnId === turnId) this.cancelTree(threadId);
  }

  resolveApproval(threadId: string, approvalId: string, decision: Decision): void {
    getThread(this.store, threadId);
    if (decision !== "allow" && decision !== "deny") throw new AppError(400, "invalid_decision", "Velg Tillat eller Avslå.");
    const pending = this.pendingApprovals.get(approvalId);
    if (pending?.threadId !== threadId) throw new AppError(404, "approval_not_found", "Fant ingen ventende godkjenning.");
    pending.decide(decision);
  }

  async waitForIdle(threadId: string): Promise<void> {
    while (this.active.has(threadId)) await this.active.get(threadId)!.completion;
  }

  async close(): Promise<void> {
    this.closing = true;
    const runs = [...this.active.values()];
    for (const run of runs) run.controller.abort(new AcpFailure("aborted"));
    await Promise.all(runs.map((run) => run.completion));
  }

  regenerateThreadTitle(threadId: string): { title: string; source: "local" } {
    const thread = getThread(this.store, threadId);
    const items = this.store.getTimeline(threadId);
    const titles = (type: "user" | "assistant") => items.flatMap((item) => item.type === type ? [cleanTitle(item.text)] : []);
    const userTitles = titles("user");
    const assistantTitles = titles("assistant");
    if (!userTitles.length && !assistantTitles.length) throw new AppError(400, "no_messages", "Legg til en melding før du lager en ny tittel.");
    const title = this.applyTitleTemplate(userTitles.find(Boolean) ?? assistantTitles.find(Boolean) ?? "Samtale om kode",
      getProject(this.store, thread.projectId).name);
    this.patchThread(threadId, { title });
    return { title, source: "local" };
  }

  private applyTitleTemplate(title: string, project: string) {
    const template = this.store.getSettings().threadTitleInstructions;
    if (!template?.includes("{title}")) return title;
    return template.replace(/\{(title|project)\}/g, (_, key) => key === "title" ? title : project).trim().slice(0, 256) || title;
  }

  private async execute(run: Run, prompt: string): Promise<void> {
    const { thread, project, controller } = run;
    let agentId = thread.agentId;
    let status: "done" | "error" | "stopped" = "done";
    const streams = this.itemStreams(run);
    let reportedSkippedFiles = false;
    const onSkippedFiles = () => {
      if (reportedSkippedFiles) return;
      reportedSkippedFiles = true;
      this.notice(run, "info", "Enkelte usporede filer ble utelatt fra Git-sjekkpunktet.");
    };
    const checkpoint = await this.captureCheckpoint(run, onSkippedFiles);
    try {
      let usage: Usage;
      try {
        usage = await this.drive(run, agentId, thread.modelId, prompt, streams);
      } catch (initial) {
        const settings = this.store.getSettings();
        const fallback = project.fallbackAgentId ?? settings.fallbackAgentId;
        if (thread.isolation || agentId.startsWith("inst:") || run.emittedOutput || controller.signal.aborted || !fallback || fallback === agentId || !isRetryable(initial)) throw initial;
        const ready = await this.readyAgent(fallback, controller.signal).catch(() => undefined);
        controller.signal.throwIfAborted();
        if (!ready?.ready) throw initial;
        // Let the fallback agent choose its default model.
        const selection = { agentId: ready.id, modelId: null };
        const usageLimit = initial.kind === "usage-limit";
        if (usageLimit) this.patchThread(thread.id, selection);
        this.output(run, { type: "model_switch", ...selection, previousAgentId: agentId, previousModelId: thread.modelId });
        this.output(run, { type: "notice", level: "info", text: usageLimit
          ? `Agenten nådde bruksgrensen. Byttet til ${ready.name}.`
          : `${initial.message} Prøver på nytt med ${ready.name}.` });
        agentId = selection.agentId;
        run.agentId = agentId;
        run.modelId = selection.modelId;
        usage = await this.drive(run, agentId, selection.modelId, prompt, streams);
      }
      controller.signal.throwIfAborted();
      this.store.recordUsage(agentId, thread.id, usage.inputTokens, usage.outputTokens);
      this.options.broadcastGlobal?.({ type: "usage.updated", usage: this.store.getUsageSummary() });
    } catch (error) {
      const stopped = controller.signal.aborted || (error instanceof AcpFailure && error.kind === "aborted");
      if (stopped && !run.steerId) this.cancelTree(thread.id);
      status = stopped ? "stopped" : "error";
      if (!stopped && !(error instanceof AcpFailure)) this.options.onError?.(error);
      streams.finish(true);
      this.write(this.item(run, {
        type: "notice", level: stopped ? "info" : "error",
        text: run.steerId ? "Turen ble styrt av bruker." : stopped ? "Turen ble stoppet." : error instanceof AcpFailure ? error.message : "Kunne ikke fullføre turen.",
      }));
    } finally {
      try {
        if (checkpoint) {
          try {
            const complete = await finishCheckpoint(checkpoint, onSkippedFiles);
            this.options.saveCheckpoint?.(complete);
            this.options.broadcastGlobal?.({ type: "git.changed", projectId: project.id, threadId: thread.id });
          } catch (error) {
            this.notice(run, "info", "Kunne ikke fullføre Git-sjekkpunktet for denne turen.");
            this.options.onError?.(error);
          }
        }
        for (const approvalId of run.approvals) this.pendingApprovals.get(approvalId)?.decide(null);
        streams.finish(status !== "done");
        this.patchThread(thread.id, { running: false, awaitingApproval: false, lastStatus: status });
      } finally {
        this.active.delete(thread.id);
        this.options.releaseMcp?.(thread.id);
      }
      if (!this.closing && (run.steerId || (status === "done" && !controller.signal.aborted))) {
        const queue = this.queue(thread.id);
        const next = run.steerId ? queue.find(item => item.id === run.steerId) : queue[0];
        if (next) {
          try { this.startTurn(thread.id, next); }
          catch (error) {
            this.notice(run, "warning", "Kunne ikke starte den neste meldingen. Køen er satt på pause.");
            this.options.onError?.(error);
          }
        }
      }
    }
  }

  private notice(run: Run, level: "info" | "warning", text: string) {
    this.write(this.item(run, { type: "notice", level, text }));
  }

  private async captureCheckpoint(run: Run, onSkippedFiles: () => void) {
    const { thread, project, receipt } = run;
    if (!this.options.saveCheckpoint) return;
    let checkpoint: StoredCheckpoint | undefined;
    try {
      checkpoint = await beginCheckpoint(thread.worktreePath ?? project.path, thread.id, receipt.turnId, onSkippedFiles);
      if (checkpoint) this.options.saveCheckpoint(checkpoint);
      else this.notice(run, "info", "Arbeidsområdet er utenfor Git. Turen har derfor ikke noe sjekkpunkt.");
      return checkpoint;
    } catch (error) {
      if (checkpoint) await releaseCheckpoint(checkpoint);
      this.notice(run, "info", "Kunne ikke opprette et Git-sjekkpunkt for denne turen.");
      this.options.onError?.(error);
    }
  }

  private async readyAgent(agentId: string, signal: AbortSignal): Promise<AgentStatus> {
    signal.throwIfAborted();
    const { enabledAgents } = this.store.getSettings();
    const cached = this.agents.listAgents(enabledAgents).find(({ id }) => id === canonicalAgentId(agentId));
    if (!cached) throw new AcpFailure("protocol", "Den valgte agenten er utilgjengelig.");
    if (cached.ready || cached.error) return cached;
    let onAbort = () => {};
    const cancelled = new Promise<never>((_, reject) => {
      onAbort = () => reject(signal.reason);
      signal.addEventListener("abort", onAbort, { once: true });
    });
    try {
      return await Promise.race([this.agents.probeAgent(agentId, enabledAgents), cancelled]);
    } finally {
      signal.removeEventListener("abort", onAbort);
    }
  }

  private async drive(run: Run, agentId: string, modelId: string | null, prompt: string, streams: ItemStreams): Promise<Usage> {
    run.controller.signal.throwIfAborted();
    if (agentId === "demo") return this.demoTurn(run, modelId, prompt, streams);
    const agent = await this.readyAgent(agentId, run.controller.signal);
    run.controller.signal.throwIfAborted();
    const command = this.agents.commandFor(agentId);
    if (!agent.installed || !command) throw new AcpFailure("crash", `${agent.name} er utilgjengelig på denne maskinen.`);
    if (run.thread.isolation && !agent.enabled) throw new AcpFailure("protocol", "Den valgte leverandøren er deaktivert.");
    if (!agent.ready) throw new AcpFailure(this.agents.failureFor?.(agentId) ?? "protocol", agent.error ?? `${agent.name} er ikke klar. Test agenten og prøv igjen.`);
    if (command.native) {
      return runNativeTurn(command, run.thread.worktreePath ?? run.project.path, run.thread, modelId,
        this.turnPrompt(run, this.withAttachmentPaths(run, prompt)), run.controller.signal, streams, this.allServers(run.thread));
    }
    return this.externalTurn(run, command.protocol === "pi" || agentId === "pi", command, modelId, prompt, streams);
  }

  private async demoTurn(run: Run, modelId: string | null, prompt: string, streams: ItemStreams): Promise<Usage> {
    if (modelId === "demo-rate-limit" || prompt.includes("[simulate-rate-limit]")) throw new AcpFailure("usage-limit");
    const signal = run.controller.signal;
    const tick = () => delay(60, undefined, { signal });
    const planOnly = run.thread.planMode;
    const thinking = modelId === "demo-pro" ? "Jeg går gjennom forespørselen og ser på prosjektet" : "Jeg går gjennom forespørselen";
    streams.chunk("thinking", thinking);
    await tick();
    streams.chunk("thinking", " før jeg foreslår neste steg.");
    streams.finishText();
    if (planOnly || /\bplan\b/i.test(prompt)) {
      this.output(run, { type: "plan", steps: [
        { text: "Gå gjennom forespørselen og finn de aktuelle filene.", status: "completed" },
        { text: "Skisser den minste endringen som løser oppgaven.", status: "in_progress" },
        { text: "Kjør de relevante kontrollene og oppsummer resultatet.", status: "pending" },
      ] });
    }
    if (run.thread.permissionMode === "ask" && /\b(?:deploy|approve|godkjenn|utrulling)\b/i.test(prompt)) {
      const approved = await this.requestApproval(run, "Godkjenn simulert utrulling", "Vil du fortsette den lokale demonstrasjonen?");
      signal.throwIfAborted();
      if (approved === "deny") {
        streams.chunk("assistant", "Utrullingen ble avslått. Demoen hoppet over simuleringen.");
        streams.finishText();
        return { inputTokens: Math.ceil(prompt.length / 4), outputTokens: 14 };
      }
    }
    streams.tool("demo", { name: "Undersøk prosjektet", status: "running", input: "Les prosjektoversikten" });
    await tick();
    streams.tool("demo", { status: "done", output: "Demoen har gått gjennom prosjektet." });
    if (!planOnly) this.output(run, {
      type: "diff", path: "README.md", patch: "--- a/README.md\n+++ b/README.md\n@@ -1 +1,2 @@\n # Prosjekt\n+Gjennomgått i den lokale demoen.\n",
    });
    await tick();
    const answer = planOnly ? "Planen er klar til gjennomgang." : "Jeg gikk gjennom demoprosjektet og laget et lite endringsforslag.";
    streams.chunk("assistant", answer);
    await tick();
    const conclusion = planOnly ? "\n\nDu kan gå gjennom stegene før du gjør endringer." : "\n\nDu ser en forhåndsvisning av endringene. Filene dine er urørt.";
    streams.chunk("assistant", conclusion);
    await tick();
    streams.finishText();
    return { inputTokens: Math.ceil(prompt.length / 4), outputTokens: Math.ceil((answer.length + conclusion.length) / 4) };
  }

  private turnPrompt(run: Run, prompt: string): string {
    const { thread } = run;
    const history = this.store.getTimeline(thread.id).filter((item) => item.turnId !== run.receipt.turnId &&
      (item.type === "user" || (item.type === "assistant" && !item.streaming))).slice(-20);
    const transcript = history.map((item, index) => {
      if (item.type !== "user" && item.type !== "assistant") return "";
      const text = run.compactHistory && index < history.length - 6 && item.text.length > 480 ? item.text.slice(0, 479) + "…" : item.text;
      return `${item.type === "user" ? "Bruker" : "Assistent"}: ${text}`;
    }).join("\n").slice(-24_000);
    const instruction = thread.planMode ? "Planmodus er aktiv. Undersøk og forklar uten å gjøre endringer.\n\n" : "";
    const summary = thread.goalSummary?.replace(/[\p{Cc}\p{Cf}\s]+/gu, " ").trim()
      .replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
    const goal = thread.goalMode ? `Målmodus: Arbeid grundig mot målet, kontroller resultatet og oppgi eventuelle hindringer.${summary ? "\n<goal>" + summary + "</goal>" : ""}\n\n` : "";
    return `${instruction}${goal}${transcript ? `Tidligere samtale:\n${transcript}\n\nNy melding:\n` : ""}${prompt}`;
  }

  private withAttachmentPaths(run: Run, prompt: string, attachments = run.attachments) {
    if (!attachments.length || !this.options.attachments) return prompt;
    const store = this.options.attachments;
    return `${prompt}\n\nVedleggsfiler:\n${attachments.map(file => `- ${file.name}: ${store.path(file)}`).join("\n")}`;
  }

  private async acpPrompt(run: Run, prompt: string, capabilities: unknown) {
    const store = this.options.attachments;
    const blocks: Record<string, unknown>[] = [];
    const paths: Attachment[] = [];
    const formats = asRecord(capabilities);
    for (const file of run.attachments) {
      if (!store) break;
      if (file.mimeType.startsWith("image/") && formats?.image === true) {
        blocks.push({ type: "image", mimeType: file.mimeType, data: (await store.read(file)).toString("base64") });
      } else if (formats?.embeddedContext === true && !file.mimeType.startsWith("image/")) {
        const content = await store.read(file);
        blocks.push({ type: "resource", resource: {
          uri: pathToFileURL(store.path(file)).href, mimeType: file.mimeType,
          ...(file.mimeType === "text/plain" ? { text: content.toString("utf8") } : { blob: content.toString("base64") }),
        } });
      } else if (file.mimeType === "text/plain" && file.size <= 128 * 1024) {
        blocks.push({ type: "text", text: `Vedlegg ${file.name}:\n${(await store.read(file)).toString("utf8")}` });
      } else {
        paths.push(file);
      }
    }
    return [{ type: "text", text: this.turnPrompt(run, this.withAttachmentPaths(run, prompt, paths)) }, ...blocks];
  }

  private async externalTurn(
    run: Run, pi: boolean, command: AgentCommand,
    modelId: string | null, prompt: string, streams: ItemStreams,
  ): Promise<Usage> {
    const { thread } = run;
    const cwd = thread.worktreePath ?? run.project.path;
    let usage = { ...noUsage };
    const signal = run.controller.signal;
    const setUsage = (data: unknown) => {
      const reported = asRecord(data);
      if (reported) usage = {
        inputTokens: tokenCount(reported.inputTokens ?? reported.input_tokens ?? reported.input),
        outputTokens: tokenCount(reported.outputTokens ?? reported.output_tokens ?? reported.output),
      };
    };
    const mcpServers = pi ? this.allServers(thread) : [];
    const createClient = () => new AcpClient({
      ...command, cwd, signal,
      ...(pi && mcpServers.length && { env: { ...command.env, AGENTIC_CODE_PI_MCP_SERVERS: JSON.stringify(mcpServers) } }),
      ...(pi && { args: [...command.args ?? [], "--no-session",
        ...(thread.planMode || thread.permissionMode === "ask" ? ["--tools", "read"] : []),
        ...(mcpServers.length ? ["--extension", fileURLToPath(new URL("./agents/pi-mcp.mjs", import.meta.url))] : [])] }),
      onUpdate: (update) => {
        if (signal.aborted) return;
        const content = asRecord(update.content);
        switch (update.sessionUpdate) {
          case "agent_message_chunk":
          case "agent_thought_chunk":
            if (content?.type === "text") streams.chunk(update.sessionUpdate === "agent_message_chunk" ? "assistant" : "thinking", textValue(content.text));
            break;
          case "tool_call":
          case "tool_call_update": {
            const id = textValue(update.toolCallId);
            if (!id) break;
            const status = update.status === "completed" ? "done" : update.status === "failed" ? "error" : "running";
            streams.tool(id, {
              name: textValue(update.title) || undefined,
              input: userVisibleText(update.rawInput), output: userVisibleText(update.rawOutput), status,
            });
            for (const value of asList(update.content)) {
              const diff = asRecord(value);
              if (diff?.type !== "diff" || typeof diff.path !== "string" || typeof diff.newText !== "string") continue;
              const oldText = textValue(diff.oldText).split("\n");
              const newText = diff.newText.split("\n");
              const patch = [`@@ -1,${oldText.length} +1,${newText.length} @@`,
                ...oldText.map((line) => "-" + line), ...newText.map((line) => "+" + line)].join("\n");
              this.output(run, { type: "diff", path: diff.path, patch });
            }
            break;
          }
          case "plan": streams.plan(planSteps(update.entries)); break;
          case "usage_update": setUsage(update.usage ?? update); break;
        }
      },
      onPermission: async (request) => {
        const current = getThread(this.store, thread.id);
        const options = asList(request.options).map(asRecord);
        const select = (kind: string) => options.find((option) => option?.kind === kind && typeof option.optionId === "string")?.optionId as string | undefined;
        // Never grant blanket approvals. A plan may request a write even with a read-only prompt.
        const reject = () => select("reject_once") ?? select("reject_always") ?? null;
        const allow = select("allow_once");
        if (current.planMode || thread.planMode || !allow) return reject();
        if (current.permissionMode !== "ask" && thread.permissionMode !== "ask") return allow;
        const tool = asRecord(request.toolCall);
        streams.finishText();
        const choice = await this.requestApproval(run, textValue(tool?.title) || "Vil du tillate agentens handling?", userVisibleText(tool?.rawInput));
        return choice === "allow" ? allow : choice === "deny" ? reject() : null;
      },
    }, pi ? "pi" : "acp");
    let client = createClient();
    try {
      if (pi) {
        const message = this.turnPrompt(run, this.withAttachmentPaths(run, prompt));
        if (modelId) {
          const separator = modelId.indexOf("/");
          if (separator < 1) throw new AcpFailure("protocol", "Velg en av de tilgjengelige Pi-modellene.");
          await client.piCommand("set_model", { provider: modelId.slice(0, separator), modelId: modelId.slice(separator + 1) });
        }
        if (thread.reasoningEffort && thread.isolation) {
          await client.piCommand("set_thinking_level", { level: thread.reasoningEffort });
        }
        let failure: AcpFailure | undefined;
        const readResult = (entry: unknown, includeUsage: boolean) => {
          const assistant = asRecord(entry);
          if (assistant?.role !== "assistant") return;
          if (includeUsage && assistant.usage) {
            const tokens = asRecord(assistant.usage);
            usage.inputTokens += tokenCount(tokens?.input) + tokenCount(tokens?.cacheRead) + tokenCount(tokens?.cacheWrite);
            usage.outputTokens += tokenCount(tokens?.output);
          }
          if (assistant.stopReason === "error") failure = classifyAgentError(assistant.errorMessage);
          else if (assistant.stopReason === "aborted") failure = new AcpFailure("aborted");
          else failure = undefined;
        };
        await client.piPrompt(message, (event) => {
          if (signal.aborted) return;
          if (event.type === "turn_end") readResult(event.message, true);
          if (event.type === "agent_end") readResult(asList(event.messages).findLast((value) => asRecord(value)?.role === "assistant"), false);
          if (event.type === "agent_settled" && event.aborted === true) failure ??= new AcpFailure("aborted");
          if (event.type === "error") throw classifyAgentError(event.error ?? event.message);
          if (event.type === "message_update") {
            const delta = asRecord(event.assistantMessageEvent);
            if (delta?.type === "text_delta" || delta?.type === "thinking_delta") {
              streams.chunk(delta.type === "text_delta" ? "assistant" : "thinking", textValue(delta.delta));
            }
          }
          if (typeof event.type === "string" && event.type.startsWith("tool_execution_") && typeof event.toolCallId === "string") {
            streams.tool(event.toolCallId, {
              name: textValue(event.toolName) || undefined, input: userVisibleText(event.args),
              output: userVisibleText(event.result ?? event.partialResult),
              status: event.type === "tool_execution_end" ? event.isError === true ? "error" : "done" : "running",
            });
          }
        });
        if (failure) throw failure;
      } else {
        let peer = await client.initialize();
        const capabilities = asRecord(asRecord(peer.agentCapabilities)?.mcpCapabilities);
        const { builtIn, servers } = await this.sessionServers(run, capabilities, command.env);
        let session;
        try {
          session = await client.newSession(cwd, [...builtIn, ...servers]);
        } catch (error) {
          signal.throwIfAborted();
          if (!servers.length || client.signal.aborted && client.signal.reason?.kind === "auth") throw error;
          const reported = error instanceof AcpFailure ? error.mcpServerNames : undefined;
          const names = (reported?.length ? reported : servers.map(server => server.name)).map(name => `«${name}»`).join(", ");
          this.notice(run, "warning", `Kunne ikke starte økten med følgende MCP-servere: ${names}. Prøver igjen uten de konfigurerte serverne.`);
          await client.close();
          signal.throwIfAborted();
          client = createClient();
          peer = await client.initialize();
          session = await client.newSession(cwd, builtIn);
        }
        const model = findSessionConfig(session, "model");
        const currentModel = model?.currentValue ?? asRecord(session.models)?.currentModelId;
        if (modelId && modelId !== currentModel) await client.setModel(modelId, textValue(model?.id) || undefined);
        const reasoning = sessionReasoningOptions(session);
        if (thread.reasoningEffort && reasoning?.efforts.includes(thread.reasoningEffort) && reasoning.value !== thread.reasoningEffort) {
          await client.setConfigOption(reasoning.id, thread.reasoningEffort);
        }
        if (thread.planMode) {
          const config = findSessionConfig(session, "mode");
          const modes = asRecord(session.modes);
          const plan = asList(config?.options ?? modes?.availableModes).map(asRecord).find((entry) =>
            /^(?:plan|plan-mode|read-only|readonly)$/i.test(textValue(entry?.value ?? entry?.id)));
          const selected = textValue(plan?.value ?? plan?.id);
          if (selected && selected !== (config?.currentValue ?? modes?.currentModeId)) {
            await client.setMode(selected, textValue(config?.id) || undefined);
          }
        }
        const result = await client.prompt(await this.acpPrompt(run, prompt, asRecord(peer.agentCapabilities)?.promptCapabilities));
        setUsage(result.usage ?? result);
        if (result.stopReason === "cancelled") throw new AcpFailure("aborted");
        if (result.stopReason === "refusal") throw new AcpFailure("protocol", "Agenten avslo forespørselen.");
      }
      streams.finish(false);
      return usage;
    } finally {
      await client.close();
    }
  }

  private configuredServers(thread: Thread) {
    return thread.planMode || thread.permissionMode === "ask" ? [] : this.options.mcpServers?.(thread.id) ?? [];
  }

  private allServers(thread: Thread) {
    const bridge = this.options.bridgeServer?.(thread.id);
    return [...(bridge ? [bridge] : []), ...this.configuredServers(thread)];
  }

  private async sessionServers(run: Run, capabilities?: Record<string, unknown>, env?: NodeJS.ProcessEnv) {
    const supports = (server: AcpMcpServer) => !("type" in server) || capabilities?.[server.type] === true;
    const bridge = this.options.bridgeServer?.(run.thread.id);
    const transport = bridge && (supports(bridge) ? bridge : localBridgeStdio(bridge));
    const builtIn = transport ? [transport] : [];
    const configured = this.configuredServers(run.thread);
    const servers: AcpMcpServer[] = [];
    for (const server of configured.filter(supports)) {
      if ("command" in server) {
        const environment = { ...env, ...Object.fromEntries(server.env.map(({ name, value }) => [name, value])) };
        const [command] = await findCommands([server.command], environment);
        if (!command) {
          this.notice(run, "warning", `Fant ikke kommandoen for MCP-serveren «${server.name}». Økten fortsetter uten denne serveren.`);
          continue;
        }
        servers.push({ ...server, command });
      } else servers.push(server);
    }
    return { builtIn, servers };
  }

  private requestApproval(run: Run, title: string, detail?: string): Promise<Decision | null> {
    const { signal } = run.controller;
    signal.throwIfAborted();
    const approvalId = randomUUID();
    const item = this.item(run, { type: "approval", approvalId, title, detail, status: "pending" }) as Item<"approval">;
    return new Promise((resolve, reject) => {
      const settle = (decision: Decision | null) => {
        if (!this.pendingApprovals.delete(approvalId)) return;
        run.approvals.delete(approvalId);
        signal.removeEventListener("abort", abort);
        try {
          this.write({ ...item, status: decision === "allow" ? "allowed" : decision === "deny" ? "denied" : "cancelled" });
          this.patchThread(run.thread.id, { awaitingApproval: run.approvals.size > 0 });
          resolve(decision);
        } catch (error) {
          reject(error);
        }
      };
      const abort = () => settle(null);
      this.pendingApprovals.set(approvalId, { threadId: run.thread.id, decide: settle });
      run.approvals.add(approvalId);
      signal.addEventListener("abort", abort, { once: true });
      try {
        this.patchThread(run.thread.id, { awaitingApproval: true });
        this.output(run, item);
      } catch (error) {
        this.pendingApprovals.delete(approvalId);
        run.approvals.delete(approvalId);
        signal.removeEventListener("abort", abort);
        reject(error);
      }
    });
  }

  private item(run: Run, fields: TimelineFields): TimelineItem {
    return { ...fields, id: randomUUID(), threadId: run.thread.id, turnId: run.receipt.turnId, createdAt: Date.now() };
  }

  private write(item: TimelineItem): void {
    this.store.upsertTimelineItem(item);
    this.options.broadcastThread?.(item.threadId, { type: "timeline.upsert", threadId: item.threadId, item });
  }

  private output(run: Run, fields: TimelineFields | TimelineItem): void {
    run.controller.signal.throwIfAborted();
    run.emittedOutput = true;
    this.write("id" in fields ? fields : this.item(run, fields));
  }

  private patchThread(threadId: string, patch: ThreadPatch): void {
    const thread = this.store.updateThread(threadId, patch);
    if (thread) this.options.broadcastGlobal?.({ type: "thread.updated", thread });
  }

  private itemStreams(run: Run) {
    let current: Item<"assistant" | "thinking"> | undefined;
    let currentPlan: Item<"plan"> | undefined;
    const tools = new Map<string, Item<"tool">>();
    const finishText = () => {
      if (!current) return;
      this.write({ ...current, streaming: false });
      current = undefined;
    };
    return {
      finishText,
      chunk: (type: "assistant" | "thinking", text: string) => {
        if (!text) return;
        if (current?.type !== type) {
          finishText();
          current = this.item(run, { type, streaming: true, text: "" }) as Item<"assistant" | "thinking">;
        }
        current = { ...current, text: current.text + text };
        this.output(run, current);
      },
      tool: (id: string, patch: Partial<Pick<Item<"tool">, "name" | "status" | "input" | "output">>) => {
        finishText();
        const existing = tools.get(id);
        const previous = existing ?? this.item(run, { type: "tool", name: "Agentverktøy", status: "running" }) as Item<"tool">;
        const item = {
          ...previous, name: patch.name ?? previous.name, status: patch.status ?? previous.status,
          input: patch.input ?? previous.input, output: patch.output ?? previous.output,
        };
        tools.set(id, item);
        if (item.name !== previous.name || item.status !== previous.status || item.input !== previous.input ||
            item.output !== previous.output || !existing) this.output(run, item);
      },
      plan: (steps: PlanStep[]) => {
        if (!steps.length) return;
        finishText();
        currentPlan = currentPlan ? { ...currentPlan, steps } : this.item(run, { type: "plan", steps }) as Item<"plan">;
        this.output(run, currentPlan);
      },
      finish: (failed: boolean) => {
        finishText();
        for (const [id, item] of tools) {
          if (item.status !== "running") continue;
          const finished = { ...item, status: failed ? "error" : "done" } as const;
          tools.set(id, finished);
          this.write(finished);
        }
      },
    };
  }
}
