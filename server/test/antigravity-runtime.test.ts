import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdir, readFile, rename, stat, utimes, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { ANTIGRAVITY_API_KEY, type AgentAuthSession, type AgentStatus, type AntigravityRuntimeStatus, type AppSettings, type Thread, type TimelineItem } from "../../shared/protocol.ts";
import { AntigravityRuntime, antigravityAuthIssue, antigravityEnvironment, antigravityProfile, parseRelease, releaseTarget } from "../src/agents/antigravity.ts";
import { AgentRegistry } from "../src/agents.ts";
import { AppStore } from "../src/db.ts";
import { fixture, run, until } from "./platform-fixture.ts";

const releaseHost = "https://storage.googleapis.com/antigravity-public/antigravity-cli/";
const executable = process.platform === "win32" ? "agy.exe" : "antigravity";
const os = process.platform === "darwin" ? "mac" : "linux";
const arch = process.arch;
const platform = process.platform;
const nativeTarget = `${platform}-${arch}`;
const unix = platform === "linux" || platform === "darwin";

test("release manifests are pinned to the official archive for their target", () => {
  assert.equal(releaseTarget("linux", "x64", true), "linux_amd64_musl");
  assert.equal(releaseTarget("win32", "arm64"), "windows_arm64");
  assert.equal(releaseTarget("darwin", "x64"), "darwin_amd64");
  assert.equal(releaseTarget("linux", "riscv64"), null);
  const manifest = { version: "1.5.22", url: releaseHost + "1.5.22-42/linux-x64/cli_linux_x64.tar.gz", sha512: "A".repeat(128) };
  assert.deepEqual(parseRelease(manifest, "linux", "x64"), { ...manifest, sha512: "a".repeat(128), extension: "tar.gz" });
  assert.ok(parseRelease({ ...manifest, url: releaseHost + "1.5.22-42/windows-arm/cli_windows_arm64.exe" }, "win32", "arm64"));
  for (const invalid of [{ ...manifest, sha512: "bad" }, { ...manifest, url: manifest.url + "?download=1" },
    { ...manifest, url: manifest.url.replace("storage.googleapis.com", "example.test") }, { ...manifest, version: "latest" }]) {
    assert.equal(parseRelease(invalid, "linux", "x64"), null);
  }
});

test("credential methods isolate Google environment and select the intended source", () => {
  const base = { PATH: "/bin", ELECTRON_RUN_AS_NODE: "1", SSH_CONNECTION: "ambient", SSH_CLIENT: "ambient", GEMINI_API_KEY: "ambient", Google_Api_Key: "ambient",
    GOOGLE_CLOUD_PROJECT: "external", GOOGLE_APPLICATION_CREDENTIALS: "/test/adc.json" };
  const personal = antigravityEnvironment(base, "/test/profile", {}, "stored");
  assert.equal(personal.AGY_CLI_FORCE_FILE_TOKEN_STORAGE, "1");
  assert.equal(personal.AGY_ACP_FORCE_FILE_STORAGE, "1");
  for (const key of ["SSH_CONNECTION", "SSH_CLIENT", "ELECTRON_RUN_AS_NODE"]) assert.equal(personal[key], undefined);
  assert.equal(personal.GEMINI_HOME, "/test/profile");
  for (const name of ["GEMINI_API_KEY", "Google_Api_Key", "GOOGLE_APPLICATION_CREDENTIALS", "GOOGLE_CLOUD_PROJECT"]) assert.ok(!(name in personal));
  assert.equal(antigravityEnvironment(base, "/test/profile", { authMethod: "gemini-api-key" }, "stored").GEMINI_API_KEY, "stored");
  const vertex = antigravityEnvironment(base, "/test/profile", { authMethod: "vertex-ai" });
  assert.equal(vertex.GOOGLE_APPLICATION_CREDENTIALS, "/test/adc.json");
  assert.equal(vertex.GOOGLE_API_KEY, undefined);
  assert.equal(antigravityEnvironment(base, "/test/profile", { authMethod: "vertex-ai" }, "vertex").GOOGLE_API_KEY, "vertex");
  assert.ok(antigravityAuthIssue({ authMethod: "gemini-enterprise" }, undefined));
  assert.equal(antigravityAuthIssue({ authMethod: "gemini-enterprise", gcpProject: "p", gcpLocation: "region" }, undefined), undefined);
  assert.notEqual(antigravityProfile("/test/profile", {}), antigravityProfile("/test/profile", { authMethod: "gemini-enterprise" }));
});

test("managed runtime falls back to read-only T3 reuse, PATH and explicit override", { skip: !unix }, async t => {
  const { root } = await fixture(t);
  const own = join(root, "own");
  const t3 = join(root, "t3");
  const bin = join(root, "bin");
  const pointer = join(t3, nativeTarget);
  const id = "a".repeat(64);
  const versionDir = join(pointer, "versions", id);
  await mkdir(versionDir, { recursive: true });
  await mkdir(bin);
  await Promise.all([
    writeFile(join(pointer, "active.json"), JSON.stringify({ releaseId: id })),
    writeFile(join(versionDir, ".install-complete.json"), JSON.stringify({ releaseId: id, version: "1.5.9", executable: { name: executable } })),
    writeFile(join(versionDir, executable), "#!/bin/sh\necho 1.5.9\n", { mode: 0o755 }),
    writeFile(join(bin, "agy"), "#!/bin/sh\necho 1.5.22\n", { mode: 0o755 }),
  ]);
  const runtime = new AntigravityRuntime({ managedRoot: own, t3Root: t3 });
  t.after(() => runtime.close());
  assert.equal((await runtime.status({}, { PATH: bin }, false)).source, "t3-managed");
  assert.equal((await runtime.status({ binaryPath: join(bin, "agy") }, {}, false)).source, "override");
  assert.equal((await runtime.status({ binaryPath: "absent" }, { PATH: bin }, false)).source, "missing");
  await runtime.remove();
  assert.equal((await runtime.status({}, { PATH: bin }, false)).source, "t3-managed");
  await writeFile(join(pointer, "active.json"), JSON.stringify({ releaseId: "../bin" }));
  assert.equal((await runtime.status({}, { PATH: bin }, false)).source, "path");
  await rename(join(bin, "agy"), join(bin, "antigravity"));
  assert.equal((await runtime.locate({}, { PATH: bin })).source, "missing");
});

test("install REST and WS verify, activate, update and remove only a managed release", { skip: !unix }, async t => {
  let version = "1.5.22";
  let content = Buffer.alloc(0);
  let checksum = "0".repeat(128);
  const obtain: typeof fetch = async input => {
    const url = String(input);
    if (url.includes("/manifests/")) {
      const suffix = url.includes("_musl.") ? "_musl" : "";
      const folder = platform + "-" + (arch === "arm64" ? "arm" : "x64") + (suffix ? "-musl" : "");
      return Response.json({ version, url: `${releaseHost}${version}-42/${folder}/cli_${os}_${arch}${suffix}.tar.gz`, sha512: checksum });
    }
    assert.ok(url.startsWith(releaseHost));
    return new Response(new Uint8Array(content));
  };
  const { root, json, socket, data } = await fixture(t, { antigravityFetcher: obtain });
  async function makeRelease(next: string) {
    version = next;
    await writeFile(join(root, executable), `#!/bin/sh\necho ${version}\n`, { mode: 0o755 });
    await run(root, "tar", "-czf", "test.tar.gz", executable);
    content = await readFile(join(root, "test.tar.gz"));
    checksum = createHash("sha512").update(content).digest("hex");
  }
  await makeRelease("1.5.22");
  const events = await socket();
  const status = () => json<AntigravityRuntimeStatus>("/agents/antigravity/runtime");
  assert.equal((await status()).latestVersion, version);
  await json("/agents/antigravity/install", "POST", undefined, 202);
  await events.waitFor(event => event.type === "antigravity.runtime" && event.runtime.phase === "downloading");
  const installed = await until(async () => {
    const value = await status();
    return !value.installing && value.source === "managed" && value;
  });
  assert.equal(installed.version, version);
  assert.ok(installed.supportedVersion);
  assert.ok(installed.executablePath?.startsWith(join(data, "tools")));
  const active = JSON.parse(await readFile(join(data, "tools", "antigravity-acp", nativeTarget, "active.json"), "utf8"));
  assert.equal(active.releaseId, checksum.slice(0, 64));
  const versions = join(data, "tools", "antigravity-acp", nativeTarget, "versions");
  const stale = join(versions, ".install-stale");
  await mkdir(stale);
  await utimes(stale, new Date(0), new Date(0));
  await makeRelease("1.5.25");
  await json("/agents/antigravity/install", "POST", undefined, 202);
  const updated = await until(async () => {
    const value = await status();
    return !value.installing && value.version === version && value;
  });
  await assert.rejects(stat(join(versions, active.releaseId)), { code: "ENOENT" });
  await assert.rejects(stat(stale), { code: "ENOENT" });
  assert.equal(updated.latestVersion, "1.5.25");
  content = Buffer.from("tampered");
  await json("/agents/antigravity/install", "POST", undefined, 202);
  const failed = await until(async () => {
    const value = await status();
    return value.installError && value;
  });
  assert.match(failed.installError!, /Kontrollsummen/);
  assert.equal(failed.version, version);
  const removed = await json<AntigravityRuntimeStatus>("/agents/antigravity/runtime", "DELETE");
  assert.notEqual(removed.source, "managed");
  assert.equal(removed.canRemove, false);
});

test("legacy SQLite settings, project, thread and secret records migrate together", async t => {
  const { root } = await fixture(t);
  const database = join(root, "legacy.db");
  const old = new AppStore(database);
  const project = old.createProject({ path: root, defaultModelId: "old-model" });
  const thread = old.createThread({ projectId: project.id, agentId: "demo", modelId: "old-model" });
  old.close();
  const raw = new DatabaseSync(database);
  raw.exec("ALTER TABLE threads DROP COLUMN tags_json");
  raw.prepare("UPDATE threads SET agent_id = ?").run("acp:gemini");
  raw.prepare("UPDATE projects SET default_agent_id = ?, fallback_agent_id = ?").run("acp:gemini", "acp:gemini");
  raw.prepare("INSERT INTO kv VALUES ('settings', ?)").run(JSON.stringify({
    snoozePresets: [30, 120, 2880],
    defaultAgentId: "acp:gemini", enabledAgents: ["acp:gemini", "demo"], favoriteModels: ["acp:gemini/old-model"],
    agentConfigs: {
      "acp:gemini": { binaryPath: "legacy-gemini" },
      "acp:antigravity": { envVars: { GEMINI_API_KEY: "secret-provider-value", CUSTOM_LABEL: "visible" } },
    },
  }));
  raw.close();
  const migrated = new AppStore(database);
  try {
    assert.equal(migrated.getProject(project.id)?.defaultAgentId, "acp:antigravity");
    assert.equal(migrated.getProject(project.id)?.defaultModelId, null);
    assert.deepEqual(migrated.getThread(thread.id)?.tags, []);
    assert.equal(migrated.getThread(thread.id)?.agentId, "acp:antigravity");
    assert.equal(migrated.getThread(thread.id)?.modelId, null);
    const settings = migrated.getPublicSettings();
    assert.deepEqual(settings.enabledAgents, ["acp:antigravity", "demo"]);
    assert.deepEqual(settings.snoozeOptions, [
      { id: "preset-30", kind: "relative", amount: 30, unit: "minutes" },
      { id: "preset-120", kind: "relative", amount: 2, unit: "hours" },
      { id: "preset-2880", kind: "relative", amount: 2, unit: "days" },
    ]);
    assert.deepEqual(settings.favoriteModels, []);
    assert.equal(settings.sidebarGroupByProject, false);
    assert.equal(settings.secretMetadata?.[ANTIGRAVITY_API_KEY].hint, "•••alue");
    assert.ok(!JSON.stringify(settings).includes("secret-provider-value"));
    if (process.platform !== "win32") assert.equal((await stat(database)).mode & 0o777, 0o600);
  } finally {
    migrated.close();
  }
});

test("Antigravity sign-in via a configured key probes ACP and logout removes the key", { skip: !unix }, async t => {
  const { json, root, data } = await fixture(t);
  const bin = join(root, "agy");
  const script = `#!${process.execPath}
    if (process.argv.includes("--version")) { console.log("Antigravity 1.5.22"); process.exit(); }
    const { createInterface } = require("node:readline");
    createInterface({ input: process.stdin }).on("line", line => {
      const m = JSON.parse(line);
      const reply = m.method === "initialize" ? { protocolVersion: 1 }
        : { sessionId: "test", models: { availableModels: [{ modelId: "fixture", name: "Fixture" }] } };
      if (m.id !== undefined) console.log(JSON.stringify(process.env.GEMINI_API_KEY === "valid-key-value"
        ? { jsonrpc: "2.0", id: m.id, result: reply }
        : { jsonrpc: "2.0", id: m.id, error: { code: 401 } }));
    });
  `;
  await writeFile(bin, script, { mode: 0o700 });
  let storedKey = "valid-key-value";
  const runtime = new AntigravityRuntime({ profileRoot: join(root, "probe-profile") });
  const registry = new AgentRegistry(() => ({ agentConfigs: { "acp:antigravity": { binaryPath: bin, authMethod: "gemini-api-key" } } }),
    runtime, () => storedKey);
  t.after(async () => { await registry.close(); await runtime.close(); });
  assert.ok((await registry.probeAgent("acp:antigravity", [])).ready);
  assert.equal(registry.commandFor("acp:antigravity")?.timeoutMs, 30_000);
  storedKey = "rotated";
  assert.equal(registry.commandFor("acp:antigravity"), undefined);
  await json("/secrets/" + ANTIGRAVITY_API_KEY, "PUT", { value: "valid-key-value" });
  await json("/settings", "PATCH", { agentConfigs: { "acp:antigravity": { binaryPath: bin, authMethod: "gemini-api-key" } } });
  const start = await json<AgentAuthSession>("/agents/acp%3Aantigravity/auth/start", "POST", {});
  const result = start.status === "completed" ? start : await until(async () => {
    const status = await json<AgentAuthSession>("/agents/acp%3Aantigravity/auth/status?sessionId=" + start.sessionId);
    return status.status === "completed" && status;
  });
  assert.ok(result.agent?.ready);
  const profile = join(data, "profiles", "antigravity", "gemini-api-key", "antigravity-acp", "settings.json");
  assert.equal(JSON.parse(await readFile(profile, "utf8")).auth.type, "gemini-api-key");
  assert.ok(!(await readFile(profile, "utf8")).includes("valid-key-value"));
  await json("/agents/acp%3Aantigravity/auth/logout", "POST", undefined, 204);
  const settings = await json<AppSettings>("/settings");
  assert.equal(settings.secretMetadata?.[ANTIGRAVITY_API_KEY], undefined);
  const agent = await json<AgentStatus>("/agents/acp%3Aantigravity/probe", "POST");
  assert.equal(agent.ready, false);
  assert.match(agent.error ?? "", /API-nøkkel/);
});

test("browser sign-in validates personal codes and forwards Enterprise callbacks only to the matching listener", { skip: !unix }, async t => {
  const { json, root } = await fixture(t);
  const bin = join(root, "agy");
  await writeFile(bin, `#!${process.execPath}
    const { createInterface } = require("node:readline");
    const { createServer } = require("node:http");
    const { existsSync, readFileSync, writeFileSync } = require("node:fs");
    const { join } = require("node:path");
    if (process.argv.includes("--version")) { console.log("Antigravity 1.5.22"); process.exit(); }
    const folder = join(process.argv[process.argv.indexOf("--gemini-dir") + 1], "antigravity-acp");
    const token = join(folder, "acp_token.json");
    const profile = JSON.parse(readFileSync(join(folder, "settings.json"), "utf8"));
    const input = createInterface({ input: process.stdin });
    const authLink = redirect => console.log("Open the following link to authenticate the ACP server: " +
      "https://accounts.google.com/o/oauth2/auth?state=test-state&redirect_uri=" + encodeURIComponent(redirect));
    if (process.argv.includes("--login")) {
      if (!process.env.SSH_CONNECTION || !process.env.SSH_CLIENT) process.exit(1);
      authLink("https://antigravity.google/oauth-callback");
      input.once("line", value => {
        if (value !== "accepted-code") process.exit(1);
        writeFileSync(token, "{}");
        process.exit(0);
      });
    } else input.on("line", line => {
      const { id, method } = JSON.parse(line);
      const reply = result => console.log(JSON.stringify({ jsonrpc: "2.0", id, result }));
      if (method === "initialize") reply({ protocolVersion: 1, authMethods: [{ id: "oauth-business" }] });
      if (method === "session/new" && existsSync(token)) reply({ sessionId: "fixture" });
      if (method === "session/new" && !existsSync(token) && profile.auth.type === "oauth-business") {
        const server = createServer((req, res) => {
          if (!req.url.includes("code=enterprise-code")) { res.writeHead(400).end(); return; }
          writeFileSync(token, "{}");
          res.writeHead(200).end();
          server.close();
          reply({ sessionId: "enterprise" });
        });
        server.listen(0, "127.0.0.1", () => authLink("http://127.0.0.1:" + server.address().port + "/"));
      }
      if (method === "session/new" && !existsSync(token) && profile.auth.type === "oauth-personal") {
        console.log(JSON.stringify({ jsonrpc: "2.0", id, error: { code: 401 } }));
      }
      if (method === "logout") console.log(JSON.stringify({ jsonrpc: "2.0", id, error: { code: -32601 } }));
    });
  `, { mode: 0o700 });
  const prefix = "/agents/acp%3Aantigravity/auth";
  const start = () => json<AgentAuthSession>(prefix + "/start", "POST", {});
  const submit = (sessionId: string, code: string, status = 200) => json<AgentAuthSession>(prefix + "/code", "POST", { sessionId, code }, status);
  const status = (sessionId: string) => json<AgentAuthSession>(prefix + "/status?sessionId=" + sessionId);
  await json("/settings", "PATCH", { agentConfigs: { "acp:antigravity": { binaryPath: bin } } });
  await json("/secrets/" + ANTIGRAVITY_API_KEY, "PUT", { value: "keep-this-provider-key" });
  const personal = await start();
  assert.equal(personal.status, "awaiting-code");
  await submit(personal.sessionId, "https://example.test/?state=test-state&code=wrong", 400);
  const signedIn = await submit(personal.sessionId, "accepted-code");
  assert.equal(signedIn.status, "completed");
  assert.ok(signedIn.agent?.ready);
  await json(prefix + "/logout", "POST", undefined, 204);
  assert.ok((await json<AppSettings>("/settings")).secretMetadata?.[ANTIGRAVITY_API_KEY]);
  await json(prefix + "/logout", "POST", undefined, 409);
  assert.equal((await json<AgentStatus>("/agents/acp%3Aantigravity/probe", "POST")).ready, false);

  await json("/settings", "PATCH", { agentConfigs: { "acp:antigravity": {
    binaryPath: bin, authMethod: "gemini-enterprise", gcpProject: "test-project", gcpLocation: "europe-west1",
  } } });
  const enterprise = await start();
  assert.equal(enterprise.status, "awaiting-code");
  const redirect = new URL(enterprise.authUrl!).searchParams.get("redirect_uri");
  await submit(enterprise.sessionId, redirect + "?state=wrong&code=enterprise-code", 400);
  await submit(enterprise.sessionId, redirect + "?state=test-state&code=enterprise-code");
  const completed = await until(async () => {
    const flow = await status(enterprise.sessionId);
    return flow.status === "completed" && flow;
  });
  assert.ok(completed.agent?.authenticated);
});

test("an OAuth challenge during a turn reports expired authentication without switching agents", { skip: !unix }, async t => {
  const { json, root, project, cwd } = await fixture(t);
  const binary = join(root, "agy");
  await writeFile(binary, `#!${process.execPath}
    if (process.argv.includes("--version")) { console.log("1.5.22"); process.exit(); }
    require("node:readline").createInterface({input: process.stdin}).on("line", line => {
      const { id, method } = JSON.parse(line);
      if (process.cwd() === ${JSON.stringify(cwd)} && method === "initialize") {
        console.error("https://accounts.google.com/o/oauth2/auth?state=private");
        return;
      }
      const result = method === "initialize" ? { protocolVersion: 1 } : { sessionId: "id" };
      console.log(JSON.stringify({ jsonrpc: "2.0", id, result }));
    });
  `, { mode: 0o700 });
  await json("/settings", "PATCH", { fallbackAgentId: "demo", agentConfigs: { "acp:antigravity": { binaryPath: binary } } });
  const thread = await json<Thread>("/threads", "POST", { projectId: project.id, agentId: "acp:antigravity" }, 201);
  const path = "/threads/" + thread.id;
  await json(path + "/turns", "POST", { requestId: "expired", text: "Test" }, 202);
  const timeline = await until(async () => {
    const items = await json<TimelineItem[]>(path + "/timeline");
    return items.some(item => item.type === "notice" && item.level === "error") && items;
  });
  assert.ok(timeline.some(item => item.type === "notice" && item.text.includes("Logg inn")));
  assert.ok(!timeline.some(item => item.type === "model_switch"));
  assert.ok(!JSON.stringify(timeline).includes("state=private"));
});
