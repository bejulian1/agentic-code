/**
 * Regression tests for PR #6 Gauntlet round 2: the composer owns every send (H1), unsaved file edits are never lost
 * silently (H2), title-menu submenus stay on screen (H3), the terminal keeps its keys (M1), distinct merge errors
 * (M5), the hardened desktop policy (M10), Lucide/emoji project icons, the terminal input queue and the timeline
 * polish (minimap layout, compact step lines, «Rull til bunnen»).
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { after, test } from "node:test";
import { classifyMergeFailure, sanitizeGhLine } from "../../server/src/git.ts";
import { firstEmoji, formatProjectIcon, isValidProjectIcon, parseProjectIcon } from "../../shared/project-icon.ts";
import { composerEnterAction, planSubmittedCommand } from "../src/lib/composer-commands.ts";
import {
  confirmDiscard, dirtyFilePaths, fileDraftKey, forgetFileDrafts, hasDirtyFiles, installUnloadGuard, isFileDirty, moveFileDrafts,
  panelScope, resetFileDrafts, setFileDraft,
} from "../src/lib/dirty-files.ts";
import { commandForV2 } from "../src/lib/keybindings-v2-dispatch.ts";
import { autoOpenPanelsAfterTurn, describeMergeError, prClickTarget } from "../src/lib/pr-detail.ts";
import { terminalInputQueue, type SocketStatus } from "../src/lib/terminal-sessions.ts";
import { minimapLayout, MINIMAP_ROW } from "../src/lib/timeline-minimap.ts";
import { showScrollToEnd, summarizeSteps, type TimelineStep } from "../src/lib/timeline-steps.ts";
import { closeSsr, loadModule, render } from "./ssr-render.ts";

after(closeSsr);

const web = (path: string) => readFileSync(new URL(`../src/${path}`, import.meta.url), "utf8");
const desktopFile = (name: string) => fileURLToPath(new URL(`../../desktop/src/${name}`, import.meta.url));
const policy = createRequire(import.meta.url)(desktopFile("desktop-policy.cjs")) as typeof import("../../desktop/src/desktop-policy.cjs");

/* H1 ------------------------------------------------------------------------------------------- */

test("H1: the composer owns Enter and Ctrl+Enter; the app never sends «Styr/kø motsatt» on Enter itself", () => {
  const key = (input: Partial<{ key: string; ctrlKey: boolean; metaKey: boolean; shiftKey: boolean; altKey: boolean }>) =>
    ({ key: "Enter", ctrlKey: false, metaKey: false, shiftKey: false, altKey: false, ...input });
  const manual = { enterToSend: false, mac: false, followUp: true, pendingApproval: false };
  // «Enter sender melding» off: Enter is a newline, Ctrl+Enter sends (inverted while a turn runs), Ctrl+Shift+Enter normal.
  assert.equal(composerEnterAction(key({}), manual), null);
  assert.deepEqual(composerEnterAction(key({ ctrlKey: true }), { ...manual, followUp: false }), { invert: false });
  assert.deepEqual(composerEnterAction(key({ ctrlKey: true, shiftKey: true }), manual), { invert: true });
  assert.equal(composerEnterAction(key({ ctrlKey: true }), { ...manual, pendingApproval: true }), null, "approval lock");
  const auto = { ...manual, enterToSend: true };
  assert.deepEqual(composerEnterAction(key({}), auto), { invert: false });
  assert.deepEqual(composerEnterAction(key({ ctrlKey: true }), auto), { invert: true });
  assert.equal(composerEnterAction(key({ shiftKey: true }), auto), null, "Shift+Enter is a newline");
  assert.equal(composerEnterAction(key({ key: "a", ctrlKey: true }), auto), null);

  // enterToSend=false with attachments: sending commands fall back to a message, local ones still run.
  const state = { hasThread: true, running: true, goalMode: false };
  assert.equal(planSubmittedCommand("/steer fix it", state, true), null, "attachments are sent, not dropped");
  assert.equal(planSubmittedCommand("/steer fix it", state, false)?.kind, "steer");
  assert.equal(planSubmittedCommand("/plan", state, true)?.kind, "local", "slash commands work with attachments");
  assert.equal(planSubmittedCommand("hei", state, true), null);

  const app = web("App.tsx");
  assert.match(app, /case "composer-steer-inverse": \{[\s\S]*?if \(!event \|\| event\.key === "Enter"[^)]*\) return false;/);
  assert.match(app, /window\.dispatchEvent\(new CustomEvent\(COMPOSER_SUBMIT_EVENT/);
  assert.match(web("components/Composer.tsx"), /composerEnterAction\(event, \{/);
});

/* H2 ------------------------------------------------------------------------------------------- */

test("H2: unsaved file edits survive thread switches, move with adopted panels and ask before discarding", () => {
  resetFileDrafts();
  const draft = panelScope("p1");
  const key = fileDraftKey(draft, "src/a.ts");
  setFileDraft(key, { text: "changed", base: "original", baseVersion: undefined } as Parameters<typeof setFileDraft>[1]);
  assert.ok(isFileDirty(key) && hasDirtyFiles());
  assert.deepEqual(dirtyFilePaths(draft), ["src/a.ts"]);

  const thread = panelScope("p1", "t1");
  moveFileDrafts(draft, thread);
  assert.ok(!isFileDirty(key));
  assert.deepEqual(dirtyFilePaths(thread), ["src/a.ts"], "the draft panel's edits move to the new thread");

  const moved = fileDraftKey(thread, "src/a.ts");
  const asked: string[] = [];
  assert.equal(confirmDiscard([moved], (message) => { asked.push(message); return false; }), false);
  assert.ok(isFileDirty(moved), "declining keeps the edits");
  assert.match(asked[0], /«src\/a\.ts» har ulagrede endringer/);
  assert.equal(confirmDiscard([moved], () => true), true);
  assert.ok(!hasDirtyFiles());
  assert.equal(confirmDiscard([moved], () => { throw new Error("nothing to ask"); }), true, "clean files close without asking");

  setFileDraft(fileDraftKey(thread, "b.ts"), { text: "x", base: "", baseVersion: undefined } as Parameters<typeof setFileDraft>[1]);
  forgetFileDrafts(thread);
  assert.ok(!hasDirtyFiles(), "deleting a thread drops its drafts");

  // beforeunload asks only while something is dirty.
  let guard: ((event: BeforeUnloadEvent) => void) | undefined;
  const remove = installUnloadGuard({
    addEventListener: ((_: string, listener: (event: BeforeUnloadEvent) => void) => { guard = listener; }) as Window["addEventListener"],
    removeEventListener: (() => { guard = undefined; }) as Window["removeEventListener"],
  });
  const event = () => { let prevented = false; return { preventDefault() { prevented = true; }, returnValue: "x", get prevented() { return prevented; } }; };
  const clean = event();
  guard!(clean as unknown as BeforeUnloadEvent);
  assert.equal(clean.prevented, false);
  setFileDraft(key, { text: "y", base: "", baseVersion: undefined } as Parameters<typeof setFileDraft>[1]);
  const dirty = event();
  guard!(dirty as unknown as BeforeUnloadEvent);
  assert.equal(dirty.prevented, true);
  remove();
  assert.equal(guard, undefined);
  resetFileDrafts();

  // The editor stays mounted (hidden) under the Markdown preview, and tabs show a dirty dot and confirm on close.
  assert.match(web("components/surfaces/FilesSurface.tsx"), /<div className="t3-file-editor-host" hidden=\{previewing\}>/);
  const panel = web("components/RightPanel.tsx");
  assert.match(panel, /if \(key && !confirmDiscard\(\[key\]\)\) return;/);
  assert.match(panel, /t3-fe-dirty/);
  assert.match(web("App.tsx"), /useEffect\(\(\) => installUnloadGuard\(\), \[\]\);/);
});

/* H3 ------------------------------------------------------------------------------------------- */

test("H3: title-menu submenus flip and clamp so they are never clipped", async () => {
  const { submenuPosition } = await loadModule<typeof import("../src/components/ThreadTitleMenu.tsx")>("/src/components/ThreadTitleMenu.tsx");
  const size = { width: 200, height: 160 };
  const viewport = { width: 1000, height: 700 };
  assert.deepEqual(submenuPosition({ left: 100, right: 300, top: 50, bottom: 80 }, size, viewport), { left: 304, top: 46 });
  // Near the right edge it opens to the left.
  assert.deepEqual(submenuPosition({ left: 700, right: 900, top: 50, bottom: 80 }, size, viewport), { left: 496, top: 46 });
  // Near the bottom it moves up; in a narrow window it stays inside the margin.
  assert.equal(submenuPosition({ left: 100, right: 300, top: 650, bottom: 680 }, size, viewport).top, 700 - 8 - 160);
  const narrow = submenuPosition({ left: 10, right: 150, top: 20, bottom: 40 }, size, { width: 320, height: 500 });
  assert.ok(narrow.left >= 8 && narrow.left + size.width <= 320 - 8, JSON.stringify(narrow));
  const css = readFileSync(new URL("../src/components/thread-title-menu.css", import.meta.url), "utf8");
  assert.match(css, /\.t3-title-menu-scroll/);
});

/* M1 ------------------------------------------------------------------------------------------- */

test("M1: Mod+O, Mod+1..9 and Mod+, never fire while the terminal has focus", () => {
  const event = (key: string) => ({ key, code: /^\d$/.test(key) ? `Digit${key}` : key === "," ? "Comma" : `Key${key.toUpperCase()}`,
    ctrlKey: true, metaKey: false, altKey: false, shiftKey: false });
  for (const key of ["o", "1", "9", ","]) {
    assert.equal(commandForV2(event(key), {}, { isDesktop: true, terminalFocus: true }, "linux"), undefined, `Mod+${key}`);
  }
  assert.equal(commandForV2(event("o"), {}, { isDesktop: true }, "linux"), "editor-open-favorite");
  assert.equal(commandForV2(event(","), {}, { isDesktop: true }, "linux"), "settings");
  assert.equal(commandForV2(event("1"), {}, { isDesktop: true }, "linux"), "thread-jump-1");
});

/* M2 ------------------------------------------------------------------------------------------- */

test("M2: terminal input is one FIFO: waits while connecting, then flushes in order, REST batches one at a time", async () => {
  let status: SocketStatus = "connecting";
  const sent: string[] = [];
  const posted: string[] = [];
  let release: () => void = () => {};
  const queue = terminalInputQueue({
    status: () => status,
    send: (data) => { sent.push(data); return true; },
    rest: (data) => { posted.push(data); return new Promise<void>((resolve) => { release = resolve; }); },
  });
  queue.push("l");
  queue.push("s");
  assert.equal(queue.size, 2);
  status = "connected";
  queue.pump();
  assert.deepEqual(sent, ["l", "s"]);

  status = "disconnected";
  queue.push("a");
  queue.push("b");
  queue.push("c");
  assert.deepEqual(posted, ["a"], "one REST request in flight");
  assert.ok(queue.posting);
  release();
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.deepEqual(posted, ["a", "bc"], "the rest follows in order, batched");
  release();
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.equal(queue.size, 0);
});

/* M4/M5 ---------------------------------------------------------------------------------------- */

test("M5: gh merge failures map to stale_head, merge_blocked, gh_auth or gh_failed with a safe detail line", () => {
  const stale = classifyMergeFailure("X Pull request head branch was modified. Review and try the merge again.\n");
  assert.equal(stale.code, "stale_head");
  assert.equal(stale.status, 409);
  const blocked = classifyMergeFailure("X Pull request #6 is not mergeable: the base branch policy prohibits the merge.\n");
  assert.equal(blocked.code, "merge_blocked");
  assert.equal(classifyMergeFailure("GraphQL: Required status check \"ci\" is expected.").code, "merge_blocked");
  assert.equal(classifyMergeFailure("To get started with GitHub CLI, please run:  gh auth login").code, "gh_auth");
  assert.equal(classifyMergeFailure("something odd").code, "gh_failed");
  assert.equal(sanitizeGhLine("\u001b[31mfailed https://user:ghp_abcdefghijklmnop@github.com/x\u001b[0m"), "failed https://github.com/x");

  const staleMessage = describeMergeError({ code: "stale_head", status: 409, message: "x" });
  assert.equal(staleMessage.stale, true);
  const blockedMessage = describeMergeError({ code: "merge_blocked", status: 409, message: "Pull request #6 is not mergeable." });
  assert.equal(blockedMessage.stale, false);
  assert.match(blockedMessage.message, /^GitHub blokkerte flettingen: Pull request #6 is not mergeable\. Sjekk/);
  assert.equal(describeMergeError({ code: "gh_failed", status: 409, message: "nope" }).stale, false, "only stale_head asks for a refresh");

  // M4: «Åpne PR-er i appen» and «Åpne paneler automatisk».
  assert.equal(prClickTarget(undefined, "https://github.com/o/r/pull/1"), "app");
  assert.equal(prClickTarget(false, "https://github.com/o/r/pull/1"), "external");
  assert.equal(prClickTarget(false, undefined), "app");
  assert.deepEqual(autoOpenPanelsAfterTurn({ enabled: false, filesChanged: 9, linkedPr: true }), { diff: false, details: false });
  assert.deepEqual(autoOpenPanelsAfterTurn({ enabled: true, filesChanged: 3, linkedPr: false }), { diff: true, details: false });
});

/* M10 ------------------------------------------------------------------------------------------ */

test("M10: editor links need //file/, mailto is narrow, permissions deny by default and production has no DevTools", () => {
  assert.equal(policy.safeExternalUrl("vscode://file/home/me/a.ts:3"), "vscode://file/home/me/a.ts:3");
  for (const input of ["vscode://vscode.git/clone?url=https://evil.example/x", "vscode://ms-vscode.remote/x", "cursor://file/",
    "zed://file/a?cmd=1", "vscode://extension/evil.ext"]) {
    assert.equal(policy.safeExternalUrl(input), null, input);
  }
  assert.equal(policy.safeExternalUrl("mailto:hei@example.com?subject=Hei"), "mailto:hei@example.com?subject=Hei");
  for (const input of ["mailto:a@example.com?bcc=b@example.com", "mailto:a@example.com,b@example.com", "mailto:?body=x", "mailto:a@example.com?attach=/etc/passwd"]) {
    assert.equal(policy.safeExternalUrl(input), null, input);
  }

  const app = "http://127.0.0.1:4321";
  assert.equal(policy.allowAppPermission("clipboard-sanitized-write", `${app}/`, app), true);
  assert.equal(policy.allowAppPermission("notifications", `${app}/thread/1`, app), true);
  for (const permission of ["media", "geolocation", "midi", "openExternal", "hid", "serial", "clipboard-read"]) {
    assert.equal(policy.allowAppPermission(permission, `${app}/`, app), false, permission);
  }
  assert.equal(policy.allowAppPermission("notifications", "https://evil.example/", app), false, "only the app's origin");

  const roles = (template: ReturnType<typeof policy.appMenuTemplate>) => template.flatMap((menu) => [menu.role, ...(menu.submenu ?? []).map((item) => item.role)]);
  const production = roles(policy.appMenuTemplate({ platform: "linux", devTools: false }));
  assert.ok(!production.includes("toggleDevTools") && !production.includes("reload") && !production.includes("forceReload"));
  assert.ok(production.includes("copy") && production.includes("paste"));
  assert.ok(roles(policy.appMenuTemplate({ platform: "linux", devTools: true })).includes("toggleDevTools"));
  assert.equal(policy.appMenuTemplate({ platform: "darwin", devTools: false })[0].role, "appMenu");

  // A window saved on a display that is gone opens clamped on the primary (first) display.
  const primary = { x: 0, y: 0, width: 1920, height: 1080 };
  const restored = policy.sanitizeWindowState({ x: 4000, y: 100, width: 3000, height: 2000, isMaximized: false }, [primary]);
  assert.ok(restored.width <= primary.width && restored.height <= primary.height, JSON.stringify(restored));

  const main = readFileSync(desktopFile("main.cjs"), "utf8");
  assert.match(main, /setPermissionRequestHandler\(/);
  assert.match(main, /setPermissionCheckHandler\(/);
  assert.match(main, /Menu\.setApplicationMenu\(/);
  assert.match(main, /AGENTIC_CODE_DEVTOOLS === "1"/);
});

/* H4 ------------------------------------------------------------------------------------------- */

test("H4: web links open through the desktop bridge when it exists", async () => {
  const { openExternal, isDesktopApp } = await import("../src/lib/external-link.ts");
  const calls: string[] = [];
  const host = { agenticDesktop: { openExternal: async (url: string) => { calls.push(url); } } } as unknown as Parameters<typeof openExternal>[1];
  assert.equal(isDesktopApp(host), true);
  assert.equal(openExternal("vscode://file/a.ts", host), true);
  assert.deepEqual(calls, ["vscode://file/a.ts"]);
  assert.match(readFileSync(desktopFile("main.cjs"), "utf8"), /function guardNavigation\(/);
});

/* Icons ---------------------------------------------------------------------------------------- */

test("project icons: lucide:, emoji:, mono and stack IDs round-trip and validate without a schema change", async () => {
  assert.deepEqual(parseProjectIcon("lucide:rocket"), { kind: "lucide", name: "rocket" });
  assert.deepEqual(parseProjectIcon("emoji:🚀"), { kind: "emoji", value: "🚀" });
  assert.deepEqual(parseProjectIcon("emoji:👩🏽‍💻"), { kind: "emoji", value: "👩🏽‍💻" });
  assert.deepEqual(parseProjectIcon("emoji:🇳🇴"), { kind: "emoji", value: "🇳🇴" });
  assert.deepEqual(parseProjectIcon("react"), { kind: "stack", name: "react" });
  assert.deepEqual(parseProjectIcon("mono"), { kind: "mono" });
  assert.deepEqual(parseProjectIcon(null), { kind: "mono" });
  assert.deepEqual(parseProjectIcon("<script>"), { kind: "mono" });
  for (const value of ["lucide:rocket", "emoji:🚀", "mono", "react", null]) assert.ok(isValidProjectIcon(value), String(value));
  for (const value of ["lucide:Rocket!", "emoji:abc", "emoji:", "lucide:", "../etc", 42, "x".repeat(80)]) {
    assert.ok(!isValidProjectIcon(value), String(value));
  }
  assert.equal(formatProjectIcon({ kind: "lucide", name: "rocket" }), "lucide:rocket");
  assert.equal(firstEmoji("  🦉 ugle"), "🦉");
  assert.equal(firstEmoji("abc"), null);

  const { ProjectIcon } = await loadModule<typeof import("../src/components/ProjectIcon.tsx")>("/src/components/ProjectIcon.tsx");
  const lucide = render(ProjectIcon, { project: { name: "Agentic", color: "#ef4444", icon: "lucide:rocket" }, size: 20 });
  assert.match(lucide, /<svg/);
  assert.match(lucide, /#ef4444/i, "tinted with the project colour");
  const emoji = render(ProjectIcon, { project: { name: "Agentic", color: null, icon: "emoji:🚀" }, size: 20 });
  assert.match(emoji, /🚀/);

  const { ProjectIconPicker, tabForIcon } = await loadModule<typeof import("../src/components/ProjectIconPicker.tsx")>("/src/components/ProjectIconPicker.tsx");
  assert.equal(tabForIcon("lucide:rocket"), "icons");
  assert.equal(tabForIcon("emoji:🚀"), "emoji");
  assert.equal(tabForIcon("react"), "stack");
  assert.equal(tabForIcon(null), "monogram");
  const picker = render(ProjectIconPicker, { name: "Agentic", icon: "lucide:rocket", color: "#ef4444", onChange: () => {} });
  for (const tab of [">Stack<", ">Ikoner<", ">Emoji<", ">Monogram<"]) assert.ok(picker.includes(tab), tab);
  assert.match(picker, /Søk i Lucide-ikoner/);
  assert.equal((picker.match(/class="t3-ip-swatch"/g) ?? []).length, 18, "18 colour swatches");
});

/* Timeline polish ------------------------------------------------------------------------------ */

test("timeline: minimap rows shrink to fit, compact step lines and «Rull til bunnen» past 160 px", () => {
  assert.deepEqual(minimapLayout(10, 700), { row: MINIMAP_ROW.max, start: 0 });
  const crowded = minimapLayout(500, 600);
  assert.equal(crowded.row, MINIMAP_ROW.min);
  assert.equal(crowded.start, 500 - 200, "the newest entries stay visible");
  assert.deepEqual(minimapLayout(4, 0), { row: MINIMAP_ROW.max, start: 0 }, "hidden: nothing is dropped");

  const tool = (name: string, status: "running" | "done" | "error" = "done", input?: string) =>
    ({ id: name + Math.random(), type: "tool", turnId: "t", createdAt: 0, name, status, input }) as unknown as TimelineStep;
  assert.equal(summarizeSteps([tool("Bash")]), "Kjørte 1 kommando");
  assert.equal(summarizeSteps([tool("Bash"), tool("Read"), tool("Read"), tool("Edit")]), "Kjørte 1 kommando, leste 2 filer, redigerte 1 fil");
  const todos = JSON.stringify({ todos: [{ status: "completed" }, { status: "completed" }, { status: "pending" }, {}, {}, {}] });
  assert.equal(summarizeSteps([tool("TodoWrite", "running", todos)]), "Oppgaver 2/6 …");
  const thinking = { id: "x", type: "thinking", turnId: "t", createdAt: 0, text: "", streaming: false } as unknown as TimelineStep;
  assert.equal(summarizeSteps([thinking]), "Tenkte");

  assert.equal(showScrollToEnd({ scrollHeight: 2000, scrollTop: 1700, clientHeight: 200 }), false, "100 px from the end");
  assert.equal(showScrollToEnd({ scrollHeight: 2000, scrollTop: 1600, clientHeight: 200 }), true, "200 px from the end");
  const timeline = web("components/Timeline.tsx");
  assert.match(timeline, /className="t3-scroll-end"/);
  assert.match(timeline, />Rull til bunnen/);
  assert.match(timeline, /prefers-reduced-motion: reduce/);
});
