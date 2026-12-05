import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { THEME_PRESETS } from "../../shared/protocol.ts";
import { appearanceCache, formatTimestamp, THEME_NAMES } from "../src/lib/themes.ts";
import { bindingFor, commandFor, COMMANDS, conflictFor, eventChord, normalizeChord, type CommandScope } from "../src/lib/keybindings.ts";
import { rankSettings, normalizeSectionId } from "../src/lib/settings-compat.ts";
import { worktreeBranchName } from "../../shared/worktrees.ts";
import { EDITOR_MARKS, STACK_AND_SITE_MARKS, TOOL_MARKS } from "../src/components/brand-marks.ts";

const scopes = new Set<CommandScope>(["global", "workspace", "project", "thread", "composer"]);
const keyboard = (input: Partial<KeyboardEvent>) => ({ key: "", code: "", ctrlKey: false, metaKey: false,
  altKey: false, shiftKey: false, ...input }) as KeyboardEvent;

test("theme cache preserves the supported choices and derives an accessible accent foreground", () => {
  assert.deepEqual(Object.keys(THEME_NAMES), [...THEME_PRESETS]);
  const css = readFileSync(new URL("../src/styles/theme.css", import.meta.url), "utf8");
  for (const themePreset of THEME_PRESETS) {
    const cache = appearanceCache({ theme: "system", themePreset, panelAnimations: false, density: "compact", fontSize: "lg",
      chatWidth: "wide", accentColor: "#fff", fontFamily: "Inter", monoFontFamily: "Geist Mono", composerFontFamily: "Atkinson Hyperlegible" });
    assert.deepEqual(cache.attributes, { theme: "system", themePreset, density: "compact", fontSize: "lg", chatWidth: "wide", panelAnimations: "false" });
    assert.equal(cache.properties["--custom-on-accent"], "#000000");
    assert.equal(cache.properties["--app-composer-font"], "Atkinson Hyperlegible");
    if (!["obsidian", "paper"].includes(themePreset)) assert.ok(css.includes(`[data-theme-preset="${themePreset}"]`));
  }
  assert.equal(appearanceCache({ accentColor: "#000" }).properties["--custom-on-accent"], "#ffffff");
  assert.deepEqual(appearanceCache({ fontFamily: "url(https://example.test)" }).properties, {});
  const sample = Date.UTC(2026, 1, 1, 12, 30);
  assert.notEqual(formatTimestamp(sample, "12-hour"), formatTimestamp(sample, "24-hour"));
});

test("shortcuts dispatch with overrides, scope, unassignment and conflict detection", () => {
  const paletteKey = keyboard({ key: "k", code: "KeyK", ctrlKey: true });
  assert.equal(commandFor(paletteKey, undefined, scopes)?.id, "palette");
  assert.equal(commandFor(paletteKey, { palette: "" }, scopes), undefined);
  assert.equal(commandFor(paletteKey, { palette: "Mod+G" }, scopes), undefined);
  assert.equal(commandFor(keyboard({ key: "g", code: "KeyG", metaKey: true }), { palette: "Mod+G" }, scopes)?.id, "palette");
  assert.equal(commandFor(keyboard({ key: "F", ctrlKey: true }), {}, new Set(["global"])), undefined);
  assert.equal(commandFor(keyboard({ key: "f", ctrlKey: true }), {}, scopes)?.id, "find-thread");
  assert.equal(eventChord(keyboard({ key: "Dead", code: "KeyN", altKey: true })), "Alt+N");
  assert.equal(normalizeChord("Shift+Alt+Mod+P"), "Mod+Alt+Shift+P");
  assert.equal(normalizeChord("Bad+Alt+G"), undefined);
  assert.equal(conflictFor("new-thread", "Mod+F")?.id, "find-thread");
  assert.equal(conflictFor("new-thread", "Mod+F", { "find-thread": "" }), undefined);
  assert.equal(bindingFor(COMMANDS[0], { palette: "invalid" }), "Mod+K");
  assert.equal(commandFor(keyboard({ key: "k", ctrlKey: true, isComposing: true }), {}, scopes), undefined);
});

test("settings search ranks cross-section rows and retains old entry points", () => {
  assert.equal(normalizeSectionId("agents"), "providers");
  assert.equal(normalizeSectionId("git"), "source-control");
  assert.equal(rankSettings("chat")[0]?.section.id, "chat");
  assert.equal(rankSettings("chatbredde")[0]?.section.id, "appearance");
  assert.equal(rankSettings("mcp server")[0]?.label, "MCP-servere");
  assert.equal(rankSettings("mod+shift+m")[0]?.label, "Modellvelger");
  assert.equal(rankSettings("oppstart")[0], undefined);
  assert.equal(worktreeBranchName("dev/", "Søk i tråd", "f00", "{prefix}{id}-{title}"), "dev/f00-sok-i-trad");
  assert.equal(worktreeBranchName("dev/", "Søk i tråd", "f00", "../{title}"), "ac/sok-i-trad-f00");
});

test("offline icon assets use scoped SVG definitions", () => {
  assert.equal(Object.keys(STACK_AND_SITE_MARKS).length, 26);
  assert.deepEqual(Object.keys(EDITOR_MARKS).sort(), ["antigravity", "cursor", "neovim", "vscode", "zed"]);
  for (const { body } of [...Object.values(EDITOR_MARKS), ...Object.values(TOOL_MARKS), ...Object.values(STACK_AND_SITE_MARKS)]) {
    assert.doesNotMatch(body, /<script|https?:\/\/|\bon[a-z]+=/i);
    for (const match of body.matchAll(/(?:\bid="|url\(#)([^")]+)/g)) assert.ok(match[1].startsWith("__UID__"), match[1]);
  }
});
