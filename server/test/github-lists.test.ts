import assert from "node:assert/strict";
import { chmod, mkdir, symlink, writeFile } from "node:fs/promises";
import { execFileSync } from "node:child_process";
import { join } from "node:path";
import test from "node:test";
import type { GitHubList } from "../../shared/protocol.ts";
import { fixture, git } from "./platform-fixture.ts";

const prs = JSON.stringify([
  { number: 12, title: "Legg til diff-flate", url: "https://github.com/acme/widgets/pull/12", state: "OPEN", author: { login: "kari" },
    updatedAt: "2026-12-01T10:00:00Z", headRefName: "feat/diff", isDraft: true, labels: [{ name: "ui" }] },
  { number: 13, title: "Ugyldig lenke", url: "javascript:alert(1)", state: "OPEN" },
]);
const issues = JSON.stringify([
  { number: 7, title: "Terminalen mister utdata", url: "https://github.com/acme/widgets/issues/7", state: "OPEN", author: null,
    updatedAt: "2026-11-30T08:00:00Z", labels: [] },
]);

async function fakeGh(root: string, script: string) {
  const bin = join(root, "bin");
  await mkdir(bin, { recursive: true });
  await writeFile(join(bin, "gh"), `#!/bin/sh\n${script}\n`);
  await chmod(join(bin, "gh"), 0o755);
  return bin;
}

test("PR and issue lists come from gh for GitHub remotes and explain why they are empty otherwise", { skip: process.platform === "win32" }, async t => {
  const { root, cwd, project, json } = await fixture(t, { repo: true });
  const path = `/projects/${project.id}/git/`;
  const originalPath = process.env.PATH;
  t.after(() => { process.env.PATH = originalPath; });

  const local = await json<GitHubList>(path + "prs");
  assert.equal(local.available, false);
  assert.equal(local.reason, "not_github");

  await git(cwd, "remote", "add", "origin", "https://github.com/acme/widgets.git");
  const bin = await fakeGh(root, [
    'if [ "$1" = "pr" ]; then printf \'%s\' \'' + prs + '\'; exit 0; fi',
    'if [ "$1" = "issue" ]; then printf \'%s\' \'' + issues + '\'; exit 0; fi',
    "exit 1",
  ].join("\n"));
  process.env.PATH = `${bin}:${originalPath}`;

  const pulls = await json<GitHubList>(path + "prs");
  assert.equal(pulls.available, true);
  assert.equal(pulls.repo, "acme/widgets");
  assert.deepEqual(pulls.items, [{
    number: 12, title: "Legg til diff-flate", url: "https://github.com/acme/widgets/pull/12", state: "OPEN", author: "kari",
    updatedAt: "2026-12-01T10:00:00Z", branch: "feat/diff", isDraft: true, labels: ["ui"],
  }]);
  const open = await json<GitHubList>(path + "issues");
  assert.equal(open.items[0].number, 7);
  assert.equal(open.items[0].author, null);

  await fakeGh(root, "exit 4");
  const failed = await json<GitHubList>(path + "issues");
  assert.equal(failed.available, false);
  assert.equal(failed.reason, "gh_failed");

  // Only git on PATH: gh is missing.
  const gitOnly = join(root, "git-only");
  await mkdir(gitOnly);
  await symlink(execFileSync("sh", ["-c", "command -v git"], { encoding: "utf8" }).trim(), join(gitOnly, "git"));
  process.env.PATH = gitOnly;
  const missing = await json<GitHubList>(path + "prs");
  assert.equal(missing.reason, "gh_missing");
  process.env.PATH = originalPath;
  await json(path + "prs", "POST", {}, 404);
});
