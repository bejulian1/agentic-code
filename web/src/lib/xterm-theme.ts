/**
 * Pure helpers that turn the app's resolved CSS theme tokens into an xterm.js theme, so the interactive
 * terminal follows every preset (Obsidian, Papir, T3 Chat, Skog, Hav, Glør, Iris, Midnatt, Nord, Høy kontrast)
 * in both colour schemes. The browser side resolves tokens to concrete colours; everything here is DOM-free.
 */

/** Subset of `ITheme` from `@xterm/xterm`, kept structural so this module has no runtime dependency. */
export interface XtermThemeColors {
  background: string;
  foreground: string;
  cursor: string;
  cursorAccent: string;
  selectionBackground: string;
  selectionForeground?: string;
  selectionInactiveBackground: string;
  scrollbarSliderBackground: string;
  scrollbarSliderHoverBackground: string;
  scrollbarSliderActiveBackground: string;
  black: string; red: string; green: string; yellow: string; blue: string; magenta: string; cyan: string; white: string;
  brightBlack: string; brightRed: string; brightGreen: string; brightYellow: string;
  brightBlue: string; brightMagenta: string; brightCyan: string; brightWhite: string;
}

/** Theme tokens read from `:root`, keyed without the leading `--`. Missing or empty values fall back. */
export type ThemeVars = Partial<Record<XtermToken, string>>;

/** The CSS custom properties the terminal reads. `ansi-0` … `ansi-15` come from workspace.css. */
export const XTERM_TOKENS = [
  "term-bg", "term-fg", "background", "bg", "surface", "foreground", "text", "muted", "faint", "accent", "ring",
  "selected", "border-strong",
  "ansi-0", "ansi-1", "ansi-2", "ansi-3", "ansi-4", "ansi-5", "ansi-6", "ansi-7",
  "ansi-8", "ansi-9", "ansi-10", "ansi-11", "ansi-12", "ansi-13", "ansi-14", "ansi-15",
] as const;
export type XtermToken = typeof XTERM_TOKENS[number];

const ANSI_NAMES = [
  "black", "red", "green", "yellow", "blue", "magenta", "cyan", "white",
  "brightBlack", "brightRed", "brightGreen", "brightYellow", "brightBlue", "brightMagenta", "brightCyan", "brightWhite",
] as const;

/** Same palette as workspace.css, used when a token is missing (old stylesheet, SSR, tests). */
const FALLBACK_ANSI = {
  dark: ["#52525b", "#f87171", "#4ade80", "#facc15", "#60a5fa", "#c084fc", "#22d3ee", "#d4d4d8",
    "#a1a1aa", "#fca5a5", "#86efac", "#fde047", "#93c5fd", "#f0abfc", "#67e8f9", "#fafafa"],
  light: ["#27272a", "#b91c1c", "#047857", "#92400e", "#1d4ed8", "#7e22ce", "#0e7490", "#3f3f46",
    "#52525b", "#dc2626", "#15803d", "#a16207", "#2563eb", "#a21caf", "#0f766e", "#09090b"],
} as const;

const FALLBACK_BASE = {
  dark: { background: "#0b0b0e", foreground: "#e4e4e7", accent: "#60a5fa", muted: "#a1a1aa" },
  light: { background: "#fafafb", foreground: "#18181b", accent: "#2563eb", muted: "#52525b" },
} as const;

function pick(vars: ThemeVars, ...keys: XtermToken[]) {
  for (const key of keys) {
    const value = vars[key]?.trim();
    if (value && isUsableColor(value)) return value;
  }
  return undefined;
}

/** Rejects unresolved values such as `light-dark(…)` or `var(--x)` that xterm cannot parse. */
export function isUsableColor(value: string) {
  return /^#(?:[\da-f]{3,4}|[\da-f]{6}|[\da-f]{8})$/i.test(value) || /^rgba?\([\d\s.,%/]+\)$/i.test(value);
}

/** `#rgb`, `#rgba`, `#rrggbb`, `#rrggbbaa`, `rgb()` and `rgba()` to `[r, g, b, a]` with a in 0–1. */
export function parseColor(value: string): [number, number, number, number] | null {
  const text = value.trim();
  const hex = /^#([\da-f]{3,4}|[\da-f]{6}|[\da-f]{8})$/i.exec(text)?.[1];
  if (hex) {
    const full = hex.length <= 4 ? [...hex].map((digit) => digit + digit).join("") : hex;
    const channels = [0, 2, 4, 6].map((at) => parseInt(full.slice(at, at + 2) || "ff", 16));
    return [channels[0], channels[1], channels[2], channels[3] / 255];
  }
  const rgb = /^rgba?\(\s*([\d.]+%?)[\s,]+([\d.]+%?)[\s,]+([\d.]+%?)(?:\s*[,/]\s*([\d.]+%?))?\s*\)$/i.exec(text);
  if (!rgb) return null;
  const channel = (part: string) => Math.round(Math.min(255, Math.max(0, part.endsWith("%") ? parseFloat(part) * 2.55 : parseFloat(part))));
  const alpha = rgb[4] === undefined ? 1 : rgb[4].endsWith("%") ? parseFloat(rgb[4]) / 100 : parseFloat(rgb[4]);
  return [channel(rgb[1]), channel(rgb[2]), channel(rgb[3]), Math.min(1, Math.max(0, alpha))];
}

const hex2 = (value: number) => Math.round(value).toString(16).padStart(2, "0");

/** Normalizes a parseable colour to `#rrggbb` (opaque) or `#rrggbbaa`. Unparseable input is returned unchanged. */
export function toHexColor(value: string) {
  const color = parseColor(value);
  if (!color) return value;
  const [r, g, b, a] = color;
  return `#${hex2(r)}${hex2(g)}${hex2(b)}${a < 1 ? hex2(a * 255) : ""}`;
}

/** Same colour with a new alpha (0–1), as `#rrggbbaa`. */
export function withAlpha(value: string, alpha: number) {
  const color = parseColor(value);
  if (!color) return value;
  return `#${hex2(color[0])}${hex2(color[1])}${hex2(color[2])}${hex2(Math.min(1, Math.max(0, alpha)) * 255)}`;
}

/** WCAG relative luminance, 0 (black) to 1 (white). */
export function luminance(value: string) {
  const color = parseColor(value);
  if (!color) return 0.5;
  const [r, g, b] = color.slice(0, 3).map((channel) => {
    const unit = channel / 255;
    return unit <= 0.04045 ? unit / 12.92 : ((unit + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/**
 * Whether the terminal sits on a dark theme: the terminal's own background first, then the app's `--background`
 * (Tailwind/shadcn themes and custom themes set only that), then `--bg` and `--surface`; the OS setting decides
 * only when none resolves.
 */
export function themeIsDark(vars: Partial<Record<XtermToken, string>>, systemDark: boolean) {
  const background = vars["term-bg"] ?? vars.background ?? vars.bg ?? vars.surface;
  return background ? isDarkColor(background) : systemDark;
}

/** Whether a resolved background colour reads as a dark theme. */
export function isDarkColor(value: string) {
  return luminance(value) < 0.2;
}

/**
 * Builds the xterm theme from resolved token values. Terminal tokens win over app tokens; anything missing
 * or unresolved falls back to the built-in palette for the scheme, so the result is always fully populated.
 */
export function buildXtermTheme(vars: ThemeVars, isDark: boolean): XtermThemeColors {
  const scheme = isDark ? "dark" : "light";
  const base = FALLBACK_BASE[scheme];
  const background = toHexColor(pick(vars, "term-bg", "background", "bg", "surface") ?? base.background);
  const foreground = toHexColor(pick(vars, "term-fg", "foreground", "text") ?? base.foreground);
  const accent = toHexColor(pick(vars, "accent", "ring") ?? base.accent);
  const muted = toHexColor(pick(vars, "muted", "faint") ?? base.muted);
  const ansi = ANSI_NAMES.map((_, index) => toHexColor(pick(vars, `ansi-${index}` as XtermToken) ?? FALLBACK_ANSI[scheme][index]));
  return {
    background: withAlpha(background, 1).slice(0, 7),
    foreground,
    cursor: accent,
    cursorAccent: withAlpha(background, 1).slice(0, 7),
    selectionBackground: withAlpha(accent, isDark ? 0.38 : 0.26),
    selectionInactiveBackground: withAlpha(muted, isDark ? 0.24 : 0.18),
    scrollbarSliderBackground: withAlpha(muted, 0.22),
    scrollbarSliderHoverBackground: withAlpha(muted, 0.36),
    scrollbarSliderActiveBackground: withAlpha(muted, 0.5),
    ...Object.fromEntries(ANSI_NAMES.map((name, index) => [name, ansi[index]])) as Pick<XtermThemeColors, typeof ANSI_NAMES[number]>,
  };
}

/** Parses a computed font size such as `13px` or `12.5px`, clamped to a readable terminal range. */
export function terminalFontSize(value: string | undefined, fallback = 12.5) {
  const size = parseFloat(value ?? "");
  return Number.isFinite(size) && size > 0 ? Math.min(32, Math.max(8, size)) : fallback;
}

/** The computed `font-family` with a monospace fallback, so a missing web font never yields a proportional grid. */
export function terminalFontFamily(value: string | undefined) {
  const family = value?.trim();
  if (!family) return '"JetBrains Mono", ui-monospace, Menlo, Consolas, monospace';
  return /\bmonospace\b/.test(family) ? family : `${family}, ui-monospace, monospace`;
}

/** Only web links open from terminal output; `file:`, `javascript:` and the like are ignored. */
export function safeTerminalLink(uri: string): string | null {
  const text = uri.trim();
  if (!/^https?:\/\//i.test(text) || /[\s\\\x00-\x1f\x7f]/.test(text) || !URL.canParse(text)) return null;
  const url = new URL(text);
  return (url.protocol === "http:" || url.protocol === "https:") && url.hostname && !url.username && !url.password ? url.href : null;
}

/** Terminal copy/paste chords that must not reach the shell: Ctrl+Shift+C/V everywhere, Cmd+C/V on macOS. */
export function clipboardChord(event: Pick<KeyboardEvent, "type" | "key" | "ctrlKey" | "metaKey" | "shiftKey" | "altKey">, mac: boolean) {
  if (event.type !== "keydown" || event.altKey) return null;
  const key = event.key.toLowerCase();
  if (key !== "c" && key !== "v") return null;
  const chord = mac ? event.metaKey && !event.ctrlKey : event.ctrlKey && event.shiftKey && !event.metaKey;
  return chord ? (key === "c" ? "copy" : "paste") : null;
}
