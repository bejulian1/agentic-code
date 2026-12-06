/**
 * Pure model for the «Diff og pull requests» settings page: wire fields, defaults, search metadata
 * and diff colour palettes. Kept free of JSX so Node's type stripping can load it in tests.
 */
import type { AppSettings } from "../../../../shared/protocol.ts";

export type DiffLayout = NonNullable<AppSettings["diffLayout"]>;
export type DiffFileState = "collapsed" | "expanded";
export type DiffColorScheme = "red-green" | "blue-orange" | "high-contrast";

/**
 * Settings keys this page reads and writes. `diffLayout`, `diffWordWrap` and `diffHideTestFiles`
 * already exist on AppSettings; the rest are new and optional on the wire, so an older server that
 * drops them leaves the page on the defaults below.
 */
export interface DiffSettingsFields {
  diffLayout: DiffLayout;
  diffIgnoreWhitespace: boolean;
  diffDefaultFileState: DiffFileState;
  diffColorScheme: DiffColorScheme;
  diffWordWrap: boolean;
  diffHideTestFiles: boolean;
  prAutoOpenPanels: boolean;
  prOpenInApp: boolean;
}

/** Keys PR #4 added to AppSettings for this page (diffLayout, diffWordWrap and diffHideTestFiles predate it). */
export const NEW_DIFF_SETTING_KEYS = [
  "diffIgnoreWhitespace", "diffDefaultFileState", "diffColorScheme", "prAutoOpenPanels", "prOpenInApp",
] as const satisfies readonly (keyof DiffSettingsFields)[];

export type DiffSettingsPatch = Partial<DiffSettingsFields>;

/** Defaults match T3 Code: stacked, whitespace hidden, files collapsed, red and green, PRs open in the app. */
export const DIFF_SETTINGS_DEFAULTS: DiffSettingsFields = {
  diffLayout: "stacked",
  diffIgnoreWhitespace: true,
  diffDefaultFileState: "collapsed",
  diffColorScheme: "red-green",
  diffWordWrap: false,
  diffHideTestFiles: false,
  prAutoOpenPanels: false,
  prOpenInApp: true,
};

export const DIFF_LAYOUT_OPTIONS: readonly (readonly [DiffLayout, string])[] = [["stacked", "Samlet"], ["split", "Side om side"]];
export const DIFF_FILE_STATE_OPTIONS: readonly (readonly [DiffFileState, string])[] = [["collapsed", "Sammenklappet"], ["expanded", "Utvidet"]];

export interface DiffPalette {
  id: DiffColorScheme;
  label: string;
  /** Foreground for additions and deletions, as CSS colours that adapt to light and dark themes. */
  addition: string;
  deletion: string;
  /** The two swatch dots, in the order the label names them. */
  swatches: readonly [string, string];
  /** Background mix for changed lines and the stronger mix for changed words, in percent. */
  tint: number;
  strongTint: number;
}

export const DIFF_PALETTES: readonly DiffPalette[] = [
  {
    id: "red-green", label: "Rød og grønn",
    addition: "light-dark(#047857, #34d399)", deletion: "light-dark(#b91c1c, #f87171)",
    swatches: ["light-dark(#dc2626, #f87171)", "light-dark(#059669, #34d399)"], tint: 12, strongTint: 22,
  },
  {
    id: "blue-orange", label: "Blå og oransje",
    addition: "light-dark(#1d4ed8, #60a5fa)", deletion: "light-dark(#c2410c, #fb923c)",
    swatches: ["light-dark(#2563eb, #60a5fa)", "light-dark(#ea580c, #fb923c)"], tint: 13, strongTint: 24,
  },
  {
    id: "high-contrast", label: "Høy kontrast",
    addition: "light-dark(#005a1e, #7dffa0)", deletion: "light-dark(#9b0000, #ff9a9a)",
    swatches: ["light-dark(#b00000, #ff6b6b)", "light-dark(#006b24, #4dff7c)"], tint: 20, strongTint: 36,
  },
];

const oneOf = <T extends string>(values: readonly T[], value: unknown, fallback: T): T =>
  values.includes(value as T) ? value as T : fallback;
const bool = (value: unknown, fallback: boolean) => typeof value === "boolean" ? value : fallback;

/** Every field with its documented default; unknown wire values fall back safely. */
export function resolveDiffSettings(settings: Partial<Record<keyof DiffSettingsFields, unknown>> | null | undefined): DiffSettingsFields {
  const s = settings ?? {};
  const d = DIFF_SETTINGS_DEFAULTS;
  return {
    diffLayout: oneOf(DIFF_LAYOUT_OPTIONS.map(([id]) => id), s.diffLayout, d.diffLayout),
    diffIgnoreWhitespace: bool(s.diffIgnoreWhitespace, d.diffIgnoreWhitespace),
    diffDefaultFileState: oneOf(DIFF_FILE_STATE_OPTIONS.map(([id]) => id), s.diffDefaultFileState, d.diffDefaultFileState),
    diffColorScheme: oneOf(DIFF_PALETTES.map(({ id }) => id), s.diffColorScheme, d.diffColorScheme),
    diffWordWrap: bool(s.diffWordWrap, d.diffWordWrap),
    diffHideTestFiles: bool(s.diffHideTestFiles, d.diffHideTestFiles),
    prAutoOpenPanels: bool(s.prAutoOpenPanels, d.prAutoOpenPanels),
    prOpenInApp: bool(s.prOpenInApp, d.prOpenInApp),
  };
}

export function diffPalette(scheme: unknown): DiffPalette {
  return DIFF_PALETTES.find(({ id }) => id === scheme) ?? DIFF_PALETTES[0];
}

/**
 * CSS custom properties for a diff colour scheme. Spread them on a diff root's `style` (or set them on
 * `document.documentElement`); they override the `--diff-*` tokens in workspace.css, and the
 * `--diff-*-fg` tokens colour change counts such as «+12 −3».
 */
export function diffPaletteTokens(scheme: unknown): Record<`--diff-${string}`, string> {
  const palette = diffPalette(scheme);
  const mix = (color: string, percent: number) => `color-mix(in srgb, ${color} ${percent}%, transparent)`;
  return {
    "--diff-add": mix(palette.addition, palette.tint),
    "--diff-add-strong": mix(palette.addition, palette.strongTint),
    "--diff-del": mix(palette.deletion, palette.tint),
    "--diff-del-strong": mix(palette.deletion, palette.strongTint),
    "--diff-add-fg": palette.addition,
    "--diff-del-fg": palette.deletion,
  };
}

export type DiffsSettingsGroup = "Diff" | "Pull requests";

export interface DiffsSearchItem {
  key: keyof DiffSettingsFields;
  group: DiffsSettingsGroup;
  label: string;
  detail: string;
  control: "select" | "switch" | "palette";
  keywords: string;
}

/** One entry per visible row, in page order, for the settings search and command palette. */
export const DIFFS_SEARCH_ITEMS: readonly DiffsSearchItem[] = [
  { key: "diffLayout", group: "Diff", label: "Diff-oppsett", control: "select",
    detail: "Vis diff samlet eller side om side. Knappen i diff-verktøylinjen endrer også dette.",
    keywords: "diff layout stacked split samlet side om side visning" },
  { key: "diffIgnoreWhitespace", group: "Diff", label: "Skjul blanktegnsendringer", control: "switch",
    detail: "Velg om diff-panelet skal ignorere endringer som kun gjelder mellomrom/innrykk som standard.",
    keywords: "whitespace mellomrom innrykk blanktegn ignorer" },
  { key: "diffDefaultFileState", group: "Diff", label: "Standard filtilstand i diff", control: "select",
    detail: "Start med filer utvidet eller sammenklappet når du åpner diff eller kodefanen i en pull request.",
    keywords: "collapsed expanded sammenklappet utvidet filer" },
  { key: "diffColorScheme", group: "Diff", label: "Diff-farger", control: "palette",
    detail: "Velg farger for tillegg og slettinger, inkludert endringstellere.",
    keywords: "farger colors rød grønn blå oransje høy kontrast fargeblind tillegg slettinger" },
  { key: "diffWordWrap", group: "Diff", label: "Linjebryting i diff", control: "switch",
    detail: "Bryt lange linjer i stedet for å rulle vannrett.",
    keywords: "word wrap linjebryting rulling" },
  { key: "diffHideTestFiles", group: "Diff", label: "Skjul testfiler i diff", control: "switch",
    detail: "Skjul vanlige testfiler fra listen over endringer.",
    keywords: "test spec testfiler skjul" },
  { key: "prAutoOpenPanels", group: "Pull requests", label: "Åpne pull requests og endringspaneler automatisk", control: "switch",
    detail: "Åpne koblede pull requests først. Ellers åpnes Endringer ved redigeringer på minst 3 filer eller 50 linjer.",
    keywords: "pr proaktivt automatisk endringer panel" },
  { key: "prOpenInApp", group: "Pull requests", label: "Åpne pull requests i Agentic Code", control: "switch",
    detail: "Klikk på en pull request-lenke åpner den i Agentic Code. Slå av for å åpne PR-lenker på Git-verten i nettleseren.",
    keywords: "pr lenke github gitlab nettleser git-vert" },
];

/** Drop-in metadata for SETTINGS_SECTIONS when the integrator wires this page in. */
export const DIFFS_SECTION_META = {
  id: "diffs",
  group: "App",
  label: "Diff og pull requests",
  settings: DIFFS_SEARCH_ITEMS.map(({ label }) => label),
  keywords: ["diff pull requests pr kodegjennomgang", ...DIFFS_SEARCH_ITEMS.map(({ keywords }) => keywords)].join(" "),
} as const;

/**
 * Whether a diff file shows its hunks: the user's own choice for that file wins, otherwise «Standard filtilstand
 * i diff» (`diffDefaultFileState`) decides.
 */
export function isDiffFileOpen(path: string, defaultState: DiffFileState, overrides: ReadonlyMap<string, boolean>) {
  return overrides.get(path) ?? defaultState !== "collapsed";
}
