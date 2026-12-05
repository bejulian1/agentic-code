import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import {
  activateSurface, clampPanelWidth, closeSurface, emptyPanel, MAX_SURFACES, openSurface, PANEL_WIDTH, sanitizePanel, stepSurface,
} from "../src/state/right-panel.ts";
import { parsePatch, splitRows, totals, untrackedFile, isTestPath } from "../src/lib/diff.ts";
import { parseAnsi, stripAnsi } from "../src/lib/ansi.ts";
import { applySuggestion, findTrigger, mentionFor, rankByQuery, SLASH_COMMANDS } from "../src/lib/composer-suggest.ts";
import {
  canTravel, clampSidebarWidth, detectStackIcon, emptyHistory, findHits, formatElapsed, separatorKey, SIDEBAR_WIDTH, travel, visit,
} from "../src/lib/navigation.ts";
import { hostMonogram, siteMarkFor } from "../src/lib/links.ts";
import { STACK_AND_SITE_MARKS } from "../src/components/brand-marks.ts";
import { PROJECT_ICON_CHOICES } from "../src/lib/project-icon.ts";

test("right panel opens, focuses, closes to a neighbour and steps through tabs", () => {
  let state = openSurface(emptyPanel, { kind: "diff" });
  assert.equal(state.open, true);
  assert.equal(state.activeId, "diff");
  state = openSurface(state, { kind: "files" });
  state = openSurface(state, { kind: "thread", resource: "child-1", title: "Audit PR 1" });
  assert.deepEqual(state.surfaces.map((surface) => surface.id), ["diff", "files", "thread:child-1"]);
  // Opening an existing singleton focuses it instead of duplicating.
  state = openSurface(state, { kind: "diff" });
  assert.equal(state.surfaces.length, 3);
  assert.equal(state.activeId, "diff");
  // New tabs land right after the active one.
  state = openSurface(state, { kind: "terminal" });
  assert.deepEqual(state.surfaces.map((surface) => surface.id), ["diff", "terminal", "files", "thread:child-1"]);
  // Closing the active tab selects the tab to its right, or the previous one at the end.
  state = closeSurface(state, "terminal");
  assert.equal(state.activeId, "files");
  state = activateSurface(state, "thread:child-1");
  state = closeSurface(state, "thread:child-1");
  assert.equal(state.activeId, "files");
  assert.equal(stepSurface(state, 1).activeId, "diff");
  assert.equal(stepSurface(state, -1).activeId, "diff");
  state = closeSurface(closeSurface({ ...state, maximized: true }, "diff"), "files");
  assert.deepEqual(state, { open: true, surfaces: [], activeId: null, maximized: false });
});

test("right panel caps the number of tabs and sanitizes stored state", () => {
  let state = emptyPanel;
  for (let index = 0; index < MAX_SURFACES + 4; index++) state = openSurface(state, { kind: "file", resource: `src/${index}.ts` });
  assert.equal(state.surfaces.length, MAX_SURFACES);
  assert.equal(state.activeId, `file:src/${MAX_SURFACES + 3}.ts`);
  const restored = sanitizePanel({ open: true, maximized: "yes", activeId: "nope", surfaces: [
    { id: "diff", kind: "diff" }, { id: "bad", kind: "evil" }, { id: "thread:a", kind: "thread", resource: "a" }, "junk",
  ] });
  assert.deepEqual(restored.surfaces.map((surface) => surface.id), ["diff", "thread:a"]);
  assert.ok(restored.activeId === "diff" || restored.activeId === "thread:a");
  assert.equal(restored.maximized, false);
  assert.deepEqual(sanitizePanel(null), emptyPanel);
  assert.equal(clampPanelWidth(10), PANEL_WIDTH.min);
  assert.equal(clampPanelWidth(5000), PANEL_WIDTH.max);
  assert.equal(clampPanelWidth(900, 1000), 640, "the chat keeps at least 360 px");
});

test("unified diff parsing keeps line numbers, statuses and side-by-side pairs", () => {
  const patch = [
    "diff --git a/src/app.ts b/src/app.ts",
    "index 1111111..2222222 100644",
    "--- a/src/app.ts",
    "+++ b/src/app.ts",
    "@@ -1,3 +1,4 @@",
    " const a = 1;",
    "-const b = 2;",
    "--- not a header inside a hunk",
    "+const b = 3;",
    "+const c = 4;",
    " export { a };",
    "diff --git a/old.md b/docs/new.md",
    "similarity index 100%",
    "rename from old.md",
    "rename to docs/new.md",
    "diff --git a/logo.png b/logo.png",
    "Binary files a/logo.png and b/logo.png differ",
    "diff --git a/src/app.test.ts b/src/app.test.ts",
    "new file mode 100644",
    "--- /dev/null",
    "+++ b/src/app.test.ts",
    "@@ -0,0 +1 @@",
    "+test();",
  ].join("\n");
  const files = parsePatch(patch);
  assert.deepEqual(files.map((file) => [file.path, file.status]), [
    ["src/app.ts", "modified"], ["docs/new.md", "renamed"], ["logo.png", "binary"], ["src/app.test.ts", "added"],
  ]);
  const [app] = files;
  assert.equal(app.additions, 2);
  assert.equal(app.deletions, 2);
  const deletion = app.rows.find((row) => row.kind === "deletion" && row.text.startsWith("-- not"));
  assert.ok(deletion, "a deleted line starting with -- stays a deletion inside a hunk");
  assert.equal(app.rows.find((row) => row.text === "const c = 4;")?.next, 3);
  const pairs = splitRows(app.rows);
  const paired = pairs.find((pair) => pair.left?.text === "const b = 2;");
  assert.equal(paired?.right?.text, "const b = 3;");
  assert.deepEqual(totals(files), { additions: 3, deletions: 2 });
  assert.equal(untrackedFile("notes.txt", "a\nb\n").additions, 2);
  assert.equal(isTestPath("src/app.test.ts"), true);
  assert.equal(isTestPath("web/test/fixture.ts"), true);
  assert.equal(isTestPath("src/contest.ts"), false);
});

test("ANSI output keeps colours and drops cursor control", () => {
  const lines = parseAnsi("\u001b[1;31mFeil\u001b[0m ok\n\u001b[38;5;46mgrønn\u001b[39m\nprogress 10%\rprogress 100%\u001b[2K");
  assert.equal(lines.length, 3);
  assert.equal(lines[0][0].text, "Feil");
  assert.equal(lines[0][0].style.bold, true);
  assert.match(String(lines[0][0].style.fg), /--ansi-1/);
  assert.equal(lines[0][1].text, " ok");
  assert.ok(lines[1][0].style.fg);
  assert.equal(lines[2].map((segment) => segment.text).join(""), "progress 100%");
  assert.equal(stripAnsi("\u001b[32mgrønn\u001b[0m"), "grønn");
});

test("composer triggers for /, @ and $ with token replacement", () => {
  assert.deepEqual(findTrigger("/pl", 3), { char: "/", query: "pl", start: 0, end: 3 });
  assert.equal(findTrigger("se src/app/", 11), null, "a / inside a path is not a command");
  assert.equal(findTrigger("hei /plan", 9), null, "/ only counts at the start of the message");
  assert.deepEqual(findTrigger("se på @src/ap", 13), { char: "@", query: "src/ap", start: 6, end: 13 });
  assert.deepEqual(findTrigger("bruk ($rev", 10), { char: "$", query: "rev", start: 6, end: 10 });
  assert.equal(findTrigger("koster $5/mnd", 13), null);
  const trigger = findTrigger("se @ap og", 6)!;
  assert.deepEqual(applySuggestion("se @ap og", trigger, "@src/app.ts"), { text: "se @src/app.ts og", caret: 14 });
  assert.equal(mentionFor("docs/My File.md"), '@"docs/My File.md"');
  assert.deepEqual(rankByQuery(SLASH_COMMANDS, "f", (command) => command.id).map((command) => command.id), ["files", "fork", "diff"], "prefix matches before substring matches");
  assert.ok(SLASH_COMMANDS.every((command) => command.label === `/${command.id}` && command.hint));
});

test("thread history, sidebar width, elapsed time and find hits", () => {
  let history = visit(visit(visit(emptyHistory, "a"), "b"), "c");
  assert.equal(visit(history, "c"), history);
  history = travel(history, -1);
  assert.equal(history.entries[history.index], "b");
  history = travel(history, -1, (id) => id !== "a");
  assert.equal(history.entries[history.index], "b", "missing threads are skipped");
  assert.equal(canTravel(history, 1), true);
  history = visit(history, "d");
  assert.deepEqual(history.entries, ["a", "b", "d"]);
  assert.equal(canTravel(history, 1), false);
  assert.equal(clampSidebarWidth(100), SIDEBAR_WIDTH.min);
  assert.equal(clampSidebarWidth(Number.NaN), SIDEBAR_WIDTH.default);
  assert.equal(separatorKey("ArrowRight", false, 264, SIDEBAR_WIDTH, 1), 280);
  assert.equal(separatorKey("ArrowRight", false, 460, PANEL_WIDTH, -1), 444, "the right panel grows to the left");
  assert.equal(separatorKey("Home", false, 300, SIDEBAR_WIDTH), SIDEBAR_WIDTH.min);
  assert.equal(separatorKey("a", false, 300, SIDEBAR_WIDTH), null);
  assert.equal(formatElapsed(110_000), "1m 50s");
  assert.equal(formatElapsed(4_000), "4s");
  const hits = findHits([{ id: "1", text: "Rød rev, RØD bil" }, { id: "2", text: "ingen" }, { id: "3", text: "rød" }], "rød");
  assert.deepEqual(hits, [{ itemId: "1", occurrence: 0 }, { itemId: "1", occurrence: 1 }, { itemId: "3", occurrence: 0 }]);
  assert.deepEqual(findHits([{ id: "1", text: "x" }], "  "), []);
});

test("stack detection and link marks resolve offline icons", () => {
  assert.equal(detectStackIcon(["package.json", "vite.config.ts"], JSON.stringify({ dependencies: { react: "19" } })), "react");
  assert.equal(detectStackIcon(["Cargo.toml"]), "rust");
  assert.equal(detectStackIcon(["pyproject.toml"]), "python");
  assert.equal(detectStackIcon(["package.json"], "{not json"), "nodejs");
  assert.equal(detectStackIcon(["README.md"]), null);
  for (const name of PROJECT_ICON_CHOICES) {
    assert.ok(name === "react" || Object.hasOwn(STACK_AND_SITE_MARKS, name), `${name} has a bundled mark`);
  }
  const sites = ["www.npmjs.com", "linear.app", "www.figma.com", "vite.dev", "docs.rs", "crates.io", "pypi.org", "claude.ai",
    "vercel.com", "developers.cloudflare.com", "supabase.com", "stripe.com", "nodejs.org", "go.dev", "react.dev", "www.typescriptlang.org",
    "tailwindcss.com", "nextjs.org", "www.notion.so", "discord.com", "www.youtube.com", "platform.openai.com", "docs.anthropic.com",
    "www.docker.com", "vuejs.org", "svelte.dev"];
  for (const host of sites) assert.ok(siteMarkFor(host), `${host} has a mark`);
  assert.deepEqual(siteMarkFor("claude.ai"), { kind: "agent", brand: "claude" });
  assert.equal(siteMarkFor("example.org"), null);
  const mono = hostMonogram("blog.example.co.uk");
  assert.equal(mono.letter, "E");
  assert.equal(hostMonogram("example.org").hue, mono.hue);
});

test("workspace stylesheet styles find highlights, ANSI colours and the right panel", () => {
  const css = readFileSync(new URL("../src/styles/workspace.css", import.meta.url), "utf8");
  for (const selector of ["::highlight(thread-find)", "::highlight(thread-find-active)", ".t3-right-panel", ".t3-tab-strip", ".t3-details-card",
    ".t3-suggest", ".md-link-monogram", ".md-html-dialog"]) assert.ok(css.includes(selector), selector);
  for (let index = 0; index < 16; index++) assert.ok(css.includes(`--ansi-${index}:`), `--ansi-${index}`);
  const main = readFileSync(new URL("../src/main.tsx", import.meta.url), "utf8");
  assert.match(main, /styles\/workspace\.css/);
});
