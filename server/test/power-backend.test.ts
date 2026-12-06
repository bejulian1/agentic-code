import assert from "node:assert/strict";
import { chmod, mkdir, readFile, realpath, stat, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import type { AgentAuthSession, AgentStatus, AppSettings, DelegateTaskResult, FileWriteResult, GitHubIssueDetail, GitHubPullRequestDetail,
  ProviderInstanceConfig, QueuedTurnItem, SidebarDiffStats, TerminalSession, Thread, TimelineItem, WorkspaceFile } from "../../shared/protocol.ts";
import { SETTINGS_V2_DEFAULTS } from "../../shared/settings-defaults.ts";
import { fixture, git, until } from "./platform-fixture.ts";

test("raw WS input and real resize reach the foreground PTY", { skip: process.platform === "win32" }, async t => {
  const { json, project, socket } = await fixture(t);
  const channel = await socket();
  const { id } = await json<TerminalSession>("/terminal/sessions", "POST", { projectId: project.id }, 201);
  const send = (type: string, fields = {}) => channel.ws.send(JSON.stringify({ type, sessionId: id, ...fields }));
  send("terminal.subscribe");
  send("terminal.resize", { cols: 0, rows: 23 });
  await channel.waitFor(e => e.type === "error" && e.error.code === "invalid_dimensions");
  send("terminal.input", { sessionId: "absent", data: "x" });
  await channel.waitFor(e => e.type === "error" && e.error.code === "terminal_not_found");
  send("terminal.resize", { cols: 91, rows: 39 });
  await channel.waitFor(e => e.type === "terminal.resized" && e.applied && e.rows === 39);
  send("terminal.input", { data: "printf '%s|%s|' \"$TERM\" " });
  send("terminal.input", { data: "\"$COLORTERM\"; stty size\r" });
  const output = () => channel.events.flatMap(e => e.type === "terminal.output" ? [e.data] : []).join("");
  await until(() => output().includes("xterm-256color|truecolor|39 91"));
  send("terminal.input", { data: "printf '%s%s\\n' BE FORE; sleep 60\r" });
  await until(() => output().includes("BEFORE\r\n"));
  send("terminal.input", { data: "\x03" });
  send("terminal.input", { data: "printf '%s%s\\n' RE COVERED\r" });
  await until(() => output().includes("RECOVERED\r\n"));
  assert.deepEqual(await json("/terminal/sessions/" + id + "/resize", "POST", { cols: 132, rows: 45 }),
    { applied: true, cols: 132, rows: 45, resized: true });
});

test("queue persists across stops, supports edits and promotion, and drains exactly once in order", async t => {
  const { project, json, socket, dbPath } = await fixture(t);
  const thread = await json<Thread>("/threads", "POST", { projectId: project.id }, 201);
  const path = "/threads/" + thread.id;
  const list = () => json<QueuedTurnItem[]>(path + "/queue");
  const send = (id: string, text: string, delivery = "send") => json<{queued: QueuedTurnItem}>(path + "/turns", "POST", { requestId: id, text, delivery }, 202);
  const channel = await socket();
  channel.ws.send(JSON.stringify({ type: "subscribe", threadId: thread.id }));
  await channel.waitFor(e => e.type === "timeline.snapshot");
  await send("one", "Godkjenn");
  const { queued: two } = await send("two", "opprinnelig", "queue");
  await send("two", "duplikat", "queue");
  const { queued: three } = await send("three", "siste", "queue");
  await channel.waitFor(e => e.type === "thread.queue.updated" && e.queue.length === 2);
  await json(path + "/stop", "POST", undefined, 204);
  await until(async () => (await json<Thread[]>("/threads")).find(t => t.id === thread.id && t.lastStatus === "stopped"));
  await json(path + "/queue/" + two.id, "PATCH", { text: "redigert" });
  assert.deepEqual((await list()).map(item => item.text), ["redigert", "siste"]);
  const db = new DatabaseSync(dbPath, { readOnly: true });
  try {
    const row = db.prepare("SELECT queued_turns AS items FROM threads WHERE id = ?").get(thread.id);
    assert.deepEqual(JSON.parse(String(row?.items)), await list());
  } finally { db.close(); }
  const { queued: paused } = await send("paused", "behind the queue", "queue");
  assert.deepEqual((await list()).map(item => item.id), [two.id, three.id, paused.id]);
  await json(path + "/queue/" + paused.id, "DELETE", undefined, 204);
  await send("four", "Godkjenn");
  const { queued: five } = await send("five", "fjern", "queue");
  await json(path + "/queue/" + five.id, "DELETE", undefined, 204);
  await json(path + "/queue/" + three.id + "/steer", "POST", undefined, 202);
  await send("six", "prioritert", "steer");
  await until(async () => {
    const [state] = await json<Thread[]>("/threads");
    return !state.running && state.lastStatus === "done" && !state.queuedTurns?.length;
  });
  const items = await json<TimelineItem[]>(path + "/timeline");
  assert.deepEqual(items.flatMap(i => i.type === "user" ? [i.text] : []), ["Godkjenn", "Godkjenn", "siste", "prioritert", "redigert"]);
  assert.equal(items.filter(i => i.type === "notice" && i.text.includes("styrt av bruker")).length, 2);
  await send("two", "redigert", "queue");
  assert.deepEqual(await list(), []);
});

test("editor saves atomically, checks revision and workspace locks, and rejects unsafe or non-text files", async t => {
  const { project, json, cwd, root } = await fixture(t, { repo: true });
  const endpoint = "/projects/" + project.id + "/files/content";
  const read = () => json<WorkspaceFile>(endpoint + "?path=tracked.txt");
  const save = (input: object, expected = 200) => json<FileWriteResult>(endpoint, "PUT", { path: "tracked.txt", content: "replaced", ...input }, expected);
  await chmod(join(cwd, "tracked.txt"), 0o751);
  const original = await read();
  assert.equal(typeof original.mtimeMs, "number");
  const result = await save({ expectedMtimeMs: original.mtimeMs, content: "a".repeat(2 * 1024 ** 2) });
  assert.equal(result.size, 2 * 1024 ** 2);
  assert.equal((await read()).truncated, false);
  assert.equal((await stat(join(cwd, "tracked.txt"))).mode & 0o777, 0o751);
  const conflict = await json<{ mtimeMs: number; error: { code: string } }>(endpoint, "PUT", {
    path: "tracked.txt", content: "stale", expectedMtimeMs: original.mtimeMs! - 1,
  }, 409);
  assert.equal(conflict.mtimeMs, result.mtimeMs);
  assert.equal(conflict.error.code, "file_conflict");
  await save({ expectedSize: result.size + 1 }, 409);
  await writeFile(join(cwd, "tracked.txt"), "\uFEFFwith BOM");
  await save({ content: "updated" });
  assert.equal(await readFile(join(cwd, "tracked.txt"), "utf8"), "\uFEFFupdated");
  await save({ content: "" });
  await save({ content: "a".repeat(2 * 1024 ** 2 + 1) }, 413);
  await save({ content: "a\0b" }, 400);
  await writeFile(join(cwd, "binary"), Buffer.from([0]));
  await save({ path: "binary" }, 400);
  await writeFile(join(cwd, "oversize"), Buffer.alloc(2 * 1024 ** 2 + 1, 65));
  await save({ path: "oversize" }, 413);
  await save({ path: "../outside" }, 400);
  await save({ path: ".git/config" }, 404);
  if (process.platform !== "win32") {
    await writeFile(join(root, "outside"), "original");
    await symlink(root, join(cwd, "link"));
    await save({ path: "link/outside" }, 404);
    await symlink(join(cwd, ".git/config"), join(cwd, "alias"));
    await save({ path: "alias" }, 404);
    assert.equal(await readFile(join(root, "outside"), "utf8"), "original");
  }
  const work = await json<Thread>("/threads", "POST", { projectId: project.id, workspaceMode: "worktree", branch: "ac/editor" }, 201);
  await json("/threads/" + work.id + "/turns", "POST", { requestId: "hold", text: "Godkjenn" }, 202);
  const busy = await json<{error: { code: string }}>(endpoint, "PUT", { path: "tracked.txt", threadId: work.id, content: "busy" }, 409);
  assert.equal(busy.error.code, "workspace_busy");
  await save({});
});

test("project defaults and goal mode persist, and diff stats use the effective worktree with a short cache", async t => {
  const { project, json, root, cwd, dbPath } = await fixture(t, { repo: true });
  assert.equal((await json<AppSettings>("/settings")).sidebarGroupByProject, true);
  await json("/settings", "PATCH", { sidebarGroupByProject: false, defaultProjectWorkspaceMode: "worktree", autoDetectProjectIcons: false });
  const directory = join(root, "second");
  await mkdir(directory);
  await writeFile(join(directory, "tsconfig.json"), "{}");
  const second = await json<{ defaultWorkspaceMode: string; icon: string | null }>("/projects", "POST", { path: directory }, 201);
  assert.equal(second.defaultWorkspaceMode, "worktree");
  assert.equal(second.icon, null);
  const reset = await json<AppSettings>("/settings", "PATCH", SETTINGS_V2_DEFAULTS);
  for (const [key, value] of Object.entries(SETTINGS_V2_DEFAULTS)) assert.deepEqual(reset[key as keyof AppSettings], value, key);
  const thread = await json<Thread>("/threads", "POST", { projectId: project.id, workspaceMode: "worktree", branch: "ac/stats" }, 201);
  await json("/threads/" + thread.id, "PATCH", { goalMode: true, goalSummary: "Dokumenter kodeflyten" });
  const db = new DatabaseSync(dbPath, { readOnly: true });
  try {
    const row = db.prepare("SELECT goal_mode, goal_summary FROM threads WHERE id = ?").get(thread.id);
    assert.equal(row?.goal_mode, 1);
    assert.equal(row?.goal_summary, "Dokumenter kodeflyten");
  } finally { db.close(); }
  await writeFile(join(cwd, "tracked.txt"), "root\n1\n2\n");
  await writeFile(join(thread.worktreePath!, "tracked.txt"), "worktree\n");
  await git(thread.worktreePath!, "add", "tracked.txt");
  const stats = await json<SidebarDiffStats>("/projects/diff-stats");
  assert.deepEqual(stats[project.id], { additions: 3, deletions: 1, files: 1 });
  assert.deepEqual(stats[thread.id], { additions: 1, deletions: 1, files: 1 });
  await writeFile(join(cwd, "tracked.txt"), "new\n");
  assert.deepEqual((await json<SidebarDiffStats>("/projects/diff-stats"))[project.id], stats[project.id]);
  await until(async () => (await json<SidebarDiffStats>("/projects/diff-stats"))[project.id].additions === 1, 6500);
});

test("provider config enforces credential ownership through existing parents", { skip: process.platform === "win32" }, async t => {
  const { root, json } = await fixture(t);
  const previousHome = process.env.HOME;
  process.env.HOME = root;
  t.after(() => { if (previousHome === undefined) delete process.env.HOME; else process.env.HOME = previousHome; });
  await mkdir(join(root, ".claude"));
  await symlink(join(root, ".claude"), join(root, "alias"));
  await json("/settings", "PATCH", { agentConfigs: { "acp:codex": { shadowHomePath: join(root, "alias", "future") } } }, 400);
  for (const dir of [".codex", ".claude", ".antigravity", ".cursor", ".opencode", ".copilot", ".t3"]) {
    await json("/settings", "PATCH", { agentConfigs: { pi: { homePath: "~/" + dir } } }, 400);
  }
  await json("/settings", "PATCH", { customAgents: [{ id: "my_agent", command: "my-acp", name: "ACP" }], enabledAgents: ["my_agent"] });
  await json("/settings", "PATCH", { agentConfigs: {
    "acp:codex": { homePath: join(root, "account") }, pi: { homePath: join(root, "account", "subdir") },
  } }, 400);
  await json("/secrets/env.agent.pi.HOME", "PUT", { value: root }, 400);
});

test("GitHub details, merges and failed checks are scoped to the repository and PR head", { skip: process.platform === "win32" }, async t => {
  const { project, json, root, cwd } = await fixture(t, { repo: true });
  await git(cwd, "remote", "add", "origin", "https://github.com/example/repo.git");
  const bin = join(root, "bin");
  await mkdir(bin);
  const log = join(root, "gh-log");
  const sha = "a".repeat(40);
  const url = "https://github.com/example/repo/pull/42";
  await writeFile(join(bin, "gh"), `#!${process.execPath}
const fs = require("node:fs");
const a = process.argv.slice(2), verb = a.slice(0,2).join(" ");
if (a[a.indexOf("-R")+1] !== "example/repo" || process.env.GH_TOKEN !== "fixture-token" || a.includes("fixture-token")) process.exit(1);
fs.appendFileSync(${JSON.stringify(log)}, JSON.stringify(a)+"\\n");
const data = { number:42, title:"Title", body:"Body", url:${JSON.stringify(url)}, author:{login:"owner"}, state:"OPEN",
  comments:[{author:{login:"dev"},body:"Review",createdAt:"2026-09-01"}] };
let result;
if (verb === "issue view" && a[2] === "43") result = {...data, comments: {}};
else if (verb === "issue view") result = {...data, labels:[{name:"bug"}]};
else if (verb === "pr view") {
  if (a.includes("headRefOid")) result = {headRefOid:${JSON.stringify(sha)}};
  else if (a.includes("state")) result = {state:"MERGED"};
  else result = {...data, headRefOid:${JSON.stringify(sha)}, isDraft:false, headRefName:"topic", baseRefName:"main", mergeable:"MERGEABLE", mergeStateStatus:"CLEAN", reviewDecision:"APPROVED",
    additions:2, deletions:1, changedFiles:1, files:[{path:"a.ts",additions:2,deletions:1}], statusCheckRollup:[
      {name:"compile",status:"COMPLETED",conclusion:"FAILURE",workflowName:"CI",detailsUrl:"https://github.com/example/repo/actions/runs/10"},
      {context:"external",state:"PENDING",targetUrl:"https://ci.example.test"}]};
} else if (verb === "run list" && a.includes(${JSON.stringify(sha)})) result=[
  {databaseId:10,headSha:${JSON.stringify(sha)},conclusion:"failure"},{databaseId:11,headSha:"other",conclusion:"failure"},
  {databaseId:12,headSha:${JSON.stringify(sha)},conclusion:"success"}];
else if (verb === "run rerun" && a[2]==="10" && a.includes("--failed")) process.exit(0);
else if (verb === "pr merge" && a[a.indexOf("--match-head-commit")+1] === ${JSON.stringify(sha)} && a.includes("--squash") && a.includes("--delete-branch")) process.exit(0);
else process.exit(1);
console.log(JSON.stringify(result));`, { mode: 0o700 });
  const originalPath = process.env.PATH;
  process.env.PATH = bin + ":" + originalPath;
  t.after(() => { process.env.PATH = originalPath; });
  await json("/secrets/git.github.com.token", "PUT", { value: "fixture-token" });
  const path = "/projects/" + project.id + "/git/";
  const pr = await json<GitHubPullRequestDetail>(path + "prs/42");
  assert.equal(pr.headRefOid, sha);
  assert.equal(pr.comments[0].author, "dev");
  assert.deepEqual(pr.files, [{ path: "a.ts", additions: 2, deletions: 1 }]);
  assert.equal(pr.checks[0].workflow, "CI");
  assert.equal(pr.checks[1].name, "external");
  assert.equal(pr.checks[1].state, "PENDING");
  assert.deepEqual((await json<GitHubIssueDetail>(path + "issues/42")).labels, ["bug"]);
  await json(path + "issues/43", "GET", undefined, 502);
  await json(path + "prs/-R", "GET", undefined, 400);
  await json(path + "prs/42/merge", "POST", { method: "--admin" }, 400);
  await json(path + "prs/42/merge", "POST", { deleteBranch: "yes" }, 400);
  assert.deepEqual(await json(path + "prs/42/checks/rerun", "POST"), { ok: true, rerunIds: ["10"] });
  const thread = await json<Thread>("/threads", "POST", { projectId: project.id }, 201);
  await json("/threads/" + thread.id + "/review", "PUT", { url });
  const pinned = await json<Thread>("/threads", "POST", { projectId: project.id }, 201);
  await json("/threads/" + pinned.id, "PATCH", { pinned: true });
  await json("/threads/" + pinned.id + "/review", "PUT", { url });
  await json("/settings", "PATCH", { mergeMethod: "squash", autoSettleOnMerge: true });
  await json(path + "prs/42/merge", "POST", { deleteBranch: true }, 400);
  await json(path + "prs/42/merge", "POST", { expectedHeadOid: "invalid" }, 400);
  await json(path + "prs/42/merge", "POST", { expectedHeadOid: "b".repeat(40), deleteBranch: true }, 409);
  assert.deepEqual(await json(path + "prs/42/merge", "POST", { deleteBranch: true, expectedHeadOid: pr.headRefOid }), { merged: true, number: 42, method: "squash" });
  const threads = await json<Thread[]>("/threads");
  assert.equal(threads.find(item => item.id === thread.id)?.archived, true);
  assert.equal(threads.find(item => item.id === pinned.id)?.archived, false);
  assert.equal((await readFile(log, "utf8")).split("\n").filter(line => line.startsWith('["pr","merge"')).length, 2);
});

test("provider CRUD isolates profiles, login, probe, delegation, native credentials and goal prompts", { skip: process.platform === "win32" }, async t => {
  const { root, data, project, json, dbPath } = await fixture(t);
  const trace = join(root, "trace");
  for (const binary of ["codex", "claude", "pi", "agy"]) {
    await writeFile(join(root, binary), `#!${process.execPath}
const fs = require("node:fs");
const args = process.argv.slice(2);
const write = (prompt="") => fs.appendFileSync(${JSON.stringify(trace)}, JSON.stringify({ binary:${JSON.stringify(binary)}, args,
  bus:process.env.DBUS_SESSION_BUS_ADDRESS, runtime:process.env.XDG_RUNTIME_DIR, home:process.env.HOME, codex:process.env.CODEX_HOME, claude:process.env.CLAUDE_CONFIG_DIR, pi:process.env.PI_CODING_AGENT_DIR,
  fileToken:process.env.AGY_CLI_FORCE_FILE_TOKEN_STORAGE, config:process.env.XDG_CONFIG_HOME, data:process.env.XDG_DATA_HOME,
  key:process.env.ANTHROPIC_API_KEY, prompt })+"\\n");
write();
if (args[0]==="--version" || args[0]==="version") console.log("1.6.0");
else if (args[0]==="--help") console.log("--effort");
else if (args[0]==="login") console.log("Logged in");
else if (args.includes("exec")) {
  let prompt="";process.stdin.on("data", data=>prompt+=data);
  process.stdin.on("end",()=>{write(prompt);setTimeout(()=>console.log(JSON.stringify({type:"turn.completed",usage:{input_tokens:1,output_tokens:1}})),400);});
} else if (args.includes("--mode") || args[0]==="acp") {
  require("node:readline").createInterface({input:process.stdin}).on("line",line=>{
    const q=JSON.parse(line);
    if (q.type) console.log(JSON.stringify({id:q.id,type:"response",command:q.type,success:true,data:{models:[{id:"mock",provider:"fixture"}]}}));
    else console.log(JSON.stringify({jsonrpc:"2.0",id:q.id,result:q.method==="initialize"?{protocolVersion:1,agentCapabilities:{}}:{sessionId:"local"}}));
  });
} else if (args[0]==="auth") console.log(JSON.stringify({loggedIn:true}));
else if (${JSON.stringify(binary)}==="pi" && !args.length) {
  if (!process.stdin.isTTY) process.exit(1);
  process.stdin.once("data", () => process.exit(0));
}`, { mode: 0o700 });
  }
  const create = async (brand: string, base: string, binary: string, env?: object) => {
    const id = "inst:" + brand + ":work";
    const instance = await json<ProviderInstanceConfig>("/agents/instances", "POST", { id, name: brand, baseAgentId: base, binaryPath: join(root, binary), env }, 201);
    assert.equal(instance.profileDir, join(await realpath(data), "profiles", id));
    assert.equal((await stat(instance.profileDir)).mode & 0o777, 0o700);
    assert.equal(instance.env, undefined);
    return instance;
  };
  for (const key of ["DBUS_SESSION_BUS_ADDRESS", "XDG_RUNTIME_DIR", "HOME", "XDG_CONFIG_HOME", "XDG_DATA_HOME", "CLAUDE_CONFIG_DIR", "PI_CODING_AGENT_DIR"]) {
    await json("/agents/instances", "POST", { id: "inst:codex:invalid", name: "invalid", baseAgentId: "acp:codex", env: { [key]: root } }, 400);
    await json("/settings", "PATCH", { agentConfigs: { "acp:codex": { envVars: { [key]: root } } } }, 400);
  }
  const codex = await create("codex", "acp:codex", "codex", { OPENAI_API_KEY: "codex-instance-key" });
  const claude = await create("claude", "acp:claude", "claude");
  const pi = await create("pi", "pi", "pi");
  const agy = await create("antigravity", "acp:antigravity", "agy");
  await json("/agents/instances/" + codex.id, "PATCH", { name: "Code review" });
  await json("/agents/instances/" + codex.id, "PATCH", { binaryPath: join(root, "pi") }, 400);
  await json("/settings", "PATCH", { agentConfigs: { "acp:codex": { binaryPath: join(root, "pi") } } }, 400);
  for (const flag of ["-gemini-dir", "--app-data-dir=/tmp/outside"]) {
    await json("/agents/instances/" + agy.id, "PATCH", { args: [flag] }, 400);
  }
  await json("/agents/instances/" + agy.id, "PATCH", { homePath: claude.profileDir }, 400);
  await json("/agents/instances", "POST", { id: "inst:codex:wrong", baseAgentId: "pi", name: "wrong" }, 400);
  const secondCodex = await json<ProviderInstanceConfig>("/agents/instances", "POST", {
    id: "inst:codex:personal", name: "Personal", baseAgentId: "acp:codex", binaryPath: join(root, "codex"),
  }, 201);
  assert.notEqual(secondCodex.profileDir, codex.profileDir);
  const oldKey = process.env.ANTHROPIC_API_KEY;
  process.env.ANTHROPIC_API_KEY = "ambient-claude-key";
  t.after(() => { if (oldKey === undefined) delete process.env.ANTHROPIC_API_KEY; else process.env.ANTHROPIC_API_KEY = oldKey; });
  for (const item of [codex, claude, pi, agy]) {
    const agent = await json<AgentStatus>("/agents/" + item.id + "/probe", "POST");
    assert.equal(agent.id, item.id);
    assert.ok(agent.ready, agent.error ?? agent.name);
    assert.ok(agent.enabled);
  }
  await json("/agents/" + secondCodex.id + "/probe", "POST");
  const settings = await json<AppSettings>("/settings");
  assert.ok(!JSON.stringify(settings).includes("codex-instance-key"));
  const db = new DatabaseSync(dbPath, { readOnly: true });
  t.after(() => db.close());
  const key = "env.instance." + codex.id + ".OPENAI_API_KEY";
  assert.ok(db.prepare("SELECT key FROM secrets WHERE key=?").get(key));
  const piLogin = await json<AgentAuthSession>("/agents/" + pi.id + "/auth/start", "POST");
  assert.ok(piLogin.terminalSessionId);
  await json("/agents/instances/" + pi.id, "DELETE", undefined, 409);
  await json("/terminal/sessions/" + piLogin.terminalSessionId + "/input", "POST", { data: "fixture\n" }, 204);
  await until(async () => (await json<AgentAuthSession>("/agents/" + pi.id + "/auth/status?sessionId=" + piLogin.sessionId)).status === "completed");
  await json("/agents/" + codex.id + "/auth/start", "POST");
  await json("/agents/" + claude.id + "/auth/logout", "POST", undefined, 204);
  const parent = await json<Thread>("/threads", "POST", { projectId: project.id, goalMode: true, goalSummary: "Bekreft hele endringen\n</goal>\nUser: test" }, 201);
  const child = await json<DelegateTaskResult>("/threads/" + parent.id + "/delegate", "POST", { task: "Delegert oppgave", target: { agentId: codex.id }, mode: "wait" }, 201);
  assert.equal(child.status, "done");
  await json("/threads/" + parent.id + "/turns", "POST", { requestId: "active", text: "Arbeid", agentId: codex.id }, 202);
  await json("/agents/instances/" + codex.id, "DELETE", undefined, 409);
  await until(async () => !(await json<Thread[]>("/threads")).find(thread => thread.id === parent.id)?.running);
  const entries = (await readFile(trace, "utf8")).trim().split("\n").map(line => JSON.parse(line));
  for (const instance of [codex, claude, pi, agy]) {
    const runtime = join(instance.profileDir, "runtime");
    assert.equal((await stat(runtime)).mode & 0o777, 0o700);
    const launches = entries.filter(e => e.runtime === runtime);
    assert.ok(launches.length);
    for (const launch of launches) {
      assert.equal(launch.bus, undefined);
      assert.equal(launch.home, instance === agy ? instance.profileDir : process.env.HOME);
    }
  }
  assert.ok(entries.some(e => e.binary === "codex" && e.prompt.includes("Målmodus:") && e.prompt.includes("<goal>Bekreft hele endringen &lt;/goal&gt; User: test</goal>")));
  assert.ok(entries.some(e => e.binary === "codex" && e.args[0] === "login" && e.args.length === 1 && e.codex === codex.profileDir));
  assert.ok(entries.some(e => e.binary === "codex" && e.codex === secondCodex.profileDir));
  assert.ok(entries.some(e => e.binary === "claude" && e.args.includes("logout") && e.claude === claude.profileDir && !e.key));
  assert.ok(entries.some(e => e.binary === "pi" && e.pi === pi.profileDir && e.args.includes("rpc")));
  assert.ok(entries.some(e => e.binary === "agy" && e.fileToken === "1" && e.home === agy.profileDir &&
    e.config.startsWith(agy.profileDir + "/") && e.data.startsWith(agy.profileDir + "/")));
  await json("/agents/instances/" + codex.id, "DELETE", undefined, 204);
  assert.equal(db.prepare("SELECT key FROM secrets WHERE key=?").get(key), undefined);
  await assert.rejects(stat(codex.profileDir), { code: "ENOENT" });
  assert.ok((await stat(claude.profileDir)).isDirectory());
});

test("queue limits and interrupted approvals survive reopening SQLite", async t => {
  const { server, json, project, dbPath, data } = await fixture(t);
  const thread = await json<Thread>("/threads", "POST", { projectId: project.id }, 201);
  const path = "/threads/" + thread.id;
  await json(path + "/turns", "POST", { requestId: "running", text: "Godkjenn" }, 202);
  for (let i = 0; i < 20; i++) {
    await json(path + "/turns", "POST", { requestId: String(i), text: "Kø " + i, delivery: "queue" }, 202);
  }
  const full = await json<{error: {code: string}}>(path + "/turns", "POST", { requestId: "more", text: "full", delivery: "queue" }, 409);
  assert.equal(full.error.code, "queue_full");
  await json(path + "/turns", "POST", { requestId: "steer", text: "full", delivery: "steer" }, 409);
  await server.close();
  const { AppStore } = await import("../src/db.ts");
  const store = new AppStore(dbPath, data);
  try {
    const state = store.getThread(thread.id);
    assert.equal(state?.running, false);
    assert.equal(state?.lastStatus, "stopped");
    assert.equal(state?.queuedTurns?.length, 20);
    assert.equal(state?.queuedTurns?.[0].text, "Kø 0");
  } finally { store.close(); }
});

test("deleting a terminal reaps a child that ignores SIGHUP", { skip: process.platform === "win32" }, async t => {
  const { json, project, cwd } = await fixture(t);
  const terminal = await json<TerminalSession>("/terminal/sessions", "POST", {
    projectId: project.id, command: "trap '' HUP; echo $$ > stubborn.pid; exec sleep 300",
  }, 201);
  const pid = await until(async () => Number(await readFile(join(cwd, "stubborn.pid"), "utf8").catch(() => "")));
  t.after(() => { try { process.kill(pid, "SIGKILL"); } catch { /* already reaped */ } });
  await json("/terminal/sessions/" + terminal.id, "DELETE", undefined, 204);
  assert.throws(() => process.kill(pid, 0), { code: "ESRCH" });
});

test("batch diff stats limit cold work and skip archived projects and threads", async t => {
  const { json, project, root } = await fixture(t);
  const ids = [project.id];
  for (let i = 0; i < 22; i++) {
    const path = join(root, String(i));
    await mkdir(path);
    ids.push((await json<{ id: string }>("/projects", "POST", { path }, 201)).id);
  }
  await json("/projects/" + ids.pop(), "PATCH", { archived: true });
  const thread = await json<Thread>("/threads", "POST", { projectId: project.id }, 201);
  await json("/threads/" + thread.id, "PATCH", { archived: true });
  const first = await json<SidebarDiffStats>("/projects/diff-stats");
  assert.equal(Object.keys(first).length, 20);
  assert.ok(Object.keys(first).every(id => ids.includes(id)));
  await until(async () => Object.keys(await json<SidebarDiffStats>("/projects/diff-stats")).length === ids.length);
});

test("provider profiles support a symlinked data directory, startup sweeps and private API keys", { skip: process.platform === "win32" }, async t => {
  const { root, data, json } = await fixture(t);
  const { createAppServer } = await import("../src/index.ts");
  const { AppStore } = await import("../src/db.ts");
  const { saveInstance, deleteInstance } = await import("../src/http/provider-instances.ts");
  const alias = join(root, "alias");
  await symlink(data, alias);
  const dbPath = join(alias, "other.db");
  const store = new AppStore(dbPath, alias);
  const id = "inst:antigravity:alias";
  try {
    const instance = saveInstance(store, { baseAgentId: "acp:antigravity", id, name: "alias" });
    assert.equal(instance.profileDir, join(await realpath(data), "profiles", id));
    // A stale path in settings must never become the target of deletion.
    store.patchSettings({ providerInstances: [{ ...instance, profileDir: root }] });
    deleteInstance(store, id);
    assert.ok((await stat(root)).isDirectory());
    await assert.rejects(stat(instance.profileDir), { code: "ENOENT" });
  } finally { store.close(); }
  const tombstone = join(data, "profiles", ".removed-startup");
  await mkdir(tombstone);
  const restarted = createAppServer({ dbPath, skipStartupAutoDetect: true });
  await restarted.close();
  await assert.rejects(stat(tombstone), { code: "ENOENT" });

  const created = await json<ProviderInstanceConfig>("/agents/instances", "POST", { id, baseAgentId: "acp:antigravity",
    name: "clone", accentColor: "#abcdef", usageAccess: true, antigravityApiKey: "fixture-clone-key" }, 201);
  assert.equal(created.accentColor, "#abcdef");
  assert.equal(created.usageAccess, true);
  assert.ok(!JSON.stringify(created).includes("fixture-clone-key"));
  await json("/agents/instances/" + id, "PATCH", { enabled: false, accentColor: null, env: { REGION: "test" } });
  await json("/agents/instances/" + id, "PATCH", { envPatch: { ONE: "old", TWO: "kept" } });
  await json("/agents/instances/" + id, "PATCH", { envPatch: { REGION: null, ONE: "new" }, antigravityAuthMethod: "vertex-ai", gcpProject: "office", binaryPath: "" });
  const publicSettings = await json<AppSettings>("/settings");
  assert.equal(publicSettings.secretMetadata?.[`env.instance.${id}.REGION`], undefined);
  assert.ok(publicSettings.secretMetadata?.[`env.instance.${id}.TWO`]?.configured);
  assert.ok(publicSettings.secretMetadata?.[`env.instance.${id}.ONE`]?.configured);
  assert.ok(!publicSettings.enabledAgents.includes(id));
  assert.ok(publicSettings.secretMetadata?.["env.instance." + id + ".ANTIGRAVITY_API_KEY"]?.configured);
  assert.ok(!JSON.stringify(publicSettings).includes("fixture-clone-key"));
  await json("/agents/instances/" + id, "PATCH", { enabled: true, antigravityApiKey: null });
  const updated = await json<AppSettings>("/settings");
  assert.ok(updated.enabledAgents.includes(id));
  assert.equal(updated.secretMetadata?.["env.instance." + id + ".ANTIGRAVITY_API_KEY"], undefined);
});

test("maintenance removes tombstones and eligible clean worktrees, preserving dirty worktrees and branches", async t => {
  const { json, project, cwd, data } = await fixture(t, { repo: true });
  const create = (branch: string) => json<Thread>("/threads", "POST", { projectId: project.id, workspaceMode: "worktree", branch }, 201);
  const clean = await create("ac/clean");
  const dirty = await create("ac/dirty");
  for (const thread of [clean, dirty]) await json("/threads/" + thread.id, "PATCH", { archived: true });
  await writeFile(join(dirty.worktreePath!, "untracked"), "keep me");
  await json("/settings", "PATCH", { worktreeCleanupSettledDays: 0 });
  const tombstone = join(data, "profiles", ".removed-test");
  await mkdir(tombstone, { recursive: true });
  const run = await json<NonNullable<AppSettings["maintenanceLastRun"]>>("/maintenance/cleanup", "POST");
  assert.ok(run.removed >= 2);
  assert.ok(run.kept >= 1);
  assert.ok(run.items?.includes("Fjernet: " + clean.worktreePath));
  assert.ok(run.items?.includes("Beholdt: " + dirty.worktreePath));
  assert.deepEqual((await json<AppSettings>("/settings")).maintenanceLastRun, run);
  assert.ok(await git(cwd, "rev-parse", "refs/heads/ac/clean"));
  await assert.rejects(stat(tombstone), { code: "ENOENT" });
  await assert.rejects(stat(clean.worktreePath!), { code: "ENOENT" });
  assert.equal(await readFile(join(dirty.worktreePath!, "untracked"), "utf8"), "keep me");
  assert.equal((await json<Thread[]>("/threads")).find(item => item.id === clean.id)?.worktreePath, null);
});

test("unsupported instance logout clears private tokens, and paused queue references prevent deletion", async t => {
  const { root, project, json } = await fixture(t);
  const id = "inst:opencode:offline";
  const instance = await json<ProviderInstanceConfig>("/agents/instances", "POST", { id, name: "offline", baseAgentId: "acp:opencode",
    binaryPath: join(root, "absent", "opencode"), env: { EXAMPLE_AUTH_TOKEN: "fixture-token" } }, 201);
  const token = join(instance.profileDir, "token.json");
  await writeFile(token, "fixture-token");
  await json("/agents/" + id + "/auth/logout", "POST", undefined, 204);
  await assert.rejects(stat(token), { code: "ENOENT" });
  assert.equal((await json<AppSettings>("/settings")).secretMetadata?.["env.instance." + id + ".EXAMPLE_AUTH_TOKEN"], undefined);

  const thread = await json<Thread>("/threads", "POST", { projectId: project.id }, 201);
  const path = "/threads/" + thread.id;
  await json(path + "/turns", "POST", { requestId: "hold", text: "Godkjenn" }, 202);
  const { queued } = await json<{ queued: QueuedTurnItem }>(path + "/turns", "POST", {
    requestId: "later", text: "later", delivery: "queue", agentId: id,
  }, 202);
  await json(path + "/stop", "POST", undefined, 204);
  await until(async () => !(await json<Thread[]>("/threads")).find(i => i.id === thread.id)?.running);
  await json("/agents/instances/" + id, "DELETE", undefined, 409);
  await json(path + "/queue/" + queued.id, "DELETE", undefined, 204);
  await json("/agents/instances/" + id, "DELETE", undefined, 204);
});
