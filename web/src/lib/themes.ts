import { THEME_PRESETS, type AppSettings, type ThemePreset } from "../../../shared/protocol.ts";
import { activeCustomTheme } from "./live-appearance.ts";

export const THEME_CACHE_KEY = "agentic-code.appearance";
export const THEME_NAMES: Record<ThemePreset, string> = {
  obsidian: "Obsidian", paper: "Papir", "t3-chat": "T3 Chat", grove: "Skog", ocean: "Hav",
  ember: "Glør", iris: "Iris", midnight: "Midnatt", nord: "Nord", "high-contrast": "Høy kontrast",
};

export const APPEARANCE_DEFAULTS = {
  theme: "system", themePreset: "obsidian", accentColor: "", fontFamily: "", monoFontFamily: "",
  composerFontFamily: "", density: "comfortable", fontSize: "md", chatWidth: "comfortable",
  panelAnimations: true, timestampFormat: "locale",
} as const satisfies Partial<AppSettings>;

const fontPattern = /^[\p{L}\p{N} .,'"_/-]{1,128}$/u;
export function appearanceCache(settings: Partial<AppSettings>) {
  const defaults = APPEARANCE_DEFAULTS;
  const theme = settings.theme === "system" || settings.theme === "light" || settings.theme === "dark" ? settings.theme : defaults.theme;
  const preset = settings.themePreset && THEME_PRESETS.includes(settings.themePreset) ? settings.themePreset : defaults.themePreset;
  const hex = (value: string | undefined) => /^#(?:[\da-f]{3}|[\da-f]{6}|[\da-f]{8})$/i.test(value ?? "");
  // An explicit accent wins; otherwise the active custom theme brings its own.
  const customAccent = activeCustomTheme(settings)?.accent;
  const accent = hex(settings.accentColor) ? settings.accentColor! : hex(customAccent) ? customAccent! : "";
  const properties: Record<string, string> = {};
  const fonts = [["--app-ui-font", settings.fontFamily], ["--app-mono-font", settings.monoFontFamily],
    ["--app-composer-font", settings.composerFontFamily]] as const;
  for (const [key, font] of fonts) if (font && fontPattern.test(font)) properties[key] = font;
  if (accent) {
    properties["--custom-accent"] = accent;
    const hex = accent.length === 4 ? [...accent.slice(1)].map(channel => channel.repeat(2)).join("") : accent.slice(1);
    const rgb = [0, 2, 4].map(index => parseInt(hex.slice(index, index + 2), 16) / 255)
      .map(channel => channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4);
    properties["--custom-on-accent"] = 0.2126 * rgb[0] + 0.7152 * rgb[1] + 0.0722 * rgb[2] > 0.179 ? "#000000" : "#ffffff";
  }
  return {
    attributes: {
      theme, themePreset: preset,
      density: settings.density === "compact" ? "compact" : defaults.density,
      fontSize: settings.fontSize === "sm" || settings.fontSize === "lg" ? settings.fontSize : defaults.fontSize,
      chatWidth: settings.chatWidth === "wide" || settings.chatWidth === "full" ? settings.chatWidth : defaults.chatWidth,
      panelAnimations: String(settings.panelAnimations ?? defaults.panelAnimations),
    }, properties,
  };
}

export function applyAppearance(settings: Partial<AppSettings>, root = document.documentElement) {
  const cache = appearanceCache(settings);
  for (const [key, value] of Object.entries(cache.attributes)) root.dataset[key] = value;
  for (const key of ["--app-ui-font", "--app-mono-font", "--app-composer-font", "--custom-accent", "--custom-on-accent"]) {
    const value = cache.properties[key];
    if (value) root.style.setProperty(key, value);
    else root.style.removeProperty(key);
  }
  try {
    const style = getComputedStyle(root);
    localStorage.setItem(THEME_CACHE_KEY, JSON.stringify({ ...cache, background: style.backgroundColor,
      lightBackground: style.getPropertyValue("--bg-light").trim(), darkBackground: style.getPropertyValue("--bg-dark").trim() }));
  } catch { /* Storage can be unavailable. */ }
}

export function formatTimestamp(time: number, format?: AppSettings["timestampFormat"], date = false) {
  return new Intl.DateTimeFormat("nb-NO", { timeStyle: "short", ...(date && { dateStyle: "medium" }),
    ...(format && format !== "locale" && { hour12: format === "12-hour" }) }).format(time);
}
