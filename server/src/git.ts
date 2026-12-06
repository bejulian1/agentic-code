import { AppError, asRecord } from "./store-types.ts";
import type { GitHubPullRequestDetail, GitHubIssueDetail, SidebarDiffStats, WorkspaceDiffStats } from "../../shared/protocol.ts";
import { execFile } from "node:child_process";
import { lstatSync } from "node:fs";
import { mkdir, realpath, writeFile } from "node:fs/promises";
import { basename, dirname, isAbsolute, join, resolve, win32 } from "node:path";
import { promisify } from "node:util";
import { buildCompareUrl, detectGitRemote } from "../../shared/git-hosts.ts";
import type { CustomGitHostConfig } from "../../shared/git-hosts.ts";
import type { CommitResult, GitBranches, GitCommit, GitDiff, GitHubItem, GitHubList, GitPullRequestInput, GitStatusSummary, GitWorktree } from "../../shared/protocol.ts";

const execFileAsync = promisify(execFile);
const DEFAULT_BRANCHES = ["main", "master", "trunk", "develop"];
const DIFF_LIMIT = 512 * 1024;

export class GitInputError extends Error {}
export class GitConflictError extends Error {}
/** `git worktree remove` without `--force` refused because the worktree has modified or untracked files. */
export class GitWorktreeDirtyError extends GitConflictError {}

type GitError = NodeJS.ErrnoException & { stdout?: string; stderr?: string };

export async function git(cwd: string, args: string[], options: { env?: NodeJS.ProcessEnv; timeout?: number; signal?: AbortSignal } = {}): Promise<string> {
  const { stdout } = await execFileAsync("git", args, {
    cwd,
    signal: options.signal,
    timeout: options.timeout ?? 10_000,
    maxBuffer: 4 * 1024 * 1024,
    env: { ...process.env, LC_ALL: "C", GIT_TERMINAL_PROMPT: "0", ...options.env },
  });
  return stdout;
}

function withoutFinalNewline(value: string): string {
  return value.replace(/\r?\n$/, "");
}

export async function gitIfExit(cwd: string, args: string[], exitCode: number): Promise<string | null> {
  try {
    return await git(cwd, args);
  } catch (error) {
    if ((error as { code?: unknown }).code === exitCode) return null;
    throw error;
  }
}

export async function isWorkTree(cwd: string): Promise<boolean> {
  try {
    return (await git(cwd, ["rev-parse", "--is-inside-work-tree"])).trim() === "true";
  } catch (error) {
    if (/not a git repository/.test((error as GitError).stderr ?? "")) return false;
    throw error;
  }
}

function parseStatus(output: string): Pick<GitStatusSummary, "branch" | "ahead" | "behind" | "staged" | "unstaged" | "untracked"> {
  // With -z Git emits unquoted paths and lists the destination before the source of a rename.
  const [header, ...entries] = output.split("\0");
  const [branchLine, tracking = ""] = header.slice(3).split("...", 2);
  const branch = branchLine.startsWith("HEAD (") ? null
    : branchLine.replace(/^(?:No commits yet on |Initial commit on )/, "") || null;
  const counts = /\[([^\]]+)\]$/.exec(tracking)?.[1] ?? "";
  const ahead = Number(/\bahead (\d+)/.exec(counts)?.[1] ?? 0);
  const behind = Number(/\bbehind (\d+)/.exec(counts)?.[1] ?? 0);
  const staged: string[] = [];
  const unstaged: string[] = [];
  const untracked: string[] = [];
  for (let i = 0; i < entries.length; i++) {
    const entry = entries[i];
    if (!entry) continue;
    const path = entry.slice(3);
    if (entry.startsWith("?? ")) {
      untracked.push(path);
    } else {
      const [index, worktree] = entry;
      if (index !== " ") staged.push(path);
      if (worktree !== " ") unstaged.push(path);
      if (/[RC]/.test(index + worktree)) i++;
    }
  }
  return { branch, ahead, behind, staged, unstaged, untracked };
}

function parseWorktrees(output: string): GitWorktree[] {
  return output.split("\0\0").flatMap(block => {
    const [location, ...fields] = block.split("\0");
    if (!location.startsWith("worktree ")) return [];
    const branch = fields.find(field => field.startsWith("branch refs/heads/"))?.slice("branch refs/heads/".length);
    const head = fields.find(field => field.startsWith("HEAD "))?.slice(5);
    return [{ path: location.slice(9), branch: branch ?? null, head: head && !/^0+$/.test(head) ? head : null }];
  });
}

export async function defaultBranch(cwd: string): Promise<string | null> {
  const upstream = await gitIfExit(cwd, ["symbolic-ref", "--quiet", "refs/remotes/origin/HEAD"], 1);
  const prefix = "refs/remotes/origin/";
  if (upstream?.startsWith(prefix)) return upstream.trimEnd().slice(prefix.length);

  const local = DEFAULT_BRANCHES.map(branch => `refs/heads/${branch}`);
  const remote = DEFAULT_BRANCHES.map(branch => prefix + branch);
  const refs = new Set((await git(cwd, ["for-each-ref", "--format=%(refname)", ...local, ...remote])).split("\n"));
  return DEFAULT_BRANCHES.find((_, i) => refs.has(local[i]) || refs.has(remote[i])) ?? null;
}

export async function getGitStatus(cwd: string, customHosts?: readonly CustomGitHostConfig[]): Promise<GitStatusSummary> {
  if (!await isWorkTree(cwd)) {
    return {
      isRepo: false, branch: null, ahead: 0, behind: 0, staged: [], unstaged: [], untracked: [],
      worktrees: [], gitHost: null, compareUrl: null,
    };
  }
  const [output, worktrees, origin] = await Promise.all([
    git(cwd, ["--no-optional-locks", "status", "--porcelain=v1", "-z", "-b", "--untracked-files=all"]),
    git(cwd, ["worktree", "list", "--porcelain", "-z"]),
    gitIfExit(cwd, ["remote", "get-url", "origin"], 2),
  ]);
  const status = parseStatus(output);
  const gitHost = origin ? detectGitRemote(withoutFinalNewline(origin), customHosts) : null;
  const base = gitHost && status.branch ? await defaultBranch(cwd) : null;
  const compareUrl = base && status.branch && base !== status.branch && gitHost
    ? buildCompareUrl(gitHost, base, status.branch) : null;
  return { isRepo: true, ...status, worktrees: parseWorktrees(worktrees), gitHost, compareUrl };
}

export interface DiffOutput { patch: string; truncated: boolean }

/**
 * Reads `git diff` with fixed `a/` and `b/` prefixes (so `diff.mnemonicPrefix`/`diff.noprefix` cannot change the
 * file paths) and caps the output at DIFF_LIMIT bytes, reporting whether it was cut.
 */
export async function readDiffOutput(cwd: string, args: string[]): Promise<DiffOutput> {
  let output: string;
  let truncated = false;
  try {
    output = await git(cwd, ["diff", "--no-color", "--no-ext-diff", "--no-textconv", "--src-prefix=a/", "--dst-prefix=b/", ...args, "--"]);
  } catch (error) {
    const failure = error as GitError;
    if (failure.code !== "ERR_CHILD_PROCESS_STDIO_MAXBUFFER" || !failure.message.startsWith("stdout") || failure.stdout === undefined) {
      throw error;
    }
    output = failure.stdout;
    truncated = true;
  }
  const bytes = Buffer.from(output, "utf8");
  if (bytes.length <= DIFF_LIMIT) return { patch: output, truncated };
  // Keep the byte cap without ending on a partial UTF-8 character.
  return { patch: new TextDecoder("utf-8", { ignoreBOM: true }).decode(bytes.subarray(0, DIFF_LIMIT), { stream: true }), truncated: true };
}

export async function readDiff(cwd: string, args: string[]): Promise<string> {
  return (await readDiffOutput(cwd, args)).patch;
}

/** `ignoreWhitespace` («Skjul blanktegnsendringer») passes `-w`, so whitespace-only edits drop out of the patch. */
export async function getGitDiff(cwd: string, { ignoreWhitespace = false }: { ignoreWhitespace?: boolean } = {}): Promise<GitDiff> {
  const extra = ignoreWhitespace ? ["-w"] : [];
  const [staged, unstaged] = await Promise.all([readDiffOutput(cwd, ["--cached", ...extra]), readDiffOutput(cwd, extra)]);
  return {
    staged: staged.patch, unstaged: unstaged.patch,
    ...((staged.truncated || unstaged.truncated) && { truncated: { staged: staged.truncated, unstaged: unstaged.truncated } }),
  };
}

function validatePaths(paths: string[]): void {
  for (const path of paths) {
    if (!path || path.includes("\0") || isAbsolute(path) || win32.isAbsolute(path) || /(^|[\\/])\.\.($|[\\/])/.test(path)) {
      throw new GitInputError("Git-stier må være relative til repoet og kan ikke inneholde «..» som stisegment.");
    }
  }
}

export async function repoRoot(cwd: string): Promise<string> {
  return withoutFinalNewline(await git(cwd, ["rev-parse", "--show-toplevel"]));
}

export async function stageFiles(cwd: string, paths: string[] | "all"): Promise<void> {
  if (paths === "all") {
    await git(cwd, ["add", "--all", "--"]);
    return;
  }
  validatePaths(paths);
  if (paths.length) await git(await repoRoot(cwd), ["--literal-pathspecs", "add", "--", ...paths]);
}

export async function unstageFiles(cwd: string, paths: string[] | "all"): Promise<void> {
  if (paths !== "all") {
    validatePaths(paths);
    if (!paths.length) return;
  }
  const root = await repoRoot(cwd);
  const head = await gitIfExit(root, ["rev-parse", "--verify", "--quiet", "HEAD"], 1);
  const selection = paths === "all" ? ["."] : paths;
  const command = head ? ["reset", "--quiet", "HEAD"] : ["rm", "--cached", "-rf", "--ignore-unmatch"];
  await git(root, ["--literal-pathspecs", ...command, "--", ...selection]);
}

export async function commitStaged(cwd: string, message: string): Promise<CommitResult> {
  if (!message.trim() || message.includes("\0")) throw new GitInputError("Oppgi en commit-melding.");
  await git(cwd, ["commit", "-m", message]);
  return { sha: (await git(cwd, ["rev-parse", "HEAD"])).trim() };
}

export interface WorktreeOptions {
  /** «Plassering av arbeidstrær» (`worktreeLocation`): a root folder; each repo gets its own subfolder there. */
  location?: string;
  /** «Start fra remote» (`worktreeStartFromRemote`): branch from the remote's default branch instead of local HEAD. */
  startFromRemote?: boolean;
}

export async function createGitWorktree(repo: string, branchName: string, baseDir?: string, options: WorktreeOptions = {}): Promise<{ path: string; branch: string }> {
  if (branchName.length > 120 || branchName.includes("..") ||
      !branchName.split("/").every(part => /^[a-z0-9][a-z0-9._-]*$/i.test(part) && !part.endsWith(".") && !part.endsWith(".lock"))) {
    throw new GitInputError("Velg et grennavn med bokstaver, tall, punktum, bindestrek, understrek eller skråstrek.");
  }
  const root = await mainCheckout(repo);
  const directory = baseDir === undefined ? worktreeDirectory(root, options.location) : resolve(baseDir);
  const path = join(directory, branchName.replace(/[^a-zA-Z0-9._-]+/g, "-"));
  await mkdir(directory, { recursive: true });
  if (lstatSync(path, { throwIfNoEntry: false })) throw new GitConflictError("Mappen for arbeidstreet finnes allerede.");
  const start = options.startFromRemote ? await remoteStartPoint(repo) : null;
  await git(repo, ["worktree", "add", "-b", branchName, "--", path, ...(start ? [start] : [])]);
  try {
    await writeFile(await worktreeMarker(path), "Agentic Code\n", { flag: "wx", mode: 0o600 });
  } catch (error) {
    await git(root, ["worktree", "remove", "--force", "--", path]).catch(() => {});
    await git(root, ["branch", "-D", "--", branchName]).catch(() => {});
    throw error;
  }
  return { path, branch: branchName };
}

/**
 * Where new worktrees of `root` go: `<location>/<repo>` when a valid custom location is configured (an absolute or
 * `~/` path outside the repo), otherwise the managed `<repo>-worktrees` folder next to the checkout.
 */
export function worktreeDirectory(root: string, location?: string, home = process.env.HOME || process.env.USERPROFILE || "") {
  const raw = location?.trim();
  if (!raw || raw.split(/[\\/]/).includes("..")) return managedDirectory(root);
  const expanded = raw === "~" ? home : raw.startsWith("~/") && home ? join(home, raw.slice(2)) : raw;
  if (!isAbsolute(expanded) || /[\x00-\x1f]/.test(expanded) || expanded.split(/[\\/]/).includes("..")) return managedDirectory(root);
  const base = resolve(expanded);
  const repo = resolve(root);
  // Never inside the repo itself (Git would see the worktrees as untracked files) and never the filesystem root.
  if (base === dirname(base) || base === repo || base.startsWith(repo + "/") || base.startsWith(repo + "\\")) return managedDirectory(root);
  return join(base, basename(repo));
}

/**
 * The remote ref a new worktree starts from: the remote's default branch (`origin/HEAD`), else the current
 * branch's upstream. Fetched first (best effort, short timeout) so the worktree starts from the latest remote
 * commit; null when the repo has no remote, so the worktree starts from local HEAD.
 */
export async function remoteStartPoint(cwd: string): Promise<string | null> {
  const ref = withoutFinalNewline(await git(cwd, ["symbolic-ref", "--quiet", "--short", "refs/remotes/origin/HEAD"]).catch(() => "")) ||
    withoutFinalNewline(await git(cwd, ["rev-parse", "--abbrev-ref", "--symbolic-full-name", "@{upstream}"]).catch(() => ""));
  if (!ref || !/^[\w.-]+\/[\w./-]+$/.test(ref) || ref.includes("..")) return null;
  const slash = ref.indexOf("/");
  await git(cwd, ["fetch", "--quiet", "--no-tags", "--", ref.slice(0, slash), ref.slice(slash + 1)], { timeout: 8_000 }).catch(() => {});
  return (await git(cwd, ["rev-parse", "--verify", "--quiet", `${ref}^{commit}`]).catch(() => "")).trim() ? ref : null;
}

async function mainCheckout(cwd: string) {
  const [main] = parseWorktrees(await git(cwd, ["worktree", "list", "--porcelain", "-z"]));
  if (!main) throw new GitConflictError("Fant ikke hovedutsjekkingen for repoet.");
  return main.path;
}

function managedDirectory(root: string) {
  return join(dirname(root), `${basename(root)}-worktrees`);
}

async function worktreeMarker(cwd: string) {
  return withoutFinalNewline(await git(cwd, ["rev-parse", "--path-format=absolute", "--git-path", "agentic-code-worktree"]));
}

export async function removeGitWorktree(cwd: string, path: string, force = false, legacyManaged = false) {
  if (!isAbsolute(path)) throw new GitInputError("Oppgi hele stien til arbeidstreet.");
  const [main, ...trees] = parseWorktrees(await git(cwd, ["worktree", "list", "--porcelain", "-z"]));
  const target = resolve(path);
  // The managed `<repo>-worktrees` folder, or (with a marker proving Agentic Code made it) a custom worktree location.
  const managed = !!main && dirname(target) === managedDirectory(main.path);
  if (!main || !trees.some(tree => resolve(tree.path) === target) || resolve(main.path) === target || (!managed && legacyManaged) ||
      lstatSync(dirname(target), { throwIfNoEntry: false })?.isSymbolicLink() ||
      lstatSync(target, { throwIfNoEntry: false })?.isSymbolicLink()) {
    throw new GitConflictError("Velg et administrert arbeidstre i dette repoet. Hovedutsjekkingen kan ikke fjernes.");
  }
  if (!legacyManaged) {
    const marker = await worktreeMarker(target).catch(() => undefined);
    if (!marker || !lstatSync(marker, { throwIfNoEntry: false })?.isFile()) {
      throw new GitConflictError("Arbeidstreet ble ikke opprettet av Agentic Code.");
    }
  }
  try {
    await git(main.path, ["worktree", "remove", ...(force ? ["--force"] : []), "--", target]);
  } catch (error) {
    const stderr = String((error as GitError).stderr ?? "");
    if (!force && /contains modified or untracked files|use --force to delete it|is dirty/i.test(stderr)) {
      throw new GitWorktreeDirtyError("Arbeidstreet har endringer som ikke er committet. Slett likevel for å forkaste dem.");
    }
    throw error;
  }
}

export async function rollbackGitWorktree(cwd: string, path: string, branch: string) {
  await removeGitWorktree(cwd, path, true);
  await git(cwd, ["branch", "-D", "--", branch]);
}

export async function listGitBranches(cwd: string): Promise<GitBranches> {
  if (!await isWorkTree(cwd)) return { local: [], remote: [], current: null, ahead: 0, behind: 0, defaultBranch: null };
  const [output, status, base] = await Promise.all([
    git(cwd, ["for-each-ref", "--format=%(refname)%00%(symref)", "refs/heads", "refs/remotes"]),
    git(cwd, ["--no-optional-locks", "status", "--porcelain=v1", "-z", "-b", "--untracked-files=no"]),
    defaultBranch(cwd),
  ]);
  const { branch, ahead, behind } = parseStatus(status);
  const local = [];
  const remote = [];
  for (const line of output.trimEnd().split("\n")) {
    const [ref, symbol] = line.split("\0");
    if (symbol) continue;
    if (ref.startsWith("refs/heads/")) local.push(ref.slice("refs/heads/".length));
    if (ref.startsWith("refs/remotes/")) remote.push(ref.slice("refs/remotes/".length));
  }
  return { local, remote, current: branch, ahead, behind, defaultBranch: base ?? branch };
}

export async function checkoutGitBranch(cwd: string, branch: string, create = false, startPoint?: string) {
  if (branch.startsWith("-") || branch.startsWith("@{") || !branch.trim() || branch.length > 256) {
    throw new GitInputError("Oppgi et gyldig grennavn.");
  }
  if (startPoint !== undefined && !create) throw new GitInputError("Startpunkt kan bare angis ved opprettelse av en gren.");
  await git(cwd, ["check-ref-format", "--branch", branch]).catch(() => { throw new GitInputError("Ugyldig Git-gren."); });
  const reference = startPoint === undefined ? undefined : (
    await git(cwd, ["rev-parse", "--verify", "--end-of-options", startPoint + "^{commit}"])
  ).trim();
  await git(cwd, create ? ["switch", "-c", branch, ...(reference ? [reference] : [])] : ["switch", "--", branch]);
}

export async function discardGitChanges(cwd: string, paths: string[], untracked = false): Promise<void> {
  validatePaths(paths);
  if (!paths.length) return;
  const root = await repoRoot(cwd);
  const head = await gitIfExit(root, ["rev-parse", "--verify", "--quiet", "HEAD"], 1);
  const indexed = (await git(root, ["--literal-pathspecs", "ls-files", "-z", "--", ...paths])).split("\0").filter(Boolean);
  const selected = new Set(indexed);
  if (head) {
    const tracked = (await git(root, ["--literal-pathspecs", "ls-tree", "-r", "--name-only", "-z", "HEAD", "--", ...paths])).split("\0");
    for (const file of tracked) if (file) selected.add(file);
    // Restore paths currently in HEAD or the index. Remove freshly staged additions.
    for (const batch of batches([...selected])) {
      await git(root, ["--literal-pathspecs", "restore", "--source=HEAD", "--staged", "--worktree", "--", ...batch]);
    }
  } else {
    for (const batch of batches(indexed)) await git(root, ["--literal-pathspecs", "rm", "-f", "--ignore-unmatch", "--", ...batch]);
  }
  if (untracked) await git(root, ["--literal-pathspecs", "clean", "-fd", "--", ...paths]);
}

function* batches(paths: string[]) {
  for (let start = 0; start < paths.length; start += 100) yield paths.slice(start, start + 100);
}

export async function syncGit(cwd: string, action: "fetch" | "pull" | "push", setUpstream = false) {
  if (action === "fetch") await git(cwd, ["fetch", "--prune"], { timeout: 90_000 });
  if (action === "pull") await git(cwd, ["pull", "--ff-only"], { timeout: 90_000 });
  if (action === "push") await git(cwd, setUpstream ? ["push", "--set-upstream", "origin", "HEAD"] : ["push"], { timeout: 90_000 });
}

export async function gitLog(cwd: string, limit: number): Promise<GitCommit[]> {
  if (!await isWorkTree(cwd) || !await gitIfExit(cwd, ["rev-parse", "--verify", "--quiet", "HEAD"], 1)) return [];
  const output = await git(cwd, ["log", "-z", "-n", String(limit), "--format=%H%x00%h%x00%s%x00%an%x00%aI%x00%D"]);
  const values = output.split("\0");
  const commits: GitCommit[] = [];
  for (let i = 0; i + 5 < values.length; i += 6) {
    const [sha, shortSha, subject, author, date, refs] = values.slice(i, i + 6);
    commits.push({ sha, shortSha, subject, author, date, refs: refs ? refs.split(", ") : [] });
  }
  return commits;
}

export async function cliVersion(tool: "git" | "gh", cwd?: string) {
  try {
    const { stdout } = await execFileAsync(tool, ["--version"], { cwd, timeout: 3_000, maxBuffer: 8_192 });
    return stdout.trim().split(/\r?\n/, 1)[0] || null;
  } catch {
    return null;
  }
}

export async function createPullRequest(cwd: string, input: GitPullRequestInput, token?: string, enterprise = false) {
  try {
    const { stdout } = await execFileAsync("gh", ["pr", "create", "--title", input.title, "--body", input.body ?? "",
      ...(input.base ? ["--base", input.base] : []), ...(input.draft ? ["--draft"] : [])], {
      cwd, timeout: 90_000, maxBuffer: 64 * 1024,
      env: { ...process.env, GH_PROMPT_DISABLED: "1", GIT_TERMINAL_PROMPT: "0",
        ...(token && { [enterprise ? "GH_ENTERPRISE_TOKEN" : "GH_TOKEN"]: token }) },
    });
    const url = stdout.trim().split(/\r?\n/).map(line => URL.parse(line)).find(value =>
      value?.protocol === "https:" && !value.username && !value.password && /\/pull\/\d+$/.test(value.pathname));
    if (!url) throw new GitConflictError("GitHub CLI oppga ingen lenke til pull requesten.");
    return { url: url.toString() };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    if (error instanceof GitConflictError) throw error;
    throw new GitConflictError("GitHub CLI kunne ikke opprette pull requesten. Kontroller innlogging, gren og Git-vert.");
  }
}

const githubFields = {
  prs: "number,title,url,state,author,createdAt,updatedAt,headRefName,isDraft,labels",
  issues: "number,title,url,state,author,createdAt,updatedAt,labels",
} as const;

function githubItems(stdout: string): GitHubItem[] {
  const parsed: unknown = JSON.parse(stdout);
  if (!Array.isArray(parsed)) return [];
  return parsed.flatMap((entry): GitHubItem[] => {
    const value = asRecord(entry);
    if (!value) return [];
    const url = typeof value.url === "string" ? URL.parse(value.url) : null;
    if (typeof value.number !== "number" || typeof value.title !== "string" || !url || url.protocol !== "https:" || url.username || url.password) return [];
    const author = (value.author as { login?: unknown } | null)?.login;
    const labels = Array.isArray(value.labels) ? value.labels.flatMap((label) => typeof (label as { name?: unknown })?.name === "string"
      ? [(label as { name: string }).name.slice(0, 64)] : []).slice(0, 8) : [];
    return [{
      number: value.number, title: value.title.slice(0, 512), url: url.toString(), state: typeof value.state === "string" ? value.state : "OPEN",
      author: typeof author === "string" ? author : null, updatedAt: typeof value.updatedAt === "string" ? value.updatedAt : "",
      ...(typeof value.createdAt === "string" && { createdAt: value.createdAt }),
      ...(typeof value.headRefName === "string" && { branch: value.headRefName }), ...(typeof value.isDraft === "boolean" && { isDraft: value.isDraft }),
      labels,
    }];
  });
}

/** The `gh -R` value for a GitHub remote: `owner/repo` on github.com and `host/owner/repo` on GitHub Enterprise. */
export function githubRepoArgument(remoteWebUrl: string, repo: string): string | null {
  const host = URL.parse(remoteWebUrl)?.host.toLowerCase();
  if (!host || !/^[\w.-]+\/[\w.-]+$/.test(repo)) return null;
  return host === "github.com" || host === "www.github.com" ? repo : `${host}/${repo}`;
}

/** One readable stderr line: no ANSI, no control characters, no tokens in URLs, at most 240 characters. */
export function sanitizeGhLine(stderr: string) {
  const text = stderr.replace(/\x1b\[[0-9;]*[A-Za-z]/g, "").replace(/[\x00-\x08\x0b-\x1f\x7f]/g, "");
  const line = text.split(/\r?\n/).map((entry) => entry.replace(/^(?:GraphQL|X|!)\s*:?\s*/i, "").trim()).find(Boolean) ?? "";
  return line.replace(/(https?:\/\/)[^\s/@]+@/gi, "$1").replace(/\b(gh[pousr]_[A-Za-z0-9]{8,}|github_pat_[A-Za-z0-9_]{8,})\b/g, "***")
    .replace(/\s+/g, " ").slice(0, 240);
}

/**
 * Why `gh pr merge --match-head-commit` failed, as a distinct code: the head moved past the reviewed commit
 * (`stale_head`), GitHub's rules or a conflict block it (`merge_blocked`), or something else (`gh_failed`).
 */
export function classifyMergeFailure(stderr: string): AppError {
  const line = sanitizeGhLine(stderr);
  if (/head (?:branch|commit|sha|ref)?[^.\n]*(?:was modified|modified|changed|did not match|does not match|mismatch)|match-head-commit|expected head/i.test(stderr)) {
    return new AppError(409, "stale_head", line || "Pull requesten har fått nye commits.");
  }
  if (/auth login|not logged in|HTTP 401|bad credentials|requires authentication/i.test(stderr)) {
    return new AppError(401, "gh_auth", "GitHub CLI er ikke logget inn for denne verten. Kjør «gh auth login» og prøv igjen.");
  }
  if (/not mergeable|merge conflict|conflicts?\b|is blocked|blocked by|base branch policy|required status check|approving review|reviews? (?:is |are )?required|protected branch|is (?:still )?a draft|merge queue|not allowed|out of date/i.test(stderr)) {
    return new AppError(409, "merge_blocked", line || "GitHub blokkerte flettingen.");
  }
  return new AppError(409, "gh_failed", line ? `GitHub CLI kunne ikke fullføre flettingen: ${line}` : "GitHub CLI kunne ikke fullføre handlingen.");
}

/** A short, safe summary of why gh failed: authentication problems get their own reason. */
export function describeGhFailure(stderr: string): { reason: "gh_auth" | "gh_failed"; message: string } {
  const text = stderr.replace(/\x1b\[[0-9;]*m/g, "").trim();
  if (/auth login|not logged in|authentication|HTTP 401|bad credentials|GH_TOKEN|requires authentication/i.test(text)) {
    return { reason: "gh_auth", message: "GitHub CLI er ikke logget inn for denne verten. Kjør «gh auth login» og prøv igjen." };
  }
  const line = text.split(/\r?\n/).map((entry) => entry.trim()).find(Boolean)?.slice(0, 240);
  return { reason: "gh_failed", message: line ? `GitHub CLI kunne ikke hente listen: ${line}` : "GitHub CLI kunne ikke hente listen." };
}

/**
 * Open pull requests or issues through GitHub CLI. `repoArgument` pins gh to the repo shown in the header (forks and
 * multi-remote checkouts would otherwise list the default remote). Missing gh or a non-GitHub remote yields an empty,
 * explained list.
 */
export async function listGitHubItems(cwd: string, kind: "prs" | "issues", token?: string, enterprise = false, command = "gh", repoArgument?: string | null): Promise<GitHubList> {
  try {
    const { stdout } = await execFileAsync(command, [kind === "prs" ? "pr" : "issue", "list", ...(repoArgument ? ["-R", repoArgument] : []),
      "--state", "open", "--limit", "40", "--json", githubFields[kind]], {
      cwd, timeout: 30_000, maxBuffer: 2 * 1024 * 1024,
      env: { ...process.env, GH_PROMPT_DISABLED: "1", GIT_TERMINAL_PROMPT: "0", NO_COLOR: "1",
        ...(token && { [enterprise ? "GH_ENTERPRISE_TOKEN" : "GH_TOKEN"]: token }) },
    });
    return { available: true, items: githubItems(stdout) };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      return { available: false, reason: "gh_missing", message: "Installer GitHub CLI (gh) og logg inn for å se dem her.", items: [] };
    }
    if (error instanceof SyntaxError) {
      return { available: false, reason: "gh_failed", message: "GitHub CLI returnerte et svar som ikke kunne leses.", items: [] };
    }
    if ((error as { killed?: boolean }).killed) {
      return { available: false, reason: "gh_failed", message: "GitHub CLI svarte ikke i tide. Prøv igjen.", items: [] };
    }
    return { available: false, ...describeGhFailure(String((error as GitError).stderr ?? "")), items: [] };
  }
}

export async function canonicalGitRoot(cwd: string) {
  return realpath(await repoRoot(cwd));
}

function invalidGitHubResponse(): never {
  throw new AppError(502, "invalid_gh_response", "Ugyldig svar fra GitHub CLI.");
}

function githubObject(value: unknown) { return asRecord(value) ?? invalidGitHubResponse(); }
function githubRows(value: unknown) {
  if (!Array.isArray(value)) invalidGitHubResponse();
  return value.map(githubObject);
}
function ghString(value: unknown) { return typeof value === "string" ? value : invalidGitHubResponse(); }
function ghCount(value: unknown) {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : invalidGitHubResponse();
}
function githubAuthor(value: unknown) { return value == null ? null : ghString(githubObject(value).login); }
function ghOid(value: unknown) {
  return typeof value === "string" && /^[a-f0-9]{40}$/i.test(value) ? value : invalidGitHubResponse();
}

export class GitHubRepository {
  private readonly cwd: string;
  private readonly repo: string;
  private readonly env: NodeJS.ProcessEnv;

  constructor(cwd: string, host: NonNullable<GitStatusSummary["gitHost"]>, token?: string) {
    const repo = githubRepoArgument(host.remoteWebUrl, host.repo);
    if (!["github", "github-enterprise"].includes(host.hostId) || !repo) {
      throw new GitInputError("Arbeidsområdet krever et GitHub-repo.");
    }
    this.cwd = cwd;
    this.repo = repo;
    this.env = { ...process.env, GH_PROMPT_DISABLED: "1", GIT_TERMINAL_PROMPT: "0",
      ...(token && { [host.hostId === "github" ? "GH_TOKEN" : "GH_ENTERPRISE_TOKEN"]: token }) };
  }

  private async command(args: string[], failure?: (stderr: string) => AppError) {
    try {
      const { stdout } = await execFileAsync("gh", [...args, "-R", this.repo], {
        cwd: this.cwd, env: this.env, timeout: 30_000, maxBuffer: 4 * 1024 * 1024,
      });
      return stdout;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") throw new AppError(501, "gh_unavailable", "Fant ikke GitHub CLI.");
      if (failure) throw failure(String((error as { stderr?: unknown }).stderr ?? ""));
      throw new AppError(409, "gh_failed", "GitHub CLI kunne ikke fullføre handlingen.");
    }
  }

  private async data(args: string[], fields: string): Promise<unknown> {
    const stdout = await this.command([...args, "--json", fields]);
    try { return JSON.parse(stdout); }
    catch { throw new AppError(502, "invalid_gh_response", "Ugyldig svar fra GitHub CLI."); }
  }

  async detail(kind: "pr" | "issue", number: string): Promise<GitHubPullRequestDetail | GitHubIssueDetail> {
    const common = "number,title,body,state,url,author,comments";
    const extra = kind === "issue" ? "labels" : "isDraft,headRefOid,headRefName,baseRefName,mergeable,mergeStateStatus,reviewDecision,additions,deletions,changedFiles,statusCheckRollup,files";
    const result = githubObject(await this.data([kind, "view", number], common + "," + extra));
    const base = { number: ghCount(result.number), title: ghString(result.title), body: ghString(result.body),
      state: ghString(result.state), url: ghString(result.url), author: githubAuthor(result.author),
      comments: githubRows(result.comments ?? []).map(entry => ({
        author: githubAuthor(entry.author), body: ghString(entry.body), createdAt: ghString(entry.createdAt),
      })) };
    if (kind === "issue") return { ...base, labels: githubRows(result.labels ?? []).map(label => ghString(label.name)) };
    if (typeof result.isDraft !== "boolean") invalidGitHubResponse();
    return { ...base, isDraft: result.isDraft, headRefOid: ghOid(result.headRefOid), headRefName: ghString(result.headRefName),
      baseRefName: ghString(result.baseRefName), mergeable: ghString(result.mergeable), mergeStateStatus: ghString(result.mergeStateStatus),
      reviewDecision: ghString(result.reviewDecision ?? ""), additions: ghCount(result.additions), deletions: ghCount(result.deletions),
      changedFiles: ghCount(result.changedFiles), files: githubRows(result.files ?? []).map(file => ({
        path: ghString(file.path), additions: ghCount(file.additions), deletions: ghCount(file.deletions),
      })), checks: githubRows(result.statusCheckRollup ?? []).map(check => ({
        name: ghString(check.name || check.context || ""), state: ghString(check.state || check.conclusion || check.status || ""),
        status: ghString(check.status || check.state || ""), conclusion: ghString(check.conclusion || ""),
        link: ghString(check.detailsUrl || check.targetUrl || ""), workflow: ghString(check.workflowName || ""),
      })) };
  }

  async isMerged(number: string) {
    const state = ghString(githubObject(await this.data(["pr", "view", number], "state")).state);
    return state === "MERGED";
  }

  /** GitHub's default squash body (each commit's message), built here so AI credit trailers can be removed. */
  async squashBody(number: string, stripCredits: boolean) {
    const commits = githubRows(githubObject(await this.data(["pr", "view", number], "commits")).commits ?? []);
    return squashCommitBody(commits.map(commit => ({ headline: ghString(commit.messageHeadline ?? ""), body: ghString(commit.messageBody ?? "") })),
      stripCredits);
  }

  async merge(number: string, method: "merge" | "squash" | "rebase", deleteBranch: boolean, expectedHeadOid: string,
    options: { stripAgentCredits?: boolean } = {}) {
    // «Fjern agentkreditering»: a squash commit gets the commit messages without AI `Co-Authored-By:` trailers. Merge
    // commits keep GitHub's default body (the PR title), and a rebase keeps the commits as they are.
    const body = options.stripAgentCredits && method === "squash" ? await this.squashBody(number, true) : undefined;
    await this.command(["pr", "merge", number, "--" + method, "--match-head-commit", expectedHeadOid, ...(deleteBranch ? ["--delete-branch"] : []),
      ...(body !== undefined ? ["--body", body] : [])], classifyMergeFailure);
    // A repository merge queue may accept the request before the PR actually merges. The follow-up lookup is only
    // informative: the merge already went through, so a failing `gh pr view` must not turn it into an error.
    let merged = false;
    try { merged = await this.isMerged(number); } catch { /* Reported as queued; the next refresh shows the state. */ }
    return { merged, number: Number(number), method };
  }

  async rerun(number: string) {
    const headRefOid = ghOid(githubObject(await this.data(["pr", "view", number], "headRefOid")).headRefOid);
    const runs = githubRows(await this.data(["run", "list", "--commit", headRefOid, "--status", "failure", "--limit", "100"], "databaseId,headSha,conclusion"));
    const rerunIds: string[] = [];
    for (const run of runs) {
      const id = typeof run.databaseId === "number" ? String(run.databaseId) : "";
      if (!/^[1-9]\d*$/.test(id) || run.headSha !== headRefOid || run.conclusion !== "failure" || rerunIds.includes(id)) continue;
      await this.command(["run", "rerun", id, "--failed"]);
      rerunIds.push(id);
    }
    return { ok: true, rerunIds };
  }
}

export class SidebarStats {
  private readonly cache = new Map<string, { expires: number; value?: WorkspaceDiffStats; result: Promise<WorkspaceDiffStats> }>();
  private active = 0;
  private readonly waiting: Array<() => void> = [];

  private async measure(cwd: string): Promise<WorkspaceDiffStats> {
    if (this.active >= 4) await new Promise<void>(resolve => this.waiting.push(resolve));
    else this.active++;
    try {
      const output = await git(cwd, ["diff", "--shortstat", "--no-ext-diff", "HEAD", "--"], { timeout: 3000 })
        .catch(() => git(cwd, ["diff", "--shortstat", "--cached", "--"], { timeout: 3000 }).catch(() => ""));
      const count = (pattern: RegExp) => Number(pattern.exec(output)?.[1] ?? 0);
      return { additions: count(/(\d+) insertion/), deletions: count(/(\d+) deletion/), files: count(/(\d+) file/) };
    } finally {
      const next = this.waiting.shift();
      if (next) next();
      else this.active--;
    }
  }

  async batch(workspaces: Map<string, string>): Promise<SidebarDiffStats> {
    const now = Date.now();
    const paths = new Set(workspaces.values());
    for (const cwd of this.cache.keys()) if (!paths.has(cwd)) this.cache.delete(cwd);
    // Populate missing paths before refreshing stale values. Even a slow poller
    // eventually sees every workspace, and warm responses never wait for Git.
    const cold = [...paths].filter(cwd => !this.cache.has(cwd));
    const stale = [...paths].filter(cwd => (this.cache.get(cwd)?.expires ?? Infinity) <= now)
      .sort((a, b) => this.cache.get(a)!.expires - this.cache.get(b)!.expires);
    const budget = Math.max(0, 20 - this.active - this.waiting.length);
    for (const cwd of [...cold, ...stale].slice(0, budget)) {
      const entry = { expires: Infinity, value: this.cache.get(cwd)?.value, result: this.measure(cwd) };
      this.cache.set(cwd, entry);
      void entry.result.then(value => { entry.value = value; entry.expires = Date.now() + 5000; });
    }
    const cached: SidebarDiffStats = {};
    for (const [id, cwd] of workspaces) {
      const value = this.cache.get(cwd)?.value;
      if (value) cached[id] = value;
    }
    if (Object.keys(cached).length) return cached;
    const pending = [...workspaces].flatMap(([id, cwd]) => {
      const entry = this.cache.get(cwd);
      return entry ? [entry.result.then(value => [id, value])] : [];
    });
    return Object.fromEntries(await Promise.all(pending));
  }
}

/** An AI agent named in a `Co-Authored-By:` trailer (or its noreply address); human co-authors never match. */
const AGENT_CREDIT = /\b(?:claude|anthropic|codex|openai|chatgpt|gpt[- ]?\d|copilot|gemini|antigravity|cursor(?:\s*agent)?|devin|aider|opencode|jules)\b/i;

/**
 * Removes AI credit trailers from a commit message: `Co-Authored-By:` lines naming an agent and «Generated with
 * …» footers. Human `Co-Authored-By:` lines and everything else stay; trailing blank lines are trimmed.
 */
export function stripAgentCreditTrailers(message: string) {
  const lines = message.replace(/\r\n/g, "\n").split("\n").filter(line => {
    const trailer = /^\s*co-authored-by:\s*(.+)$/i.exec(line);
    if (trailer) return !AGENT_CREDIT.test(trailer[1]);
    return !/^\s*(?:🤖\s*)?generated (?:with|by) \[?(?:claude|codex|copilot|cursor|gemini|antigravity|chatgpt)/i.test(line);
  });
  return lines.join("\n").replace(/\n{3,}/g, "\n\n").trimEnd();
}

/** GitHub's default squash message body: one commit's body, or `* headline` plus body for each of several commits. */
export function squashCommitBody(commits: readonly { headline: string; body: string }[], stripCredits = false) {
  const clean = (text: string) => stripCredits ? stripAgentCreditTrailers(text) : text.trimEnd();
  if (commits.length === 1) return clean(commits[0].body);
  return commits.map(({ headline, body }) => {
    const rest = clean(body);
    return rest ? `* ${headline}\n\n${rest}` : `* ${headline}`;
  }).join("\n\n");
}
