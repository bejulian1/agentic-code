import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, stat, utimes, writeFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import type { DelegateTaskResult, Project, SubagentSummary, Thread, ThreadDetails, TimelineItem } from "../../shared/protocol.ts";
import { tmpdir } from "node:os";
import { sweepMcpDirectories } from "../src/agents/native-cli.ts";
import { defaultAgentRegistry } from "../src/agents.ts";
import { AppStore } from "../src/db.ts";
import { TurnRunner } from "../src/runner.ts";
import { Subagents } from "../src/subagents.ts";
import { fixture, git, until } from "./platform-fixture.ts";

test("delegation is idempotent, shares the selected workspace and publishes the child result", async t => {
  const { cwd, project, json, socket } = await fixture(t, { repo: true });
  const makeParent = await json<Thread>("/threads", "POST", {
    projectId: project.id, title: "Overordnet", workspaceMode: "worktree", branch: "parent-worktree", permissionMode: "auto",
  }, 201);
  const path = "/threads/" + makeParent.id;
  const ws = await socket();
  ws.ws.send(JSON.stringify({ type: "subscribe", threadId: makeParent.id }));
  await ws.waitFor(event => event.type === "timeline.snapshot");
  const payload = { task: "Undersøk strukturen", title: "Gjennomgang", role: "review", clientRequestId: "request-1" };
  const [first, duplicate] = await Promise.all([
    json<DelegateTaskResult>(path + "/delegate", "POST", { ...payload, mode: "wait" }, 201),
    json<DelegateTaskResult>(path + "/delegate", "POST", { ...payload, mode: "wait", timeoutMs: 1 }, 201),
  ]);
  assert.equal(first.childThreadId, duplicate.childThreadId);
  assert.equal(duplicate.waitTimedOut, true);
  assert.equal(first.status, "done");
  assert.equal(first.waitTimedOut, false);
  assert.ok(first.summary);
  assert.equal(first.isolation, "shared");
  assert.equal(first.role, "review");
  assert.equal(first.worktreePath, makeParent.worktreePath);
  assert.equal(first.branch, "parent-worktree");
  const childPath = "/threads/" + first.childThreadId;
  const details = await json<ThreadDetails>(path + "/details");
  assert.deepEqual(details.children, [((await json<SubagentSummary[]>(path + "/children"))[0])]);
  assert.equal(details.children.length, 1);
  const child = await json<ThreadDetails>(childPath + "/details");
  assert.equal(child.parentThreadId, makeParent.id);
  assert.equal(child.usage.turns, 1);
  assert.ok(child.usage.outputTokens > 0);
  assert.equal(child.checkpoints.length, 1);
  const events = ws.events.filter(event => event.type === "timeline.upsert" && event.item.type === "subagent");
  assert.deepEqual(events.map(event => event.type === "timeline.upsert" && event.item.type === "subagent" && event.item.status), ["running", "done"]);
  assert.equal((await json<TimelineItem[]>(childPath + "/timeline")).find(item => item.type === "user")?.text, payload.task);

  const isolated = await json<DelegateTaskResult>(path + "/delegate", "POST", {
    task: "Eget arbeidstre", isolation: "worktree", branch: "child-worktree", mode: "wait",
  }, 201);
  assert.equal(isolated.branch, "child-worktree");
  assert.notEqual(isolated.worktreePath, makeParent.worktreePath);
  assert.notEqual(isolated.worktreePath, cwd);
  assert.equal(await git(isolated.worktreePath!, "rev-parse", "HEAD"), await git(makeParent.worktreePath!, "rev-parse", "HEAD"));

  let ancestor = path;
  for (let depth = 1; depth <= 3; depth++) {
    const nested = await json<DelegateTaskResult>(ancestor + "/delegate", "POST", {
      task: `Nivå ${depth}`, mode: "wait",
    }, 201);
    ancestor = "/threads/" + nested.childThreadId;
  }
  await json(ancestor + "/delegate", "POST", { task: "For dypt" }, 409);
  await json(path + "/delegate", "POST", { task: "Ukjent", target: { agentId: "absent" } }, 409);
  await json(path + "/delegate", "POST", { task: "Feil modell", target: { modelId: "absent" } }, 400);
  await json(path + "/delegate", "POST", { task: "Ugyldig gren", branch: "branch" }, 400);
});

test("a delegated failure stays on the selected provider and stack icons respect overrides", async t => {
  const { cwd, json, project } = await fixture(t);
  const root = join(cwd, "app");
  await mkdir(root);
  await writeFile(join(root, "package.json"), JSON.stringify({ dependencies: { next: "1", react: "1" } }));
  const detected = await json<Project>("/projects", "POST", { path: root }, 201);
  assert.equal(detected.icon, "nextjs");
  assert.equal((await json<Project>("/projects/" + detected.id, "PATCH", { icon: null })).icon, null);
  const other = join(cwd, "docker");
  await mkdir(other);
  await writeFile(join(other, "Dockerfile"), "");
  assert.equal((await json<Project>("/projects", "POST", { path: other, icon: "go" }, 201)).icon, "go");

  const parent = await json<Thread>("/threads", "POST", { projectId: project.id }, 201);
  const path = "/threads/" + parent.id;
  const failed = await json<DelegateTaskResult>(path + "/delegate", "POST", {
    task: "[simulate-rate-limit]", target: { agentId: "demo" }, mode: "wait",
  }, 201);
  assert.equal(failed.agentId, "demo");
  assert.equal(failed.status, "error");
  assert.match(failed.error ?? "", /bruksgrensen/);
  assert.ok(!(await json<TimelineItem[]>("/threads/" + failed.childThreadId + "/timeline")).some(item => item.type === "model_switch"));
});

test("native Codex and Claude expose MCP with thread credentials and clean up per-turn files", async t => {
  if (process.platform === "win32") return t.skip("The provider fixture uses a Unix shebang.");
  const { json, project, root, request } = await fixture(t);
  const codex = join(root, "codex");
  const claude = join(root, "claude");
  const codexLog = join(root, "codex-observed.json");
  const claudeLog = join(root, "claude-observed.json");
  const codexHome = join(root, "codex-home");
  await mkdir(codexHome);
  await writeFile(join(codexHome, "auth.json"), JSON.stringify({ tokens: { access_token: "fixture-codex" } }));
  const bridgeCalls = `
    const call = async (name, args = {}) => {
      const response = await fetch(url, {
        method: "POST", headers: { Authorization: authorization, "Content-Type": "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }),
      });
      return (await response.json()).result;
    };
    const capability = await call("orchestrator_capabilities");
    const described = JSON.parse(capability.content[0].text);
    const html = await call("html_render", { html: "<svg></svg>", title: "Diagram", height: 120 });
    const rejected = await call("html_render", { html: "å".repeat(140_000) });
    const hidden = await call("task_status", { taskId: "unrelated" });
    const spawned = await call("delegate_task", {
      task: "Ventende oppgave", target: { agentId: "demo" }, clientRequestId: "first-child",
    });
    const child = JSON.parse(spawned.content[0].text);
    const canceled = await call("task_cancel", { childThreadId: child.childThreadId });
    const details = await call("ac_thread_details");
  `;
  await writeFile(codex, `#!/usr/bin/env node
import { writeFileSync } from "node:fs";
const args = process.argv.slice(2);
if (args[0] === "--version") { console.log("codex-cli 0.131.0"); process.exit(0); }
for await (const chunk of process.stdin) {}
const url = JSON.parse(args.find(value => value.startsWith("mcp_servers.agentic_code_threads.url=")).split("=").slice(1).join("="));
const authorization = "Bearer " + process.env.AGENTIC_CODE_MCP_TOKEN;
${bridgeCalls}
writeFileSync(${JSON.stringify(codexLog)}, JSON.stringify({
  excludesSecrets: args.includes('shell_environment_policy.exclude=["AGENTIC_CODE_MCP_*"]'),
  userMcp: args.some(arg => arg.startsWith("mcp_servers.Custom.")),
  url, described, child, details: JSON.parse(details.content[0].text), htmlOk: !html.isError, rejected: rejected.isError,
  hidden: hidden.isError, canceled: !canceled.isError, profile: process.env.CODEX_HOME,
  otherCredential: !!process.env.ANTHROPIC_API_KEY, tokenInArgs: args.some(arg => arg.includes(process.env.AGENTIC_CODE_MCP_TOKEN)),
}));
console.log(JSON.stringify({ type: "item.completed", item: { type: "agent_message", id: "msg", text: "Codex ferdig" } }));
console.log(JSON.stringify({ type: "turn.completed", usage: { input_tokens: 10, output_tokens: 4 } }));
`, { mode: 0o700 });
  await writeFile(claude, `#!/usr/bin/env node
import { readFileSync, statSync, writeFileSync } from "node:fs";
const args = process.argv.slice(2);
if (args[0] === "--version") { console.log("claude 2.1.0"); process.exit(0); }
if (args[0] === "auth") { console.log(JSON.stringify({ loggedIn: true })); process.exit(0); }
if (args[0] === "--help") { console.log("--effort <level> (low, medium, high, xhigh, max)"); process.exit(0); }
for await (const chunk of process.stdin) {}
const config = args[args.indexOf("--mcp-config") + 1];
const { url, headers } = JSON.parse(readFileSync(config, "utf8")).mcpServers["agentic-code-threads"];
const authorization = headers.Authorization;
${bridgeCalls}
writeFileSync(${JSON.stringify(claudeLog)}, JSON.stringify({ config, mode: statSync(config).mode & 0o777,
  allowedTools: args[args.indexOf("--allowedTools") + 1],
  userMcp: !!JSON.parse(readFileSync(config, "utf8")).mcpServers.Custom,
  described, effort: args[args.indexOf("--effort") + 1], ownKey: !!process.env.ANTHROPIC_API_KEY, otherCredential: !!process.env.CODEX_HOME || !!process.env.OPENAI_API_KEY,
  tokenInArgs: args.some(arg => arg.includes(authorization)) }));
console.log(JSON.stringify({ type: "result", subtype: "success", result: "Claude ferdig", usage: { input_tokens: 6, output_tokens: 3 } }));
`, { mode: 0o700 });

  await json("/settings", "PATCH", {
    enabledAgents: ["demo", "acp:codex", "acp:claude-code"], agentConfigs: {
      "acp:codex": { binaryPath: codex, shadowHomePath: codexHome, envVars: { OPENAI_API_KEY: "fixture-openai" } },
      "acp:claude-code": { binaryPath: claude, envVars: { ANTHROPIC_API_KEY: "fixture-anthropic" } },
    },
  });
  for (const id of ["acp:codex", "acp:claude-code"]) {
    const probed = await json<{ ready: boolean; driverMode: string; error: string }>(`/agents/${id}/probe`, "POST");
    assert.equal(probed.ready, true, probed.error);
    assert.equal(probed.driverMode, "native-cli");
  }
  await json("/mcp-servers", "POST", { name: "Custom", transport: "http", url: "http://localhost/mcp" }, 201);
  const parent = await json<Thread>("/threads", "POST", { projectId: project.id, permissionMode: "ask", agentId: "acp:codex" }, 201);
  const path = "/threads/" + parent.id;
  await json(path + "/turns", "POST", { requestId: "from-codex", text: "Sjekk verktøyene" }, 202);
  const log = await until(() => readFile(codexLog, "utf8").then(JSON.parse).catch(() => undefined));
  assert.equal(log.described.parentThreadId, parent.id);
  assert.equal(log.described.inheritedAgentId, "acp:codex");
  assert.ok(log.described.providers.some((provider: { id: string }) => provider.id === "acp:claude-code"));
  assert.equal(log.profile, codexHome);
  assert.equal(log.otherCredential, false);
  assert.equal(log.tokenInArgs, false);
  assert.equal(log.excludesSecrets, true);
  assert.equal(log.userMcp, false);
  assert.equal(log.htmlOk, true);
  assert.equal(log.rejected, true);
  assert.equal(log.hidden, true);
  assert.equal(log.canceled, true);
  const shown = (await json<TimelineItem[]>(path + "/timeline")).find(item => item.type === "html_preview");
  assert.deepEqual(shown?.type === "html_preview" && [shown.html, shown.height, shown.title], ["<svg></svg>", 120, "Diagram"]);
  await until(async () => (await json<SubagentSummary[]>(path + "/children")).some(child => child.status === "stopped"));
  assert.equal((await request("/internal/mcp", "POST", {})).status, 401);

  const result = await json<DelegateTaskResult>(path + "/delegate", "POST", {
    task: "Bruk Claude", target: { agentId: "acp:claude-code", reasoningEffort: "xhigh" }, mode: "wait",
  }, 201);
  const second = JSON.parse(await readFile(claudeLog, "utf8"));
  assert.equal(result.status, "done");
  assert.equal(result.summary, "Claude ferdig");
  assert.equal(second.described.inheritedAgentId, "acp:claude-code");
  assert.equal(second.described.parentThreadId, result.childThreadId);
  assert.equal(second.ownKey, true);
  assert.equal(second.otherCredential, false);
  assert.equal(second.tokenInArgs, false);
  assert.equal(second.allowedTools, "mcp__agentic-code-threads__*");
  assert.equal(second.userMcp, false);
  assert.equal(second.mode, 0o600);
  assert.equal(second.effort, "xhigh");
  await assert.rejects(stat(second.config), { code: "ENOENT" });
  await json("/settings", "PATCH", { fallbackAgentId: "acp:claude-code" });
  const limited = await json<DelegateTaskResult>(path + "/delegate", "POST", {
    task: "[simulate-rate-limit]", target: { agentId: "demo" }, mode: "wait",
  }, 201);
  assert.equal(limited.status, "error");
  assert.equal(limited.agentId, "demo");
  const failedTimeline = await json<TimelineItem[]>(`/threads/${limited.childThreadId}/timeline`);
  assert.ok(!failedTimeline.some(item => item.type === "model_switch"));
});

test("ACP adapters without HTTP receive a stdio transport to the same authenticated MCP bridge", async t => {
  const { json, root, project } = await fixture(t);
  const mock = join(root, "stdio-adapter.cjs");
  const resultFile = join(root, "protocol-version");
  await writeFile(mock, `
    const { createInterface } = require("node:readline");
    const { spawn } = require("node:child_process");
    const { writeFileSync } = require("node:fs");
    let server;
    createInterface({ input: process.stdin }).on("line", line => {
      const rpc = JSON.parse(line);
      const respond = result => console.log(JSON.stringify({ jsonrpc: "2.0", id: rpc.id, result }));
      if (rpc.method === "initialize") respond({ protocolVersion: 1, agentCapabilities: {} });
      if (rpc.method === "session/new") { server = rpc.params.mcpServers[0]; respond({ sessionId: "session" }); }
      if (rpc.method === "session/prompt") {
        const relay = spawn(server.command, server.args, { env: Object.fromEntries(server.env.map(({ name, value }) => [name, value])) });
        relay.stdin.write(JSON.stringify({ jsonrpc: "2.0", method: "initialize", id: 1, params: { protocolVersion: "2025-03-26" } }) + "\\n");
        createInterface({ input: relay.stdout }).once("line", line => {
          writeFileSync(${JSON.stringify(resultFile)}, JSON.parse(line).result.protocolVersion);
          relay.stdin.end();
          respond({ stopReason: "end_turn" });
        });
      }
    });
  `);
  await json("/settings", "PATCH", { customAgents: [{ id: "stdio-acp", name: "ACP uten HTTP", command: process.execPath, args: [mock] }] });
  const thread = await json<Thread>("/threads", "POST", { projectId: project.id, agentId: "stdio-acp" }, 201);
  await json(`/threads/${thread.id}/turns`, "POST", { requestId: "stdio", text: "Koble til" }, 202);
  assert.equal(await until(() => readFile(resultFile, "utf8").catch(() => undefined)), "2025-03-26");
});

test("deletion and parent cancellation follow active descendants through an idle child", async t => {
  const { json, project } = await fixture(t);
  const root = await json<Thread>("/threads", "POST", { projectId: project.id, agentId: "demo" }, 201);
  const path = "/threads/" + root.id;
  const child = await json<DelegateTaskResult>(path + "/delegate", "POST", { task: "Les", mode: "wait" }, 201);
  const grandchild = await json<DelegateTaskResult>(`/threads/${child.taskId}/delegate`, "POST", { task: "Godkjenn" }, 201);
  await json(path, "DELETE", undefined, 409);
  const turn = await json<{ turnId: string }>(path + "/turns", "POST", { requestId: "root", text: "Godkjenn" }, 202);
  await json(path + "/cancel", "POST", { turnId: "gammel-tur" }, 204);
  assert.ok((await json<Thread[]>("/threads")).find(thread => thread.id === grandchild.taskId)?.running);
  await json(path + "/cancel", "POST", { turnId: turn.turnId }, 204);
  await until(async () => {
    const threads = await json<Thread[]>("/threads");
    return threads.find(thread => thread.id === grandchild.taskId)?.lastStatus === "stopped" && threads.every(thread => !thread.running);
  });
  await json(path, "DELETE", undefined, 204);
});

test("concurrent delegation respects both breadth limits and ask mode refuses worktrees", async t => {
  const { json, request, project, cwd } = await fixture(t, { repo: true });
  const root = await json<Thread>("/threads", "POST", { projectId: project.id, agentId: "demo", permissionMode: "ask" }, 201);
  const delegate = (parent: string) => request(`/threads/${parent}/delegate`, "POST", { task: "Godkjenn" });
  await json(`/threads/${root.id}/delegate`, "POST", { task: "Isoler", isolation: "worktree", branch: "ac/forbudt" }, 403);
  assert.equal(await git(cwd, "branch", "--list", "ac/forbudt"), "");
  const direct = await Promise.all(Array.from({ length: 9 }, () => delegate(root.id)));
  assert.deepEqual(direct.map(response => response.status).sort(), [...Array(8).fill(201), 409]);
  const [a, b] = await Promise.all(direct.filter(response => response.ok).slice(0, 2).map(response => response.json()));
  const nested = await Promise.all(Array.from({ length: 10 }, (_, index) => delegate(index % 2 ? a.taskId : b.taskId)));
  assert.deepEqual(nested.map(response => response.status).sort(), [...Array(8).fill(201), 409, 409]);
});

test("a failed worktree setup rolls back the checkout and its new branch", async t => {
  const { json, cwd, project } = await fixture(t, { repo: true });
  const thread = await json<Thread>("/threads", "POST", { projectId: project.id, permissionMode: "auto" }, 201);
  await json("/settings", "PATCH", { worktreeSetupScript: "exit 1" });
  const branch = "ac/oppsett";
  await json(`/threads/${thread.id}/delegate`, "POST", { task: "Test", isolation: "worktree", branch }, 409);
  assert.equal(await git(cwd, "branch", "--list", branch), "");
  assert.doesNotMatch(await git(cwd, "worktree", "list", "--porcelain"), /ac\/oppsett/);
  await json("/settings", "PATCH", { worktreeSetupScript: "" });
  assert.equal((await json<DelegateTaskResult>(`/threads/${thread.id}/delegate`, "POST",
    { task: "Prøv igjen", mode: "wait", isolation: "worktree", branch }, 201)).status, "done");
});

test("Pi removes the MCP environment before checking extension support or parsing configuration", async () => {
  const { default: register } = await import("../src/agents/pi-mcp.mjs");
  const previous = process.env.AGENTIC_CODE_PI_MCP_SERVERS;
  try {
    process.env.AGENTIC_CODE_PI_MCP_SERVERS = "ugyldig";
    register({});
    assert.equal(process.env.AGENTIC_CODE_PI_MCP_SERVERS, undefined);
    process.env.AGENTIC_CODE_PI_MCP_SERVERS = '[]';
    register({ registerMcpServer() {} });
    assert.equal(process.env.AGENTIC_CODE_PI_MCP_SERVERS, undefined);
  } finally {
    if (previous === undefined) delete process.env.AGENTIC_CODE_PI_MCP_SERVERS;
    else process.env.AGENTIC_CODE_PI_MCP_SERVERS = previous;
  }
});

test("task_cancel stops follow-up turns and HTML preview quotas persist across turns", async t => {
  const directory = await mkdtemp(join(tmpdir(), "ac-child-test-"));
  const store = new AppStore(":memory:", directory);
  const project = store.createProject({ path: directory });
  const root = store.createThread({ projectId: project.id, agentId: "demo" });
  const runner = new TurnRunner(store);
  const tasks = new Subagents(store, runner, defaultAgentRegistry, async input => store.createThread(input),
    () => {}, () => {}, assert.fail);
  t.after(async () => { await runner.close(); store.close(); await rm(directory, { recursive: true, force: true }); });
  const child = await tasks.delegate(root.id, { task: "Les", mode: "wait" });
  const render = () => tasks.renderHtml(child.taskId, { html: "<p>Resultat</p>" });
  for (let turn = 0; turn < 5; turn++) {
    runner.startTurn(child.taskId, { requestId: String(turn), text: "Godkjenn" });
    assert.equal(tasks.status(root.id, child.taskId).running, true);
    for (let i = 0; i < (turn === 4 ? 2 : 12); i++) render();
    assert.throws(render, /12 HTML-forhåndsvisninger per tur og 50 per tråd/);
    tasks.cancel(root.id, child.taskId);
    await runner.waitForIdle(child.taskId);
    assert.equal(tasks.status(root.id, child.taskId).status, "stopped");
  }
  assert.equal(store.getTimeline(child.taskId).filter(item => item.type === "html_preview").length, 50);
});

test("native CLI selection prefers the official executable and keeps adapter identity separate", async t => {
  if (process.platform === "win32") return t.skip("The provider fixture uses a Unix shebang.");
  const { root, json } = await fixture(t);
  const directory = join(root, "providers");
  await mkdir(directory);
  const native = join(directory, "codex");
  const adapter = join(directory, "codex-acp");
  await writeFile(native, `#!${process.execPath}
if (process.argv[2] === "--version") console.log("codex 2.0.0");
else if (process.argv[2] === "login" && process.env.TEST_LOGIN) console.log("Logged in");
`, { mode: 0o700 });
  await writeFile(adapter, `#!${process.execPath}
if (process.argv[2] === "--version") { console.log("adapter 1.0.0"); process.exit(0); }
const { createInterface } = require("node:readline");
createInterface({ input: process.stdin }).on("line", line => {
  const { id, method } = JSON.parse(line);
  const result = method === "initialize" ? { protocolVersion: 1, agentCapabilities: {} } : { sessionId: "adapter" };
  console.log(JSON.stringify({ jsonrpc: "2.0", id, result }));
});
`, { mode: 0o700 });
  async function probe(loggedIn: boolean, binaryPath?: string) {
    await json("/settings", "PATCH", { agentConfigs: { "acp:codex": {
      binaryPath, shadowHomePath: directory, envVars: { PATH: directory, TEST_LOGIN: loggedIn ? "yes" : "" },
    } } });
    return json<{ ready: boolean; driverMode: string; version: string; accountLabel?: string }>("/agents/acp:codex/probe", "POST");
  }
  const official = await probe(true);
  assert.ok(official.ready);
  assert.equal(official.driverMode, "native-cli");
  assert.equal(official.version, "codex 2.0.0");
  assert.ok(official.accountLabel);
  for (const result of [await probe(false), await probe(true, adapter)]) {
    assert.ok(result.ready);
    assert.equal(result.driverMode, "acp");
    assert.equal(result.version, "adapter 1.0.0");
    assert.equal(result.accountLabel, undefined);
  }
});

test("startup cleanup removes abandoned MCP files while another server owns its config", async t => {
  const directory = await mkdtemp(join(tmpdir(), "ac-sweep-test-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const stale = await mkdtemp(join(directory, "agentic-code-mcp-"));
  const orphan = await mkdtemp(join(directory, "agentic-code-mcp-2147483647-"));
  const active = await mkdtemp(join(directory, `agentic-code-mcp-${process.pid}-`));
  for (const path of [stale, orphan, active]) await writeFile(join(path, "servers.json"), "{}");
  await utimes(stale, new Date(0), new Date(0));
  sweepMcpDirectories(directory);
  for (const path of [stale, orphan]) await assert.rejects(stat(path), { code: "ENOENT" });
  assert.equal(await readFile(join(active, "servers.json"), "utf8"), "{}");
});
