import type {
  AgentStatus, AntigravityRuntimeStatus, DelegateTaskRequest, DelegateTaskResult, Diagnostics, McpServerConfig, McpServerInput, McpServerPatch, McpServerTestResult,
  Skill, SubagentSummary, ThreadDetails, ThreadSearchResult, ForkThreadRequest, RewindThreadRequest, RewindThreadResult,
  TurnCheckpoint, CheckpointDiffResult, Attachment, AttachmentUpload, WorkspaceFile, WorkspaceEntry, TerminalSession, CreateTerminalSession,
  GitBranches, GitCheckoutRequest, GitDiscardRequest, GitHubList, GitWorktreeRemoveRequest, GitSyncRequest, GitPullRequestInput, GitCommit, SecretMetadata, ApiError, AppSettings, ApprovalResponse, BootstrapPayload, CancelRequest,
  CommitRequest, CommitResult, CreateProject, CreateThread, GitDiff, GitStatusSummary,
  HealthResponse, LinkReviewRequest, Project, StartTurnRequest, Thread, TimelineItem, TurnReceipt,
  UpdateProject, UpdateThread, UsageSummary, WsClientMessage, WsServerEvent,
  CreateProviderInstance, FileWriteRequest, FileWriteResult, GitHubIssueDetail, GitHubPullRequestDetail, MaintenanceRun,
  ProviderInstanceConfig, QueuedTurnItem, SidebarDiffStats, TurnDeliveryResult, UpdateProviderInstance,
} from "../../../shared/protocol.ts";
import type {
  AuthCodeResponse, AuthStartResponse, AuthStatusResponse, ExtendedSettings, SettingsPatch, StorageStats,
} from "./settings-compat.ts";

export class ApiRequestError extends Error {
  readonly status: number;
  readonly code: string;
  /** Extra fields the server sent next to `error`, such as the current `mtimeMs` on a file conflict. */
  readonly details: Record<string, unknown>;

  constructor(status: number, error?: ApiError["error"], details: Record<string, unknown> = {}) {
    super(error?.message ?? `Forespørselen mislyktes (${status}).`);
    this.name = "ApiRequestError";
    this.status = status;
    this.code = error?.code ?? "request_failed";
    this.details = details;
  }
}

/** A file save the server refused because the file changed on disk since it was read. */
export function isFileConflict(error: unknown): error is ApiRequestError & { details: { mtimeMs?: number } } {
  return error instanceof ApiRequestError && error.status === 409;
}

/** How a message reaches a thread: a new turn, the queue behind the running turn, or steering the running turn. */
export type TurnDelivery = NonNullable<StartTurnRequest["delivery"]>;

export function isQueuedDelivery(result: TurnDeliveryResult): result is { queued: QueuedTurnItem } {
  return !!result && typeof result === "object" && "queued" in result;
}

/** Merge methods the in-app merge accepts. */
export type MergeMethod = "merge" | "squash" | "rebase";

export interface MergePullRequestRequest {
  /** The 40-character `headRefOid` the user reviewed; the server refuses the merge when the branch moved. */
  expectedHeadOid: string;
  method?: MergeMethod;
  deleteBranch?: boolean;
}

export interface MergePullRequestResult { merged: boolean; number: number; method: MergeMethod }
export interface RerunChecksResult { ok: boolean; rerunIds: number[] }

const HEAD_OID = /^[a-f0-9]{40}$/i;

/** True when the server is older than the endpoint, so the UI can explain instead of failing. */
export function isUnsupportedEndpoint(error: unknown) {
  return error instanceof ApiRequestError && (error.status === 404 || error.status === 405 || error.status === 501) &&
    !["agent_not_found", "thread_not_found", "project_not_found", "session_not_found"].includes(error.code);
}

export const UNSUPPORTED_ENDPOINT_MESSAGE =
  "Serveren støtter ikke dette ennå. Oppdater Agentic Code-serveren og prøv igjen.";

function safeDecode(value: string) {
  try { return decodeURIComponent(value); } catch { return value; }
}

export type ThreadExportFormat = "json" | "markdown";

const segment = encodeURIComponent;

function query(key: string, value?: string) {
  return value === undefined ? "" : `?${new URLSearchParams({ [key]: value })}`;
}

export function createApi(fetcher: typeof fetch = globalThis.fetch) {
  async function request<T>(
    path: string, method = "GET", body?: unknown, signal?: AbortSignal,
  ): Promise<T> {
    const response = await fetcher(`/api${path}`, {
      method,
      signal,
      cache: "no-store",
      headers: body === undefined ? undefined : { "Content-Type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    if (!response.ok) {
      const failure = await response.json().catch(() => null) as (ApiError & Record<string, unknown>) | null;
      const { error, ...details } = failure ?? {};
      throw new ApiRequestError(response.status, error as ApiError["error"] | undefined, details);
    }
    if (response.status === 204) return undefined as T;
    return response.json() as Promise<T>;
  }

  const thread = (id: string) => `/threads/${segment(id)}`;
  const project = (id: string) => `/projects/${segment(id)}`;
  const git = (id: string, endpoint: string, threadId?: string) =>
    `${project(id)}/git/${endpoint}${query("threadId", threadId)}`;

  return {
    health: () => request<HealthResponse>("/health"),
    bootstrap: (signal?: AbortSignal) => request<BootstrapPayload>("/bootstrap", "GET", undefined, signal),
    getSettings: () => request<AppSettings & ExtendedSettings>("/settings"),
    updateSettings: (patch: SettingsPatch) => request<AppSettings & ExtendedSettings>("/settings", "PATCH", patch),
    getDiagnostics: (signal?: AbortSignal) => request<Diagnostics>("/diagnostics", "GET", undefined, signal),
    listSecrets: () => request<Record<string, SecretMetadata>>("/secrets"),
    /** Stores a write-only secret such as `git.github.com.token` or `linear.apiKey`; only metadata comes back. */
    setSecret: (key: string, value: string) => request<SecretMetadata>(`/secrets/${segment(key)}`, "PUT", { value }),
    runMaintenanceCleanup: () => request<MaintenanceRun>("/maintenance/cleanup", "POST"),
    createProviderInstance: (input: CreateProviderInstance) => request<ProviderInstanceConfig>("/agents/instances", "POST", input),
    updateProviderInstance: (id: string, patch: UpdateProviderInstance) =>
      request<ProviderInstanceConfig>(`/agents/instances/${segment(id)}`, "PATCH", patch),
    deleteProviderInstance: (id: string) => request<void>(`/agents/instances/${segment(id)}`, "DELETE"),
    listMcpServers: (projectId?: string, signal?: AbortSignal) => request<McpServerConfig[]>(`/mcp-servers${query("projectId", projectId)}`, "GET", undefined, signal),
    addMcpServer: (input: McpServerInput) => request<McpServerConfig>("/mcp-servers", "POST", input),
    updateMcpServer: (id: string, input: McpServerPatch) => request<McpServerConfig>(`/mcp-servers/${segment(id)}`, "PATCH", input),
    removeMcpServer: (id: string) => request<void>(`/mcp-servers/${segment(id)}`, "DELETE"),
    testMcpServer: (id: string) => request<McpServerTestResult>(`/mcp-servers/${segment(id)}/test`, "POST"),
    listSkills: (projectId?: string, signal?: AbortSignal) => request<Skill[]>(`/skills${query("projectId", projectId)}`, "GET", undefined, signal),
    updateDisabledSkills: (disabledSkills: string[]) => request<{ disabledSkills: string[] }>("/skills/disabled", "PATCH", { disabledSkills }),
    getAntigravityRuntime: (signal?: AbortSignal) =>
      request<AntigravityRuntimeStatus>("/agents/antigravity/runtime", "GET", undefined, signal),
    installAntigravity: () => request<AntigravityRuntimeStatus>("/agents/antigravity/install", "POST"),
    removeAntigravity: () => request<AntigravityRuntimeStatus>("/agents/antigravity/runtime", "DELETE"),
    logoutAgent: (id: string) => request<void>(`/agents/${segment(id)}/auth/logout`, "POST"),
    putSecret: (key: string, value: string) => request<SecretMetadata>(`/secrets/${segment(key)}`, "PUT", { value }),
    deleteSecret: (key: string) => request<void>(`/secrets/${segment(key)}`, "DELETE"),
    listAgents: () => request<AgentStatus[]>("/agents"),
    probeAgent: (id: string) => request<AgentStatus>(`/agents/${segment(id)}/probe`, "POST"),
    autoDetectAgents: () => request<{ agents: AgentStatus[]; detectedIds: string[]; readyIds: string[] }>("/agents/auto-detect", "POST"),
    startAgentAuth: (id: string) => request<AuthStartResponse>(`/agents/${segment(id)}/auth/start`, "POST", {}),
    submitAgentAuthCode: (id: string, sessionId: string, code: string) =>
      request<AuthCodeResponse>(`/agents/${segment(id)}/auth/code`, "POST", { sessionId, code }),
    getAgentAuthStatus: (id: string, sessionId: string, signal?: AbortSignal) =>
      request<AuthStatusResponse>(`/agents/${segment(id)}/auth/status${query("sessionId", sessionId)}`, "GET", undefined, signal),
    cancelAgentAuth: (id: string, sessionId: string) =>
      request<unknown>(`/agents/${segment(id)}/auth/cancel`, "POST", { sessionId }),
    getStorageStats: (signal?: AbortSignal) => request<StorageStats>("/storage/stats", "GET", undefined, signal),
    purgeArchivedThreads: () => request<{ deletedThreads: number }>("/storage/purge-archived", "POST", {}),
    /** Downloads every thread as one file. The name comes from Content-Disposition when the server sends one. */
    async exportThreads(format: ThreadExportFormat): Promise<{ blob: Blob; filename: string }> {
      const response = await fetcher(`/api/export/threads${query("format", format)}`, { cache: "no-store" });
      if (!response.ok) {
        const failure = await response.json().catch(() => null) as ApiError | null;
        throw new ApiRequestError(response.status, failure?.error);
      }
      const disposition = response.headers.get("Content-Disposition") ?? "";
      const named = /filename\*?=(?:UTF-8'')?"?([^";]+)"?/i.exec(disposition)?.[1];
      const date = new Date().toISOString().slice(0, 10);
      const filename = named ? safeDecode(named) : `agentic-code-trader-${date}.${format === "json" ? "json" : "md"}`;
      return { blob: await response.blob(), filename };
    },
    getUsage: () => request<UsageSummary>("/usage"),
    listProjects: () => request<Project[]>("/projects"),
    createProject: (input: CreateProject) => request<Project>("/projects", "POST", input),
    updateProject: (id: string, patch: UpdateProject) => request<Project>(project(id), "PATCH", patch),
    deleteProject: (id: string) => request<void>(project(id), "DELETE"),
    runProjectAction: (projectId: string, actionId: string, threadId?: string) =>
      request<{
        actionId: string; name: string; command: string; exitCode: number;
        stdout: string; stderr: string; durationMs: number;
      }>(`${project(projectId)}/actions/${segment(actionId)}/run${query("threadId", threadId)}`, "POST"),
    deleteThread: (id: string) => request<void>(thread(id), "DELETE"),
    regenerateTitle: (id: string) => request<{ title: string }>(`${thread(id)}/regenerate-title`, "POST"),
    stageFiles: (id: string, paths: string[], action: "stage" | "unstage", threadId?: string) =>
      request<void>(git(id, "stage", threadId), "POST", { paths, action }),
    createWorktree: (id: string, branch: string) =>
      request<{ branch: string; path: string }>(git(id, "worktree"), "POST", { branch }),
    getGitStatus: (id: string, threadId?: string, signal?: AbortSignal) =>
      request<GitStatusSummary>(git(id, "status", threadId), "GET", undefined, signal),
    getGitDiff: (id: string, threadId?: string, signal?: AbortSignal, options: { ignoreWhitespace?: boolean } = {}) => {
      const path = git(id, "diff", threadId);
      return request<GitDiff>(options.ignoreWhitespace ? `${path}${path.includes("?") ? "&" : "?"}ignoreWhitespace=1` : path, "GET", undefined, signal);
    },
    /** Change counts for every project root and thread workspace, keyed by project or thread ID. */
    getDiffStats: (signal?: AbortSignal) => request<SidebarDiffStats>("/projects/diff-stats", "GET", undefined, signal),
    commit: (id: string, input: CommitRequest, threadId?: string) =>
      request<CommitResult>(git(id, "commit", threadId), "POST", input),
    listThreads: (projectId?: string) => request<Thread[]>(`/threads${query("projectId", projectId)}`),
    createThread: (input: CreateThread) => request<Thread>("/threads", "POST", input),
    updateThread: (id: string, patch: UpdateThread) => request<Thread>(thread(id), "PATCH", patch),
    linkReview: (id: string, input: LinkReviewRequest) => request<Thread>(`${thread(id)}/review`, "PUT", input),
    getThreadChildren: (id: string) => request<SubagentSummary[]>(`${thread(id)}/children`),
    getThreadDetails: (id: string) => request<ThreadDetails>(`${thread(id)}/details`),
    delegateTask: (id: string, input: DelegateTaskRequest) => request<DelegateTaskResult>(`${thread(id)}/delegate`, "POST", input),
    searchThreads: (q: string, filters?: { projectId?: string; tag?: string; archived?: boolean }, signal?: AbortSignal) =>
      request<ThreadSearchResult[]>(`/threads/search?${new URLSearchParams({
        q, ...(filters?.projectId && { projectId: filters.projectId }), ...(filters?.tag && { tag: filters.tag }),
        ...(filters?.archived !== undefined && { archived: String(filters.archived) }),
      })}`, "GET", undefined, signal),
    forkThread: (id: string, input: ForkThreadRequest = {}) => request<Thread>(`${thread(id)}/fork`, "POST", input),
    rewindThread: (id: string, input: RewindThreadRequest) => request<RewindThreadResult>(`${thread(id)}/rewind`, "POST", input),
    listCheckpoints: (id: string) => request<TurnCheckpoint[]>(`${thread(id)}/checkpoints`),
    getCheckpointDiff: (id: string, checkpointId: string) => request<CheckpointDiffResult>(`${thread(id)}/checkpoints/${segment(checkpointId)}/diff`),
    uploadAttachment: (id: string, input: AttachmentUpload) => request<Attachment>(`${thread(id)}/attachments`, "POST", input),
    attachmentUrl: (id: string) => `/api/attachments/${segment(id)}`,
    listWorkspaceFiles: (id: string, path: string, threadId?: string, signal?: AbortSignal) =>
      request<WorkspaceEntry[]>(`${project(id)}/files?${new URLSearchParams({ path, depth: "1", ...(threadId && { threadId }) })}`, "GET", undefined, signal),
    readWorkspaceFile: (id: string, path: string, threadId?: string, signal?: AbortSignal) =>
      request<WorkspaceFile>(`${project(id)}/file?${new URLSearchParams({ path, ...(threadId && { threadId }) })}`, "GET", undefined, signal),
    searchWorkspaceFiles: (id: string, q: string, threadId?: string, signal?: AbortSignal) =>
      request<WorkspaceEntry[]>(`${project(id)}/files/search?${new URLSearchParams({ q, ...(threadId && { threadId }) })}`, "GET", undefined, signal),
    listTerminals: (threadId?: string) => request<TerminalSession[]>(`/terminal/sessions${query("threadId", threadId)}`),
    createTerminal: (input: CreateTerminalSession) => request<TerminalSession>("/terminal/sessions", "POST", input),
    terminalInput: (id: string, data: string) => request<void>(`/terminal/sessions/${segment(id)}/input`, "POST", { data }),
    /** REST fallback for `terminal.resize` when the WebSocket is not open (PTY TIOCSWINSZ). */
    resizeTerminal: (id: string, cols: number, rows: number) =>
      request<{ applied: boolean; cols: number; rows: number; resized: boolean }>(`/terminal/sessions/${segment(id)}/resize`, "POST", { cols, rows }),
    interruptTerminal: (id: string) => request<void>(`/terminal/sessions/${segment(id)}/interrupt`, "POST"),
    removeTerminal: (id: string) => request<void>(`/terminal/sessions/${segment(id)}`, "DELETE"),
    /** Moves a draft's shell to the thread the draft became (same project, not yet owned by a thread). */
    adoptTerminal: (id: string, threadId: string) => request<TerminalSession>(`/terminal/sessions/${segment(id)}/adopt`, "POST", { threadId }),
    listBranches: (id: string, threadId?: string) => request<GitBranches>(git(id, "branches", threadId)),
    checkoutBranch: (id: string, input: GitCheckoutRequest, threadId?: string) => request<void>(git(id, "checkout", threadId), "POST", input),
    discardGitChanges: (id: string, input: GitDiscardRequest, threadId?: string) => request<void>(git(id, "discard", threadId), "POST", input),
    syncGit: (id: string, input: GitSyncRequest, threadId?: string) => request<void>(git(id, "sync", threadId), "POST", input),
    gitLog: (id: string, threadId?: string, limit = 30) =>
      request<GitCommit[]>(`${project(id)}/git/log?${new URLSearchParams({ limit: String(limit), ...(threadId && { threadId }) })}`),
    listPullRequests: (id: string, threadId?: string, signal?: AbortSignal) => request<GitHubList>(git(id, "prs", threadId), "GET", undefined, signal),
    listIssues: (id: string, threadId?: string, signal?: AbortSignal) => request<GitHubList>(git(id, "issues", threadId), "GET", undefined, signal),
    removeWorktree: (id: string, input: GitWorktreeRemoveRequest) => request<void>(git(id, "worktree"), "DELETE", input),
    getPullRequestDetail: (id: string, number: number, threadId?: string, signal?: AbortSignal) =>
      request<GitHubPullRequestDetail>(git(id, `prs/${segment(String(number))}`, threadId), "GET", undefined, signal),
    getIssueDetail: (id: string, number: number, threadId?: string, signal?: AbortSignal) =>
      request<GitHubIssueDetail>(git(id, `issues/${segment(String(number))}`, threadId), "GET", undefined, signal),
    /** Merges only when the PR head still equals `expectedHeadOid`; 202 with `merged: false` means GitHub queued it. */
    mergePullRequest: (id: string, number: number, input: MergePullRequestRequest, threadId?: string) => {
      if (!HEAD_OID.test(input.expectedHeadOid)) return Promise.reject(new ApiRequestError(400, {
        code: "invalid_head", message: "Oppgi den gjennomgåtte commit-ID-en (40 tegn).",
      }));
      return request<MergePullRequestResult>(git(id, `prs/${segment(String(number))}/merge`, threadId), "POST", input);
    },
    rerunPullRequestChecks: (id: string, number: number, threadId?: string) =>
      request<RerunChecksResult>(git(id, `prs/${segment(String(number))}/checks/rerun`, threadId), "POST"),
    /** Reads a file for the editor (larger limit than the preview). */
    readProjectFile: (id: string, path: string, threadId?: string, signal?: AbortSignal) =>
      request<WorkspaceFile>(`${project(id)}/files/content?${new URLSearchParams({ path, ...(threadId && { threadId }) })}`, "GET", undefined, signal),
    /**
     * Saves a file from the editor. Pass the `mtimeMs` and `size` you read so the server can refuse (409) when the
     * file changed on disk in the meantime; `isFileConflict` recognises that error and `details.mtimeMs` has the new time.
     */
    writeProjectFile: (id: string, input: FileWriteRequest) =>
      request<FileWriteResult>(`${project(id)}/files/content`, "PUT", input),
    createPullRequest: (id: string, input: GitPullRequestInput, threadId?: string) =>
      request<{ url: string }>(git(id, "pr", threadId), "POST", input),
    getTimeline: (id: string, signal?: AbortSignal) =>
      request<TimelineItem[]>(`${thread(id)}/timeline`, "GET", undefined, signal),
    /** `delivery: "queue"` or `"steer"` while a turn runs returns `{ queued }` instead of a receipt. */
    startTurn: (id: string, input: StartTurnRequest) =>
      request<TurnDeliveryResult>(`${thread(id)}/turns`, "POST", input),
    listThreadQueue: (id: string, signal?: AbortSignal) => request<QueuedTurnItem[]>(`${thread(id)}/queue`, "GET", undefined, signal),
    updateQueuedTurn: (id: string, itemId: string, text: string) =>
      request<QueuedTurnItem[]>(`${thread(id)}/queue/${segment(itemId)}`, "PATCH", { text }),
    deleteQueuedTurn: (id: string, itemId: string) => request<void>(`${thread(id)}/queue/${segment(itemId)}`, "DELETE"),
    /** Sends a queued message into the running turn right away. */
    steerQueuedTurn: (id: string, itemId: string) => request<TurnReceipt>(`${thread(id)}/queue/${segment(itemId)}/steer`, "POST"),
    /** Pauses the queue and interrupts the active turn, including its subagents. */
    stopThread: (id: string) => request<void>(`${thread(id)}/stop`, "POST"),
    cancelTurn: (id: string, input: CancelRequest) => request<void>(`${thread(id)}/cancel`, "POST", input),
    respondToApproval: (id: string, approvalId: string, input: ApprovalResponse) =>
      request<void>(`${thread(id)}/approvals/${segment(approvalId)}`, "POST", input),
  };
}

export const api = createApi();

export type ConnectionStatus = "connecting" | "connected" | "disconnected";

interface EventStreamOptions {
  onEvent: (event: WsServerEvent) => void;
  onStatus: (status: ConnectionStatus) => void;
  url?: string;
}

export function openEventStream({ onEvent, onStatus, url }: EventStreamOptions) {
  const endpoint = url ?? new URL("/ws", window.location.href).href.replace(/^http/, "ws");
  let socket: WebSocket | undefined;
  let retry: ReturnType<typeof setTimeout> | undefined;
  let attempts = 0;
  let closed = false;
  let selectedThread: string | null = null;
  let selectedTerminal: string | null = null;

  /** Sends one frame; false when the socket is not open, so callers can fall back to REST. */
  function send(message: WsClientMessage) {
    if (socket?.readyState !== WebSocket.OPEN) return false;
    try { socket.send(JSON.stringify(message)); return true; } catch { return false; }
  }

  function reconnect() {
    if (closed) return;
    onStatus("disconnected");
    retry = setTimeout(connect, Math.min(500 * 2 ** attempts++, 15_000));
  }

  function connect() {
    onStatus("connecting");
    let ws: WebSocket;
    try {
      ws = new WebSocket(endpoint);
    } catch {
      reconnect();
      return;
    }
    socket = ws;
    ws.onopen = () => {
      if (closed || socket !== ws) return;
      attempts = 0;
      if (selectedThread) send({ type: "subscribe", threadId: selectedThread });
      if (selectedTerminal) send({ type: "terminal.subscribe", sessionId: selectedTerminal });
      onStatus("connected");
    };
    ws.onmessage = ({ data }) => {
      if (closed || socket !== ws || typeof data !== "string") return;
      let event: WsServerEvent;
      try {
        event = JSON.parse(data);
      } catch {
        return;
      }
      if (event && typeof event.type === "string") onEvent(event);
    };
    ws.onerror = () => ws.close();
    ws.onclose = reconnect;
  }

  connect();
  return {
    setThread(threadId: string | null) {
      if (selectedThread === threadId) return;
      if (selectedThread) send({ type: "unsubscribe", threadId: selectedThread });
      selectedThread = threadId;
      if (selectedThread) send({ type: "subscribe", threadId: selectedThread });
    },
    setTerminal(sessionId: string | null) {
      if (selectedTerminal === sessionId) return;
      if (selectedTerminal) send({ type: "terminal.unsubscribe", sessionId: selectedTerminal });
      selectedTerminal = sessionId;
      if (sessionId) send({ type: "terminal.subscribe", sessionId });
    },
    /** Raw keystrokes for a PTY. Returns false when the socket is not open (use `api.terminalInput`). */
    sendTerminalInput(sessionId: string, data: string) {
      return send({ type: "terminal.input", sessionId, data });
    },
    /** New grid size for a PTY. Returns false when the socket is not open (use `api.resizeTerminal`). */
    resizeTerminal(sessionId: string, cols: number, rows: number) {
      return send({ type: "terminal.resize", sessionId, cols, rows });
    },
    close() {
      closed = true;
      clearTimeout(retry);
      socket?.close();
    },
  };
}
