import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { after, test } from "node:test";
import type { GitHubCheck, GitHubIssueDetail, GitHubPullRequestDetail } from "../../shared/protocol.ts";
import {
  classifyCheck, describeMergeError, isFullSha, mergeAvailability, prStateLabel, resolveDefaultMergeMethod, reviewDecisionLabel,
  shortSha, sortChecks, summarizeChecks,
} from "../src/lib/pr-detail.ts";
import { closeSsr, loadModule, render } from "./ssr-render.ts";

const source = (path: string) => readFileSync(new URL(path, import.meta.url), "utf8");
after(closeSsr);

const OID = "0123456789abcdef0123456789abcdef01234567";
const check = (name: string, fields: Partial<GitHubCheck>): GitHubCheck => ({
  name, state: "", status: "", conclusion: "", link: "", workflow: "CI", ...fields,
});
const pr = (overrides: Partial<GitHubPullRequestDetail> = {}): GitHubPullRequestDetail => ({
  number: 42, title: "Add the merge pane", body: "Adds **merging** in the app.", state: "OPEN", url: "https://github.com/o/r/pull/42",
  author: "octo", comments: [{ author: "reviewer", body: "Looks _good_", createdAt: "2026-12-01T10:00:00Z" }],
  isDraft: false, headRefOid: OID, headRefName: "feat/merge", baseRefName: "main", mergeable: "MERGEABLE", mergeStateStatus: "CLEAN",
  reviewDecision: "APPROVED", additions: 120, deletions: 7, changedFiles: 2,
  checks: [
    check("build", { status: "COMPLETED", conclusion: "SUCCESS", link: "https://github.com/o/r/actions/runs/1" }),
    check("lint", { status: "COMPLETED", conclusion: "FAILURE", link: "https://github.com/o/r/actions/runs/2" }),
    check("e2e", { status: "IN_PROGRESS" }),
    check("deploy/preview", { state: "PENDING", workflow: "" }),
    check("docs", { status: "COMPLETED", conclusion: "SKIPPED" }),
  ],
  files: [{ path: "web/src/a.tsx", additions: 100, deletions: 5 }, { path: "web/test/a.test.ts", additions: 20, deletions: 2 }],
  ...overrides,
});

test("check runs and commit statuses fold into one outcome", () => {
  assert.equal(classifyCheck(check("a", { status: "COMPLETED", conclusion: "SUCCESS" })), "pass");
  assert.equal(classifyCheck(check("a", { status: "COMPLETED", conclusion: "TIMED_OUT" })), "fail");
  assert.equal(classifyCheck(check("a", { status: "COMPLETED", conclusion: "CANCELLED" })), "fail");
  assert.equal(classifyCheck(check("a", { status: "QUEUED" })), "pending");
  assert.equal(classifyCheck(check("a", { state: "SUCCESS", status: "SUCCESS" })), "pass", "commit status");
  assert.equal(classifyCheck(check("a", { state: "ERROR", status: "ERROR" })), "fail");
  assert.equal(classifyCheck(check("a", { state: "PENDING", status: "PENDING" })), "pending");
  assert.equal(classifyCheck(check("a", { status: "COMPLETED", conclusion: "SKIPPED" })), "skipped");
  assert.equal(classifyCheck(check("a", { status: "COMPLETED", conclusion: "NEUTRAL" })), "neutral");
});

test("the check summary counts passed, failed and running and sorts failures first", () => {
  const summary = summarizeChecks(pr().checks);
  assert.equal(summary.label, "1 bestått · 1 feilet · 2 pågår · 1 hoppet over");
  assert.equal(summary.tone, "danger");
  assert.deepEqual([summary.passed, summary.failed, summary.pending, summary.total], [1, 1, 2, 5]);
  assert.equal(summarizeChecks([]).label, "Ingen sjekker");
  assert.equal(summarizeChecks([check("a", { status: "COMPLETED", conclusion: "SUCCESS" })]).tone, "success");
  assert.deepEqual(sortChecks(pr().checks).map(({ check: entry }) => entry.name), ["lint", "e2e", "deploy/preview", "build", "docs"]);
});

test("state, review and merge availability labels", () => {
  assert.equal(prStateLabel({ state: "OPEN", isDraft: false }).label, "Åpen");
  assert.equal(prStateLabel({ state: "OPEN", isDraft: true }).label, "Utkast");
  assert.equal(prStateLabel({ state: "MERGED", isDraft: false }).label, "Flettet");
  assert.equal(prStateLabel({ state: "CLOSED", isDraft: false }).label, "Lukket");
  assert.equal(reviewDecisionLabel("CHANGES_REQUESTED")?.label, "Endringer etterspurt");
  assert.equal(reviewDecisionLabel(""), null);
  assert.deepEqual(mergeAvailability(pr()), { ok: true });
  assert.equal(mergeAvailability(pr({ isDraft: true })).ok, false);
  assert.equal(mergeAvailability(pr({ state: "MERGED" })).ok, false);
  assert.equal(mergeAvailability(pr({ mergeable: "CONFLICTING" })).ok, false);
  assert.equal(mergeAvailability(pr({ headRefOid: "abc123" })).ok, false, "a short or missing SHA can never be merged");
  assert.match((mergeAvailability(pr({ mergeStateStatus: "BLOCKED" })) as { warning: string }).warning, /blokkert/);
  assert.equal(isFullSha(OID), true);
  assert.equal(isFullSha(OID.slice(1)), false);
  assert.equal(shortSha(OID), "0123456");
});

test("merge method defaults and calm stale-head errors", () => {
  assert.equal(resolveDefaultMergeMethod("squash", "rebase"), "squash");
  assert.equal(resolveDefaultMergeMethod("last-selected", "rebase"), "rebase");
  assert.equal(resolveDefaultMergeMethod(undefined, "nonsense"), "merge");
  const stale = describeMergeError({ status: 409, code: "stale_head", message: "Head branch was modified." });
  assert.equal(stale.stale, true);
  assert.match(stale.message, /nye commits/);
  const blocked = describeMergeError({ status: 409, code: "merge_blocked", message: "At least 1 approving review is required." });
  assert.equal(blocked.stale, false);
  assert.match(blocked.message, /blokkerte flettingen: At least 1 approving review is required\. Sjekk/);
  const generic = describeMergeError({ status: 409, code: "gh_failed", message: "GitHub CLI kunne ikke fullføre handlingen." });
  assert.equal(generic.stale, false, "a generic gh failure is no longer reported as a stale head");
  assert.match(generic.message, /avviste flettingen/);
  assert.equal(describeMergeError({ status: 501, code: "gh_unavailable" }).stale, false);
  assert.equal(describeMergeError(new Error("boom")).message, "boom");
  assert.equal(describeMergeError(null).message, "Flettingen mislyktes.");
});

test("PrDetailPanel renders header, branch flow, stats, body, checks, files and comments", async () => {
  const { PrDetailPanel } = await loadModule<typeof import("../src/components/PrDetailPanel.tsx")>("/src/components/PrDetailPanel.tsx");
  const html = render(PrDetailPanel, {
    detail: pr(), defaultMergeMethod: "squash", onMerge: () => {}, onRerunChecks: () => {}, onRefresh: () => {}, onOpenFile: () => {},
  });
  assert.match(html, /Add the merge pane/);
  assert.match(html, /#42/);
  assert.match(html, /Åpen/);
  assert.match(html, /<code>feat\/merge<\/code>.*→.*<code>main<\/code>/s);
  assert.match(html, /\+120/);
  assert.match(html, /−7/);
  assert.match(html, /2 filer/);
  assert.match(html, /Godkjent/);
  assert.match(html, /<strong>merging<\/strong>/, "body goes through RichMarkdown");
  assert.match(html, /1 bestått · 1 feilet · 2 pågår/);
  assert.match(html, /Kjør feilede på nytt/);
  assert.match(html, /data-outcome="fail".*data-outcome="pending"/s);
  assert.match(html, /href="https:\/\/github\.com\/o\/r\/actions\/runs\/2"[^>]*rel="noopener noreferrer"/);
  assert.match(html, /web\/src\/a\.tsx/);
  assert.match(html, /reviewer/);
  // Merge bar: method selector pre-filled from the default, branch deletion opt-in, no confirmation yet.
  assert.match(html, /<option value="squash"[^>]*selected=""[^>]*>Slå sammen \(Squash\)<\/option>/);
  assert.match(html, /Flett \(Merge\)/);
  assert.match(html, /Rebase/);
  assert.match(html, /Slett gren etter fletting/);
  assert.match(html, /Flett pull request/);
  assert.doesNotMatch(html, /Bekreft fletting/);
});

test("rerun is offered only when a check failed, and drafts or merged PRs cannot be merged", async () => {
  const { PrDetailPanel } = await loadModule<typeof import("../src/components/PrDetailPanel.tsx")>("/src/components/PrDetailPanel.tsx");
  const green = render(PrDetailPanel, {
    detail: pr({ checks: [check("build", { status: "COMPLETED", conclusion: "SUCCESS" })] }), onMerge: () => {}, onRerunChecks: () => {},
  });
  assert.doesNotMatch(green, /Kjør feilede på nytt/);
  const draft = render(PrDetailPanel, { detail: pr({ isDraft: true }), onMerge: () => {} });
  assert.match(draft, /Utkast/);
  assert.match(draft, /Utkast kan ikke flettes/);
  assert.doesNotMatch(draft, /Flett pull request/);
  const merged = render(PrDetailPanel, { detail: pr({ state: "MERGED" }), onMerge: () => {} });
  assert.match(merged, /Flettet/);
  assert.match(merged, /allerede flettet/);
  const readOnly = render(PrDetailPanel, { detail: pr() });
  assert.doesNotMatch(readOnly, /Flett pull request/, "no merge bar without onMerge");
});

test("IssueDetailPanel shows labels, body, comments and «Start tråd fra sak»", async () => {
  const { IssueDetailPanel } = await loadModule<typeof import("../src/components/PrDetailPanel.tsx")>("/src/components/PrDetailPanel.tsx");
  const issue: GitHubIssueDetail = {
    number: 7, title: "Terminal loses focus", body: "Steps:\n\n1. open\n2. type", state: "OPEN", url: "https://github.com/o/r/issues/7",
    author: "julia", labels: ["bug", "terminal"], comments: [],
  };
  let started: GitHubIssueDetail | null = null;
  const html = render(IssueDetailPanel, { detail: issue, onStartThread: (detail) => { started = detail; } });
  assert.match(html, /Terminal loses focus/);
  assert.match(html, /#7/);
  assert.match(html, /Åpen/);
  assert.match(html, /bug/);
  assert.match(html, /terminal/);
  assert.match(html, /<ol/);
  assert.match(html, /Ingen kommentarer ennå/);
  assert.match(html, /Start tråd fra sak/);
  assert.equal(started, null);
});

test("merging is two-step, armed after 400 ms, and sends the reviewed head SHA", () => {
  const panel = source("../src/components/PrDetailPanel.tsx");
  assert.match(panel, /MERGE_ARM_DELAY_MS = 400/);
  assert.match(panel, /setTimeout\(\(\) => setArmed\(true\), MERGE_ARM_DELAY_MS\)/);
  assert.match(panel, /cancel\.current\?\.focus\(\)/, "Cancel takes focus so Enter or a double-click never confirms");
  assert.match(panel, /disabled=\{!armed \|\| pending\}/);
  assert.match(panel, /onMerge\(\{ method, deleteBranch, expectedHeadOid: detail\.headRefOid \}\)/);
  assert.match(panel, /describeMergeError\(failure\)/);
  // New commits on the head cancel a pending confirmation.
  assert.match(panel, /reviewedOid\.current === detail\.headRefOid/);
});
