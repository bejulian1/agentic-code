import { sep } from "node:path";
import type { AppSettings, Thread, WsServerEvent } from "../../shared/protocol.ts";
import { sweepMcpDirectories } from "./agents/native-cli.ts";
import type { AppStore } from "./db.ts";
import { defaultBranch, getGitStatus, GitHubRepository, git, gitIfExit, removeGitWorktree } from "./git.ts";
import { sweepTombstones } from "./http/provider-instances.ts";
import type { TurnRunner } from "./runner.ts";
import type { Terminals } from "./terminal.ts";

async function eligible(thread: Thread, path: string, settings: AppSettings, store: AppStore, now: number) {
  if (thread.pinned || thread.running || thread.awaitingApproval || thread.queuedTurns?.length ||
      (thread.snoozedUntil ?? 0) > now) return false;
  const age = (now - thread.updatedAt) / 86_400_000;
  if ((settings.worktreeCleanupInactiveDays != null && age >= settings.worktreeCleanupInactiveDays) ||
      (thread.archived && settings.worktreeCleanupSettledDays != null && age >= settings.worktreeCleanupSettledDays)) return true;
  if (!settings.worktreeCleanupUnchanged && !(settings.worktreeCleanupMerged && thread.linkedReview)) return false;
  const branch = await defaultBranch(path);
  if (!branch) return false;
  const remote = "refs/remotes/origin/" + branch;
  const base = await gitIfExit(path, ["show-ref", "--verify", "--quiet", remote], 1) !== null ? remote : "refs/heads/" + branch;
  if (await gitIfExit(path, ["merge-base", "--is-ancestor", "HEAD", base], 1) === null) return false;
  if (settings.worktreeCleanupUnchanged) return true;
  const review = thread.linkedReview;
  const { gitHost } = await getGitStatus(path, settings.customGitHosts);
  if (!gitHost || !review || review.instance !== gitHost.instance || review.repo.toLowerCase() !== gitHost.repo.toLowerCase()) return false;
  const token = store.secrets.get(`git.${new URL(gitHost.remoteWebUrl).hostname}.token`);
  return new GitHubRepository(path, gitHost, token).isMerged(String(review.number));
}

export async function cleanWorktree(path: string, keep: AppSettings["worktreeKeepLocalChanges"]) {
  // Require a named branch so the commits remain reachable after removal.
  if (!await gitIfExit(path, ["symbolic-ref", "--quiet", "HEAD"], 1)) return false;
  const status = ["status", "--porcelain=v1", "-z", "--untracked-files=all", "--ignore-submodules=none"];
  if (keep === "all") status.push("--ignored");
  return (await git(path, status)) === "";
}

export async function cleanupWorkspaces(store: AppStore, runner: TurnRunner, terminals: Terminals,
  creating: ReadonlyMap<string, number>, broadcast: (event: WsServerEvent) => void) {
  const sweep = sweepTombstones(store);
  const removed = [...sweep.removed, ...sweepMcpDirectories()];
  const kept = sweep.kept;
  const settings = store.getSettings();
  const threads = store.listThreads();
  const projects = store.listProjects();
  const visited = new Set<string>();
  for (const thread of threads) {
    const path = thread.worktreePath;
    if (!path || visited.has(path)) continue;
    visited.add(path);
    const project = projects.find(item => item.id === thread.projectId);
    const inside = (other: string) => other === path || other.startsWith(path + sep);
    if (!project || creating.has(project.id) || projects.some(item => inside(item.path)) ||
        threads.some(other => other.id !== thread.id && other.worktreePath && inside(other.worktreePath))) {
      kept.push(path);
      continue;
    }
    try {
      const cleaned = await runner.withIdleProject(project.id, async () => {
        const current = store.getThread(thread.id);
        if (!current || current.worktreePath !== path || terminals.list().some(item => !item.exited && inside(item.cwd)) ||
            !await eligible(current, path, settings, store, Date.now())) return false;
        if (!await cleanWorktree(path, settings.worktreeKeepLocalChanges)) return false;
        if (store.getThread(thread.id)?.updatedAt !== current.updatedAt) return false;
        await removeGitWorktree(project.path, path);
        const updated = store.updateThread(thread.id, { worktreePath: null, branch: null });
        if (updated) broadcast({ type: "thread.updated", thread: updated });
        broadcast({ type: "git.changed", projectId: project.id });
        return true;
      });
      (cleaned ? removed : kept).push(path);
    } catch {
      // Includes dirty, locked, externally owned, or concurrently removed worktrees.
      kept.push(path);
    }
  }
  return { at: Date.now(), removed: removed.length, kept: kept.length, items: [...removed.map(path => `Fjernet: ${path}`), ...kept.map(path => `Beholdt: ${path}`)].slice(0, 512) };
}
