import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { after, test } from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { COMPACT_PROMPT, followUpSend, isInvertedSend, planComposerCommand } from "../src/lib/composer-commands.ts";
import { emptyPanel, openSurface, sanitizePanel } from "../src/state/right-panel.ts";
import { closeSsr, loadModule, render } from "./ssr-render.ts";
import { SNOOZE_INDEFINITE_UNTIL } from "../../shared/protocol.ts";

const source = (path: string) => readFileSync(new URL(path, import.meta.url), "utf8");
after(closeSsr);

test("terminal input and resize go over the WebSocket and fall back to REST when it is not open", async () => {
  const { terminalTransport, terminalTabLabel } = await loadModule<typeof import("../src/components/surfaces/TerminalSurface.tsx")>(
    "/src/components/surfaces/TerminalSurface.tsx");
  const calls: string[] = [];
  const rest = {
    input: async (id: string, data: string) => { calls.push(`rest-input:${id}:${JSON.stringify(data)}`); },
    resize: async (id: string, cols: number, rows: number) => { calls.push(`rest-resize:${id}:${cols}x${rows}`); },
  };
  let open = true;
  const stream = {
    sendTerminalInput: (id: string, data: string) => { if (open) calls.push(`ws-input:${id}:${JSON.stringify(data)}`); return open; },
    resizeTerminal: (id: string, cols: number, rows: number) => { if (open) calls.push(`ws-resize:${id}:${cols}x${rows}`); return open; },
  };
  const transport = terminalTransport(stream, rest);
  assert.equal(await transport.input("s1", "\x03"), "ws");
  assert.equal(await transport.resize("s1", 120, 32), "ws");
  open = false;
  assert.equal(await transport.input("s1", "ls\r"), "rest");
  assert.equal(await transport.resize("s1", 80, 24), "rest");
  assert.equal(await terminalTransport(null, rest).input("s2", "x"), "rest");
  assert.deepEqual(calls, [
    'ws-input:s1:"\\u0003"', "ws-resize:s1:120x32", 'rest-input:s1:"ls\\r"', "rest-resize:s1:80x24", 'rest-input:s2:"x"',
  ]);
  assert.equal(terminalTabLabel({ shell: "/usr/bin/bash" }, 0), "bash 1");
  assert.equal(terminalTabLabel({ shell: "C:\\Windows\\pwsh.exe" }, 2), "pwsh.exe 3");
});

test("the terminal surface is a real xterm with WS input, keeping tabs, scripts, clear and interrupt", () => {
  const terminal = source("../src/components/surfaces/TerminalSurface.tsx");
  assert.match(terminal, /<XtermView key=\{session\.id\}/);
  assert.match(terminal, /sendTerminalInput/);
  assert.match(terminal, /resizeTerminal/);
  assert.doesNotMatch(terminal, /t3-term-input/, "the old line input is gone");
  assert.doesNotMatch(terminal, /role="log"/, "output is xterm's buffer, not a <pre> log");
  for (const label of ["Ny terminal", "Prosjektskript", "Avbryt (Ctrl+C)", "Tøm utdata", "Start på nytt"]) assert.ok(terminal.includes(label), label);
  const api = source("../src/lib/api.ts");
  assert.match(api, /resizeTerminal: \(id: string, cols: number, rows: number\)/);
  assert.match(api, /type: "terminal\.input", sessionId, data/);
});

test("the bottom terminal drawer clamps 180 px … 55 % of the viewport and resizes from the keyboard", async () => {
  const { clampDrawerHeight, drawerHeightForKey, DRAWER_HEIGHT } = await loadModule<typeof import("../src/components/BottomTerminalDrawer.tsx")>(
    "/src/components/BottomTerminalDrawer.tsx");
  assert.equal(clampDrawerHeight(50, 1000), 180);
  assert.equal(clampDrawerHeight(900, 1000), 550);
  assert.equal(clampDrawerHeight(300, 1000), 300);
  assert.equal(clampDrawerHeight(Number.NaN, 1000), DRAWER_HEIGHT.default);
  assert.equal(clampDrawerHeight(400, 200), 180, "the minimum wins on very short windows");
  assert.equal(drawerHeightForKey("ArrowUp", false, 300, 1000), 324);
  assert.equal(drawerHeightForKey("ArrowDown", true, 300, 1000), 204);
  assert.equal(drawerHeightForKey("Home", false, 300, 1000), 550);
  assert.equal(drawerHeightForKey("End", false, 300, 1000), 180);
  assert.equal(drawerHeightForKey("Enter", false, 300, 1000), null);
  const drawer = source("../src/components/BottomTerminalDrawer.tsx");
  assert.match(drawer, /className="t3-bottom-terminal" aria-label="Bunnterminal" data-shortcut-scope=""/);
  assert.match(drawer, /variant="drawer"/);
  const app = source("../src/App.tsx");
  assert.match(app, /<BottomTerminalDrawer /);
  const topBar = source("../src/components/TopBar.tsx");
  // T3's three toggles in order: Tråddetaljer, Bunnterminal, Høyrepanel.
  const order = ["details-toggle", "bottom-terminal-toggle", "git-toggle"].map((id) => topBar.indexOf(`id="${id}"`));
  assert.ok(order.every((at) => at > 0) && order[0] < order[1] && order[1] < order[2], `toggle order ${order}`);
});

test("the thread title menu has T3's entries, submenus and enabled states", async () => {
  const { threadTitleMenu, ThreadTitleMenu } = await loadModule<typeof import("../src/components/ThreadTitleMenu.tsx")>(
    "/src/components/ThreadTitleMenu.tsx");
  const context = {
    branch: "main", path: "/repo/agentic-code", running: false, hasPrompt: true, canDelete: true,
    canOpenProjectSettings: true, canOpenSnoozeSettings: true, now: 1_000,
    snoozeOptions: [{ label: "Om 1 time", time: "14:05", at: 3_601_000 }],
  };
  const groups = threadTitleMenu({ pinned: false, archived: false, snoozedUntil: null }, context);
  assert.deepEqual(groups.map((group) => group.map((entry) => entry.label)), [
    ["Finn i tråd", "Ny tråd på main", "Fest tråd", "Fullfør tråd", "Slumre"],
    ["Gi nytt navn", "Generer tittel på nytt"],
    ["Kopier", "Prosjektinnstillinger"],
    ["Arkiver tråd", "Slett"],
  ]);
  const flat = groups.flat();
  assert.deepEqual(flat.find((entry) => entry.id === "copy-menu")?.submenu?.map((entry) => entry.label),
    ["Sti", "Gren", "Trådlenke", "Trådtittel", "Tråd-ID"]);
  assert.deepEqual(flat.find((entry) => entry.id === "snooze-menu")?.submenu, [
    { id: "snooze", label: "Om 1 time", hint: "14:05", at: 3_601_000 },
    { id: "snooze", label: "På ubestemt tid", at: SNOOZE_INDEFINITE_UNTIL },
    { id: "snooze-settings", label: "Rediger slumrealternativer", separator: true },
  ]);
  assert.equal(flat.find((entry) => entry.id === "delete")?.danger, true);

  const busy = threadTitleMenu({ pinned: true, archived: false, snoozedUntil: 5_000 }, { ...context, running: true, hasPrompt: false, branch: null, path: null }).flat();
  const state = (id: string) => busy.find((entry) => entry.id === id);
  assert.equal(state("pin")?.label, "Løsne tråd");
  assert.equal(state("new-on-branch")?.label, "Ny tråd i prosjektet");
  assert.equal(state("copy-menu")?.submenu?.find((entry) => entry.id === "copy-path")?.disabled, true);
  assert.equal(state("copy-menu")?.submenu?.find((entry) => entry.id === "copy-branch")?.disabled, true);
  assert.equal(state("copy-menu")?.submenu?.find((entry) => entry.id === "copy-id")?.disabled, undefined);
  for (const id of ["settle", "snooze-menu", "regenerate", "archive", "delete"]) assert.equal(state(id)?.disabled, true, id);
  const snoozed = threadTitleMenu({ pinned: false, archived: false, snoozedUntil: 5_000 }, context).flat();
  assert.equal(snoozed.find((entry) => entry.id === "snooze-menu")?.submenu?.[0].label, "Fjern slumring");
  assert.equal(threadTitleMenu({ pinned: false, archived: true, snoozedUntil: null }, context).flat().find((entry) => entry.id === "archive")?.disabled, true);

  const html = render(ThreadTitleMenu, { title: "Thread Greeting Placeholder", groups, onSelect: () => {} });
  assert.match(html, /aria-haspopup="menu"/);
  assert.match(html, /Thread Greeting Placeholder/);
  assert.match(html, /data-shortcut-scope=""/);
});

test("/goal, /steer, /compact and /clear are planned from the draft", () => {
  const idle = { hasThread: true, running: false, goalMode: false };
  assert.deepEqual(planComposerCommand("/goal Få alle testene grønne", idle), { kind: "goal-set", goal: "Få alle testene grønne", send: true });
  assert.deepEqual(planComposerCommand("/goal Ship", { ...idle, running: true }), { kind: "goal-set", goal: "Ship", send: false });
  assert.deepEqual(planComposerCommand("/goal", { ...idle, goalMode: true }), { kind: "goal-clear" });
  assert.deepEqual(planComposerCommand("/goal", idle), { kind: "goal-missing" });
  assert.deepEqual(planComposerCommand("/steer hopp over testene", { ...idle, running: true }), { kind: "steer", text: "hopp over testene", delivery: "steer" });
  assert.deepEqual(planComposerCommand("/steer hei", idle), { kind: "steer", text: "hei", delivery: "send" });
  assert.deepEqual(planComposerCommand("/steer", idle), { kind: "steer-missing" });
  assert.deepEqual(planComposerCommand("/compact", { ...idle, running: true }), { kind: "compact", text: COMPACT_PROMPT, delivery: "queue" });
  assert.equal(planComposerCommand("/compact", { ...idle, hasThread: false }), null, "nothing to compact in a draft");
  assert.deepEqual(planComposerCommand("/clear", idle), { kind: "clear" });
  assert.deepEqual(planComposerCommand("/plan", idle), { kind: "local", id: "plan" });
  assert.deepEqual(planComposerCommand("/diff", idle), { kind: "app", id: "diff" });
  assert.deepEqual(planComposerCommand("/find", idle), { kind: "app", id: "find" });
  assert.equal(planComposerCommand("/fork", { ...idle, hasThread: false }), null, "thread-only commands need a thread");
  assert.equal(planComposerCommand("Hva gjør /goal?", idle), null);
  assert.equal(planComposerCommand("/ukjent kommando", idle), null);
});

test("follow-ups steer or queue by setting, and the modifier flips one message", () => {
  assert.deepEqual(followUpSend("steer", false), { delivery: "steer", label: "Styr nå" });
  assert.deepEqual(followUpSend("steer", true), { delivery: "queue", label: "Legg i kø" });
  assert.deepEqual(followUpSend(undefined, false), { delivery: "steer", label: "Styr nå" });
  const key = (ctrlKey: boolean, metaKey: boolean, shiftKey: boolean) => ({ ctrlKey, metaKey, shiftKey });
  assert.equal(isInvertedSend(key(true, false, false), true, false), true, "Ctrl+Enter flips with «Enter sender»");
  assert.equal(isInvertedSend(key(false, true, false), true, true), true, "⌘+Enter on macOS");
  assert.equal(isInvertedSend(key(true, false, false), true, true), false, "Ctrl is not the macOS modifier");
  assert.equal(isInvertedSend(key(true, false, false), false, false), false, "Ctrl+Enter is the plain send key without «Enter sender»");
  assert.equal(isInvertedSend(key(true, false, true), false, false), true, "Ctrl+Shift+Enter flips then");
  const composer = source("../src/components/Composer.tsx");
  assert.match(composer, /<QueueSteerBar items=\{queue\}/);
  assert.match(composer, /SLASH_COMMANDS_V2/);
  assert.match(composer, /Jobber mot mål/);
  assert.match(composer, /settings\.effortDisplay === "bars"/);
});

test("file references open the file at the line, only inside the workspace", async () => {
  const markdown = await loadModule<typeof import("../src/components/RichMarkdown.tsx")>("/src/components/RichMarkdown.tsx");
  const { workspaceRelativePath, FileLinks, Markdown } = markdown;
  assert.equal(workspaceRelativePath("src/app.ts", "/repo"), "src/app.ts");
  assert.equal(workspaceRelativePath("./src/app.ts", "/repo"), "src/app.ts");
  assert.equal(workspaceRelativePath("/repo/web/src/App.tsx", "/repo/"), "web/src/App.tsx");
  assert.equal(workspaceRelativePath("/etc/passwd", "/repo"), null);
  assert.equal(workspaceRelativePath("../secret.ts", "/repo"), null);
  assert.equal(workspaceRelativePath("~/.ssh/config", "/repo"), null);
  assert.equal(workspaceRelativePath("C:\\repo\\a.ts", "C:\\repo"), "a.ts");

  const text = "Se `src/app.ts:42` og [testen](web/test/a.test.ts#L3-L9), men ikke [nett](https://example.com).";
  const linked = renderToStaticMarkup(createElement(FileLinks, { onOpen: () => {} }, createElement(Markdown, { text })));
  assert.match(linked, /<button type="button" class="md-file-ref md-file-ref-code" title="Åpne src\/app\.ts på linje 42">/);
  assert.match(linked, /title="Åpne web\/test\/a\.test\.ts på linje 3–9">testen<\/button>/);
  assert.match(linked, /href="https:\/\/example\.com"/);
  const plain = renderToStaticMarkup(createElement(Markdown, { text }));
  assert.doesNotMatch(plain, /md-file-ref/, "without a workspace the references stay plain text");

  let state = openSurface(emptyPanel, { kind: "file", resource: "src/app.ts", line: 42 });
  assert.deepEqual(state.surfaces[0], { id: "file:src/app.ts", kind: "file", resource: "src/app.ts", line: 42, reveal: 1 });
  state = openSurface(state, { kind: "file", resource: "src/app.ts", line: 7, endLine: 9 });
  assert.equal(state.surfaces.length, 1);
  assert.deepEqual([state.surfaces[0].line, state.surfaces[0].endLine, state.surfaces[0].reveal], [7, 9, 2]);
  assert.deepEqual(openSurface(emptyPanel, { kind: "diff", line: 3 }).surfaces[0], { id: "diff", kind: "diff" });
  const restored = sanitizePanel(JSON.parse(JSON.stringify({ ...state, surfaces: [...state.surfaces, { kind: "file", resource: "b.ts", line: -1 }] })));
  assert.equal(restored.surfaces[0].line, 7);
  assert.equal(restored.surfaces[1].line, undefined, "invalid lines are dropped");
  const files = source("../src/components/surfaces/FilesSurface.tsx");
  assert.match(files, /<FileEditorPane file=\{document\} highlightLine=\{line\}/);
  assert.match(files, /writeProjectFile\(projectId, \{ \.\.\.request/);
});

test("a missing workspace folder shows the amber recovery card with its three actions", async () => {
  const { isWorkspaceMissing, WorkspaceMissingCard } = await loadModule<typeof import("../src/components/WorkspaceMissingCard.tsx")>(
    "/src/components/WorkspaceMissingCard.tsx");
  const apiModule = await loadModule<typeof import("../src/lib/api.ts")>("/src/lib/api.ts");
  assert.equal(isWorkspaceMissing(new apiModule.ApiRequestError(404, { code: "file_not_found", message: "x" })), true);
  assert.equal(isWorkspaceMissing(new apiModule.ApiRequestError(404, { code: "project_not_found", message: "x" })), false);
  assert.equal(isWorkspaceMissing(new apiModule.ApiRequestError(500, { code: "file_not_found", message: "x" })), false);
  const html = render(WorkspaceMissingCard, {
    path: "/run/media/julian/Prosjekter/SDF", onChangeFolder: () => {}, onContinue: () => {}, onRecheck: () => {},
  });
  assert.match(html, /role="alert"/);
  assert.match(html, /Arbeidsmappen mangler/);
  assert.match(html, /\/run\/media\/julian\/Prosjekter\/SDF/);
  for (const label of ["Endre prosjektmappe", "Skjul varsel", "Sjekk på nytt"]) assert.ok(html.includes(label), label);
});
