import { randomUUID } from "node:crypto";
import { statSync } from "node:fs";
import { basename } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { SQLInputValue } from "node:sqlite";
import { DEFAULT_REASONING_EFFORT, REASONING_EFFORTS, USAGE_PERIOD_MS, USAGE_PERIODS } from "../../shared/protocol.ts";
import type {
  AppSettings, ReasoningEffort, CreateProject, CreateThread, LinkedReview, Project, Thread, TimelineItem,
  AgentUsageWindow, StorageStats, TurnReceipt, UpdateProject, UpdateThread, UsagePeriod, UsageSummary, UsageWindow,
} from "../../shared/protocol.ts";

export const DEFAULT_SETTINGS: AppSettings = {
  theme: "dark",
  composerStyle: "roomy",
  defaultAgentId: "demo",
  fallbackAgentId: null,
  favoriteModels: [],
  enabledAgents: ["demo"],
  autoEnabledAgents: [],
  customGitHosts: [],
  sidebarGroupByProject: false,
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
};

const FIVE_HOURS = 5 * 60 * 60 * 1000;
const SEVEN_DAYS = 7 * 24 * 60 * 60 * 1000;

const PROJECT_FIELDS = `
  id, name, path, color, pinned, archived, permission_mode AS permissionMode,
  default_agent_id AS defaultAgentId, default_model_id AS defaultModelId,
  fallback_agent_id AS fallbackAgentId, default_workspace_mode AS defaultWorkspaceMode,
  actions_json AS actions, created_at AS createdAt, updated_at AS updatedAt`;
const THREAD_FIELDS = `
  id, project_id AS projectId, title, agent_id AS agentId, model_id AS modelId,
  permission_mode AS permissionMode, plan_mode AS planMode, reasoning_effort AS reasoningEffort,
  worktree_path AS worktreePath,
  branch, pinned, archived, unread, snoozed_until AS snoozedUntil, running,
  awaiting_approval AS awaitingApproval, last_status AS lastStatus,
  linked_review_json AS linkedReview, parent_thread_id AS parentThreadId,
  created_at AS createdAt, updated_at AS updatedAt`;

type ProjectRow = Omit<Project, "pinned" | "archived" | "actions"> & {
  pinned: number;
  archived: number;
  actions: string;
};
type ThreadRow = Omit<Thread, "planMode" | "reasoningEffort" | "pinned" | "archived" | "unread" | "running" | "awaitingApproval" | "linkedReview" | "lastStatus"> & {
  reasoningEffort: string | null;
  planMode: number;
  pinned: number;
  archived: number;
  unread: number;
  running: number;
  awaitingApproval: number;
  linkedReview: string | null;
  lastStatus: Thread["lastStatus"] | null;
};
type NewThread = Omit<CreateThread, "branch"> & { id?: string; worktreePath?: string | null; branch?: string | null; agentId: string };
type ThreadPatch = UpdateThread & Partial<Pick<Thread,
  "running" | "awaitingApproval" | "lastStatus" | "linkedReview" | "worktreePath" | "branch"
>>;

function toProject(row: ProjectRow): Project {
  return { ...row, pinned: !!row.pinned, archived: !!row.archived, actions: JSON.parse(row.actions) as Project["actions"] };
}

function toThread(row: ThreadRow): Thread {
  const { lastStatus, reasoningEffort, ...fields } = row;
  return {
    ...fields,
    reasoningEffort: REASONING_EFFORTS.includes(reasoningEffort as ReasoningEffort)
      ? reasoningEffort as ReasoningEffort : DEFAULT_REASONING_EFFORT,
    planMode: !!fields.planMode,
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

  constructor(dbPath: string) {
    this.dbPath = dbPath;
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
    } catch (error) {
      this.db.close();
      throw error;
    }
  }

  close(): void {
    this.db.close();
  }

  getSettings(): AppSettings {
    const row = this.db.prepare("SELECT value FROM kv WHERE key = 'settings'").get() as { value: string } | undefined;
    const saved = row ? JSON.parse(row.value) as Partial<AppSettings> : {};
    return { ...structuredClone(DEFAULT_SETTINGS), ...saved };
  }

  patchSettings(patch: Partial<AppSettings>): AppSettings {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const settings = this.getSettings();
      for (const key of Object.keys(settings) as (keyof AppSettings)[]) {
        if (patch[key] !== undefined) Object.assign(settings, { [key]: patch[key] });
      }
      this.db.prepare(`
        INSERT INTO kv (key, value) VALUES ('settings', ?)
        ON CONFLICT(key) DO UPDATE SET value = excluded.value
      `).run(JSON.stringify(settings));
      this.db.exec("COMMIT");
      return settings;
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
      for (const id of deleted) {
        remove.run(id);
        clearReceipts.run(id);
      }
      this.db.exec("COMMIT");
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
      INSERT INTO projects (id, name, path, color, pinned, archived, permission_mode, default_agent_id,
        default_model_id, fallback_agent_id, default_workspace_mode, actions_json, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      RETURNING ${PROJECT_FIELDS}
    `).get(
      randomUUID(), input.name ?? (basename(input.path) || input.path), input.path, input.color ?? null,
      Number(input.pinned ?? false), Number(input.archived ?? false), input.permissionMode ?? this.getSettings().defaultPermissionMode ?? "ask",
      input.defaultAgentId ?? null, input.defaultModelId ?? null, input.fallbackAgentId ?? null,
      input.defaultWorkspaceMode ?? "local", JSON.stringify(input.actions ?? []), now, now,
    ) as ProjectRow;
    return toProject(row);
  }

  updateProject(id: string, patch: UpdateProject): Project | null {
    const row = this.update<ProjectRow>("projects", PROJECT_FIELDS, id, {
      name: patch.name,
      color: patch.color,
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
    return this.db.prepare("DELETE FROM projects WHERE id = ?").run(id).changes !== 0;
  }

  listThreads(projectId?: string): Thread[] {
    const rows = this.db.prepare(`
      SELECT ${THREAD_FIELDS} FROM threads
      ${projectId === undefined ? "" : "WHERE project_id = ?"}
      ORDER BY pinned DESC, updated_at DESC, rowid DESC
    `).all(...(projectId === undefined ? [] : [projectId])) as ThreadRow[];
    return rows.map(toThread);
  }

  getThread(id: string): Thread | null {
    const row = this.db.prepare(`SELECT ${THREAD_FIELDS} FROM threads WHERE id = ?`).get(id) as ThreadRow | undefined;
    return row ? toThread(row) : null;
  }

  createThread(input: NewThread): Thread {
    const now = Date.now();
    const row = this.db.prepare(`
      INSERT INTO threads (id, project_id, title, agent_id, model_id, permission_mode, plan_mode, reasoning_effort,
        worktree_path, branch, pinned, archived, unread, snoozed_until, parent_thread_id, created_at, updated_at)
      SELECT ?, id, ?, ?, ?, COALESCE(?, permission_mode), ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?
      FROM projects WHERE id = ?
      RETURNING ${THREAD_FIELDS}
    `).get(
      input.id ?? randomUUID(), input.title ?? "Ny tråd", input.agentId, input.modelId ?? null,
      input.permissionMode ?? null, Number(input.planMode ?? false),
      input.reasoningEffort ?? this.getSettings().defaultReasoningEffort ?? DEFAULT_REASONING_EFFORT, input.worktreePath ?? null,
      input.branch ?? null, Number(input.pinned ?? false), Number(input.archived ?? false),
      Number(input.unread ?? false), input.snoozedUntil ?? null, input.parentThreadId ?? null,
      now, now, input.projectId,
    ) as ThreadRow | undefined;
    if (!row) throw new Error("Fant ikke prosjektet.");
    return toThread(row);
  }

  updateThread(id: string, patch: ThreadPatch): Thread | null {
    const row = this.update<ThreadRow>("threads", THREAD_FIELDS, id, {
      title: patch.title,
      agent_id: patch.agentId,
      model_id: patch.modelId,
      permission_mode: patch.permissionMode,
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
    return this.db.prepare("DELETE FROM threads WHERE id = ?").run(id).changes !== 0;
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

  saveTurnReceipt(receipt: TurnReceipt): void {
    this.db.prepare(`
      INSERT INTO turn_receipts (thread_id, request_id, turn_id, created_at) VALUES (?, ?, ?, ?)
      ON CONFLICT(thread_id, request_id) DO NOTHING
    `).run(receipt.threadId, receipt.requestId, receipt.turnId, Date.now());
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
