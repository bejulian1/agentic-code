import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { THEME_PRESETS } from "../../shared/protocol.ts";
import { appearanceCache, formatTimestamp, THEME_NAMES } from "../src/lib/themes.ts";
import { bindingFor, commandFor, COMMANDS, conflictFor, eventChord, normalizeChord, type CommandScope } from "../src/lib/keybindings.ts";
import { rankSettings, normalizeSectionId } from "../src/lib/settings-compat.ts";
import { worktreeBranchName } from "../../shared/worktrees.ts";
import { EDITOR_MARKS, STACK_AND_SITE_MARKS, TOOL_MARKS } from "../src/components/brand-marks.ts";

const platformMod = /Mac|iPhone|iPad/.test(navigator.platform) ? { metaKey: true } : { ctrlKey: true };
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
  const paletteKey = keyboard({ key: "k", code: "KeyK", ...platformMod });
  assert.equal(commandFor(paletteKey, undefined, scopes)?.id, "palette");
  assert.equal(commandFor(paletteKey, { palette: "" }, scopes), undefined);
  assert.equal(commandFor(paletteKey, { palette: "Mod+G" }, scopes), undefined);
  assert.equal(commandFor(keyboard({ key: "g", code: "KeyG", ...platformMod }), { palette: "Mod+G" }, scopes)?.id, "palette");
  assert.equal(commandFor(keyboard({ key: "F", ctrlKey: true }), {}, new Set(["global"])), undefined);
  assert.equal(commandFor(keyboard({ key: "f", ...platformMod }), {}, scopes)?.id, "find-thread");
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

test("Mod reserves Command on Apple devices and Control on other platforms", () => {
  for (const platform of ["MacIntel", "iPhone", "iPad", "Linux x86_64", "Win32"]) {
    const apple = /Mac|iPhone|iPad/.test(platform);
    for (const key of ["k", "d", "f", "b", "p", "j"]) {
      const chord = (ctrlKey: boolean, metaKey: boolean) => eventChord(keyboard({ key, ctrlKey, metaKey }), platform);
      assert.equal(chord(!apple, apple), "Mod+" + key.toUpperCase(), platform);
      assert.equal(chord(apple, !apple), undefined, platform);
      assert.equal(chord(true, true), undefined, platform);
    }
  }
});

function luminance(color: string) {
  if (color.startsWith("#")) {
    const hex = color.length === 4 ? [...color.slice(1)].map(digit => digit.repeat(2)).join("") : color.slice(1);
    const [r, g, b] = [0, 2, 4].map(index => parseInt(hex.slice(index, index + 2), 16) / 255)
      .map(channel => channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4);
    return r * 0.2126 + g * 0.7152 + b * 0.0722;
  }
  // CSS Color 4: OKLCH to LMS, then the Y component of XYZ (D65).
  const match = /^oklch\(([\d.]+) ([\d.]+) ([\d.]+)\)$/.exec(color);
  assert.ok(match, color);
  const [lightness, chroma, hue] = match.slice(1).map(Number);
  const a = chroma * Math.cos(hue * Math.PI / 180);
  const b = chroma * Math.sin(hue * Math.PI / 180);
  const l = (lightness + 0.3963377774 * a + 0.2158037573 * b) ** 3;
  const m = (lightness - 0.1055613458 * a - 0.0638541728 * b) ** 3;
  const s = (lightness - 0.0894841775 * a - 1.291485548 * b) ** 3;
  return -0.040575745 * l + 1.1122868 * m - 0.071711055 * s;
}

test("preset accent buttons and secondary labels meet WCAG contrast thresholds", () => {
  const css = readFileSync(new URL("../src/styles/theme.css", import.meta.url), "utf8");
  const declarations = (selector: string) => {
    const block = css.split(selector + " {")[1]?.split("}")[0] ?? "";
    return Object.fromEntries([...block.matchAll(/^  --([\w-]+): ([^;]+);/gm)].map(match => [match[1], match[2]]));
  };
  for (const preset of THEME_PRESETS) {
    const roles = { ...declarations(":root"), ...declarations(`[data-theme-preset="${preset}"]`) };
    for (const mode of ["light", "dark"]) {
      function color(role: string): string {
        const token = roles[role];
        const alias = /^var\(--([\w-]+)\)$/.exec(token);
        if (alias) return color(alias[1]);
        const pair = /^light-dark\((.+), (.+)\)$/.exec(token);
        return pair ? pair[mode === "light" ? 1 : 2] : token;
      }
      function check(foreground: string, background: string, minimum: number) {
        const a = luminance(color(foreground)), b = luminance(color(background));
        const ratio = (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
        assert.ok(ratio >= minimum, `${preset} ${mode} ${foreground}/${background}: ${ratio.toFixed(2)}`);
      }
      for (const button of ["accent", "primary", "primary-hover"]) check("on-accent", button, 4.5);
      if (["grove", "ocean", "ember", "iris"].includes(preset)) check("muted", "selected", 4.5);
      if (preset === "nord") {
        check("faint", "surface-raised", 4.5);
        check("control-border", "surface-raised", 3);
      }
      if (preset === "t3-chat" && mode === "dark") {
        check("border", "surface", 3);
        check("border-strong", "surface", 3);
      }
    }
  }
});
