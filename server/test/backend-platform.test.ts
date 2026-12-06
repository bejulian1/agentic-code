import assert from "node:assert/strict";
import { readFile, stat, writeFile, mkdir } from "node:fs/promises";
import { createServer } from "node:http";
import { once } from "node:events";
import { join } from "node:path";
import test from "node:test";
import type { AppSettings, Attachment, Diagnostics, McpServerConfig, Skill, Thread, ThreadSearchResult, TimelineItem, TurnCheckpoint } from "../../shared/protocol.ts";
import { ANTIGRAVITY_API_KEY } from "../../shared/protocol.ts";
import { fixture, git, until } from "./platform-fixture.ts";

test("settings, secrets, scoped MCP CRUD and skills discovery respect the public contract", async t => {
  const { cwd, dbPath, json, project } = await fixture(t);
  const pat = "github-sensitive-token";
  const apiKey = "test-antigravity-key";
  const envKey = "test-openai-key";
  const mcpToken = "Bearer mcp-sensitive-token";
  await json("/secrets/git.github.com.token", "PUT", { value: pat });
  await json("/secrets/" + ANTIGRAVITY_API_KEY, "PUT", { value: apiKey });
  const patch: Partial<AppSettings> = {
    themePreset: "nord", accentColor: "#7fa3cc", fontFamily: "Geist", monoFontFamily: "Geist Mono", panelAnimations: false,
    timestampFormat: "24-hour", diffLayout: "split", diffWordWrap: true, diffHideTestFiles: true, showTokenCounts: true,
    threadTitleInstructions: "Bruk verb", idleCompactionMinutes: 15, sidebarAutoSettleDays: 3,
    sidebarProjectSortOrder: "manual", sidebarThreadSortOrder: "created_at", snoozePresets: [15, 30], threadTagsCatalog: ["feil"],
    mergeMethod: "rebase", branchNamingTemplate: "{title}", worktreeAutoPrune: true,
    worktreeSetupScript: "npm ci", defaultEditor: "neovim", keybindings: { open: "Ctrl+O" }, labs: { terminal: true },
    agentConfigs: { "acp:codex": { envVars: { OPENAI_API_KEY: envKey, LABEL: "public" } },
      "acp:antigravity": { authMethod: "vertex-ai", gcpProject: "sample", gcpLocation: "europe-west1" } },
  };
  const settings = await json<AppSettings>("/settings", "PATCH", patch);
  for (const [field, value] of Object.entries(patch)) {
    if (field !== "agentConfigs") assert.deepEqual(settings[field as keyof AppSettings], value, field);
  }
  assert.equal(settings.agentConfigs?.["acp:codex"].envVars?.OPENAI_API_KEY, undefined);
  assert.equal(settings.agentConfigs?.["acp:codex"].envVars?.LABEL, "public");
  assert.equal(settings.secretMetadata?.["git.github.com.token"].hint, "•••oken");
  await json("/settings", "PATCH", { diffLayout: "grid" }, 400);
  await json("/settings", "PATCH", { idleCompactionMinutes: -1 }, 400);
  await json("/settings", "PATCH", { agentConfigs: { "acp:antigravity": { apiKey } } }, 400);
  await json("/secrets/__proto__", "PUT", { value: "invalid-key" }, 400);

  const http = createServer((req, res) => res.writeHead(req.headers.authorization === mcpToken ? 405 : 401).end());
  http.listen(0, "127.0.0.1");
  t.after(() => { http.close(); });
  await once(http, "listening");
  const address = http.address();
  assert.ok(address && typeof address !== "string");
  const global = await json<McpServerConfig>("/mcp-servers", "POST", {
    name: "Global", transport: "http", url: `http://127.0.0.1:${address.port}/mcp`, headers: { Authorization: mcpToken },
  }, 201);
  const scoped = await json<McpServerConfig>("/mcp-servers", "POST", {
    name: "Prosjekt", transport: "stdio", command: process.execPath, args: ["--version"], projectId: project.id,
    env: { MCP_TOKEN: "scoped-secret-value" },
  }, 201);
  const otherDir = join(cwd, "other");
  await mkdir(otherDir);
  const other = await json<{ id: string }>("/projects", "POST", { path: otherDir }, 201);
  assert.deepEqual((await json<McpServerConfig[]>("/mcp-servers?projectId=" + other.id)).map(({ id }) => id), [global.id]);
  assert.equal((await json<{ ok: boolean }>("/mcp-servers/" + global.id + "/test", "POST")).ok, true);
  // `node --version` exists but is no MCP server: «Test» now runs a real handshake and says so without leaking env secrets.
  const notMcp = await json<{ ok: boolean; message: string }>("/mcp-servers/" + scoped.id + "/test", "POST");
  assert.equal(notMcp.ok, false);
  assert.match(notMcp.message, /håndtrykket/);
  assert.ok(!notMcp.message.includes("scoped-secret-value"));
  assert.deepEqual(scoped.env.MCP_TOKEN, { configured: true, hint: "•••alue" });
  const scopedPath = "/mcp-servers/" + scoped.id;
  const merged = await json<McpServerConfig>(scopedPath, "PATCH", { env: { EXTRA: "new-value" } });
  assert.deepEqual(merged.env.MCP_TOKEN, scoped.env.MCP_TOKEN);
  const removed = await json<McpServerConfig>(scopedPath, "PATCH", { env: { MCP_TOKEN: null, EXTRA: "replacement" } });
  assert.deepEqual(removed.env, { EXTRA: { configured: true, hint: "•••ment" } });
  await json("/mcp-servers/" + global.id, "PATCH", { headers: { "X-Extra": "first" } });
  assert.equal((await json<{ ok: boolean }>("/mcp-servers/" + global.id + "/test", "POST")).ok, true);
  const changed = await json<McpServerConfig>("/mcp-servers/" + global.id, "PATCH", { enabled: false, name: "Ekstern" });
  assert.equal(changed.enabled, false);
  assert.deepEqual(changed.headers.Authorization, { configured: true, hint: "•••oken" });
  for (const payload of [await json("/settings"), await json("/bootstrap"), await json("/secrets"), await json("/mcp-servers")]) {
    for (const secret of [pat, apiKey, envKey, mcpToken, "scoped-secret-value"]) assert.ok(!JSON.stringify(payload).includes(secret));
  }
  if (process.platform !== "win32") assert.equal((await stat(dbPath)).mode & 0o777, 0o600);
  await json("/mcp-servers/" + global.id, "DELETE", undefined, 204);
  await json("/projects/" + project.id, "DELETE", undefined, 204);
  assert.deepEqual(await json("/mcp-servers"), []);
  assert.ok(!Object.keys(await json<object>("/secrets")).some(name => name.startsWith("mcp.")));
  await json("/secrets/git.github.com.token", "DELETE", undefined, 204);

  const folder = join(otherDir, ".agents", "skills", "gjennomgang");
  await mkdir(folder, { recursive: true });
  await writeFile(join(folder, "SKILL.md"), "---\nname: 'Gjennomgang'\ndescription: >-\n  Beskriv funn\n  med eksempler.\n---\n");
  const [skill] = (await json<Skill[]>("/skills?projectId=" + other.id)).filter(entry => entry.scope === "project");
  assert.equal(skill.name, "Gjennomgang");
  assert.equal(skill.description, "Beskriv funn med eksempler.");
  assert.equal(skill.enabled, true);
  await json("/skills/disabled", "PATCH", { disabledSkills: [skill.id] });
  assert.equal((await json<Skill[]>("/skills?projectId=" + other.id)).find(entry => entry.id === skill.id)?.enabled, false);
  const diagnostics = await json<Diagnostics>("/diagnostics");
  assert.match(diagnostics.nodeVersion, /^v\d+/);
  assert.match(diagnostics.sqliteVersion, /^3\./);
  assert.ok(diagnostics.gitVersion);
  assert.equal(diagnostics.runningTurns, 0);
  assert.ok(diagnostics.agents.some(agent => agent.id === "acp:antigravity"));
});

test("ACP sessions receive scoped MCP credentials and attachment content", async t => {
  const { json, project, root, data } = await fixture(t);
  const observed = join(root, "observed.json");
  const adapter = join(root, "adapter.cjs");
  await writeFile(adapter, `
    const { createInterface } = require("node:readline");
    const { writeFileSync } = require("node:fs");
    let servers;
    createInterface({ input: process.stdin }).on("line", line => {
      const { id, method, params } = JSON.parse(line);
      let result = {};
      if (method === "initialize") result = { protocolVersion: 1, agentCapabilities: {
        mcpCapabilities: { http: true }, promptCapabilities: { embeddedContext: true, image: true },
      } };
      if (method === "session/new" && params.mcpServers.some(server => server.name === "Avvist")) {
        console.log(JSON.stringify({ jsonrpc: "2.0", id, error: { code: -32602, message: "Could not start Avvist: private diagnostic" } }));
        return;
      }
      if (method === "session/new") { servers = params.mcpServers; result = { sessionId: "mock" }; }
      if (method === "session/prompt") {
        writeFileSync(${JSON.stringify(observed)}, JSON.stringify({ servers, prompt: params.prompt }));
        result = { stopReason: "end_turn" };
      }
      if (id !== undefined) console.log(JSON.stringify({ jsonrpc: "2.0", id, result }));
    });
  `);
  await json("/settings", "PATCH", { customAgents: [{ id: "mock-acp", name: "Test", command: process.execPath, args: [adapter] }] });
  await json("/mcp-servers", "POST", { name: "Scoped", transport: "stdio", projectId: project.id,
    command: process.execPath, args: ["--version"], env: { TOKEN: "only-for-agent" } }, 201);
  await json("/mcp-servers", "POST", { name: "Mangler", transport: "stdio", command: join(root, "missing") }, 201);
  await json("/mcp-servers", "POST", { name: "Disabled", transport: "stdio", command: process.execPath, enabled: false }, 201);
  const thread = await json<Thread>("/threads", "POST", { projectId: project.id, agentId: "mock-acp", permissionMode: "auto" }, 201);
  const encode = (text: string) => Buffer.from(text).toString("base64");
  const pdf = await json<Attachment>("/threads/" + thread.id + "/attachments", "POST",
    { name: "tekst.pdf", mimeType: "application/pdf", data: encode("%PDF-1.7\n") }, 201);
  const png = await json<Attachment>("/threads/" + thread.id + "/attachments", "POST",
    { name: "bilde.png", mimeType: "image/png", data: "iVBORw0KGgo=" }, 201);
  assert.ok((await stat(join(data, "attachments", thread.id, pdf.id + ".pdf"))).isFile());
  assert.ok((await stat(join(data, "attachments", thread.id, png.id + ".png"))).isFile());
  const turnPath = "/threads/" + thread.id + "/turns";
  await json(turnPath, "POST", { requestId: "attachment-message", attachmentIds: [pdf.id, png.id] }, 202);
  const log = await until(() => readFile(observed, "utf8").then(JSON.parse).catch(() => undefined));
  assert.ok(log.servers.some((server: { name: string }) => server.name !== "Scoped" && server.name !== "Disabled"));
  assert.ok(!log.servers.some((server: { name: string }) => server.name === "Disabled"));
  assert.deepEqual(log.servers.find((server: { name: string }) => server.name === "Scoped").env, [{ name: "TOKEN", value: "only-for-agent" }]);
  assert.ok(log.prompt.some((block: { type: string }) => block.type === "image"));
  assert.ok(log.prompt.some((block: { type: string; resource?: { blob: string } }) =>
    block.type === "resource" && block.resource?.blob === encode("%PDF-1.7\n")));
  assert.ok(!log.servers.some((server: { name: string }) => server.name === "Mangler"));
  const timeline = () => json<TimelineItem[]>("/threads/" + thread.id + "/timeline");
  assert.ok((await timeline()).some(item => item.type === "notice" && item.text.includes("Mangler")));
  await until(async () => !(await json<Thread[]>("/threads")).find(entry => entry.id === thread.id)?.running);
  await json("/mcp-servers", "POST", { name: "Avvist", transport: "stdio", command: process.execPath }, 201);
  await json(turnPath, "POST", { requestId: "retry", text: "Fortsett" }, 202);
  await until(async () => !(await json<Thread[]>("/threads")).find(entry => entry.id === thread.id)?.running);
  assert.deepEqual(JSON.parse(await readFile(observed, "utf8")).servers.map((server: { name: string }) => server.name), ["agentic-code-threads"]);
  assert.ok((await timeline()).some(item => item.type === "notice" && item.level === "warning" && item.text.includes("Avvist") && !item.text.includes("Scoped")));
  assert.ok(!JSON.stringify(await timeline()).includes("private diagnostic"));
});

test("thread tags, Unicode search, fork, checkpoint and rewind preserve history and Git state", async t => {
  const { cwd, project, json, request, base, socket } = await fixture(t, { repo: true });
  const thread = await json<Thread>("/threads", "POST", { projectId: project.id, title: "Reise" }, 201);
  const path = "/threads/" + thread.id;
  const tagged = await json<Thread>(path, "PATCH", { tags: ["oppfølging", "oppfølging"] });
  assert.deepEqual(tagged.tags, ["oppfølging"]);
  await writeFile(join(cwd, "tracked.txt"), "staged\n");
  await git(cwd, "add", "tracked.txt");
  await writeFile(join(cwd, "tracked.txt"), "before\n");
  const form = new FormData();
  form.set("file", new Blob(["Vedlegg"], { type: "text/plain" }), "notat.txt");
  const upload = await fetch(base + "/api" + path + "/attachments", { method: "POST", body: form });
  assert.equal(upload.status, 201);
  const attachment = await upload.json() as Attachment;
  const download = await request("/attachments/" + attachment.id);
  assert.equal(await download.text(), "Vedlegg");
  assert.match(download.headers.get("content-disposition") ?? "", /attachment/);
  await json(path + "/attachments", "POST", { name: "../x.txt", mimeType: "text/plain", data: "YQ==" }, 400);
  const ws = await socket();
  ws.ws.send(JSON.stringify({ type: "subscribe", threadId: thread.id }));
  await ws.waitFor(event => event.type === "timeline.snapshot");
  const input = { requestId: "rewind-test", text: "Rett opp koden på Ålesund", attachmentIds: [attachment.id] };
  const receipt = await json<{ turnId: string }>(path + "/turns", "POST", input, 202);
  await until(async () => (await json<TurnCheckpoint[]>(path + "/checkpoints")).some(checkpoint => checkpoint.id === receipt.turnId));
  await writeFile(join(cwd, "tracked.txt"), "after\n");
  await writeFile(join(cwd, "new.txt"), "new\n");
  await json(path + "/rewind", "POST", { itemId: "not-found" }, 409);
  const checkpoint = await until(async () =>
    (await json<TurnCheckpoint[]>(path + "/checkpoints")).find(checkpoint => checkpoint.completedAt));
  assert.deepEqual(checkpoint.changedFiles.sort(), ["new.txt", "tracked.txt"]);
  const patch = await json<{ diff: string }>(path + "/checkpoints/" + checkpoint.id + "/diff");
  assert.match(patch.diff, /\+after/);
  const timeline = await json<TimelineItem[]>(path + "/timeline");
  const user = timeline.find(item => item.type === "user")!;
  assert.deepEqual(user.attachmentIds, [attachment.id]);
  const results = await json<ThreadSearchResult[]>(`/threads/search?q=${encodeURIComponent("ÅLESUND")}&projectId=${project.id}&archived=false&tag=oppfølging`);
  assert.equal(results[0].thread.id, thread.id);
  assert.match(results[0].matches[0].snippet, /Ålesund/);
  const fork = await json<Thread>(path + "/fork", "POST", { upToItemId: user.id, title: "Oppfølging", workspaceMode: "local" }, 201);
  assert.equal(fork.parentThreadId, thread.id);
  assert.deepEqual(fork.tags, ["oppfølging"]);
  const copied = await json<TimelineItem[]>("/threads/" + fork.id + "/timeline");
  assert.equal(copied.length, 1);
  assert.notEqual(copied[0].id, user.id);
  assert.equal(copied[0].type, "user");
  if (copied[0].type !== "user") throw new Error("Expected the fork's user message.");
  const clone = copied[0].attachmentIds![0];
  assert.notEqual(clone, attachment.id);
  assert.equal(await (await request("/attachments/" + clone)).text(), "Vedlegg");
  await json("/threads/" + fork.id + "/turns", "POST", { requestId: "bad", text: "Melding", attachmentIds: [attachment.id] }, 404);
  await json(path + "/rewind", "POST", { itemId: user.id, restoreCheckpoint: true });
  assert.equal(await readFile(join(cwd, "tracked.txt"), "utf8"), "before\n");
  assert.equal(await git(cwd, "show", ":tracked.txt"), "staged");
  await assert.rejects(readFile(join(cwd, "new.txt")), { code: "ENOENT" });
  assert.deepEqual(await json(path + "/timeline"), []);
  await ws.waitFor(event => event.type === "timeline.snapshot" && event.items.length === 0);
  const restarted = await json<{ turnId: string }>(path + "/turns", "POST", input, 202);
  assert.notEqual(restarted.turnId, receipt.turnId);
  await until(async () => (await json<TerminalThread[]>("/threads")).find(item => item.id === thread.id && !item.running));
  await json(path, "DELETE", undefined, 204);
  assert.equal((await request("/attachments/" + attachment.id)).status, 404);
  assert.equal(await (await request("/attachments/" + clone)).text(), "Vedlegg");
});

type TerminalThread = Pick<Thread, "id" | "running">;

test("attachments enforce the upload size limit and reject arbitrary binaries", async t => {
  const { json, project } = await fixture(t);
  const thread = await json<Thread>("/threads", "POST", { projectId: project.id }, 201);
  const path = "/threads/" + thread.id + "/attachments";
  await json(path, "POST", { name: "binary", mimeType: "application/octet-stream", data: "AP8=" }, 400);
  await json(path, "POST", { name: "over.txt", mimeType: "text/plain", data: Buffer.alloc(10 * 1024 * 1024 + 1, "x").toString("base64") }, 413);
  const atLimit = await json<Attachment>(path, "POST", {
    name: "max.txt", mimeType: "text/plain", data: Buffer.alloc(10 * 1024 * 1024, "x").toString("base64"),
  }, 201);
  assert.equal(atLimit.size, 10 * 1024 * 1024);
});

test("legacy config patches leave Antigravity intact and removed environment secrets stay removed", async t => {
  const { json } = await fixture(t);
  const id = "acp:antigravity";
  const config = { binaryPath: "agy", envVars: { SERVICE_KEY: "secret-key", SERVICE_AUTH: "secret-auth", SERVICE_PAT: "secret-pat" } };
  await json("/settings", "PATCH", { agentConfigs: { [id]: config } });
  const legacy = await json<AppSettings>("/settings", "PATCH", { agentConfigs: { "acp:gemini": { binaryPath: "gemini" } },
    favoriteModels: ["acp:gemini/old", id + "/new"] });
  assert.equal(legacy.agentConfigs?.[id].binaryPath, "agy");
  assert.deepEqual(legacy.favoriteModels, [id + "/new"]);
  assert.ok(!JSON.stringify(legacy).includes("secret-pat"));
  for (const name of Object.keys(config.envVars)) assert.ok(legacy.secretMetadata?.[`env.agent.${id}.${name}`]);
  const roundTrip = await json<AppSettings>("/settings", "PATCH", { agentConfigs: legacy.agentConfigs });
  assert.deepEqual(roundTrip.secretMetadata, legacy.secretMetadata);
  const changed = await json<AppSettings>("/settings", "PATCH", { agentConfigs: { [id]: { envVars: { SERVICE_AUTH: "new-auth" } } } });
  assert.deepEqual(Object.keys(changed.secretMetadata!), [`env.agent.${id}.SERVICE_AUTH`]);
  await json("/settings", "PATCH", { agentConfigs: {} });
  assert.deepEqual(await json("/secrets"), {});
  assert.deepEqual((await json<AppSettings>("/settings")).agentConfigs, {});
});
