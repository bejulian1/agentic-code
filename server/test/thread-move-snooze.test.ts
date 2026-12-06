import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { SNOOZE_INDEFINITE_UNTIL, type Project, type Thread } from "../../shared/protocol.ts";
import { fixture, until } from "./platform-fixture.ts";

test("PATCH projectId moves a thread (and its subagent threads) to another project and broadcasts it", async t => {
  const { json, project, root, socket, dbPath } = await fixture(t);
  await mkdir(join(root, "other"));
  const other = await json<Project>("/projects", "POST", { path: join(root, "other") }, 201);
  const thread = await json<Thread>("/threads", "POST", { projectId: project.id, title: "Flytt meg" }, 201);
  const child = await json<Thread>("/threads", "POST", { projectId: project.id, parentThreadId: thread.id }, 201);
  const channel = await socket();

  // A subagent thread cannot leave its parent on its own.
  const lone = await json<{ error: { code: string } }>("/threads/" + child.id, "PATCH", { projectId: other.id }, 409);
  assert.equal(lone.error.code, "subagent_thread");

  const moved = await json<Thread>("/threads/" + thread.id, "PATCH", { projectId: other.id });
  assert.equal(moved.projectId, other.id);
  assert.equal(moved.title, "Flytt meg");
  await channel.waitFor(e => e.type === "thread.updated" && e.thread.id === thread.id && e.thread.projectId === other.id);
  await channel.waitFor(e => e.type === "thread.updated" && e.thread.id === child.id && e.thread.projectId === other.id);
  const db = new DatabaseSync(dbPath, { readOnly: true });
  try {
    const rows = db.prepare("SELECT id, project_id AS projectId FROM threads ORDER BY created_at").all();
    assert.deepEqual(rows.map(row => ({ ...row })), [{ id: thread.id, projectId: other.id }, { id: child.id, projectId: other.id }]);
  } finally { db.close(); }
  assert.deepEqual((await json<Thread[]>("/threads?projectId=" + project.id)).map(({ id }) => id), []);

  // Same project is a no-op; unknown projects are 404 and bad ids 400.
  assert.equal((await json<Thread>("/threads/" + thread.id, "PATCH", { projectId: other.id })).projectId, other.id);
  assert.equal((await json<{ error: { code: string } }>("/threads/" + thread.id, "PATCH", { projectId: "missing" }, 404)).error.code, "project_not_found");
  await json("/threads/" + thread.id, "PATCH", { projectId: 42 }, 400);
  // Archived target projects are refused.
  await json("/projects/" + project.id, "PATCH", { archived: true });
  await json("/threads/" + thread.id, "PATCH", { projectId: project.id }, 400);
});

test("moving refuses running threads and worktree threads with 409", async t => {
  const { json, project, root } = await fixture(t, { repo: true });
  await mkdir(join(root, "other"));
  const other = await json<Project>("/projects", "POST", { path: join(root, "other") }, 201);

  const busy = await json<Thread>("/threads", "POST", { projectId: project.id }, 201);
  await json("/threads/" + busy.id + "/turns", "POST", { requestId: "r1", text: "Godkjenn" }, 202);
  await until(async () => (await json<Thread[]>("/threads")).find(entry => entry.id === busy.id && entry.awaitingApproval));
  const running = await json<{ error: { code: string; message: string } }>("/threads/" + busy.id, "PATCH", { projectId: other.id }, 409);
  assert.equal(running.error.code, "turn_running");
  assert.match(running.error.message, /Stopp den aktive turen/);
  await json("/threads/" + busy.id + "/stop", "POST", undefined, 204);

  const work = await json<Thread>("/threads", "POST", { projectId: project.id, workspaceMode: "worktree", branch: "ac/move" }, 201);
  assert.ok(work.worktreePath);
  const worktree = await json<{ error: { code: string; message: string } }>("/threads/" + work.id, "PATCH", { projectId: other.id }, 409);
  assert.equal(worktree.error.code, "worktree_thread");
  assert.match(worktree.error.message, /arbeidstre/);
  assert.equal((await json<Thread[]>("/threads")).find(entry => entry.id === work.id)?.projectId, project.id);
});

test("indefinite snooze («På ubestemt tid») validates, persists in SQLite and clears", async t => {
  const { json, project, dbPath } = await fixture(t);
  const thread = await json<Thread>("/threads", "POST", { projectId: project.id }, 201);
  const snoozed = await json<Thread>("/threads/" + thread.id, "PATCH", { snoozedUntil: SNOOZE_INDEFINITE_UNTIL });
  assert.equal(snoozed.snoozedUntil, SNOOZE_INDEFINITE_UNTIL);
  const db = new DatabaseSync(dbPath, { readOnly: true });
  try {
    const row = db.prepare("SELECT snoozed_until AS until FROM threads WHERE id = ?").get(thread.id);
    assert.equal(Number(row?.until), SNOOZE_INDEFINITE_UNTIL);
  } finally { db.close(); }
  assert.equal((await json<Thread[]>("/threads")).find(entry => entry.id === thread.id)?.snoozedUntil, SNOOZE_INDEFINITE_UNTIL);
  await json("/threads/" + thread.id, "PATCH", { snoozedUntil: SNOOZE_INDEFINITE_UNTIL * 2 }, 400);
  assert.equal((await json<Thread>("/threads/" + thread.id, "PATCH", { snoozedUntil: null })).snoozedUntil, null);
});
