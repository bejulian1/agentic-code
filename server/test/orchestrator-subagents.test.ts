import assert from "node:assert/strict";
import { mkdir, readFile, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import type { DelegateTaskResult, Project, SubagentSummary, Thread, ThreadDetails, TimelineItem } from "../../shared/protocol.ts";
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
  const parent = await json<Thread>("/threads", "POST", { projectId: project.id, agentId: "acp:codex" }, 201);
  const path = "/threads/" + parent.id;
  await json(path + "/turns", "POST", { requestId: "from-codex", text: "Sjekk verktøyene" }, 202);
  const log = await until(() => readFile(codexLog, "utf8").then(JSON.parse).catch(() => undefined));
  assert.equal(log.described.parentThreadId, parent.id);
  assert.equal(log.described.inheritedAgentId, "acp:codex");
  assert.ok(log.described.providers.some((provider: { id: string }) => provider.id === "acp:claude-code"));
  assert.equal(log.profile, codexHome);
  assert.equal(log.otherCredential, false);
  assert.equal(log.tokenInArgs, false);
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
