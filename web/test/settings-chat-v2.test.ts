import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import test from "node:test";
import { fileURLToPath } from "node:url";
import ts from "typescript";

// Node strips types from .ts files, but not JSX. Transpile .tsx modules on load so the real component renders here.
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

const { createElement } = await import("react");
const { renderToStaticMarkup } = await import("react-dom/server");
const chat = await import("../src/components/settings/ChatSettingsV2.tsx");
const { SettingsSearchContext } = await import("../src/components/SettingsPrimitives.tsx");

type Props = Parameters<typeof chat.ChatSettingsV2>[0];
const baseSettings: Props["settings"] = {
  theme: "system", composerStyle: "roomy", defaultAgentId: "", fallbackAgentId: null, favoriteModels: [], enabledAgents: [],
  autoEnabledAgents: [], customGitHosts: [], sidebarGroupByProject: false, sidebarSeparateWorking: true,
};

function render(overrides: Partial<Props> = {}, query = "") {
  const props: Props = { settings: baseSettings, busy: false, save: async () => true, platform: "other", ...overrides };
  return renderToStaticMarkup(createElement(SettingsSearchContext.Provider, { value: query }, createElement(chat.ChatSettingsV2, props)));
}

const text = (html: string) => html.replace(/<[^>]+>/g, " ").replace(/&#x27;|&#39;/g, "'").replace(/&quot;/g, "\"")
  .replace(/&amp;/g, "&").replace(/\s+/g, " ");

test("resolves every chat preference with T3 defaults and rejects unknown wire values", () => {
  const prefs = chat.resolveChatPreferences(undefined);
  assert.deepEqual(prefs, {
    richTextComposer: true, showSkillsInSlashMenu: true, followUpBehavior: "steer", subagentOpenTarget: "side-panel",
    toolCallVisibility: "all", screenReaderAnnouncements: "status", screenReaderWindowTitle: false,
    composerStyle: "roomy", enterToSend: true, notifyOnComplete: false, autoFoldWork: true, showTokenCounts: false,
  });
  const odd = chat.resolveChatPreferences({
    followUpBehavior: "later", toolCallVisibility: "none", subagentOpenTarget: 3, screenReaderAnnouncements: null,
    richTextComposer: "yes", composerStyle: "huge",
  } as never);
  assert.equal(odd.followUpBehavior, "steer");
  assert.equal(odd.toolCallVisibility, "all");
  assert.equal(odd.subagentOpenTarget, "side-panel");
  assert.equal(odd.screenReaderAnnouncements, "status");
  assert.equal(odd.richTextComposer, true);
  assert.equal(odd.composerStyle, "roomy");
  const set = chat.resolveChatPreferences({
    followUpBehavior: "queue", toolCallVisibility: "zen", subagentOpenTarget: "main-view", screenReaderAnnouncements: "everything",
    screenReaderWindowTitle: true, richTextComposer: false, showSkillsInSlashMenu: false, composerStyle: "compact",
    enterToSend: false, notifyOnComplete: true, autoFoldWork: false, showTokenCounts: true,
  });
  assert.deepEqual(set, {
    richTextComposer: false, showSkillsInSlashMenu: false, followUpBehavior: "queue", subagentOpenTarget: "main-view",
    toolCallVisibility: "zen", screenReaderAnnouncements: "everything", screenReaderWindowTitle: true,
    composerStyle: "compact", enterToSend: false, notifyOnComplete: true, autoFoldWork: false, showTokenCounts: true,
  });
  assert.deepEqual(Object.keys(chat.CHAT_SETTINGS_DEFAULTS).sort(), [...chat.CHAT_SETTINGS_KEYS].sort());
});

test("send shortcut maps both ways onto enterToSend and labels the platform modifier", () => {
  assert.equal(chat.sendShortcutFor(true), "enter");
  assert.equal(chat.sendShortcutFor(false), "mod-enter");
  for (const shortcut of ["enter", "mod-enter"] as const) assert.equal(chat.sendShortcutFor(chat.enterToSendFor(shortcut)), shortcut);
  assert.deepEqual(chat.sendShortcutOptions("other"), [["enter", "Enter"], ["mod-enter", "Ctrl+Enter"]]);
  assert.deepEqual(chat.sendShortcutOptions("mac"), [["enter", "Enter"], ["mod-enter", "Cmd+Enter"]]);
  assert.equal(chat.oppositeFollowUp("steer"), "queue");
  assert.equal(chat.oppositeFollowUp("queue"), "steer");
});

test("renders the five T3 sections in order with Norwegian labels, options and helper text", () => {
  const html = render();
  const body = text(html);
  const headings = [...html.matchAll(/<h4>(.*?)<\/h4>/g)].map(match => match[1]);
  assert.deepEqual(headings, ["Komponist", "Oppfølginger", "Subagenter og sidechatter", "Aktivitet", "Skjermleser"]);
  for (const label of ["Rik tekst-komponist", "Send-snarvei", "Avansert", "Oppfølgingsatferd", "Åpne subagenter og sidechatter i",
    "Verktøykall i chat", "Fold arbeidssteg automatisk", "Vis token-antall per melding", "Skjermleser-kunngjøringer", "Skjermleser-vindustittel"]) {
    assert.ok(body.includes(label), `mangler ${label}`);
  }
  for (const option of ["Enter", "Ctrl+Enter", "Styr nå (Steer)", "Legg i kø (Queue)", "Sidepanel", "Hovedvisning", "Vis alle",
    "Skjul vellykkede", "Zen (kun sluttsvar)", "Kun status", "Status og meldinger", "Alt", "Romslig", "Kompakt"]) {
    assert.ok(html.includes(`>${option}</option>`), `mangler valget ${option}`);
  }
  for (const helper of [
    "Vis formatert Markdown mens du skriver.",
    "Ta også med ferdigheter i /-kommandomenyen. Ferdigheter vises alltid når du skriver $.",
    "Legg oppfølginger i kø mens agenten kjører, eller styr pågående kjøring. Trykk Ctrl + Enter for å gjøre det motsatte for én melding.",
    "Hvor et klikk åpner en subagent eller sidechat. Ctrl-klikk eller midtklikk åpner den i hovedvisningen i stedet.",
    "Skjul kommandoer, redigeringer og søk som agenter kjører. Skjul vellykkede beholder feil. Zen viser bare sluttsvar. Godkjenninger, spørsmål og feil vises alltid.",
    "Start vindustittelen med trådens status, som «Trenger godkjenning», og navnet, slik at skjermlesere leser det først",
  ]) assert.ok(body.includes(helper), `mangler hjelpeteksten «${helper}»`);
  assert.ok(text(render({ platform: "mac" })).includes("Trykk Cmd + Enter"));
});

test("selects and switches reflect saved values, and busy disables every control", () => {
  const html = render({ settings: { ...baseSettings, enterToSend: false, followUpBehavior: "queue", subagentOpenTarget: "main-view",
    toolCallVisibility: "hide-successful", screenReaderAnnouncements: "status-and-messages", screenReaderWindowTitle: true,
    richTextComposer: false, showTokenCounts: true } });
  for (const selected of ["mod-enter", "queue", "main-view", "hide-successful", "status-and-messages"]) {
    assert.match(html, new RegExp(`<option value="${selected}" selected="">`));
  }
  assert.match(html, /aria-label="Skjermleser-vindustittel"[^>]*checked=""/);
  assert.match(html, /aria-label="Vis token-antall per melding"[^>]*checked=""/);
  assert.doesNotMatch(html, /aria-label="Rik tekst-komponist"[^>]*checked=""/);
  for (const label of ["Send-snarvei", "Oppfølgingsatferd", "Verktøykall i chat"]) {
    assert.match(html, new RegExp(`for="([^"]+)"[^>]*>${label}`), `${label} mangler label for`);
  }
  const busy = render({ busy: true });
  const controls = [...busy.matchAll(/<(select|input)\b[^>]*>/g)].map(match => match[0]);
  assert.ok(controls.length >= 8);
  for (const control of controls) assert.match(control, /disabled=""/);
});

test("Avansert is collapsed by default, opens on demand or when search hits an advanced row", () => {
  const closed = render();
  assert.match(closed, /aria-expanded="false"/);
  assert.match(closed, /role="group" aria-label="Avansert" hidden=""/);
  const open = render({ defaultAdvancedOpen: true });
  assert.match(open, /aria-expanded="true"/);
  assert.doesNotMatch(open, /aria-label="Avansert" hidden=""/);
  for (const label of ["Vis ferdigheter i /-menyen", "Komponiststil", "Varsle ved fullføring"]) assert.ok(text(open).includes(label));
  assert.ok(!text(open).includes("Test lyd"), "test-lyden vises bare når varsel er på");
  assert.ok(text(render({ defaultAdvancedOpen: true, settings: { ...baseSettings, notifyOnComplete: true } })).includes("Test lyd"));
  const searched = render({}, "ferdigheter");
  assert.match(searched, /aria-expanded="true"/);
  assert.match(searched, /data-match="true" data-setting="Vis ferdigheter i \/-menyen"/);
  assert.match(render({}, "skjermleser"), /aria-expanded="false"/);
});

test("CHAT_SEARCH_ITEMS covers every rendered row and finds settings by Norwegian and English words", () => {
  const html = render({ defaultAdvancedOpen: true, settings: { ...baseSettings, notifyOnComplete: true } });
  const rendered = [...html.matchAll(/class="t3-setting-row"[^>]*data-setting="([^"]+)"/g)].map(match => match[1]);
  assert.deepEqual(rendered, chat.CHAT_SEARCH_ITEMS.map(entry => entry.label));
  assert.equal(new Set(chat.CHAT_SEARCH_ITEMS.map(entry => entry.id)).size, chat.CHAT_SEARCH_ITEMS.length);
  for (const entry of chat.CHAT_SEARCH_ITEMS) assert.equal(entry.sectionTitle, chat.CHAT_SECTION_TITLES[entry.section]);
  assert.ok(chat.CHAT_SEARCH_LABELS.includes("Skjermleser"));
  const ids = (query: string) => chat.matchChatSettings(query).map(entry => entry.id);
  assert.deepEqual(ids(""), []);
  assert.deepEqual(ids("steer"), ["followUpBehavior"]);
  assert.deepEqual(ids("zen"), ["toolCallVisibility"]);
  assert.deepEqual(ids("ctrl enter"), ["sendShortcut"]);
  assert.ok(ids("skjermleser").includes("screenReaderWindowTitle"));
  assert.ok(ids("SIDEPANEL").includes("subagentOpenTarget"));
  assert.equal(chat.advancedMatches("kompakt"), true);
  assert.equal(chat.advancedMatches("oppfølging"), false);
});

test("controls save the right patch keys", async () => {
  const source = readFileSync(new URL("../src/components/settings/ChatSettingsV2.tsx", import.meta.url), "utf8");
  for (const key of [...chat.CHAT_SETTINGS_KEYS, "composerStyle", "autoFoldWork", "showTokenCounts", "notifyOnComplete"]) {
    assert.match(source, new RegExp(`save\\(\\{ ${key} \\}\\)`), `${key} lagres ikke`);
  }
  assert.match(source, /save\(\{ enterToSend: enterToSendFor\(shortcut\) \}\)/);
  assert.doesNotMatch(source, /localStorage/);
});
