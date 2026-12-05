import type { AppStoreLike } from "../store-types.ts";
import { AppError, getThread } from "../store-types.ts";
import type { Project } from "../../../shared/protocol.ts";

export function workspaceFor(store: Pick<AppStoreLike, "getThread">, project: Project, threadId: string | null) {
  if (threadId === null) return project.path;
  if (!threadId) throw new AppError(400, "invalid_thread_id", "Tråd-ID kan ikke være tom.");
  const thread = getThread(store, threadId);
  if (thread.projectId !== project.id) throw new AppError(404, "thread_not_found", "Fant ikke tråden i dette prosjektet.");
  return thread.worktreePath ?? project.path;
}
