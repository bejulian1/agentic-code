import type {
  AgentStatus, ApiError, AppSettings, ApprovalResponse, BootstrapPayload, CancelRequest,
  CommitRequest, CommitResult, CreateProject, CreateThread, GitDiff, GitStatusSummary,
  HealthResponse, LinkReviewRequest, Project, StartTurnRequest, Thread, TimelineItem, TurnReceipt,
  UpdateProject, UpdateThread, UsageSummary, WsClientMessage, WsServerEvent,
} from "../../../shared/protocol.ts";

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
    getSettings: () => request<AppSettings>("/settings"),
    updateSettings: (patch: Partial<AppSettings>) => request<AppSettings>("/settings", "PATCH", patch),
    listAgents: () => request<AgentStatus[]>("/agents"),
    probeAgent: (id: string) => request<AgentStatus>(`/agents/${segment(id)}/probe`, "POST"),
    autoDetectAgents: () => request<{ agents: AgentStatus[]; detectedIds: string[]; readyIds: string[] }>("/agents/auto-detect", "POST"),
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
    close() {
      closed = true;
      clearTimeout(retry);
      socket?.close();
    },
  };
}
