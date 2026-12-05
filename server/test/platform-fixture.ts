import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { once } from "node:events";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { TestContext } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { promisify } from "node:util";
import { WebSocket } from "ws";
import type { Project, WsServerEvent } from "../../shared/protocol.ts";
import { createAppServer } from "../src/index.ts";

const exec = promisify(execFile);
export async function run(cwd: string, command: string, ...args: string[]) {
  return (await exec(command, args, { cwd, timeout: 20_000 })).stdout.trim();
}
export const git = (cwd: string, ...args: string[]) => run(cwd, "git", ...args);

export async function fixture(t: TestContext, options: { repo?: boolean; antigravityFetcher?: typeof fetch } = {}) {
  const root = await mkdtemp(join(tmpdir(), "ac-platform-test-"));
  const cwd = join(root, "project");
  const data = join(root, "data");
  const dbPath = join(data, "app.db");
  await mkdir(cwd);
  const server = createAppServer({ dbPath, port: 0, skipStartupAutoDetect: true, antigravityFetcher: options.antigravityFetcher });
  t.after(async () => { await server.close(); await rm(root, { recursive: true, force: true }); });
  const ready = once(server, "listening");
  server.start();
  await ready;
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  const base = `http://127.0.0.1:${address.port}`;
  const request = (path: string, method = "GET", body?: unknown) => fetch(base + "/api" + path, {
    method, ...(body === undefined ? {} : { headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }),
    signal: AbortSignal.timeout(30_000),
  });
  async function json<T>(path: string, method = "GET", body?: unknown, expected = 200): Promise<T> {
    const response = await request(path, method, body);
    const content = await response.text();
    assert.equal(response.status, expected, path + ": " + content);
    return content ? JSON.parse(content) as T : undefined as T;
  }
  if (options.repo) {
    await git(cwd, "init", "-b", "main");
    await git(cwd, "config", "user.name", "Platform Test");
    await git(cwd, "config", "user.email", "platform-test@example.test");
    await writeFile(join(cwd, "tracked.txt"), "original\n");
    await git(cwd, "add", ".");
    await git(cwd, "commit", "-m", "Initial commit");
  }
  const project = await json<Project>("/projects", "POST", { path: cwd }, 201);
  async function socket() {
    const ws = new WebSocket(base.replace(/^http/, "ws") + "/ws");
    const events: WsServerEvent[] = [];
    ws.on("message", data => events.push(JSON.parse(data.toString())));
    t.after(() => ws.terminate());
    await once(ws, "open");
    return {
      ws, events,
      waitFor: (predicate: (event: WsServerEvent) => boolean) => until(() => events.find(predicate)),
    };
  }
  return { root, cwd, data, dbPath, server, base, request, json, project, socket };
}

export async function until<T>(read: () => T | Promise<T>, timeout = 10_000): Promise<NonNullable<T>> {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    const result = await read();
    if (result) return result;
    await delay(25);
  }
  throw new Error("Timed out waiting for the test fixture.");
}
