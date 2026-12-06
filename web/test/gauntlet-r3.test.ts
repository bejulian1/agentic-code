/**
 * Regression tests for PR #6 Gauntlet round 3: the terminal TDZ crash (P0), chunked terminal pastes (1), the editor
 * baseline across remounts (2), the Electron unload lifecycle (3), Ctrl+W (4), `antigravity://` links (5), Google
 * credential isolation (6), the draft hero, the project pickers and the Settings V2 controls that are now live.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { after, test } from "node:test";
import { createElement, type ComponentType } from "react";
import type { Project } from "../../shared/protocol.ts";
import { AGENT_CATALOG } from "../../shared/agents.ts";
import { isDiffFileOpen } from "../src/components/settings/diffs-settings-model.ts";
import { COMPACT_PROMPT } from "../src/lib/composer-commands.ts";
import { slashMenuItems } from "../src/lib/composer-suggest.ts";
import { fileDraftKey, getFileDraft, panelScope, resetFileDrafts, restoreFileBaseline, setFileDraft } from "../src/lib/dirty-files.ts";
import { EXTERNAL_LINK_ERROR_EVENT, externalLinkErrorMessage, openExternal } from "../src/lib/external-link.ts";
import { SLASH_COMMANDS_V2 } from "../src/lib/follow-up.ts";
import {
  compareThreads, filterProjects, moveCursor, projectPickerRows, projectShortcutIndex, projectSubtitle, sortProjects,
} from "../src/lib/project-picker.ts";
import {
  chunkTerminalInput, openTerminalChannel, TERMINAL_INPUT_CHUNK_BYTES, terminalInputQueue, type SocketStatus,
} from "../src/lib/terminal-sessions.ts";
import { closeSsr, loadModule, render } from "./ssr-render.ts";

after(closeSsr);

const web = (path: string) => readFileSync(new URL(`../src/${path}`, import.meta.url), "utf8");
const desktop = (name: string) => readFileSync(new URL(`../../desktop/src/${name}`, import.meta.url), "utf8");
const policy = createRequire(import.meta.url)(fileURLToPath(new URL("../../desktop/src/desktop-policy.cjs", import.meta.url))) as
  typeof import("../../desktop/src/desktop-policy.cjs");
const bytes = (text: string) => new TextEncoder().encode(text).length;

/* Bug 0 — P0 terminal TDZ crash ---------------------------------------------------------------- */

test("bug 0: a stream that reports its status while it is being constructed never crashes the terminal", () => {
  const statuses: SocketStatus[] = [];
  const sent: string[] = [];
  const resized: [number, number][] = [];
  let subscribed: string | null = null;
  // Exactly what `openEventStream` does: `connect()` calls `onStatus("connecting")` synchronously, before it returns.
  const { stream, inputs } = openTerminalChannel({
    sessionId: "s1",
    open: ({ onStatus }) => {
      onStatus("connecting");
      onStatus("connected");
      return {
        setTerminal: (id: string | null) => { subscribed = id; },
        sendTerminalInput: (_id: string, data: string) => { sent.push(data); return true; },
        resizeTerminal: (_id: string, cols: number, rows: number) => { resized.push([cols, rows]); return true; },
        close: () => {},
      };
    },
    onStatus: (status) => statuses.push(status),
    onEvent: () => {},
    resizeOnConnect: () => ({ cols: 80, rows: 24 }),
    rest: async () => {},
  });
  assert.deepEqual(statuses, ["connecting", "connected"], "both synchronous status reports arrived without a ReferenceError");
  assert.deepEqual(resized, [], "a resize before the stream exists is skipped, not thrown");
  assert.equal(subscribed, "s1");
  inputs.push("ls\n");
  assert.deepEqual(sent, ["ls\n"], "the queue works once the stream exists");
  assert.equal(typeof stream.close, "function");

  const surface = web("components/surfaces/TerminalSurface.tsx");
  assert.match(surface, /openTerminalChannel\(\{/);
  assert.doesNotMatch(surface, /const events = openEventStream\(/, "no stream handle is read in its own temporal dead zone");
  const lib = web("lib/terminal-sessions.ts");
  assert.match(lib, /let events: S \| null = null;\s*let inputs: ReturnType<typeof terminalInputQueue> \| null = null;/);
  assert.match(lib, /events\?\.resizeTerminal\(/);
  assert.match(lib, /inputs\?\.pump\(\)/);
  // «Lukk terminal» reports a failed close instead of swallowing it.
  assert.match(surface, /if \(!entry\.exited\) await client\.removeTerminal\(entry\.id\);/);
});

/* Bug 1 — large pastes ------------------------------------------------------------------------ */

test("bug 1: a 20 KiB paste is split into ≤ 4 KiB UTF-8 slices, in order, without splitting characters", () => {
  const paste = ("æøå 🚀 terminal paste line\n").repeat(800);
  assert.ok(bytes(paste) > 20 * 1024);
  const chunks = chunkTerminalInput(paste);
  assert.ok(chunks.length >= 5);
  for (const chunk of chunks) {
    assert.ok(bytes(chunk) <= TERMINAL_INPUT_CHUNK_BYTES, String(bytes(chunk)));
    assert.ok(!/[\ud800-\udbff]$/.test(chunk) && !/^[\udc00-\udfff]/.test(chunk), "no lone surrogate at a slice edge");
  }
  assert.equal(chunks.join(""), paste);
  assert.deepEqual(chunkTerminalInput(""), []);
  assert.deepEqual(chunkTerminalInput("ls"), ["ls"]);

  const sent: string[] = [];
  let status: SocketStatus = "connected";
  const queue = terminalInputQueue({ status: () => status, send: (data) => { sent.push(data); return true; }, rest: async () => {} });
  queue.push(paste);
  assert.equal(sent.join(""), paste, "WebSocket frames carry the whole paste in order");
  assert.ok(sent.every((frame) => bytes(frame) <= TERMINAL_INPUT_CHUNK_BYTES));

  // Over REST, small keys still batch, but never beyond one chunk per request.
  const posted: string[] = [];
  status = "disconnected";
  let release = () => {};
  const rest = terminalInputQueue({ status: () => status, send: () => false,
    rest: (data) => { posted.push(data); return new Promise<void>((resolve) => { release = resolve; }); } });
  rest.push("a");
  rest.push(paste);
  assert.deepEqual(posted, ["a"]);
  assert.ok(rest.size > 1);
  release();
  assert.match(web("../../server/src/ws.ts"), /maxPayload: WS_MAX_PAYLOAD/);
  assert.match(web("../../server/src/ws.ts"), /WS_MAX_PAYLOAD = 128 \* 1024/);
});

/* Bug 2 — editor baseline across remounts ----------------------------------------------------- */

test("bug 2: a restored draft keeps its original baseline on every remount, so a later save still conflicts (409)", () => {
  resetFileDrafts();
  const key = fileDraftKey(panelScope("p1", "t1"), "src/a.ts");
  const original = { text: "original\n", mtimeMs: 100, size: 9 };
  // First mount: the user edits; the registry keeps the draft and the version it was based on.
  const first = restoreFileBaseline(undefined, original);
  setFileDraft(key, { draft: "mine\n", base: first.base, mtimeMs: first.mtimeMs, size: first.size });

  // An agent rewrites the file on disk. Second mount restores the draft…
  const agentEdit = { text: "agent edit\n", mtimeMs: 200, size: 11 };
  const second = restoreFileBaseline(getFileDraft(key), agentEdit);
  assert.deepEqual([second.draft, second.base, second.mtimeMs, second.size], ["mine\n", "original\n", 100, 9]);
  // …and the pane writes the same baseline back (the write-through effect).
  setFileDraft(key, { draft: second.draft, base: second.base, mtimeMs: second.mtimeMs, size: second.size });

  // Third mount: still the original baseline, never the fresh file, so the save sends the old mtime/size → 409.
  const third = restoreFileBaseline(getFileDraft(key), agentEdit);
  assert.deepEqual([third.base, third.mtimeMs, third.size], ["original\n", 100, 9]);
  assert.notEqual(third.mtimeMs, agentEdit.mtimeMs);

  const pane = web("components/surfaces/FileEditorPane.tsx");
  assert.match(pane, /restoreFileBaseline\(restored, \{ text: loadedText, mtimeMs: file\.mtimeMs, size: file\.size \}\)/);
  assert.doesNotMatch(pane, /restored\.base !== loadedText/, "the baseline is never swapped for the freshly loaded file");
  resetFileDrafts();
});

/* Bugs 3 and 4 — Electron lifecycle and Ctrl+W ------------------------------------------------- */

test("bug 3: Electron asks natively before closing with unsaved edits and stops the server only after the windows close", () => {
  assert.equal(policy.UNLOAD_PROMPT.message, "Du har ulagrede filendringer. Vil du lukke uten å lagre?");
  assert.equal(policy.UNLOAD_PROMPT.cancelId, 1);
  assert.equal(policy.closeAfterUnloadPrompt(0), true);
  assert.equal(policy.closeAfterUnloadPrompt(1), false);
  const main = desktop("main.cjs");
  assert.match(main, /win\.webContents\.on\("will-prevent-unload", \(event\) => \{[\s\S]*?showMessageBoxSync\(win,[\s\S]*?if \(closeAfterUnloadPrompt\(response\)\) event\.preventDefault\(\);/);
  assert.match(main, /app\.requestSingleInstanceLock\(\)/);
  assert.match(main, /app\.on\("second-instance"/);
  assert.doesNotMatch(main, /app\.on\("before-quit"/, "nothing stops the server before the unload confirm has run");
  assert.match(main, /app\.on\("will-quit", \(event\) => \{[\s\S]*?child\.stdin\.end\(\);/);
  assert.match(main, /app\.on\("window-all-closed", \(\) => app\.quit\(\)\)/);
});

test("bug 4: Mod+W is always consumed and the production menu has no CmdOrCtrl+W close role", () => {
  const roles = (platform: string) => policy.appMenuTemplate({ platform, devTools: false })
    .flatMap((menu) => [menu.role, ...(menu.submenu ?? []).map((item) => item.role)]);
  for (const platform of ["linux", "win32", "darwin"]) assert.ok(!roles(platform).includes("close"), platform);
  assert.ok(roles("linux").includes("quit"), "Ctrl+Q quits through the unload confirm");
  assert.match(web("App.tsx"), /case "right-panel-close": if \(panelOpen\) closePanel\(\); return true;/);
});

/* Bug 5 — «Åpne i Antigravity» ----------------------------------------------------------------- */

test("bug 5: antigravity://file/… opens; other antigravity authorities are refused; failures surface", async () => {
  assert.equal(policy.safeExternalUrl("antigravity://file/home/me/repo/a.ts:12"), "antigravity://file/home/me/repo/a.ts:12");
  for (const bad of ["antigravity://evil", "antigravity://evil/x", "antigravity://file", "antigravity://file/x?cmd=1",
    "antigravity://vscode.git/clone?url=https://x", "antigravity:file/x"]) {
    assert.equal(policy.safeExternalUrl(bad), null, bad);
  }
  assert.ok(policy.EDITOR_PROTOCOLS.includes("antigravity:"));

  assert.equal(externalLinkErrorMessage("antigravity://file/x", new Error("No application")), "Kunne ikke åpne «antigravity:»-lenken: No application");
  const errors: string[] = [];
  openExternal("antigravity://file/x", { agenticDesktop: { openExternal: () => Promise.reject(new Error("nope")) } },
    (error) => errors.push((error as Error).message));
  const events: string[] = [];
  const host = Object.assign(new EventTarget(), { agenticDesktop: { openExternal: () => Promise.reject(new Error("blocked")) } });
  host.addEventListener(EXTERNAL_LINK_ERROR_EVENT, (event) => events.push(String((event as CustomEvent).detail)));
  openExternal("antigravity://file/y", host);
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.deepEqual(errors, ["Kunne ikke åpne «antigravity:»-lenken: nope"]);
  assert.deepEqual(events, ["Kunne ikke åpne «antigravity:»-lenken: blocked"], "no onError: the app shows a toast");
  assert.match(web("App.tsx"), /window\.addEventListener\(EXTERNAL_LINK_ERROR_EVENT, failed\)/);
});

/* Bug 6 — isolation (client) ------------------------------------------------------------------ */

test("bug 6: the wizard refuses the old Google CLI, ~/.gemini and gcloud; Pi points to its own keys", async () => {
  const wizard = await loadModule<typeof import("../src/components/settings/AddProviderWizardV2.tsx")>("/src/components/settings/AddProviderWizardV2.tsx");
  for (const [command, args] of [["gemini", []], ["/usr/bin/gemini", []], ["gemini.cmd", []], ["npx", ["@google/gemini-cli"]]] as const) {
    assert.ok(wizard.validateAcpCommand(command, args), command);
  }
  assert.equal(wizard.validateAcpCommand("my-acp", ["--acp"]), null);
  const draft = (path: string) => ({ instanceId: "pi_2", kind: "pi" as const, config: { homePath: path } });
  for (const path of ["~/.gemini", "~/.gemini/antigravity", "~/.config/gcloud", "/home/me/.config/gcloud/creds"]) {
    assert.ok(wizard.isolationViolations(draft(path)).some((problem) => problem.includes("Google")), path);
  }
  assert.deepEqual(wizard.isolationViolations(draft("~/.pi-t3/pi_2")), []);

  // The ACP registry list is the built-in catalog, never the old Google CLI.
  const registry = wizard.CATALOG_REGISTRY_AGENTS;
  assert.ok(registry.length >= 10);
  assert.ok(registry.every((entry) => entry.id.startsWith("acp:") && !/gemini/i.test(`${entry.id} ${entry.command} ${entry.args?.join(" ") ?? ""}`)));
  assert.match(web("components/settings/ProvidersSettingsV2.tsx"), /registryAgents=\{registryAgents \?\? CATALOG_REGISTRY_AGENTS\}/);
  assert.match(web("App.tsx"), /registryAgents=\{CATALOG_REGISTRY_AGENTS\}/);

  const pi = AGENT_CATALOG.find(({ id }) => id === "pi")!;
  assert.match(pi.authHint, /Pi-API-nøkkel/);
  assert.match(pi.authHint, /Ikke logg inn med Antigravity-, Codex- eller Claude-kontoer gjennom Pi/);
});

/* The three reference screenshots ------------------------------------------------------------- */

const project = (id: string, extra: Partial<Project> = {}): Project => ({
  id, name: id, path: `/work/${id}`, pinned: false, archived: false, permissionMode: "ask", defaultAgentId: null, defaultModelId: null,
  fallbackAgentId: null, defaultWorkspaceMode: "local", actions: [], createdAt: 0, updatedAt: 0, ...extra,
});

test("project picker logic: sort orders, search, subtitles and Alt+1…9", () => {
  const list = [
    project("old", { createdAt: 1, updatedAt: 50 }), project("new", { createdAt: 3, updatedAt: 10 }),
    project("pinned", { pinned: true, createdAt: 2, updatedAt: 1 }), project("gone", { archived: true, updatedAt: 99 }),
  ];
  assert.deepEqual(sortProjects(list, "updated_at").map(({ id }) => id), ["pinned", "gone", "old", "new"]);
  assert.deepEqual(sortProjects(list, "created_at").map(({ id }) => id), ["pinned", "new", "old", "gone"]);
  assert.deepEqual(sortProjects(list, "manual").map(({ id }) => id), ["pinned", "old", "new", "gone"]);
  const threads = [{ id: "a", pinned: false, createdAt: 1, updatedAt: 9 }, { id: "b", pinned: false, createdAt: 5, updatedAt: 2 }];
  assert.deepEqual([...threads].sort(compareThreads("updated_at")).map(({ id }) => id), ["a", "b"]);
  assert.deepEqual([...threads].sort(compareThreads("created_at")).map(({ id }) => id), ["b", "a"]);

  assert.deepEqual(filterProjects(list, "WORK pin").map(({ id }) => id), ["pinned"], "name and path, any case");
  const rows = projectPickerRows(list, "old", "", "updated_at");
  assert.deepEqual(rows.map(({ project: { id } }) => id), ["pinned", "old", "new"], "archived projects are left out");
  assert.deepEqual(rows.map(({ digit }) => digit), [1, 2, 3]);
  assert.equal(rows[1].subtitle, "Gjeldende · Lokal · /work/old");
  assert.equal(projectSubtitle(project("w", { defaultWorkspaceMode: "worktree" }), false), "Arbeidstre · /work/w");
  const many = projectPickerRows(Array.from({ length: 12 }, (_, index) => project(`p${index}`)), null, "");
  assert.equal(many[8].digit, 9);
  assert.equal(many[9].digit, undefined);

  const key = (input: Partial<KeyboardEvent>) => ({ key: "", code: "", altKey: false, ctrlKey: false, metaKey: false, shiftKey: false, ...input });
  assert.equal(projectShortcutIndex(key({ key: "3", code: "Digit3", altKey: true }), false), 2);
  assert.equal(projectShortcutIndex(key({ key: "3", code: "Digit3" }), true), 2, "a bare digit while the search is empty");
  assert.equal(projectShortcutIndex(key({ key: "3", code: "Digit3" }), false), null, "a digit typed into the search");
  assert.equal(projectShortcutIndex(key({ key: "0", code: "Digit0", altKey: true }), true), null);
  assert.equal(projectShortcutIndex(key({ key: "2", code: "Digit2", altKey: true, ctrlKey: true }), true), null);
  assert.equal(moveCursor(0, 3, -1), 2);
  assert.equal(moveCursor(2, 3, 1), 0);
});

test("screenshot 2: the keyboard project picker renders search, «Prosjekter», rows with hints and the legend", async () => {
  const { ProjectPicker } = await loadModule<typeof import("../src/components/ProjectPickerModal.tsx")>("/src/components/ProjectPickerModal.tsx");
  const html = render(ProjectPicker, {
    projects: [project("agentic-code", { pinned: true, updatedAt: 5 }), project("coolcraft", { updatedAt: 3 })],
    currentProjectId: "agentic-code", onClose: () => {}, onSelect: () => {}, onAddProject: () => {},
  });
  for (const text of ['placeholder="Søk…"', 'aria-label="Tilbake"', ">Prosjekter<", "agentic-code", "Gjeldende · Lokal · /work/agentic-code",
    "Lokal · /work/coolcraft", 'aria-label="Festet"', "Alt+1", "Alt+2", "Legg til nytt prosjekt", "Naviger", "Velg", "Backspace", "Tilbake",
    "Esc", "Lukk"]) {
    assert.ok(html.includes(text), text);
  }
  assert.match(html, /role="listbox"/);
  const app = web("App.tsx");
  assert.match(app, /<ProjectPickerModal open projects=\{projects\}/);
  assert.match(app, /case "projects": return show\(\{ kind: "projects", from: "palette" \}\);/);
  assert.match(web("components/CommandPalette.tsx"), /\{ id: "projects", label: "Bytt prosjekt…"/);
});

test("screenshot 1: the sidebar project popover has search, «Legg til prosjekt» first, «Alle prosjekter» and keyboard rows", async () => {
  const { ProjectFilterPopover } = await loadModule<typeof import("../src/components/Sidebar.tsx")>("/src/components/Sidebar.tsx");
  const props = {
    id: "menu", projects: [project("agentic-code"), project("coolcraft")], selectedId: null, query: "", cursor: 0,
    onQuery: () => {}, onCursor: () => {}, onChoose: () => {}, onAddProject: () => {}, onOpenSettings: () => {},
  };
  const html = render(ProjectFilterPopover, props);
  const order = ["Søk etter prosjekter…", "Legg til prosjekt", "Alle prosjekter", "agentic-code", "coolcraft"].map((text) => html.indexOf(text));
  assert.ok(order.every((at) => at >= 0), JSON.stringify(order));
  assert.deepEqual([...order].sort((a, b) => a - b), order, "in the screenshot's order");
  assert.match(html, /aria-label="Velg prosjekt"/);
  assert.match(html, /aria-selected="true"[^>]*data-active="true"/, "the keyboard cursor starts on «Alle prosjekter»");
  assert.match(html, /aria-label="Innstillinger for agentic-code"/);
  const searching = render(ProjectFilterPopover, { ...props, query: "cool" });
  assert.ok(!searching.includes("Alle prosjekter") && searching.includes("coolcraft") && !searching.includes(">agentic-code<"));
});

test("screenshot 0: the calm draft hero asks «Hva skal vi jobbe med?» above an underlined project link", async () => {
  const { DraftHero, hasRealReadyAgent } = await loadModule<typeof import("../src/components/DraftHero.tsx")>("/src/components/DraftHero.tsx");
  const { StoreContext } = await loadModule<typeof import("../src/state/store.tsx")>("/src/state/store.tsx");
  const hero = (store: object) => render((() => createElement(StoreContext.Provider, { value: store as never },
    createElement(DraftHero, { onOpenSetup: () => {}, onOpenProjectPicker: () => {} }))) as ComponentType<object>, {});
  const base = { loading: false, data: {}, error: "", refresh: async () => {} };
  const ready = hero({ ...base, project: project("agentic-code"), readyAgents: [{ id: "acp:codex" }] });
  assert.match(ready, /<h1[^>]*>Hva skal vi jobbe med\?<\/h1>/);
  assert.match(ready, /data-project-picker="true"[^>]*>agentic-code<\/button>/);
  assert.match(ready, /underline/);
  assert.ok(!ready.includes("Sett opp en agent"), "no setup link while a real agent is ready");
  const none = hero({ ...base, project: null, readyAgents: [{ id: "demo" }] });
  assert.match(none, />Velg prosjekt<\/button>/);
  assert.ok(none.includes("Sett opp en agent"), "the compact setup link shows when only the demo is ready");
  assert.equal(hasRealReadyAgent([{ id: "demo" }]), false);
  assert.match(web("App.tsx"), /onOpenProjectPicker=\{\(\) => show\(\{ kind: "projects" \}\)\}/);
});

/* Settings V2 controls that are now live ------------------------------------------------------ */

test("diffDefaultFileState and showSkillsInSlashMenu are live", () => {
  const none = new Map<string, boolean>();
  assert.equal(isDiffFileOpen("a.ts", "collapsed", none), false);
  assert.equal(isDiffFileOpen("a.ts", "expanded", none), true);
  assert.equal(isDiffFileOpen("a.ts", "collapsed", new Map([["a.ts", true]])), true, "a file the user opened stays open");
  const diff = web("components/surfaces/DiffSurface.tsx");
  assert.match(diff, /isDiffFileOpen\(path, diffSettings\.diffDefaultFileState, fileOverrides\)/);
  assert.match(diff, /getGitDiff\(projectId, threadId, controller\.signal, \{ ignoreWhitespace \}\)/);

  const skills = [{ id: "s1", name: "review-pr" }, { id: "s2", name: "deploy" }];
  const options = { commandText: (command: { id: string }) => command.id, skillText: (skill: { name: string }) => skill.name };
  const on = slashMenuItems(SLASH_COMMANDS_V2, skills, "rev", { ...options, showSkills: true });
  assert.ok(on.some((entry) => entry.kind === "skill" && entry.item.name === "review-pr"));
  const off = slashMenuItems(SLASH_COMMANDS_V2, skills, "rev", { ...options, showSkills: false });
  assert.ok(off.every((entry) => entry.kind === "command"));
  assert.match(web("components/Composer.tsx"), /const showSkillsInSlash = settings\.showSkillsInSlashMenu !== false;/);
});

test("honest /compact copy, one enterToSend source and «Forhåndsvisning» badges on future-only settings", async () => {
  assert.doesNotMatch(COMPACT_PROMPT, /erstatter/, "it never claims to replace the history");
  assert.match(COMPACT_PROMPT, /kompakt sammendrag av tråden/);
  assert.match(SLASH_COMMANDS_V2.find(({ id }) => id === "compact")!.hint, /historikken beholdes/);
  assert.match(web("App.tsx"), /enterToSend: resolvePreferences\(settings\)\.enterToSend/);
  assert.match(web("components/Composer.tsx"), /const enterToSend = preferences\.enterToSend;/);

  const { SettingRow } = await loadModule<typeof import("../src/components/SettingsPrimitives.tsx")>("/src/components/SettingsPrimitives.tsx");
  const html = render(SettingRow, { label: "Pull automatisk", preview: true });
  assert.match(html, /data-preview="true"/);
  assert.match(html, /class="t3-preview-badge"[^>]*>Forhåndsvisning/);
  assert.doesNotMatch(render(SettingRow, { label: "Diff-farger" }), /Forhåndsvisning/);

  const previews: [string, RegExp][] = [
    ["components/settings/SourceControlSettingsV2.tsx", /label="Pull automatisk"[^>]*preview/],
    ["components/settings/SourceControlSettingsV2.tsx", /label="Skriving av commits og pull requests"[^>]*preview/],
    ["components/settings/SourceControlSettingsV2.tsx", /label="Gjennomgangsguider \(beta\)"[^>]*preview/],
    ["components/settings/SourceControlSettingsV2.tsx", /label="Følg pull request-maler"[^>]*preview/],
    ["components/settings/SourceControlSettingsV2.tsx", /label="Skribentmodell for kildekontroll"[^>]*preview/],
    ["components/settings/SourceControlSettingsV2.tsx", /name="GitHub-saker"[\s\S]{0,160}badge=\{<PreviewBadge \/>\}/],
    ["components/settings/ChatSettingsV2.tsx", /CHAT_LABELS\.richTextComposer[\s\S]{0,160}preview/],
    ["components/settings/ChatSettingsV2.tsx", /CHAT_LABELS\.screenReaderAnnouncements\} detail=\{chatHelp\.screenReaderAnnouncements\} disabled=\{busy\} preview/],
    ["components/settings/ThreadsSettingsV2.tsx", /label="Legg til prosjekt starter i"[^>]*preview/],
    ["components/settings/ThreadsSettingsV2.tsx", /label="Klon inn i vertsmapper"[^>]*preview/],
    ["components/settings/MaintenanceLabsSettingsV2.tsx", /label="Se etter leverandøroppdateringer"[^>]*preview/],
    ["components/settings/MaintenanceLabsSettingsV2.tsx", /label="Fortsett tråder etter omstart"[^>]*preview/],
    ["components/settings/MaintenanceLabsSettingsV2.tsx", /label="Bakgrunnsaktivitet"[^>]*preview>/],
    ["components/settings/MaintenanceLabsSettingsV2.tsx", /label="Slett gamle artifakter"[^>]*preview/],
    ["components/settings/MaintenanceLabsSettingsV2.tsx", /label="Slett roterte logger"[^>]*preview/],
    ["components/settings/MaintenanceLabsSettingsV2.tsx", /onChange=\{set\(key\)\} preview \/>/],
  ];
  for (const [file, pattern] of previews) assert.match(web(file), pattern, `${file}: ${pattern}`);
  for (const file of ["SourceControlSettingsV2", "ThreadsSettingsV2", "MaintenanceLabsSettingsV2"]) {
    assert.doesNotMatch(web(`components/settings/${file}.tsx`), /detail="Forhåndsvisning · /, `${file}: one badge style, not a text prefix`);
  }
});
