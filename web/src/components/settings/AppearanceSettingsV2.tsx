import { useEffect, useId, useRef, useState } from "react";
import type { CSSProperties, KeyboardEvent as ReactKeyboardEvent, ReactNode, RefObject } from "react";
import { Check, ChevronDown, Copy, GripVertical, Monitor, Moon, Package, Paintbrush, Plus, RotateCcw, Sun, Trash2, X } from "lucide-react";
import type { AppSettings, ThemeMode } from "../../../../shared/protocol.ts";
import { APPEARANCE_DEFAULTS, formatTimestamp } from "../../lib/themes.ts";
import { resolvePreferences } from "../../lib/settings-compat.ts";
import type { ExtendedSettings, SettingsPatch } from "../../lib/settings-compat.ts";
import { FileTypeIcon } from "../FileTypeIcon.tsx";
import {
  Disclosure, Highlight, PanelSegments, PanelSwitch, SettingRow, buttonClass, inputClass, outlineButtonClass,
  primaryButtonClass, selectClass,
} from "../SettingsPrimitives.tsx";
import {
  BUILT_IN_THEMES, CONTRAST_RANGE, DEFAULT_MONO_STACK, DEFAULT_THREAD_DETAILS, DEFAULT_SIDEBAR_ROW, DEFAULT_UI_STACK,
  GLASS_RANGE, MONO_FONT_OPTIONS, MONO_FONT_SIZES, SIDEBAR_ROW_ITEMS, UI_FONT_OPTIONS, UI_FONT_SIZES,
  chatWidthPatch, customThemeCard, fontOptionFor, formatPercent, isHexColor, legacyFontSize, moveThreadDetail, normalizeHex,
  orbGradient, orderedThreadDetails, parseThemeJson, presetForCard, presetForMode, readAppearanceExtra, readChatWidth,
  readStoredAppearanceExtra, themeCardIdForPreset, themeToJson, threadDetailsSummary, toggleThreadDetail, uniqueThemeId,
  writeStoredAppearanceExtra,
} from "./appearance-v2-model.ts";
import type {
  AppearanceExtra, ChatWidthV2, CustomTheme, EffortDisplay, FontOption, HtmlPreviewWidth, SidebarRowItemId,
  SidebarRowLayout, SidebarRowPlacement, ThemeCardDef, ThreadDetailId,
} from "./appearance-v2-model.ts";

export {
  APPEARANCE_EXTRA_DEFAULTS, APPEARANCE_EXTRA_KEYS, APPEARANCE_EXTRA_STORAGE_KEY, APPEARANCE_SEARCH_ITEMS, appearanceExtraStyle,
  customThemeProperties, readAppearanceExtra, readStoredAppearanceExtra, writeStoredAppearanceExtra,
} from "./appearance-v2-model.ts";
export type { AppearanceExtra, AppearanceSearchItem, CustomTheme } from "./appearance-v2-model.ts";

export interface AppearanceSettingsV2Props {
  settings: ExtendedSettings;
  busy?: boolean;
  /** Saves fields that `AppSettings` already declares. Resolves to false when the server refused the patch. */
  save: (patch: SettingsPatch) => Promise<boolean>;
  /**
   * The new appearance fields (contrast, glass, thread details …). When left out they are read from the settings
   * object if present, else from device-local storage.
   */
  extra?: Partial<AppearanceExtra> | Record<string, unknown>;
  /** Persists new appearance fields. Without it they are kept in device-local storage. */
  onUpdateExtra?: (patch: Partial<AppearanceExtra>) => void | Promise<unknown>;
}

/* Literal palettes so the colour-scheme cards never inherit the active theme. */
const WIRE = {
  light: { bg: "#f4f5f7", rail: "#e6e9ee", pill: "#d5dae2", line: "#cfd4db", card: "#ffffff", bubble: "#cfe0f0", border: "#d9dde3", send: "#0f766e" },
  dark: { bg: "#1b222b", rail: "#232c37", pill: "#34404d", line: "#3b4652", card: "#1f2731", bubble: "#5f86ab", border: "#33404c", send: "#5eead4" },
} as const;

const MODES = [["system", "System", Monitor], ["light", "Lyst", Sun], ["dark", "Mørkt", Moon]] as const;
const CHAT_WIDTHS: readonly (readonly [ChatWidthV2, string])[] = [["narrow", "Smal"], ["comfortable", "Komfortabel"], ["wide", "Bred"], ["full", "Full"]];
const HTML_WIDTHS: readonly (readonly [HtmlPreviewWidth, string])[] = [["match-chat", "Match chat"], ["wide", "Bred"], ["full", "Full"]];
const EFFORT_DISPLAYS: readonly (readonly [EffortDisplay, string])[] = [["word", "Ord"], ["bars", "Søyler"]];
const TIMESTAMP_FORMATS = [["locale", "Lokalt"], ["12-hour", "12 timer"], ["24-hour", "24 timer"]] as const;
const PLACEMENTS: readonly (readonly [SidebarRowPlacement, string])[] = [["top", "Topp"], ["bottom", "Bunn"], ["off", "Av"]];
const PREVIEW_TIME = Date.UTC(2026, 11, 6, 14, 5);
const controlWidth = "w-40 sm:w-44";

export function AppearanceSettingsV2({ settings, busy = false, save, extra: extraProp, onUpdateExtra }: AppearanceSettingsV2Props) {
  const preferences = resolvePreferences(settings);
  const [stored, setStored] = useState<Partial<AppearanceExtra>>(() => onUpdateExtra ? {} : readStoredAppearanceExtra());
  const [overlay, setOverlay] = useState<Partial<AppearanceExtra>>({});
  const extra = readAppearanceExtra({ ...stored, ...(extraProp ?? settings), ...overlay });
  const mode: ThemeMode = settings.theme === "light" || settings.theme === "dark" ? settings.theme : "system";

  function updateExtra(patch: Partial<AppearanceExtra>) {
    setOverlay((current) => ({ ...current, ...patch }));
    if (onUpdateExtra) void onUpdateExtra(patch);
    else setStored(writeStoredAppearanceExtra(patch));
  }

  return (
    <div className="t3-settings-stack gap-8" data-appearance-v2="">
      <Section title="Fargemodus" id="color-scheme">
        <div className="grid grid-cols-3 gap-2.5" role="radiogroup" aria-label="Fargemodus" data-setting="Fargemodus">
          {MODES.map(([value, label, Icon]) => (
            <button key={value} type="button" role="radio" aria-checked={mode === value} disabled={busy}
              className="group grid gap-2 rounded-xl border border-border bg-surface p-1.5 pb-2.5 text-sm text-muted transition-colors hover:border-border-strong aria-checked:border-accent aria-checked:text-foreground aria-checked:ring-1 aria-checked:ring-accent disabled:opacity-60"
              onClick={() => void save({ theme: value, themePreset: presetForMode(settings.themePreset, value) })}>
              <SchemeWireframe mode={value} />
              <span className="flex items-center justify-center gap-1.5 font-medium">
                <Icon size={13} aria-hidden="true" className="opacity-70" /><Highlight text={label} />
              </span>
            </button>
          ))}
        </div>
      </Section>

      <ThemesSection settings={settings} busy={busy} mode={mode} extra={extra} save={save} updateExtra={updateExtra} />

      <InterfaceSection settings={settings} busy={busy} extra={extra} save={save} updateExtra={updateExtra}
        renderMath={preferences.renderMath} density={preferences.density} />

      <TypographySection settings={settings} busy={busy} extra={extra} save={save} updateExtra={updateExtra} />
    </div>
  );
}

/* ------------------------------------------------------------------------------------------------
 * Layout
 * ---------------------------------------------------------------------------------------------- */

function Section({ title, id, actions, children }: { title: string; id: string; actions?: ReactNode; children: ReactNode }) {
  const headingId = useId();
  return (
    <section aria-labelledby={headingId} data-appearance-section={id} className="grid gap-3">
      <div className="flex min-h-8 flex-wrap items-center justify-between gap-2 px-1">
        <h3 id={headingId} className="text-[0.95rem] font-semibold tracking-tight text-foreground"><Highlight text={title} /></h3>
        {actions && <div className="flex flex-wrap items-center gap-1.5">{actions}</div>}
      </div>
      {children}
    </section>
  );
}

function Card({ children }: { children: ReactNode }) {
  return <div className="grid divide-y divide-border rounded-xl border border-border bg-surface px-4">{children}</div>;
}

function Popover({ open, onClose, label, align = "right", width = "w-80", children, triggerRef }: {
  open: boolean; onClose: () => void; label: string; align?: "left" | "right"; width?: string;
  children: ReactNode; triggerRef: RefObject<HTMLElement | null>;
}) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const onPointer = (event: PointerEvent) => {
      const target = event.target as Node;
      if (!ref.current?.contains(target) && !triggerRef.current?.contains(target)) onClose();
    };
    document.addEventListener("pointerdown", onPointer);
    ref.current?.querySelector<HTMLElement>("[data-autofocus], input, select, textarea, button")?.focus();
    return () => document.removeEventListener("pointerdown", onPointer);
  }, [open, onClose, triggerRef]);
  if (!open) return null;
  return (
    <div ref={ref} role="dialog" aria-label={label} data-escape-scope=""
      className={`absolute top-[calc(100%+0.4rem)] z-40 ${align === "right" ? "right-0" : "left-0"} ${width} max-w-[calc(100vw-3rem)] rounded-xl border border-border bg-surface p-3 text-left text-sm shadow-popover`}
      onKeyDown={(event) => {
        if (event.key !== "Escape") return;
        event.preventDefault();
        event.stopPropagation();
        onClose();
        triggerRef.current?.focus();
      }}>
      {children}
    </div>
  );
}

/* ------------------------------------------------------------------------------------------------
 * Colour scheme
 * ---------------------------------------------------------------------------------------------- */

function SchemeWireframe({ mode }: { mode: ThemeMode }) {
  return (
    <span aria-hidden="true" className="relative block aspect-[254/138] w-full overflow-hidden rounded-lg border border-border">
      {mode === "system" ? (
        <>
          <WireWindow palette={WIRE.light} />
          <span className="absolute inset-0 [clip-path:inset(0_0_0_50%)]"><WireWindow palette={WIRE.dark} /></span>
        </>
      ) : <WireWindow palette={WIRE[mode]} />}
    </span>
  );
}

function WireWindow({ palette: p }: { palette: typeof WIRE.light | typeof WIRE.dark }) {
  const pill = (width: string, background: string, extra: CSSProperties = {}) =>
    <i className="block h-[6%] rounded-full" style={{ width, background, ...extra }} />;
  return (
    <span className="absolute inset-0 flex" style={{ background: p.bg }}>
      <span className="flex w-[23%] flex-col gap-[7%] px-[3%] pt-[8%]" style={{ background: p.rail }}>
        <i className="block h-[7%] rounded-full" style={{ background: p.card, border: `1px solid ${p.border}` }} />
        <span className="mt-[8%] flex flex-col gap-[9%]">{pill("100%", p.pill)}{pill("100%", p.pill)}{pill("100%", p.pill)}</span>
      </span>
      <span className="relative flex-1">
        <i className="absolute right-[30%] top-[10%] block h-[9%] w-[28%] rounded-full" style={{ background: p.bubble }} />
        <span className="absolute left-[6%] top-[28%] flex w-[48%] flex-col gap-[0.35rem]">
          {pill("100%", p.line, { height: "0.28rem" })}{pill("72%", p.line, { height: "0.28rem" })}
        </span>
        <span className="absolute right-[4%] top-[8%] flex h-[46%] w-[24%] flex-col justify-evenly rounded-md px-[6%]"
          style={{ background: p.card, border: `1px solid ${p.border}` }}>
          {["#22c55e", "#14b8a6", "#f59e0b"].map((dot) => (
            <span key={dot} className="flex items-center gap-[12%]">
              <i className="block size-[0.2rem] rounded-full" style={{ background: dot }} />
              <i className="block h-[0.18rem] flex-1 rounded-full" style={{ background: p.line }} />
            </span>
          ))}
        </span>
        <span className="absolute bottom-[9%] left-[4%] right-[4%] flex h-[15%] items-center justify-between rounded-md px-[3%]"
          style={{ background: p.card, border: `1px solid ${p.border}` }}>
          <i className="block h-[0.22rem] w-[30%] rounded-full" style={{ background: p.line }} />
          <i className="block aspect-square h-[62%] rounded-full" style={{ background: p.send }} />
        </span>
      </span>
    </span>
  );
}

/* ------------------------------------------------------------------------------------------------
 * Themes
 * ---------------------------------------------------------------------------------------------- */

function ThemesSection({ settings, busy, mode, extra, save, updateExtra }: {
  settings: ExtendedSettings; busy: boolean; mode: ThemeMode; extra: AppearanceExtra;
  save: AppearanceSettingsV2Props["save"]; updateExtra: (patch: Partial<AppearanceExtra>) => void;
}) {
  const [panel, setPanel] = useState<"create" | "add" | null>(null);
  const createRef = useRef<HTMLButtonElement>(null);
  const addRef = useRef<HTMLButtonElement>(null);
  const activeCustom = extra.customThemes.find(({ id }) => id === extra.customThemeId);
  const selected = activeCustom ? `custom:${activeCustom.id}` : themeCardIdForPreset(settings.themePreset);
  const cards: { card: ThemeCardDef; custom?: CustomTheme }[] = [
    ...BUILT_IN_THEMES.map((card) => ({ card })),
    ...extra.customThemes.map((custom) => ({ card: customThemeCard(custom), custom })),
  ];

  function choose(card: ThemeCardDef, custom?: CustomTheme) {
    if (custom) {
      updateExtra({ customThemeId: custom.id });
      void save({ accentColor: custom.accent });
      return;
    }
    if (activeCustom) updateExtra({ customThemeId: "" });
    void save({ themePreset: presetForCard(card, mode), ...(activeCustom && { accentColor: "" }) });
  }

  function addTheme(theme: CustomTheme) {
    updateExtra({ customThemes: [...extra.customThemes, theme], customThemeId: theme.id });
    void save({ accentColor: theme.accent });
    setPanel(null);
  }

  function removeTheme(theme: CustomTheme) {
    const active = theme.id === extra.customThemeId;
    updateExtra({ customThemes: extra.customThemes.filter(({ id }) => id !== theme.id), ...(active && { customThemeId: "" }) });
    if (active) void save({ accentColor: "" });
  }

  const close = () => setPanel(null);
  return (
    <Section title="Temaer" id="themes" actions={<>
      <span className="relative">
        <button ref={createRef} type="button" className={`${outlineButtonClass} min-h-7 rounded-lg px-2 py-1 text-xs`} aria-expanded={panel === "create"}
          disabled={busy} onClick={() => setPanel(panel === "create" ? null : "create")}>
          <Paintbrush size={13} aria-hidden="true" />Opprett tema
        </button>
        <Popover open={panel === "create"} onClose={close} label="Opprett tema" triggerRef={createRef} width="w-[22rem]">
          <ThemeCreator existing={extra.customThemes} onCreate={addTheme} onCancel={close} />
        </Popover>
      </span>
      <span className="relative">
        <button ref={addRef} type="button" className={`${outlineButtonClass} min-h-7 rounded-lg px-2 py-1 text-xs`} aria-expanded={panel === "add"}
          disabled={busy} onClick={() => setPanel(panel === "add" ? null : "add")}>
          <Plus size={13} aria-hidden="true" />Legg til tema
        </button>
        <Popover open={panel === "add"} onClose={close} label="Legg til tema" triggerRef={addRef} width="w-[22rem]">
          <ThemeImporter existing={extra.customThemes} onAdd={addTheme} onCancel={close} />
        </Popover>
      </span>
    </>}>
      <div className="grid grid-cols-2 gap-2.5 lg:grid-cols-3" data-setting="Temaer">
        {cards.map(({ card, custom }) => (
          <ThemeCard key={card.id} card={card} mode={mode} selected={selected === card.id} disabled={busy}
            onSelect={() => choose(card, custom)} onRemove={custom && (() => removeTheme(custom))} />
        ))}
      </div>
    </Section>
  );
}

function ThemeCard({ card, mode, selected, disabled, onSelect, onRemove }: {
  card: ThemeCardDef; mode: ThemeMode; selected: boolean; disabled: boolean; onSelect: () => void; onRemove?: () => void;
}) {
  const [copied, setCopied] = useState<"" | "ok" | "error">("");
  useEffect(() => {
    if (!copied) return;
    const timer = window.setTimeout(() => setCopied(""), 1600);
    return () => window.clearTimeout(timer);
  }, [copied]);
  async function copy() {
    try {
      await navigator.clipboard.writeText(themeToJson(card));
      setCopied("ok");
    } catch {
      setCopied("error");
    }
  }
  const showLight = selected && mode !== "dark";
  const showDark = selected && mode !== "light";
  return (
    <div className={`relative grid gap-3 rounded-xl border bg-surface px-3 pb-2.5 pt-4 transition-colors ${selected ? "border-accent ring-1 ring-accent" : "border-border hover:border-border-strong"}`}
      data-theme-card={card.id}>
      <button type="button" aria-pressed={selected} disabled={disabled} onClick={onSelect}
        aria-label={`Bruk temaet ${card.name}`} className="absolute inset-0 rounded-xl focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring disabled:cursor-not-allowed" />
      <span className="pointer-events-none flex items-center justify-center gap-5" aria-hidden="true">
        <ThemeOrb stops={card.light.orb} ring={showLight} badge={selected ? "light" : undefined} />
        <ThemeOrb stops={card.dark.orb} ring={showDark} badge={selected ? "dark" : undefined} />
      </span>
      <span className="pointer-events-none flex min-w-0 items-center justify-between gap-2">
        <span className="t3-truncate text-sm font-medium text-foreground"><Highlight text={card.name} /></span>
        <span className="pointer-events-auto relative flex items-center gap-0.5">
          {onRemove && (
            <button type="button" className="t3-icon-button" aria-label={`Slett temaet ${card.name}`} title="Slett tema" disabled={disabled} onClick={onRemove}>
              <Trash2 size={13} aria-hidden="true" />
            </button>
          )}
          <button type="button" className="t3-icon-button" aria-label={`Kopier ${card.name} som JSON`} title="Kopier tema-JSON" onClick={() => void copy()}>
            {copied === "ok" ? <Check size={13} aria-hidden="true" /> : <Copy size={13} aria-hidden="true" />}
          </button>
        </span>
      </span>
      {copied && <span role="status" className="sr-only">{copied === "ok" ? "Tema-JSON er kopiert" : "Kunne ikke kopiere tema-JSON"}</span>}
    </div>
  );
}

function ThemeOrb({ stops, ring, badge, size = 52 }: {
  stops: readonly [string, string, string]; ring?: boolean; badge?: "light" | "dark"; size?: number;
}) {
  const Icon = badge === "light" ? Sun : Moon;
  return (
    <span className={`relative grid shrink-0 place-items-center rounded-full ${ring ? "ring-2 ring-accent ring-offset-[3px] ring-offset-[var(--surface)]" : ""}`}
      style={{ width: size, height: size }}>
      <span className="block size-full rounded-full"
        style={{ background: orbGradient(stops), boxShadow: "inset 0 2px 6px rgb(255 255 255 / 35%), inset 0 -6px 12px rgb(0 0 0 / 28%), 0 6px 14px -6px rgb(0 0 0 / 45%)" }} />
      <span className="absolute left-[22%] top-[14%] h-[22%] w-[34%] rounded-full bg-white/45 blur-[2px]" />
      {badge && (
        <span className="absolute -bottom-1 -right-1 grid size-[1.15rem] place-items-center rounded-full border border-border bg-surface text-foreground">
          <Icon size={10} strokeWidth={2.4} />
        </span>
      )}
    </span>
  );
}

function ColorField({ label, value, onChange }: { label: string; value: string; onChange: (value: string) => void }) {
  const id = useId();
  return (
    <label htmlFor={id} className="flex items-center justify-between gap-2 text-xs text-muted">
      {label}
      <span className="flex items-center gap-1.5">
        <input type="color" aria-label={`${label}, fargevelger`} value={isHexColor(value) ? normalizeHex(value) : "#000000"}
          onChange={(event) => onChange(event.target.value)} className="size-7 cursor-pointer rounded border border-border bg-surface p-0.5" />
        <input id={id} className={`${inputClass} min-h-7 w-[5.5rem] py-1 font-mono text-xs`} value={value} maxLength={7} spellCheck={false}
          aria-invalid={!isHexColor(value) || undefined} onChange={(event) => onChange(event.target.value.trim())} />
      </span>
    </label>
  );
}

function ThemeCreator({ existing, onCreate, onCancel }: {
  existing: readonly CustomTheme[]; onCreate: (theme: CustomTheme) => void; onCancel: () => void;
}) {
  const [name, setName] = useState("");
  const [accent, setAccent] = useState("#2b8fd6");
  const [light, setLight] = useState({ background: "#f4f8fc", surface: "#ffffff" });
  const [dark, setDark] = useState({ background: "#0b131b", surface: "#101b26" });
  const nameId = useId();
  const valid = name.trim().length > 0 && name.trim().length <= 40 &&
    [accent, light.background, light.surface, dark.background, dark.surface].every(isHexColor);
  const draft: CustomTheme | null = valid ? {
    id: uniqueThemeId(name, existing), name: name.trim(), accent: normalizeHex(accent),
    light: { background: normalizeHex(light.background), surface: normalizeHex(light.surface) },
    dark: { background: normalizeHex(dark.background), surface: normalizeHex(dark.surface) },
  } : null;
  const preview = customThemeCard(draft ?? { id: "utkast", name: "Utkast", accent: isHexColor(accent) ? accent : "#2b8fd6",
    light: { background: "#f4f8fc", surface: "#ffffff" }, dark: { background: "#0b131b", surface: "#101b26" } });
  return (
    <form className="grid gap-3" onSubmit={(event) => {
      event.preventDefault();
      if (draft) onCreate(draft);
    }}>
      <div className="flex items-center justify-between">
        <strong className="text-sm font-semibold">Opprett tema</strong>
        <button type="button" className="t3-icon-button" aria-label="Lukk" onClick={onCancel}><X size={14} aria-hidden="true" /></button>
      </div>
      <div className="flex items-center justify-center gap-5 rounded-lg border border-border bg-background py-3" aria-hidden="true">
        <ThemeOrb stops={preview.light.orb} badge="light" size={44} />
        <ThemeOrb stops={preview.dark.orb} badge="dark" size={44} />
      </div>
      <label htmlFor={nameId} className="grid gap-1 text-xs text-muted">
        Navn
        <input id={nameId} data-autofocus="" className={inputClass} value={name} maxLength={40} placeholder="Mitt tema"
          onChange={(event) => setName(event.target.value)} />
      </label>
      <ColorField label="Aksent" value={accent} onChange={setAccent} />
      <fieldset className="grid gap-1.5 rounded-lg border border-border p-2.5">
        <legend className="flex items-center gap-1 px-1 text-xs font-medium"><Sun size={12} aria-hidden="true" />Lyst</legend>
        <ColorField label="Bakgrunn" value={light.background} onChange={(background) => setLight({ ...light, background })} />
        <ColorField label="Flate" value={light.surface} onChange={(surface) => setLight({ ...light, surface })} />
      </fieldset>
      <fieldset className="grid gap-1.5 rounded-lg border border-border p-2.5">
        <legend className="flex items-center gap-1 px-1 text-xs font-medium"><Moon size={12} aria-hidden="true" />Mørkt</legend>
        <ColorField label="Bakgrunn" value={dark.background} onChange={(background) => setDark({ ...dark, background })} />
        <ColorField label="Flate" value={dark.surface} onChange={(surface) => setDark({ ...dark, surface })} />
      </fieldset>
      <div className="flex justify-end gap-2">
        <button type="button" className={buttonClass} onClick={onCancel}>Avbryt</button>
        <button type="submit" className={primaryButtonClass} disabled={!draft}>Lagre tema</button>
      </div>
    </form>
  );
}

function ThemeImporter({ existing, onAdd, onCancel }: {
  existing: readonly CustomTheme[]; onAdd: (theme: CustomTheme) => void; onCancel: () => void;
}) {
  const [text, setText] = useState("");
  const [error, setError] = useState("");
  const id = useId();
  return (
    <form className="grid gap-2.5" onSubmit={(event) => {
      event.preventDefault();
      const result = parseThemeJson(text, existing);
      if (result.ok) onAdd(result.theme);
      else setError(result.error);
    }}>
      <div className="flex items-center justify-between">
        <strong className="text-sm font-semibold">Legg til tema</strong>
        <button type="button" className="t3-icon-button" aria-label="Lukk" onClick={onCancel}><X size={14} aria-hidden="true" /></button>
      </div>
      <label htmlFor={id} className="text-xs text-muted">Lim inn tema-JSON, for eksempel fra «Kopier tema-JSON» på et temakort.</label>
      <textarea id={id} data-autofocus="" rows={8} spellCheck={false} value={text} aria-invalid={!!error || undefined}
        aria-describedby={error ? `${id}-error` : undefined}
        placeholder={'{\n  "name": "Fjord",\n  "accent": "#2b8fd6",\n  "light": { "background": "#f4f8fc", "surface": "#ffffff" },\n  "dark": { "background": "#0b131b", "surface": "#101b26" }\n}'}
        className={`${inputClass} resize-y font-mono text-xs`} onChange={(event) => { setText(event.target.value); setError(""); }} />
      {error && <p id={`${id}-error`} role="alert" className="text-xs text-danger">{error}</p>}
      <div className="flex justify-end gap-2">
        <button type="button" className={buttonClass} onClick={onCancel}>Avbryt</button>
        <button type="submit" className={primaryButtonClass} disabled={!text.trim()}>Legg til</button>
      </div>
    </form>
  );
}

/* ------------------------------------------------------------------------------------------------
 * Interface
 * ---------------------------------------------------------------------------------------------- */

type SectionProps = {
  settings: ExtendedSettings; busy: boolean; extra: AppearanceExtra;
  save: AppearanceSettingsV2Props["save"]; updateExtra: (patch: Partial<AppearanceExtra>) => void;
};

function Select<T extends string | number>({ label, value, options, onChange, disabled, className = controlWidth }: {
  label: string; value: T; options: readonly (readonly [T, string])[]; onChange: (value: T) => void; disabled?: boolean; className?: string;
}) {
  return (
    <select aria-label={label} className={`${selectClass} ${className} bg-surface`} value={String(value)} disabled={disabled}
      onChange={(event) => {
        const match = options.find(([key]) => String(key) === event.target.value);
        if (match) onChange(match[0]);
      }}>
      {options.map(([key, text]) => <option key={String(key)} value={String(key)}>{text}</option>)}
    </select>
  );
}

function SliderControl({ label, value, min, max, step, disabled, onCommit }: {
  label: string; value: number; min: number; max: number; step: number; disabled?: boolean; onCommit: (value: number) => void;
}) {
  const [draft, setDraft] = useState<number | null>(null);
  const shown = draft ?? value;
  useEffect(() => {
    if (draft === null || draft === value) return;
    const timer = window.setTimeout(() => onCommit(draft), 220);
    return () => window.clearTimeout(timer);
  }, [draft, value, onCommit]);
  useEffect(() => { if (draft !== null && draft === value) setDraft(null); }, [draft, value]);
  const fill = ((shown - min) / (max - min)) * 100;
  return (
    <span className="flex items-center gap-3">
      <output className="min-w-[3.25rem] rounded-md bg-raised px-2 py-0.5 text-center font-mono text-xs tabular-nums text-foreground" aria-hidden="true">
        {formatPercent(shown)}
      </output>
      <input type="range" aria-label={label} aria-valuetext={formatPercent(shown)} min={min} max={max} step={step} value={shown} disabled={disabled}
        className="h-1.5 w-36 cursor-pointer appearance-auto accent-[var(--accent)]"
        style={{ background: `linear-gradient(to right, var(--accent) ${fill}%, var(--border-strong) ${fill}%)`, borderRadius: 999 }}
        onChange={(event) => setDraft(Number(event.target.value))} />
    </span>
  );
}

function InterfaceSection({ settings, busy, extra, save, updateExtra, renderMath, density }: SectionProps & {
  renderMath: boolean; density: "compact" | "comfortable";
}) {
  const [advanced, setAdvanced] = useState(false);
  const [popover, setPopover] = useState<"details" | "sidebar" | null>(null);
  const detailsRef = useRef<HTMLButtonElement>(null);
  const sidebarRef = useRef<HTMLButtonElement>(null);
  const advancedId = useId();
  const mathId = useId();
  const chatWidth = readChatWidth(settings, extra);
  const close = () => setPopover(null);

  return (
    <Section title="Grensesnitt" id="interface">
      <Card>
        <SettingRow label="Kontrast" detail="Juster kontrasten i farger og kanter i hele grensesnittet.">
          <SliderControl label="Kontrast" value={extra.contrast} {...CONTRAST_RANGE} disabled={busy}
            onCommit={(contrast) => updateExtra({ contrast })} />
        </SettingRow>
        <SettingRow label="Glass-gjennomsiktighet" detail="Høyere verdier gjør menyer, dialoger og komponisten mer solide.">
          <SliderControl label="Glass-gjennomsiktighet" value={extra.glassOpacity} {...GLASS_RANGE} disabled={busy}
            onCommit={(glassOpacity) => updateExtra({ glassOpacity })} />
        </SettingRow>
        <SettingRow label="Chat-bredde" detail="Hvor brede meldinger og komponisten kan bli på store skjermer.">
          <Select label="Chat-bredde" value={chatWidth} options={CHAT_WIDTHS} disabled={busy} onChange={(width) => {
            const patch = chatWidthPatch(width);
            updateExtra(patch.extra);
            if (patch.settings.chatWidth !== (settings.chatWidth ?? APPEARANCE_DEFAULTS.chatWidth)) void save(patch.settings);
          }} />
        </SettingRow>
        <SettingRow label="HTML-forhåndsvisningsbredde" detail="La HTML-forhåndsvisninger i en chat bli bredere enn meldingene, som forblir sentrert.">
          <Select label="HTML-forhåndsvisningsbredde" value={extra.htmlPreviewWidth} options={HTML_WIDTHS} disabled={busy}
            onChange={(htmlPreviewWidth) => updateExtra({ htmlPreviewWidth })} />
        </SettingRow>
        <SettingRow label="Tråddetaljer" detail="Velg hva tråddetaljkortet viser. Dra en rad for å flytte den, eller bruk Alt+pil opp/ned.">
          <span className="relative">
            <button ref={detailsRef} type="button" aria-haspopup="dialog" aria-expanded={popover === "details"} disabled={busy}
              className={`${selectClass} ${controlWidth} flex items-center justify-between bg-surface text-left`}
              onClick={() => setPopover(popover === "details" ? null : "details")}>
              {threadDetailsSummary(extra.threadDetails)}<ChevronDown size={14} aria-hidden="true" className="text-muted" />
            </button>
            <Popover open={popover === "details"} onClose={close} label="Tråddetaljer" triggerRef={detailsRef} width="w-72">
              <ThreadDetailsEditor value={extra.threadDetails} onChange={(threadDetails) => updateExtra({ threadDetails })} />
            </Popover>
          </span>
        </SettingRow>
        <SettingRow label="Sidepanel-trådrader" detail="Velg hva trådkortene i sidepanelet viser, og hvor.">
          <span className="relative">
            <button ref={sidebarRef} type="button" aria-haspopup="dialog" aria-expanded={popover === "sidebar"} disabled={busy}
              className={`${outlineButtonClass} ${controlWidth} bg-raised`} onClick={() => setPopover(popover === "sidebar" ? null : "sidebar")}>
              Tilpass
            </button>
            <Popover open={popover === "sidebar"} onClose={close} label="Sidepanel-trådrader" triggerRef={sidebarRef} width="w-[21rem]">
              <SidebarRowEditor value={extra.sidebarThreadRow} onChange={(sidebarThreadRow) => updateExtra({ sidebarThreadRow })} />
            </Popover>
          </span>
        </SettingRow>
        <SettingRow label="Visning av tenkeinnsats" detail="Vis tenkeinnsatsen i komponisten som navnet, for eksempel Høy, eller som søyler.">
          <span className="flex items-center gap-2.5">
            <EffortPreview display={extra.effortDisplay} />
            <Select label="Visning av tenkeinnsats" value={extra.effortDisplay} options={EFFORT_DISPLAYS} disabled={busy}
              onChange={(effortDisplay) => updateExtra({ effortDisplay })} />
          </span>
        </SettingRow>
        <SettingRow label="Vis matematikk (LaTeX)" id={mathId}
          detail={<>Sett LaTeX-matematikk som <code className="font-mono">$x^2$</code> eller <code className="font-mono">{"\\[x^2\\]"}</code> i meldinger og Markdown-forhåndsvisninger. Komponisten beholder TeX-kilden redigerbar.</>}>
          <PanelSwitch label="Vis matematikk (LaTeX)" checked={renderMath} disabled={busy} describedBy={mathId}
            onChange={(value) => void save({ renderMath: value })} />
        </SettingRow>
        <div className="grid gap-1 py-2">
          <Disclosure open={advanced} label="Avansert" controls={advancedId} onToggle={() => setAdvanced(!advanced)} />
          <div id={advancedId} hidden={!advanced} className="grid divide-y divide-border">
            <SettingRow label="Tetthet" detail="Kompakt gir mer innhold per skjerm.">
              <PanelSegments label="Tetthet" value={density} disabled={busy}
                options={[["compact", "Kompakt"], ["comfortable", "Komfortabel"]]} onChange={(value) => void save({ density: value })} />
            </SettingRow>
            <SettingRow label="Panelanimasjoner" detail="Animer overganger i dialoger og paneler.">
              <PanelSwitch label="Panelanimasjoner" checked={settings.panelAnimations ?? APPEARANCE_DEFAULTS.panelAnimations} disabled={busy}
                onChange={(panelAnimations) => void save({ panelAnimations })} />
            </SettingRow>
            <AccentRow settings={settings} busy={busy} save={save} />
          </div>
        </div>
      </Card>
    </Section>
  );
}

function AccentRow({ settings, busy, save }: { settings: ExtendedSettings; busy: boolean; save: AppearanceSettingsV2Props["save"] }) {
  const [draft, setDraft] = useState<string | null>(null);
  const current = draft ?? settings.accentColor ?? "";
  const valid = /^#(?:[\da-f]{3}|[\da-f]{6}|[\da-f]{8})$/i.test(current);
  return (
    <SettingRow label="Aksentfarge" detail="Overstyrer temaets aksent for knapper, valg og fokusringer.">
      <input type="color" aria-label="Aksentfarge" className="size-8 cursor-pointer rounded border border-border bg-surface p-0.5"
        value={/^#[\da-f]{6}$/i.test(current) ? current : "#2563eb"} disabled={busy} onChange={(event) => setDraft(event.target.value)} />
      <input className={`${inputClass} w-24 font-mono text-xs`} aria-label="Heksadesimal aksentfarge" placeholder="Tema" maxLength={9}
        value={current} disabled={busy} aria-invalid={(current !== "" && !valid) || undefined} onChange={(event) => setDraft(event.target.value.trim())} />
      <button type="button" className={buttonClass} disabled={busy || draft === null || !valid}
        onClick={() => { if (draft) void save({ accentColor: draft }).then((ok) => { if (ok) setDraft(null); }); }}>Bruk</button>
      <button type="button" className={buttonClass} disabled={busy || !current} title="Tilbakestill til temaets aksent"
        onClick={() => { setDraft(null); void save({ accentColor: "" }); }}>
        <RotateCcw size={13} aria-hidden="true" />Tilbakestill
      </button>
    </SettingRow>
  );
}

function EffortPreview({ display }: { display: EffortDisplay }) {
  return (
    <span aria-hidden="true" className="hidden min-w-[3.5rem] items-center justify-center rounded-md border border-border px-2 py-1 text-xs text-muted sm:inline-flex">
      {display === "word" ? "Høy" : (
        <span className="flex items-end gap-[2px]">
          {[0.4, 0.6, 0.8, 1].map((height, index) => (
            <i key={height} className={`block w-[3px] rounded-sm ${index < 3 ? "bg-accent" : "bg-border-strong"}`} style={{ height: `${height * 12}px` }} />
          ))}
        </span>
      )}
    </span>
  );
}

function ThreadDetailsEditor({ value, onChange }: { value: ThreadDetailId[]; onChange: (value: ThreadDetailId[]) => void }) {
  const [dragging, setDragging] = useState<ThreadDetailId | null>(null);
  const rows = orderedThreadDetails(value);
  function onKeyDown(event: ReactKeyboardEvent, id: ThreadDetailId) {
    if (!event.altKey || (event.key !== "ArrowUp" && event.key !== "ArrowDown")) return;
    event.preventDefault();
    onChange(moveThreadDetail(value, id, event.key === "ArrowUp" ? -1 : 1));
    requestAnimationFrame(() => (event.target as HTMLElement).focus());
  }
  return (
    <div className="grid gap-2">
      <div className="flex items-center justify-between">
        <strong className="text-sm font-semibold">Tråddetaljer</strong>
        <span className="text-xs text-muted">{threadDetailsSummary(value)}</span>
      </div>
      <ul className="grid max-h-80 gap-0.5 overflow-auto" aria-label="Rader i tråddetaljkortet">
        {rows.map(({ id, label, on }) => (
          <li key={id} draggable={on}
            className={`flex items-center gap-2 rounded-md px-1.5 py-1 ${dragging === id ? "bg-selected" : "hover:bg-hover"}`}
            onDragStart={(event) => { setDragging(id); event.dataTransfer.effectAllowed = "move"; }}
            onDragEnd={() => setDragging(null)}
            onDragOver={(event) => {
              if (!dragging || !on || dragging === id) return;
              event.preventDefault();
              onChange(moveThreadDetail(value, dragging, value.indexOf(id) - value.indexOf(dragging)));
            }}>
            <GripVertical size={13} aria-hidden="true" className={on ? "cursor-grab text-muted" : "text-transparent"} />
            <span className={`flex-1 text-sm ${on ? "text-foreground" : "text-muted"}`}>{label}</span>
            <span onKeyDown={(event) => on && onKeyDown(event, id)}>
              <PanelSwitch label={label} checked={on} onChange={(checked) => onChange(toggleThreadDetail(value, id, checked))} />
            </span>
          </li>
        ))}
      </ul>
      <button type="button" className={`${buttonClass} justify-self-start text-xs text-muted`} onClick={() => onChange([...DEFAULT_THREAD_DETAILS])}>
        <RotateCcw size={12} aria-hidden="true" />Tilbakestill
      </button>
    </div>
  );
}

function SidebarRowEditor({ value, onChange }: { value: SidebarRowLayout; onChange: (value: SidebarRowLayout) => void }) {
  const set = (id: SidebarRowItemId, placement: SidebarRowPlacement) => onChange({ ...value, [id]: placement });
  return (
    <div className="grid gap-3">
      <strong className="text-sm font-semibold">Sidepanel-trådrader</strong>
      <SidebarRowPreview value={value} />
      <ul className="grid gap-1" aria-label="Elementer i trådkortet">
        {SIDEBAR_ROW_ITEMS.map(([id, label]) => (
          <li key={id} className="flex items-center justify-between gap-2">
            <span className={`text-sm ${value[id] === "off" ? "text-muted" : "text-foreground"}`}>{label}</span>
            <PanelSegments label={label} value={value[id]} options={PLACEMENTS} onChange={(placement) => set(id, placement)} />
          </li>
        ))}
      </ul>
      <button type="button" className={`${buttonClass} justify-self-start text-xs text-muted`} onClick={() => onChange({ ...DEFAULT_SIDEBAR_ROW })}>
        <RotateCcw size={12} aria-hidden="true" />Tilbakestill
      </button>
    </div>
  );
}

const SIDEBAR_SAMPLES: Record<SidebarRowItemId, ReactNode> = {
  project: <span className="t3-truncate">agentic-code</span>,
  branch: <span className="t3-truncate font-mono">ac/utseende</span>,
  diff: <span className="font-mono"><span className="text-success">+42</span> <span className="text-danger">−7</span></span>,
  elapsed: <span>4 min</span>,
  agent: <span className="grid size-3.5 place-items-center rounded-sm bg-accent text-[0.5rem] font-bold text-on-accent">C</span>,
  pr: <span className="rounded bg-raised px-1 font-mono">#128</span>,
  goal: <span className="rounded bg-selected px-1 text-accent-fg">Mål</span>,
  tags: <span className="rounded bg-raised px-1">ui</span>,
};

function SidebarRowPreview({ value }: { value: SidebarRowLayout }) {
  const items = (placement: SidebarRowPlacement) => SIDEBAR_ROW_ITEMS.filter(([id]) => value[id] === placement)
    .map(([id]) => <span key={id} className="flex min-w-0 items-center">{SIDEBAR_SAMPLES[id]}</span>);
  const top = items("top");
  const bottom = items("bottom");
  return (
    <div aria-label="Forhåndsvisning av trådrad" role="img" className="grid gap-1 rounded-lg border border-border bg-sidebar px-2.5 py-2 text-[0.7rem] text-muted">
      <div className="flex min-w-0 items-center gap-2">
        <span className="t3-truncate flex-1 text-[0.8rem] font-medium text-foreground">Rydd i utseende-innstillinger</span>
        {top}
      </div>
      {bottom.length > 0 && <div className="flex min-w-0 flex-wrap items-center gap-2">{bottom}</div>}
    </div>
  );
}

/* ------------------------------------------------------------------------------------------------
 * Typography
 * ---------------------------------------------------------------------------------------------- */

function fontChoices(options: readonly FontOption[], saved: string | undefined): readonly (readonly [string, string])[] {
  const match = fontOptionFor(options, saved);
  const list = options.map(({ label, value }) => [value, label] as const);
  return match === "custom" ? [...list, [saved ?? "", `Egendefinert (${(saved ?? "").split(",")[0].replace(/['"]/g, "")})`] as const] : list;
}

const SIZE_OPTIONS = (sizes: readonly number[]) => sizes.map((size) => [size, `${size} px`] as const);

function TypographySection({ settings, busy, extra, save, updateExtra }: SectionProps) {
  const [advanced, setAdvanced] = useState(false);
  const advancedId = useId();
  const wrapId = useId();
  const uiStack = settings.fontFamily?.trim() || DEFAULT_UI_STACK;
  const monoStack = settings.monoFontFamily?.trim() || DEFAULT_MONO_STACK;
  const wrap = settings.diffWordWrap ?? false;

  return (
    <Section title="Typografi" id="typography">
      <Card>
        <div className="grid gap-3 py-3">
          <SettingRow label="Grensesnittfont" detail="Alt utenfor kodeblokker og terminalen.">
            <span className="flex flex-wrap justify-end gap-2">
            <Select label="Grensesnittfont" value={settings.fontFamily?.trim() ?? ""} options={fontChoices(UI_FONT_OPTIONS, settings.fontFamily)}
              disabled={busy} onChange={(fontFamily) => void save({ fontFamily })} />
            <Select label="Skriftstørrelse for grensesnittet" value={extra.uiFontSizePx} options={SIZE_OPTIONS(UI_FONT_SIZES)} disabled={busy}
              onChange={(uiFontSizePx) => {
                updateExtra({ uiFontSizePx });
                const fontSize = legacyFontSize(uiFontSizePx);
                if (fontSize !== (settings.fontSize ?? APPEARANCE_DEFAULTS.fontSize)) void save({ fontSize });
              }} />
            </span>
          </SettingRow>
          <InterfacePreview fontFamily={uiStack} fontSize={extra.uiFontSizePx} />
        </div>
        <div className="grid gap-3 py-3">
          <SettingRow label="Monospace-font" detail="Kodeblokker, differ, filforhåndsvisninger og terminalen.">
            <span className="flex flex-wrap justify-end gap-2">
            <Select label="Monospace-font" value={settings.monoFontFamily?.trim() ?? ""} options={fontChoices(MONO_FONT_OPTIONS, settings.monoFontFamily)}
              disabled={busy} onChange={(monoFontFamily) => void save({ monoFontFamily })} />
            <Select label="Skriftstørrelse for monospace" value={extra.monoFontSizePx} options={SIZE_OPTIONS(MONO_FONT_SIZES)} disabled={busy}
              onChange={(monoFontSizePx) => updateExtra({ monoFontSizePx })} />
            </span>
          </SettingRow>
          <CodeDiffPreview fontFamily={monoStack} fontSize={extra.monoFontSizePx} wrap={wrap} />
          <TerminalPreview fontFamily={monoStack} fontSize={extra.monoFontSizePx} wrap={wrap} />
        </div>
        <SettingRow label="Linjebryting" id={wrapId} detail="Bryt lange linjer i kodeblokker, differ og filforhåndsvisninger som standard.">
          <PanelSwitch label="Linjebryting" checked={wrap} disabled={busy} describedBy={wrapId} onChange={(diffWordWrap) => void save({ diffWordWrap })} />
        </SettingRow>
        <div className="grid gap-1 py-2">
          <Disclosure open={advanced} label="Avansert" controls={advancedId} onToggle={() => setAdvanced(!advanced)} />
          <div id={advancedId} hidden={!advanced} className="grid divide-y divide-border">
            <SettingRow label="Komponistfont" detail="Skriften i meldingsfeltet. Standard følger grensesnittfonten.">
              <Select label="Komponistfont" value={settings.composerFontFamily?.trim() ?? ""} disabled={busy}
                options={fontChoices([{ label: "Som grensesnittfont", value: "" }, ...UI_FONT_OPTIONS.slice(1), ...MONO_FONT_OPTIONS.slice(1)], settings.composerFontFamily)}
                onChange={(composerFontFamily) => void save({ composerFontFamily })} />
            </SettingRow>
            <SettingRow label="Tidsformat" detail={`Klokkeslett i tråder og lister, for eksempel ${formatTimestamp(PREVIEW_TIME, settings.timestampFormat)}.`}>
              <Select label="Tidsformat" value={settings.timestampFormat ?? APPEARANCE_DEFAULTS.timestampFormat} options={TIMESTAMP_FORMATS} disabled={busy}
                onChange={(timestampFormat: NonNullable<AppSettings["timestampFormat"]>) => void save({ timestampFormat })} />
            </SettingRow>
          </div>
        </div>
      </Card>
    </Section>
  );
}

function InterfacePreview({ fontFamily, fontSize }: { fontFamily: string; fontSize: number }) {
  const file = (name: string) => (
    <span className="inline-flex items-baseline gap-1 whitespace-nowrap font-medium text-[light-dark(#0e7490,#67e8f9)]">
      <FileTypeIcon name={name} size={Math.round(fontSize * 0.85)} className="self-center" />{name}
    </span>
  );
  return (
    <p aria-label="Forhåndsvisning av grensesnittfont" data-preview="interface"
      className="rounded-lg border border-border bg-background px-3 py-2.5 leading-relaxed text-foreground" style={{ fontFamily, fontSize }}>
      Bruk{" "}
      <span className="inline-flex items-baseline gap-1 whitespace-nowrap font-medium text-[light-dark(#a21caf,#f0abfc)]">
        <Package size={Math.round(fontSize * 0.85)} aria-hidden="true" className="self-center" />frontend-design
      </span>{" "}
      for å fikse den ustabile testen i {file("surface.test.ts")} og justere toppteksten med {file("SettingsPanels.tsx")} før lansering.
    </p>
  );
}

/* Syntax colours that read on both light and dark backgrounds. */
const SYN = {
  keyword: "light-dark(#b4237a,#ff7ab2)",
  fn: "light-dark(#7c3aed,#c4a1ff)",
  type: "light-dark(#7c3aed,#d2a8ff)",
  prop: "light-dark(#b45309,#fdba74)",
  string: "light-dark(#15803d,#86efac)",
  punct: "light-dark(#6b7280,#8b949e)",
  comment: "light-dark(#6b7280,#7d8590)",
} as const;

function Tok({ c, children }: { c: keyof typeof SYN; children: ReactNode }) {
  return <span style={{ color: SYN[c] }}>{children}</span>;
}

function CodeDiffPreview({ fontFamily, fontSize, wrap }: { fontFamily: string; fontSize: number; wrap: boolean }) {
  const lines: { n: number; kind: "ctx" | "del" | "add"; code: ReactNode }[] = [
    { n: 1, kind: "ctx", code: <><Tok c="keyword">export function</Tok> <Tok c="fn">formatUser</Tok><Tok c="punct">(</Tok>user<Tok c="punct">:</Tok> <Tok c="type">User</Tok><Tok c="punct">) {"{"}</Tok></> },
    { n: 2, kind: "del", code: <>  <Tok c="keyword">return</Tok> user<Tok c="punct">.</Tok><Tok c="prop">name</Tok><Tok c="punct">.</Tok><Tok c="fn">toUpperCase</Tok><Tok c="punct">();</Tok></> },
    { n: 2, kind: "add", code: <>  <Tok c="keyword">return</Tok> <Tok c="string">{"`${"}</Tok>user<Tok c="punct">.</Tok><Tok c="prop">name</Tok><Tok c="string">{"} <${"}</Tok>user<Tok c="punct">.</Tok><Tok c="prop">email</Tok><Tok c="string">{"}>`"}</Tok><Tok c="punct">;</Tok> <Tok c="comment">{"// 0O 1lI — tydelige tegn i navn og e-postadresser"}</Tok></> },
    { n: 3, kind: "ctx", code: <Tok c="punct">{"}"}</Tok> },
  ];
  const bg = { ctx: "", del: "bg-[light-dark(#fde8e8,#3b1d22)]", add: "bg-[light-dark(#e3f6ea,#17332a)]" } as const;
  const bar = { ctx: "border-transparent", del: "border-[light-dark(#dc2626,#f87171)] border-dashed", add: "border-[light-dark(#16a34a,#4ade80)]" } as const;
  return (
    <figure aria-label="Forhåndsvisning av kodediff" data-preview="diff" data-wrap={wrap || undefined}
      className="overflow-hidden rounded-lg border border-border bg-background" style={{ fontFamily, fontSize }}>
      <figcaption className="flex items-center justify-between gap-2 border-b border-border px-3 py-2" style={{ fontSize: Math.max(11, fontSize - 1) }}>
        <span className="flex min-w-0 items-center gap-2 text-foreground">
          <FileTypeIcon name="formatUser.ts" size={14} /><span className="t3-truncate">src/formatUser.ts</span>
        </span>
        <span className="shrink-0 tabular-nums"><span className="text-danger">-1</span> <span className="text-success">+1</span></span>
      </figcaption>
      <div className={wrap ? "" : "overflow-x-auto"}>
        <div className={wrap ? "" : "w-max min-w-full"}>
          {lines.map((line, index) => (
            <div key={index} className={`flex border-l-2 ${bar[line.kind]} ${bg[line.kind]} leading-[1.6]`}>
              <span aria-hidden="true" className={`w-9 shrink-0 select-none pr-3 text-right tabular-nums ${line.kind === "del" ? "text-danger" : line.kind === "add" ? "text-success" : "text-faint"}`}>{line.n}</span>
              <code className={`min-w-0 flex-1 pr-3 text-foreground ${wrap ? "whitespace-pre-wrap [overflow-wrap:anywhere]" : "whitespace-pre"}`}>
                <span className="sr-only">{line.kind === "del" ? "Fjernet: " : line.kind === "add" ? "Lagt til: " : ""}</span>{line.code}
              </code>
            </div>
          ))}
        </div>
      </div>
    </figure>
  );
}

const TERM = {
  arrow: "light-dark(#0d9488,#5eead4)", dir: "light-dark(#0369a1,#7dd3fc)", git: "light-dark(#1d4ed8,#93c5fd)",
  branch: "light-dark(#b91c1c,#fca5a5)", dirty: "light-dark(#a16207,#fde047)", vite: "light-dark(#047857,#34d399)",
  link: "light-dark(#0369a1,#7dd3fc)", pass: "light-dark(#047857,#34d399)", warn: "light-dark(#a16207,#fde047)",
  fail: "light-dark(#b91c1c,#f87171)",
} as const;

function TerminalPreview({ fontFamily, fontSize, wrap }: { fontFamily: string; fontSize: number; wrap: boolean }) {
  const t = (key: keyof typeof TERM, text: ReactNode, bold = false) => <span style={{ color: TERM[key], fontWeight: bold ? 700 : undefined }}>{text}</span>;
  const prompt = <>{t("arrow", "→")} {t("dir", "t3code", true)} {t("git", "git:(", true)}{t("branch", "main", true)}{t("git", ")", true)} {t("dirty", "✗")}</>;
  return (
    <pre aria-label="Forhåndsvisning av terminal" data-preview="terminal"
      className={`m-0 rounded-lg border border-border bg-background px-3 py-2.5 leading-[1.55] text-foreground ${wrap ? "whitespace-pre-wrap [overflow-wrap:anywhere]" : "overflow-x-auto whitespace-pre"}`}
      style={{ fontFamily, fontSize }}>
      {prompt} vpr dev{"\n\n"}
      {"  "}{t("vite", "VITE", true)} {t("vite", "v7.1.1")}  ready in <b>1.24s</b>{"\n\n"}
      {"  "}{t("arrow", "→")}  Local:   {t("link", <u>http://127.0.0.1:5173/</u>)}{"\n"}
      {"  "}{t("arrow", "→")}  Network: {t("link", <u>http://192.168.1.24:5173/</u>)}{"\n\n"}
      {"  "}{t("pass", "✓ 85 passed")}   {t("warn", "△ 2 warnings")}   {t("fail", "✗ 0 failed")}{"\n\n"}
      {"  "}<span className="rounded-sm px-1.5 font-bold" style={{ background: "light-dark(#059669,#10b981)", color: "#04130d" }}>READY</span> watching for changes, press <b>q</b> to quit{"\n\n"}
      {prompt} <span className="inline-block h-[1.1em] w-[0.6em] translate-y-[0.2em] border border-current" aria-hidden="true" />
    </pre>
  );
}
