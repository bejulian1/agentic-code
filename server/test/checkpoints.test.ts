import assert from "node:assert/strict";
import { mkdir, readFile, truncate, writeFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { beginCheckpoint, finishCheckpoint, restoreCheckpoint } from "../src/checkpoints.ts";
import type { Thread, TimelineItem, TurnCheckpoint } from "../../shared/protocol.ts";
import { fixture, git, until } from "./platform-fixture.ts";

test("checkpoint capture bounds untracked blobs and preserves literal filenames", async t => {
  const { cwd } = await fixture(t, { repo: true });
  for (let i = 0; i < 7; i++) {
    const path = join(cwd, `model-${i}`);
    await writeFile(path, "");
    await truncate(path, (i === 0 ? 11 : 10) * 1024 ** 2);
  }
  const filename = ":(exclude)literal";
  if (process.platform !== "win32") await writeFile(join(cwd, filename), "included");
  let skipped = false;
  const checkpoint = await beginCheckpoint(cwd, "thread", "turn", () => { skipped = true; });
  assert.ok(checkpoint && skipped);
  const files = (await git(cwd, "ls-tree", "--name-only", checkpoint.beforeTree)).split("\n");
  assert.ok(!files.includes("model-0"));
  assert.ok(files.includes("tracked.txt"));
  if (process.platform !== "win32") assert.ok(files.includes(filename));
  assert.ok(files.filter(file => file.startsWith("model-")).length <= 5);
  assert.equal(await git(cwd, "diff", "--cached", "--name-only"), "");
  const hash = await git(cwd, "hash-object", "model-0");
  await assert.rejects(git(cwd, "cat-file", "-e", hash));
  await writeFile(join(cwd, "model-0"), "now small enough to stage");
  await writeFile(join(cwd, "tracked.txt"), "changed");
  const finished = await finishCheckpoint(checkpoint);
  assert.deepEqual(finished.changedFiles, ["tracked.txt"]);
  await restoreCheckpoint(cwd, checkpoint, finished);
  assert.equal(await readFile(join(cwd, "model-0"), "utf8"), "now small enough to stage");
});

test("restoring a sparse checkout preserves omitted paths and its staged changes", async t => {
  const { cwd } = await fixture(t, { repo: true });
  for (const directory of ["visible", "hidden"]) {
    await mkdir(join(cwd, directory));
    await writeFile(join(cwd, directory, "file"), "committed");
  }
  await git(cwd, "add", ".");
  await git(cwd, "commit", "-m", "sparse fixture");
  await git(cwd, "sparse-checkout", "set", "visible");
  const path = join(cwd, "visible", "file");
  await writeFile(path, "staged");
  await git(cwd, "add", "visible/file");
  await writeFile(path, "before");
  const checkpoint = await beginCheckpoint(cwd, "thread", "sparse-turn");
  assert.ok(checkpoint);
  await writeFile(path, "after");
  const finished = await finishCheckpoint(checkpoint);
  await restoreCheckpoint(cwd, checkpoint, finished);
  assert.equal(await readFile(path, "utf8"), "before");
  assert.equal(await git(cwd, "show", ":visible/file"), "staged");
  assert.equal(await git(cwd, "ls-files", "-t", "hidden/file"), "S hidden/file");
  await assert.rejects(readFile(join(cwd, "hidden", "file")), { code: "ENOENT" });
});

test("a later checkpoint in another local thread blocks only file restoration", async t => {
  const { project, json } = await fixture(t, { repo: true });
  async function turn() {
    const thread = await json<Thread>("/threads", "POST", { projectId: project.id }, 201);
    const path = "/threads/" + thread.id;
    await json(path + "/turns", "POST", { text: "Hei", requestId: "run" }, 202);
    await until(async () => (await json<TurnCheckpoint[]>(path + "/checkpoints")).some(entry => entry.completedAt));
    return path;
  }
  const first = await turn();
  await turn();
  const user = (await json<TimelineItem[]>(first + "/timeline")).find(item => item.type === "user")!;
  const conflict = await json<{ error: { code: string } }>(first + "/rewind", "POST", { itemId: user.id, restoreCheckpoint: true }, 409);
  assert.equal(conflict.error.code, "checkpoint_overlap");
  await json(first + "/rewind", "POST", { itemId: user.id });
  assert.deepEqual(await json(first + "/timeline"), []);
});
