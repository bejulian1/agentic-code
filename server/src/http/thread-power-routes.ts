import type { Project, Thread, WsServerEvent } from "../../../shared/protocol.ts";
import { readUpload } from "../attachments.ts";
import { checkpointDiff, publicCheckpoint, releaseCheckpoint, restoreCheckpoint } from "../checkpoints.ts";
import { removeGitWorktree } from "../git.ts";
import type { Subagents } from "../subagents.ts";
import type { TurnRunner } from "../runner.ts";
import { AppError, getProject, getThread, type NewThread } from "../store-types.ts";
import type { PlatformContext } from "./platform-routes.ts";
import { fields, invalid, string } from "./settings-patch.ts";

interface Context extends PlatformContext {
  runner: TurnRunner;
  subagents: Subagents;
  createThread: (input: NewThread, project: Project, base?: string) => Promise<Thread>;
  broadcastThread: (id: string, event: WsServerEvent) => void;
}

export async function handleThreadPowerRoute(ctx: Context): Promise<boolean> {
  const { req, res, url, store, runner, broadcast } = ctx;
  const path = url.pathname;
  const response = (value: unknown, status = 200) => ctx.sendJson(res, status, value);
  const body = () => ctx.readJson(req);
  if (path === "/api/threads/search" && req.method === "GET") {
    const query = url.searchParams.get("q")?.trim() ?? "";
    const projectId = url.searchParams.get("projectId");
    const archived = url.searchParams.get("archived");
    const tag = url.searchParams.get("tag");
    if (query.length > 256 || (tag && tag.length > 128)) invalid("Søket etter tråder er for langt.");
    if (archived !== null && archived !== "true" && archived !== "false") invalid("Velg om søket skal vise arkiverte tråder.");
    if (projectId !== null) getProject(store, projectId);
    response(store.searchThreads(query, { projectId: projectId ?? undefined, archived: archived === null ? undefined : archived === "true", tag: tag ?? undefined }));
    return true;
  }

  const delegation = /^\/api\/threads\/([^/]+)\/(children|details|delegate)$/.exec(path);
  if (delegation) {
    const id = decodeURIComponent(delegation[1]);
    const operation = delegation[2];
    if (operation === "delegate" && req.method === "POST") response(await ctx.subagents.delegate(id, await body()), 201);
    else if (operation === "children" && req.method === "GET") response(ctx.subagents.children(id));
    else if (operation === "details" && req.method === "GET") response(ctx.subagents.details(id));
    else return false;
    return true;
  }

  const download = /^\/api\/attachments\/([^/]+)$/.exec(path);
  if (download && req.method === "GET") {
    const attachment = store.attachments.get(decodeURIComponent(download[1]));
    const data = await store.attachments.read(attachment);
    const filename = encodeURIComponent(Buffer.from(attachment.name).toString("utf8")).replace(/['()*]/g, char => "%" + char.charCodeAt(0).toString(16));
    res.writeHead(200, {
      "Content-Type": attachment.mimeType,
      "Content-Length": data.length,
      "Content-Disposition": `attachment; filename*=UTF-8''${filename}`,
      "Content-Security-Policy": "default-src 'none'; sandbox",
      "X-Content-Type-Options": "nosniff",
      "Cache-Control": "no-store",
    }).end(data);
    return true;
  }

  const resource = /^\/api\/threads\/([^/]+)\/(fork|rewind|checkpoints(?:\/([^/]+)\/diff)?|attachments)$/.exec(path);
  if (!resource) return false;
  const [, rawId, operation, checkpointId] = resource;
  if (req.method !== (operation.startsWith("checkpoints") ? "GET" : "POST")) return false;
  const id = decodeURIComponent(rawId);
  const original = getThread(store, id);
  if (operation === "attachments") {
    const upload = await readUpload(req);
    getThread(store, id);
    response(store.attachments.save(id, upload), 201);
  } else if (operation === "checkpoints") {
    response(store.listCheckpoints(id).map(publicCheckpoint));
  } else if (checkpointId) {
    const checkpoint = store.getCheckpoint(id, decodeURIComponent(checkpointId));
    if (!checkpoint) throw new AppError(404, "checkpoint_not_found", "Fant ikke sjekkpunktet.");
    response({ diff: await checkpointDiff(checkpoint), checkpoint: publicCheckpoint(checkpoint) });
  } else if (operation === "fork") {
    const { title, workspaceMode, upToItemId } = fields(await body(), new Set(["title", "workspaceMode", "upToItemId"]));
    if (workspaceMode !== undefined && workspaceMode !== "local" && workspaceMode !== "worktree") invalid("Ugyldig modus for arbeidsområdet.");
    const project = getProject(store, original.projectId);
    const timeline = store.getTimeline(id);
    const last = upToItemId === undefined ? timeline.length - 1 : timeline.findIndex(item =>
      item.id === upToItemId);
    if (upToItemId !== undefined && last < 0) throw new AppError(404, "timeline_item_not_found", "Fant ikke elementet i tidslinjen.");
    const fork = await ctx.createThread({
      title: title === undefined ? original.title : string(title, "trådtittel", 512).trim(),
      workspaceMode: workspaceMode ?? (original.worktreePath ? "worktree" : "local"),
      projectId: project.id, parentThreadId: id, agentId: original.agentId, modelId: original.modelId,
      goalMode: original.goalMode, goalSummary: original.goalSummary,
      permissionMode: original.permissionMode, reasoningEffort: original.reasoningEffort, planMode: original.planMode, tags: original.tags,
    }, project, original.worktreePath ?? undefined);
    try {
      getThread(store, id);
      store.copyTimeline(id, fork.id, timeline.slice(0, last + 1));
    } catch (error) {
      store.deleteThread(fork.id);
      if (fork.worktreePath) await removeGitWorktree(project.path, fork.worktreePath, true).catch(() => {});
      throw error;
    }
    broadcast({ type: "thread.updated", thread: fork });
    response(fork, 201);
  } else if (operation === "rewind") {
    const { itemId: rawItemId, restoreCheckpoint: restore = false } = fields(await body(), new Set(["itemId", "restoreCheckpoint"]));
    const itemId = string(rawItemId, "tidslinje-ID");
    if (typeof restore !== "boolean") invalid("Velg om sjekkpunktet skal gjenopprettes.");
    if (runner.isRunning(id)) throw new AppError(409, "turn_running", "Stopp den aktive turen før du spoler tilbake.");
    const rewind = async () => {
      if (restore) {
        const thread = getThread(store, id);
        const item = store.getTimeline(id).find(entry => entry.id === itemId);
        if (!item) throw new AppError(404, "timeline_item_not_found", "Fant ikke elementet i tidslinjen.");
        const checkpoints = store.listCheckpoints(id);
        const checkpoint = checkpoints.find(entry => entry.turnId === item.turnId);
        const latest = checkpoints.find(entry => entry.afterTree && entry.cwd === checkpoint?.cwd);
        if (!checkpoint || !latest) throw new AppError(409, "checkpoint_unavailable", "Det finnes ikke et Git-sjekkpunkt for dette elementet.");
        if (store.hasLaterCheckpointInOtherThread(checkpoint)) {
          throw new AppError(409, "checkpoint_overlap", "En annen tråd har brukt det samme arbeidstreet etter sjekkpunktet. Du kan spole tilbake samtalen uten å gjenopprette filene.");
        }
        await restoreCheckpoint(thread.worktreePath ?? getProject(store, thread.projectId).path, checkpoint, latest);
      } else if (runner.isProjectLocked(original.projectId)) {
        throw new AppError(409, "workspace_busy", "Arbeidsområdet oppdateres.");
      }
      const { thread, removed } = store.truncateTimeline(id, itemId);
      for (const checkpoint of removed) void releaseCheckpoint(checkpoint);
      if (thread) broadcast({ type: "thread.updated", thread });
      ctx.broadcastThread(id, { type: "timeline.snapshot", threadId: id, items: store.getTimeline(id) });
      if (restore) broadcast({ type: "git.changed", projectId: original.projectId, threadId: id });
      response({ thread, restoredCheckpoint: restore });
    };
    if (restore) await runner.withIdleProject(original.projectId, rewind);
    else await rewind();
  }
  return true;
}
