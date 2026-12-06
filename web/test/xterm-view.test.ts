import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { after, test } from "node:test";
import {
  buildXtermTheme, clipboardChord, isDarkColor, isUsableColor, parseColor, safeTerminalLink, terminalFontFamily, terminalFontSize,
  toHexColor, withAlpha, XTERM_TOKENS, type ThemeVars,
} from "../src/lib/xterm-theme.ts";
import { closeSsr, loadModule, render } from "./ssr-render.ts";

const source = (path: string) => readFileSync(new URL(path, import.meta.url), "utf8");
after(closeSsr);

const HEX = /^#[\da-f]{6}(?:[\da-f]{2})?$/;
const ANSI_KEYS = ["black", "red", "green", "yellow", "blue", "magenta", "cyan", "white", "brightBlack", "brightRed",
  "brightGreen", "brightYellow", "brightBlue", "brightMagenta", "brightCyan", "brightWhite"] as const;

test("colour parsing normalizes hex, rgb() and rgba() and rejects unresolved tokens", () => {
  assert.deepEqual(parseColor("#abc"), [170, 187, 204, 1]);
  assert.deepEqual(parseColor("rgb(9 9 11 / 50%)"), [9, 9, 11, 0.5]);
  assert.deepEqual(parseColor("rgba(255, 0, 0, 0.25)"), [255, 0, 0, 0.25]);
  assert.equal(parseColor("light-dark(#fff, #000)"), null);
  assert.equal(toHexColor("rgb(37, 99, 235)"), "#2563eb");
  assert.equal(toHexColor("#2563EB80"), "#2563eb80");
  assert.equal(withAlpha("#2563eb", 0.5), "#2563eb80");
  assert.equal(isUsableColor("var(--accent)"), false);
  assert.equal(isUsableColor("oklch(0.5 0.1 200)"), false, "oklch is resolved through the canvas in the browser first");
  assert.equal(isDarkColor("#09090b"), true);
  assert.equal(isDarkColor("#fbfbfc"), false);
});

test("buildXtermTheme maps terminal and ANSI tokens and derives cursor and selection from the accent", () => {
  const vars: ThemeVars = { "term-bg": "#0b0b0e", "term-fg": "#e4e4e7", accent: "rgb(50, 107, 213)", muted: "#a1a1aa", "ansi-1": "#f87171", "ansi-12": "#93c5fd" };
  const theme = buildXtermTheme(vars, true);
  assert.equal(theme.background, "#0b0b0e");
  assert.equal(theme.foreground, "#e4e4e7");
  assert.equal(theme.cursor, "#326bd5");
  assert.equal(theme.cursorAccent, "#0b0b0e");
  assert.equal(theme.red, "#f87171");
  assert.equal(theme.brightBlue, "#93c5fd");
  assert.match(theme.selectionBackground, /^#326bd5[\da-f]{2}$/, "selection is the accent with alpha");
  for (const [key, value] of Object.entries(theme)) assert.match(value, HEX, key);
});

test("missing or unresolved tokens fall back to a complete palette for each scheme", () => {
  const unresolved: ThemeVars = { "term-bg": "light-dark(#fafafb, #0b0b0e)", accent: "var(--x)" };
  const dark = buildXtermTheme(unresolved, true);
  const light = buildXtermTheme({}, false);
  assert.equal(dark.background, "#0b0b0e");
  assert.equal(light.background, "#fafafb");
  assert.notEqual(dark.red, light.red, "light and dark use their own ANSI tuning");
  for (const theme of [dark, light]) for (const key of ANSI_KEYS) assert.match(theme[key], HEX, key);
});

test("every theme preset yields a readable, fully populated terminal palette", () => {
  // Resolved backgrounds/foregrounds/accents for the ten presets in both schemes (dark values shown).
  const presets: Record<string, ThemeVars> = {
    obsidian: { bg: "#09090b", text: "#f4f4f5", accent: "#326bd5" },
    papir: { bg: "#fbfbfc", text: "#09090b", accent: "#2563eb" },
    "t3-chat": { bg: "#221d27", text: "#f9f8fb", accent: "#ef91c5" },
    grove: { bg: "#0f1a14", text: "#e7f0ea", accent: "#4ade80" },
    ocean: { bg: "#0b1622", text: "#e6f0fa", accent: "#38bdf8" },
    ember: { bg: "#1a1210", text: "#faece6", accent: "#fb923c" },
    iris: { bg: "#14121f", text: "#eeeafd", accent: "#a78bfa" },
    midnight: { bg: "#000000", text: "#e5e5e5", accent: "#60a5fa" },
    nord: { bg: "#2e3440", text: "#eceff4", accent: "#88c0d0" },
    "high-contrast": { bg: "#000000", text: "#ffffff", accent: "#ffff00" },
  };
  assert.equal(Object.keys(presets).length, 10);
  for (const [name, vars] of Object.entries(presets)) {
    const theme = buildXtermTheme(vars, isDarkColor(vars.bg!));
    assert.equal(theme.background, vars.bg, name);
    assert.equal(theme.foreground, vars.text, name);
    assert.equal(theme.cursor, vars.accent, name);
  }
  assert.ok(XTERM_TOKENS.includes("term-bg") && XTERM_TOKENS.includes("ansi-15"));
});

test("fonts follow --font-mono and --mono-font-size with safe fallbacks", () => {
  assert.equal(terminalFontSize("13px"), 13);
  assert.equal(terminalFontSize("2px"), 8);
  assert.equal(terminalFontSize(""), 12.5);
  assert.equal(terminalFontFamily('"JetBrains Mono", ui-monospace, monospace'), '"JetBrains Mono", ui-monospace, monospace');
  assert.match(terminalFontFamily("Fira Code"), /^Fira Code, .*monospace$/);
  assert.match(terminalFontFamily(""), /monospace/);
});

test("only http(s) links from terminal output open, and never with credentials", () => {
  assert.equal(safeTerminalLink("https://example.com/a?b=1"), "https://example.com/a?b=1");
  assert.equal(safeTerminalLink("http://localhost:5173/"), "http://localhost:5173/");
  for (const bad of ["javascript:alert(1)", "file:///etc/passwd", "https://user:pw@example.com", "data:text/html,x", "vscode://file/x", "https://exa mple.com"]) {
    assert.equal(safeTerminalLink(bad), null, bad);
  }
});

test("copy/paste chords never swallow Ctrl+C (SIGINT) on Linux and Windows", () => {
  const key = (init: Partial<KeyboardEvent>) => ({ type: "keydown", key: "c", ctrlKey: false, metaKey: false, shiftKey: false, altKey: false, ...init });
  assert.equal(clipboardChord(key({ ctrlKey: true }), false), null, "Ctrl+C goes to the shell as \\x03");
  assert.equal(clipboardChord(key({ ctrlKey: true, shiftKey: true }), false), "copy");
  assert.equal(clipboardChord(key({ ctrlKey: true, shiftKey: true, key: "V" }), false), "paste");
  assert.equal(clipboardChord(key({ metaKey: true }), true), "copy");
  assert.equal(clipboardChord(key({ ctrlKey: true }), true), null, "Ctrl+C on macOS is still SIGINT");
  assert.equal(clipboardChord(key({ ctrlKey: true, shiftKey: true, type: "keyup" }), false), null);
});

test("XtermView wires fit, links, observers, raw input and the shortcut scope", () => {
  const view = source("../src/components/surfaces/XtermView.tsx");
  assert.match(view, /import\("@xterm\/xterm"\)/);
  assert.match(view, /import\("@xterm\/addon-fit"\)/);
  assert.match(view, /import\("@xterm\/addon-web-links"\)/);
  assert.match(view, /import "@xterm\/xterm\/css\/xterm\.css"/);
  assert.match(view, /new ResizeObserver/);
  assert.match(view, /RESIZE_DEBOUNCE_MS = 60/);
  assert.match(view, /new MutationObserver/);
  for (const attribute of ["data-theme", "data-theme-preset", "data-preset", "style"]) assert.ok(view.includes(`"${attribute}"`), attribute);
  assert.match(view, /term\.onData\(\(data\) => callbacks\.current\.onInput\(data\)\)/);
  assert.match(view, /"noopener,noreferrer"/);
  assert.match(view, /data-shortcut-scope=""/);
  assert.match(view, /--mono-font-size/);
  assert.doesNotMatch(view, /https?:\/\/(?:cdn|unpkg|esm\.sh)/, "xterm is bundled locally, never from a CDN");
  const pkg = JSON.parse(source("../../package.json")) as { dependencies: Record<string, string> };
  for (const name of ["@xterm/xterm", "@xterm/addon-fit", "@xterm/addon-web-links"]) assert.ok(pkg.dependencies[name], name);
});

test("XtermView server-renders an inert, scoped shell without touching xterm", async () => {
  const { XtermView, buildXtermTheme: exported } = await loadModule<typeof import("../src/components/surfaces/XtermView.tsx")>(
    "/src/components/surfaces/XtermView.tsx");
  // Vite's module graph is a separate instance, so compare behaviour rather than identity.
  assert.deepEqual(exported({ bg: "#000000" }, true), buildXtermTheme({ bg: "#000000" }, true), "the helper is re-exported");
  const html = render(XtermView, { onInput: () => {}, ariaLabel: "Terminal for main" });
  assert.match(html, /class="t3-xterm"/);
  assert.match(html, /data-shortcut-scope=""/);
  assert.match(html, /aria-label="Terminal for main"/);
  assert.match(html, /class="t3-xterm-host"/);
});
