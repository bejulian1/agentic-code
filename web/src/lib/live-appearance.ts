/**
 * Applies the Settings V2 appearance and diff fields to <html> so they take effect live across the app: contrast,
 * glass opacity, UI and monospace font sizes, narrow chat width, HTML preview width, effort display, the active
 * custom theme and the diff colour scheme. Pure apart from the `root` it writes to, so tests can pass a stub.
 */
import type { AppSettings } from "../../../shared/protocol.ts";
import {
  APPEARANCE_EXTRA_DEFAULTS, appearanceExtraStyle, customThemeProperties, readAppearanceExtra, type CustomTheme,
} from "../components/settings/appearance-v2-model.ts";
import { diffPaletteTokens } from "../components/settings/diffs-settings-model.ts";

export interface LiveAppearance {
  /** CSS custom properties to set; anything in `managedProperties` not listed here is removed. */
  properties: Record<string, string>;
  /** `data-*` attributes (camelCase dataset keys); anything in `managedAttributes` not listed is removed. */
  attributes: Record<string, string>;
}

const THEME_PROPERTIES = ["--bg-light", "--bg-dark", "--bg", "--surface", "--sidebar"] as const;
const DIFF_PROPERTIES = ["--diff-add", "--diff-add-strong", "--diff-del", "--diff-del-strong", "--diff-add-fg", "--diff-del-fg"] as const;
export const LIVE_PROPERTIES = [
  "--ui-contrast", "--glass-opacity", "--ui-font-size", "--mono-font-size", ...THEME_PROPERTIES, ...DIFF_PROPERTIES,
] as const;
export const LIVE_ATTRIBUTES = [
  "uiContrast", "glass", "uiFontSize", "monoFontSize", "htmlPreviewWidth", "effortDisplay", "narrowChat", "customTheme", "diffColors",
] as const;

/** The active custom theme, if `customThemeId` names one. */
export function activeCustomTheme(settings: Partial<AppSettings>): CustomTheme | undefined {
  const extra = readAppearanceExtra(settings);
  return extra.customThemes.find(({ id }) => id === extra.customThemeId);
}

export function liveAppearance(settings: Partial<AppSettings>): LiveAppearance {
  const extra = readAppearanceExtra(settings);
  const style = appearanceExtraStyle(extra);
  const theme = activeCustomTheme(settings);
  const properties: Record<string, string> = { ...diffPaletteTokens(settings.diffColorScheme) };
  const attributes: Record<string, string> = {
    htmlPreviewWidth: style.attributes.htmlPreviewWidth,
    effortDisplay: style.attributes.effortDisplay,
    diffColors: settings.diffColorScheme ?? "red-green",
  };
  // Only fields the user changed take over from the theme's own defaults, so an untouched setup looks exactly as before.
  if (extra.contrast !== 100) {
    properties["--ui-contrast"] = style.properties["--ui-contrast"];
    attributes.uiContrast = String(extra.contrast);
  }
  if (extra.glassOpacity !== APPEARANCE_EXTRA_DEFAULTS.glassOpacity) {
    properties["--glass-opacity"] = style.properties["--glass-opacity"];
    attributes.glass = String(extra.glassOpacity);
  }
  if (extra.uiFontSizePx !== APPEARANCE_EXTRA_DEFAULTS.uiFontSizePx) {
    properties["--ui-font-size"] = style.properties["--ui-font-size"];
    attributes.uiFontSize = String(extra.uiFontSizePx);
  }
  if (extra.monoFontSizePx !== APPEARANCE_EXTRA_DEFAULTS.monoFontSizePx) {
    properties["--mono-font-size"] = style.properties["--mono-font-size"];
    attributes.monoFontSize = String(extra.monoFontSizePx);
  }
  if (extra.narrowChat && (settings.chatWidth ?? "comfortable") === "comfortable") attributes.narrowChat = "true";
  if (theme) {
    const themed = customThemeProperties(theme);
    for (const key of THEME_PROPERTIES) properties[key] = themed[key];
    attributes.customTheme = theme.id;
  }
  return { properties, attributes };
}

type Root = Pick<HTMLElement, "dataset"> & { style: Pick<CSSStyleDeclaration, "setProperty" | "removeProperty"> };

export function applyLiveAppearance(settings: Partial<AppSettings>, root: Root = document.documentElement) {
  const { properties, attributes } = liveAppearance(settings);
  for (const key of LIVE_PROPERTIES) {
    const value = properties[key];
    if (value) root.style.setProperty(key, value);
    else root.style.removeProperty(key);
  }
  for (const key of LIVE_ATTRIBUTES) {
    const value = attributes[key];
    if (value) root.dataset[key] = value;
    else delete root.dataset[key];
  }
}

/**
 * Patch for the extra appearance fields as `PATCH /api/settings` stores them. A custom theme is sent with its dark
 * palette as the base scheme plus both palettes, which is the shape the server keeps.
 */
export function appearanceExtraSettingsPatch(patch: Record<string, unknown>): Partial<AppSettings> {
  const result = { ...patch } as Partial<AppSettings> & Record<string, unknown>;
  if (Array.isArray(patch.customThemes)) {
    result.customThemes = (patch.customThemes as CustomTheme[]).map((theme) => ({
      id: theme.id, name: theme.name, accent: theme.accent, scheme: "dark" as const,
      background: theme.dark.background, surface: theme.dark.surface, light: theme.light, dark: theme.dark,
    }));
  }
  return result;
}
