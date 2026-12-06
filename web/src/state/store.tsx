import {
  createContext, useCallback, useContext, useEffect, useRef, useState,
  type ReactNode,
} from "react";
import { AGENT_CATALOG } from "../../../shared/agents.ts";
import type {
  AgentStatus, ApprovalResponse, BootstrapPayload, CreateProject, CreateProviderInstance, CreateThread, FileWriteRequest,
  GitStatusSummary, MaintenanceRun, QueuedTurnItem, ReasoningEffort, SidebarDiffStats, Thread, TimelineItem,
  UpdateProject, UpdateProviderInstance, UpdateThread, UsageSummary, WorkspaceMode, WsServerEvent,
} from "../../../shared/protocol.ts";
import {
  api, ApiRequestError, isQueuedDelivery, openEventStream, type ConnectionStatus, type createApi, type MergePullRequestRequest,
  type TurnDelivery,
} from "../lib/api.ts";
import { applyAppearance } from "../lib/themes.ts";
import { useDefaultPlanMode } from "../lib/device-prefs.ts";
import { resolvePreferences, worktreeBranchName, type ExtendedSettings, type SettingsPatch } from "../lib/settings-compat.ts";
import { moveProjectDraft, readActiveProject, readActiveThread, readDrafts, writeActiveProject, writeActiveThread, writeDrafts } from "./workspace-session.ts";
import { forgetFileDrafts } from "../lib/dirty-files.ts";

const defaultSettings: ExtendedSettings = {
  theme: "system", composerStyle: "roomy", defaultAgentId: "acp:codex",
  fallbackAgentId: null, favoriteModels: [], enabledAgents: [], autoEnabledAgents: [], customGitHosts: [],
  providerInstances: [], sidebarGroupByProject: true, sidebarSeparateWorking: true,
};
const emptyTimeline: TimelineItem[] = [];

export function modelKey(agentId: string, modelId: string) {
  return `${agentId}/${modelId}`;
}

export function filterModelsGlobally(agents: readonly AgentStatus[], query: string) {
  const normalize = (text: string) => text.normalize("NFKC").toLocaleLowerCase("nb");
  const terms = normalize(query).trim().split(/\s+/).filter(Boolean);
  return [...agents].sort((a, b) => Number(b.ready) - Number(a.ready)).flatMap((agent) =>
    agent.models.filter((model) => {
      const haystack = normalize([agent.name, agent.id, model.name, model.id, model.description].join(" "));
      return terms.every((term) => haystack.includes(term));
    }).map((model) => ({ agent, model, key: modelKey(agent.id, model.id) })),
  );
}

export function upsertTimeline(items: TimelineItem[], item: TimelineItem): TimelineItem[] {
  const index = items.findIndex(({ id }) => id === item.id);
  if (index < 0) return [...items, item];
  const result = [...items];
  result[index] = item;
  return result;
}

export function getPendingApproval(items: readonly TimelineItem[]) {
  return items.find((item): item is Extract<TimelineItem, { type: "approval" }> =>
    item.type === "approval" && item.status === "pending");
}

function replaceEntity<T extends { id: string; updatedAt?: number }>(items: T[], item: T) {
  const previous = items.find(({ id }) => id === item.id);
  if (!previous) return [...items, item];
  if ((previous.updatedAt ?? 0) > (item.updatedAt ?? 0)) return items;
  return items.map((entry) => entry.id === item.id ? item : entry);
}

function applyEntityEvent(data: BootstrapPayload, event: WsServerEvent): BootstrapPayload {
  switch (event.type) {
    case "thread.deleted": return { ...data, threads: data.threads.filter(t => t.id !== event.threadId) };
    case "project.deleted": return { ...data, projects: data.projects.filter(p => p.id !== event.projectId),
      threads: data.threads.filter(t => t.projectId !== event.projectId) };
    case "thread.updated": return { ...data, threads: replaceEntity(data.threads, event.thread) };
    case "project.updated": return { ...data, projects: replaceEntity(data.projects, event.project) };
    case "settings.updated": return { ...data, settings: event.settings };
    case "agent.updated": return { ...data, agents: replaceEntity(data.agents, event.agent) };
    default: return data;
  }
}

type Api = ReturnType<typeof createApi>;
type Stream = ReturnType<typeof openEventStream>;
type DraftOptions = {
  agentId: string | null;
  modelId: string | null;
  permissionMode: Thread["permissionMode"] | null;
  /** null follows the device default for new threads. */
  planMode: boolean | null;
  reasoningEffort: ReasoningEffort | null;
  workspaceMode: WorkspaceMode | null;
  branch: string;
};
const initialDraft: DraftOptions = {
  agentId: null, modelId: null, permissionMode: null, planMode: null, reasoningEffort: null, workspaceMode: null, branch: "",
};

function useStore(client: Api, connect: typeof openEventStream) {
  const [data, setData] = useState<BootstrapPayload | null>(null);
  const [loading, setLoading] = useState(true);
  const [actionError, setError] = useState<string | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [connection, setConnection] = useState<ConnectionStatus>("connecting");
  const connectionRef = useRef<ConnectionStatus>("connecting");
  const [projectId, setProjectId] = useState(readActiveProject);
  const [threadId, setThreadId] = useState<string | null>(null);
  const [restoreThreadId] = useState(readActiveThread);
  const restoredThread = useRef(false);
  const [timelineByThread, setTimelineByThread] = useState<Record<string, TimelineItem[]>>({});
  const [usage, setUsage] = useState<UsageSummary | null>(null);
  /** Pending follow-ups per thread, from `thread.queue.updated` or the thread's own `queuedTurns`. */
  const [queueByThread, setQueueByThread] = useState<Record<string, QueuedTurnItem[]>>({});
  const [diffStats, setDiffStats] = useState<SidebarDiffStats>({});
  const [diffStatsRevision, setDiffStatsRevision] = useState(0);
  const [git, setGit] = useState<{ key: string; status: GitStatusSummary } | null>(null);
  const [gitRevision, setGitRevision] = useState(0);
  const [draftOptions, setDraftOptions] = useState<DraftOptions>(initialDraft);
  const [drafts, setDrafts] = useState(readDrafts);
  const [submitting, setSubmitting] = useState(false);
  const submittingRef = useRef(false);
  const [respondingToApproval, setRespondingToApproval] = useState<string | null>(null);
  const pendingResponse = useRef<string | null>(null);
  const [stopping, setStopping] = useState(false);
  const stopPending = useRef(false);
  const receipts = useRef(new Map<string, { turnId: string; previousTurn: string | null }>());
  const retries = useRef(new Map<string, { text: string; requestId: string }>());
  const socket = useRef<Stream | null>(null);
  const selectedThread = useRef<string | null>(null);
  const selectionEpoch = useRef(0);
  const bootstrapFetch = useRef<{ controller: AbortController; events: WsServerEvent[] } | null>(null);
  const timelineFetch = useRef<AbortController | null>(null);
  const threadWrites = useRef(new Map<string, Promise<Thread>>());
  const [threadPatches, setThreadPatches] = useState<Record<string, UpdateThread[]>>({});
  const settingsWrites = useRef<Promise<unknown>>(Promise.resolve());
  const settingsRef = useRef(defaultSettings);
  const pendingSettings = useRef<SettingsPatch[]>([]);
  const [settingsOverlay, setSettingsOverlay] = useState<SettingsPatch>({});
  const defaultPlanMode = useDefaultPlanMode();

  const reportError = useCallback((cause: unknown) => {
    setError(cause instanceof Error ? cause.message : "Noe gikk galt. Prøv igjen.");
  }, []);

  const refresh = useCallback(async () => {
    bootstrapFetch.current?.controller.abort();
    const request = { controller: new AbortController(), events: [] as WsServerEvent[] };
    bootstrapFetch.current = request;
    try {
      const snapshot = await client.bootstrap(request.controller.signal);
      if (bootstrapFetch.current !== request) return;
      const next = request.events.reduce(applyEntityEvent, snapshot);
      setData(next);
      setLoadError(null);
    } catch (cause) {
      if (!request.controller.signal.aborted) {
        setLoadError(cause instanceof Error ? cause.message : "Noe gikk galt. Prøv igjen.");
      }
    } finally {
      if (bootstrapFetch.current === request) {
        bootstrapFetch.current = null;
        setLoading(false);
      }
    }
  }, [client]);

  const applyEvent = useCallback((event: WsServerEvent) => {
    switch (event.type) {
      case "timeline.snapshot":
      case "timeline.upsert":
        if (event.threadId !== selectedThread.current) return;
        timelineFetch.current?.abort();
        setTimelineByThread((current) => ({
          ...current,
          [event.threadId]: event.type === "timeline.snapshot"
            ? event.items : upsertTimeline(current[event.threadId] ?? [], event.item),
        }));
        return;
      case "git.changed":
        setGitRevision((revision) => revision + 1);
        setDiffStatsRevision((revision) => revision + 1);
        return;
      case "thread.queue.updated":
        setQueueByThread((current) => ({ ...current, [event.threadId]: event.queue }));
        return;
      case "thread.deleted":
        setQueueByThread((current) => {
          if (!(event.threadId in current)) return current;
          const next = { ...current };
          delete next[event.threadId];
          return next;
        });
        bootstrapFetch.current?.events.push(event);
        setData((current) => current && applyEntityEvent(current, event));
        return;
      case "usage.updated":
        setUsage(event.usage);
        return;
      case "error":
        setError(event.error.message);
        return;
      default:
        bootstrapFetch.current?.events.push(event);
        setData((current) => current && applyEntityEvent(current, event));
    }
  }, []);

  useEffect(() => {
    void refresh();
    let wasConnected = false;
    const stream = connect({
      onEvent: applyEvent,
      onStatus(status) {
        connectionRef.current = status;
        setConnection(status);
        if (status === "connected") {
          if (wasConnected || !bootstrapFetch.current) void refresh();
          wasConnected = true;
          setGitRevision((revision) => revision + 1);
        }
      },
    });
    socket.current = stream;
    stream.setThread(selectedThread.current);
    return () => {
      stream.close();
      socket.current = null;
      bootstrapFetch.current?.controller.abort();
      bootstrapFetch.current = null;
    };
  }, [applyEvent, connect, refresh]);

  const refreshTimeline = useCallback(async (id: string) => {
    timelineFetch.current?.abort();
    const controller = new AbortController();
    timelineFetch.current = controller;
    try {
      const items = await client.getTimeline(id, controller.signal);
      if (!controller.signal.aborted && selectedThread.current === id) {
        setTimelineByThread((current) => ({ ...current, [id]: items }));
      }
    } catch (cause) {
      if (!controller.signal.aborted && connectionRef.current !== "connected") reportError(cause);
    }
  }, [client, reportError]);

  useEffect(() => {
    if (threadId && connectionRef.current !== "connected") void refreshTimeline(threadId);
    if (!threadId) return;
    const interval = window.setInterval(() => {
      if (connectionRef.current !== "connected") {
        void refreshTimeline(threadId);
        if (!bootstrapFetch.current) void refresh();
      }
    }, 2500);
    return () => {
      window.clearInterval(interval);
      timelineFetch.current?.abort();
    };
  }, [refresh, refreshTimeline, threadId]);

  const settings: ExtendedSettings = data ? { ...data.settings, ...settingsOverlay } : defaultSettings;
  settingsRef.current = settings;
  const preferences = resolvePreferences(settings);
  const agents = data?.agents ?? [];
  const readyAgents = agents.filter(({ ready, enabled }) => ready && enabled);
  const projects = data?.projects ?? [];
  const threads = data?.threads ?? [];
  const persistedThread = threads.find(({ id }) => id === threadId);
  const thread = persistedThread ? Object.assign({}, persistedThread, ...threadPatches[persistedThread.id] ?? []) : null;
  const project = projects.find(({ id }) => id === (thread?.projectId ?? projectId))
    ?? projects.find(({ archived }) => !archived) ?? null;
  const timeline = threadId ? timelineByThread[threadId] ?? emptyTimeline : emptyTimeline;
  const pendingApproval = getPendingApproval(timeline);
  const key = threadId ? `thread/${threadId}` : `draft/${project?.id ?? ""}`;
  const draftText = drafts[key] ?? "";
  const running = !!thread?.running || !!thread?.awaitingApproval || !!pendingApproval;
  const agentId = thread?.agentId ?? draftOptions.agentId ?? [
    project?.defaultAgentId, settings.defaultAgentId,
  ].find((id) => readyAgents.some((agent) => agent.id === id)) ?? readyAgents[0]?.id ?? null;
  const modelId = thread ? thread.modelId : draftOptions.agentId
    ? draftOptions.modelId : agentId === project?.defaultAgentId ? project?.defaultModelId ?? null : null;
  const permissionMode = thread?.permissionMode ?? draftOptions.permissionMode ?? project?.permissionMode ?? "ask";
  const planMode = thread?.planMode ?? draftOptions.planMode ?? defaultPlanMode;
  const reasoningEffort: ReasoningEffort = thread?.reasoningEffort ?? draftOptions.reasoningEffort ?? preferences.defaultReasoningEffort;
  const workspaceMode = draftOptions.workspaceMode ?? project?.defaultWorkspaceMode ?? "local";
  const refreshGit = useCallback(() => setGitRevision(revision => revision + 1), []);
  const activeGitKey = JSON.stringify([project?.id, threadId]);

  useEffect(() => { writeDrafts(drafts); }, [drafts]);
  useEffect(() => {
    if (data) writeActiveProject(project?.id ?? null);
  }, [data, project?.id]);
  useEffect(() => {
    if (project?.id) setDrafts((current) => moveProjectDraft(current, project.id));
  }, [project?.id]);

  useEffect(() => {
    if (data) applyAppearance(settings);
  }, [!!data, settings]);

  useEffect(() => {
    setGit(null);
  }, [activeGitKey]);

  useEffect(() => {
    if (!project?.id) return;
    const controller = new AbortController();
    void client.getGitStatus(project.id, threadId ?? undefined, controller.signal).then((status) => {
      if (!controller.signal.aborted) setGit({ key: activeGitKey, status });
    }).catch(() => {
      if (!controller.signal.aborted) setGit(null);
    });
    return () => controller.abort();
  }, [activeGitKey, client, gitRevision, project?.id, threadId]);

  // Sidebar change counts: one batched request, refreshed after Git changes (debounced) and every minute while visible.
  useEffect(() => {
    if (!data) return;
    const controller = new AbortController();
    const timer = window.setTimeout(() => {
      void client.getDiffStats(controller.signal).then((stats) => {
        if (!controller.signal.aborted) setDiffStats(stats);
      }).catch(() => undefined);
    }, diffStatsRevision ? 1200 : 0);
    return () => { window.clearTimeout(timer); controller.abort(); };
  }, [!!data, client, diffStatsRevision]);

  useEffect(() => {
    const interval = window.setInterval(() => {
      if (document.visibilityState === "visible") setDiffStatsRevision((revision) => revision + 1);
    }, 60_000);
    return () => window.clearInterval(interval);
  }, []);

  function selectThread(id: string | null) {
    writeActiveThread(id);
    if (selectedThread.current === id) return;
    selectionEpoch.current++;
    timelineFetch.current?.abort();
    selectedThread.current = id;
    socket.current?.setThread(id);
    setThreadId(id);
    const opened = threads.find((entry) => entry.id === id);
    if (opened?.unread) void updateThread(opened.id, { unread: false }).catch(reportError);
  }

  useEffect(() => {
    if (!data) return;
    if (!restoredThread.current) {
      restoredThread.current = true;
      if (selectionEpoch.current === 0) selectThread(data.threads.some(({ id }) => id === restoreThreadId) ? restoreThreadId : null);
    } else if (threadId && !persistedThread) selectThread(null);
  }, [data, threadId, persistedThread, restoreThreadId]);

  function newThread(id?: string) {
    selectionEpoch.current++;
    if (threadId || id === undefined) setDraftOptions(initialDraft);
    setProjectId(id ?? project?.id ?? null);
    selectThread(null);
  }

  function setDraftText(text: string) {
    setDrafts((current) => ({ ...current, [key]: text }));
  }

  /** Opens a fresh draft in the project with the given prompt, e.g. «Start tråd fra sak». */
  function startDraftWith(id: string, text: string) {
    setDrafts((current) => ({ ...current, [`draft/${id}`]: text }));
    newThread(id);
  }

  function patchDraft(patch: Partial<DraftOptions>) {
    setDraftOptions((current) => ({ ...current, ...patch }));
  }

  async function createProject(input: CreateProject) {
    // New projects start from the app-wide permission default; the project settings can override it later.
    const entity = await client.createProject({ permissionMode: preferences.defaultPermissionMode, ...input });
    applyEvent({ type: "project.updated", project: entity });
    newThread(entity.id);
    return entity;
  }

  async function updateProject(id: string, patch: UpdateProject) {
    const entity = await client.updateProject(id, patch);
    applyEvent({ type: "project.updated", project: entity });
    return entity;
  }

  async function createThread(input: CreateThread) {
    const entity = await client.createThread(input);
    applyEvent({ type: "thread.updated", thread: entity });
    return entity;
  }

  async function openWorktreeThread(path: string, branch: string | null) {
    if (!project) return;
    let workspace = projects.find((entry) => entry.path === path);
    if (!workspace) {
      // Creating a worktree-mode thread creates a new branch. Use the existing checkout as its workspace.
      try {
        workspace = await client.createProject({
          path, name: `${project.name} · ${branch ?? "Arbeidstre"}`,
          defaultAgentId: project.defaultAgentId, defaultModelId: project.defaultModelId,
          fallbackAgentId: project.fallbackAgentId, permissionMode: project.permissionMode, actions: project.actions,
        });
      } catch (error) {
        if (!(error instanceof ApiRequestError) || error.code !== "project_exists") throw error;
        workspace = (await client.listProjects()).find((entry) => entry.path === path);
        if (!workspace) throw error;
      }
      applyEvent({ type: "project.updated", project: workspace });
    }
    const created = await createThread({
      projectId: workspace.id, workspaceMode: "local", branch: branch ?? undefined,
    });
    selectThread(created.id);
  }

  function updateThread(id: string, patch: UpdateThread) {
    const previous = threadWrites.current.get(id);
    setThreadPatches((current) => ({ ...current, [id]: [...current[id] ?? [], patch] }));
    const write = Promise.resolve(previous).catch(() => undefined).then(async () => {
      const entity = await client.updateThread(id, patch);
      applyEvent({ type: "thread.updated", thread: entity });
      return entity;
    });
    threadWrites.current.set(id, write);
    const release = () => {
      if (threadWrites.current.get(id) === write) threadWrites.current.delete(id);
      setThreadPatches((current) => {
        const remaining = (current[id] ?? []).filter((entry) => entry !== patch);
        const next = { ...current };
        if (remaining.length) next[id] = remaining;
        else delete next[id];
        return next;
      });
    };
    void write.then(release, release);
    return write;
  }

  async function linkReview(id: string, url: string | null) {
    const entity = await client.linkReview(id, { url });
    applyEvent({ type: "thread.updated", thread: entity });
    return entity;
  }

  function updateSettings(patch: SettingsPatch) {
    settingsRef.current = { ...settingsRef.current, ...patch };
    pendingSettings.current.push(patch);
    setSettingsOverlay((current) => ({ ...current, ...patch }));
    const result = settingsWrites.current.then(async () => {
      try {
        const entity = await client.updateSettings(patch);
        applyEvent({ type: "settings.updated", settings: entity });
        return entity;
      } finally {
        pendingSettings.current.shift();
        setSettingsOverlay(Object.assign({}, ...pendingSettings.current));
      }
    });
    settingsWrites.current = result.catch(() => undefined);
    return result;
  }

  function toggleFavorite(id: string) {
    const favorites = settingsRef.current.favoriteModels;
    return updateSettings({ favoriteModels: favorites.includes(id) ? favorites.filter((key) => key !== id) : [...favorites, id] });
  }

  function chooseModel(agentId: string, modelId: string | null) {
    if (!thread) {
      patchDraft({ agentId, modelId });
      return Promise.resolve();
    }
    return updateThread(thread.id, { agentId, modelId });
  }

  function changeTurnOptions(patch: Pick<UpdateThread, "permissionMode" | "planMode" | "reasoningEffort">) {
    if (!thread) {
      patchDraft(patch);
      return Promise.resolve();
    }
    return updateThread(thread.id, patch);
  }

  /**
   * `prepare` uploads queued attachments once the thread exists and returns their IDs. While a turn runs, the message
   * is queued behind it or steers it (`delivery`, defaulting to the «Oppfølging» setting) instead of being refused.
   */
  async function send(
    prepare?: (threadId: string) => Promise<string[]>, hasAttachments = false, delivery?: TurnDelivery, override?: string,
  ): Promise<string | undefined> {
    const text = override?.trim() || draftText.trim() || (hasAttachments ? "Se vedleggene." : "");
    const followUp: TurnDelivery | undefined = running && thread
      ? delivery && delivery !== "send" ? delivery : settings.followUpBehavior ?? "steer" : delivery;
    if (!text || !project || !agentId || !readyAgents.some(({ id }) => id === agentId) || (running && !followUp) || submittingRef.current) return;
    submittingRef.current = true;
    setSubmitting(true);
    setError(null);
    let targetKey = key;
    const origin = selectionEpoch.current;
    try {
      let id = thread?.id;
      if (!id) {
        const created = await createThread({
          projectId: project.id, agentId, modelId, permissionMode, planMode, reasoningEffort, workspaceMode,
          branch: workspaceMode === "worktree"
            ? draftOptions.branch.trim() || worktreeBranchName(preferences.worktreePrefix, text, crypto.randomUUID().slice(0, 6), settings.branchNamingTemplate)
            : undefined,
        });
        id = created.id;
        targetKey = `thread/${id}`;
        const destination = targetKey;
        const stillSelected = selectionEpoch.current === origin;
        setDrafts((current) => {
          const latest = current[key] ?? draftText;
          return stillSelected || latest === draftText
            ? { ...current, [key]: "", [destination]: latest }
            : { ...current, [destination]: draftText };
        });
        if (stillSelected) selectThread(id);
      }
      await threadWrites.current.get(id);
      const previous = retries.current.get(id);
      const requestId = previous?.text === text ? previous.requestId : crypto.randomUUID();
      retries.current.set(id, { text, requestId });
      const attachmentIds = prepare ? await prepare(id) : [];
      const result = await client.startTurn(id, {
        text, requestId, ...(attachmentIds.length && { attachmentIds }), ...(followUp && followUp !== "send" && { delivery: followUp }),
      });
      if (isQueuedDelivery(result)) {
        const queued = result.queued;
        setQueueByThread((current) => {
          const existing = current[id] ?? [];
          return existing.some(({ id: itemId }) => itemId === queued.id) ? current : { ...current, [id]: [...existing, queued] };
        });
      } else {
        receipts.current.set(id, { turnId: result.turnId, previousTurn: id === threadId ? latestTurn : null });
      }
      retries.current.delete(id);
      setDrafts((current) => current[targetKey] === draftText ? { ...current, [targetKey]: "" } : current);
      if (connectionRef.current !== "connected") {
        void refresh();
        if (selectedThread.current === id) void refreshTimeline(id);
      }
      return id;
    } finally {
      submittingRef.current = false;
      setSubmitting(false);
    }
  }

  const latestTurn = timeline.findLast(({ turnId }) => turnId !== null)?.turnId ?? null;
  const receipt = threadId ? receipts.current.get(threadId) : undefined;
  const activeTurnId = pendingApproval?.turnId ?? (
    receipt && (!latestTurn || latestTurn === receipt.previousTurn) ? receipt.turnId : latestTurn
  );

  async function stop() {
    if (!threadId || !activeTurnId || !running || stopPending.current) return;
    stopPending.current = true;
    setStopping(true);
    try {
      await client.cancelTurn(threadId, { turnId: activeTurnId });
      if (connectionRef.current !== "connected") {
        void refresh();
        if (selectedThread.current === threadId) void refreshTimeline(threadId);
      }
    } finally {
      stopPending.current = false;
      setStopping(false);
    }
  }

  async function respondToApproval(approvalId: string, decision: ApprovalResponse["decision"]) {
    if (!threadId || !timeline.some((item) => item.type === "approval" && item.approvalId === approvalId
      && item.status === "pending") || pendingResponse.current) return;
    pendingResponse.current = approvalId;
    setRespondingToApproval(approvalId);
    try {
      await client.respondToApproval(threadId, approvalId, { decision });
      setTimelineByThread((current) => ({
        ...current,
        [threadId]: (current[threadId] ?? []).map((item) => item.type === "approval"
          && item.approvalId === approvalId && item.status === "pending"
          ? { ...item, status: decision === "allow" ? "allowed" : "denied" } : item),
      }));
      if (connectionRef.current !== "connected") void refresh();
    } finally {
      pendingResponse.current = null;
      setRespondingToApproval(null);
    }
  }

  async function refreshUsage() {
    const summary = await client.getUsage();
    setUsage((current) => current && current.asOf > summary.asOf ? current : summary);
    return summary;
  }

  async function probeAgent(id: string) {
    const agent = await client.probeAgent(id);
    applyEvent({ type: "agent.updated", agent });
    return agent;
  }

  async function deleteThread(id: string) {
    await client.deleteThread(id);
    forgetFileDrafts(`thread/${id}`);
    applyEvent({ type: "thread.deleted", threadId: id });
  }

  async function deleteProject(id: string) {
    await client.deleteProject(id);
    applyEvent({ type: "project.deleted", projectId: id });
  }

  async function regenerateTitle(id: string) {
    await client.regenerateTitle(id);
    if (connectionRef.current !== "connected") await refresh();
  }

  function applyQueue(id: string, queue: QueuedTurnItem[]) {
    setQueueByThread((current) => ({ ...current, [id]: queue }));
  }

  async function editQueuedTurn(id: string, itemId: string, text: string) {
    applyQueue(id, await client.updateQueuedTurn(id, itemId, text));
  }

  async function removeQueuedTurn(id: string, itemId: string) {
    await client.deleteQueuedTurn(id, itemId);
    setQueueByThread((current) => ({ ...current, [id]: (current[id] ?? []).filter((item) => item.id !== itemId) }));
  }

  async function steerQueuedTurn(id: string, itemId: string) {
    const receipt = await client.steerQueuedTurn(id, itemId);
    setQueueByThread((current) => ({ ...current, [id]: (current[id] ?? []).filter((item) => item.id !== itemId) }));
    return receipt;
  }

  /** Thread Goal mode: the agent keeps working towards `goalSummary` across turns. */
  function setGoalMode(id: string, goalMode: boolean, goalSummary?: string | null) {
    return updateThread(id, { goalMode, ...(goalSummary !== undefined && { goalSummary }) });
  }

  async function refreshDiffStats() {
    const stats = await client.getDiffStats();
    setDiffStats(stats);
    return stats;
  }

  async function reloadSettings() {
    const settings = await client.getSettings();
    applyEvent({ type: "settings.updated", settings });
    return settings;
  }

  /** New provider instances get their own agent row, so the agent list is reloaded after create and delete. */
  async function createProviderInstance(input: CreateProviderInstance) {
    const instance = await client.createProviderInstance(input);
    await reloadSettings().catch(() => undefined);
    await refresh();
    return instance;
  }

  async function updateProviderInstance(id: string, patch: UpdateProviderInstance) {
    const instance = await client.updateProviderInstance(id, patch);
    await reloadSettings().catch(() => undefined);
    return instance;
  }

  async function deleteProviderInstance(id: string) {
    await client.deleteProviderInstance(id);
    await reloadSettings().catch(() => undefined);
    await refresh();
  }

  async function logoutAgent(id: string) {
    await client.logoutAgent(id);
    return probeAgent(id).catch(() => undefined);
  }

  async function runMaintenanceCleanup(): Promise<MaintenanceRun> {
    const run = await client.runMaintenanceCleanup();
    if (connectionRef.current !== "connected") await reloadSettings().catch(() => undefined);
    setDiffStatsRevision((revision) => revision + 1);
    return run;
  }

  async function setSecret(key: string, value: string) {
    const metadata = await client.setSecret(key, value);
    await reloadSettings().catch(() => undefined);
    return metadata;
  }

  async function deleteSecret(key: string) {
    await client.deleteSecret(key);
    await reloadSettings().catch(() => undefined);
  }

  async function mergePullRequest(id: string, number: number, input: MergePullRequestRequest, threadId?: string) {
    const result = await client.mergePullRequest(id, number, input, threadId);
    refreshGit();
    setDiffStatsRevision((revision) => revision + 1);
    return result;
  }

  async function writeProjectFile(id: string, input: FileWriteRequest) {
    const result = await client.writeProjectFile(id, input);
    refreshGit();
    setDiffStatsRevision((revision) => revision + 1);
    return result;
  }

  async function autoDetectAgents() {
    const result = await client.autoDetectAgents();
    result.agents.forEach(agent => applyEvent({ type: "agent.updated", agent }));
    return result;
  }

  return {
    client, deleteThread, deleteProject, regenerateTitle, autoDetectAgents,
    data, loading, error: actionError ?? (!data ? loadError : null), connection, settings, preferences, agents, readyAgents, projects, threads, project, thread,
    projectId: project?.id ?? null, threadId, timeline, usage, gitStatus: git?.key === activeGitKey ? git.status : null,
    draftText, setDraftText, startDraftWith, draftOptions, patchDraft, agentId, modelId, permissionMode, planMode, reasoningEffort, workspaceMode,
    submitting, running, stopping, canStop: !!activeTurnId && running, pendingApproval, respondingToApproval,
    reportError, clearError: () => setError(null), refresh, selectThread, newThread,
    createProject, updateProject, createThread, openWorktreeThread, updateThread, linkReview, updateSettings, toggleFavorite,
    chooseModel, changeTurnOptions, send, stop, respondToApproval, refreshUsage, probeAgent,
    refreshGit,
    queue: threadId ? queueByThread[threadId] ?? thread?.queuedTurns ?? [] : [],
    queueByThread, editQueuedTurn, removeQueuedTurn, steerQueuedTurn, setGoalMode,
    diffStats, refreshDiffStats, reloadSettings,
    createProviderInstance, updateProviderInstance, deleteProviderInstance, logoutAgent, runMaintenanceCleanup,
    listSecrets: () => client.listSecrets(), setSecret, deleteSecret,
    getPullRequestDetail: client.getPullRequestDetail, getIssueDetail: client.getIssueDetail,
    rerunPullRequestChecks: client.rerunPullRequestChecks, mergePullRequest, writeProjectFile,
    catalog: AGENT_CATALOG,
  };
}

export type AppStore = ReturnType<typeof useStore>;

/** Exported so component tests can render with a fixed store snapshot. */
export const StoreContext = createContext<AppStore | null>(null);

interface AppProviderProps {
  children: ReactNode;
  client?: Api;
  connect?: typeof openEventStream;
}

export function AppProvider({ children, client = api, connect = openEventStream }: AppProviderProps) {
  const store = useStore(client, connect);
  return <StoreContext.Provider value={store}>{children}</StoreContext.Provider>;
}

export function useAppStore() {
  const store = useContext(StoreContext);
  if (!store) throw new Error("useAppStore krever AppProvider.");
  return store;
}
