/**
 * Agentic Code v1 wire contract. All REST paths below start at /api. Parameters
 * are single URL-encoded path segments. Request and response bodies are JSON
 * except for the attachment returned by the thread export endpoint.
 * Lists are bare arrays. Timestamps are Unix milliseconds. Errors use ApiError
 * (400 invalid input, 404 missing resource, 409 conflict, 500 internal error).
 * PATCH merges supplied properties, replaces arrays and honors explicit null.
 *
 * Method  Path                                      Request → success response
 * GET     /health                                   — → HealthResponse
 * GET     /bootstrap                                — → BootstrapPayload
 * GET     /settings                                 — → AppSettings
 * PATCH   /settings                                 Partial<AppSettings> → AppSettings
 * GET     /agents                                   — → AgentStatus[]
 * POST    /agents/:agentId/probe                    — → AgentStatus
 * POST    /agents/:agentId/auth/start               — → AgentAuthSession
 * POST    /agents/:agentId/auth/code                AgentAuthCode → AgentAuthSession
 * GET     /agents/:agentId/auth/status?sessionId=…  — → AgentAuthSession
 * POST    /agents/:agentId/auth/cancel              { sessionId } → void (204)
 * GET     /storage/stats                            — → StorageStats
 * GET     /export/threads?format=json|markdown      — → download
 * POST    /storage/purge-archived                   — → { deletedThreads }
 * GET     /usage                                    — → UsageSummary
 * GET     /projects                                 — → Project[]
 * POST    /projects                                 CreateProject → Project (201)
 * PATCH   /projects/:projectId                      UpdateProject → Project
 * POST    /projects/:projectId/actions/:actionId/run — → ProjectActionRunResult
 * GET     /projects/:projectId/git/status           — → GitStatusSummary
 * GET     /projects/:projectId/git/diff             — → GitDiff
 * POST    /projects/:projectId/git/commit           CommitRequest → CommitResult (201)
 * GET     /threads?projectId=:projectId             — → Thread[] (filter optional)
 * POST    /threads                                  CreateThread → Thread (201)
 * PATCH   /threads/:threadId                        UpdateThread → Thread
 * PUT     /threads/:threadId/review                 LinkReviewRequest → Thread
 * GET     /threads/:threadId/timeline               — → TimelineItem[] (oldest first)
 * POST    /threads/:threadId/turns                  StartTurnRequest → TurnReceipt (202)
 * POST    /threads/:threadId/cancel                 CancelRequest → void (204)
 * POST    /threads/:threadId/approvals/:approvalId  ApprovalResponse → void (204)
 *
 * Unmarked success responses use 200. Project actions and Git status/diff/commit accept an optional
 * threadId query parameter to target that project's thread worktree. Commit uses
 * the index. Send {url:null} to unlink a review. Project/thread lists include
 * archived records. Server assigns all IDs except client-assigned requestId.
 *
 * WS /ws uses one JSON WsClientMessage or WsServerEvent per text frame.
 * Global entity updates reach every connected client. Subscribe per thread to
 * receive timeline.snapshot followed by ordered timeline.upsert frames; replace
 * by item.id (streamed text is cumulative). Subscribe again after reconnect.
 * Refresh bootstrap on reconnect for global state. REST and WS approval/cancel
 * use the same IDs and semantics. A retried start with the same requestId for
 * the same thread returns its original receipt; concurrent new turns yield 409.
 */
import type { AgentAuthMethod, AgentBrandId, AgentTier } from "./agents.ts";
import type { CustomGitHostConfig, DetectedGitHost, GitHostCatalogEntry, LinkedReview } from "./git-hosts.ts";

export type { AgentAuthMethod, AgentBrandId, AgentTier, CustomGitHostConfig, DetectedGitHost, LinkedReview };

export type ThemeMode = "system" | "dark" | "light";
export type PermissionMode = "ask" | "auto" | "full";
export type ComposerStyle = "roomy" | "compact";
export type SidebarView = "inbox" | "threads" | "projects";
export type WorkspaceMode = "local" | "worktree";
/** How hard the agent should think. Agents that cannot vary their effort ignore it. */
export type ReasoningEffort = "low" | "medium" | "high" | "xhigh" | "max";
export const REASONING_EFFORTS: readonly ReasoningEffort[] = ["low", "medium", "high", "xhigh", "max"];
export const DEFAULT_REASONING_EFFORT: ReasoningEffort = "high";

export interface AgentModelOption {
  id: string;
  name: string;
  description?: string;
}

export interface AgentStatus {
  id: string;
  name: string;
  tier: AgentTier;
  installed: boolean;
  authenticated: boolean;
  ready: boolean;
  enabled: boolean;
  version?: string | null;
  authMethod?: AgentAuthMethod;
  accountLabel?: string;
  driverMode?: "native-cli" | "acp" | "demo";
  description?: string;
  models: AgentModelOption[];
  error?: string | null;
  installCommand: string;
  canTerminalInstall: boolean;
  loginCommand: string[];
  accent: string;
  brand: AgentBrandId;
}

export interface AgentAuthSession {
  sessionId: string;
  agentId: string;
  method: AgentAuthMethod;
  status: "pending" | "awaiting-code" | "completed" | "failed";
  authUrl?: string;
  userCode?: string;
  needsCodePaste: boolean;
  message: string;
  agent?: AgentStatus;
}

export interface AgentAuthCode { sessionId: string; code: string }

export interface StorageStats {
  dbSizeBytes: number;
  projectCount: number;
  threadCount: number;
  activeThreadCount: number;
  archivedThreadCount: number;
  messageCount: number;
  customAgentCount: number;
  appVersion: string;
}

export interface ProjectAction {
  id: string;
  name: string;
  command: string;
  shortcut?: string;
}

export type ProjectActionRunResult = {
  actionId: string;
  name: string;
  command: string;
  /** A timeout returns 124. */
  exitCode: number;
  /** stdout and stderr together are capped at 64 KiB. */
  stdout: string;
  stderr: string;
  durationMs: number;
};

export interface Project {
  id: string;
  name: string;
  path: string;
  color?: string | null;
  pinned: boolean;
  archived: boolean;
  permissionMode: PermissionMode;
  defaultAgentId: string | null;
  defaultModelId: string | null;
  fallbackAgentId: string | null;
  defaultWorkspaceMode: WorkspaceMode;
  actions: ProjectAction[];
  createdAt: number;
  updatedAt: number;
}

export interface Thread {
  id: string;
  projectId: string;
  title: string;
  agentId: string;
  modelId: string | null;
  permissionMode: PermissionMode;
  planMode: boolean;
  /** Missing on threads created before the setting existed; treat as DEFAULT_REASONING_EFFORT. */
  reasoningEffort?: ReasoningEffort;
  worktreePath?: string | null;
  branch?: string | null;
  pinned: boolean;
  archived: boolean;
  unread: boolean;
  snoozedUntil?: number | null;
  running: boolean;
  awaitingApproval: boolean;
  lastStatus?: "idle" | "done" | "error" | "stopped";
  linkedReview?: LinkedReview | null;
  parentThreadId?: string | null;
  createdAt: number;
  updatedAt: number;
}

export interface TimelineBase {
  id: string;
  threadId: string;
  turnId: string | null;
  createdAt: number;
}

export interface PlanStep {
  text: string;
  status: "pending" | "in_progress" | "completed";
}

export type TimelineItem = TimelineBase & (
  | { type: "user"; text: string }
  | { type: "assistant"; text: string; streaming: boolean }
  | { type: "thinking"; text: string; streaming: boolean }
  | { type: "tool"; name: string; status: "running" | "done" | "error"; input?: string; output?: string }
  | { type: "diff"; path: string; patch: string }
  | { type: "approval"; approvalId: string; title: string; detail?: string; status: "pending" | "allowed" | "denied" | "cancelled" }
  | { type: "plan"; steps: PlanStep[] }
  | { type: "notice"; level: "info" | "warning" | "error"; text: string }
  | { type: "model_switch"; agentId: string; modelId: string | null; previousAgentId: string; previousModelId: string | null }
);

export interface UsageWindow {
  inputTokens: number;
  outputTokens: number;
  turns: number;
  /** Time when the oldest included turn leaves the rolling window. */
  resetAt: number | null;
}

export interface AgentUsage {
  agentId: string;
  fiveHours: UsageWindow;
  sevenDays: UsageWindow;
}

/** Rolling windows reported by `GET /usage`, newest edge at `asOf`. */
export const USAGE_PERIODS = ["5h", "24h", "7d", "30d", "90d"] as const;
export type UsagePeriod = typeof USAGE_PERIODS[number];
export const USAGE_PERIOD_MS: Record<UsagePeriod, number> = {
  "5h": 5 * 3_600_000, "24h": 24 * 3_600_000, "7d": 7 * 86_400_000, "30d": 30 * 86_400_000, "90d": 90 * 86_400_000,
};

export interface AgentUsageWindow extends UsageWindow {
  agentId: string;
}

export interface UsageSummary {
  asOf: number;
  /** Agents with activity in the last seven days, with the 5-hour and 7-day windows. */
  agents: AgentUsage[];
  /** Per-agent totals for each rolling window. Agents without turns in a window are left out. */
  windows?: Record<UsagePeriod, AgentUsageWindow[]>;
}

export interface GitWorktree {
  path: string;
  branch: string | null;
  head: string | null;
}

export interface GitStatusSummary {
  isRepo: boolean;
  branch: string | null;
  ahead: number;
  behind: number;
  /** Repository-relative paths. A path can have both staged and unstaged changes. */
  staged: string[];
  unstaged: string[];
  untracked: string[];
  worktrees: GitWorktree[];
  gitHost: DetectedGitHost | null;
  compareUrl: string | null;
}

export interface AgentRuntimeConfig {
  displayName?: string;
  binaryPath?: string;
  homePath?: string;
  shadowHomePath?: string;
  launchArgs?: string[];
  envVars?: Record<string, string>;
  hiddenModels?: string[];
  modelOrder?: string[];
}

export interface CustomAgentDefinition {
  id: string;
  name: string;
  command: string;
  args?: string[];
  envVars?: Record<string, string>;
  description?: string;
}

export interface AppSettings {
  theme: ThemeMode;
  composerStyle: ComposerStyle;
  defaultAgentId: string;
  fallbackAgentId: string | null;
  /** Each key is the full agent ID, a slash, then the provider's opaque model ID. */
  favoriteModels: string[];
  enabledAgents: string[];
  /** Agents enabled automatically after their first successful detection; later choices win. */
  autoEnabledAgents: string[];
  customGitHosts: CustomGitHostConfig[];
  /** false: one calm chronological inbox. true: threads grouped under their projects. */
  sidebarGroupByProject: boolean;
  /** true: running threads move to the docked Arbeider drawer. false: they stay in place with a live status. */
  sidebarSeparateWorking: boolean;
  density?: "compact" | "comfortable";
  fontSize?: "sm" | "md" | "lg";
  defaultReasoningEffort?: ReasoningEffort;
  defaultPermissionMode?: PermissionMode;
  autoFoldWork?: boolean;
  /** Render LaTeX in messages with KaTeX. Off: $…$ and $$…$$ stay plain text. Default true. */
  renderMath?: boolean;
  enterToSend?: boolean;
  notifyOnComplete?: boolean;
  autoSettleOnMerge?: boolean;
  defaultEditor?: "vscode" | "cursor" | "zed" | "terminal";
  worktreePrefix?: string;
  agentConfigs?: Record<string, AgentRuntimeConfig>;
  customAgents?: CustomAgentDefinition[];
}

export interface BootstrapPayload {
  version: string;
  settings: AppSettings;
  projects: Project[];
  threads: Thread[];
  agents: AgentStatus[];
  gitHosts: GitHostCatalogEntry[];
}

export interface HealthResponse { ok: true; version: string }
export interface ApiError { error: { code: string; message: string } }
export type UpdateProject = Partial<Omit<Project, "id" | "createdAt" | "updatedAt" | "path">>;
export type CreateProject = Pick<Project, "path"> & UpdateProject;
export type UpdateThread = Partial<Pick<Thread,
  "title" | "agentId" | "modelId" | "permissionMode" | "planMode" | "reasoningEffort" |
  "pinned" | "archived" | "unread" | "snoozedUntil"
>>;
export type CreateThread = Pick<Thread, "projectId"> & UpdateThread & {
  workspaceMode?: WorkspaceMode;
  branch?: string;
  parentThreadId?: string;
};
export interface LinkReviewRequest { url: string | null }
export interface GitDiff { staged: string; unstaged: string }
export interface CommitRequest { message: string }
export interface CommitResult { sha: string }
/** reasoningEffort, when given, is saved on the thread before the turn starts. */
export interface StartTurnRequest { requestId: string; text: string; reasoningEffort?: ReasoningEffort }
export interface TurnReceipt { turnId: string; threadId: string; requestId: string }
export interface CancelRequest { turnId: string }
export interface ApprovalResponse { decision: "allow" | "deny" }

export type WsClientMessage =
  | { type: "subscribe"; threadId: string }
  | { type: "unsubscribe"; threadId: string }
  | ({ type: "cancel"; threadId: string } & CancelRequest)
  | ({ type: "approval"; threadId: string; approvalId: string } & ApprovalResponse);

export type WsServerEvent =
  | { type: "timeline.snapshot"; threadId: string; items: TimelineItem[] }
  | { type: "timeline.upsert"; threadId: string; item: TimelineItem }
  | { type: "thread.deleted"; threadId: string }
  | { type: "project.deleted"; projectId: string }
  | { type: "thread.updated"; thread: Thread }
  | { type: "project.updated"; project: Project }
  | { type: "settings.updated"; settings: AppSettings }
  | { type: "agent.updated"; agent: AgentStatus }
  | { type: "git.changed"; projectId: string; threadId?: string }
  | { type: "usage.updated"; usage: UsageSummary }
  | { type: "error"; threadId?: string; error: ApiError["error"] };
