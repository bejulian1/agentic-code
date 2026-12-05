import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { TurnCheckpoint } from "../../shared/protocol.ts";
import { canonicalGitRoot, git, gitIfExit, isWorkTree, readDiff } from "./git.ts";
import { AppError } from "./store-types.ts";

export type StoredCheckpoint = TurnCheckpoint & { cwd: string; beforeTree: string; indexTree: string; afterTree: string | null };

function ref(id: string, name: "before" | "index" | "after") {
  return `refs/agentic-code/checkpoints/${id}/${name}`;
}

async function withIndex<T>(run: (env: NodeJS.ProcessEnv) => Promise<T>) {
  const directory = await mkdtemp(join(tmpdir(), "agentic-code-checkpoint-"));
  try {
    return await run({ GIT_INDEX_FILE: join(directory, "index") });
  } finally {
    await rm(directory, { force: true, recursive: true });
  }
}

async function capture(cwd: string, env: NodeJS.ProcessEnv, indexTree: string) {
  await git(cwd, ["read-tree", indexTree], { env });
  await git(cwd, ["add", "-A", "--", "."], { env, timeout: 60_000 });
  return (await git(cwd, ["write-tree"], { env })).trim();
}

async function headOf(cwd: string) {
  return (await gitIfExit(cwd, ["rev-parse", "--verify", "--quiet", "HEAD"], 1))?.trim() ?? null;
}

export async function beginCheckpoint(path: string, threadId: string, turnId: string): Promise<StoredCheckpoint | undefined> {
  if (!await isWorkTree(path)) return;
  const cwd = await canonicalGitRoot(path);
  const head = await headOf(cwd);
  const indexTree = (await git(cwd, ["write-tree"])).trim();
  const beforeTree = await withIndex(env => capture(cwd, env, indexTree));
  await git(cwd, ["update-ref", ref(turnId, "before"), beforeTree]);
  try {
    await git(cwd, ["update-ref", ref(turnId, "index"), indexTree]);
  } catch (error) {
    await git(cwd, ["update-ref", "-d", ref(turnId, "before")]).catch(() => {});
    throw error;
  }
  return { id: turnId, threadId, turnId, cwd, head, indexTree, beforeTree, afterTree: null, createdAt: Date.now(),
    completedAt: null, changedFiles: [], insertions: 0, deletions: 0 };
}

export async function finishCheckpoint(checkpoint: StoredCheckpoint): Promise<StoredCheckpoint> {
  const { cwd, id, beforeTree } = checkpoint;
  const index = (await git(cwd, ["write-tree"])).trim();
  const afterTree = await withIndex(env => capture(cwd, env, index));
  const diff = await git(cwd, ["diff", "--numstat", "-z", "--no-renames", "--no-ext-diff", beforeTree, afterTree, "--"]);
  let insertions = 0;
  let deletions = 0;
  const changedFiles = diff.split("\0").filter(Boolean).map(entry => {
    const [, added, removed, path] = /^(\S+)\t(\S+)\t([\s\S]+)$/.exec(entry) ?? [];
    insertions += Number(added) || 0;
    deletions += Number(removed) || 0;
    return path;
  });
  await git(cwd, ["update-ref", ref(id, "after"), afterTree]);
  return { ...checkpoint, afterTree, completedAt: Date.now(), changedFiles, insertions, deletions };
}

export function publicCheckpoint(checkpoint: StoredCheckpoint): TurnCheckpoint {
  const { cwd: _cwd, beforeTree: _before, indexTree: _index, afterTree: _after, ...metadata } = checkpoint;
  return metadata;
}

export async function checkpointDiff(checkpoint: StoredCheckpoint) {
  return checkpoint.afterTree ? readDiff(checkpoint.cwd, [checkpoint.beforeTree, checkpoint.afterTree]) : "";
}

export async function restoreCheckpoint(path: string, checkpoint: StoredCheckpoint, latest: StoredCheckpoint) {
  const cwd = await canonicalGitRoot(path);
  if (cwd !== checkpoint.cwd || await headOf(cwd) !== checkpoint.head) {
    throw new AppError(409, "checkpoint_workspace_changed", "Arbeidstreet eller HEAD er endret siden sjekkpunktet ble tatt.");
  }
  const indexTree = (await git(cwd, ["write-tree"])).trim();
  await withIndex(async env => {
    const current = await capture(cwd, env, indexTree);
    if (current !== latest.afterTree && current !== checkpoint.beforeTree) {
      throw new AppError(409, "checkpoint_workspace_changed", "Arbeidstreet har endringer etter siste sjekkpunkt.");
    }
    // Keep a second index containing the live tree so Git handles both additions and removals.
    await git(cwd, ["read-tree", "--reset", "-u", checkpoint.beforeTree], { env });
    try {
      await git(cwd, ["read-tree", checkpoint.indexTree]);
    } catch (error) {
      await git(cwd, ["read-tree", "--reset", "-u", current], { env }).catch(() => {});
      throw error;
    }
  });
}

export async function releaseCheckpoint(checkpoint: StoredCheckpoint) {
  await Promise.allSettled((["before", "index", "after"] as const).map(name => git(checkpoint.cwd, ["update-ref", "-d", ref(checkpoint.id, name)])));
}
