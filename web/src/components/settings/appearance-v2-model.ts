/**
 * Pure data and helpers for the T3-style «Utseende» settings page (AppearanceSettingsV2.tsx).
 * Kept free of React and JSX so `node --experimental-strip-types --test` can import it directly.
 *
 * Fields that `AppSettings` does not declare yet live in `AppearanceExtra`. They travel as plain keys on
 * the settings object (read with `readAppearanceExtra`) until the integration step adds them to the protocol.
 */
import type { AppSettings, ThemeMode, ThemePreset } from "../../../../shared/protocol.ts";

/* ------------------------------------------------------------------------------------------------
 * Extra appearance fields
 * ---------------------------------------------------------------------------------------------- */

export type ChatWidthV2 = "narrow" | "comfortable" | "wide" | "full";
export type HtmlPreviewWidth = "match-chat" | "wide" | "full";
export type EffortDisplay = "word" | "bars";
export type SidebarRowPlacement = "top" | "bottom" | "off";

export const THREAD_DETAIL_ITEMS = [
  ["workspace", "Arbeidsområde"],
  ["editor", "Editor"],
  ["scripts", "Skript"],
  ["branch", "Gren"],
  ["linked-pr", "Koblet PR"],
  ["commit-push", "Commit og push"],
  ["changes", "Endringer"],
  ["lineage", "Avstamning"],
  ["previous-agents", "Tidligere agenter"],
  ["thread-id", "Tråd-ID"],
  ["tokens", "Tokens"],
  ["turns", "Runder"],
  ["checkpoints", "Sjekkpunkter"],
  ["tags", "Tagger"],
] as const;
export type ThreadDetailId = typeof THREAD_DETAIL_ITEMS[number][0];
export const THREAD_DETAIL_IDS: readonly ThreadDetailId[] = THREAD_DETAIL_ITEMS.map(([id]) => id);
/** T3 Code ships with 10 of 14 on; the four technical rows start hidden. */
export const DEFAULT_THREAD_DETAILS: readonly ThreadDetailId[] =
  THREAD_DETAIL_IDS.filter((id) => !["thread-id", "tokens", "turns", "checkpoints"].includes(id));

export const SIDEBAR_ROW_ITEMS = [
  ["project", "Prosjekt"],
  ["branch", "Gren"],
  ["diff", "Diff-endring (+/−)"],
  ["elapsed", "Medgått tid"],
  ["agent", "Agentikon"],
  ["pr", "PR-merke"],
  ["goal", "Mål-merke"],
  ["tags", "Tagger"],
] as const;
export type SidebarRowItemId = typeof SIDEBAR_ROW_ITEMS[number][0];
export type SidebarRowLayout = Record<SidebarRowItemId, SidebarRowPlacement>;
export const DEFAULT_SIDEBAR_ROW: SidebarRowLayout = {
  project: "bottom", branch: "off", diff: "top", elapsed: "top", agent: "top", pr: "bottom", goal: "bottom", tags: "off",
};

export interface CustomThemeColors { background: string; surface: string }
export interface CustomTheme {
  id: string;
  name: string;
  accent: string;
  light: CustomThemeColors;
  dark: CustomThemeColors;
}

export interface AppearanceExtra {
  /** Percent, 80–120. */
  contrast: number;
  /** Percent, 50–100. */
  glassOpacity: number;
  htmlPreviewWidth: HtmlPreviewWidth;
  /** «Smal» chat width. The server's `chatWidth` union has no "narrow" yet, so it keeps "comfortable" alongside. */
  narrowChat: boolean;
  /** Visible thread-detail rows in display order. */
  threadDetails: ThreadDetailId[];
  sidebarThreadRow: SidebarRowLayout;
  effortDisplay: EffortDisplay;
  /** Interface font size in px, 13–18. */
  uiFontSizePx: number;
  /** Monospace font size in px, 11–16. */
  monoFontSizePx: number;
  customThemes: CustomTheme[];
  /** The active custom theme, or "" for a built-in preset. */
  customThemeId: string;
}

export const APPEARANCE_EXTRA_KEYS = [
  "contrast", "glassOpacity", "htmlPreviewWidth", "narrowChat", "threadDetails", "sidebarThreadRow", "effortDisplay",
  "uiFontSizePx", "monoFontSizePx", "customThemes", "customThemeId",
] as const satisfies readonly (keyof AppearanceExtra)[];

export const APPEARANCE_EXTRA_DEFAULTS: AppearanceExtra = {
  contrast: 100,
  glassOpacity: 80,
  htmlPreviewWidth: "match-chat",
  narrowChat: false,
  threadDetails: [...DEFAULT_THREAD_DETAILS],
  sidebarThreadRow: { ...DEFAULT_SIDEBAR_ROW },
  effortDisplay: "word",
  uiFontSizePx: 16,
  monoFontSizePx: 13,
  customThemes: [],
  customThemeId: "",
};

export const CONTRAST_RANGE = { min: 100, max: 120, step: 1 } as const;
export const GLASS_RANGE = { min: 50, max: 100, step: 1 } as const;
export const UI_FONT_SIZES = [13, 14, 15, 16, 17, 18] as const;
export const MONO_FONT_SIZES = [11, 12, 13, 14, 15, 16] as const;

const oneOf = <T extends string>(values: readonly T[], value: unknown, fallback: T): T =>
  values.includes(value as T) ? value as T : fallback;

export function clampInt(value: unknown, min: number, max: number, fallback: number): number {
  const number = typeof value === "number" ? value : typeof value === "string" && value.trim() ? Number(value) : NaN;
  return Number.isFinite(number) ? Math.min(max, Math.max(min, Math.round(number))) : fallback;
}

const HEX = /^#(?:[\da-f]{3}|[\da-f]{6})$/i;
export function isHexColor(value: unknown): value is string {
  return typeof value === "string" && HEX.test(value);
}

/** Expands #abc to #aabbcc and lowercases, so colour inputs (which only accept six digits) can show it. */
export function normalizeHex(value: string): string {
  const hex = value.trim().toLowerCase();
  return hex.length === 4 ? `#${[...hex.slice(1)].map((digit) => digit.repeat(2)).join("")}` : hex;
}

function readCustomTheme(value: unknown): CustomTheme | null {
  if (!value || typeof value !== "object") return null;
  const theme = value as Record<string, unknown>;
  const colors = (entry: unknown): CustomThemeColors | null => {
    if (!entry || typeof entry !== "object") return null;
    const { background, surface } = entry as Record<string, unknown>;
    return isHexColor(background) && isHexColor(surface)
      ? { background: normalizeHex(background), surface: normalizeHex(surface) } : null;
  };
  const light = colors(theme.light);
  const dark = colors(theme.dark);
  const name = typeof theme.name === "string" ? theme.name.trim().slice(0, 40) : "";
  const id = typeof theme.id === "string" && /^[\w-]{1,64}$/.test(theme.id) ? theme.id : "";
  if (!name || !id || !isHexColor(theme.accent) || !light || !dark) return null;
  return { id, name, accent: normalizeHex(theme.accent), light, dark };
}

/** Every extra field with its default; unknown or out-of-range values from the wire fall back safely. */
export function readAppearanceExtra(source: unknown): AppearanceExtra {
  const s = (source && typeof source === "object" ? source : {}) as Record<string, unknown>;
  const d = APPEARANCE_EXTRA_DEFAULTS;
  const details = Array.isArray(s.threadDetails)
    ? [...new Set(s.threadDetails.filter((id): id is ThreadDetailId => THREAD_DETAIL_IDS.includes(id as ThreadDetailId)))]
    : [...d.threadDetails];
  const rowSource = s.sidebarThreadRow && typeof s.sidebarThreadRow === "object" ? s.sidebarThreadRow as Record<string, unknown> : {};
  const sidebarThreadRow = Object.fromEntries(SIDEBAR_ROW_ITEMS.map(([id]) =>
    [id, oneOf(["top", "bottom", "off"], rowSource[id], d.sidebarThreadRow[id])])) as SidebarRowLayout;
  const customThemes = Array.isArray(s.customThemes)
    ? s.customThemes.map(readCustomTheme).filter((theme): theme is CustomTheme => theme !== null).slice(0, 20) : [];
  const customThemeId = typeof s.customThemeId === "string" && customThemes.some(({ id }) => id === s.customThemeId)
    ? s.customThemeId : "";
  return {
    contrast: clampInt(s.contrast, CONTRAST_RANGE.min, CONTRAST_RANGE.max, d.contrast),
    glassOpacity: clampInt(s.glassOpacity, GLASS_RANGE.min, GLASS_RANGE.max, d.glassOpacity),
    htmlPreviewWidth: oneOf(["match-chat", "wide", "full"], s.htmlPreviewWidth, d.htmlPreviewWidth),
    narrowChat: typeof s.narrowChat === "boolean" ? s.narrowChat : d.narrowChat,
    threadDetails: details,
    sidebarThreadRow,
    effortDisplay: oneOf(["word", "bars"], s.effortDisplay, d.effortDisplay),
    uiFontSizePx: clampInt(s.uiFontSizePx, UI_FONT_SIZES[0], UI_FONT_SIZES.at(-1)!, d.uiFontSizePx),
    monoFontSizePx: clampInt(s.monoFontSizePx, MONO_FONT_SIZES[0], MONO_FONT_SIZES.at(-1)!, d.monoFontSizePx),
    customThemes,
    customThemeId,
  };
}

/** The legacy three-step size that `appearanceCache` understands, derived from the pixel size. */
export function legacyFontSize(px: number): NonNullable<AppSettings["fontSize"]> {
  return px <= 14 ? "sm" : px >= 17 ? "lg" : "md";
}

/** Chat width as the page shows it: «Smal» comes from the extra field, the rest from `chatWidth`. */
export function readChatWidth(settings: { chatWidth?: unknown }, extra: Pick<AppearanceExtra, "narrowChat">): ChatWidthV2 {
  const saved = oneOf(["narrow", "comfortable", "wide", "full"], settings.chatWidth, "comfortable");
  return extra.narrowChat && saved === "comfortable" ? "narrow" : saved;
}

/** The settings patch and extra patch for a chat-width choice. */
export function chatWidthPatch(width: ChatWidthV2): {
  settings: Pick<AppSettings, "chatWidth">; extra: Pick<AppearanceExtra, "narrowChat">;
} {
  return width === "narrow"
    ? { settings: { chatWidth: "comfortable" }, extra: { narrowChat: true } }
    : { settings: { chatWidth: width }, extra: { narrowChat: false } };
}

/**
 * Device-local fallback for the extra fields. The settings PATCH rejects unknown keys with 400, so until the
 * integration step adds them to `AppSettings` the page keeps them here when no `onUpdateExtra` is given.
 */
export const APPEARANCE_EXTRA_STORAGE_KEY = "agentic-code.appearance-v2";

export function readStoredAppearanceExtra(storage: Pick<Storage, "getItem"> | undefined = globalThis.localStorage): Partial<AppearanceExtra> {
  try {
    const value: unknown = JSON.parse(storage?.getItem(APPEARANCE_EXTRA_STORAGE_KEY) ?? "{}");
    return value && typeof value === "object" && !Array.isArray(value) ? value as Partial<AppearanceExtra> : {};
  } catch {
    return {};
  }
}

export function writeStoredAppearanceExtra(
  patch: Partial<AppearanceExtra>, storage: Pick<Storage, "getItem" | "setItem"> | undefined = globalThis.localStorage,
): AppearanceExtra {
  const next = readAppearanceExtra({ ...readStoredAppearanceExtra(storage), ...patch });
  try {
    storage?.setItem(APPEARANCE_EXTRA_STORAGE_KEY, JSON.stringify(next));
  } catch { /* Storage can be unavailable or full. */ }
  return next;
}

/** CSS custom properties and data attributes for the extra fields, for the integration step to set on <html>. */
export function appearanceExtraStyle(extra: AppearanceExtra): { properties: Record<string, string>; attributes: Record<string, string> } {
  return {
    properties: {
      "--ui-contrast": String(Math.max(100, extra.contrast) / 100),
      "--glass-opacity": String(extra.glassOpacity / 100),
      "--ui-font-size": `${extra.uiFontSizePx}px`,
      "--mono-font-size": `${extra.monoFontSizePx}px`,
    },
    attributes: {
      htmlPreviewWidth: extra.htmlPreviewWidth,
      effortDisplay: extra.effortDisplay,
      ...(extra.narrowChat && { chatWidth: "narrow" }),
    },
  };
}

export function formatPercent(value: number): string {
  return `${Math.round(value)}%`;
}

export function threadDetailsSummary(enabled: readonly string[]): string {
  const on = THREAD_DETAIL_IDS.filter((id) => enabled.includes(id)).length;
  return `${on} av ${THREAD_DETAIL_IDS.length} på`;
}

/** Turns one detail on or off. A newly enabled row goes back to its catalogue position among the visible ones. */
export function toggleThreadDetail(enabled: readonly ThreadDetailId[], id: ThreadDetailId, on: boolean): ThreadDetailId[] {
  if (!on) return enabled.filter((entry) => entry !== id);
  if (enabled.includes(id)) return [...enabled];
  const rank = THREAD_DETAIL_IDS.indexOf(id);
  const index = enabled.findIndex((entry) => THREAD_DETAIL_IDS.indexOf(entry) > rank);
  return index < 0 ? [...enabled, id] : [...enabled.slice(0, index), id, ...enabled.slice(index)];
}

/** Moves a visible detail by `delta` places (drag or Alt+arrow). Hidden rows are left alone. */
export function moveThreadDetail(enabled: readonly ThreadDetailId[], id: ThreadDetailId, delta: number): ThreadDetailId[] {
  const from = enabled.indexOf(id);
  if (from < 0) return [...enabled];
  const to = Math.min(enabled.length - 1, Math.max(0, from + delta));
  const next = [...enabled];
  next.splice(from, 1);
  next.splice(to, 0, id);
  return next;
}

/** Detail rows in display order: visible ones as ordered, then hidden ones in catalogue order. */
export function orderedThreadDetails(enabled: readonly ThreadDetailId[]) {
  const labels = new Map<ThreadDetailId, string>(THREAD_DETAIL_ITEMS);
  return [...enabled, ...THREAD_DETAIL_IDS.filter((id) => !enabled.includes(id))]
    .map((id) => ({ id, label: labels.get(id)!, on: enabled.includes(id) }));
}

/* ------------------------------------------------------------------------------------------------
 * Themes
 * ---------------------------------------------------------------------------------------------- */

export interface ThemeCardDef {
  /** Stable card ID: a built-in key, or `custom:<id>`. */
  id: string;
  name: string;
  /** The preset to save; T3 Code toggles between Papir and Obsidian with the colour scheme. */
  preset: ThemePreset;
  accent: string;
  light: { background: string; surface: string; orb: readonly [string, string, string] };
  dark: { background: string; surface: string; orb: readonly [string, string, string] };
}

/** Orb gradients: highlight, body, rim. Literal colours so a card never inherits the active theme. */
export const BUILT_IN_THEMES: readonly ThemeCardDef[] = [
  { id: "t3-code", name: "T3 Code", preset: "obsidian", accent: "#7c6cf2",
    light: { background: "#fbfbfc", surface: "#ffffff", orb: ["#ffffff", "#ecebff", "#b6aef5"] },
    dark: { background: "#09090b", surface: "#111114", orb: ["#4a4a63", "#1c1b26", "#0b0b10"] } },
  { id: "t3-chat", name: "T3 Chat", preset: "t3-chat", accent: "#db2777",
    light: { background: "#fdf6fa", surface: "#ffffff", orb: ["#ffe1ef", "#ef5d9d", "#c21d64"] },
    dark: { background: "#1a0f16", surface: "#24121d", orb: ["#a2245c", "#5c0a30", "#2b0416"] } },
  { id: "grove", name: "Grove", preset: "grove", accent: "#2f9e6a",
    light: { background: "#f6faf5", surface: "#ffffff", orb: ["#f6f1dc", "#59b98a", "#1e7a52"] },
    dark: { background: "#0d1410", surface: "#121c16", orb: ["#c9b766", "#2f9e6a", "#0f3a26"] } },
  { id: "ocean", name: "Ocean", preset: "ocean", accent: "#2b8fd6",
    light: { background: "#f4f8fc", surface: "#ffffff", orb: ["#e9f4fb", "#6fb2e3", "#2a6fb0"] },
    dark: { background: "#0b131b", surface: "#101b26", orb: ["#5aa9e6", "#1f5f8f", "#0b2236"] } },
  { id: "ember", name: "Ember", preset: "ember", accent: "#e0703a",
    light: { background: "#fdf7f3", surface: "#ffffff", orb: ["#fde3d3", "#e6895a", "#b94f22"] },
    dark: { background: "#17100c", surface: "#211510", orb: ["#f2a061", "#a24b23", "#3a160a"] } },
  { id: "iris", name: "Iris", preset: "iris", accent: "#8b5cf6",
    light: { background: "#f9f7fe", surface: "#ffffff", orb: ["#f4ecff", "#b89af5", "#7a52d6"] },
    dark: { background: "#110e1a", surface: "#181325", orb: ["#a07cf5", "#5133a3", "#1d1238"] } },
  { id: "nord", name: "Nord", preset: "nord", accent: "#88c0d0",
    light: { background: "#eceff4", surface: "#f5f7fa", orb: ["#ffffff", "#c7d6e6", "#81a1c1"] },
    dark: { background: "#2e3440", surface: "#3b4252", orb: ["#88c0d0", "#4c566a", "#242933"] } },
  { id: "high-contrast", name: "Høy kontrast", preset: "high-contrast", accent: "#ffd400",
    light: { background: "#ffffff", surface: "#ffffff", orb: ["#ffffff", "#d4d4d4", "#000000"] },
    dark: { background: "#000000", surface: "#000000", orb: ["#ffd400", "#1a1a1a", "#000000"] } },
];

/** Which built-in card a saved preset belongs to. Papir, Obsidian and Midnatt are all T3 Code variants. */
export function themeCardIdForPreset(preset: ThemePreset | undefined): string {
  if (!preset || preset === "obsidian" || preset === "paper" || preset === "midnight") return "t3-code";
  return BUILT_IN_THEMES.find((theme) => theme.preset === preset)?.id ?? "t3-code";
}

/** The preset to save for a built-in card, given the colour scheme. */
export function presetForCard(card: Pick<ThemeCardDef, "id" | "preset">, mode: ThemeMode): ThemePreset {
  if (card.id === "t3-code") return mode === "light" ? "paper" : "obsidian";
  return card.preset;
}

/** The colour-scheme switch keeps T3 Code's Papir/Obsidian pair in step, as the old page did. */
export function presetForMode(preset: ThemePreset | undefined, mode: ThemeMode): ThemePreset | undefined {
  if (preset === "obsidian" && mode === "light") return "paper";
  if (preset === "paper" && mode === "dark") return "obsidian";
  return preset;
}

/** Mixes two #rrggbb colours; `weight` is the share of `a`. */
export function mixHex(a: string, b: string, weight: number): string {
  const parse = (hex: string) => [1, 3, 5].map((index) => parseInt(normalizeHex(hex).slice(index, index + 2), 16));
  const [x, y] = [parse(a), parse(b)];
  return `#${x.map((channel, index) => Math.round(channel * weight + y[index] * (1 - weight))
    .toString(16).padStart(2, "0")).join("")}`;
}

export function customThemeCard(theme: CustomTheme): ThemeCardDef {
  return {
    id: `custom:${theme.id}`, name: theme.name, preset: "obsidian", accent: theme.accent,
    light: { ...theme.light, orb: [mixHex("#ffffff", theme.light.background, 0.6), mixHex(theme.accent, theme.light.surface, 0.55), theme.accent] },
    dark: { ...theme.dark, orb: [mixHex(theme.accent, "#ffffff", 0.7), mixHex(theme.accent, theme.dark.surface, 0.45), theme.dark.background] },
  };
}

/** A radial "glossy orb" background built from a highlight, body and rim colour. */
export function orbGradient([highlight, body, rim]: readonly [string, string, string]): string {
  return `radial-gradient(circle at 32% 28%, ${highlight} 0%, ${body} 52%, ${rim} 100%)`;
}

/** The shareable JSON for a theme card, in the same shape «Legg til tema» accepts. */
export function themeToJson(card: ThemeCardDef): string {
  return JSON.stringify({
    name: card.name,
    accent: card.accent,
    light: { background: card.light.background, surface: card.light.surface },
    dark: { background: card.dark.background, surface: card.dark.surface },
  }, null, 2);
}

export function slugifyThemeId(name: string): string {
  // æ, ø and å do not decompose under NFKD, so transliterate them first.
  return name.toLowerCase().replace(/æ/g, "ae").replace(/ø/g, "o").replace(/å/g, "a")
    .normalize("NFKD").replace(/[̀-ͯ]/g, "")
    .replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40) || "tema";
}

/** A unique ID for a new custom theme, never colliding with an existing one. */
export function uniqueThemeId(name: string, existing: readonly Pick<CustomTheme, "id">[]): string {
  const base = slugifyThemeId(name);
  const taken = new Set(existing.map(({ id }) => id));
  if (!taken.has(base)) return base;
  for (let index = 2; ; index++) if (!taken.has(`${base}-${index}`)) return `${base}-${index}`;
}

export type ThemeParseResult = { ok: true; theme: CustomTheme } | { ok: false; error: string };

/** Validates pasted theme JSON (from «Kopier tema» or hand-written) into a custom theme. */
export function parseThemeJson(text: string, existing: readonly CustomTheme[] = []): ThemeParseResult {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return { ok: false, error: "Teksten er ikke gyldig JSON." };
  }
  if (!value || typeof value !== "object" || Array.isArray(value)) return { ok: false, error: "Temaet må være et JSON-objekt." };
  const raw = value as Record<string, unknown>;
  const name = typeof raw.name === "string" ? raw.name.trim() : "";
  if (!name) return { ok: false, error: "Temaet mangler et navn («name»)." };
  if (name.length > 40) return { ok: false, error: "Navnet kan ha høyst 40 tegn." };
  if (!isHexColor(raw.accent)) return { ok: false, error: "«accent» må være en heksadesimal farge, for eksempel #2b8fd6." };
  for (const mode of ["light", "dark"] as const) {
    const entry = raw[mode] as Record<string, unknown> | undefined;
    if (!entry || typeof entry !== "object" || !isHexColor(entry.background) || !isHexColor(entry.surface)) {
      return { ok: false, error: `«${mode}» må ha «background» og «surface» som heksadesimale farger.` };
    }
  }
  const theme = readCustomTheme({ ...raw, name, id: uniqueThemeId(name, existing) });
  return theme ? { ok: true, theme } : { ok: false, error: "Temaet kunne ikke leses." };
}

/** CSS custom properties for an active custom theme, for the integration step to apply on <html>. */
export function customThemeProperties(theme: CustomTheme): Record<string, string> {
  return {
    "--bg-light": theme.light.background,
    "--bg-dark": theme.dark.background,
    "--bg": `light-dark(${theme.light.background}, ${theme.dark.background})`,
    "--surface": `light-dark(${theme.light.surface}, ${theme.dark.surface})`,
    "--sidebar": `light-dark(${mixHex(theme.light.background, "#000000", 0.97)}, ${mixHex(theme.dark.background, "#ffffff", 0.97)})`,
    "--custom-accent": theme.accent,
  };
}

/* ------------------------------------------------------------------------------------------------
 * Fonts
 * ---------------------------------------------------------------------------------------------- */

export interface FontOption { label: string; value: string }
/** Values are full font stacks; "" keeps the app default. All pass the cache's font pattern. */
export const UI_FONT_OPTIONS: readonly FontOption[] = [
  { label: "Inter Variable", value: "" },
  { label: "Geist", value: "Geist, Inter, system-ui, sans-serif" },
  { label: "Systemfont", value: "system-ui, -apple-system, 'Segoe UI', sans-serif" },
  { label: "IBM Plex Sans", value: "'IBM Plex Sans', system-ui, sans-serif" },
  { label: "Atkinson Hyperlegible", value: "'Atkinson Hyperlegible', system-ui, sans-serif" },
  { label: "Source Sans 3", value: "'Source Sans 3', system-ui, sans-serif" },
];
export const MONO_FONT_OPTIONS: readonly FontOption[] = [
  { label: "JetBrains Mono", value: "" },
  { label: "Liberation Mono", value: "'Liberation Mono', ui-monospace, monospace" },
  { label: "Geist Mono", value: "'Geist Mono', ui-monospace, monospace" },
  { label: "Fira Code", value: "'Fira Code', ui-monospace, monospace" },
  { label: "IBM Plex Mono", value: "'IBM Plex Mono', ui-monospace, monospace" },
  { label: "Cascadia Code", value: "'Cascadia Code', ui-monospace, monospace" },
  { label: "Systemets monospace", value: "ui-monospace, SFMono-Regular, Menlo, Consolas, monospace" },
];
export const DEFAULT_UI_STACK = "Inter, Geist, system-ui, sans-serif";
export const DEFAULT_MONO_STACK = "'JetBrains Mono', ui-monospace, monospace";

/** The option a saved stack belongs to; anything else is a custom stack typed by the user. */
export function fontOptionFor(options: readonly FontOption[], value: string | undefined): FontOption | "custom" {
  const saved = (value ?? "").trim();
  return options.find((option) => option.value === saved) ?? "custom";
}

/* ------------------------------------------------------------------------------------------------
 * Search metadata
 * ---------------------------------------------------------------------------------------------- */

export interface AppearanceSearchItem {
  /** DOM anchor: the matching row carries `data-setting={label}`. */
  id: string;
  label: string;
  group: "Fargemodus" | "Temaer" | "Grensesnitt" | "Typografi";
  keywords: string;
}

export const APPEARANCE_SEARCH_ITEMS: readonly AppearanceSearchItem[] = [
  { id: "color-scheme", label: "Fargemodus", group: "Fargemodus", keywords: "system lyst mørkt light dark color scheme tema modus" },
  { id: "themes", label: "Temaer", group: "Temaer", keywords: "themes t3 code t3 chat grove ocean ember iris nord høy kontrast preset" },
  { id: "create-theme", label: "Opprett tema", group: "Temaer", keywords: "create theme egendefinert aksent bakgrunn flate" },
  { id: "add-theme", label: "Legg til tema", group: "Temaer", keywords: "add theme import json lim inn" },
  { id: "contrast", label: "Kontrast", group: "Grensesnitt", keywords: "contrast farger kanter borders" },
  { id: "glass-opacity", label: "Glass-gjennomsiktighet", group: "Grensesnitt", keywords: "glass opacity gjennomsiktig menyer dialoger komponist" },
  { id: "chat-width", label: "Chat-bredde", group: "Grensesnitt", keywords: "chat width smal komfortabel bred full meldinger" },
  { id: "html-preview-width", label: "HTML-forhåndsvisningsbredde", group: "Grensesnitt", keywords: "html preview width forhåndsvisning bred" },
  { id: "thread-details", label: "Tråddetaljer", group: "Grensesnitt", keywords: "thread details kort gren pr tokens sjekkpunkter tagger" },
  { id: "sidebar-thread-rows", label: "Sidepanel-trådrader", group: "Grensesnitt", keywords: "sidebar thread rows tilpass merker badges" },
  { id: "effort-display", label: "Visning av tenkeinnsats", group: "Grensesnitt", keywords: "effort display resonnering ord søyler bars" },
  { id: "render-math", label: "Vis matematikk (LaTeX)", group: "Grensesnitt", keywords: "render math latex katex formler" },
  { id: "density", label: "Tetthet", group: "Grensesnitt", keywords: "density kompakt komfortabel avansert" },
  { id: "panel-animations", label: "Panelanimasjoner", group: "Grensesnitt", keywords: "animations bevegelse overganger avansert" },
  { id: "accent-color", label: "Aksentfarge", group: "Grensesnitt", keywords: "accent color farge tilbakestill avansert" },
  { id: "interface-font", label: "Grensesnittfont", group: "Typografi", keywords: "interface font skrift størrelse inter" },
  { id: "monospace-font", label: "Monospace-font", group: "Typografi", keywords: "monospace font kode terminal diff jetbrains" },
  { id: "word-wrap", label: "Linjebryting", group: "Typografi", keywords: "word wrap lange linjer kodeblokker diff" },
  { id: "composer-font", label: "Komponistfont", group: "Typografi", keywords: "composer font skrivefelt meldingsfelt avansert" },
  { id: "timestamp-format", label: "Tidsformat", group: "Typografi", keywords: "timestamp format 12 24 timer klokkeslett avansert" },
];
