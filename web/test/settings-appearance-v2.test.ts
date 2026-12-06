import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { THEME_PRESETS } from "../../shared/protocol.ts";
import { appearanceCache } from "../src/lib/themes.ts";
import {
  APPEARANCE_EXTRA_DEFAULTS, APPEARANCE_EXTRA_KEYS, APPEARANCE_EXTRA_STORAGE_KEY, APPEARANCE_SEARCH_ITEMS, BUILT_IN_THEMES,
  DEFAULT_THREAD_DETAILS, MONO_FONT_OPTIONS, SIDEBAR_ROW_ITEMS, THREAD_DETAIL_IDS, UI_FONT_OPTIONS,
  appearanceExtraStyle, chatWidthPatch, customThemeCard, customThemeProperties, fontOptionFor, legacyFontSize, mixHex,
  moveThreadDetail, orbGradient, orderedThreadDetails, parseThemeJson, presetForCard, presetForMode, readAppearanceExtra,
  readChatWidth, readStoredAppearanceExtra, themeCardIdForPreset, themeToJson, threadDetailsSummary, toggleThreadDetail,
  uniqueThemeId, writeStoredAppearanceExtra,
} from "../src/components/settings/appearance-v2-model.ts";

const source = readFileSync(new URL("../src/components/settings/AppearanceSettingsV2.tsx", import.meta.url), "utf8");

function memoryStorage(initial: Record<string, string> = {}) {
  const data = new Map(Object.entries(initial));
  return { getItem: (key: string) => data.get(key) ?? null, setItem: (key: string, value: string) => void data.set(key, value), data };
}

test("extra appearance fields default like T3 Code and clamp wire values", () => {
  const defaults = readAppearanceExtra(undefined);
  assert.deepEqual(defaults, APPEARANCE_EXTRA_DEFAULTS);
  assert.equal(defaults.contrast, 100);
  assert.equal(defaults.glassOpacity, 80);
  assert.equal(defaults.uiFontSizePx, 16);
  assert.equal(defaults.monoFontSizePx, 13);
  assert.equal(threadDetailsSummary(defaults.threadDetails), "10 av 14 på");
  assert.deepEqual(Object.keys(defaults).sort(), [...APPEARANCE_EXTRA_KEYS].sort());

  const read = readAppearanceExtra({
    contrast: 300, glassOpacity: "10", htmlPreviewWidth: "huge", threadDetails: ["tags", "bogus", "tags", "branch"],
    sidebarThreadRow: { project: "top", diff: "sideways" }, effortDisplay: "bars", uiFontSizePx: 9, monoFontSizePx: 99,
    customThemes: [{ id: "x", name: "X", accent: "red" }], customThemeId: "missing", narrowChat: "yes",
  });
  assert.equal(read.contrast, 120);
  assert.equal(read.glassOpacity, 50);
  assert.equal(read.htmlPreviewWidth, "match-chat");
  assert.deepEqual(read.threadDetails, ["tags", "branch"]);
  assert.equal(read.sidebarThreadRow.project, "top");
  assert.equal(read.sidebarThreadRow.diff, APPEARANCE_EXTRA_DEFAULTS.sidebarThreadRow.diff);
  assert.equal(read.effortDisplay, "bars");
  assert.equal(read.uiFontSizePx, 13);
  assert.equal(read.monoFontSizePx, 16);
  assert.deepEqual(read.customThemes, []);
  assert.equal(read.customThemeId, "");
  assert.equal(read.narrowChat, false);
});

test("thread details toggle, reorder and summarise all fourteen rows", () => {
  assert.equal(THREAD_DETAIL_IDS.length, 14);
  assert.equal(DEFAULT_THREAD_DETAILS.length, 10);
  let enabled = [...DEFAULT_THREAD_DETAILS];
  enabled = toggleThreadDetail(enabled, "tokens", true);
  assert.equal(threadDetailsSummary(enabled), "11 av 14 på");
  assert.equal(enabled.indexOf("tokens"), enabled.indexOf("previous-agents") + 1, "re-enabled rows return to catalogue order");
  enabled = toggleThreadDetail(enabled, "workspace", false);
  assert.ok(!enabled.includes("workspace"));
  assert.deepEqual(toggleThreadDetail(enabled, "branch", true), enabled, "turning on a visible row is a no-op");

  const moved = moveThreadDetail(["workspace", "editor", "branch"], "branch", -5);
  assert.deepEqual(moved, ["branch", "workspace", "editor"]);
  assert.deepEqual(moveThreadDetail(["workspace"], "tags", 1), ["workspace"]);
  const rows = orderedThreadDetails(["branch", "workspace"]);
  assert.deepEqual(rows.slice(0, 2).map(({ id, on }) => [id, on]), [["branch", true], ["workspace", true]]);
  assert.equal(rows.length, 14);
  assert.ok(rows.slice(2).every(({ on }) => !on));
});

test("chat width keeps «Smal» beside the server's comfortable value", () => {
  assert.deepEqual(chatWidthPatch("narrow"), { settings: { chatWidth: "comfortable" }, extra: { narrowChat: true } });
  assert.deepEqual(chatWidthPatch("full"), { settings: { chatWidth: "full" }, extra: { narrowChat: false } });
  assert.equal(readChatWidth({ chatWidth: "comfortable" }, { narrowChat: true }), "narrow");
  assert.equal(readChatWidth({ chatWidth: "wide" }, { narrowChat: true }), "wide", "a later server-side choice wins");
  assert.equal(readChatWidth({}, { narrowChat: false }), "comfortable");
  assert.equal(legacyFontSize(13), "sm");
  assert.equal(legacyFontSize(16), "md");
  assert.equal(legacyFontSize(18), "lg");
});

test("theme cards cover the T3 presets and map to saved presets per colour scheme", () => {
  assert.deepEqual(BUILT_IN_THEMES.map(({ name }) => name),
    ["T3 Code", "T3 Chat", "Grove", "Ocean", "Ember", "Iris", "Nord", "Høy kontrast"]);
  for (const card of BUILT_IN_THEMES) {
    assert.ok(THEME_PRESETS.includes(card.preset), card.id);
    for (const stop of [...card.light.orb, ...card.dark.orb]) assert.match(stop, /^#[\da-f]{6}$/);
    assert.match(orbGradient(card.light.orb), /^radial-gradient\(/);
  }
  assert.equal(themeCardIdForPreset("paper"), "t3-code");
  assert.equal(themeCardIdForPreset("midnight"), "t3-code");
  assert.equal(themeCardIdForPreset("ocean"), "ocean");
  assert.equal(themeCardIdForPreset(undefined), "t3-code");
  const t3 = BUILT_IN_THEMES[0];
  assert.equal(presetForCard(t3, "light"), "paper");
  assert.equal(presetForCard(t3, "system"), "obsidian");
  assert.equal(presetForCard(BUILT_IN_THEMES[3], "light"), "ocean");
  assert.equal(presetForMode("obsidian", "light"), "paper");
  assert.equal(presetForMode("paper", "dark"), "obsidian");
  assert.equal(presetForMode("grove", "light"), "grove");
});

test("copied theme JSON imports back as a custom theme with a unique ID", () => {
  const ocean = BUILT_IN_THEMES.find(({ id }) => id === "ocean")!;
  const first = parseThemeJson(themeToJson(ocean));
  assert.ok(first.ok);
  assert.equal(first.theme.id, "ocean");
  assert.equal(first.theme.accent, ocean.accent);
  const second = parseThemeJson(themeToJson(ocean), [first.theme]);
  assert.ok(second.ok);
  assert.equal(second.theme.id, "ocean-2");
  assert.equal(uniqueThemeId("Høy kontrast!", []), "hoy-kontrast");

  const short = parseThemeJson(JSON.stringify({ name: "Kort", accent: "#ABC",
    light: { background: "#fff", surface: "#eee" }, dark: { background: "#000", surface: "#111" } }));
  assert.ok(short.ok);
  assert.equal(short.theme.accent, "#aabbcc");
  assert.equal(short.theme.light.background, "#ffffff");

  for (const [text, message] of [
    ["{", /gyldig JSON/], ["[]", /JSON-objekt/], ['{"accent":"#fff"}', /navn/],
    ['{"name":"A","accent":"blue"}', /accent/], ['{"name":"A","accent":"#fff","light":{"background":"#fff"}}', /light/],
  ] as const) {
    const result = parseThemeJson(text);
    assert.ok(!result.ok);
    assert.match(result.error, message);
  }

  const card = customThemeCard(short.theme);
  assert.equal(card.id, "custom:kort");
  assert.ok([...card.light.orb, ...card.dark.orb].every((stop) => /^#[\da-f]{6}$/.test(stop)));
  assert.equal(mixHex("#000000", "#ffffff", 0.5), "#808080");
  assert.equal(customThemeProperties(short.theme)["--bg-dark"], "#000000");
});

test("font options pass the appearance cache's font validation", () => {
  for (const option of [...UI_FONT_OPTIONS, ...MONO_FONT_OPTIONS]) {
    if (!option.value) continue;
    const cache = appearanceCache({ fontFamily: option.value, monoFontFamily: option.value });
    assert.equal(cache.properties["--app-ui-font"], option.value, option.label);
    assert.equal(cache.properties["--app-mono-font"], option.value, option.label);
  }
  assert.equal(fontOptionFor(UI_FONT_OPTIONS, undefined), UI_FONT_OPTIONS[0]);
  assert.equal(fontOptionFor(MONO_FONT_OPTIONS, MONO_FONT_OPTIONS[1].value), MONO_FONT_OPTIONS[1]);
  assert.equal(fontOptionFor(UI_FONT_OPTIONS, "Comic Neue"), "custom");
});

test("device-local fallback stores sanitised extras and survives bad storage", () => {
  const storage = memoryStorage();
  const next = writeStoredAppearanceExtra({ contrast: 110, glassOpacity: 999 }, storage);
  assert.equal(next.contrast, 110);
  assert.equal(next.glassOpacity, 100);
  assert.equal(readAppearanceExtra(readStoredAppearanceExtra(storage)).contrast, 110);
  assert.deepEqual(readStoredAppearanceExtra(memoryStorage({ [APPEARANCE_EXTRA_STORAGE_KEY]: "not json" })), {});
  assert.deepEqual(readStoredAppearanceExtra(memoryStorage({ [APPEARANCE_EXTRA_STORAGE_KEY]: "[1]" })), {});
  assert.deepEqual(readStoredAppearanceExtra(undefined), {});
  const style = appearanceExtraStyle({ ...APPEARANCE_EXTRA_DEFAULTS, narrowChat: true, contrast: 90 });
  assert.equal(style.properties["--ui-contrast"], "0.9");
  assert.equal(style.properties["--glass-opacity"], "0.8");
  assert.equal(style.attributes.chatWidth, "narrow");
  assert.equal(appearanceExtraStyle(APPEARANCE_EXTRA_DEFAULTS).attributes.chatWidth, undefined);
});

test("search metadata is unique and every label is rendered by the page", () => {
  const ids = APPEARANCE_SEARCH_ITEMS.map(({ id }) => id);
  assert.equal(new Set(ids).size, ids.length);
  for (const { label } of APPEARANCE_SEARCH_ITEMS) assert.ok(source.includes(`"${label}"`), label);
  assert.match(source, /export \{[^}]*APPEARANCE_SEARCH_ITEMS/);
  assert.match(source, /export function AppearanceSettingsV2\(/);
  assert.equal(SIDEBAR_ROW_ITEMS.length, 8);
});

test("the page renders the reference previews and keeps fragile classes out", () => {
  for (const text of ["src/formatUser.ts", "VITE", "v7.1.1", "1.24s", "85 passed", "frontend-design", "surface.test.ts",
    "SettingsPanels.tsx", "Opprett tema", "Legg til tema", "Tilpass", "Avansert", "Smal", "Komfortabel", "Match chat", "Søyler"]) {
    assert.ok(source.includes(text), text);
  }
  assert.doesNotMatch(source, /dangerouslySetInnerHTML/);
  // Popovers must opt out of the settings dialog's Escape handler, or Escape closes the whole modal.
  assert.match(source, /data-escape-scope=""/);
});
