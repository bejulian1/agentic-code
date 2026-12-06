import type {
  AppSettings, CreateThread, Project, Thread, TimelineItem, TurnReceipt, UpdateThread, UsageSummary,
} from "../../shared/protocol.ts";

export type ThreadPatch = UpdateThread & Partial<Pick<Thread, "queuedTurns" | "running" | "awaitingApproval" | "lastStatus" | "linkedReview" | "worktreePath" | "branch">>;

export type NewThread = Omit<CreateThread, "branch"> & {
  id?: string; agentId: string; worktreePath?: string | null; branch?: string | null;
  role?: Thread["role"]; isolation?: Thread["isolation"]; delegationRequestId?: string;
};

export interface AppStoreLike {
  getSettings(): AppSettings;
  patchSettings(patch: Partial<AppSettings>): AppSettings;
  listProjects(): Project[];
  getProject(id: string): Project | null | undefined;
  listThreads(projectId?: string): Thread[];
  getThread(id: string): Thread | null | undefined;
  createThread(input: NewThread): Thread;
  updateThread(id: string, patch: ThreadPatch): Thread | null | undefined;
  deleteThread(id: string): unknown;
  getTimeline(threadId: string): TimelineItem[];
  upsertTimelineItem(item: TimelineItem): unknown;
  recordUsage(agentId: string, threadId: string, inputTokens: number, outputTokens: number): unknown;
  getUsageSummary(): UsageSummary;
  getTurnReceipt(threadId: string, requestId: string): TurnReceipt | null | undefined;
  beginTurn(receipt: TurnReceipt, message: TimelineItem, patch: ThreadPatch): Thread;
}

export class AppError extends Error {
  readonly status: number;
  readonly code: string;

  constructor(status: number, code: string, message: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

export function asRecord(value: unknown): Record<string, unknown> | undefined {
  if (value !== null && typeof value === "object" && !Array.isArray(value)) return value as Record<string, unknown>;
}

export function getThread(store: Pick<AppStoreLike, "getThread">, id: string): Thread {
  const thread = store.getThread(id);
  if (!thread) throw new AppError(404, "thread_not_found", "Fant ikke tråden.");
  return thread;
}

export function getProject(store: Pick<AppStoreLike, "getProject">, id: string): Project {
  const project = store.getProject(id);
  if (!project) throw new AppError(404, "project_not_found", "Fant ikke prosjektet.");
  return project;
}
