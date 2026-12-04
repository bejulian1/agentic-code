import { spawn } from "node:child_process";
import { realpathSync, statSync } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import { constants } from "node:os";
import type { Project, ProjectAction, ProjectActionRunResult, UpdateProject, WsServerEvent } from "../../../shared/protocol.ts";
import type { AppStore } from "../db.ts";
import {
  GitConflictError, GitInputError, commitStaged, createGitWorktree, getGitDiff, getGitStatus, stageFiles, unstageFiles,
} from "../git.ts";
import { AppError } from "../store-types.ts";

interface ProjectsGitContext {
  projectBusy?: (projectId: string) => boolean;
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

function runProjectAction(action: ProjectAction, cwd: string): Promise<ProjectActionRunResult> {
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
  "name", "color", "pinned", "archived", "permissionMode", "defaultAgentId", "defaultModelId",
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

export async function handleProjectsAndGitRoute(ctx: ProjectsGitContext): Promise<boolean> {
  const { req, res, url, store, sendJson, sendError, broadcast } = ctx;
  const collection = url.pathname === "/api/projects" && (req.method === "GET" || req.method === "POST");
  const resource = /^\/api\/projects\/([^/]+)(?:\/git\/(status|diff|stage|commit|worktree)|\/actions\/([^/]+)\/run)?$/.exec(url.pathname);
  const rawActionId = resource?.[3];
  const operation = resource?.[2] ?? (rawActionId ? "run" : undefined);
  const method = operation === "status" || operation === "diff" ? "GET" : "POST";
  if (!collection && (!resource || (operation ? req.method !== method : req.method !== "PATCH" && req.method !== "DELETE"))) {
    return false;
  }

  const fail = (status: number, code: string, message: string) => {
    sendError(res, status, code, message);
    return true;
  };
  try {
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

    let cwd = project.path;
    const threadId = operation === "worktree" ? null : url.searchParams.get("threadId");
    if (threadId !== null) {
      if (!threadId) return fail(400, "invalid_thread_id", "Tråd-ID kan ikke være tom.");
      const thread = store.getThread(threadId);
      if (thread?.projectId !== projectId) return fail(404, "thread_not_found", "Fant ikke tråden i dette prosjektet.");
      cwd = thread.worktreePath ?? cwd;
    }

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
        sendJson(res, 200, await getGitDiff(cwd));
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
      case "worktree": {
        const { branch } = await body(ctx);
        if (!nonempty(branch)) throw new GitInputError("Oppgi et grennavn.");
        sendJson(res, 201, await createGitWorktree(cwd, branch));
        break;
      }
    }
    broadcast({ type: "git.changed", projectId, ...(threadId === null ? {} : { threadId }) });
    return true;
  } catch (error) {
    if (error instanceof InvalidProjectInput || error instanceof GitInputError) return fail(400, "invalid_input", error.message);
    if (error instanceof GitConflictError) return fail(409, "git_conflict", error.message);
    if (operation && operation !== "run" && typeof (error as { code?: unknown }).code === "number") {
      return fail(409, "git_failed", "Git kunne ikke fullføre handlingen i dette repoet.");
    }
    throw error;
  }
}
