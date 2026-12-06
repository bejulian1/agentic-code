import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { after, test } from "node:test";
import { createElement, type ComponentType, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { GitHubItem } from "../../shared/protocol.ts";
import { ApiRequestError, UNSUPPORTED_ENDPOINT_MESSAGE } from "../src/lib/api.ts";
import {
  buildMergeRequest, defaultMergeMethod, detailLoadError, issuePrompt, LAST_MERGE_METHOD_KEY, otherPullRequests, readLastMergeMethod,
  showMoreLabel, visibleDetailRows, writeLastMergeMethod,
} from "../src/lib/pr-merge-wiring.ts";
import { closeSsr, loadModule } from "./ssr-render.ts";

const source = (path: string) => readFileSync(new URL(path, import.meta.url), "utf8");
after(closeSsr);

const OID = "0123456789abcdef0123456789abcdef01234567";

function memoryStorage(initial: Record<string, string> = {}) {
  const values = new Map(Object.entries(initial));
  return { getItem: (key: string) => values.get(key) ?? null, setItem: (key: string, value: string) => { values.set(key, value); }, values };
}

const item = (number: number, fields: Partial<GitHubItem> = {}): GitHubItem => ({
  number, title: `PR ${number}`, url: `https://github.com/o/r/pull/${number}`, state: "OPEN", author: "octo",
  updatedAt: "2026-12-01T10:00:00Z", labels: [], ...fields,
});

test("the merge request always carries the reviewed head commit", () => {
  assert.deepEqual(buildMergeRequest({ headRefOid: OID }, "squash", true), { expectedHeadOid: OID, method: "squash", deleteBranch: true });
  assert.equal(buildMergeRequest({ headRefOid: OID }, "rebase", false).expectedHeadOid, OID);
  // The loader rebuilds the body from the detail on screen, never from what the pane handed it.
  const loader = source("../src/components/PrDetailLoader.tsx");
  assert.match(loader, /buildMergeRequest\(detail!, request\.method, request\.deleteBranch\)/);
  assert.match(loader, /mergePullRequest\(projectId, number, body, threadId\)/);
  assert.match(loader, /rerunPullRequestChecks\(projectId, number, threadId\)/);
  assert.match(loader, /getPullRequestDetail\(projectId, number, threadId, signal\)/);
  assert.match(loader, /request === sequence\.current/);
});

test("the merge method remembers the last choice unless Settings names one", () => {
  const storage = memoryStorage();
  assert.equal(readLastMergeMethod(storage), null);
  writeLastMergeMethod("squash", storage);
  assert.equal(storage.values.get(LAST_MERGE_METHOD_KEY), "squash");
  assert.equal(readLastMergeMethod(storage), "squash");
  assert.equal(defaultMergeMethod("last-selected", storage), "squash");
  assert.equal(defaultMergeMethod("rebase", storage), "rebase");
  assert.equal(defaultMergeMethod(undefined, memoryStorage({ [LAST_MERGE_METHOD_KEY]: "bogus" })), "merge");
  const broken = { getItem: () => { throw new Error("blocked"); }, setItem: () => { throw new Error("blocked"); } };
  assert.equal(readLastMergeMethod(broken), null);
  assert.doesNotThrow(() => writeLastMergeMethod("merge", broken));
});

test("Thread details rows follow the Utseende checklist", () => {
  const defaults = visibleDetailRows({});
  assert.ok(defaults.has("linked-pr") && defaults.has("lineage") && defaults.has("previous-agents") && defaults.has("tags"));
  assert.ok(!defaults.has("thread-id") && !defaults.has("tokens") && !defaults.has("turns") && !defaults.has("checkpoints"));
  const custom = visibleDetailRows({ threadDetails: ["lineage", "thread-id", "nonsense"] });
  assert.deepEqual([...custom], ["lineage", "thread-id"]);
  const card = source("../src/components/ThreadDetailsCard.tsx");
  for (const id of ["workspace", "editor", "scripts", "branch", "linked-pr", "commit-push", "changes", "lineage", "previous-agents",
    "thread-id", "tokens", "turns", "checkpoints", "tags"]) assert.ok(card.includes(`rows.has("${id}")`), id);
});

test("other pull requests skip the linked one and put the thread's branch first", () => {
  const list = {
    available: true,
    items: [item(1, { updatedAt: "2026-12-03T00:00:00Z" }), item(4, { branch: "feat/x", updatedAt: "2026-11-01T00:00:00Z" }),
      item(6, { updatedAt: "2026-12-05T00:00:00Z" })],
  };
  assert.deepEqual(otherPullRequests(list, { number: 1, url: "https://github.com/o/r/pull/1" }, "feat/x").map(({ number }) => number), [4, 6]);
  assert.deepEqual(otherPullRequests(list, null, null).map(({ number }) => number), [6, 1, 4]);
  assert.deepEqual(otherPullRequests({ available: false, items: list.items }, null), []);
  assert.deepEqual(otherPullRequests(null, null), []);
  assert.equal(showMoreLabel(3), "Vis 3 flere");
  assert.equal(showMoreLabel(0), "");
});

test("detail load errors explain an outdated server", () => {
  assert.equal(detailLoadError(new ApiRequestError(404, { code: "not_found", message: "x" })), UNSUPPORTED_ENDPOINT_MESSAGE);
  assert.equal(detailLoadError(new ApiRequestError(500, { code: "gh_failed", message: "gh feilet" })), "gh feilet");
  assert.equal(detailLoadError("weird"), "Kunne ikke hente detaljene fra GitHub.");
  assert.match(issuePrompt({ number: 7, title: "Krasj", url: "https://github.com/o/r/issues/7" }), /^Løs sak #7: Krasj/);
});

test("Reviews opens PR and issue details in place and the details card merges in the app", () => {
  const reviews = source("../src/components/ReviewsView.tsx");
  assert.match(reviews, /Tilbake til listen/);
  assert.match(reviews, /<PrDetailLoader[^>]*onOpenFile=\{openedProject\.id === activeProject\?\.id \? onOpenFile : undefined\}/,
    "files only open from a PR in the active project");
  assert.match(reviews, /<IssueDetailLoader/);
  assert.match(reviews, /setOpened\(\{ key, projectId: item\.projectId, number: item\.number \}\)/);
  assert.match(reviews, /result\?\.key === key/);
  assert.doesNotMatch(reviews, /aria-pressed/);
  const card = source("../src/components/ThreadDetailsCard.tsx");
  assert.match(card, /setPrDetail\(number\)/);
  assert.match(card, /<PrDetailLoader projectId=\{project\.id\} threadId=\{thread\.id\} number=\{prDetail\}/);
  assert.match(card, /showMoreLabel\(hiddenPrs\)/);
  assert.match(card, /className="t3-details-card"[^>]*data-shortcut-scope=""/);
  assert.match(source("../src/components/thread-details-card.css"), /\.t3-lineage-row \.t3-live-dot \{ background: var\(--accent-fg\)/);
  // Escape inside the merge confirmation cancels it instead of closing the surrounding sheet.
  assert.match(source("../src/components/PrDetailPanel.tsx"), /t3-pr-confirm"[^>]*data-escape-scope=""/);
});

test("PrDetailLoader and IssueDetailLoader render a calm loading state inside the store", async () => {
  const { AppProvider } = await loadModule<{ AppProvider: ComponentType<{ client: unknown; connect: unknown; children: ReactNode }> }>("/src/state/store.tsx");
  const { PrDetailLoader, IssueDetailLoader } = await loadModule<{
    PrDetailLoader: ComponentType<{ projectId: string; number: number }>; IssueDetailLoader: ComponentType<{ projectId: string; number: number }>;
  }>("/src/components/PrDetailLoader.tsx");
  const never = () => new Promise(() => {});
  const client = new Proxy({}, { get: () => never });
  const connect = () => ({ setThread() {}, setTerminal() {}, close() {} });
  const pr = renderToStaticMarkup(createElement(AppProvider, { client, connect }, createElement(PrDetailLoader, { projectId: "p", number: 42 })));
  assert.match(pr, /data-shortcut-scope=""/);
  assert.match(pr, /aria-busy="true"/);
  assert.match(pr, /Henter pull request #42/);
  const issue = renderToStaticMarkup(createElement(AppProvider, { client, connect }, createElement(IssueDetailLoader, { projectId: "p", number: 7 })));
  assert.match(issue, /Henter sak #7/);
});
