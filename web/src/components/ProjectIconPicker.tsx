import { useId, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from "react";
import { Check, LoaderCircle, Search, WandSparkles } from "lucide-react";
import { firstEmoji, formatProjectIcon, parseProjectIcon } from "../../../shared/project-icon.ts";
import { PROJECT_ICON_CHOICES } from "../lib/project-icon.ts";
import { PROJECT_EMOJI, PROJECT_ICON_COLORS, searchLucideIcons } from "../lib/project-icon-catalog.ts";
import { SiteOrStackIcon } from "./BrandIcons.tsx";
import { actionError, errorClass, ModalFrame, outlineButtonClass, primaryButtonClass } from "./SettingsPrimitives.tsx";
import { ProjectIcon, projectHue } from "./ProjectIcon.tsx";

export type ProjectIconTab = "stack" | "icons" | "emoji" | "monogram";

const TABS: ReadonlyArray<readonly [ProjectIconTab, string]> = [
  ["stack", "Stack"], ["icons", "Ikoner"], ["emoji", "Emoji"], ["monogram", "Monogram"],
];

/** The tab that shows the current value: stack marks, Lucide icons, emoji or the monogram. */
export function tabForIcon(icon: string | null | undefined): ProjectIconTab {
  const value = parseProjectIcon(icon);
  return value.kind === "lucide" ? "icons" : value.kind === "emoji" ? "emoji" : value.kind === "stack" ? "stack" : "monogram";
}

export interface ProjectIconPickerProps {
  name: string;
  icon: string | null;
  color: string | null;
  onChange: (next: { icon: string | null; color: string | null }) => void;
  /** «Automatisk»: looks at the project files; resolves to a stack ID or null. */
  onDetect?: () => Promise<string | null>;
  disabled?: boolean;
}

/**
 * «Velg prosjektikon», as in T3: Stack (svgl.app marks + Automatisk) | Ikoner (searchable Lucide icons, tinted with
 * 18 colour swatches) | Emoji (curated grid + your own) | Monogram. Everything is stored in `project.icon`
 * (`react`, `lucide:rocket`, `emoji:🚀`, `mono`) and `project.color`, so no schema change is needed.
 */
export function ProjectIconPicker({ name, icon, color, onChange, onDetect, disabled = false }: ProjectIconPickerProps) {
  const id = useId();
  const [tab, setTab] = useState<ProjectIconTab>(() => tabForIcon(icon));
  const [query, setQuery] = useState("");
  const [custom, setCustom] = useState("");
  const [detecting, setDetecting] = useState(false);
  const [detected, setDetected] = useState<string | null | undefined>(undefined);
  const tabs = useRef<HTMLDivElement>(null);
  const current = parseProjectIcon(icon);
  const tint = color || `hsl(${projectHue(name)} 62% 52%)`;
  const lucide = useMemo(() => searchLucideIcons(query), [query]);
  const customEmoji = firstEmoji(custom);
  const pick = (next: string | null) => onChange({ icon: next, color });
  const applyCustom = () => { if (customEmoji) { pick(formatProjectIcon({ kind: "emoji", value: customEmoji })); setCustom(""); } };

  function tabKeys(event: ReactKeyboardEvent<HTMLDivElement>) {
    const step = event.key === "ArrowRight" ? 1 : event.key === "ArrowLeft" ? -1 : 0;
    if (!step) return;
    event.preventDefault();
    const at = TABS.findIndex(([key]) => key === tab);
    const next = TABS[(at + step + TABS.length) % TABS.length][0];
    setTab(next);
    requestAnimationFrame(() => tabs.current?.querySelector<HTMLButtonElement>(`[data-tab="${next}"]`)?.focus());
  }

  const swatches = <div className="t3-ip-swatches" role="radiogroup" aria-label="Farge">
    {PROJECT_ICON_COLORS.map(([label, value]) => <button key={value} type="button" role="radio" aria-checked={color === value}
      aria-label={label} title={label} disabled={disabled} className="t3-ip-swatch" style={{ background: value }}
      onClick={() => onChange({ icon, color: value })}>
      {color === value && <Check size={11} strokeWidth={3} aria-hidden="true" />}
    </button>)}
  </div>;

  return <div className="t3-ip" aria-disabled={disabled || undefined}>
    <div ref={tabs} role="tablist" aria-label="Ikontype" className="t3-ip-tabs" onKeyDown={tabKeys}>
      {TABS.map(([key, label]) => <button key={key} type="button" role="tab" data-tab={key} id={`${id}-tab-${key}`}
        aria-selected={tab === key} aria-controls={`${id}-panel`} tabIndex={tab === key ? 0 : -1} onClick={() => setTab(key)}>{label}</button>)}
    </div>
    <div role="tabpanel" id={`${id}-panel`} aria-labelledby={`${id}-tab-${tab}`} className="t3-ip-panel">
      {tab === "stack" && <div role="radiogroup" aria-label="Stack-ikon" className="t3-icon-grid">
        {onDetect && <button type="button" className="t3-icon-choice t3-icon-choice-auto" disabled={disabled || detecting}
          title="Velg ikon ut fra filene i prosjektet"
          onClick={async () => {
            setDetecting(true);
            try { const value = await onDetect(); setDetected(value); pick(value); }
            catch { setDetected(null); }
            finally { setDetecting(false); }
          }}>
          {detecting ? <LoaderCircle size={14} aria-hidden="true" className="motion-safe:animate-spin" /> : <WandSparkles size={14} aria-hidden="true" />} Automatisk
        </button>}
        {PROJECT_ICON_CHOICES.map((choice) => <button key={choice} type="button" role="radio" disabled={disabled}
          aria-checked={current.kind === "stack" && current.name === choice} className="t3-icon-choice text-foreground"
          title={choice} aria-label={choice} onClick={() => pick(choice)}>
          <SiteOrStackIcon name={choice} size={20} />
        </button>)}
        {detected !== undefined && <p role="status" className="t3-ip-note">
          {detected ? `Fant ${detected} i prosjektet.` : "Fant ingen kjent stack – bruker monogram."}</p>}
      </div>}
      {tab === "icons" && <>
        <p className="t3-ip-label">Farge</p>
        {swatches}
        <label className="t3-ip-search">
          <Search size={13} aria-hidden="true" />
          <input type="search" value={query} placeholder="Søk i Lucide-ikoner" aria-label="Søk i Lucide-ikoner" disabled={disabled}
            onChange={(event) => setQuery(event.target.value)} data-escape-scope={query ? "" : undefined}
            onKeyDown={(event) => { if (event.key === "Escape" && query) { event.preventDefault(); event.stopPropagation(); setQuery(""); } }} />
        </label>
        <div role="radiogroup" aria-label="Lucide-ikon" className="t3-ip-grid">
          {lucide.map((choice) => {
            const selected = current.kind === "lucide" && current.name === choice.id;
            return <button key={choice.id} type="button" role="radio" aria-checked={selected} disabled={disabled}
              className="t3-ip-cell" title={choice.label} aria-label={choice.label} style={{ color: tint }}
              onClick={() => pick(formatProjectIcon({ kind: "lucide", name: choice.id }))}>
              <choice.icon size={18} strokeWidth={1.75} aria-hidden="true" />
            </button>;
          })}
          {!lucide.length && <p className="t3-ip-note">Ingen ikoner passer søket.</p>}
        </div>
      </>}
      {tab === "emoji" && <>
        <div role="radiogroup" aria-label="Emoji" className="t3-ip-grid">
          {PROJECT_EMOJI.map((emoji) => <button key={emoji} type="button" role="radio" disabled={disabled}
            aria-checked={current.kind === "emoji" && current.value === emoji} className="t3-ip-cell t3-ip-emoji" aria-label={emoji}
            onClick={() => pick(formatProjectIcon({ kind: "emoji", value: emoji }))}>{emoji}</button>)}
        </div>
        {/* Not a <form>: the picker sits inside the project settings form. */}
        <div className="t3-ip-custom">
          <input value={custom} onChange={(event) => setCustom(event.target.value)} placeholder="Egen emoji, f.eks. 🦉" aria-label="Egen emoji"
            maxLength={24} disabled={disabled}
            onKeyDown={(event) => { if (event.key === "Enter") { event.preventDefault(); applyCustom(); } }} />
          <button type="button" className="t3-ip-use" disabled={disabled || !customEmoji} onClick={applyCustom}>Bruk</button>
        </div>
        {custom && !customEmoji && <p className="t3-ip-note" role="status">Skriv inn én emoji.</p>}
      </>}
      {tab === "monogram" && <>
        <div className="t3-ip-mono">
          <ProjectIcon project={{ name, color, icon: null }} size={40} />
          <div className="grid gap-1">
            <p className="text-sm font-medium">Monogram</p>
            <p className="t3-ip-note">Forbokstavene i prosjektnavnet, i prosjektfargen.</p>
          </div>
          <button type="button" className="t3-ip-use" disabled={disabled} aria-pressed={current.kind === "mono"}
            onClick={() => pick(formatProjectIcon({ kind: "mono" }))}>{current.kind === "mono" ? "I bruk" : "Bruk monogram"}</button>
        </div>
        <p className="t3-ip-label">Farge</p>
        {swatches}
      </>}
    </div>
  </div>;
}

/**
 * T3's «Velg prosjektikon» dialog around the picker: choices stay local until «Lagre ikon», «Avbryt» drops them.
 */
export function ProjectIconDialog({ name, icon, color, onClose, onSave, onDetect }: {
  name: string; icon: string | null; color: string | null; onClose: () => void;
  onSave: (next: { icon: string | null; color: string | null }) => Promise<unknown> | void;
  onDetect?: () => Promise<string | null>;
}) {
  const [draft, setDraft] = useState({ icon, color });
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  return <ModalFrame title="Velg prosjektikon" onClose={onClose} widthClass="max-w-lg">
    <div className="grid gap-4 px-5 py-4 sm:px-6">
      <p className="text-sm text-muted">Velg et stack-ikon, et ikon, en emoji eller et monogram.</p>
      <ProjectIconPicker name={name} icon={draft.icon} color={draft.color} onChange={setDraft} onDetect={onDetect} disabled={saving} />
      {error && <p role="alert" className={errorClass}>{error}</p>}
    </div>
    <div className="flex justify-end gap-2 border-t border-border px-5 py-3 sm:px-6">
      <button type="button" className={outlineButtonClass} onClick={onClose} disabled={saving}>Avbryt</button>
      <button type="button" className={primaryButtonClass} disabled={saving} onClick={async () => {
        setSaving(true);
        setError("");
        try { await onSave(draft); onClose(); }
        catch (failure) { setError(actionError(failure)); }
        finally { setSaving(false); }
      }}>{saving ? "Lagrer…" : "Lagre ikon"}</button>
    </div>
  </ModalFrame>;
}
