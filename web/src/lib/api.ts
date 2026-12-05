import type {
  AgentStatus, AntigravityRuntimeStatus, DelegateTaskRequest, DelegateTaskResult, Diagnostics, McpServerConfig, McpServerInput, McpServerPatch,
  Skill, SubagentSummary, ThreadDetails, ThreadSearchResult, ForkThreadRequest, RewindThreadRequest, RewindThreadResult,
  TurnCheckpoint, CheckpointDiffResult, Attachment, AttachmentUpload, WorkspaceFile, WorkspaceEntry, TerminalSession, CreateTerminalSession,
  GitBranches, GitCheckoutRequest, GitDiscardRequest, GitHubList, GitWorktreeRemoveRequest, GitSyncRequest, GitPullRequestInput, GitCommit, SecretMetadata, ApiError, AppSettings, ApprovalResponse, BootstrapPayload, CancelRequest,
  CommitRequest, CommitResult, CreateProject, CreateThread, GitDiff, GitStatusSummary,
  HealthResponse, LinkReviewRequest, Project, StartTurnRequest, Thread, TimelineItem, TurnReceipt,
  UpdateProject, UpdateThread, UsageSummary, WsClientMessage, WsServerEvent,
} from "../../../shared/protocol.ts";
import type {
  AuthCodeResponse, AuthStartResponse, AuthStatusResponse, ExtendedSettings, SettingsPatch, StorageStats,
} from "./settings-compat.ts";

export class ApiRequestError extends Error {
  readonly status: number;
  readonly code: string;

  constructor(status: number, error?: ApiError["error"]) {
    super(error?.message ?? `Forespørselen mislyktes (${status}).`);
    this.name = "ApiRequestError";
    this.status = status;
    this.code = error?.code ?? "request_failed";
  }
}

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
      const failure = await response.json().catch(() => null) as ApiError | null;
      throw new ApiRequestError(response.status, failure?.error);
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
    listMcpServers: (projectId?: string, signal?: AbortSignal) => request<McpServerConfig[]>(`/mcp-servers${query("projectId", projectId)}`, "GET", undefined, signal),
    addMcpServer: (input: McpServerInput) => request<McpServerConfig>("/mcp-servers", "POST", input),
    updateMcpServer: (id: string, input: McpServerPatch) => request<McpServerConfig>(`/mcp-servers/${segment(id)}`, "PATCH", input),
    removeMcpServer: (id: string) => request<void>(`/mcp-servers/${segment(id)}`, "DELETE"),
    testMcpServer: (id: string) => request<{ ok: boolean; message: string }>(`/mcp-servers/${segment(id)}/test`, "POST"),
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
    getGitDiff: (id: string, threadId?: string, signal?: AbortSignal) => request<GitDiff>(git(id, "diff", threadId), "GET", undefined, signal),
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
    interruptTerminal: (id: string) => request<void>(`/terminal/sessions/${segment(id)}/interrupt`, "POST"),
    removeTerminal: (id: string) => request<void>(`/terminal/sessions/${segment(id)}`, "DELETE"),
    listBranches: (id: string, threadId?: string) => request<GitBranches>(git(id, "branches", threadId)),
    checkoutBranch: (id: string, input: GitCheckoutRequest, threadId?: string) => request<void>(git(id, "checkout", threadId), "POST", input),
    discardGitChanges: (id: string, input: GitDiscardRequest, threadId?: string) => request<void>(git(id, "discard", threadId), "POST", input),
    syncGit: (id: string, input: GitSyncRequest, threadId?: string) => request<void>(git(id, "sync", threadId), "POST", input),
    gitLog: (id: string, threadId?: string, limit = 30) =>
      request<GitCommit[]>(`${project(id)}/git/log?${new URLSearchParams({ limit: String(limit), ...(threadId && { threadId }) })}`),
    listPullRequests: (id: string, threadId?: string, signal?: AbortSignal) => request<GitHubList>(git(id, "prs", threadId), "GET", undefined, signal),
    listIssues: (id: string, threadId?: string, signal?: AbortSignal) => request<GitHubList>(git(id, "issues", threadId), "GET", undefined, signal),
    removeWorktree: (id: string, input: GitWorktreeRemoveRequest) => request<void>(git(id, "worktree"), "DELETE", input),
    createPullRequest: (id: string, input: GitPullRequestInput, threadId?: string) =>
      request<{ url: string }>(git(id, "pr", threadId), "POST", input),
    getTimeline: (id: string, signal?: AbortSignal) =>
      request<TimelineItem[]>(`${thread(id)}/timeline`, "GET", undefined, signal),
    startTurn: (id: string, input: StartTurnRequest) =>
      request<TurnReceipt>(`${thread(id)}/turns`, "POST", input),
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

  function send(message: WsClientMessage) {
    if (socket?.readyState === WebSocket.OPEN) socket.send(JSON.stringify(message));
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
    close() {
      closed = true;
      clearTimeout(retry);
      socket?.close();
    },
  };
}
