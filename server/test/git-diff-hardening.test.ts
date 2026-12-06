import assert from "node:assert/strict";
import { chmod, mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import type { GitDiff, GitHubList } from "../../shared/protocol.ts";
import { describeGhFailure, githubRepoArgument } from "../src/git.ts";
import { fixture, git } from "./platform-fixture.ts";

test("diffs keep a/ and b/ prefixes regardless of user config and report truncation", async t => {
  const { cwd, project, json } = await fixture(t, { repo: true });
  await git(cwd, "config", "diff.mnemonicPrefix", "true");
  await git(cwd, "config", "diff.noprefix", "true");
  await writeFile(join(cwd, "tracked.txt"), "changed\n");
  const diff = await json<GitDiff>(`/projects/${project.id}/git/diff`);
  assert.match(diff.unstaged, /^diff --git a\/tracked\.txt b\/tracked\.txt$/m);
  assert.match(diff.unstaged, /^--- a\/tracked\.txt$/m);
  assert.match(diff.unstaged, /^\+\+\+ b\/tracked\.txt$/m);
  assert.equal(diff.truncated, undefined);

  // 700 KB of changed lines exceeds the 512 KB cap.
  await writeFile(join(cwd, "tracked.txt"), `${"x".repeat(99)}\n`.repeat(7_000));
  const big = await json<GitDiff>(`/projects/${project.id}/git/diff`);
  assert.deepEqual(big.truncated, { staged: false, unstaged: true });
  assert.ok(Buffer.byteLength(big.unstaged) <= 512 * 1024);
});

test("gh lists target the repo shown in the header and explain non-auth failures", { skip: process.platform === "win32" }, async t => {
  assert.equal(githubRepoArgument("https://github.com/acme/widgets", "acme/widgets"), "acme/widgets");
  assert.equal(githubRepoArgument("https://ghe.example.com/team/app", "team/app"), "ghe.example.com/team/app");
  assert.equal(githubRepoArgument("https://github.com/acme/widgets", "acme/widgets; rm -rf"), null);
  assert.equal(describeGhFailure("To get started with GitHub CLI, please run:  gh auth login").reason, "gh_auth");
  const notFound = describeGhFailure("GraphQL: Could not resolve to a Repository with the name 'acme/gone'. (repository)\n");
  assert.equal(notFound.reason, "gh_failed");
  assert.match(notFound.message, /Could not resolve to a Repository/);

  const { root, cwd, project, json } = await fixture(t, { repo: true });
  await git(cwd, "remote", "add", "upstream", "https://github.com/someone-else/widgets.git");
  await git(cwd, "remote", "add", "origin", "https://github.com/acme/widgets.git");
  const bin = join(root, "bin");
  const argsFile = join(root, "gh-args");
  await mkdir(bin, { recursive: true });
  await writeFile(join(bin, "gh"), `#!/bin/sh\nprintf '%s\\n' "$@" > '${argsFile}'\nprintf '[]'\n`);
  await chmod(join(bin, "gh"), 0o755);
  const originalPath = process.env.PATH;
  t.after(() => { process.env.PATH = originalPath; });
  process.env.PATH = `${bin}:${originalPath}`;

  const pulls = await json<GitHubList>(`/projects/${project.id}/git/prs`);
  assert.equal(pulls.available, true);
  assert.equal(pulls.repo, "acme/widgets");
  const args = (await readFile(argsFile, "utf8")).trim().split("\n");
  assert.deepEqual(args.slice(0, 4), ["pr", "list", "-R", "acme/widgets"]);

  await writeFile(join(bin, "gh"), "#!/bin/sh\necho 'HTTP 502: Bad Gateway (https://api.github.com/graphql)' >&2\nexit 1\n");
  const failed = await json<GitHubList>(`/projects/${project.id}/git/issues`);
  assert.equal(failed.reason, "gh_failed");
  assert.match(failed.message ?? "", /HTTP 502/);
  assert.doesNotMatch(failed.message ?? "", /auth status/);

  await writeFile(join(bin, "gh"), "#!/bin/sh\necho 'gh: To use GitHub CLI in automation, set the GH_TOKEN environment variable.' >&2\nexit 4\n");
  const auth = await json<GitHubList>(`/projects/${project.id}/git/issues`);
  assert.equal(auth.reason, "gh_auth");
});
