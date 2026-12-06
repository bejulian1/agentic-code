import { spawn } from "node:child_process";
import { realpathSync, statSync } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import { resolve } from "node:path";
import { constants } from "node:os";
import type { Project, ProjectAction, ProjectActionRunResult, UpdateProject, WsServerEvent } from "../../../shared/protocol.ts";
import type { AppStore } from "../db.ts";
import {
  GitHubRepository, SidebarStats, GitConflictError, GitInputError, GitWorktreeDirtyError, githubRepoArgument, checkoutGitBranch, commitStaged, createGitWorktree, createPullRequest, discardGitChanges,
  getGitDiff, getGitStatus, gitLog, listGitBranches, listGitHubItems, removeGitWorktree, stageFiles, syncGit, unstageFiles,
} from "../git.ts";
import { workspaceFor } from "./workspace.ts";
import { AppError } from "../store-types.ts";
import { isValidProjectIcon } from "../../../shared/project-icon.ts";

interface ProjectsGitContext {
  projectBusy?: (projectId: string) => boolean;
  withIdleProject?: <T>(projectId: string, action: () => Promise<T>) => Promise<T>;
  onWorktreeRemoved?: (path: string) => Promise<void>;
  req: IncomingMessage;
  res: ServerResponse;
  url: URL;
  store: AppStore;
  readJson: (req: IncomingMessage) => unknown;
  sendJson: (res: ServerResponse, status: number, body: unknown) => void;
  sendError: (res: ServerResponse, status: number, code: string, message: string) => void;
  broadcast: (event: WsServerEvent) => void;
}

class InvalidProjectInput extends Error {}

const actionTimeoutMs = 30_000;
const actionOutputLimit = 64 * 1024;

export function runProjectAction(action: ProjectAction, cwd: string): Promise<ProjectActionRunResult> {
  const started = performance.now();
  const grouped = process.platform !== "win32";
  // Execute the saved command as a shell script, with no arguments from the request.
  const child = spawn(action.command, { cwd, shell: true, detached: grouped, stdio: ["ignore", "pipe", "pipe"], windowsHide: true });
  const stdout: Buffer[] = [];
  const stderr: Buffer[] = [];
  let captured = 0;
  const capture = (output: Buffer[], chunk: Buffer) => {
    const length = Math.min(chunk.length, actionOutputLimit - captured);
    if (length === 0) return;
    output.push(chunk.subarray(0, length));
    captured += length;
  };
  const decode = (output: Buffer, limit: number) => {
    const decoder = new TextDecoder("utf-8", { ignoreBOM: true });
    const text = decoder.decode(output, { stream: true });
    if (Buffer.byteLength(text) <= limit) return text;
    return new TextDecoder("utf-8", { ignoreBOM: true }).decode(Buffer.from(text).subarray(0, limit), { stream: true });
  };

  return new Promise((resolve, reject) => {
    const finish = (exitCode: number, timeoutMessage = "") => {
      clearTimeout(timer);
      child.off("close", onClose);
      const error = decode(Buffer.concat([Buffer.from(timeoutMessage), ...stderr]), actionOutputLimit);
      resolve({
        actionId: action.id, name: action.name, command: action.command, exitCode,
        stdout: decode(Buffer.concat(stdout), actionOutputLimit - Buffer.byteLength(error)),
        stderr: error, durationMs: Math.round(performance.now() - started),
      });
    };
    const onClose = (code: number | null, signal: NodeJS.Signals | null) =>
      finish(code ?? (signal ? 128 + constants.signals[signal] : 1));
    const timer = setTimeout(() => {
      if (child.pid) {
        try {
          if (grouped) process.kill(-child.pid, "SIGKILL");
          else child.kill("SIGKILL");
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== "ESRCH") child.kill("SIGKILL");
        }
      }
      child.stdout.destroy();
      child.stderr.destroy();
      finish(124, "Prosjekthandlingen ble stoppet etter 30 sekunder.\n");
    }, actionTimeoutMs);
    child.stdout.on("data", (chunk: Buffer) => capture(stdout, chunk));
    child.stderr.on("data", (chunk: Buffer) => capture(stderr, chunk));
    child.once("error", (error) => {
      clearTimeout(timer);
      reject(error);
    });
    child.once("close", onClose);
  });
}

const projectFields = new Set([
  "name", "color", "icon", "pinned", "archived", "permissionMode", "defaultAgentId", "defaultModelId",
  "fallbackAgentId", "defaultWorkspaceMode", "actions",
]);

function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new InvalidProjectInput("Forventet et JSON-objekt.");
  }
  return value as Record<string, unknown>;
}

function nonempty(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0 && !value.includes("\0");
}

function projectAction(value: unknown): ProjectAction {
  const { id, name, command, shortcut } = object(value);
  if (!nonempty(id) || !nonempty(name) || !nonempty(command) || (shortcut !== undefined && typeof shortcut !== "string")) {
    throw new InvalidProjectInput("Hver prosjekthandling må ha ID, navn og kommando. En hurtigtast er valgfri.");
  }
  return { id, name, command, ...(shortcut === undefined ? {} : { shortcut }) };
}

function projectPatch(fields: Record<string, unknown>): UpdateProject {
  if (Object.keys(fields).some(key => !projectFields.has(key))) {
    throw new InvalidProjectInput("Ukjent prosjektfelt.");
  }
  if (fields.name !== undefined && !nonempty(fields.name)) {
    throw new InvalidProjectInput("Prosjektnavnet kan ikke være tomt.");
  }
  for (const key of ["color", "defaultAgentId", "defaultModelId", "fallbackAgentId"]) {
    const value = fields[key];
    if (value !== undefined && value !== null && (typeof value !== "string" || value.includes("\0"))) {
      throw new InvalidProjectInput(`${key} må være tekst eller null.`);
    }
  }
  // Stack IDs, `lucide:<name>`, `emoji:<emoji>` or `mono` (shared/project-icon.ts); the column stays plain text.
  if (fields.icon !== undefined && !isValidProjectIcon(fields.icon)) {
    throw new InvalidProjectInput("Ugyldig prosjektikon.");
  }
  for (const key of ["pinned", "archived"]) {
    if (fields[key] !== undefined && typeof fields[key] !== "boolean") {
      throw new InvalidProjectInput(`${key} må være true eller false.`);
    }
  }
  const { permissionMode, defaultWorkspaceMode, actions } = fields;
  if (permissionMode !== undefined && permissionMode !== "ask" && permissionMode !== "auto" && permissionMode !== "full") {
    throw new InvalidProjectInput("Ugyldig tilgangsmodus for prosjektet.");
  }
  if (defaultWorkspaceMode !== undefined && defaultWorkspaceMode !== "local" && defaultWorkspaceMode !== "worktree") {
    throw new InvalidProjectInput("Ugyldig standardmodus for arbeidsområdet.");
  }
  if (actions !== undefined && !Array.isArray(actions)) {
    throw new InvalidProjectInput("Prosjekthandlinger må sendes som en liste.");
  }
  return {
    ...fields,
    ...(typeof fields.name === "string" ? { name: fields.name.trim() } : {}),
    ...(actions === undefined ? {} : { actions: actions.map(projectAction) }),
  } as UpdateProject;
}

function directory(value: unknown): string {
  if (!nonempty(value)) throw new InvalidProjectInput("Oppgi en sti til prosjektmappen.");
  try {
    if (statSync(value).isDirectory()) return realpathSync(value);
  } catch (error) {
    if (!["ENOENT", "ENOTDIR", "EACCES", "EPERM", "ELOOP", "ENAMETOOLONG"].includes((error as NodeJS.ErrnoException).code ?? "")) {
      throw error;
    }
  }
  throw new InvalidProjectInput("Stien må peke til en tilgjengelig mappe.");
}

async function body(ctx: ProjectsGitContext): Promise<Record<string, unknown>> {
  try {
    return object(await ctx.readJson(ctx.req));
  } catch (error) {
    if (error instanceof SyntaxError) throw new InvalidProjectInput("Ugyldig JSON i forespørselen.");
    throw error;
  }
}

const sidebarStats = new SidebarStats();

export async function handleProjectsAndGitRoute(ctx: ProjectsGitContext): Promise<boolean> {
  const { req, res, url, store, sendJson, sendError, broadcast } = ctx;
  if (url.pathname === "/api/projects/diff-stats" && req.method === "GET") {
    sendJson(res, 200, await sidebarStats.batch(store.workspacePaths()));
    return true;
  }
  const detail = /^\/api\/projects\/([^/]+)\/git\/(prs|issues)\/([^/]+)(?:\/(merge|checks\/rerun))?$/.exec(url.pathname);
  const collection = url.pathname === "/api/projects" && (req.method === "GET" || req.method === "POST");
  const resource = /^\/api\/projects\/([^/]+)(?:\/git\/(status|diff|stage|commit|worktree|branches|checkout|discard|sync|log|prs|issues|pr)|\/actions\/([^/]+)\/run)?$/.exec(url.pathname);
  const rawActionId = resource?.[3];
  const operation = resource?.[2] ?? (rawActionId ? "run" : undefined);
  const method = ["status", "diff", "branches", "log", "prs", "issues"].includes(operation ?? "") ? "GET" : "POST";
  const removingWorktree = operation === "worktree" && req.method === "DELETE";
  if (!detail && !collection && (!resource || (operation ? req.method !== method && !removingWorktree : req.method !== "PATCH" && req.method !== "DELETE"))) {
    return false;
  }

  const fail = (status: number, code: string, message: string) => {
    sendError(res, status, code, message);
    return true;
  };
  try {
    if (detail) {
      const [, rawProject, kind, number, action] = detail;
      if (req.method !== (action ? "POST" : "GET") || (action && kind !== "prs")) return false;
      if (!/^[1-9]\d{0,9}$/.test(number)) throw new GitInputError("Ugyldig GitHub-nummer.");
      const project = store.getProject(decodeURIComponent(rawProject));
      if (!project) return fail(404, "project_not_found", "Fant ikke prosjektet.");
      const cwd = workspaceFor(store, project, url.searchParams.get("threadId"));
      const settings = store.getSettings();
      const { gitHost } = await getGitStatus(cwd, settings.customGitHosts);
      if (!gitHost) throw new GitInputError("Arbeidsområdet krever et GitHub-repo.");
      const host = new URL(gitHost.remoteWebUrl).hostname;
      const repo = new GitHubRepository(cwd, gitHost, store.secrets.get(`git.${host}.token`));
      if (!action) sendJson(res, 200, await repo.detail(kind === "prs" ? "pr" : "issue", number));
      else if (action === "checks/rerun") sendJson(res, 200, await repo.rerun(number));
      else {
        const hasBody = req.headers["transfer-encoding"] || Number(req.headers["content-length"]) > 0;
        const { method = settings.mergeMethod ?? "merge", deleteBranch = false, headRefOid, expectedHeadOid = headRefOid } = hasBody ? await body(ctx) : {};
        if ((method !== "merge" && method !== "squash" && method !== "rebase") || typeof deleteBranch !== "boolean") {
          throw new GitInputError("Ugyldige valg for fletting.");
        }
        if (typeof expectedHeadOid !== "string" || !/^[a-f0-9]{40}$/i.test(expectedHeadOid)) throw new GitInputError("Oppgi gjennomgått commit-ID.");
        const merge = () => repo.merge(number, method, deleteBranch, expectedHeadOid, { stripAgentCredits: settings.stripAgentCredits === true });
        const result = await (deleteBranch && ctx.withIdleProject ? ctx.withIdleProject(project.id, merge) : merge());
        if (result.merged && settings.autoSettleOnMerge) {
          for (const thread of store.listThreads(project.id)) {
            if (thread.running || thread.awaitingApproval || thread.pinned) continue;
            const review = thread.linkedReview;
            if (review?.number === result.number && review.instance === gitHost.instance && review.repo.toLowerCase() === gitHost.repo.toLowerCase()) {
              const updated = store.updateThread(thread.id, { archived: true });
              if (updated) broadcast({ type: "thread.updated", thread: updated });
            }
          }
        }
        sendJson(res, result.merged ? 200 : 202, result);
        broadcast({ type: "git.changed", projectId: project.id });
      }
      return true;
    }
    if (collection) {
      if (req.method === "GET") {
        sendJson(res, 200, store.listProjects());
      } else {
        const { path, ...fields } = await body(ctx);
        const patch = projectPatch(fields);
        const root = directory(path);
        if (store.getProjectByPath(root)) return fail(409, "project_exists", "Et prosjekt bruker allerede denne mappen.");
        let project: Project;
        try {
          project = store.createProject({ ...patch, path: root });
        } catch (error) {
          // SQLITE_CONSTRAINT_UNIQUE also covers duplicate creates from another connection.
          if ((error as { errcode?: number }).errcode !== 2067) throw error;
          return fail(409, "project_exists", "Et prosjekt bruker allerede denne mappen.");
        }
        sendJson(res, 201, project);
        broadcast({ type: "project.updated", project });
      }
      return true;
    }

    let projectId: string;
    let actionId: string | undefined;
    try {
      projectId = decodeURIComponent(resource![1]);
      if (rawActionId) actionId = decodeURIComponent(rawActionId);
    } catch {
      return fail(400, "invalid_path", "Ugyldig sti i forespørselen.");
    }
    const project = store.getProject(projectId);
    if (!project) return fail(404, "project_not_found", "Fant ikke prosjektet.");

    if (!operation) {
      if (req.method === "DELETE") {
        if (ctx.projectBusy?.(projectId)) return fail(409, "project_busy", "Vent til arbeidet i prosjektet er ferdig.");
        if (!store.deleteProject(projectId)) return fail(404, "project_not_found", "Fant ikke prosjektet.");
        res.writeHead(204).end();
        broadcast({ type: "project.deleted", projectId });
      } else {
        const updated = store.updateProject(projectId, projectPatch(await body(ctx)));
        if (!updated) return fail(404, "project_not_found", "Fant ikke prosjektet.");
        sendJson(res, 200, updated);
        broadcast({ type: "project.updated", project: updated });
      }
      return true;
    }

    const threadId = url.searchParams.get("threadId");
    const cwd = workspaceFor(store, project, threadId);
    const idle = <T>(action: () => Promise<T>) => ctx.withIdleProject ? ctx.withIdleProject(projectId, action) : action();

    switch (operation) {
      case "run": {
        const action = project.actions.find(({ id }) => id === actionId);
        if (!action) return fail(404, "action_not_found", "Fant ikke prosjekthandlingen.");
        const result = await runProjectAction(action, cwd).catch(() => {
          throw new AppError(500, "action_start_failed", "Kunne ikke starte prosjekthandlingen.");
        });
        sendJson(res, 200, result);
        break;
      }
      case "status":
        sendJson(res, 200, await getGitStatus(cwd, store.getSettings().customGitHosts));
        return true;
      case "diff":
        sendJson(res, 200, await getGitDiff(cwd, { ignoreWhitespace: url.searchParams.get("ignoreWhitespace") === "1" }));
        return true;
      case "stage": {
        const { paths, action = "stage" } = await body(ctx);
        if ((action !== "stage" && action !== "unstage") ||
            (paths !== "all" && (!Array.isArray(paths) || !paths.every(path => typeof path === "string")))) {
          throw new GitInputError('Oppgi Git-stier som en liste med tekstverdier eller "all", og velg "stage" eller "unstage".');
        }
        await (action === "stage" ? stageFiles : unstageFiles)(cwd, paths as string[] | "all");
        res.writeHead(204).end();
        break;
      }
      case "commit": {
        const { message } = await body(ctx);
        if (!nonempty(message)) throw new GitInputError("Oppgi en commit-melding.");
        sendJson(res, 201, await commitStaged(cwd, message));
        break;
      }
      case "branches":
        sendJson(res, 200, await listGitBranches(cwd));
        return true;
      case "log": {
        const limit = Number(url.searchParams.get("limit") ?? 30);
        if (!Number.isInteger(limit) || limit < 1 || limit > 200) throw new GitInputError("Oppgi mellom 1 og 200 committer.");
        sendJson(res, 200, await gitLog(cwd, limit));
        return true;
      }
      case "checkout": {
        const { branch, create = false, startPoint } = await body(ctx);
        if (!nonempty(branch) || typeof create !== "boolean" || (startPoint !== undefined && !nonempty(startPoint))) {
          throw new GitInputError("Oppgi et grennavn og eventuelt et startpunkt.");
        }
        await idle(async () => {
          await checkoutGitBranch(cwd, branch, create, startPoint);
          for (const thread of store.listThreads(projectId).filter(thread => thread.worktreePath === cwd)) {
            const updated = store.updateThread(thread.id, { branch });
            if (updated) broadcast({ type: "thread.updated", thread: updated });
          }
        });
        res.writeHead(204).end();
        break;
      }
      case "discard": {
        const { paths, untracked = false } = await body(ctx);
        if (!Array.isArray(paths) || paths.length > 512 || !paths.every(path => nonempty(path) && path.length <= 4_096) ||
            typeof untracked !== "boolean") throw new GitInputError("Oppgi Git-stier som en liste med tekstverdier.");
        await idle(() => discardGitChanges(cwd, paths, untracked));
        res.writeHead(204).end();
        break;
      }
      case "sync": {
        const { action, setUpstream = false } = await body(ctx);
        if ((action !== "fetch" && action !== "pull" && action !== "push") || typeof setUpstream !== "boolean" ||
            (setUpstream && action !== "push")) throw new GitInputError("Velg fetch, pull eller push. Bare push kan sette opp en sporingsgren.");
        await (action === "pull" ? idle(() => syncGit(cwd, action)) : syncGit(cwd, action, setUpstream));
        res.writeHead(204).end();
        break;
      }
      case "prs":
      case "issues": {
        const status = await getGitStatus(cwd, store.getSettings().customGitHosts);
        const host = status.gitHost;
        const repo = host?.repo ?? null;
        if (!status.isRepo) {
          sendJson(res, 200, { available: false, reason: "not_repo", message: "Arbeidsområdet har ikke et Git-repo.", repo, items: [] });
        } else if (host?.hostId !== "github" && host?.hostId !== "github-enterprise") {
          sendJson(res, 200, { available: false, reason: "not_github", message: "Repoet ligger ikke på GitHub.", repo, items: [] });
        } else {
          const hostname = new URL(host.remoteWebUrl).hostname;
          const token = store.secrets.get(`git.${hostname}.token`);
          sendJson(res, 200, { ...await listGitHubItems(cwd, operation, token, host.hostId === "github-enterprise", "gh",
            githubRepoArgument(host.remoteWebUrl, host.repo)), repo });
        }
        return true;
      }
      case "pr": {
        const { title, body: description, base, draft } = await body(ctx);
        if (!nonempty(title) || title.length > 512 || (description !== undefined && (typeof description !== "string" ||
            description.length > 64_000 || description.includes("\0"))) || (base !== undefined && !nonempty(base)) ||
            (draft !== undefined && typeof draft !== "boolean")) throw new GitInputError("Oppgi en tittel og gyldige valg for pull requesten.");
        const { gitHost } = await getGitStatus(cwd, store.getSettings().customGitHosts);
        const host = gitHost && new URL(gitHost.remoteWebUrl).hostname;
        const token = host && (gitHost?.hostId === "github" || gitHost?.hostId === "github-enterprise")
          ? store.secrets.get(`git.${host}.token`) : undefined;
        const result = await createPullRequest(cwd, { title, body: description, base, draft }, token, gitHost?.hostId === "github-enterprise");
        if (!result) return fail(501, "gh_unavailable", "Installer GitHub CLI (gh) for å opprette en pull request.");
        sendJson(res, 201, result);
        return true;
      }
      case "worktree": {
        if (removingWorktree) {
          const { path, force = false } = await body(ctx);
          if (!nonempty(path) || typeof force !== "boolean") throw new GitInputError("Oppgi stien til arbeidstreet.");
          await idle(async () => {
            const destination = resolve(path);
            const attached = store.listThreads(projectId).filter(thread => thread.worktreePath === destination);
            await removeGitWorktree(cwd, path, force, attached.length > 0);
            await ctx.onWorktreeRemoved?.(destination);
            for (const thread of attached) {
              const updated = store.updateThread(thread.id, { worktreePath: null, branch: null });
              if (updated) broadcast({ type: "thread.updated", thread: updated });
            }
          });
          res.writeHead(204).end();
        } else {
          const { branch } = await body(ctx);
          if (!nonempty(branch)) throw new GitInputError("Oppgi et grennavn.");
          const settings = store.getSettings();
          sendJson(res, 201, await createGitWorktree(cwd, branch, undefined, {
            location: settings.worktreeLocation, startFromRemote: settings.worktreeStartFromRemote ?? true,
          }));
        }
        break;
      }
    }
    broadcast({ type: "git.changed", projectId, ...(threadId === null ? {} : { threadId }) });
    return true;
  } catch (error) {
    if (error instanceof InvalidProjectInput || error instanceof GitInputError) return fail(400, "invalid_input", error.message);
    if (error instanceof GitWorktreeDirtyError) return fail(409, "worktree_dirty", error.message);
    if (error instanceof GitConflictError) return fail(409, "git_conflict", error.message);
    if (operation && operation !== "run" && typeof (error as { code?: unknown }).code === "number") {
      return fail(409, "git_failed", "Git kunne ikke fullføre handlingen i dette repoet.");
    }
    throw error;
  }
}
