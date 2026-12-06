import { randomUUID } from "node:crypto";
import { chmodSync, closeSync, fstatSync, openSync, readSync, statSync, constants } from "node:fs";
import { basename, dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { SQLInputValue } from "node:sqlite";
import { ANTIGRAVITY_API_KEY, DEFAULT_REASONING_EFFORT, REASONING_EFFORTS, USAGE_PERIOD_MS, USAGE_PERIODS } from "../../shared/protocol.ts";
import type {
  AppSettings, ReasoningEffort, CreateProject, LinkedReview, Project, Thread, TimelineItem,
  ThreadSearchResult, AgentUsageWindow, StorageStats, TurnReceipt, UpdateProject, ThreadUsage, UsagePeriod, UsageSummary, UsageWindow,
} from "../../shared/protocol.ts";

import { Attachments } from "./attachments.ts";
import { releaseCheckpoint, type StoredCheckpoint } from "./checkpoints.ts";
import { AppError, type NewThread, type ThreadPatch } from "./store-types.ts";
import { canonicalAgentId } from "./agents.ts";
import { McpServers } from "./mcp-servers.ts";
import { Secrets } from "./secrets.ts";

const sensitiveEnvironment = /(?:^|_)(?:KEY|PAT|AUTH|TOKEN|SECRET|PASSWORD|PASSWD|CREDENTIALS?|AUTHORIZATION)(?:$|_)/i;
const envSecretKey = (kind: "agent" | "custom", id: string, name: string) => `env.${kind}.${id}.${name}`;

export const DEFAULT_SETTINGS: AppSettings = {
  theme: "dark",
  composerStyle: "roomy",
  defaultAgentId: "demo",
  fallbackAgentId: null,
  favoriteModels: [],
  enabledAgents: ["demo"],
  autoEnabledAgents: [],
  customGitHosts: [],
  sidebarGroupByProject: true,
  providerInstances: [], defaultProjectWorkspaceMode: "local", autoDetectProjectIcons: true,
  sidebarSeparateWorking: true,
  density: "comfortable",
  fontSize: "md",
  defaultReasoningEffort: DEFAULT_REASONING_EFFORT,
  defaultPermissionMode: "ask",
  autoFoldWork: true,
  renderMath: true,
  enterToSend: true,
  notifyOnComplete: false,
  autoSettleOnMerge: false,
  defaultEditor: "vscode",
  worktreePrefix: "ac/",
  agentConfigs: {},
  customAgents: [],
  themePreset: "obsidian", accentColor: "", fontFamily: "", monoFontFamily: "", composerFontFamily: "", chatWidth: "comfortable", panelAnimations: true,
  timestampFormat: "locale", diffLayout: "stacked", diffWordWrap: false, diffHideTestFiles: false,
  showTokenCounts: false, threadTitleInstructions: "", idleCompactionMinutes: 0,
  sidebarAutoSettleDays: 0, sidebarProjectSortOrder: "updated_at", sidebarThreadSortOrder: "updated_at",
  snoozePresets: [60, 240, 1440], threadTagsCatalog: [], mergeMethod: "merge",
  branchNamingTemplate: "", worktreeAutoPrune: false, worktreeSetupScript: "", keybindings: {},
  disabledSkills: [], labs: {},
  contrast: 100,
  glassOpacity: 80,
  htmlPreviewWidth: "match-chat",
  narrowChat: false,
  threadDetails: ["workspace", "editor", "scripts", "branch", "linked-pr", "commit-push", "changes", "lineage", "previous-agents", "tags"],
  sidebarThreadRow: { project: "bottom", branch: "off", diff: "top", elapsed: "top", agent: "top", pr: "bottom", goal: "off", tags: "off" },
  effortDisplay: "word",
  uiFontSizePx: 15,
  monoFontSizePx: 13,
  customThemes: [],
  customThemeId: "",

  richTextComposer: true,
  showSkillsInSlashMenu: true,
  followUpBehavior: "steer",
  subagentOpenTarget: "side-panel",
  toolCallVisibility: "all",
  screenReaderAnnouncements: "status",
  screenReaderWindowTitle: false,

  diffIgnoreWhitespace: true,
  diffDefaultFileState: "collapsed",
  diffColorScheme: "red-green",
  prAutoOpenPanels: false,
  prOpenInApp: true,

  addProjectBaseDirectory: "",
  cloneIntoHostFolders: false,
  defaultModelId: null,
  fallbackModelId: null,
  fallbackReasoningEffort: "medium",
  defaultWorkspaceMode: "local",
  snoozeOptions: [
    { id: "default-1h", kind: "relative", amount: 1, unit: "hours" },
    { id: "default-3h", kind: "relative", amount: 3, unit: "hours" },
    { id: "default-evening", kind: "today", time: "18:00" },
    { id: "default-tomorrow", kind: "tomorrow", time: "09:00" },
  ],
  resumeAfterUsageLimits: false,
  snoozeUntilUsageReset: false,
  textGenerationAgentId: null,
  textGenerationModelId: null,
  textGenerationReasoningEffort: "medium",

  autoPull: false,
  stripAgentCredits: false,
  mergeMethodPreference: "last-selected",
  gitEnabled: true,
  sourceControlProviders: { github: true, gitlab: false, bitbucket: false, forgejo: false, "azure-devops": false },
  issueTrackers: { "github-issues": true, linear: false },
  commitWritingStyle: "repository",
  reviewGuides: false,
  followPrTemplates: true,
  sourceControlWriterModelEnabled: false,
  sourceControlWriterModel: null,

  worktreeLocation: "",
  worktreeStartFromRemote: true,
  worktreeBranchNaming: "static-prefix",
  worktreeCleanupDeletedThreads: false,
  worktreeCleanupMerged: false,
  worktreeCleanupUnchanged: false,
  worktreeCleanupInactiveDays: null,
  worktreeCleanupSettledDays: null,
  worktreeKeepLocalChanges: "uncommitted",

  providerUpdateChecks: true,
  resumeThreadsAfterRestart: true,
  keepAwakeWhileWorking: true,
  backgroundActivity: "balanced",
  browserArtifactRetentionDays: null,
  rotatedLogRetentionDays: null,
  maintenanceLastRun: null,
  scheduledTasks: [],
};

const FIVE_HOURS = 5 * 60 * 60 * 1000;
const SEVEN_DAYS = 7 * 24 * 60 * 60 * 1000;

const PROJECT_FIELDS = `
  id, name, path, color, icon, pinned, archived, permission_mode AS permissionMode,
  default_agent_id AS defaultAgentId, default_model_id AS defaultModelId,
  fallback_agent_id AS fallbackAgentId, default_workspace_mode AS defaultWorkspaceMode,
  actions_json AS actions, created_at AS createdAt, updated_at AS updatedAt`;
const THREAD_FIELDS = `
  id, project_id AS projectId, title, tags_json AS tags, agent_id AS agentId, model_id AS modelId,
  permission_mode AS permissionMode, plan_mode AS planMode, reasoning_effort AS reasoningEffort,
  goal_mode AS goalMode, goal_summary AS goalSummary, queued_turns AS queuedTurns, worktree_path AS worktreePath,
  branch, pinned, archived, unread, snoozed_until AS snoozedUntil, running,
  awaiting_approval AS awaitingApproval, last_status AS lastStatus,
  linked_review_json AS linkedReview, parent_thread_id AS parentThreadId, role, isolation,
  created_at AS createdAt, updated_at AS updatedAt`;

type ProjectRow = Omit<Project, "pinned" | "archived" | "actions"> & {
  pinned: number;
  archived: number;
  actions: string;
};
type ThreadRow = Omit<Thread, "queuedTurns" | "goalMode" | "planMode" | "reasoningEffort" | "pinned" | "archived" | "unread" | "running" | "awaitingApproval" | "linkedReview" | "lastStatus" | "tags"> & {
  reasoningEffort: string | null;
  planMode: number;
  goalMode: number;
  queuedTurns: string | null;
  tags: string | null;
  pinned: number;
  archived: number;
  unread: number;
  running: number;
  awaitingApproval: number;
  linkedReview: string | null;
  lastStatus: Thread["lastStatus"] | null;
};
function detectProjectIcon(root: string): string | null {
  const has = (...paths: string[]) => paths.some(path => {
    try { return statSync(join(root, path), { throwIfNoEntry: false })?.isFile(); }
    catch { return false; }
  });
  let dependencies: Record<string, unknown> = {};
  try {
    const fd = openSync(join(root, "package.json"), constants.O_RDONLY | constants.O_NONBLOCK);
    try {
      const file = fstatSync(fd);
      const { size } = file;
      if (size > 0 && size <= 256 * 1024 && file.isFile()) {
        const buffer = Buffer.alloc(size);
        const content = JSON.parse(buffer.subarray(0, readSync(fd, buffer)).toString("utf8"));
        dependencies = { ...content.dependencies, ...content.devDependencies };
      }
    } finally {
      closeSync(fd);
    }
  } catch {
    // Other root markers still apply when the Node manifest is missing or unreadable.
  }
  if (dependencies.next || has("next.config.js", "next.config.mjs", "next.config.ts")) return "nextjs";
  if (dependencies.electron || has("electron.vite.config.ts", "electron-builder.yml")) return "electron";
  if (dependencies.svelte || has("svelte.config.js", "svelte.config.ts")) return "svelte";
  if (dependencies.vue || dependencies.nuxt) return "vue";
  if (dependencies.react) return "react";
  if (dependencies.vite || has("vite.config.ts", "vite.config.js", "vite.config.mjs")) return "vite";
  if (has("tsconfig.json")) return "typescript";
  if (has("package.json")) return "nodejs";
  if (has("pyproject.toml", "requirements.txt", "Pipfile", "setup.py")) return "python";
  if (has("Cargo.toml")) return "rust";
  if (has("go.mod", "go.work")) return "go";
  if (has("Dockerfile", "compose.yml", "compose.yaml", "docker-compose.yml", "docker-compose.yaml")) return "docker";
  return null;
}

function toProject(row: ProjectRow): Project {
  return { ...row, defaultAgentId: row.defaultAgentId && canonicalAgentId(row.defaultAgentId),
    fallbackAgentId: row.fallbackAgentId && canonicalAgentId(row.fallbackAgentId), pinned: !!row.pinned, archived: !!row.archived, actions: JSON.parse(row.actions) as Project["actions"] };
}

function toThread(row: ThreadRow): Thread {
  const { lastStatus, reasoningEffort, ...fields } = row;
  return {
    ...fields,
    agentId: canonicalAgentId(fields.agentId),
    tags: fields.tags ? JSON.parse(fields.tags) as string[] : [],
    reasoningEffort: REASONING_EFFORTS.includes(reasoningEffort as ReasoningEffort)
      ? reasoningEffort as ReasoningEffort : DEFAULT_REASONING_EFFORT,
    planMode: !!fields.planMode, goalMode: !!fields.goalMode, queuedTurns: JSON.parse(fields.queuedTurns ?? "[]"),
    pinned: !!fields.pinned,
    archived: !!fields.archived,
    unread: !!fields.unread,
    running: !!fields.running,
    awaitingApproval: !!fields.awaitingApproval,
    linkedReview: fields.linkedReview === null ? null : JSON.parse(fields.linkedReview) as LinkedReview,
    ...(lastStatus ? { lastStatus } : {}),
  };
}

function flag(value: boolean | undefined): number | undefined {
  return value === undefined ? undefined : Number(value);
}

export class AppStore {
  private readonly db: DatabaseSync;

  private readonly dbPath: string;
  readonly profilesDir: string;
  readonly secrets: Secrets;
  readonly attachments: Attachments;
  readonly mcpServers: McpServers;

  constructor(dbPath: string, dataDir = dirname(dbPath)) {
    this.dbPath = dbPath;
    this.profilesDir = join(dataDir, "profiles");
    if (dbPath !== ":memory:") {
      const fd = openSync(dbPath, "a", 0o600);
      closeSync(fd);
      chmodSync(dbPath, 0o600);
      for (const suffix of ["-wal", "-shm"]) {
        try { chmodSync(dbPath + suffix, 0o600); }
        catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; }
      }
    }
    this.db = new DatabaseSync(dbPath);
    try {
      this.db.exec(`
        PRAGMA busy_timeout = 5000;
        PRAGMA journal_mode = WAL;
        PRAGMA foreign_keys = ON;
        CREATE TABLE IF NOT EXISTS kv (
          key TEXT PRIMARY KEY, value TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS projects (
          id TEXT PRIMARY KEY, name TEXT NOT NULL, path TEXT NOT NULL UNIQUE,
          color TEXT, pinned INTEGER NOT NULL, archived INTEGER NOT NULL,
          permission_mode TEXT NOT NULL, default_agent_id TEXT, default_model_id TEXT,
          fallback_agent_id TEXT, default_workspace_mode TEXT NOT NULL,
          actions_json TEXT NOT NULL, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
        );
        CREATE TABLE IF NOT EXISTS threads (
          id TEXT PRIMARY KEY, project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
          title TEXT NOT NULL, agent_id TEXT NOT NULL, model_id TEXT, permission_mode TEXT NOT NULL,
          plan_mode INTEGER NOT NULL, reasoning_effort TEXT, worktree_path TEXT, branch TEXT, pinned INTEGER NOT NULL,
          archived INTEGER NOT NULL, unread INTEGER NOT NULL, snoozed_until INTEGER,
          running INTEGER NOT NULL DEFAULT 0, awaiting_approval INTEGER NOT NULL DEFAULT 0,
          last_status TEXT, linked_review_json TEXT, parent_thread_id TEXT,
          created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
        );
        CREATE TABLE IF NOT EXISTS timeline_items (
          id TEXT PRIMARY KEY, thread_id TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
          turn_id TEXT, seq INTEGER NOT NULL, item_json TEXT NOT NULL, created_at INTEGER NOT NULL
        );
        CREATE TABLE IF NOT EXISTS usage_events (
          id TEXT PRIMARY KEY, agent_id TEXT NOT NULL, thread_id TEXT NOT NULL,
          input_tokens INTEGER NOT NULL, output_tokens INTEGER NOT NULL, created_at INTEGER NOT NULL
        );
        CREATE TABLE IF NOT EXISTS turn_receipts (
          thread_id TEXT NOT NULL, request_id TEXT NOT NULL, turn_id TEXT NOT NULL,
          created_at INTEGER NOT NULL, PRIMARY KEY (thread_id, request_id)
        );
        CREATE INDEX IF NOT EXISTS threads_by_project ON threads(project_id);
        CREATE UNIQUE INDEX IF NOT EXISTS timeline_by_thread ON timeline_items(thread_id, seq);
        CREATE INDEX IF NOT EXISTS usage_by_time ON usage_events(created_at);
      `);
      const threadColumns = this.db.prepare("PRAGMA table_info(threads)").all() as { name: string }[];
      if (!threadColumns.some(({ name }) => name === "reasoning_effort")) {
        this.db.exec("ALTER TABLE threads ADD COLUMN reasoning_effort TEXT");
      }
      if (!threadColumns.some(({ name }) => name === "tags_json")) this.db.exec("ALTER TABLE threads ADD COLUMN tags_json TEXT");
      if (!threadColumns.some(c => c.name === "goal_mode")) this.db.exec("ALTER TABLE threads ADD COLUMN goal_mode INTEGER NOT NULL DEFAULT 0");
      for (const column of ["goal_summary", "queued_turns", "role", "isolation", "delegation_request_id"]) {
        if (!threadColumns.some(({ name }) => name === column)) this.db.exec(`ALTER TABLE threads ADD COLUMN ${column} TEXT`);
      }
      const projectColumns = this.db.prepare("PRAGMA table_info(projects)").all() as { name: string }[];
      if (!projectColumns.some(({ name }) => name === "icon")) this.db.exec("ALTER TABLE projects ADD COLUMN icon TEXT");
      this.db.exec(`
        CREATE INDEX IF NOT EXISTS threads_by_parent ON threads(parent_thread_id);
        CREATE UNIQUE INDEX IF NOT EXISTS delegation_requests ON threads(parent_thread_id, delegation_request_id)
          WHERE delegation_request_id IS NOT NULL;
        CREATE TABLE IF NOT EXISTS turn_checkpoints (
          id TEXT PRIMARY KEY, thread_id TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
          checkpoint_json TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS checkpoints_by_thread ON turn_checkpoints(thread_id);
      `);
      this.db.function("fold_search", { deterministic: true }, value => typeof value === "string" ? value.toLocaleLowerCase("nb") : "");
      this.secrets = new Secrets(this.db);
      this.attachments = new Attachments(this.db, dataDir);
      this.mcpServers = new McpServers(this.db, this.secrets);
      this.migrateProviderSettings();
    } catch (error) {
      this.db.close();
      throw error;
    }
  }

  close(): void {
    this.db.close();
  }

  getPublicSettings(): AppSettings {
    const settings = this.getSettings();
    const secretMetadata = this.secrets.list();
    for (const key of Object.keys(secretMetadata)) {
      if (!key.startsWith("env.agent.")) continue;
      const separator = key.lastIndexOf(".");
      const id = key.slice("env.agent.".length, separator);
      const configs = settings.agentConfigs ??= {};
      if (!Object.hasOwn(configs, id)) continue;
      (configs[id].envSecretKeys ??= []).push(key.slice(separator + 1));
    }
    return { ...settings, secretMetadata };
  }

  sqliteVersion(): string {
    return (this.db.prepare("SELECT sqlite_version() AS version").get() as { version: string }).version;
  }

  clearInstanceCredentials(id: string) {
    const prefix = `env.instance.${id}.`;
    const rows = this.db.prepare("SELECT key FROM secrets WHERE substr(key, 1, ?) = ?").all(prefix.length, prefix) as { key: string }[];
    for (const { key } of rows) if (sensitiveEnvironment.test(key.slice(prefix.length))) this.secrets.remove(key);
  }

  getRuntimeSettings(): AppSettings {
    const settings = this.getSettings();
    const rows = this.db.prepare("SELECT key, value FROM secrets WHERE key GLOB 'env.*'").all() as { key: string; value: string }[];
    const credentials = new Map<string, Record<string, string>>();
    for (const { key, value } of rows) {
      const separator = key.lastIndexOf(".");
      const scope = key.slice(0, separator);
      const name = key.slice(separator + 1);
      if (!/^[a-z_][a-z0-9_]*$/i.test(name) || Object.hasOwn(Object.prototype, name)) continue;
      if (!credentials.has(scope)) credentials.set(scope, {});
      credentials.get(scope)![name] = value;
    }
    const configs = settings.agentConfigs ?? {};
    const ids = new Set([
      ...Object.keys(configs), ...[...credentials.keys()].filter(key => key.startsWith("env.agent.")).map(key => key.slice("env.agent.".length)),
    ]);
    settings.agentConfigs = Object.fromEntries([...ids].map(id => {
      const config = Object.hasOwn(configs, id) ? configs[id] : undefined;
      return [id, { ...config, envVars: { ...config?.envVars, ...credentials.get(`env.agent.${id}`) } }];
    }));
    settings.providerInstances = settings.providerInstances?.map(instance => ({
      ...instance, env: credentials.get(`env.instance.${instance.id}`),
    }));
    settings.customAgents = settings.customAgents?.map(agent => ({
      ...agent, envVars: { ...agent.envVars, ...credentials.get(`env.custom.${agent.id}`) },
    }));
    return settings;
  }

  private extractEnvironmentSecrets(settings: AppSettings, write: boolean): AppSettings {
    const clean = (kind: "agent" | "custom", id: string, vars?: Record<string, string>) => {
      if (!vars) return undefined;
      const values = Object.entries(vars);
      for (const [name, value] of values) {
        if (!write || !sensitiveEnvironment.test(name) || typeof value !== "string") continue;
        const key = id === "acp:antigravity" && /^(?:GEMINI|GOOGLE)_API_KEY$/i.test(name)
          ? ANTIGRAVITY_API_KEY : envSecretKey(kind, id, name);
        if (value.trim()) this.secrets.put(key, value);
        else this.secrets.remove(key);
      }
      return Object.fromEntries(values.filter(([name]) => !sensitiveEnvironment.test(name)));
    };
    const { secretMetadata: _metadata, ...stored } = settings;
    return {
      ...stored,
      agentConfigs: Object.fromEntries(Object.entries(settings.agentConfigs ?? {}).map(([id, { envSecretKeys: _keys, ...config }]) =>
        [id, { ...config, envVars: clean("agent", id, config.envVars) }])),
      customAgents: settings.customAgents?.map(agent => ({ ...agent, envVars: clean("custom", agent.id, agent.envVars) })),
    };
  }

  private migrateProviderSettings() {
    const legacy = "acp:gemini";
    const primary = canonicalAgentId(legacy);
    const row = this.db.prepare("SELECT value FROM kv WHERE key = 'settings'").get() as { value: string } | undefined;
    const saved = row ? JSON.parse(row.value) as Partial<AppSettings> : undefined;
    this.db.exec("BEGIN IMMEDIATE");
    try {
      this.db.prepare("UPDATE threads SET agent_id = ?, model_id = NULL WHERE agent_id = ?").run(primary, legacy);
      this.db.prepare("UPDATE projects SET default_agent_id = ?, default_model_id = NULL WHERE default_agent_id = ?").run(primary, legacy);
      this.db.prepare("UPDATE projects SET fallback_agent_id = ? WHERE fallback_agent_id = ?").run(primary, legacy);
      this.db.prepare("DELETE FROM secrets WHERE key GLOB 'env.agent.acp:gemini.*'").run();
      if (saved) {
        const settings = { ...structuredClone(DEFAULT_SETTINGS), sidebarGroupByProject: false, ...saved };
        settings.defaultAgentId = canonicalAgentId(settings.defaultAgentId);
        settings.fallbackAgentId = settings.fallbackAgentId && canonicalAgentId(settings.fallbackAgentId);
        settings.enabledAgents = [...new Set(settings.enabledAgents.map(canonicalAgentId))];
        settings.autoEnabledAgents = [...new Set(settings.autoEnabledAgents.map(canonicalAgentId))];
        settings.favoriteModels = settings.favoriteModels.filter(model => !model.startsWith(legacy + "/"));
        if (settings.agentConfigs) delete settings.agentConfigs[legacy];
        const clean = this.extractEnvironmentSecrets(settings, true);
        if (JSON.stringify(clean) !== JSON.stringify(saved)) this.db.prepare("UPDATE kv SET value = ? WHERE key = 'settings'").run(JSON.stringify(clean));
      }
      this.db.exec("COMMIT");
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }

  getSettings(): AppSettings {
    const row = this.db.prepare("SELECT value FROM kv WHERE key = 'settings'").get() as { value: string } | undefined;
    const saved = row ? JSON.parse(row.value) as Partial<AppSettings> : {};
    return this.extractEnvironmentSecrets({ ...structuredClone(DEFAULT_SETTINGS), ...saved }, false);
  }

  patchSettings(patch: Partial<AppSettings>): AppSettings {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const settings = this.getSettings();
      if (patch.providerInstances) {
        for (const old of settings.providerInstances ?? []) {
          const replacement = patch.providerInstances.find(instance => instance.id === old.id);
          if (!replacement) {
            delete settings.agentConfigs?.[old.id];
            this.db.prepare("DELETE FROM secrets WHERE key GLOB ?").run(`env.agent.${old.id}.*`);
            this.db.prepare("UPDATE projects SET default_agent_id = NULL, default_model_id = NULL WHERE default_agent_id = ?").run(old.id);
            this.db.prepare("UPDATE projects SET fallback_agent_id = NULL WHERE fallback_agent_id = ?").run(old.id);
          }
          if (!replacement || replacement.env !== undefined) this.db.prepare("DELETE FROM secrets WHERE key GLOB ?").run(`env.instance.${old.id}.*`);
        }
        patch = { ...patch, providerInstances: patch.providerInstances.map(({ env, ...instance }) => {
          for (const [name, value] of Object.entries(env ?? {})) {
            this.secrets.put(`env.instance.${instance.id}.${name}`, value, true);
          }
          return instance;
        }) };
      }
      if (patch.agentConfigs) {
        const secrets = this.db.prepare("SELECT key FROM secrets WHERE key GLOB 'env.agent.*'").all() as { key: string }[];
        for (const { key } of secrets) {
          const separator = key.lastIndexOf(".");
          const id = key.slice("env.agent.".length, separator);
          const config = Object.hasOwn(patch.agentConfigs, id) ? patch.agentConfigs[id] : undefined;
          const name = key.slice(separator + 1);
          if (!Object.hasOwn(config?.envVars ?? {}, name) && !config?.envSecretKeys?.includes(name)) this.secrets.remove(key);
        }
      }
      if (patch.customAgents) {
        const keep = new Set(patch.customAgents.map(agent => agent.id));
        const remove = this.db.prepare("DELETE FROM secrets WHERE substr(key, 1, ?) = ? AND instr(substr(key, ?), '.') = 0");
        for (const { id } of settings.customAgents ?? []) {
          if (keep.has(id)) continue;
          for (const kind of ["agent", "custom"]) {
            const prefix = `env.${kind}.${id}.`;
            // The final dotted segment is the environment-variable name, so only remove keys for this exact agent.
            remove.run(prefix.length, prefix, prefix.length + 1);
          }
        }
      }
      for (const key of Object.keys(settings) as (keyof AppSettings)[]) {
        if (patch[key] !== undefined) Object.assign(settings, { [key]: patch[key] });
      }
      const safe = this.extractEnvironmentSecrets(settings, true);
      this.db.prepare(`
        INSERT INTO kv (key, value) VALUES ('settings', ?)
        ON CONFLICT(key) DO UPDATE SET value = excluded.value
      `).run(JSON.stringify(safe));
      this.db.exec("COMMIT");
      return safe;
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }

  getStorageStats(appVersion: string): StorageStats {
    const counts = this.db.prepare(`
      SELECT (SELECT COUNT(*) FROM projects) AS projectCount,
        COUNT(*) AS threadCount, COUNT(*) FILTER (WHERE archived = 0) AS activeThreadCount,
        COUNT(*) FILTER (WHERE archived = 1) AS archivedThreadCount,
        (SELECT COUNT(*) FROM timeline_items WHERE json_extract(item_json, '$.type') IN ('user', 'assistant')) AS messageCount
      FROM threads
    `).get() as Pick<StorageStats, "projectCount" | "threadCount" | "activeThreadCount" | "archivedThreadCount" | "messageCount">;
    return {
      ...counts, appVersion, customAgentCount: this.getSettings().customAgents?.length ?? 0,
      dbSizeBytes: this.dbPath === ":memory:" ? 0 : statSync(this.dbPath).size,
    };
  }

  purgeArchivedThreads(isRunning: (id: string) => boolean): string[] {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const rows = this.db.prepare("SELECT id FROM threads WHERE archived = 1").all() as { id: string }[];
      const remove = this.db.prepare("DELETE FROM threads WHERE id = ?");
      const clearReceipts = this.db.prepare("DELETE FROM turn_receipts WHERE thread_id = ?");
      const deleted = rows.map(({ id }) => id).filter(id => !isRunning(id));
      const checkpoints = deleted.flatMap(id => this.listCheckpoints(id));
      for (const id of deleted) {
        remove.run(id);
        clearReceipts.run(id);
      }
      this.db.exec("COMMIT");
      for (const id of deleted) this.clearThreadFiles(id);
      for (const checkpoint of checkpoints) void releaseCheckpoint(checkpoint);
      return deleted;
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }

  listProjects(): Project[] {
    return (this.db.prepare(`SELECT ${PROJECT_FIELDS} FROM projects ORDER BY pinned DESC, updated_at DESC, rowid DESC`)
      .all() as ProjectRow[]).map(toProject);
  }

  getProject(id: string): Project | null {
    const row = this.db.prepare(`SELECT ${PROJECT_FIELDS} FROM projects WHERE id = ?`).get(id) as ProjectRow | undefined;
    return row ? toProject(row) : null;
  }

  getProjectByPath(path: string): Project | null {
    const row = this.db.prepare(`SELECT ${PROJECT_FIELDS} FROM projects WHERE path = ?`).get(path) as ProjectRow | undefined;
    return row ? toProject(row) : null;
  }

  createProject(input: CreateProject): Project {
    const now = Date.now();
    const row = this.db.prepare(`
      INSERT INTO projects (id, name, path, color, icon, pinned, archived, permission_mode, default_agent_id,
        default_model_id, fallback_agent_id, default_workspace_mode, actions_json, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      RETURNING ${PROJECT_FIELDS}
    `).get(
      randomUUID(), input.name ?? (basename(input.path) || input.path), input.path, input.color ?? null,
      input.icon === undefined && this.getSettings().autoDetectProjectIcons ? detectProjectIcon(input.path) : input.icon ?? null,
      Number(input.pinned ?? false), Number(input.archived ?? false), input.permissionMode ?? this.getSettings().defaultPermissionMode ?? "ask",
      input.defaultAgentId ?? null, input.defaultModelId ?? null, input.fallbackAgentId ?? null,
      input.defaultWorkspaceMode ?? this.getSettings().defaultProjectWorkspaceMode ?? "local", JSON.stringify(input.actions ?? []), now, now,
    ) as ProjectRow;
    return toProject(row);
  }

  updateProject(id: string, patch: UpdateProject): Project | null {
    const row = this.update<ProjectRow>("projects", PROJECT_FIELDS, id, {
      name: patch.name,
      color: patch.color,
      icon: patch.icon,
      pinned: flag(patch.pinned),
      archived: flag(patch.archived),
      permission_mode: patch.permissionMode,
      default_agent_id: patch.defaultAgentId,
      default_model_id: patch.defaultModelId,
      fallback_agent_id: patch.fallbackAgentId,
      default_workspace_mode: patch.defaultWorkspaceMode,
      actions_json: patch.actions === undefined ? undefined : JSON.stringify(patch.actions),
    });
    return row ? toProject(row) : null;
  }

  deleteProject(id: string): boolean {
    const threads = this.listThreads(id);
    const checkpoints = threads.flatMap(thread => this.listCheckpoints(thread.id));
    this.db.exec("BEGIN IMMEDIATE");
    let deleted;
    try {
      this.db.prepare("DELETE FROM turn_receipts WHERE thread_id IN (SELECT id FROM threads WHERE project_id = ?)").run(id);
      deleted = this.db.prepare("DELETE FROM projects WHERE id = ?").run(id).changes !== 0;
      this.db.exec("COMMIT");
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
    if (deleted) {
      for (const thread of threads) this.clearThreadFiles(thread.id);
      for (const checkpoint of checkpoints) void releaseCheckpoint(checkpoint);
    }
    return deleted;
  }

  listThreads(projectId?: string): Thread[] {
    const rows = this.db.prepare(`
      SELECT ${THREAD_FIELDS} FROM threads
      ${projectId === undefined ? "" : "WHERE project_id = ?"}
      ORDER BY pinned DESC, updated_at DESC, rowid DESC
    `).all(...(projectId === undefined ? [] : [projectId])) as ThreadRow[];
    return rows.map(toThread);
  }

  workspacePaths(): Map<string, string> {
    const rows = this.db.prepare(`
      SELECT id, path FROM projects WHERE archived = 0
      UNION ALL
      SELECT t.id, COALESCE(t.worktree_path, p.path) FROM threads t JOIN projects p ON p.id = t.project_id
      WHERE t.archived = 0 AND p.archived = 0
    `).all() as { id: string; path: string }[];
    return new Map(rows.map(row => [row.id, row.path]));
  }

  getThread(id: string): Thread | null {
    const row = this.db.prepare(`SELECT ${THREAD_FIELDS} FROM threads WHERE id = ?`).get(id) as ThreadRow | undefined;
    return row ? toThread(row) : null;
  }

  listChildThreads(parentThreadId: string): Thread[] {
    return (this.db.prepare(`SELECT ${THREAD_FIELDS} FROM threads WHERE parent_thread_id = ? ORDER BY created_at, rowid`)
      .all(parentThreadId) as ThreadRow[]).map(toThread);
  }

  findDelegation(parentThreadId: string, requestId: string): Thread | null {
    const row = this.db.prepare(`SELECT ${THREAD_FIELDS} FROM threads WHERE parent_thread_id = ? AND delegation_request_id = ?`)
      .get(parentThreadId, requestId) as ThreadRow | undefined;
    return row ? toThread(row) : null;
  }

  getTimelineItem(threadId: string, itemId: string): TimelineItem | null {
    const row = this.db.prepare("SELECT item_json FROM timeline_items WHERE thread_id = ? AND id = ?")
      .get(threadId, itemId) as { item_json: string } | undefined;
    return row ? JSON.parse(row.item_json) as TimelineItem : null;
  }

  getThreadUsage(threadId: string): ThreadUsage {
    return this.db.prepare(`SELECT COALESCE(SUM(input_tokens), 0) AS inputTokens,
      COALESCE(SUM(output_tokens), 0) AS outputTokens, COUNT(*) AS turns FROM usage_events WHERE thread_id = ?`)
      .get(threadId) as unknown as ThreadUsage;
  }

  createThread(input: NewThread): Thread {
    const now = Date.now();
    const row = this.db.prepare(`
      INSERT INTO threads (id, project_id, title, agent_id, model_id, permission_mode, goal_mode, goal_summary, plan_mode, reasoning_effort,
        worktree_path, branch, pinned, archived, unread, snoozed_until, parent_thread_id, tags_json, role, isolation, delegation_request_id, created_at, updated_at)
      SELECT ?, id, ?, ?, ?, COALESCE(?, permission_mode), ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?
      FROM projects WHERE id = ?
      RETURNING ${THREAD_FIELDS}
    `).get(
      input.id ?? randomUUID(), input.title ?? "Ny tråd", canonicalAgentId(input.agentId), input.modelId ?? null,
      input.permissionMode ?? null, Number(input.goalMode ?? false), input.goalSummary ?? null, Number(input.planMode ?? false),
      input.reasoningEffort ?? this.getSettings().defaultReasoningEffort ?? DEFAULT_REASONING_EFFORT, input.worktreePath ?? null,
      input.branch ?? null, Number(input.pinned ?? false), Number(input.archived ?? false),
      Number(input.unread ?? false), input.snoozedUntil ?? null, input.parentThreadId ?? null, JSON.stringify(input.tags ?? []),
      input.role ?? null, input.isolation ?? null, input.delegationRequestId ?? null, now, now, input.projectId,
    ) as ThreadRow | undefined;
    if (!row) throw new Error("Fant ikke prosjektet.");
    return toThread(row);
  }

  updateThread(id: string, patch: ThreadPatch): Thread | null {
    const row = this.update<ThreadRow>("threads", THREAD_FIELDS, id, {
      title: patch.title,
      agent_id: patch.agentId && canonicalAgentId(patch.agentId),
      tags_json: patch.tags === undefined ? undefined : JSON.stringify(patch.tags),
      model_id: patch.modelId,
      permission_mode: patch.permissionMode,
      goal_mode: flag(patch.goalMode), goal_summary: patch.goalSummary,
      queued_turns: patch.queuedTurns && JSON.stringify(patch.queuedTurns),
      plan_mode: flag(patch.planMode),
      reasoning_effort: patch.reasoningEffort,
      pinned: flag(patch.pinned),
      archived: flag(patch.archived),
      unread: flag(patch.unread),
      snoozed_until: patch.snoozedUntil,
      running: flag(patch.running),
      awaiting_approval: flag(patch.awaitingApproval),
      last_status: patch.lastStatus,
      linked_review_json: patch.linkedReview ? JSON.stringify(patch.linkedReview) : patch.linkedReview,
      worktree_path: patch.worktreePath,
      branch: patch.branch,
    });
    return row ? toThread(row) : null;
  }

  deleteThread(id: string): boolean {
    const checkpoints = this.listCheckpoints(id);
    this.db.exec("BEGIN IMMEDIATE");
    let deleted;
    try {
      this.db.prepare("DELETE FROM turn_receipts WHERE thread_id = ?").run(id);
      deleted = this.db.prepare("DELETE FROM threads WHERE id = ?").run(id).changes !== 0;
      this.db.exec("COMMIT");
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
    if (deleted) {
      this.clearThreadFiles(id);
      for (const checkpoint of checkpoints) void releaseCheckpoint(checkpoint);
    }
    return deleted;
  }

  private clearThreadFiles(id: string) {
    try { this.attachments.removeFiles(id); }
    catch { console.warn("Kunne ikke rydde opp i vedleggsfilene."); }
  }

  searchThreads(query: string, filters: { projectId?: string; archived?: boolean; tag?: string }): ThreadSearchResult[] {
    const needle = query.toLocaleLowerCase("nb");
    const contentMatch = `json_extract(item_json, '$.type') IN ('user', 'assistant') AND
      instr(fold_search(json_extract(item_json, '$.text')), ?) > 0`;
    const rows = this.db.prepare(`SELECT ${THREAD_FIELDS} FROM threads
      WHERE (? IS NULL OR project_id = ?) AND (? IS NULL OR archived = ?)
        AND (? IS NULL OR EXISTS (SELECT 1 FROM json_each(tags_json) WHERE value = ?))
        AND (? = '' OR instr(fold_search(title), ?) > 0 OR EXISTS (
          SELECT 1 FROM timeline_items WHERE thread_id = threads.id AND ${contentMatch}
        ))
      ORDER BY updated_at DESC, rowid DESC LIMIT 100`)
      .all(filters.projectId ?? null, filters.projectId ?? null, filters.archived === undefined ? null : Number(filters.archived),
        Number(filters.archived ?? false), filters.tag ?? null, filters.tag ?? null, needle, needle, needle) as ThreadRow[];
    const matches = this.db.prepare(`SELECT id, json_extract(item_json, '$.text') AS text FROM timeline_items
      WHERE thread_id = ? AND ${contentMatch} ORDER BY seq DESC LIMIT 5`);
    return rows.map(row => ({
      thread: toThread(row), matches: needle ? (matches.all(row.id, needle) as { id: string; text: string }[]).map(item => {
        const index = item.text.toLocaleLowerCase("nb").indexOf(needle);
        const start = Math.max(0, index - 55);
        const end = Math.min(item.text.length, index + needle.length + 90);
        return { itemId: item.id, snippet: `${start ? "…" : ""}${item.text.slice(start, end)}${end < item.text.length ? "…" : ""}` };
      }) : [],
    }));
  }

  copyTimeline(source: string, target: string, items: TimelineItem[]) {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const turnIds = new Map<string, string>();
      const attachmentIds = new Map<string, string>();
      for (const original of items) {
        if (original.turnId && !turnIds.has(original.turnId)) turnIds.set(original.turnId, randomUUID());
        const item = { ...original, id: randomUUID(), threadId: target, turnId: original.turnId ? turnIds.get(original.turnId)! : null };
        if (item.type === "user" && item.attachmentIds?.length) {
          item.attachmentIds = this.attachments.forThread(source, item.attachmentIds).map(metadata => {
            const existing = attachmentIds.get(metadata.id);
            if (existing) return existing;
            const cloned = this.attachments.clone(metadata, target).id;
            attachmentIds.set(metadata.id, cloned);
            return cloned;
          });
        }
        if (item.type === "assistant" || item.type === "thinking") item.streaming = false;
        if (item.type === "tool" && item.status === "running") item.status = "error";
        if (item.type === "approval" && item.status === "pending") item.status = "cancelled";
        this.upsertTimelineItem(item);
      }
      this.db.exec("COMMIT");
    } catch (error) {
      this.db.exec("ROLLBACK");
      this.clearThreadFiles(target);
      throw error;
    }
  }

  truncateTimeline(threadId: string, itemId: string) {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const from = this.db.prepare("SELECT seq FROM timeline_items WHERE id = ? AND thread_id = ?").get(itemId, threadId) as { seq: number } | undefined;
      if (!from) throw new AppError(404, "timeline_item_not_found", "Fant ikke elementet i tidslinjen.");
      const turns = this.db.prepare(`SELECT DISTINCT turn_id AS id FROM timeline_items WHERE thread_id = ? AND seq >= ? AND turn_id IS NOT NULL`)
        .all(threadId, from.seq) as { id: string }[];
      this.db.prepare("DELETE FROM timeline_items WHERE thread_id = ? AND seq >= ?").run(threadId, from.seq);
      const receipts = this.db.prepare("DELETE FROM turn_receipts WHERE thread_id = ? AND turn_id = ?");
      const checkpoints = this.db.prepare("DELETE FROM turn_checkpoints WHERE thread_id = ? AND id = ? RETURNING checkpoint_json");
      const removed = [];
      for (const { id } of turns) {
        receipts.run(threadId, id);
        const row = checkpoints.get(threadId, id) as { checkpoint_json: string } | undefined;
        if (row) removed.push(JSON.parse(row.checkpoint_json) as StoredCheckpoint);
      }
      const thread = this.updateThread(threadId, { lastStatus: "idle", unread: false });
      this.db.exec("COMMIT");
      return { thread, removed };
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }

  listCheckpoints(threadId: string): StoredCheckpoint[] {
    const rows = this.db.prepare("SELECT checkpoint_json FROM turn_checkpoints WHERE thread_id = ? ORDER BY rowid DESC")
      .all(threadId) as { checkpoint_json: string }[];
    return rows.map(row => JSON.parse(row.checkpoint_json) as StoredCheckpoint);
  }

  getCheckpoint(threadId: string, id: string): StoredCheckpoint | undefined {
    const row = this.db.prepare("SELECT checkpoint_json FROM turn_checkpoints WHERE thread_id = ? AND id = ?").get(threadId, id) as
      { checkpoint_json: string } | undefined;
    return row && JSON.parse(row.checkpoint_json) as StoredCheckpoint;
  }

  hasLaterCheckpointInOtherThread(checkpoint: StoredCheckpoint) {
    return Boolean(this.db.prepare(`SELECT 1 FROM turn_checkpoints
      WHERE thread_id != ? AND json_extract(checkpoint_json, '$.cwd') = ?
      AND (json_extract(checkpoint_json, '$.createdAt'), rowid) > (?, (SELECT rowid FROM turn_checkpoints WHERE id = ?)) LIMIT 1`)
      .get(checkpoint.threadId, checkpoint.cwd, checkpoint.createdAt, checkpoint.id));
  }

  saveCheckpoint(checkpoint: StoredCheckpoint) {
    this.db.prepare(`INSERT INTO turn_checkpoints VALUES (?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET checkpoint_json = excluded.checkpoint_json`)
      .run(checkpoint.id, checkpoint.threadId, JSON.stringify(checkpoint));
  }

  htmlPreviewCounts(threadId: string, turnId: string | null) {
    return this.db.prepare(`SELECT count(*) AS thread, count(*) FILTER (WHERE turn_id IS ?) AS turn
      FROM timeline_items WHERE thread_id = ? AND json_extract(item_json, '$.type') = 'html_preview'`)
      .get(turnId, threadId) as { thread: number; turn: number };
  }

  getTimeline(threadId: string): TimelineItem[] {
    const rows = this.db.prepare("SELECT item_json FROM timeline_items WHERE thread_id = ? ORDER BY seq")
      .all(threadId) as { item_json: string }[];
    return rows.map(row => JSON.parse(row.item_json) as TimelineItem);
  }

  upsertTimelineItem(item: TimelineItem): TimelineItem {
    const result = this.db.prepare(`
      INSERT INTO timeline_items (id, thread_id, turn_id, seq, item_json, created_at)
      SELECT ?, ?, ?, COALESCE(MAX(seq), 0) + 1, ?, ? FROM timeline_items WHERE thread_id = ?
      ON CONFLICT(id) DO UPDATE SET turn_id = excluded.turn_id,
        item_json = excluded.item_json, created_at = excluded.created_at
      WHERE timeline_items.thread_id = excluded.thread_id
    `).run(item.id, item.threadId, item.turnId, JSON.stringify(item), item.createdAt, item.threadId);
    if (!result.changes) throw new Error("Tidslinjeelementet tilhører en annen tråd.");
    return item;
  }

  recordUsage(agentId: string, threadId: string, inputTokens: number, outputTokens: number, at = Date.now()): void {
    this.db.prepare(`
      INSERT INTO usage_events (id, agent_id, thread_id, input_tokens, output_tokens, created_at)
      VALUES (?, ?, ?, ?, ?, ?)
    `).run(randomUUID(), agentId, threadId, inputTokens, outputTokens, at);
  }

  getUsageSummary(asOf = Date.now()): UsageSummary {
    const rows = this.db.prepare(`
      WITH recent AS (
        SELECT *, created_at > ? AS in_five_hours FROM usage_events
        WHERE created_at > ? AND created_at <= ?
      )
      SELECT agent_id AS agentId,
        COALESCE(SUM(input_tokens) FILTER (WHERE in_five_hours), 0) AS shortInput,
        COALESCE(SUM(output_tokens) FILTER (WHERE in_five_hours), 0) AS shortOutput,
        COUNT(*) FILTER (WHERE in_five_hours) AS shortTurns,
        MIN(created_at) FILTER (WHERE in_five_hours) AS shortOldest,
        SUM(input_tokens) AS longInput, SUM(output_tokens) AS longOutput,
        COUNT(*) AS longTurns, MIN(created_at) AS longOldest
      FROM recent GROUP BY agent_id ORDER BY agent_id
    `).all(asOf - FIVE_HOURS, asOf - SEVEN_DAYS, asOf) as {
      agentId: string;
      shortInput: number; shortOutput: number; shortTurns: number; shortOldest: number | null;
      longInput: number; longOutput: number; longTurns: number; longOldest: number;
    }[];
    return {
      asOf,
      agents: rows.map(row => {
        const fiveHours: UsageWindow = {
          inputTokens: row.shortInput, outputTokens: row.shortOutput, turns: row.shortTurns,
          resetAt: row.shortOldest === null ? null : row.shortOldest + FIVE_HOURS,
        };
        const sevenDays: UsageWindow = {
          inputTokens: row.longInput, outputTokens: row.longOutput, turns: row.longTurns,
          resetAt: row.longOldest + SEVEN_DAYS,
        };
        return { agentId: row.agentId, fiveHours, sevenDays };
      }),
      windows: this.getUsageWindows(asOf),
    };
  }

  /** Per-agent totals for every rolling usage window, read from the same events as `agents`. */
  private getUsageWindows(asOf: number): Record<UsagePeriod, AgentUsageWindow[]> {
    const query = this.db.prepare(`
      SELECT agent_id AS agentId, SUM(input_tokens) AS inputTokens, SUM(output_tokens) AS outputTokens,
        COUNT(*) AS turns, MIN(created_at) AS oldest
      FROM usage_events WHERE created_at > ? AND created_at <= ?
      GROUP BY agent_id ORDER BY agent_id
    `);
    const windows = {} as Record<UsagePeriod, AgentUsageWindow[]>;
    for (const period of USAGE_PERIODS) {
      const length = USAGE_PERIOD_MS[period];
      const rows = query.all(asOf - length, asOf) as {
        agentId: string; inputTokens: number; outputTokens: number; turns: number; oldest: number;
      }[];
      windows[period] = rows.map(({ oldest, ...row }) => ({ ...row, resetAt: oldest + length }));
    }
    return windows;
  }

  getTurnReceipt(threadId: string, requestId: string): TurnReceipt | null {
    const row = this.db.prepare(`
      SELECT thread_id AS threadId, request_id AS requestId, turn_id AS turnId
      FROM turn_receipts WHERE thread_id = ? AND request_id = ?
    `).get(threadId, requestId) as TurnReceipt | undefined;
    return row ? { ...row } : null;
  }

  beginTurn(receipt: TurnReceipt, message: TimelineItem, patch: ThreadPatch): Thread {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      this.db.prepare("INSERT INTO turn_receipts (thread_id, request_id, turn_id, created_at) VALUES (?, ?, ?, ?)")
        .run(receipt.threadId, receipt.requestId, receipt.turnId, Date.now());
      this.upsertTimelineItem(message);
      const updated = this.updateThread(receipt.threadId, patch);
      if (!updated) throw new AppError(404, "thread_not_found", "Fant ikke tråden.");
      this.db.exec("COMMIT");
      return updated;
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }

  private update<Row>(table: "projects" | "threads", fields: string, id: string, values: Record<string, SQLInputValue | undefined>): Row | undefined {
    const entries = Object.entries(values).filter((entry): entry is [string, SQLInputValue] => entry[1] !== undefined);
    if (!entries.length) {
      return this.db.prepare(`SELECT ${fields} FROM ${table} WHERE id = ?`).get(id) as Row | undefined;
    }
    const assignments = entries.map(([column]) => `${column} = ?`).join(", ");
    return this.db.prepare(`
      UPDATE ${table} SET ${assignments}, updated_at = ? WHERE id = ? RETURNING ${fields}
    `).get(...entries.map(([, value]) => value), Date.now(), id) as Row | undefined;
  }
}
