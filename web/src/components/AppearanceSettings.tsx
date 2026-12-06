import { useState, type CSSProperties } from "react";
import { Monitor, Moon, Sun } from "lucide-react";
import { THEME_PRESETS, type ThemeMode } from "../../../shared/protocol.ts";
import { APPEARANCE_DEFAULTS, THEME_NAMES } from "../lib/themes.ts";
import { resolvePreferences, type ExtendedSettings, type SettingsPatch } from "../lib/settings-compat.ts";
import { ConfigInput } from "./ProviderSettings.tsx";
import { buttonClass, inputClass, PanelSegments, SettingRow, SettingsCard, SwitchRow } from "./SettingsPrimitives.tsx";

const MODES = [["system", "System", Monitor], ["light", "Lyst", Sun], ["dark", "Mørkt", Moon]] as const;
export function AppearanceSettings({ settings, busy, save }: {
  settings: ExtendedSettings; busy: boolean; save: (patch: SettingsPatch) => Promise<boolean>;
}) {
  const preferences = resolvePreferences(settings);
  const preset = settings.themePreset ?? (settings.theme === "light" ? "paper" : "obsidian");
  const [accent, setAccent] = useState<string | null>(null);
  const currentAccent = accent ?? settings.accentColor ?? "";
  function chooseMode(theme: ThemeMode) {
    const nextPreset = preset === "obsidian" && theme === "light" ? "paper"
      : preset === "paper" && theme === "dark" ? "obsidian" : preset;
    void save({ theme, themePreset: nextPreset });
  }

  return <div className="t3-settings-stack">
    <SettingsCard title="Fargemodus">
      <div className="grid grid-cols-3 gap-2" data-setting="Fargemodus">
        {MODES.map(([mode, label, Icon]) => <button key={mode} type="button" disabled={busy} aria-pressed={settings.theme === mode}
          className="t3-theme-choice" onClick={() => chooseMode(mode)}>
          <ThemeSwatch mode={mode} />
          <span className="flex items-center justify-center gap-1.5"><Icon size={15} aria-hidden="true" />{label}</span>
        </button>)}
      </div>
    </SettingsCard>
    <SettingsCard title="Temabibliotek">
      <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 xl:grid-cols-4" data-setting="Temabibliotek">
        {THEME_PRESETS.map(themePreset => <button key={themePreset} type="button" className="t3-theme-choice" disabled={busy}
          aria-pressed={themePreset === preset} onClick={() => void save({ themePreset, ...(themePreset === "obsidian" ? { theme: "dark" }
            : themePreset === "paper" ? { theme: "light" } : {}) })}>
          <ThemeSwatch mode={themePreset === "paper" ? "light" : themePreset === "obsidian" ? "dark" : settings.theme} preset={themePreset} />
          <span>{THEME_NAMES[themePreset]}</span>
        </button>)}
      </div>
      <SettingRow label="Aksentfarge">
        <input type="color" aria-label="Aksentfarge" className="size-9 cursor-pointer rounded border border-border bg-surface p-0.5"
          value={/^#[0-9a-f]{6}$/i.test(currentAccent) ? currentAccent : "#2563eb"} onChange={event => setAccent(event.target.value)} />
        <input className={`${inputClass} w-28 font-mono`} aria-label="Heksadesimal aksentfarge" placeholder="#2563eb"
          maxLength={9} value={currentAccent} onChange={event => setAccent(event.target.value)} />
        <button className={buttonClass} disabled={busy || accent === null || !/^#(?:[0-9a-f]{3}|[0-9a-f]{6}|[0-9a-f]{8})$/i.test(accent)} onClick={() => {
          if (accent) void save({ accentColor: accent }).then(ok => { if (ok) setAccent(null); });
        }}>Bruk</button>
        <button className={buttonClass} disabled={busy || !currentAccent} onClick={() => {
          setAccent(null);
          void save({ accentColor: "" });
        }}>Tilbakestill</button>
      </SettingRow>
    </SettingsCard>
    <SettingsCard title="Typografi">
      <ConfigInput label="Grensesnittskrift" value={settings.fontFamily ?? ""} placeholder="Inter, system-ui" disabled={busy}
        onSave={fontFamily => save({ fontFamily })} />
      <ConfigInput label="Kodeskrift" value={settings.monoFontFamily ?? ""} placeholder="JetBrains Mono, monospace" disabled={busy}
        onSave={monoFontFamily => save({ monoFontFamily })} />
      <ConfigInput label="Skrift i meldingsfeltet" value={settings.composerFontFamily ?? ""} placeholder="Bruk grensesnittskrift" disabled={busy}
        onSave={composerFontFamily => save({ composerFontFamily })} />
      <div className="grid gap-1 rounded-lg border border-border bg-surface px-4 py-3">
        <p className="text-sm">Forhåndsvisning av grensesnittskrift</p>
        <code className="font-mono text-xs text-muted">const eksempel = 42</code>
      </div>
      <SettingRow label="Tetthet">
        <PanelSegments label="Tetthet" value={preferences.density} disabled={busy}
          options={[["compact", "Kompakt"], ["comfortable", "Komfortabel"]]} onChange={density => void save({ density })} />
      </SettingRow>
      <SettingRow label="Skriftstørrelse">
        <PanelSegments label="Skriftstørrelse" value={preferences.fontSize} disabled={busy}
          options={[["sm", "Liten"], ["md", "Normal"], ["lg", "Stor"]]} onChange={fontSize => void save({ fontSize })} />
      </SettingRow>
    </SettingsCard>
    <SettingsCard title="Grensesnitt">
      <SettingRow label="Chatbredde">
        <PanelSegments label="Chatbredde" value={settings.chatWidth ?? APPEARANCE_DEFAULTS.chatWidth} disabled={busy}
          options={[["comfortable", "Komfortabel"], ["wide", "Bred"], ["full", "Full bredde"]]} onChange={chatWidth => void save({ chatWidth })} />
      </SettingRow>
      <SettingRow label="Tidsstempelformat">
        <PanelSegments label="Tidsstempelformat" value={settings.timestampFormat ?? APPEARANCE_DEFAULTS.timestampFormat} disabled={busy}
          options={[["locale", "Lokalt"], ["12-hour", "12 timer"], ["24-hour", "24 timer"]]} onChange={timestampFormat => void save({ timestampFormat })} />
      </SettingRow>
      <SettingRow label="Komponiststil">
        <PanelSegments label="Komponiststil" value={settings.composerStyle} disabled={busy}
          options={[["compact", "Kompakt"], ["roomy", "Romslig"]]} onChange={composerStyle => void save({ composerStyle })} />
      </SettingRow>
      <SwitchRow label="Panelanimasjoner" detail="Animer overganger i dialoger og paneler." checked={settings.panelAnimations ?? true}
        disabled={busy} onChange={panelAnimations => void save({ panelAnimations })} />
      <SwitchRow label="Vis matematikk (LaTeX)" detail="Vis LaTeX som formler i meldinger." checked={preferences.renderMath}
        disabled={busy} onChange={renderMath => void save({ renderMath })} />
    </SettingsCard>
  </div>;
}

/**
 * Literal palettes for the base light (Papir) and dark (Obsidian) previews. The swatch must not inherit the
 * current theme's variables, or «Lyst» and «Papir» render dark while the app itself is dark.
 */
export const SWATCH_PALETTES = {
  light: {
    "--bg": "#fbfbfc", "--sidebar": "#f1f1f4", "--border": "rgb(9 9 11 / 12%)", "--border-strong": "rgb(9 9 11 / 22%)",
    "--selected": "#dbe6fd", "--accent": "#2563eb", color: "#09090b",
  },
  dark: {
    "--bg": "#09090b", "--sidebar": "#0d0d10", "--border": "rgb(255 255 255 / 10%)", "--border-strong": "rgb(255 255 255 / 18%)",
    "--selected": "rgb(59 130 246 / 22%)", "--accent": "#326bd5", color: "#f4f4f5",
  },
} as const;

function ThemeSwatch({ mode, preset }: { mode: ThemeMode; preset?: string }) {
  // Other presets bring their own variables through `[data-theme-preset]`; the base pair uses literal colours.
  const palette = mode !== "system" && (!preset || preset === "paper" || preset === "obsidian") ? SWATCH_PALETTES[mode] : {};
  return <span className="t3-theme-swatch" data-theme-preset={preset} data-swatch-mode={mode}
    style={{ colorScheme: mode === "system" ? "light dark" : mode, ...palette } as CSSProperties} aria-hidden="true">
    <span className="t3-theme-swatch-rail"><i /><i /><i /></span>
    <span className="t3-theme-swatch-main"><i /><i /><b /></span>
  </span>;
}
