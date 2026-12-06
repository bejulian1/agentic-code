/**
 * Server regression tests for PR #6 Gauntlet round 3: large terminal pastes over the WebSocket (bug 1), Google
 * credential isolation and the deprecated Google CLI as a custom agent (bug 6), and the Settings V2 controls that are
 * now live on the server (ignore whitespace, worktree location and start from remote, stripped agent credits).
 */
import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import type { TerminalSession, Thread } from "../../shared/protocol.ts";
import { isLegacyGoogleAgentCommand } from "../../shared/agents.ts";
import { createGitWorktree, getGitDiff, remoteStartPoint, squashCommitBody, stripAgentCreditTrailers, worktreeDirectory } from "../src/git.ts";
import { WS_MAX_PAYLOAD } from "../src/ws.ts";
import { fixture, git, until } from "./platform-fixture.ts";

test("bug 1: a 20 KiB terminal paste over the WebSocket is delivered and never closes the socket (1009)", { skip: process.platform === "win32" }, async t => {
  assert.equal(WS_MAX_PAYLOAD, 128 * 1024);
  const { project, json, socket } = await fixture(t);
  const thread = await json<Thread>("/threads", "POST", { projectId: project.id }, 201);
  const channel = await socket();
  const session = await json<TerminalSession>("/terminal/sessions", "POST", { threadId: thread.id }, 201);
  channel.ws.send(JSON.stringify({ type: "terminal.subscribe", sessionId: session.id }));
  let closed: number | null = null;
  channel.ws.on("close", code => { closed = code; });
  // Many short comment lines (a PTY's canonical mode caps one line at 4 KiB), then a marker the shell computes.
  const lines = Array.from({ length: 240 }, (_, index) => `# paste line ${String(index).padStart(3, "0")} ${"x".repeat(84)}`);
  const paste = lines.join("\n") + "\necho PASTE_$((40+2))_OK\n";
  assert.ok(Buffer.byteLength(paste) > 20 * 1024, "the paste is larger than 20 KiB");
  channel.ws.send(JSON.stringify({ type: "terminal.input", sessionId: session.id, data: paste }));
  await until(() => channel.events.some(event => event.type === "terminal.output" && event.data.includes("PASTE_42_OK")), 20_000);
  assert.equal(closed, null, "the socket stayed open");
  assert.ok(!channel.events.some(event => event.type === "error"), JSON.stringify(channel.events.filter(event => event.type === "error")));
});

test("bug 6: the deprecated Google CLI and shared Google credential folders are refused server-side", { skip: process.platform === "win32" }, async t => {
  const { root, json } = await fixture(t);
  const previousHome = process.env.HOME;
  process.env.HOME = root;
  t.after(() => { if (previousHome === undefined) delete process.env.HOME; else process.env.HOME = previousHome; });

  for (const agent of [
    { id: "g1", name: "G", command: "gemini" },
    { id: "g2", name: "G", command: "/usr/local/bin/gemini" },
    { id: "g3", name: "G", command: "npx", args: ["-y", "@google/gemini-cli", "--experimental-acp"] },
    { id: "g4", name: "G", command: "npx", args: ["@google/gemini-cli@0.9.0"] },
  ]) {
    const response = await json<{ error: { code: string } }>("/settings", "PATCH", { customAgents: [agent] }, 400);
    assert.equal(response.error.code, "unsupported_agent", agent.command);
  }
  for (const dir of [".gemini", ".gemini/antigravity", ".config/gcloud", ".config/gcloud/legacy_credentials"]) {
    await json("/settings", "PATCH", { agentConfigs: { pi: { homePath: "~/" + dir } } }, 400);
    await json("/settings", "PATCH", { customAgents: [{ id: "custom", name: "C", command: join(root, dir, "bin", "agent") }] }, 400);
  }
  // Ordinary custom agents and unrelated folders still work.
  await json("/settings", "PATCH", { customAgents: [{ id: "fine", name: "Fine", command: "my-acp", args: ["--acp"] }] });
  await json("/settings", "PATCH", { agentConfigs: { pi: { homePath: "~/.pi-t3/work" } } });

  assert.equal(isLegacyGoogleAgentCommand("C:\\tools\\gemini.cmd"), true);
  assert.equal(isLegacyGoogleAgentCommand("agy", ["acp"]), false);
  assert.equal(isLegacyGoogleAgentCommand("npx", ["@google/genai"]), false);
});

test("diffIgnoreWhitespace: `-w` drops whitespace-only edits from the diff", { skip: process.platform === "win32" }, async t => {
  const { cwd, project, json } = await fixture(t, { repo: true });
  await writeFile(join(cwd, "tracked.txt"), "original   \n");
  assert.match((await getGitDiff(cwd)).unstaged, /tracked\.txt/);
  assert.equal((await getGitDiff(cwd, { ignoreWhitespace: true })).unstaged, "");
  const route = await json<{ unstaged: string }>(`/projects/${project.id}/git/diff?ignoreWhitespace=1`);
  assert.equal(route.unstaged, "", "the route passes ?ignoreWhitespace=1 through");
  assert.match((await json<{ unstaged: string }>(`/projects/${project.id}/git/diff`)).unstaged, /tracked\.txt/);
});

test("worktreeLocation and worktreeStartFromRemote shape new worktrees", { skip: process.platform === "win32" }, async t => {
  const root = await mkdtemp(join(tmpdir(), "ac-r3-worktree-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const repo = join(root, "repo");
  const remote = join(root, "remote.git");
  await git(root, "init", "-b", "main", repo);
  await git(repo, "config", "user.name", "R3 Test");
  await git(repo, "config", "user.email", "r3@example.test");
  await writeFile(join(repo, "a.txt"), "one\n");
  await git(repo, "add", ".");
  await git(repo, "commit", "-m", "remote commit");
  await git(root, "init", "--bare", "-b", "main", remote);
  await git(repo, "remote", "add", "origin", remote);
  await git(repo, "push", "-u", "origin", "main");
  await git(repo, "remote", "set-head", "origin", "main");
  const remoteHead = await git(repo, "rev-parse", "HEAD");
  await writeFile(join(repo, "a.txt"), "two\n");
  await git(repo, "commit", "-am", "local only");
  const localHead = await git(repo, "rev-parse", "HEAD");
  assert.notEqual(localHead, remoteHead);

  assert.equal(await remoteStartPoint(repo), "origin/main");
  const location = join(root, "trees");
  const fromRemote = await createGitWorktree(repo, "ac/from-remote", undefined, { location, startFromRemote: true });
  assert.equal(fromRemote.path, join(location, "repo", "ac-from-remote"), "custom root, one folder per repo");
  assert.equal(await git(fromRemote.path, "rev-parse", "HEAD"), remoteHead, "started from origin/main");
  const fromLocal = await createGitWorktree(repo, "ac/from-local", undefined, { startFromRemote: false });
  assert.equal(fromLocal.path, join(root, "repo-worktrees", "ac-from-local"), "the managed folder by default");
  assert.equal(await git(fromLocal.path, "rev-parse", "HEAD"), localHead);

  // Invalid locations fall back to the managed folder: relative, inside the repo, the filesystem root.
  for (const bad of ["relative/dir", repo, join(repo, "nested"), "/", "~/../etc"]) {
    assert.equal(worktreeDirectory(repo, bad, root), join(root, "repo-worktrees"), bad);
  }
  assert.equal(worktreeDirectory(repo, "~/trees", root), join(root, "trees", "repo"));
});

test("stripAgentCredits removes AI Co-Authored-By trailers from squash bodies and keeps human co-authors", () => {
  const message = [
    "Fix the parser", "", "Details here.", "",
    "Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>",
    "Co-authored-by: Codex <codex@openai.com>",
    "Co-authored-by: Kari Nordmann <kari@example.no>",
    "🤖 Generated with [Claude Code](https://claude.com/claude-code)",
  ].join("\n");
  assert.equal(stripAgentCreditTrailers(message), "Fix the parser\n\nDetails here.\n\nCo-authored-by: Kari Nordmann <kari@example.no>");
  assert.equal(squashCommitBody([{ headline: "a", body: "x\n\nCo-Authored-By: GPT 6.2 Sol <bot@openai.com>" }, { headline: "b", body: "" }], true),
    "* a\n\nx\n\n* b");
  assert.equal(squashCommitBody([{ headline: "only", body: "body\n\nCo-authored-by: Gemini 4 Neon <x@google.com>" }], false),
    "body\n\nCo-authored-by: Gemini 4 Neon <x@google.com>", "nothing is stripped while the setting is off");
});
