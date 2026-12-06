import assert from "node:assert/strict";
import { after, test } from "node:test";
import { isIndefiniteSnooze, SNOOZE_INDEFINITE_UNTIL, type GitHubItem, type GitHubList, type Project, type Thread } from "../../shared/protocol.ts";
import { snoozeMenuEntries, threadContextMenu, threadMoveBlocker, type ThreadMenuContext } from "../src/lib/sidebar-model.ts";
import { submenuPosition } from "../src/lib/menu-position.ts";
import {
  activeFilterCount, applyReviewFilters, discoverLabels, EMPTY_REVIEW_FILTERS, mergeReviewLists, parseReviewSearch, planReviewFetch,
  repoContextLine, repoFromUrl, reviewsHeading, reviewSearchPlaceholder, reviewViews, sortReviews, visibleReviews, withLabelToken, type ReviewRow,
} from "../src/lib/reviews-model.ts";
import { closeSsr, loadModule, render } from "./ssr-render.ts";

after(closeSsr);

const thread = (id: string, extra: Partial<Thread> = {}): Thread => ({
  id, projectId: "p1", title: `Tråd ${id}`, tags: [], agentId: "acp:claude", modelId: null, permissionMode: "ask", planMode: false,
  goalMode: false, pinned: false, archived: false, unread: false, running: false, awaitingApproval: false, createdAt: 1, updatedAt: 1, ...extra,
});
const context = (extra: Partial<ThreadMenuContext> = {}): ThreadMenuContext => ({
  now: 1_000, project: { id: "p1", name: "agentic-code" }, projects: [{ id: "p1", name: "agentic-code" }, { id: "p2", name: "nettside" }],
  branch: "main", path: "/repo/agentic-code", snoozeOptions: [{ label: "Om 1 time", time: "15:00", at: 3_601_000 }, { label: "I kveld", time: "18:00", at: 9_000_000 }],
  canDelete: true, canRegenerate: true, canOpenSnoozeSettings: true, ...extra,
});

test("indefinite snooze is a safe integer sentinel shown as «På ubestemt tid»", async () => {
  assert.ok(Number.isSafeInteger(SNOOZE_INDEFINITE_UNTIL));
  assert.equal(new Date(SNOOZE_INDEFINITE_UNTIL).getTime(), SNOOZE_INDEFINITE_UNTIL, "the latest valid Date");
  assert.equal(isIndefiniteSnooze(SNOOZE_INDEFINITE_UNTIL), true);
  assert.equal(isIndefiniteSnooze(Date.now() + 86_400_000), false);
  assert.equal(isIndefiniteSnooze(null), false);
  const { formatWake, getSidebarSections } = await loadModule<typeof import("../src/components/Sidebar.tsx")>("/src/components/Sidebar.tsx");
  assert.equal(formatWake(SNOOZE_INDEFINITE_UNTIL, Date.now()), "På ubestemt tid");
  const now = Date.now();
  const sections = getSidebarSections([
    thread("forever", { snoozedUntil: SNOOZE_INDEFINITE_UNTIL }), thread("soon", { snoozedUntil: now + 60_000 }), thread("inbox"),
  ], { now, separateWorking: false });
  assert.deepEqual(sections.snoozed.map(({ id }) => id), ["soon", "forever"], "indefinite snoozes sit at the bottom");
  assert.deepEqual(sections.inbox.map(({ id }) => id), ["inbox"]);
});

test("the sidebar right-click menu has T3's groups and «Slumre ▸», «Flytt til prosjekt ▸» and «Kopier ▸» flyouts", () => {
  const groups = threadContextMenu(thread("t1", { branch: "feat/x" }), context());
  assert.deepEqual(groups.map((group) => group.map((entry) => entry.label)), [
    ["Ny tråd på feat/x", "Fest tråd", "Fullfør tråd", "Slumre"],
    ["Gi nytt navn", "Generer tittel på nytt", "Merk som ulest", "Flytt til prosjekt", "Filtrer på agentic-code"],
    ["Kopier", "Prosjektinnstillinger"],
    ["Arkiver tråd", "Slett"],
  ]);
  const flat = groups.flat();
  const entry = (id: string) => flat.find((item) => item.id === id)!;
  assert.deepEqual(entry("snooze-menu").submenu?.map((item) => [item.label, item.hint ?? null, !!item.separator]), [
    ["Om 1 time", "15:00", false], ["I kveld", "18:00", false], ["På ubestemt tid", null, false],
    ["Velg tidspunkt …", null, true], ["Rediger slumrealternativer", null, false],
  ]);
  assert.equal(entry("snooze-menu").submenu?.find((item) => item.label === "På ubestemt tid")?.at, SNOOZE_INDEFINITE_UNTIL);
  assert.deepEqual(entry("copy-menu").submenu?.map((item) => item.label), ["Sti", "Gren", "Trådlenke", "Trådtittel", "Tråd-ID"]);
  assert.deepEqual(entry("move-menu").submenu?.map((item) => [item.label, item.projectId]), [["nettside", "p2"]], "only other projects");
  assert.equal(entry("delete").danger, true);

  const noPath = threadContextMenu(thread("t2"), context({ branch: null, path: null })).flat();
  const copy = noPath.find((item) => item.id === "copy-menu")!.submenu!;
  assert.equal(copy.find((item) => item.id === "copy-path")?.disabled, true);
  assert.equal(copy.find((item) => item.id === "copy-branch")?.disabled, true);
  assert.equal(noPath[0].label, "Ny tråd i agentic-code");
});

test("menu states: archived, snoozed, running, worktree and lone-project threads", () => {
  const archived = threadContextMenu(thread("a", { archived: true, unread: true, pinned: true }), context()).flat();
  assert.deepEqual(archived.slice(0, 3).map((item) => item.label), ["Ny tråd i agentic-code", "Løsne tråd", "Flytt tilbake til innboks"]);
  assert.equal(archived.some((item) => item.id === "archive"), false, "no «Arkiver tråd» once archived");
  assert.equal(archived.some((item) => item.id === "mark-unread"), false, "«Merk som ulest» only when read");

  const snoozed = snoozeMenuEntries({ snoozedUntil: SNOOZE_INDEFINITE_UNTIL }, context());
  assert.equal(snoozed[0].label, "Fjern slumring");
  assert.equal(snoozed.some((item) => item.label === "På ubestemt tid"), false, "already indefinite");

  const running = threadContextMenu(thread("r", { running: true }), context()).flat();
  for (const id of ["settle", "snooze-menu", "regenerate", "move-menu", "archive", "delete"]) {
    assert.equal(running.find((item) => item.id === id)?.disabled, true, id);
  }
  assert.match(running.find((item) => item.id === "move-menu")!.reason!, /Stopp den aktive turen/);
  const worktree = threadContextMenu(thread("w", { worktreePath: "/wt/x", branch: "feat/x" }), context()).flat();
  assert.equal(worktree.find((item) => item.id === "move-menu")?.disabled, true);
  assert.match(threadMoveBlocker({ running: false, awaitingApproval: false, worktreePath: "/wt", parentThreadId: null }) ?? "", /arbeidstre/);
  assert.equal(threadMoveBlocker({ running: false, awaitingApproval: false, worktreePath: null, parentThreadId: null }), null);
  const alone = threadContextMenu(thread("s"), context({ projects: [{ id: "p1", name: "agentic-code" }], canDelete: false, canRegenerate: false })).flat();
  assert.equal(alone.find((item) => item.id === "move-menu")?.reason, "Ingen andre aktive prosjekter.");
  assert.equal(alone.some((item) => item.id === "delete"), false);
  assert.equal(alone.find((item) => item.id === "regenerate")?.disabled, true);
});

test("flyouts open beside their row, flip left at the edge and stay inside the viewport", () => {
  const viewport = { width: 1000, height: 600 };
  assert.deepEqual(submenuPosition({ left: 100, right: 300, top: 200, bottom: 228 }, { width: 200, height: 150 }, viewport), { left: 304, top: 196 });
  assert.deepEqual(submenuPosition({ left: 700, right: 900, top: 200, bottom: 228 }, { width: 200, height: 150 }, viewport), { left: 496, top: 196 });
  assert.deepEqual(submenuPosition({ left: 100, right: 300, top: 580, bottom: 600 }, { width: 200, height: 150 }, viewport), { left: 304, top: 442 });
});

test("ThreadContextMenu renders groups with «▸» flyout triggers and ThreadTitleMenu offers «På ubestemt tid»", async () => {
  const { ThreadContextMenu } = await loadModule<typeof import("../src/components/Sidebar.tsx")>("/src/components/Sidebar.tsx");
  const html = render(ThreadContextMenu, {
    label: "Valg for Tråd", point: { x: 10, y: 10 }, onClose: () => {},
    groups: [[{ label: "Slumre", submenu: [{ label: "På ubestemt tid" }] }, { label: "Fest tråd" }], [{ label: "Kopier", submenu: [{ label: "Sti", disabled: true }] }]],
  });
  assert.equal(html.match(/aria-haspopup="menu"/g)?.length, 2);
  assert.match(html, /aria-expanded="false"/);
  assert.match(html, /role="group"/);
  assert.doesNotMatch(html, /data-submenu/, "flyouts render only when opened");

  const { threadTitleMenu } = await loadModule<typeof import("../src/components/ThreadTitleMenu.tsx")>("/src/components/ThreadTitleMenu.tsx");
  const title = threadTitleMenu({ pinned: false, archived: false, snoozedUntil: null }, {
    branch: "main", path: "/r", running: false, hasPrompt: true, canDelete: true, canOpenProjectSettings: true, snoozeOptions: [], now: 1,
  }).flat();
  assert.deepEqual(title.find((item) => item.id === "snooze-menu")?.submenu?.map((item) => item.label), ["På ubestemt tid"]);
  assert.deepEqual(title.find((item) => item.id === "copy-menu")?.submenu?.map((item) => item.label), ["Sti", "Gren", "Trådlenke", "Trådtittel", "Tråd-ID"]);
});

const item = (number: number, extra: Partial<GitHubItem> = {}): GitHubItem => ({
  number, title: `PR ${number}`, url: `https://github.com/bejulian1/agentic-code/pull/${number}`, state: "OPEN", author: "bejulian1",
  updatedAt: `2026-12-0${(number % 9) + 1}T10:00:00Z`, labels: [], ...extra,
});
const list = (repo: string | null, items: GitHubItem[], extra: Partial<GitHubList> = {}): GitHubList => ({ available: true, repo, items, ...extra });

test("«Alle» plans one gh call per folder and repo and merges lists without duplicate rows", () => {
  const projects = [
    { id: "a", path: "/code/app", archived: false }, { id: "b", path: "/code/app/", archived: false },
    { id: "c", path: "/code/site", archived: false }, { id: "d", path: "/code/old", archived: true }, { id: "e", path: "/code/clone", archived: false },
  ];
  assert.deepEqual(planReviewFetch(projects).map(({ id }) => id), ["a", "c", "e"], "same folder once, archived skipped");
  assert.deepEqual(planReviewFetch(projects, new Map([["a", "bejulian1/agentic-code"], ["e", "BeJulian1/Agentic-Code"]]), "c").map(({ id }) => id), ["c", "a"],
    "a known repo is asked once, the open project first");

  const merged = mergeReviewLists([
    { projectId: "a", list: list("bejulian1/agentic-code", [item(1), item(2, { isDraft: true })]) },
    { projectId: "e", list: list("bejulian1/agentic-code", [item(2), item(3)]) },
    { projectId: "c", list: list("bejulian1/site", [item(9, { url: "https://github.com/bejulian1/site/pull/9" })]) },
    { projectId: "local", list: { available: false, reason: "not_github", message: "Repoet ligger ikke på GitHub.", repo: null, items: [] } },
    { projectId: "broken", list: null },
  ]);
  assert.equal(merged.available, true);
  assert.deepEqual(merged.rows.map((row) => [row.number, row.projectId, row.repo]), [
    [1, "a", "bejulian1/agentic-code"], [2, "a", "bejulian1/agentic-code"], [3, "e", "bejulian1/agentic-code"], [9, "c", "bejulian1/site"],
  ]);
  assert.deepEqual(merged.repos, ["bejulian1/agentic-code", "bejulian1/site"]);
  assert.equal(merged.knownRepos.get("e"), "bejulian1/agentic-code");
  assert.equal(repoContextLine(merged), "GitHub · github.com · 3 prosjekter");
  assert.equal(repoFromUrl("https://github.com/o/r/issues/4"), "o/r");

  const none = mergeReviewLists([{ projectId: "x", list: { available: false, reason: "gh_missing", message: "Installer gh", items: [] } }]);
  assert.equal(none.available, false);
  assert.equal(none.failure?.reason, "gh_missing");
});

const rows: ReviewRow[] = [
  { ...item(12, { title: "Fiks diff-visning", labels: ["bug", "ui"], branch: "fix/diff", createdAt: "2026-11-01T00:00:00Z", updatedAt: "2026-12-05T00:00:00Z" }), projectId: "a", repo: "bejulian1/agentic-code" },
  { ...item(15, { title: "Ny sidebar", isDraft: true, labels: ["needs review"], author: "octocat", createdAt: "2026-12-01T00:00:00Z", updatedAt: "2026-12-02T00:00:00Z" }), projectId: "a", repo: "bejulian1/agentic-code" },
  { ...item(3, { title: "Forside", labels: [], url: "https://github.com/bejulian1/site/pull/3", createdAt: "2026-10-01T00:00:00Z", updatedAt: "2026-12-06T00:00:00Z" }), projectId: "c", repo: "bejulian1/site" },
];
const numbers = (list: readonly ReviewRow[]) => list.map((row) => row.number);

test("search understands plain text, #number and label:/author:/repo:/is:draft tokens", () => {
  assert.deepEqual(parseReviewSearch('diff label:"Needs Review" author:@OctoCat repo:site is:draft extra'), {
    terms: ["diff", "extra"], labels: ["needs review"], authors: ["octocat"], repos: ["site"], draft: true,
  });
  assert.equal(parseReviewSearch("-is:draft").draft, false);
  assert.equal(parseReviewSearch("is:ready").draft, false);
  const find = (query: string) => numbers(visibleReviews(rows, { query, sort: "number", filters: EMPTY_REVIEW_FILTERS, view: "open", isLinked: () => false }));
  assert.deepEqual(find("diff"), [12]);
  assert.deepEqual(find("#15"), [15]);
  assert.deepEqual(find("fix/diff"), [12], "branch");
  assert.deepEqual(find("site"), [3], "repo");
  assert.deepEqual(find("label:bug"), [12]);
  assert.deepEqual(find('label:"needs review"'), [15]);
  assert.deepEqual(find("author:octocat"), [15]);
  assert.deepEqual(find("is:draft"), [15]);
  assert.deepEqual(find("-is:draft"), [12, 3]);
  assert.deepEqual(find("repo:agentic"), [15, 12]);
  assert.equal(withLabelToken("diff", "needs review"), 'diff label:"needs review"');
  assert.equal(withLabelToken("label:bug", "bug"), "label:bug");
  assert.equal(reviewSearchPlaceholder("prs"), "Søk i pull requests, eller label:bug");
  assert.equal(reviewSearchPlaceholder("issues"), "Søk i saker, eller label:bug");
});

test("sort, filters and views narrow and order the rows", () => {
  assert.deepEqual(numbers(sortReviews(rows, "updated")), [3, 12, 15]);
  assert.deepEqual(numbers(sortReviews(rows, "newest")), [15, 12, 3]);
  assert.deepEqual(numbers(sortReviews(rows, "oldest")), [3, 12, 15]);
  assert.deepEqual(numbers(sortReviews(rows, "number")), [15, 12, 3]);
  const linked = (row: ReviewRow) => row.number === 12;
  assert.deepEqual(numbers(applyReviewFilters(rows, { ...EMPTY_REVIEW_FILTERS, status: "draft" }, linked)), [15]);
  assert.deepEqual(numbers(applyReviewFilters(rows, { ...EMPTY_REVIEW_FILTERS, status: "ready" }, linked)), [12, 3]);
  assert.deepEqual(numbers(applyReviewFilters(rows, { ...EMPTY_REVIEW_FILTERS, labels: ["bug", "ui"] }, linked)), [12]);
  assert.deepEqual(numbers(applyReviewFilters(rows, { ...EMPTY_REVIEW_FILTERS, linkedOnly: true }, linked)), [12]);
  assert.equal(activeFilterCount({ status: "draft", labels: ["bug", "ui"], linkedOnly: true }), 4);
  assert.equal(activeFilterCount(EMPTY_REVIEW_FILTERS), 0);
  assert.deepEqual(discoverLabels(rows), ["bug", "needs review", "ui"]);
  assert.deepEqual(reviewViews("prs").map((view) => view.label), ["Alle åpne", "Utkast", "Koblet til tråder", "Med etiketter"]);
  assert.deepEqual(reviewViews("issues").map((view) => view.label), ["Alle åpne", "Med etiketter"]);
  const view = (id: "drafts" | "linked" | "labeled") => numbers(visibleReviews(rows, { query: "", sort: "number", filters: EMPTY_REVIEW_FILTERS, view: id, isLinked: linked }));
  assert.deepEqual(view("drafts"), [15]);
  assert.deepEqual(view("linked"), [12]);
  assert.deepEqual(view("labeled"), [15, 12]);
  assert.equal(reviewsHeading("prs", 3), "Åpne pull requests · 3");
  assert.equal(reviewsHeading("issues", 1), "Åpne saker · 1");
});

test("ReviewsView defaults to «Alle» with several projects and wires the toolbar", async () => {
  const { defaultReviewsScope } = await loadModule<typeof import("../src/components/ReviewsView.tsx")>("/src/components/ReviewsView.tsx");
  const project = (archived = false) => ({ archived }) as Pick<Project, "archived">;
  assert.equal(defaultReviewsScope([project(), project()]), "all");
  assert.equal(defaultReviewsScope([project(), project(true)]), null);
  const { readFileSync } = await import("node:fs");
  const view = readFileSync(new URL("../src/components/ReviewsView.tsx", import.meta.url), "utf8");
  for (const text of ["Visninger", "Filtre", "Sorter", "Kun koblet til tråd", "Nullstill", "Alle", "repoContextLine(merged)", "startDraftWith(item.projectId"]) {
    assert.ok(view.includes(text), `ReviewsView mangler ${text}`);
  }
});
