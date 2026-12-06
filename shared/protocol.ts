/**
 * Agentic Code v1 wire contract. All REST paths below start at /api. Parameters
 * are single URL-encoded path segments. Request and response bodies are JSON
 * except for file uploads and downloads.
 * Lists are bare arrays. Timestamps are Unix milliseconds. Errors use ApiError
 * (400 invalid input, 404 missing resource, 409 conflict, 500 internal error).
 * PATCH merges supplied properties, replaces arrays and honors explicit null.
 *
 * Method  Path                                      Request → success response
 * GET     /health                                   — → HealthResponse
 * GET     /bootstrap                                — → BootstrapPayload
 * GET     /settings                                 — → AppSettings
 * POST    /maintenance/cleanup                      — → MaintenanceRun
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
 * GET     /agents/antigravity/runtime               — → AntigravityRuntimeStatus
 * POST    /agents/antigravity/install               — → AntigravityRuntimeStatus (202)
 * DELETE  /agents/antigravity/runtime               — → AntigravityRuntimeStatus
 * POST    /agents/:agentId/auth/logout              — → void (204)
 * GET     /secrets                                  — → Record<string, SecretMetadata>
 * PUT     /secrets/:key                             { value } → SecretMetadata
 * DELETE  /secrets/:key                             — → void (204)
 * GET     /mcp-servers?projectId=…                   — → McpServerConfig[]
 * POST    /mcp-servers                              McpServerInput → McpServerConfig (201)
 * PATCH   /mcp-servers/:id                          McpServerPatch → McpServerConfig
 * DELETE  /mcp-servers/:id                          — → void (204)
 * POST    /mcp-servers/:id/test                     — → McpServerTestResult
 * GET     /skills?projectId=…                        — → Skill[]
 * PATCH   /skills/disabled                         { disabledSkills } → { disabledSkills }
 * GET     /diagnostics                              — → Diagnostics
 * GET     /projects                                 — → Project[]
 * POST    /projects                                 CreateProject → Project (201)
 * PATCH   /projects/:projectId                      UpdateProject → Project
 * POST    /projects/:projectId/actions/:actionId/run — → ProjectActionRunResult
 * GET     /projects/:projectId/git/status           — → GitStatusSummary
 * GET     /projects/:projectId/git/diff             — → GitDiff
 * POST    /projects/:projectId/git/commit           CommitRequest → CommitResult (201)
 * GET     /projects/:projectId/git/branches        — → GitBranches
 * POST    /projects/:projectId/git/checkout         GitCheckoutRequest → void (204)
 * POST    /projects/:projectId/git/discard          GitDiscardRequest → void (204)
 * POST    /projects/:projectId/git/sync             GitSyncRequest → void (204)
 * GET     /projects/:projectId/git/log?limit=…       — → GitCommit[]
 * DELETE  /projects/:projectId/git/worktree         GitWorktreeRemoveRequest → void (204)
 * POST    /projects/:projectId/git/pr               GitPullRequestInput → { url } (201)
 * GET     /projects/:projectId/git/prs              — → GitHubList (open pull requests via gh)
 * GET     /projects/:projectId/git/issues           — → GitHubList (open issues via gh)
 * GET     /projects/:projectId/files?path=…         — → WorkspaceEntry[]
 * GET     /projects/:projectId/files/search?q=…      — → WorkspaceEntry[]
 * GET     /projects/:projectId/file?path=…           — → WorkspaceFile
 * GET     /terminal/sessions?threadId=…              — → TerminalSession[]
 * POST    /terminal/sessions                        CreateTerminalSession → TerminalSession (201)
 * POST    /terminal/sessions/:id/input               { data } → void (204)
 * POST    /terminal/sessions/:id/resize              { cols, rows } → { resized }
 * POST    /terminal/sessions/:id/interrupt          — → void (204)
 * DELETE  /terminal/sessions/:id                    — → void (204)
 * GET     /threads?projectId=:projectId             — → Thread[] (filter optional)
 * POST    /threads                                  CreateThread → Thread (201)
 * PATCH   /threads/:threadId                        UpdateThread → Thread (projectId moves a thread; 409 while running or in a worktree)
 * PUT     /threads/:threadId/review                 LinkReviewRequest → Thread
 * GET     /threads/:threadId/children                — → SubagentSummary[]
 * GET     /threads/:threadId/details                 — → ThreadDetails
 * POST    /threads/:threadId/delegate                DelegateTaskRequest → DelegateTaskResult (201)
 * GET     /threads/:threadId/timeline               — → TimelineItem[] (oldest first)
 * POST    /threads/:threadId/turns                  StartTurnRequest → TurnReceipt | { queued: QueuedTurnItem } (202)
 * POST    /threads/:threadId/stop                   Pause the queue and interrupt the active turn
 * GET     /threads/:threadId/queue                  → QueuedTurnItem[]
 * PATCH   /threads/:threadId/queue/:itemId          { text } → QueuedTurnItem[]
 * DELETE  /threads/:threadId/queue/:itemId          Remove a pending message
 * POST    /threads/:threadId/queue/:itemId/steer    → TurnReceipt (202)
 * GET     /projects/diff-stats                      → SidebarDiffStats
 * GET     /projects/:projectId/files/content        ?path=…&threadId=… → WorkspaceFile
 * PUT     /projects/:projectId/files/content        FileWriteRequest → FileWriteResult
 * GET     /projects/:projectId/git/prs/:number      → GitHubPullRequestDetail
 * GET     /projects/:projectId/git/issues/:number   → GitHubIssueDetail
 * POST    /projects/:projectId/git/prs/:number/merge { expectedHeadOid, method?, deleteBranch? } → { merged, number, method }
 * POST    /projects/:projectId/git/prs/:number/checks/rerun → { ok, rerunIds }
 * POST    /agents/instances                         Create a built-in provider instance (201)
 * PATCH   /agents/instances/:id                     Update an instance
 * DELETE  /agents/instances/:id                     Delete instance credentials and its managed profile
 * POST    /threads/:threadId/cancel                 CancelRequest → void (204)
 * POST    /threads/:threadId/approvals/:approvalId  ApprovalResponse → void (204)
 * GET     /threads/search?q=…                       — → ThreadSearchResult[]
 * POST    /threads/:threadId/fork                   ForkThreadRequest → Thread (201)
 * POST    /threads/:threadId/rewind                 RewindThreadRequest → RewindThreadResult
 * GET     /threads/:threadId/checkpoints            — → TurnCheckpoint[]
 * GET     /threads/:threadId/checkpoints/:id/diff   — → CheckpointDiffResult
 * POST    /threads/:threadId/attachments            AttachmentUpload or multipart → Attachment (201)
 * GET     /attachments/:id                         — → download
 *
 * Unmarked success responses use 200. Project actions, Git operations and file browsing accept an optional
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

export const THEME_PRESETS = ["obsidian", "paper", "t3-chat", "grove", "ocean", "ember", "iris", "midnight", "nord", "high-contrast"] as const;
export type ThemePreset = typeof THEME_PRESETS[number];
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
  reasoningEfforts?: ReasoningEffort[];
  error?: string | null;
  installCommand: string;
  canTerminalInstall: boolean;
  loginCommand: string[];
  accent: string;
  brand: AgentBrandId;
}

export interface AgentAuthSession {
  /** Interactive sign-in at the provider’s own CLI. */
  terminalSessionId?: string;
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
  icon?: string | null;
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

export interface QueuedTurnItem {
  id: string;
  requestId: string;
  threadId: string;
  text: string;
  attachmentIds?: string[];
  agentId?: string;
  modelId?: string | null;
  reasoningEffort?: ReasoningEffort;
  mode: "queue" | "steer";
  createdAt: number;
}

export interface Thread {
  goalMode: boolean;
  goalSummary?: string | null;
  queuedTurns?: QueuedTurnItem[];
  id: string;
  projectId: string;
  title: string;
  tags: string[];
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
  role?: string | null;
  isolation?: DelegationIsolation | null;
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

export type DelegationIsolation = "shared" | "worktree";
export type SubagentStatus = "running" | "done" | "error" | "stopped";

export interface DelegateTaskRequest {
  task: string;
  title?: string;
  role?: string;
  target?: { agentId?: string; modelId?: string | null; reasoningEffort?: ReasoningEffort };
  isolation?: DelegationIsolation;
  branch?: string;
  mode?: "async" | "wait";
  timeoutMs?: number;
  clientRequestId?: string;
}

export interface SubagentSummary {
  taskId: string;
  childThreadId: string;
  title: string;
  role?: string;
  isolation: DelegationIsolation;
  agentId: string;
  modelId: string | null;
  worktreePath: string | null;
  branch: string | null;
  status: SubagentStatus;
  running: boolean;
  awaitingApproval: boolean;
  summary?: string;
  error?: string;
}

export type DelegateTaskResult = SubagentSummary & { waitTimedOut: boolean };

export interface ThreadUsage { inputTokens: number; outputTokens: number; turns: number }

export interface ThreadDetails {
  threadId: string;
  parentThreadId: string | null;
  children: SubagentSummary[];
  agentId: string;
  modelId: string | null;
  worktreePath: string | null;
  branch: string | null;
  tags: string[];
  linkedReview: LinkedReview | null;
  checkpoints: TurnCheckpoint[];
  usage: ThreadUsage;
}

export type TimelineItem = TimelineBase & (
  | { type: "user"; text: string; attachmentIds?: string[] }
  | { type: "assistant"; text: string; streaming: boolean }
  | { type: "thinking"; text: string; streaming: boolean }
  | { type: "tool"; name: string; status: "running" | "done" | "error"; input?: string; output?: string }
  | { type: "diff"; path: string; patch: string }
  | { type: "approval"; approvalId: string; title: string; detail?: string; status: "pending" | "allowed" | "denied" | "cancelled" }
  | { type: "plan"; steps: PlanStep[] }
  | { type: "notice"; level: "info" | "warning" | "error"; text: string }
  | ({ type: "subagent" } & Omit<SubagentSummary, "running" | "awaitingApproval" | "error">)
  | { type: "html_preview"; title?: string; html: string; height?: number }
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
  accentColor?: string | null;
  usageAccess?: boolean;
  /** Redacted environment entries to retain when round-tripping a public configuration. */
  envSecretKeys?: string[];
  authMethod?: AntigravityAuthMethod;
  gcpProject?: string;
  gcpLocation?: string;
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

export interface ProviderInstanceConfig {
  accentColor?: string | null;
  usageAccess?: boolean;
  id: string;
  baseAgentId: string;
  name: string;
  binaryPath?: string;
  args?: string[];
  homePath?: string;
  shadowHomePath?: string;
  profileDir: string;
  env?: Record<string, string>;
  antigravityAuthMethod?: AntigravityAuthMethod;
  gcpProject?: string;
  gcpLocation?: string;
}

export type CreateProviderInstance = Pick<ProviderInstanceConfig, "baseAgentId" | "name"> & Partial<ProviderInstanceConfig> & InstanceOptions;
interface InstanceOptions { enabled?: boolean; antigravityApiKey?: string | null }
export type UpdateProviderInstance = InstanceOptions & { envPatch?: Record<string, string | null> } & Partial<Omit<ProviderInstanceConfig, "baseAgentId" | "id" | "profileDir">>;

export interface ThemePalette { background: string; surface: string }
export interface CustomTheme extends ThemePalette {
  id: string; name: string; scheme: "dark" | "light"; accent: string;
  light?: ThemePalette; dark?: ThemePalette;
}
export interface SnoozeOption {
  id: string; kind: "relative" | "today" | "tomorrow" | "weekday";
  amount?: number; unit?: "minutes" | "hours" | "days"; time?: string; weekday?: number;
}
export interface ScheduledTask {
  id: string; name: string; schedule: string; projectId: string | null; prompt: string; enabled: boolean;
  createdAt: number; updatedAt?: number; lastRunAt?: number | null;
}
export interface MaintenanceRun { at: number; removed: number; kept: number; items?: string[] }

export interface AppSettings {
  contrast?: number;
  glassOpacity?: number;
  htmlPreviewWidth?: "match-chat" | "wide" | "full";
  narrowChat?: boolean;
  threadDetails?: string[];
  sidebarThreadRow?: Record<string, "top" | "bottom" | "off">;
  effortDisplay?: "word" | "bars";
  uiFontSizePx?: number;
  monoFontSizePx?: number;
  customThemes?: CustomTheme[];
  customThemeId?: string;

  richTextComposer?: boolean;
  showSkillsInSlashMenu?: boolean;
  followUpBehavior?: "steer" | "queue";
  subagentOpenTarget?: "side-panel" | "main-view";
  toolCallVisibility?: "all" | "hide-successful" | "zen";
  screenReaderAnnouncements?: "status" | "status-and-messages" | "everything";
  screenReaderWindowTitle?: boolean;

  diffIgnoreWhitespace?: boolean;
  diffDefaultFileState?: "collapsed" | "expanded";
  diffColorScheme?: "red-green" | "blue-orange" | "high-contrast";
  prAutoOpenPanels?: boolean;
  prOpenInApp?: boolean;

  addProjectBaseDirectory?: string;
  cloneIntoHostFolders?: boolean;
  defaultModelId?: string | null;
  fallbackModelId?: string | null;
  fallbackReasoningEffort?: ReasoningEffort;
  defaultWorkspaceMode?: "local" | "worktree";
  snoozeOptions?: SnoozeOption[];
  resumeAfterUsageLimits?: boolean;
  snoozeUntilUsageReset?: boolean;
  textGenerationAgentId?: string | null;
  textGenerationModelId?: string | null;
  textGenerationReasoningEffort?: ReasoningEffort;

  autoPull?: boolean;
  stripAgentCredits?: boolean;
  mergeMethodPreference?: "last-selected" | "merge" | "squash" | "rebase";
  gitEnabled?: boolean;
  sourceControlProviders?: Record<string, boolean>;
  issueTrackers?: Record<string, boolean>;
  commitWritingStyle?: "repository" | "conventional" | "concise" | "detailed";
  reviewGuides?: boolean;
  followPrTemplates?: boolean;
  sourceControlWriterModelEnabled?: boolean;
  sourceControlWriterModel?: string | null;

  worktreeLocation?: string;
  worktreeStartFromRemote?: boolean;
  worktreeBranchNaming?: "static-prefix" | "template" | "agent";
  worktreeCleanupDeletedThreads?: boolean;
  worktreeCleanupMerged?: boolean;
  worktreeCleanupUnchanged?: boolean;
  worktreeCleanupInactiveDays?: number | null;
  worktreeCleanupSettledDays?: number | null;
  worktreeKeepLocalChanges?: "uncommitted" | "all" | "none";

  providerUpdateChecks?: boolean;
  resumeThreadsAfterRestart?: boolean;
  keepAwakeWhileWorking?: boolean;
  backgroundActivity?: "balanced" | "low" | "off";
  browserArtifactRetentionDays?: number | null;
  rotatedLogRetentionDays?: number | null;
  maintenanceLastRun?: MaintenanceRun | null;
  scheduledTasks?: ScheduledTask[];
  providerInstances: ProviderInstanceConfig[];
  defaultProjectWorkspaceMode?: WorkspaceMode;
  autoDetectProjectIcons?: boolean;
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
  defaultEditor?: "vscode" | "cursor" | "zed" | "terminal" | "antigravity" | "neovim";
  worktreePrefix?: string;
  agentConfigs?: Record<string, AgentRuntimeConfig>;
  customAgents?: CustomAgentDefinition[];
  themePreset?: ThemePreset;
  accentColor?: string;
  fontFamily?: string;
  monoFontFamily?: string;
  composerFontFamily?: string;
  chatWidth?: "narrow" | "comfortable" | "wide" | "full";
  panelAnimations?: boolean;
  timestampFormat?: "locale" | "12-hour" | "24-hour";
  diffLayout?: "stacked" | "split";
  diffWordWrap?: boolean;
  diffHideTestFiles?: boolean;
  showTokenCounts?: boolean;
  threadTitleInstructions?: string;
  idleCompactionMinutes?: number;
  sidebarAutoSettleDays?: number;
  sidebarProjectSortOrder?: "updated_at" | "created_at" | "manual";
  sidebarThreadSortOrder?: "updated_at" | "created_at";
  snoozePresets?: number[];
  threadTagsCatalog?: string[];
  mergeMethod?: "merge" | "squash" | "rebase";
  branchNamingTemplate?: string;
  worktreeAutoPrune?: boolean;
  worktreeSetupScript?: string;
  keybindings?: Record<string, string>;
  disabledSkills?: string[];
  labs?: Record<string, boolean>;
  secretMetadata?: Record<string, SecretMetadata>;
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
  "title" | "agentId" | "modelId" | "permissionMode" | "planMode" | "goalMode" | "goalSummary" | "reasoningEffort" |
  "pinned" | "archived" | "unread" | "snoozedUntil" | "tags" | "projectId"
>>;

/**
 * «Slumre › På ubestemt tid»: `snoozedUntil` set to the latest time a JavaScript Date can hold, so the thread stays
 * snoozed until the user wakes it. It is a safe integer, so it validates and persists like any other snooze time.
 */
export const SNOOZE_INDEFINITE_UNTIL = 8_640_000_000_000_000;

/** Whether a snooze time means «På ubestemt tid» (anything at or past the indefinite sentinel). */
export function isIndefiniteSnooze(until: number | null | undefined): boolean {
  return typeof until === "number" && until >= SNOOZE_INDEFINITE_UNTIL;
}
export type CreateThread = Pick<Thread, "projectId"> & UpdateThread & {
  workspaceMode?: WorkspaceMode;
  branch?: string;
  parentThreadId?: string;
};
export interface LinkReviewRequest { url: string | null }
export interface GitDiff {
  staged: string;
  unstaged: string;
  /** Present when a patch was cut at the server's size limit. */
  truncated?: { staged: boolean; unstaged: boolean };
}
export interface CommitRequest { message: string }
export interface CommitResult { sha: string }
/** reasoningEffort, when given, is saved on the thread before the turn starts. */
export interface StartTurnRequest { delivery?: "send" | "queue" | "steer"; agentId?: string; modelId?: string | null; requestId: string; text: string; reasoningEffort?: ReasoningEffort; attachmentIds?: string[] }
export type TurnDeliveryResult = TurnReceipt | { queued: QueuedTurnItem };
export interface TurnReceipt { turnId: string; threadId: string; requestId: string }
export interface CancelRequest { turnId: string }
export interface ApprovalResponse { decision: "allow" | "deny" }

export type WsClientMessage =
  | { type: "terminal.input"; sessionId: string; data: string }
  | { type: "terminal.resize"; sessionId: string; cols: number; rows: number }
  | { type: "terminal.subscribe" | "terminal.unsubscribe"; sessionId: string }
  | { type: "subscribe"; threadId: string }
  | { type: "unsubscribe"; threadId: string }
  | ({ type: "cancel"; threadId: string } & CancelRequest)
  | ({ type: "approval"; threadId: string; approvalId: string } & ApprovalResponse);

export type WsServerEvent =
  | { type: "terminal.resized"; sessionId: string; applied: boolean; cols: number; rows: number }
  | { type: "thread.queue.updated"; threadId: string; queue: QueuedTurnItem[] }
  | { type: "antigravity.runtime"; runtime: AntigravityRuntimeStatus }
  | { type: "terminal.output"; sessionId: string; data: string; replay?: boolean }
  | { type: "terminal.exit"; sessionId: string; exitCode: number | null; signal: string | null }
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

export const ANTIGRAVITY_AUTH_METHODS = ["google-account", "gemini-enterprise", "gemini-api-key", "vertex-ai"] as const;
export type AntigravityAuthMethod = typeof ANTIGRAVITY_AUTH_METHODS[number];
export const ANTIGRAVITY_API_KEY = "antigravity.apiKey";
export interface AntigravityRuntimeStatus {
  source: "override" | "managed" | "t3-managed" | "path" | "missing";
  version: string | null;
  latestVersion: string | null;
  updateAvailable: boolean;
  installing: boolean;
  installError: string | null;
  executablePath: string | null;
  minimumVersion: string;
  recommendedVersion: string;
  supportedVersion: boolean;
  phase: "idle" | "checking" | "downloading" | "extracting" | "verifying";
  bytesDownloaded: number;
  canRemove: boolean;
}

export interface SecretMetadata { configured: true; hint: string }
export interface McpServerInput {
  name: string;
  transport: "stdio" | "http" | "sse";
  command?: string;
  args?: string[];
  url?: string;
  headers?: Record<string, string | null>;
  env?: Record<string, string | null>;
  enabled?: boolean;
  projectId?: string | null;
}
export type McpServerPatch = Partial<McpServerInput> & { keepEnv?: string[]; keepHeaders?: string[] };

export interface McpServerConfig extends Omit<McpServerInput, "headers" | "env" | "enabled"> {
  id: string;
  headers: Record<string, SecretMetadata>;
  env: Record<string, SecretMetadata>;
  enabled: boolean;
  createdAt: number;
  updatedAt: number;
}
/** One tool a server reported through `tools/list` during «Test». */
export interface McpToolInfo { name: string; description?: string }
/**
 * Result of `POST /mcp-servers/:id/test`. `ok` and `message` are always present; the rest is filled in when the
 * server completed a real MCP `initialize` + `tools/list` handshake (or `warning` when it only answered over HTTP).
 */
export interface McpServerTestResult {
  ok: boolean;
  status?: number;
  message: string;
  serverName?: string;
  serverVersion?: string;
  tools?: McpToolInfo[];
  warning?: string;
}
export interface Skill { id: string; path: string; scope: "project" | "global"; name: string; description: string; enabled: boolean }
export interface GitBranches {
  local: string[];
  remote: string[];
  current: string | null;
  ahead: number;
  behind: number;
  defaultBranch: string | null;
}
export interface GitCheckoutRequest { branch: string; create?: boolean; startPoint?: string }
export interface GitDiscardRequest { paths: string[]; untracked?: boolean }
export interface GitSyncRequest { action: "fetch" | "pull" | "push"; setUpstream?: boolean }
export interface GitWorktreeRemoveRequest { path: string; force?: boolean }
export interface GitPullRequestInput { title: string; body?: string; base?: string; draft?: boolean }
/** An open pull request or issue as reported by GitHub CLI. */
export interface GitHubItem {
  number: number;
  title: string;
  url: string;
  state: string;
  author: string | null;
  updatedAt: string;
  /** When the PR or issue was opened (older servers leave it out). */
  createdAt?: string;
  /** Pull requests: head branch and draft state. */
  branch?: string;
  isDraft?: boolean;
  labels: string[];
}
/** `available: false` explains why the list is empty instead of failing the request. */
export interface GitHubList {
  available: boolean;
  reason?: "gh_missing" | "not_github" | "not_repo" | "gh_auth" | "gh_failed";
  message?: string;
  repo?: string | null;
  items: GitHubItem[];
}
export interface GitCommit { sha: string; shortSha: string; subject: string; author: string; date: string; refs: string[] }

export interface WorkspaceEntry {
  name: string;
  relativePath: string;
  kind: "file" | "dir";
  size: number;
  mtime: number;
}
export interface FileWriteRequest { path: string; content: string; threadId?: string; expectedMtimeMs?: number; expectedSize?: number }
export interface FileWriteResult { path: string; size: number; mtimeMs: number }
export interface WorkspaceFile {
  mtimeMs: number;
  relativePath: string;
  kind: "text" | "binary" | "image";
  size: number;
  truncated: boolean;
  text?: string;
  language?: string;
  lineCount?: number;
}
export type CreateTerminalSession = ({ projectId: string; threadId?: string } | { projectId?: string; threadId: string }) & {
  command?: string;
};
export interface TerminalSession {
  id: string;
  projectId: string | null;
  threadId: string | null;
  cwd: string;
  shell: string;
  createdAt: number;
  exitCode: number | null;
  signal: string | null;
  exited: boolean;
}
export interface ThreadSearchResult { thread: Thread; matches: { itemId: string; snippet: string }[] }
export interface ForkThreadRequest { upToItemId?: string; title?: string; workspaceMode?: WorkspaceMode }
export interface RewindThreadRequest { itemId: string; restoreCheckpoint?: boolean }
export interface RewindThreadResult { thread: Thread; restoredCheckpoint: boolean }
export interface CheckpointDiffResult { diff: string; checkpoint: TurnCheckpoint }
export interface TurnCheckpoint {
  id: string;
  threadId: string;
  turnId: string;
  head: string | null;
  createdAt: number;
  completedAt: number | null;
  changedFiles: string[];
  insertions: number;
  deletions: number;
}
export interface AttachmentUpload { name: string; mimeType: string; data: string }
export interface Attachment { id: string; threadId: string; name: string; mimeType: string; size: number; createdAt: number }
export interface Diagnostics {
  appVersion: string;
  nodeVersion: string;
  os: string;
  arch: string;
  sqliteVersion: string;
  storage: StorageStats;
  wsClients: number;
  runningTurns: number;
  terminalSessions: number;
  gitVersion: string | null;
  gh: { available: boolean; version: string | null };
  antigravity: AntigravityRuntimeStatus;
  agents: Pick<AgentStatus, "id" | "enabled" | "installed" | "authenticated" | "ready" | "version" | "error">[];
}

export interface GitHubComment { author: string | null; body: string; createdAt: string }
export interface GitHubIssueDetail {
  number: number; title: string; body: string; state: string; url: string;
  author: string | null; labels: string[]; comments: GitHubComment[];
}
export interface GitHubCheck {
  name: string; state: string; status: string; conclusion: string; link: string; workflow: string;
}
export interface GitHubPullRequestDetail extends Omit<GitHubIssueDetail, "labels"> {
  isDraft: boolean; headRefOid: string; headRefName: string; baseRefName: string; mergeable: string;
  mergeStateStatus: string; reviewDecision: string; additions: number; deletions: number; changedFiles: number;
  checks: GitHubCheck[]; files: { path: string; additions: number; deletions: number }[];
}
export interface WorkspaceDiffStats { additions: number; deletions: number; files: number }
/** Keys are project IDs for roots and thread IDs for their effective workspaces. */
export type SidebarDiffStats = Record<string, WorkspaceDiffStats>;
