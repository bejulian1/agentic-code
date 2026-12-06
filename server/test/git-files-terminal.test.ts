import assert from "node:assert/strict";
import { mkdir, readFile, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import type { GitBranches, GitCommit, GitStatusSummary, TerminalSession, Thread, WorkspaceEntry, WorkspaceFile } from "../../shared/protocol.ts";
import { fixture, git, until } from "./platform-fixture.ts";

test("Git branches, sync, log, discard and worktree deletion are scoped to the workspace", async t => {
  const { root, cwd, project, json } = await fixture(t, { repo: true });
  const remote = join(root, "remote.git");
  await git(root, "init", "--bare", remote);
  await git(cwd, "remote", "add", "origin", remote);
  await git(cwd, "push", "-u", "origin", "main");
  await git(cwd, "symbolic-ref", "refs/remotes/origin/HEAD", "refs/remotes/origin/main");
  const path = "/projects/" + project.id + "/git/";
  const branches = await json<GitBranches>(path + "branches");
  assert.deepEqual(branches, { local: ["main"], remote: ["origin/main"], current: "main", ahead: 0, behind: 0, defaultBranch: "main" });
  const log = await json<GitCommit[]>(path + "log?limit=1");
  assert.equal(log[0].subject, "Initial commit");
  assert.ok(log[0].refs.includes("origin/main"));
  assert.match(log[0].sha, /^[a-f\d]+$/);
  await json(path + "log?limit=0", "GET", undefined, 400);
  await json(path + "checkout", "POST", { branch: "--force" }, 400);
  await json(path + "checkout", "POST", { branch: "feature", create: true, startPoint: "main" }, 204);
  await json(path + "sync", "POST", { action: "push", setUpstream: true }, 204);
  await json(path + "sync", "POST", { action: "fetch" }, 204);
  await json(path + "sync", "POST", { action: "pull" }, 204);
  const work = await json<Thread>("/threads", "POST", { projectId: project.id, workspaceMode: "worktree", branch: "ac/thread" }, 201);
  const inThread = (action: string) => path + action + "?threadId=" + work.id;
  await json(inThread("checkout"), "POST", { branch: "ac/another", create: true, startPoint: "main" }, 204);
  assert.equal((await json<GitBranches>(inThread("branches"))).current, "ac/another");
  assert.equal((await json<GitBranches>(path + "branches")).current, "feature");
  await writeFile(join(work.worktreePath!, "tracked.txt"), "modified\n");
  await writeFile(join(work.worktreePath!, "new.txt"), "untracked\n");
  await writeFile(join(work.worktreePath!, "added.txt"), "staged\n");
  await git(work.worktreePath!, "add", "added.txt");
  await json(inThread("discard"), "POST", { paths: ["tracked.txt", "new.txt", "added.txt"], untracked: true }, 204);
  assert.equal(await readFile(join(work.worktreePath!, "tracked.txt"), "utf8"), "original\n");
  await assert.rejects(readFile(join(work.worktreePath!, "new.txt")), { code: "ENOENT" });
  await assert.rejects(readFile(join(work.worktreePath!, "added.txt")), { code: "ENOENT" });
  await json(inThread("discard"), "POST", { paths: ["../outside"] }, 400);
  await json(path + "worktree", "DELETE", { path: cwd, force: true }, 409);
  const manual = join(root, "project-worktrees", "manual");
  await git(cwd, "worktree", "add", "-b", "manual", manual);
  const unmanaged = await json<{ error: { code: string } }>(path + "worktree", "DELETE", { path: manual, force: true }, 409);
  assert.equal(unmanaged.error.code, "git_conflict");
  await git(cwd, "worktree", "remove", manual);
  await writeFile(join(work.worktreePath!, "dirty.txt"), "dirty\n");
  // Without force a dirty worktree is refused with its own code, so the UI can offer a second, forced confirm.
  const dirty = await json<{ error: { code: string; message: string } }>(inThread("worktree"), "DELETE", { path: work.worktreePath }, 409);
  assert.equal(dirty.error.code, "worktree_dirty");
  assert.match(dirty.error.message, /ikke er committet/);
  await json(inThread("worktree"), "DELETE", { path: work.worktreePath, force: true }, 204);
  const [detached] = await json<Thread[]>("/threads?projectId=" + project.id);
  assert.equal(detached.worktreePath, null);
  const status = await json<GitStatusSummary>(path + "status");
  assert.equal(status.worktrees.length, 1);
});

test("file listings, mentions and previews stay inside the project or thread worktree", async t => {
  const { root, cwd, project, json } = await fixture(t, { repo: true });
  const relative = "src/velkomst.ts";
  await mkdir(join(cwd, "src"));
  await mkdir(join(cwd, "node_modules"));
  await writeFile(join(cwd, "node_modules", "ignored.js"), "ignored");
  await writeFile(join(cwd, relative), "const navn = 'Åse';\n");
  await writeFile(join(cwd, "big.txt"), "æ".repeat(300_000));
  await writeFile(join(cwd, "binary"), Buffer.from([0, 1, 2]));
  await writeFile(join(cwd, "sample.png"), Buffer.from([137, 80, 78, 71]));
  await writeFile(join(root, "outside.txt"), "outside");
  if (process.platform !== "win32") await symlink(join(root, "outside.txt"), join(cwd, "escape.txt"));
  const path = "/projects/" + project.id;
  const list = await json<WorkspaceEntry[]>(path + "/files");
  assert.ok(list.some(entry => entry.relativePath === relative && entry.kind === "file"));
  assert.ok(list.every(entry => !entry.relativePath.includes(".git") && !entry.relativePath.startsWith("node_modules") && entry.name !== "escape.txt"));
  const shallow = await json<WorkspaceEntry[]>(path + "/files?depth=1");
  assert.ok(shallow.every(entry => !entry.relativePath.includes("/")));
  const deep = Array.from({ length: 25 }, (_, i) => "sub" + i).join("/");
  await mkdir(join(cwd, deep), { recursive: true });
  await writeFile(join(cwd, deep, "deep-needle"), "found");
  await writeFile(join(cwd, ".gitignore"), "ignored-needle\n");
  await writeFile(join(cwd, "ignored-needle"), "ignored");
  const deepResults = await json<WorkspaceEntry[]>(path + "/files/search?q=needle");
  assert.deepEqual(deepResults.map(entry => entry.relativePath), [deep + "/deep-needle"]);
  const folderResults = await json<WorkspaceEntry[]>(path + "/files/search?q=sub0");
  assert.ok(folderResults.some(entry => entry.relativePath === "sub0" && entry.kind === "dir"));
  const found = await json<WorkspaceEntry[]>(path + "/files/search?q=vkt");
  assert.ok(found.some(entry => entry.relativePath === relative));
  const text = await json<WorkspaceFile>(path + "/file?path=" + relative);
  assert.equal(text.language, "typescript");
  assert.equal(text.lineCount, 2);
  assert.match(text.text!, /Åse/);
  const large = await json<WorkspaceFile>(path + "/file?path=big.txt");
  assert.ok(large.truncated && Buffer.byteLength(large.text!) <= 512 * 1024);
  assert.equal((await json<WorkspaceFile>(path + "/file?path=binary")).kind, "binary");
  assert.equal((await json<WorkspaceFile>(path + "/file?path=sample.png")).kind, "image");
  await json(path + "/file?path=../outside.txt", "GET", undefined, 400);
  await json(path + "/file?path=%2Fetc%2Fpasswd", "GET", undefined, 400);
  await json(path + "/file?path=.git/config", "GET", undefined, 404);
  await json(path + "/file?path=escape.txt", "GET", undefined, 404);
  const thread = await json<Thread>("/threads", "POST", { projectId: project.id, workspaceMode: "worktree", branch: "ac/files" }, 201);
  await writeFile(join(thread.worktreePath!, "worktree-only.txt"), "isolated");
  assert.equal((await json<WorkspaceFile>(path + "/file?path=worktree-only.txt&threadId=" + thread.id)).text, "isolated");
  await json(path + "/file?path=worktree-only.txt", "GET", undefined, 404);
});

test("terminal keeps shell state, replays bounded output and interrupts a foreground process", { skip: process.platform === "win32" }, async t => {
  const { project, cwd, json, socket } = await fixture(t);
  const thread = await json<Thread>("/threads", "POST", { projectId: project.id }, 201);
  const first = await socket();
  first.ws.send(JSON.stringify({ type: "subscribe", threadId: thread.id }));
  await first.waitFor(event => event.type === "timeline.snapshot");
  const session = await json<TerminalSession>("/terminal/sessions", "POST", { threadId: thread.id }, 201);
  assert.equal(session.cwd, cwd);
  const endpoint = "/terminal/sessions/" + session.id;
  const input = (data: string) => json(endpoint + "/input", "POST", { data }, 204);
  await input("printf 'ACTIVE_SHELL=%s\\n' \"$SHELL\"\n");
  await first.waitFor(event => event.type === "terminal.output" && event.data.includes("ACTIVE_SHELL=" + session.shell));
  await json(endpoint + "/resize", "POST", { cols: 0, rows: 32 }, 400);
  const resize = await json<{ resized: boolean }>(endpoint + "/resize", "POST", { cols: 95, rows: 33 });
  if (resize.resized) {
    await input("stty size\n");
    await first.waitFor(event => event.type === "terminal.output" && event.data.includes("33 95"));
  }
  await input("AC_SESSION_VAR=state-kept\n");
  await input("printf '%s-%s\\n' \"$AC_SESSION_VAR\" verified\n");
  await first.waitFor(event => event.type === "terminal.output" && event.data.includes("state-kept-verified"));
  await input("head -c 70000 /dev/zero | tr '\\0' x; echo REPLAY_END\n");
  await until(() => first.events.filter(event => event.type === "terminal.output").map(event => event.data).join("").includes("xREPLAY_END"));
  first.ws.terminate();
  const second = await socket();
  second.ws.send(JSON.stringify({ type: "terminal.subscribe", sessionId: session.id }));
  const replay = await second.waitFor(event => event.type === "terminal.output" && event.replay === true);
  assert.equal(replay.type, "terminal.output");
  assert.ok(Buffer.byteLength(replay.data) <= 64 * 1024);
  assert.match(replay.data, /REPLAY_END/);
  await input("printf '%s-%s\\n' LONG START; sleep 30; echo LATE\n");
  await second.waitFor(event => event.type === "terminal.output" && event.data.includes("LONG-START"));
  await json(endpoint + "/interrupt", "POST", undefined, 204);
  await input("printf '%s-%s\\n' AFTER INTERRUPT\n");
  await second.waitFor(event => event.type === "terminal.output" && event.data.includes("AFTER-INTERRUPT"));
  assert.deepEqual((await json<TerminalSession[]>("/terminal/sessions?threadId=" + thread.id)).map(({ id }) => id), [session.id]);
  await input("exit 7\n");
  const exited = await second.waitFor(event => event.type === "terminal.exit" && event.exitCode === 7);
  assert.equal(exited.type, "terminal.exit");
  await json(endpoint, "DELETE", undefined, 204);
  assert.deepEqual(await json("/terminal/sessions?threadId=" + thread.id), []);
});

test("PR helper sends the host token to gh and returns a structured response when gh is absent", { skip: process.platform === "win32" }, async t => {
  const { root, cwd, project, json } = await fixture(t, { repo: true });
  await git(cwd, "remote", "add", "origin", "https://github.com/example/repository.git");
  const toolsPath = join(root, "bin");
  await mkdir(toolsPath);
  const originalPath = process.env.PATH;
  t.after(() => { process.env.PATH = originalPath; });
  const gitBinary = await import("../src/agents/runtime.ts").then(({ findCommands }) => findCommands(["git"], process.env));
  assert.ok(gitBinary[0]);
  await symlink(gitBinary[0], join(toolsPath, "git"));
  process.env.PATH = toolsPath;
  const endpoint = "/projects/" + project.id + "/git/pr";
  const absent = await json<{ error: { code: string } }>(endpoint, "POST", { title: "Test" }, 501);
  assert.equal(absent.error.code, "gh_unavailable");
  await writeFile(join(toolsPath, "gh"), `#!${process.execPath}
    if (process.argv.slice(2).join(" ") !== "pr create --title Test --body Beskrivelse --base main --draft" ||
      process.env.GH_TOKEN !== "token-for-pr-test") process.exit(2);
    console.log("https://github.com/example/repository/pull/42");
  `, { mode: 0o700 });
  await json("/secrets/git.github.com.token", "PUT", { value: "token-for-pr-test" });
  assert.deepEqual(await json(endpoint, "POST", { title: "Test", body: "Beskrivelse", base: "main", draft: true }, 201),
    { url: "https://github.com/example/repository/pull/42" });
});

test("closing the server stops terminal descendants", { skip: process.platform !== "linux" }, async t => {
  const { project, server, json, socket } = await fixture(t);
  const channel = await socket();
  const session = await json<TerminalSession>("/terminal/sessions", "POST", {
    projectId: project.id, command: "printf 'CHILD=%s\\n' \"$$\"; exec sleep 30",
  }, 201);
  channel.ws.send(JSON.stringify({ type: "terminal.subscribe", sessionId: session.id }));
  const output = await channel.waitFor(event => event.type === "terminal.output" && /CHILD=\d+/.test(event.data));
  assert.equal(output.type, "terminal.output");
  const pid = Number(/CHILD=(\d+)/.exec(output.data)![1]);
  await server.close();
  await until(async () => {
    const state = await readFile(`/proc/${pid}/stat`, "utf8").catch(() => undefined);
    return state === undefined || /^\d+ \(.*\) Z /.test(state);
  }, 1000);
});
