import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import test from "node:test";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import type { ProviderInstanceConfig, WsServerEvent } from "../../shared/protocol.ts";
import { ApiRequestError, createApi, isFileConflict, isQueuedDelivery } from "../src/lib/api.ts";
import { commandForV2, threadJumpIndex, whenMatches } from "../src/lib/keybindings-v2-dispatch.ts";
import { applyLiveAppearance, appearanceExtraSettingsPatch, liveAppearance } from "../src/lib/live-appearance.ts";
import {
  builtinProviderMeta, instanceEnvChanges, maskedInstanceEnv, draftToCreateInstance, instanceWireId, patchToUpdateInstance, shortInstanceId, wireInstanceToDraft,
} from "../src/lib/provider-instances.ts";
import { normalizeSectionId, rankSettings, SETTINGS_GROUPS, SETTINGS_SECTIONS, textMatches } from "../src/lib/settings-compat.ts";
import { appearanceCache } from "../src/lib/themes.ts";

// Node strips types from .ts files, but not JSX. Transpile .tsx modules on load so the Settings V2 pages load here.
registerHooks({
  load(url, context, nextLoad) {
    if (!url.startsWith("file:") || !url.endsWith(".tsx")) return nextLoad(url, context);
    const source = readFileSync(fileURLToPath(url), "utf8");
    const { outputText } = ts.transpileModule(source, {
      fileName: fileURLToPath(url),
      compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX },
    });
    return { format: "module", source: outputText, shortCircuit: true };
  },
});

const read = (path: string) => readFileSync(new URL(path, import.meta.url), "utf8");

/* ------------------------------------------------------------------------------------------------
 * API client: every PR #4 route, method and body
 * ---------------------------------------------------------------------------------------------- */

function recordingApi(respond: (url: string, init: RequestInit) => { status?: number; body?: unknown } = () => ({ body: {} })) {
  const calls: { url: string; method: string; body: unknown }[] = [];
  const fetcher = (async (input: RequestInfo | URL, init: RequestInit = {}) => {
    const url = String(input);
    calls.push({ url, method: init.method ?? "GET", body: init.body === undefined ? undefined : JSON.parse(String(init.body)) });
    const { status = 200, body = {} } = respond(url, init);
    return new Response(status === 204 ? null : JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
  }) as typeof fetch;
  return { api: createApi(fetcher), calls };
}

test("API client calls every PR #4 endpoint with the right method, path and body", async () => {
  const { api, calls } = recordingApi((url, init) => ({ status: init.method === "DELETE" ? 204 : 200, body: {} }));
  const head = "a".repeat(40);
  await api.createProviderInstance({ baseAgentId: "acp:codex", name: "Codex 2", id: "inst:codex:codex_2" });
  await api.updateProviderInstance("inst:codex:codex_2", { name: "Jobb" });
  await api.deleteProviderInstance("inst:codex:codex_2");
  await api.logoutAgent("acp:claude-code");
  await api.runMaintenanceCleanup();
  await api.startTurn("t1", { requestId: "r", text: "hei", delivery: "queue" });
  await api.listThreadQueue("t1");
  await api.updateQueuedTurn("t1", "q1", "ny tekst");
  await api.deleteQueuedTurn("t1", "q1");
  await api.steerQueuedTurn("t1", "q1");
  await api.stopThread("t1");
  await api.getPullRequestDetail("p1", 12, "t1");
  await api.mergePullRequest("p1", 12, { expectedHeadOid: head, method: "squash", deleteBranch: true });
  await api.rerunPullRequestChecks("p1", 12);
  await api.getIssueDetail("p1", 7);
  await api.writeProjectFile("p1", { path: "src/a.ts", content: "x", expectedMtimeMs: 5, expectedSize: 1, threadId: "t1" });
  await api.readProjectFile("p1", "src/a.ts");
  await api.getDiffStats();
  await api.updateThread("t1", { goalMode: true, goalSummary: "Grønn CI" });
  await api.listSecrets();
  await api.setSecret("git.github.com.token", "ghp_x");
  await api.deleteSecret("issues.linear.apiKey");
  assert.deepEqual(calls.map(({ method, url }) => `${method} ${url}`), [
    "POST /api/agents/instances",
    "PATCH /api/agents/instances/inst%3Acodex%3Acodex_2",
    "DELETE /api/agents/instances/inst%3Acodex%3Acodex_2",
    "POST /api/agents/acp%3Aclaude-code/auth/logout",
    "POST /api/maintenance/cleanup",
    "POST /api/threads/t1/turns",
    "GET /api/threads/t1/queue",
    "PATCH /api/threads/t1/queue/q1",
    "DELETE /api/threads/t1/queue/q1",
    "POST /api/threads/t1/queue/q1/steer",
    "POST /api/threads/t1/stop",
    "GET /api/projects/p1/git/prs/12?threadId=t1",
    "POST /api/projects/p1/git/prs/12/merge",
    "POST /api/projects/p1/git/prs/12/checks/rerun",
    "GET /api/projects/p1/git/issues/7",
    "PUT /api/projects/p1/files/content",
    "GET /api/projects/p1/files/content?path=src%2Fa.ts",
    "GET /api/projects/diff-stats",
    "PATCH /api/threads/t1",
    "GET /api/secrets",
    "PUT /api/secrets/git.github.com.token",
    "DELETE /api/secrets/issues.linear.apiKey",
  ]);
  assert.deepEqual(calls[5].body, { requestId: "r", text: "hei", delivery: "queue" });
  assert.deepEqual(calls[7].body, { text: "ny tekst" });
  assert.deepEqual(calls[12].body, { expectedHeadOid: head, method: "squash", deleteBranch: true });
  assert.deepEqual(calls[15].body, { path: "src/a.ts", content: "x", expectedMtimeMs: 5, expectedSize: 1, threadId: "t1" });
  assert.deepEqual(calls[18].body, { goalMode: true, goalSummary: "Grønn CI" });
  assert.deepEqual(calls[20].body, { value: "ghp_x" });
});

test("merge refuses anything but a 40-character head and file conflicts keep the new mtime", async () => {
  const { api, calls } = recordingApi(() => ({ status: 409, body: { error: { code: "file_conflict", message: "Filen er endret." }, mtimeMs: 99 } }));
  await assert.rejects(api.mergePullRequest("p1", 1, { expectedHeadOid: "abc" }), (error: unknown) =>
    error instanceof ApiRequestError && error.status === 400);
  assert.equal(calls.length, 0, "an invalid head never reaches the server");
  await assert.rejects(api.writeProjectFile("p1", { path: "a", content: "b", expectedMtimeMs: 1 }), (error: unknown) => {
    assert.ok(isFileConflict(error));
    assert.equal(error.details.mtimeMs, 99);
    assert.equal(error.code, "file_conflict");
    return true;
  });
  assert.equal(isQueuedDelivery({ turnId: "x", threadId: "t", requestId: "r" }), false);
  assert.equal(isQueuedDelivery({ queued: { id: "q", requestId: "r", threadId: "t", text: "", mode: "queue", createdAt: 1 } }), true);
});

test("store applies thread.queue.updated, delivery and the batch diff stats", () => {
  const store = read("../src/state/store.tsx");
  assert.match(store, /case "thread\.queue\.updated":\s*setQueueByThread/);
  assert.match(store, /client\.getDiffStats\(/);
  assert.match(store, /delivery: followUp/);
  const event: WsServerEvent = { type: "thread.queue.updated", threadId: "t1", queue: [] };
  assert.equal(event.type, "thread.queue.updated");
  for (const name of ["createProviderInstance", "updateProviderInstance", "deleteProviderInstance", "logoutAgent", "runMaintenanceCleanup",
    "setSecret", "deleteSecret", "mergePullRequest", "writeProjectFile", "steerQueuedTurn", "setGoalMode", "refreshDiffStats"]) {
    assert.match(store, new RegExp(`\\b${name}\\b`), `${name} is exposed by the store`);
  }
});

/* ------------------------------------------------------------------------------------------------
 * Provider instances adapter
 * ---------------------------------------------------------------------------------------------- */

test("wizard drafts become PR #4 instances without borrowing another provider's credential paths", () => {
  const draft = {
    instanceId: "codex_2", kind: "codex" as const, driverAgentId: "acp:codex", label: " Jobbkonto ", accentColor: "#7aa2f7",
    enabled: true, usageAccess: true,
    config: { shadowHomePath: "~/.codex-t3/codex_2", launchArgs: ["--profile", "jobb"], envVars: { OPENAI_BASE_URL: "https://x" } },
    isolation: { harness: "official" as const, credentials: "instance" as const, sharedWith: null },
  };
  const input = draftToCreateInstance(draft, "codex");
  assert.deepEqual(input, {
    id: "inst:codex:codex_2", baseAgentId: "acp:codex", name: "Jobbkonto", enabled: true, usageAccess: true, accentColor: "#7aa2f7",
    args: ["--profile", "jobb"], env: { OPENAI_BASE_URL: "https://x" },
  });
  assert.match(input.id!, /^inst:[a-z0-9-]+:[a-z0-9_-]+$/);
  assert.equal(instanceWireId("Claude", "Work Acct!"), "inst:claude:work_acct");
  assert.equal(shortInstanceId("inst:codex:codex_2"), "codex_2");

  const antigravity = draftToCreateInstance({ ...draft, instanceId: "ag", kind: "antigravity", driverAgentId: "acp:antigravity",
    config: { authMethod: "vertex-ai", gcpProject: " p ", gcpLocation: "europe-north1", managedRuntime: true, binaryPath: "/x/agy" } }, "antigravity");
  assert.equal(antigravity.antigravityAuthMethod, "vertex-ai");
  assert.equal(antigravity.gcpProject, "p");
  assert.equal(antigravity.binaryPath, undefined, "the managed runtime ignores a binary path");
  assert.throws(() => draftToCreateInstance({ ...draft, driverAgentId: null }, "codex"));
});

test("instance patches keep stored secrets and paths outside the profile", () => {
  const wire: ProviderInstanceConfig = {
    id: "inst:codex:codex_2", baseAgentId: "acp:codex", name: "Codex 2", profileDir: "/data/profiles/inst-codex-2",
    accentColor: "#5ec8d8", usageAccess: true, args: ["-q"],
  };
  const patch = patchToUpdateInstance({ label: "Ny", config: { launchArgs: ["-v"], shadowHomePath: "~/.codex" } }, wire);
  assert.deepEqual(patch, { name: "Ny", args: ["-v"] }, "env is untouched and a home outside the profile is dropped");
  assert.deepEqual(patchToUpdateInstance({ config: { envVars: {}, homePath: "/data/profiles/inst-codex-2/home" } }, wire),
    { env: {}, homePath: "/data/profiles/inst-codex-2/home" });
  assert.deepEqual(patchToUpdateInstance({ accentColor: null, enabled: false, usageAccess: false }), { accentColor: null, enabled: false, usageAccess: false });

  const draft = wireInstanceToDraft(wire, ["inst:codex:codex_2"], (id) => id === "acp:codex" ? "codex" : null);
  assert.equal(draft.instanceId, "inst:codex:codex_2");
  assert.equal(draft.enabled, true);
  assert.equal(draft.config.shadowHomePath, wire.profileDir, "codex keeps CODEX_HOME in its own profile");
  assert.deepEqual(draft.config.launchArgs, ["-q"]);
  assert.deepEqual(builtinProviderMeta([{ id: "acp:claude-code" }, { id: "acp:codex" }], {
    "acp:claude-code": { accentColor: "#f472b6", usageAccess: true },
  }), { "acp:claude-code": { accentColor: "#f472b6", usageAccess: true } });
});

/* ------------------------------------------------------------------------------------------------
 * Keybindings V2 dispatch
 * ---------------------------------------------------------------------------------------------- */

const key = (input: Partial<KeyboardEvent>) => ({ key: "", code: "", ctrlKey: false, metaKey: false, altKey: false, shiftKey: false, ...input });
const linux = "Linux x86_64";

test("V2 shortcuts fire Mod+N, Mod+F, Mod+[ / Mod+], Mod+W, Mod+T and Mod+1..9 in their contexts", () => {
  const ctx = { isDesktop: true, rightPanelOpen: true };
  const fire = (input: Partial<KeyboardEvent>, context: Parameters<typeof commandForV2>[2] = ctx, overrides = {}) =>
    commandForV2(key(input), overrides, context, linux);
  assert.equal(fire({ key: "n", code: "KeyN", ctrlKey: true }), "new-thread");
  assert.equal(fire({ key: "f", code: "KeyF", ctrlKey: true }), "find-thread");
  assert.equal(fire({ key: "[", ctrlKey: true }), "nav-back");
  assert.equal(fire({ key: "]", ctrlKey: true }), "nav-forward");
  assert.equal(fire({ key: "w", code: "KeyW", ctrlKey: true }), "right-panel-close");
  assert.equal(fire({ key: "t", code: "KeyT", ctrlKey: true }), "right-panel-new");
  assert.equal(fire({ key: "t", code: "KeyT", ctrlKey: true }, { isDesktop: true }), undefined, "Mod+T needs the right panel");
  assert.equal(fire({ key: "3", ctrlKey: true }), "thread-jump-3");
  assert.equal(threadJumpIndex("thread-jump-3"), 3);
  assert.equal(fire({ key: "3", ctrlKey: true }, { isDesktop: true, modelPickerOpen: true }), undefined);
  assert.equal(fire({ key: "f", code: "KeyF", ctrlKey: true }, { terminalFocus: true }), undefined, "the terminal keeps Ctrl+F");
  assert.equal(fire({ key: "J", code: "KeyJ", ctrlKey: true, shiftKey: true }, { terminalFocus: true }), undefined);
  // Overrides, unassignment and aliases with their own When context.
  assert.equal(fire({ key: "n", code: "KeyN", ctrlKey: true }, ctx, { "new-thread": "" }), undefined);
  assert.equal(fire({ key: "g", code: "KeyG", ctrlKey: true }, ctx, { "alias:palette:1": "Mod+G" }), "palette");
  assert.equal(fire({ key: "g", code: "KeyG", ctrlKey: true }, { terminalFocus: true }, { "alias:palette:1": "Mod+G" }), undefined);
  assert.ok(whenMatches("Always", {}));
  assert.ok(whenMatches("rightPanelOpen && !terminalFocus", { rightPanelOpen: true }));
  assert.ok(!whenMatches("composerFocus", {}));
});

test("App dispatches every V2 command and the legacy UI shows V2 defaults", () => {
  const app = read("../src/App.tsx");
  assert.match(app, /commandForV2\(event, settings\.keybindings, context\)/);
  for (const id of ["nav-back", "nav-forward", "new-local-thread", "right-panel-close", "right-panel-new", "file-picker", "archive-thread",
    "editor-open-favorite", "pr-copy-number", "pr-copy-link", "queue-edit-last", "composer-steer-inverse"]) {
    assert.ok(app.includes(`case "${id}"`), `${id} is handled`);
  }
  assert.match(app, /settingsKeybindings=\{legacyKeybindings\}/);
  assert.doesNotMatch(app, /\bcommandFor\(/);
});

/* ------------------------------------------------------------------------------------------------
 * Live appearance and diff colours
 * ---------------------------------------------------------------------------------------------- */

function fakeRoot() {
  const properties = new Map<string, string>();
  return {
    dataset: {} as Record<string, string>,
    properties,
    style: { setProperty: (key: string, value: string) => void properties.set(key, value), removeProperty: (key: string) => void properties.delete(key) },
  };
}

test("appearance V2 fields and diff colours apply live to <html> and clear again", () => {
  const theme = { id: "skog", name: "Skog", accent: "#22aa66", light: { background: "#f4f7f4", surface: "#ffffff" },
    dark: { background: "#101812", surface: "#17221a" } };
  const root = fakeRoot();
  applyLiveAppearance({
    contrast: 110, glassOpacity: 70, uiFontSizePx: 15, monoFontSizePx: 12, narrowChat: true, chatWidth: "comfortable",
    htmlPreviewWidth: "wide", effortDisplay: "bars", customThemes: [{ ...theme, scheme: "dark", background: "#101812", surface: "#17221a" }],
    customThemeId: "skog", diffColorScheme: "blue-orange",
  }, root);
  assert.equal(root.properties.get("--ui-contrast"), "1.1");
  assert.equal(root.properties.get("--glass-opacity"), "0.7");
  assert.equal(root.properties.get("--ui-font-size"), "15px");
  assert.equal(root.properties.get("--mono-font-size"), "12px");
  assert.match(root.properties.get("--bg") ?? "", /light-dark\(#f4f7f4, #101812\)/);
  assert.match(root.properties.get("--diff-add-fg") ?? "", /#1d4ed8/);
  assert.deepEqual({ ...root.dataset }, {
    uiContrast: "110", glass: "70", uiFontSize: "15", monoFontSize: "12", htmlPreviewWidth: "wide", effortDisplay: "bars",
    narrowChat: "true", customTheme: "skog", diffColors: "blue-orange",
  });
  applyLiveAppearance({}, root);
  assert.equal(root.properties.has("--ui-contrast"), false);
  assert.equal(root.properties.has("--bg"), false);
  assert.equal(root.dataset.narrowChat, undefined);
  assert.equal(root.dataset.diffColors, "red-green");
  assert.match(root.properties.get("--diff-add-fg") ?? "", /#047857/, "red and green is the default palette");
  assert.equal(liveAppearance({ narrowChat: true, chatWidth: "wide" }).attributes.narrowChat, undefined);

  // The active custom theme brings its accent unless an explicit accent is set.
  assert.equal(appearanceCache({ customThemes: [{ ...theme, scheme: "dark", background: "#101812", surface: "#17221a" }], customThemeId: "skog" })
    .properties["--custom-accent"], "#22aa66");
  const patch = appearanceExtraSettingsPatch({ customThemes: [theme], contrast: 90 });
  assert.deepEqual(patch.customThemes?.[0], { ...theme, scheme: "dark", background: "#101812", surface: "#17221a" });
  assert.equal(patch.contrast, 90);
  const css = read("../src/styles/theme.css");
  for (const selector of ["html[data-ui-font-size]", "html[data-narrow-chat=\"true\"]", "html[data-ui-contrast]", "html[data-glass]",
    "html[data-html-preview-width=\"wide\"]", "html[data-mono-font-size]"]) assert.ok(css.includes(selector), selector);
});

/* ------------------------------------------------------------------------------------------------
 * Settings navigation and global search
 * ---------------------------------------------------------------------------------------------- */

test("the Settings sidebar mirrors T3 Code and old section IDs redirect", () => {
  assert.deepEqual([...SETTINGS_GROUPS], ["App", "Agenter", "Kode", "System"]);
  const byGroup = Object.fromEntries(SETTINGS_GROUPS.map((group) => [group, SETTINGS_SECTIONS.filter((s) => s.group === group).map((s) => s.label)]));
  assert.deepEqual(byGroup, {
    App: ["Generelt", "Utseende", "Chat", "Diff og pull requests", "Tastatursnarveier"],
    Agenter: ["Leverandører", "Verktøy og MCP", "Tråder", "Planlagte oppgaver", "Arkiv"],
    Kode: ["Prosjekter", "Kildekontroll og saker", "Arbeidstrær"],
    System: ["Vedlikehold", "Eksperimenter", "Om"],
  });
  assert.equal(SETTINGS_SECTIONS.length, 16);
  assert.equal(normalizeSectionId("storage"), "maintenance");
  assert.equal(normalizeSectionId("diagnostics"), "maintenance");
  assert.equal(normalizeSectionId("agents"), "providers");
  assert.equal(normalizeSectionId("git"), "source-control");
  assert.equal(normalizeSectionId("scheduled"), "scheduled");
  assert.equal(normalizeSectionId("toString"), "general");
  assert.equal(rankSettings("databasestørrelse")[0], undefined, "storage rows come from the Maintenance page metadata");
});

test("global search reaches every row on every Settings V2 page", async () => {
  const { SETTINGS_SECTIONS_V2, SETTINGS_V2_SEARCH_ITEMS, rankSettingsV2 } = await import("../src/components/settings/settings-search-index.ts");
  assert.equal(SETTINGS_SECTIONS_V2.length, 16);
  let checked = 0;
  for (const [section, items] of Object.entries(SETTINGS_V2_SEARCH_ITEMS)) {
    for (const { label } of items ?? []) {
      const hit = rankSettingsV2(label).find((result) => result.label === label);
      // Labels shared between pages (such as «Gjelder for») may rank another page first; each page still lists it.
      assert.ok(SETTINGS_SECTIONS_V2.find(({ id }) => id === section)?.settings.includes(label), `${section}: ${label}`);
      if (hit) checked++;
    }
  }
  assert.ok(checked > 100, `expected over 100 searchable rows, got ${checked}`);
  assert.equal(rankSettingsV2("Databasestørrelse")[0]?.section.id, "maintenance");
  assert.equal(rankSettingsV2("Diff-farger")[0]?.section.id, "diffs");
  assert.equal(rankSettingsV2("Slumrevalg")[0]?.section.id, "threads");
  assert.equal(rankSettingsV2("Kontrast")[0]?.section.id, "appearance");
  assert.equal(rankSettingsV2("Linear")[0]?.section.id, "source-control");
  assert.equal(rankSettingsV2("Ny oppgave")[0]?.section.id, "scheduled");
  assert.ok(textMatches(SETTINGS_SECTIONS_V2.find(({ id }) => id === "diffs")!.keywords ?? "", "fargeblind"));
});

test("SettingsModal renders a V2 page for every section and wires the PR #4 actions", () => {
  const modal = read("../src/components/SettingsModal.tsx");
  for (const component of ["AppearanceSettingsV2", "ChatSettingsV2", "DiffsSettingsV2", "KeybindingsSettingsV2", "ProvidersSettingsV2",
    "ThreadsSettingsV2", "ProjectsSettingsV2", "SourceControlSettingsV2", "WorktreesSettingsV2", "MaintenanceSettingsV2",
    "LabsSettingsV2", "ScheduledTasksSettingsV2"]) {
    assert.match(modal, new RegExp(`<${component}\\b`), `${component} is rendered`);
  }
  for (const section of ["general", "appearance", "chat", "diffs", "shortcuts", "providers", "tools", "threads", "scheduled", "archive",
    "projects", "source-control", "worktrees", "maintenance", "labs", "about"]) {
    assert.ok(modal.includes(`case "${section}"`), `${section} has a page`);
  }
  assert.match(modal, /onAddProject=\{onCreateProject\} onUpdateProject=\{onUpdateProject\} onDeleteProject=\{onDeleteProject\}/);
  assert.match(modal, /onRunCleanup=\{onRunCleanup\}/);
  assert.match(modal, /onSaveSecret=\{onSaveSecret\} onDeleteSecret=\{onDeleteSecret\}/);
  // Notifications and sending live under Chat only.
  assert.doesNotMatch(modal, /Varsel når et svar er ferdig|Enter sender melding/);
  const app = read("../src/App.tsx");
  assert.match(app, /onRunCleanup=\{store\.runMaintenanceCleanup\}/);
  assert.match(app, /overlay\?\.kind === "setup" && <AddProviderWizardV2/);
  assert.doesNotMatch(app, /<SetupWizard\b/);
});

/* ------------------------------------------------------------------------------------------------
 * Sidebar PR / issues buttons and Reviews
 * ---------------------------------------------------------------------------------------------- */

test("Pull requests and GitHub-saker are never disabled and toggle back to the workspace", () => {
  const sidebar = read("../src/components/Sidebar.tsx");
  const footer = sidebar.slice(sidebar.indexOf("{onOpenReviews ? <>"), sidebar.indexOf("</> : onToggleGitPanel"));
  assert.ok(footer.includes('aria-label="Pull requests"') && footer.includes('aria-label="GitHub-saker"'));
  assert.doesNotMatch(footer, /disabled=/);
  assert.match(footer, /reviewsOpen === "prs" \? onNavigate\(\) : onOpenReviews\("prs"\)/);
  assert.match(footer, /reviewsOpen === "issues" \? onNavigate\(\) : onOpenReviews\("issues"\)/);
  assert.match(sidebar, /buildSnoozeMenu\(normalizeSnoozeRules\(settings\.snoozeOptions, settings\.snoozePresets\)/);
});

test("Reviews offers «Legg til prosjekt» without projects and a project switcher with several", async () => {
  const { reviewsProject } = await import("../src/components/ReviewsView.tsx");
  const project = (id: string, archived = false) => ({ id, name: id, path: `/${id}`, archived }) as never;
  assert.equal(reviewsProject([], null, null), null);
  assert.equal(reviewsProject([project("a", true), project("b")], null, null)?.id, "b");
  assert.equal(reviewsProject([project("a"), project("b")], null, "b")?.id, "b");
  assert.equal(reviewsProject([project("a"), project("b")], "a", "b")?.id, "a");
  const view = read("../src/components/ReviewsView.tsx");
  assert.ok(view.includes("Legg til prosjekt") && view.includes('aria-label="Velg prosjekt"'));
});

test("instance edits send only changed fields and preserve unrelated masked values", () => {
  const id = "inst:antigravity:office";
  const profileDir = "/data/profiles/" + id;
  const wire = { id, baseAgentId: "acp:antigravity", name: "Office", profileDir };
  const draft = wireInstanceToDraft(wire, [id], () => "antigravity");
  assert.equal(draft.config.profileDir, profileDir);
  assert.equal(draft.config.shadowHomePath, profileDir);
  const metadata = Object.fromEntries(["FIRST", "SECOND", "THIRD", "ANTIGRAVITY_API_KEY"].map(key => [`env.instance.${id}.${key}`, {}]));
  const original = maskedInstanceEnv(id, metadata, true);
  assert.deepEqual(Object.keys(original), ["FIRST", "SECOND", "THIRD"]);
  const envPatch = instanceEnvChanges(original, { FIRST: original.FIRST, SECOND: "changed", FOURTH: "new" });
  assert.deepEqual(patchToUpdateInstance({ config: { envPatch } }), { envPatch: { SECOND: "changed", THIRD: null, FOURTH: "new" } });
  assert.deepEqual(patchToUpdateInstance({ config: { binaryPath: "", antigravityApiKey: null } }), { binaryPath: "", antigravityApiKey: null });
  assert.equal(draftToCreateInstance({ ...draft, instanceId: "office", config: { antigravityApiKey: "private" } }, "antigravity").antigravityApiKey, "private");
});

test("shortcut scopes protect editing and reserve modified Enter for the composer", () => {
  const keyboard = key({ key: "o", ctrlKey: true });
  for (const context of [{ modalOpen: true }, { menuOpen: true }, { terminalFocus: true }, { scope: "shortcutScope" as const }]) {
    assert.equal(commandForV2(keyboard, {}, context, linux), undefined);
  }
  assert.equal(commandForV2(keyboard, { "when:editor-open-favorite": "terminalFocus" }, { terminalFocus: true }, linux), "editor-open-favorite");
  assert.equal(commandForV2(key({ key: "o" }), { "editor-open-favorite": "O" }, { typing: true }, linux), undefined);
  assert.equal(commandForV2(key({ key: "Enter", ctrlKey: true }), {}, { composerFocus: true, enterToSend: false }, linux), undefined);
  assert.equal(commandForV2(key({ key: "Enter", ctrlKey: true }), {}, { composerFocus: true, enterToSend: true }, linux), "composer-steer-inverse");
});

test("wizard owners navigate after create and deletion names the affected instance", () => {
  const app = read("../src/App.tsx");
  assert.match(app, /if \(startLogin\) \{\s*session = await store.client.startAgentAuth\(created.id\)/);
  assert.match(app, /setOverlay\(\{ kind: "settings", section: "providers", agentId: created.id, session/);
  assert.doesNotMatch(read("../src/components/settings/AddProviderWizardV2.tsx"), /await onCreate[^;]*;\s*onClose\(\)/);
  assert.match(read("../src/components/settings/ProvidersSettingsV2.tsx"), /Fjerne \$\{target.displayName\}.*profilmappen og lagret innlogging på disken slettes permanent/);
  const modal = read("../src/components/SettingsModal.tsx");
  assert.match(modal, /\.\.\.SETTINGS_V2_DEFAULTS/);
  assert.doesNotMatch(modal, /<ThreadPreferences /);
});
