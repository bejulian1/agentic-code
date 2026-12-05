import { copyFile, lstat, mkdtemp, rm, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, posix } from "node:path";
import type { TurnCheckpoint } from "../../shared/protocol.ts";
import { canonicalGitRoot, git, gitIfExit, isWorkTree, readDiff } from "./git.ts";
import { AppError } from "./store-types.ts";

export type StoredCheckpoint = TurnCheckpoint & { cwd: string; beforeTree: string; indexTree: string; afterTree: string | null; skippedUntracked?: string[] };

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

async function capture(cwd: string, env: NodeJS.ProcessEnv, previouslySkipped: readonly string[] = []) {
  const signal = AbortSignal.timeout(8_000);
  const options = { env, signal };
  const index = env.GIT_INDEX_FILE!;
  const liveIndex = (await git(cwd, ["rev-parse", "--path-format=absolute", "--git-path", "index"], { signal })).trimEnd();
  try {
    const info = await lstat(liveIndex);
    await copyFile(liveIndex, index);
    // Preserve Git's racy-timestamp check as well as the cached stat entries.
    await utimes(index, info.atime, Math.floor(info.mtimeMs / 1000));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    await git(cwd, ["read-tree", "--empty"], options);
  }
  const indexTree = (await git(cwd, ["write-tree"], options)).trim();
  await git(cwd, ["add", "-u", "--", "."], options);
  const paths = (await git(cwd, ["ls-files", "--others", "--exclude-standard", "-z"], options)).split("\0").filter(Boolean);
  const included: string[] = [];
  let bytes = 0;
  const skipped = new Set(previouslySkipped);
  for (let start = 0; start < paths.length; start += 64) {
    signal.throwIfAborted();
    const batch = paths.slice(start, start + 64).filter(path => !skipped.has(path));
    const stats = await Promise.all(batch.map(path => lstat(join(cwd, path))));
    for (const [i, info] of stats.entries()) {
      if ((!info.isFile() && !info.isSymbolicLink()) || info.size > 10 * 1024 ** 2 || bytes + info.size > 50 * 1024 ** 2) {
        skipped.add(batch[i]);
        continue;
      }
      bytes += info.size;
      included.push(batch[i]);
    }
  }
  if (included.length) {
    const file = join(dirname(index), "paths");
    await writeFile(file, included.join("\0") + "\0");
    await git(cwd, ["--literal-pathspecs", "add", "--pathspec-from-file=" + file, "--pathspec-file-nul"], options);
  }
  return { indexTree, skippedUntracked: [...skipped], tree: (await git(cwd, ["write-tree"], options)).trim() };
}

async function headOf(cwd: string) {
  return (await gitIfExit(cwd, ["rev-parse", "--verify", "--quiet", "HEAD"], 1))?.trim() ?? null;
}

export async function beginCheckpoint(path: string, threadId: string, turnId: string, onSkipped?: () => void): Promise<StoredCheckpoint | undefined> {
  if (!await isWorkTree(path)) return;
  const cwd = await canonicalGitRoot(path);
  const head = await headOf(cwd);
  const { indexTree, tree: beforeTree, skippedUntracked } = await withIndex(env => capture(cwd, env));
  if (skippedUntracked.length) onSkipped?.();
  await git(cwd, ["update-ref", ref(turnId, "before"), beforeTree]);
  try {
    await git(cwd, ["update-ref", ref(turnId, "index"), indexTree]);
  } catch (error) {
    await git(cwd, ["update-ref", "-d", ref(turnId, "before")]).catch(() => {});
    throw error;
  }
  return { id: turnId, threadId, turnId, cwd, head, indexTree, beforeTree, skippedUntracked, afterTree: null, createdAt: Date.now(),
    completedAt: null, changedFiles: [], insertions: 0, deletions: 0 };
}

export async function finishCheckpoint(checkpoint: StoredCheckpoint, onSkipped?: () => void): Promise<StoredCheckpoint> {
  const { cwd, id, beforeTree } = checkpoint;
  const { tree: afterTree, skippedUntracked } = await withIndex(env => capture(cwd, env, checkpoint.skippedUntracked));
  if (skippedUntracked.length) onSkipped?.();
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
  const { cwd: _cwd, beforeTree: _before, indexTree: _index, afterTree: _after, skippedUntracked: _skipped, ...metadata } = checkpoint;
  return metadata;
}

export async function checkpointDiff(checkpoint: StoredCheckpoint) {
  return checkpoint.afterTree ? readDiff(checkpoint.cwd, [checkpoint.beforeTree, checkpoint.afterTree]) : "";
}

function overlapsExcluded(changed: string[], skipped: string[]) {
  const containsAncestor = (paths: Set<string>, path: string) => {
    for (let part = path; part !== "."; part = posix.dirname(part)) {
      if (paths.has(part)) return true;
    }
    return false;
  };
  const changes = new Set(changed);
  const excluded = new Set(skipped.map(path => path.replace(/\/$/, "")));
  return changed.some(path => containsAncestor(excluded, path)) || [...excluded].some(path => containsAncestor(changes, path));
}

export async function restoreCheckpoint(path: string, checkpoint: StoredCheckpoint, latest: StoredCheckpoint) {
  const cwd = await canonicalGitRoot(path);
  if (cwd !== checkpoint.cwd || await headOf(cwd) !== checkpoint.head) {
    throw new AppError(409, "checkpoint_workspace_changed", "Arbeidstreet eller HEAD er endret siden sjekkpunktet ble tatt.");
  }
  const sparseFile = (await git(cwd, ["rev-parse", "--path-format=absolute", "--git-path", "info/sparse-checkout"])).trimEnd();
  const sparseConfig = (await gitIfExit(cwd, ["config", "--bool", "core.sparseCheckout"], 1))?.trim();
  const sparse = sparseConfig === "true" || (sparseConfig == null && await lstat(sparseFile).then(info => info.isFile(), () => false));
  await withIndex(async env => {
    const { tree: current, indexTree, skippedUntracked } = await capture(cwd, env, checkpoint.skippedUntracked);
    if (current !== latest.afterTree && current !== checkpoint.beforeTree) {
      throw new AppError(409, "checkpoint_workspace_changed", "Arbeidstreet har endringer etter siste sjekkpunkt.");
    }
    if (skippedUntracked.length && current !== checkpoint.beforeTree) {
      const changed = (await git(cwd, ["diff", "--name-only", "--no-renames", "-z", current, checkpoint.beforeTree])).split("\0").filter(Boolean);
      if (overlapsExcluded(changed, skippedUntracked)) {
        throw new AppError(409, "checkpoint_workspace_changed", "Gjenoppretting ville ha endret en fil som ble utelatt fra sjekkpunktet.");
      }
    }
    // Keep a second index containing the live tree so Git handles both additions and removals.
    await git(cwd, ["read-tree", "-m", "-u", current, checkpoint.beforeTree], { env });
    try {
      await git(cwd, ["read-tree", checkpoint.indexTree]);
      if (sparse) await git(cwd, ["sparse-checkout", "reapply"]);
    } catch (error) {
      await git(cwd, ["read-tree", "--reset", "-u", current], { env }).catch(() => {});
      await git(cwd, ["read-tree", indexTree]).catch(() => {});
      if (sparse) await git(cwd, ["sparse-checkout", "reapply"]).catch(() => {});
      throw error;
    }
  });
}

export async function releaseCheckpoint(checkpoint: StoredCheckpoint) {
  await Promise.allSettled((["before", "index", "after"] as const).map(name => git(checkpoint.cwd, ["update-ref", "-d", ref(checkpoint.id, name)])));
}
