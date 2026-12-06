/**
 * Worktrees settings in T3 Code's layout: Opprettelse, Grener and Opprydding, each a heading above one
 * card of hairline-separated rows. New keys are optional on the wire, so this compiles against the
 * current AppSettings and falls back to documented defaults when an older server leaves them out.
 */
import { useEffect, useId, useState } from "react";
import type { ReactNode } from "react";
import { Minus, Plus } from "lucide-react";
import { slugifyBranch, validateWorktreePrefix, worktreeBranchName } from "../../lib/settings-compat.ts";
import type { ExtendedSettings, SettingsPatch } from "../../lib/settings-compat.ts";
import { Disclosure, Highlight, PanelSwitch, SettingRow, inputClass, selectClass } from "../SettingsPrimitives.tsx";

/* ------------------------------------------------------------------------------------------------
 * Settings contract
 * ---------------------------------------------------------------------------------------------- */

export type WorktreeBranchNaming = "static-prefix" | "template" | "agent";
export type WorktreeKeepLocalChanges = "uncommitted" | "all" | "none";

/** New, optional AppSettings keys. `null` days means the rule is off; 0 days means "at the next cleanup". */
export interface WorktreeSettingsFields {
  worktreeLocation: string;
  worktreeStartFromRemote: boolean;
  worktreeBranchNaming: WorktreeBranchNaming;
  worktreeCleanupDeletedThreads: boolean;
  worktreeCleanupMerged: boolean;
  worktreeCleanupInactiveDays: number | null;
  worktreeCleanupSettledDays: number | null;
  worktreeCleanupUnchanged: boolean;
  worktreeKeepLocalChanges: WorktreeKeepLocalChanges;
}

/** Everything this page reads, including the existing worktreePrefix, branchNamingTemplate and worktreeSetupScript. */
export interface ResolvedWorktreeSettings extends WorktreeSettingsFields {
  worktreePrefix: string;
  branchNamingTemplate: string;
  worktreeSetupScript: string;
}

export type WorktreeSettingsSource = Partial<ExtendedSettings> & Partial<WorktreeSettingsFields>;
export type WorktreeSettingsPatch = SettingsPatch & Partial<WorktreeSettingsFields>;

export const DEFAULT_BRANCH_TEMPLATE = "{prefix}{title}-{id}";
export const WORKTREE_DAY_LIMITS = { min: 0, max: 365 } as const;

export const WORKTREE_SETTINGS_DEFAULTS: ResolvedWorktreeSettings = {
  worktreeLocation: "",
  worktreeStartFromRemote: true,
  worktreeBranchNaming: "static-prefix",
  worktreePrefix: "ac/",
  branchNamingTemplate: "",
  worktreeSetupScript: "",
  worktreeCleanupDeletedThreads: false,
  worktreeCleanupMerged: false,
  worktreeCleanupInactiveDays: null,
  worktreeCleanupSettledDays: null,
  worktreeCleanupUnchanged: false,
  worktreeKeepLocalChanges: "uncommitted",
};

export const BRANCH_NAMING_OPTIONS: readonly (readonly [WorktreeBranchNaming, string, string])[] = [
  ["static-prefix", "Statisk prefiks", "Prefikset etterfulgt av en kortversjon av første melding."],
  ["template", "Egendefinert mal", "Bygg navnet selv med {prefix}, {title} og {id}."],
  ["agent", "Agent-generert", "Agenten foreslår et kort, beskrivende navn etter første melding."],
];

export const KEEP_LOCAL_CHANGES_OPTIONS: readonly (readonly [WorktreeKeepLocalChanges, string, string])[] = [
  ["uncommitted", "Ulagrede endringer", "Beholder endringer og usporede filer. Sletter ignorerte filer, også .env."],
  ["all", "Inkludert uovervåkede", "Beholder også ignorerte filer som .env og byggmapper."],
  ["none", "Ingen", "Sletter arbeidstreet selv om det har lokale endringer. Grenen beholdes."],
];

const oneOf = <T extends string>(values: readonly (readonly [T, ...unknown[]])[], value: unknown, fallback: T): T =>
  values.some(([key]) => key === value) ? value as T : fallback;

/** Whole days within the limits, `null` for off; anything unreadable falls back to off. */
export function normalizeDays(value: unknown, min: number = WORKTREE_DAY_LIMITS.min): number | null {
  if (value === null || value === undefined || value === "") return null;
  const number = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(number)) return null;
  return Math.min(WORKTREE_DAY_LIMITS.max, Math.max(min, Math.round(number)));
}

export function resolveWorktreeSettings(settings: WorktreeSettingsSource | null | undefined): ResolvedWorktreeSettings {
  const s = settings ?? {};
  const d = WORKTREE_SETTINGS_DEFAULTS;
  const bool = (value: unknown, fallback: boolean) => typeof value === "boolean" ? value : fallback;
  const text = (value: unknown, fallback: string) => typeof value === "string" ? value : fallback;
  const template = text(s.branchNamingTemplate, d.branchNamingTemplate);
  return {
    worktreeLocation: text(s.worktreeLocation, d.worktreeLocation),
    worktreeStartFromRemote: bool(s.worktreeStartFromRemote, d.worktreeStartFromRemote),
    // A template saved before this setting existed means the user already chose the template mode.
    worktreeBranchNaming: oneOf(BRANCH_NAMING_OPTIONS, s.worktreeBranchNaming, template.trim() ? "template" : d.worktreeBranchNaming),
    worktreePrefix: text(s.worktreePrefix, d.worktreePrefix),
    branchNamingTemplate: template,
    worktreeSetupScript: text(s.worktreeSetupScript, d.worktreeSetupScript),
    worktreeCleanupDeletedThreads: bool(s.worktreeCleanupDeletedThreads, d.worktreeCleanupDeletedThreads),
    worktreeCleanupMerged: bool(s.worktreeCleanupMerged, d.worktreeCleanupMerged),
    worktreeCleanupInactiveDays: normalizeDays(s.worktreeCleanupInactiveDays, 1),
    worktreeCleanupSettledDays: normalizeDays(s.worktreeCleanupSettledDays, 0),
    worktreeCleanupUnchanged: bool(s.worktreeCleanupUnchanged, d.worktreeCleanupUnchanged),
    worktreeKeepLocalChanges: oneOf(KEEP_LOCAL_CHANGES_OPTIONS, s.worktreeKeepLocalChanges, d.worktreeKeepLocalChanges),
  };
}

/** True when at least one worktree cleanup rule would remove something. */
export function hasWorktreeCleanupRule(settings: ResolvedWorktreeSettings) {
  return settings.worktreeCleanupDeletedThreads || settings.worktreeCleanupMerged || settings.worktreeCleanupUnchanged ||
    settings.worktreeCleanupInactiveDays !== null || settings.worktreeCleanupSettledDays !== null;
}

/** Only absolute paths, home-relative paths (~/…) and Windows drive paths; empty means the default folder. */
export function validateWorktreeLocation(location: string): string | null {
  const value = location.trim();
  if (!value) return null;
  if (value.includes("\0")) return "Mappen kan ikke inneholde nulltegn.";
  if (/^(\/|~(\/|\\|$)|[A-Za-z]:[\\/]|\\\\)/.test(value)) return null;
  return "Bruk en full sti, for eksempel ~/worktrees, /srv/worktrees eller D:\\worktrees.";
}

/** Templates must name each new branch uniquely, so {id} is required; only known tokens are allowed. */
export function validateBranchTemplate(template: string): string | null {
  const value = template.trim();
  if (!value) return null;
  const unknown = [...value.matchAll(/\{([^{}]*)\}/g)].map(([, key]) => key).filter((key) => !["prefix", "title", "id"].includes(key));
  if (unknown.length) return `Ukjent felt: {${unknown[0]}}. Bruk {prefix}, {title} og {id}.`;
  if (!value.includes("{id}")) return "Malen må inneholde {id}, så hver gren får et unikt navn.";
  return null;
}

/** The branch a new worktree thread would get, for the live preview under the prefix and template. */
export function previewWorktreeBranch(settings: Pick<ResolvedWorktreeSettings, "worktreeBranchNaming" | "worktreePrefix" | "branchNamingTemplate">,
  message = "Legg til søk i innstillinger", id = "3f9a") {
  const prefix = validateWorktreePrefix(settings.worktreePrefix.trim()) ? WORKTREE_SETTINGS_DEFAULTS.worktreePrefix : settings.worktreePrefix.trim();
  if (settings.worktreeBranchNaming === "agent") return `${prefix}${slugifyBranch("søk i innstillinger")}`;
  const template = settings.worktreeBranchNaming === "template" && !validateBranchTemplate(settings.branchNamingTemplate)
    ? settings.branchNamingTemplate.trim() : "";
  return worktreeBranchName(prefix, message, id, template);
}

/* ------------------------------------------------------------------------------------------------
 * Shared layout pieces (also used by the Maintenance page)
 * ---------------------------------------------------------------------------------------------- */

/** T3 Code's section: a heading above one card whose rows are separated by hairlines. */
export function SettingsGroup({ title, actions, children, footer }: {
  title: string; actions?: ReactNode; children: ReactNode; footer?: ReactNode;
}) {
  return (
    <section className="grid min-w-0 gap-2.5" data-setting={title}>
      <div className="flex min-h-7 items-center justify-between gap-3 px-1">
        <h3 className="text-[0.95rem] font-semibold tracking-tight"><Highlight text={title} /></h3>
        {actions}
      </div>
      <div className="t3-settings-card gap-0 py-1 [&>*+*]:border-t [&>*+*]:border-[color:var(--t3-line)]">{children}</div>
      {footer}
    </section>
  );
}

/** A toggle row; children (an indented sub-setting) render under it only while it is on. */
export function ToggleRow({ label, detail, checked, disabled, onChange, children, preview }: {
  label: string; detail: ReactNode; checked: boolean; disabled?: boolean; onChange: (value: boolean) => void; children?: ReactNode;
  /** Saved for future backend support («Forhåndsvisning»). */
  preview?: boolean;
}) {
  const id = useId();
  return (
    <div className="min-w-0">
      <SettingRow label={label} detail={detail} id={id} preview={preview}>
        <PanelSwitch label={label} checked={checked} disabled={disabled} describedBy={id} onChange={onChange} />
      </SettingRow>
      {checked && children}
    </div>
  );
}

/** Indented child setting with a guide line, as under "Boring sidebar" in T3 Code. */
export function SubSetting({ children }: { children: ReactNode }) {
  return <div className="mb-2 ml-3 border-l-2 border-[color:var(--t3-line)] pl-3 [&_.t3-setting-row]:py-1.5">{children}</div>;
}

/** Disclosure that sits on its own hairline row inside a card. */
export function AdvancedDisclosure({ label = "Avansert", open, onToggle, controls, summary }: {
  label?: string; open: boolean; onToggle: () => void; controls: string; summary?: ReactNode;
}) {
  return (
    <div className="flex min-w-0 items-center gap-2 py-1">
      <Disclosure open={open} label={label} controls={controls} onToggle={onToggle} />
      {summary && <span className="t3-muted text-xs">{summary}</span>}
    </div>
  );
}

export function daysLabel(days: number) {
  return days === 1 ? "1 dag" : `${days} dager`;
}

/**
 * "Av" + switch while off; a − n + stepper + switch while on. Turning it on restores the last value or the
 * default. The number field commits on blur or Enter so typing "14" does not save "1" first.
 */
export function DaysToggleRow({ label, detail, days, defaultDays, min = 1, disabled, onChange, zeroLabel, preview }: {
  label: string;
  /** Saved for future backend support («Forhåndsvisning»). */
  preview?: boolean;
  detail: ReactNode;
  days: number | null;
  defaultDays: number;
  min?: number;
  disabled?: boolean;
  zeroLabel?: string;
  onChange: (days: number | null) => void;
}) {
  const id = useId();
  const [remembered, setRemembered] = useState(days ?? defaultDays);
  const [draft, setDraft] = useState(String(days ?? defaultDays));
  useEffect(() => {
    if (days !== null) { setRemembered(days); setDraft(String(days)); }
  }, [days]);
  const on = days !== null;
  const commit = (value: unknown) => {
    const next = normalizeDays(value, min) ?? remembered;
    setDraft(String(next));
    if (next !== days) onChange(next);
  };
  const step = (delta: number) => commit((days ?? remembered) + delta);
  return (
    <SettingRow label={label} detail={detail} id={`${id}-detail`} preview={preview}>
      {on ? (
        <span className="inline-flex items-center gap-1" role="group" aria-label={`${label}: antall dager`}>
          <button type="button" className="t3-icon-button" aria-label="Færre dager" disabled={disabled || days <= min}
            onClick={() => step(-1)}><Minus size={13} aria-hidden="true" /></button>
          <input id={`${id}-days`} type="number" inputMode="numeric" min={min} max={WORKTREE_DAY_LIMITS.max} step={1}
            aria-label={`${label}, antall dager`} disabled={disabled}
            className={`${inputClass} t3-number w-16 text-center`} value={draft}
            onChange={(event) => setDraft(event.target.value)}
            onBlur={() => commit(draft)}
            onKeyDown={(event) => { if (event.key === "Enter") { event.preventDefault(); commit(draft); } }} />
          <button type="button" className="t3-icon-button" aria-label="Flere dager" disabled={disabled || days >= WORKTREE_DAY_LIMITS.max}
            onClick={() => step(1)}><Plus size={13} aria-hidden="true" /></button>
          <span className="t3-muted min-w-12 text-xs" aria-live="polite">{days === 0 && zeroLabel ? zeroLabel : days === 1 ? "dag" : "dager"}</span>
        </span>
      ) : <span className="t3-muted text-xs" aria-hidden="true">Av</span>}
      <PanelSwitch label={label} checked={on} disabled={disabled} describedBy={`${id}-detail`}
        onChange={(value) => onChange(value ? remembered : null)} />
    </SettingRow>
  );
}

/** A text field that saves on blur or Enter, with inline validation and a quiet "Lagret". */
export function CommitTextField({ label, detail, value, placeholder, validate, onCommit, disabled, monospace = true }: {
  label: string;
  detail: ReactNode;
  value: string;
  placeholder?: string;
  validate?: (value: string) => string | null;
  onCommit: (value: string) => Promise<unknown>;
  disabled?: boolean;
  monospace?: boolean;
}) {
  const id = useId();
  const [draft, setDraft] = useState(value);
  const [saved, setSaved] = useState(false);
  useEffect(() => setDraft(value), [value]);
  const error = validate?.(draft.trim()) ?? null;
  async function commit() {
    const next = draft.trim();
    if (error || next === value) return;
    setSaved((await onCommit(next)) !== false);
  }
  return (
    <SettingRow label={label} htmlFor={id} detail={detail} id={`${id}-detail`}>
      <input id={id} className={`${inputClass} ${monospace ? "t3-number" : ""}`} value={draft} placeholder={placeholder}
        spellCheck={false} autoComplete="off" disabled={disabled}
        aria-invalid={error ? true : undefined} aria-describedby={error ? `${id}-error` : `${id}-detail`}
        onChange={(event) => { setDraft(event.target.value); setSaved(false); }}
        onBlur={() => void commit()}
        onKeyDown={(event) => { if (event.key === "Enter") { event.preventDefault(); void commit(); } }} />
      {saved && !error && <span role="status" className="t3-save-state">Lagret</span>}
      {error && <span id={`${id}-error`} role="alert" className="t3-field-error">{error}</span>}
    </SettingRow>
  );
}

/* ------------------------------------------------------------------------------------------------
 * Page
 * ---------------------------------------------------------------------------------------------- */

export interface WorktreesSettingsV2Props {
  settings: WorktreeSettingsSource;
  /** Saves a partial patch; resolves false (or rejects) when the save failed. */
  save: (patch: WorktreeSettingsPatch) => Promise<unknown>;
  busy?: boolean;
}

export function WorktreesSettingsV2({ settings: source, save, busy = false }: WorktreesSettingsV2Props) {
  const settings = resolveWorktreeSettings(source);
  const id = useId();
  const [creationAdvanced, setCreationAdvanced] = useState(Boolean(settings.worktreeSetupScript));
  const [cleanupAdvanced, setCleanupAdvanced] = useState(settings.worktreeCleanupSettledDays !== null || settings.worktreeCleanupUnchanged);
  const [script, setScript] = useState(settings.worktreeSetupScript);
  const [scriptSaved, setScriptSaved] = useState(false);
  useEffect(() => setScript(settings.worktreeSetupScript), [settings.worktreeSetupScript]);
  const naming = BRANCH_NAMING_OPTIONS.find(([key]) => key === settings.worktreeBranchNaming)!;
  const keep = KEEP_LOCAL_CHANGES_OPTIONS.find(([key]) => key === settings.worktreeKeepLocalChanges)!;
  const example = previewWorktreeBranch(settings);
  const patch = (value: WorktreeSettingsPatch) => save(value);

  async function commitScript() {
    if (script === settings.worktreeSetupScript) return;
    setScriptSaved((await save({ worktreeSetupScript: script })) !== false);
  }

  return (
    <div className="t3-settings-stack gap-7" data-settings-page="worktrees">
      <SettingsGroup title="Opprettelse">
        <CommitTextField label="Plassering for arbeidstrær" value={settings.worktreeLocation} placeholder="Standard" disabled={busy}
          detail="Mappen der nye arbeidstrær lages, på hvilken som helst disk, for eksempel D:\worktrees eller ~/worktrees. Eksisterende arbeidstrær blir der de er. La feltet stå tomt for å bruke Agentic Codes hjemmemappe."
          validate={validateWorktreeLocation} onCommit={(worktreeLocation) => patch({ worktreeLocation })} />
        <ToggleRow label="Start fra ekstern gren" checked={settings.worktreeStartFromRemote} disabled={busy}
          detail="Bruker siste commit fra basisgrenens sporede eksterne gren, selv om navnet er et annet. Ellers brukes grenen med samme navn på origin. Bruker den lokale grenen hvis den eksterne mangler."
          onChange={(worktreeStartFromRemote) => void patch({ worktreeStartFromRemote })} />
        <AdvancedDisclosure open={creationAdvanced} controls={`${id}-creation`} onToggle={() => setCreationAdvanced((open) => !open)} />
        {creationAdvanced && (
          <div id={`${id}-creation`}>
            <SettingRow label="Oppsettsskript" htmlFor={`${id}-script`} stacked id={`${id}-script-detail`}
              detail={<>Kjøres i hvert nye arbeidstre før agenten starter, for eksempel <code>npm ci</code> eller kopiering av <code>.env</code>. Lagres når feltet mister fokus.</>}>
              <textarea id={`${id}-script`} rows={4} spellCheck={false} disabled={busy} placeholder={"npm ci\ncp ../.env .env"}
                aria-describedby={`${id}-script-detail`} className={`${inputClass} t3-number min-h-24 resize-y`} value={script}
                onChange={(event) => { setScript(event.target.value); setScriptSaved(false); }}
                onBlur={() => void commitScript()} />
              {scriptSaved && <span role="status" className="t3-save-state">Lagret</span>}
            </SettingRow>
          </div>
        )}
      </SettingsGroup>

      <SettingsGroup title="Grener">
        <SettingRow label="Navngivning av arbeidstre-grener" htmlFor={`${id}-naming`} detail="Velg hvordan nye arbeidstre-grener navngis ut fra første melding.">
          <select id={`${id}-naming`} className={selectClass} style={{ width: "auto" }} disabled={busy} value={settings.worktreeBranchNaming}
            onChange={(event) => {
              const worktreeBranchNaming = event.target.value as WorktreeBranchNaming;
              void patch(worktreeBranchNaming === "template" && !settings.branchNamingTemplate.trim()
                ? { worktreeBranchNaming, branchNamingTemplate: DEFAULT_BRANCH_TEMPLATE } : { worktreeBranchNaming });
            }}>
            {BRANCH_NAMING_OPTIONS.map(([key, label]) => <option key={key} value={key}>{label}</option>)}
          </select>
        </SettingRow>
        <CommitTextField label="Grenprefiks" value={settings.worktreePrefix} placeholder="ac/" disabled={busy}
          detail={<>For eksempel gir <code>ac</code> eller <code>ac/</code> grenen <code className="t3-number">{example}</code>. La feltet stå tomt for ingen prefiks.</>}
          validate={validateWorktreePrefix} onCommit={(worktreePrefix) => patch({ worktreePrefix })} />
        {settings.worktreeBranchNaming === "template" && (
          <CommitTextField label="Mal for grennavn" value={settings.branchNamingTemplate} placeholder={DEFAULT_BRANCH_TEMPLATE} disabled={busy}
            detail={<>Felter: <code>{"{prefix}"}</code>, <code>{"{title}"}</code> og <code>{"{id}"}</code>. {naming[2]}</>}
            validate={validateBranchTemplate} onCommit={(branchNamingTemplate) => patch({ branchNamingTemplate })} />
        )}
      </SettingsGroup>

      <SettingsGroup title="Opprydding">
        <ToggleRow label="Slett arbeidstrær ved slettede tråder" checked={settings.worktreeCleanupDeletedThreads} disabled={busy}
          detail="Fjerner ubrukte arbeidstrær når aktive eller arkiverte tråder slettes. Arbeidstrær med lokale endringer beholdes."
          onChange={(worktreeCleanupDeletedThreads) => void patch({ worktreeCleanupDeletedThreads })} />
        <ToggleRow label="Slett flettede arbeidstrær" checked={settings.worktreeCleanupMerged} disabled={busy}
          detail="Fjerner arbeidstrær når pull requesten er flettet og committene finnes i standardgrenen."
          onChange={(worktreeCleanupMerged) => void patch({ worktreeCleanupMerged })} />
        <DaysToggleRow label="Slett inaktive arbeidstrær" days={settings.worktreeCleanupInactiveDays} defaultDays={14} disabled={busy}
          detail="Fjerner arbeidstrær når trådene har vært inaktive så mange dager. Grener og trådhistorikk beholdes."
          onChange={(worktreeCleanupInactiveDays) => void patch({ worktreeCleanupInactiveDays })} />
        <AdvancedDisclosure open={cleanupAdvanced} controls={`${id}-cleanup`} onToggle={() => setCleanupAdvanced((open) => !open)} />
        {cleanupAdvanced && (
          <div id={`${id}-cleanup`} className="grid min-w-0 [&>*+*]:border-t [&>*+*]:border-[color:var(--t3-line)]">
            <DaysToggleRow label="Slett avsluttede arbeidstrær" days={settings.worktreeCleanupSettledDays} defaultDays={7} min={0}
              zeroLabel="neste opprydding" disabled={busy}
              detail="Fjerner arbeidstrær så mange dager etter at tråden er avsluttet. Sett 0 dager for å fjerne dem ved neste opprydding. Grener og trådhistorikk beholdes."
              onChange={(worktreeCleanupSettledDays) => void patch({ worktreeCleanupSettledDays })} />
            <ToggleRow label="Slett uendrede arbeidstrær" checked={settings.worktreeCleanupUnchanged} disabled={busy}
              detail="Fjerner arbeidstrær uten commits utover standardgrenen."
              onChange={(worktreeCleanupUnchanged) => void patch({ worktreeCleanupUnchanged })} />
            <SettingRow label="Behold arbeidstrær med lokale endringer" htmlFor={`${id}-keep`} detail={keep[2]}>
              <select id={`${id}-keep`} className={selectClass} style={{ width: "auto" }} disabled={busy} value={settings.worktreeKeepLocalChanges}
                onChange={(event) => void patch({ worktreeKeepLocalChanges: event.target.value as WorktreeKeepLocalChanges })}>
                {KEEP_LOCAL_CHANGES_OPTIONS.map(([key, label]) => <option key={key} value={key}>{label}</option>)}
              </select>
            </SettingRow>
          </div>
        )}
      </SettingsGroup>
    </div>
  );
}

/* ------------------------------------------------------------------------------------------------
 * Search metadata
 * ---------------------------------------------------------------------------------------------- */

export interface SettingsSearchItem {
  /** Settings section the row lives in. */
  section: "worktrees" | "maintenance" | "labs" | "scheduled-tasks";
  /** Heading of the card above the row. */
  group: string;
  /** Visible row label, exactly as rendered, so search highlighting finds it. */
  label: string;
  keywords?: string;
}

export const WORKTREES_SEARCH_ITEMS: readonly SettingsSearchItem[] = [
  { section: "worktrees", group: "Opprettelse", label: "Plassering for arbeidstrær", keywords: "worktree location mappe sti disk" },
  { section: "worktrees", group: "Opprettelse", label: "Start fra ekstern gren", keywords: "remote origin fetch basisgren" },
  { section: "worktrees", group: "Opprettelse", label: "Oppsettsskript", keywords: "setup script npm install avansert" },
  { section: "worktrees", group: "Grener", label: "Navngivning av arbeidstre-grener", keywords: "branch naming statisk prefiks mal agent" },
  { section: "worktrees", group: "Grener", label: "Grenprefiks", keywords: "branch prefix gren-prefiks" },
  { section: "worktrees", group: "Grener", label: "Mal for grennavn", keywords: "template egendefinert {prefix} {title} {id}" },
  { section: "worktrees", group: "Opprydding", label: "Slett arbeidstrær ved slettede tråder", keywords: "cleanup deleted threads" },
  { section: "worktrees", group: "Opprydding", label: "Slett flettede arbeidstrær", keywords: "merged pull request flettet" },
  { section: "worktrees", group: "Opprydding", label: "Slett inaktive arbeidstrær", keywords: "inactive dager" },
  { section: "worktrees", group: "Opprydding", label: "Slett avsluttede arbeidstrær", keywords: "settled avsluttet ferdigstilt dager avansert" },
  { section: "worktrees", group: "Opprydding", label: "Slett uendrede arbeidstrær", keywords: "unchanged ingen commits avansert" },
  { section: "worktrees", group: "Opprydding", label: "Behold arbeidstrær med lokale endringer", keywords: "keep local changes ulagrede uovervåkede .env" },
];
