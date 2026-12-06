/**
 * Tråder: T3 Code's Threads settings page in Norwegian. New projects, defaults for new threads, the
 * structured snooze menu builder, usage limits, auto-settle and text generation.
 *
 * The pure rules live in ./threads-settings-model.ts so Node tests can import them; this module
 * re-exports them.
 */
import { useContext, useEffect, useId, useRef, useState } from "react";
import type { FormEvent, KeyboardEvent, ReactNode } from "react";
import { ChevronDown, Gauge, Minus, Plus, RotateCcw, Shield, X } from "lucide-react";
import { REASONING_EFFORTS } from "../../../../shared/protocol.ts";
import type { AgentStatus, Project, ReasoningEffort, WorkspaceMode } from "../../../../shared/protocol.ts";
import { useDefaultPlanMode, writeDefaultPlanMode } from "../../lib/device-prefs.ts";
import { agentDisplayName, PREFERENCE_DEFAULTS, resolvePreferences, textMatches } from "../../lib/settings-compat.ts";
import type { ExtendedSettings } from "../../lib/settings-compat.ts";
import { AgentBrandIcon } from "../BrandIcons.tsx";
import { ConfigInput } from "../ProviderSettings.tsx";
import {
  actionError, buttonClass, Disclosure, Highlight, inputClass, outlineButtonClass, PanelSwitch, selectClass,
  SettingsSearchContext,
  PreviewBadge,
} from "../SettingsPrimitives.tsx";
import type { RenderAgentIcon } from "../SettingsPrimitives.tsx";
import {
  addCatalogTag, DEFAULT_AUTO_SETTLE_DAYS, EFFORT_LABELS, formatSnoozeMenuSummary, IDLE_COMPACTION_MAX_MINUTES, nextSnoozeRule,
  PERMISSION_CHOICES, permissionChoice, permissionChoicePatch, resolveSnoozePreviews, resolveThreadsSettings, SNOOZE_AMOUNT_MAX,
  SNOOZE_KIND_CHOICES, SNOOZE_MAX_RULES, snoozeKindChoice, snoozeRuleLabel, snoozeRulesToPresets, snoozeUnitLabel,
  THREADS_SETTINGS_DEFAULTS, withSnoozeAmount, withSnoozeKind, withSnoozeUnit, WORKSPACE_CHOICES,
} from "./threads-settings-model.ts";
import type {
  SnoozeKindChoice, SnoozeOptionRule, SnoozeUnit, ThreadPermissionChoice, ThreadsSettingsInput, ThreadsSettingsPatch,
} from "./threads-settings-model.ts";

export * from "./threads-settings-model.ts";

export interface ThreadsSettingsV2Props {
  settings: ExtendedSettings | ThreadsSettingsInput;
  agents: readonly AgentStatus[];
  projects?: readonly Project[];
  /** True while another settings save runs; single-shot controls disable themselves meanwhile. */
  busy?: boolean;
  /** Saves a partial settings patch and resolves false when it failed (SettingsModal's `save`). */
  save: (patch: ThreadsSettingsPatch) => Promise<boolean>;
  renderAgentIcon?: RenderAgentIcon;
  /** «Gjelder for» a single project opens that project's own settings, where its overrides live. */
  onOpenProjectSettings?: (projectId: string) => void;
}

const pillClass = "inline-flex h-8 max-w-full items-center gap-1.5 rounded-md border border-control-border/60 bg-raised/40 px-2.5 text-sm text-foreground hover:bg-raised disabled:cursor-not-allowed disabled:opacity-60";
const smallSelectClass = `${selectClass} t3-compact-select`;

export function ThreadsSettingsV2({
  settings, agents, projects = [], busy = false, save, renderAgentIcon, onOpenProjectSettings,
}: ThreadsSettingsV2Props) {
  const id = useId();
  const s = settings as ThreadsSettingsInput;
  const preferences = resolvePreferences(settings as ExtendedSettings);
  const threads = resolveThreadsSettings(s);
  const planMode = useDefaultPlanMode();
  const [scope, setScope] = useState("");
  const [advanced, setAdvanced] = useState(false);
  const [localError, setLocalError] = useState("");
  const query = useContext(SettingsSearchContext);
  const icon: RenderAgentIcon = renderAgentIcon ?? ((brand, size) => <AgentBrandIcon brand={brand} size={size} />);
  const scopedProject = projects.find((project) => project.id === scope);

  const [autoSettleDays, commitAutoSettleDays] = useDraft(s.sidebarAutoSettleDays ?? 0,
    (sidebarAutoSettleDays) => save({ sidebarAutoSettleDays }));
  const [idleMinutes, commitIdleMinutes] = useDraft(s.idleCompactionMinutes ?? 0,
    (idleCompactionMinutes) => save({ idleCompactionMinutes }));

  const permission = permissionChoice(preferences.defaultPermissionMode, planMode);
  async function choosePermission(choice: ThreadPermissionChoice) {
    const next = permissionChoicePatch(choice, preferences.defaultPermissionMode);
    setLocalError("");
    try { writeDefaultPlanMode(next.planMode); } catch (failure) { setLocalError(actionError(failure)); return; }
    if (next.mode !== preferences.defaultPermissionMode) await save({ defaultPermissionMode: next.mode });
  }

  const defaultAgentId = s.defaultAgentId ?? "";
  const advancedOpen = advanced || ["Instruksjoner for trådtitler", "Inaktiv komprimering (minutter)", "Merkelapp-katalog"]
    .some((label) => textMatches(label, query));

  return (
    <div className="t3-settings-stack" data-threads-settings="v2">
      <div className="flex flex-wrap items-center gap-2 px-1 text-sm text-muted" data-setting="Gjelder for">
        <label htmlFor={`${id}-scope`}><Highlight text="Gjelder for" /></label>
        <span className="relative inline-flex">
          <select id={`${id}-scope`} className={`${smallSelectClass} font-medium text-foreground`} value={scope}
            onChange={(event) => setScope(event.target.value)}>
            <option value="">Alle prosjekter</option>
            {projects.map((project) => <option key={project.id} value={project.id}>{project.name}</option>)}
          </select>
        </span>
      </div>
      {scopedProject && (
        <p role="status" className="t3-notice flex flex-wrap items-center gap-2 text-sm">
          <span className="min-w-0 flex-1">Innstillingene under gjelder alle prosjekter. {scopedProject.name} kan overstyre modell,
            tillatelser og arbeidsområde i sine egne prosjektinnstillinger.</span>
          {onOpenProjectSettings && (
            <button type="button" className={outlineButtonClass} onClick={() => onOpenProjectSettings(scopedProject.id)}>
              Åpne prosjektinnstillinger
            </button>
          )}
        </p>
      )}
      {localError && <p role="alert" className="text-danger">{localError}</p>}

      <Section title="Nye prosjekter">
        <Row label="Legg til prosjekt starter i" htmlFor={`${id}-base`} preview
          detail="La stå tomt for å bruke «~/» når prosjektvelgeren åpnes.">
          <TextField id={`${id}-base`} value={threads.addProjectBaseDirectory} placeholder="~/" disabled={busy} mono
            onSave={(addProjectBaseDirectory) => save({ addProjectBaseDirectory })} />
        </Row>
        <SwitchLine label="Klon inn i vertsmapper" checked={threads.cloneIntoHostFolders} disabled={busy} preview
          detail="Kloner legges i github.com/eier/repo under mappen over, som ghq."
          onChange={(cloneIntoHostFolders) => void save({ cloneIntoHostFolders })} />
      </Section>

      <Section title="Nye tråder">
        <Row label="Modell" detail="Standardmodell for nye tråder. Prosjekter kan overstyre den."
          reset={threads.defaultModelId !== null || preferences.defaultReasoningEffort !== PREFERENCE_DEFAULTS.defaultReasoningEffort
            ? () => void save({ defaultModelId: null, defaultReasoningEffort: PREFERENCE_DEFAULTS.defaultReasoningEffort }) : undefined}
          busy={busy}>
          <ModelPicker label="Modell" settings={settings} agents={agents} icon={icon} disabled={busy}
            agentId={defaultAgentId || null} modelId={threads.defaultModelId} effort={preferences.defaultReasoningEffort}
            onModel={(agentId, modelId) => void save({ ...(agentId && { defaultAgentId: agentId }), defaultModelId: modelId })}
            onEffort={(defaultReasoningEffort) => void save({ defaultReasoningEffort })} />
        </Row>
        <Row label="Reservemodell" detail="Brukes for nye tråder når standardmodellens leverandør er tom for kvote."
          reset={s.fallbackAgentId ? () => void save({
            fallbackAgentId: null, fallbackModelId: null, fallbackReasoningEffort: THREADS_SETTINGS_DEFAULTS.fallbackReasoningEffort,
          }) : undefined} busy={busy}>
          <ModelPicker label="Reservemodell" settings={settings} agents={agents} icon={icon} disabled={busy} noneLabel="Ingen"
            excludeAgentId={defaultAgentId}
            agentId={s.fallbackAgentId ?? null} modelId={threads.fallbackModelId} effort={threads.fallbackReasoningEffort}
            onModel={(fallbackAgentId, fallbackModelId) => void save({ fallbackAgentId, fallbackModelId })}
            onEffort={(fallbackReasoningEffort) => void save({ fallbackReasoningEffort })} />
        </Row>
        <Row label="Tillatelser" htmlFor={`${id}-permissions`} detail="Standardtillatelser for nye tråder. Prosjekter kan overstyre dem."
          reset={permission !== PREFERENCE_DEFAULTS.defaultPermissionMode
            ? () => void choosePermission(PREFERENCE_DEFAULTS.defaultPermissionMode) : undefined} busy={busy}>
          <span className="relative inline-flex w-[min(12rem,100%)] items-center">
            <Shield size={14} aria-hidden="true" className="pointer-events-none absolute start-2.5 text-muted" />
            <select id={`${id}-permissions`} className={`${selectClass} ps-8`} value={permission} disabled={busy}
              onChange={(event) => void choosePermission(event.target.value as ThreadPermissionChoice)}>
              {PERMISSION_CHOICES.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
            </select>
          </span>
        </Row>
        <Row label="Arbeidsområde" htmlFor={`${id}-workspace`}
          detail="Hvor nye tråder starter. Prosjekter kan overstyre det i prosjektinnstillingene."
          reset={threads.defaultWorkspaceMode !== THREADS_SETTINGS_DEFAULTS.defaultWorkspaceMode
            ? () => void save({ defaultWorkspaceMode: THREADS_SETTINGS_DEFAULTS.defaultWorkspaceMode }) : undefined} busy={busy}>
          <select id={`${id}-workspace`} className={`${selectClass} w-[min(12rem,100%)]`} value={threads.defaultWorkspaceMode}
            disabled={busy} onChange={(event) => void save({ defaultWorkspaceMode: event.target.value as WorkspaceMode })}>
            {WORKSPACE_CHOICES.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
          </select>
        </Row>
      </Section>

      <Section title="Slumre">
        <SnoozeBuilder rules={threads.snoozeOptions} save={save} />
      </Section>

      <Section title="Bruksgrenser">
        <SwitchLine label="Fortsett etter bruksgrenser" checked={threads.resumeAfterUsageLimits} disabled={busy} preview
          detail="Gjenoppta tråder automatisk når bruksgrensene tilbakestilles. Du kan avbryte automatisk gjenopptak i hver tråd."
          onChange={(resumeAfterUsageLimits) => void save({ resumeAfterUsageLimits })} />
        <SwitchLine label="Slumre til grenser tilbakestilles" checked={threads.snoozeUntilUsageReset} disabled={busy} preview
          detail="Slumre tråder til bruksgrensene tilbakestilles. Slå på automatisk gjenopptak for å fortsette agenten etterpå."
          onChange={(snoozeUntilUsageReset) => void save({ snoozeUntilUsageReset })} />
      </Section>

      <Section title="Automatisk avslutning">
        <SwitchLine label="Avslutt flettede tråder automatisk" checked={preferences.autoSettleOnMerge} disabled={busy}
          detail="Avslutter en tråd når pull-forespørselen flettes. Lukkede pull-forespørsler avsluttes fortsatt automatisk."
          reset={preferences.autoSettleOnMerge !== PREFERENCE_DEFAULTS.autoSettleOnMerge
            ? () => void save({ autoSettleOnMerge: PREFERENCE_DEFAULTS.autoSettleOnMerge }) : undefined}
          onChange={(autoSettleOnMerge) => void save({ autoSettleOnMerge })} />
        <SwitchLine label="Avslutt inaktive tråder automatisk" checked={autoSettleDays > 0}
          detail={autoSettleDays > 0
            ? `Tråder i sidepanelet uten aktivitet på ${autoSettleDays} ${autoSettleDays === 1 ? "dag" : "dager"} avsluttes automatisk.`
            : "Tråder i sidepanelet uten aktivitet så lenge avsluttes automatisk."}
          reset={autoSettleDays !== 0 ? () => commitAutoSettleDays(0) : undefined}
          onChange={(enabled) => commitAutoSettleDays(enabled ? DEFAULT_AUTO_SETTLE_DAYS : 0)}>
          {autoSettleDays > 0 && (
            <Stepper label="Dager uten aktivitet" value={autoSettleDays} min={1} max={3650} suffix={autoSettleDays === 1 ? "dag" : "dager"}
              onChange={commitAutoSettleDays} />
          )}
        </SwitchLine>
      </Section>

      <Section title="Tekstgenerering">
        <Row label="Modell for tekstgenerering"
          detail="For trådtitler og annen generert tekst. Kildekontroll har sin egen innstilling. Tekstgeneratorer fra Leverandører vises også her."
          reset={threads.textGenerationAgentId ? () => void save({
            textGenerationAgentId: null, textGenerationModelId: null,
            textGenerationReasoningEffort: THREADS_SETTINGS_DEFAULTS.textGenerationReasoningEffort,
          }) : undefined} busy={busy}>
          <ModelPicker label="Modell for tekstgenerering" settings={settings} agents={agents} icon={icon} disabled={busy}
            noneLabel="Samme som standardmodellen"
            agentId={threads.textGenerationAgentId} modelId={threads.textGenerationModelId} effort={threads.textGenerationReasoningEffort}
            onModel={(textGenerationAgentId, textGenerationModelId) => void save({ textGenerationAgentId, textGenerationModelId })}
            onEffort={(textGenerationReasoningEffort) => void save({ textGenerationReasoningEffort })} />
        </Row>
        <div className="t3-setting-row" data-stacked>
          <Disclosure open={advancedOpen} label="Avansert" controls={`${id}-advanced`} onToggle={() => setAdvanced(!advanced)} />
          <div id={`${id}-advanced`} hidden={!advancedOpen} className="grid gap-1 ps-2">
            <ConfigInput label="Instruksjoner for trådtitler" value={s.threadTitleInstructions ?? ""} disabled={busy}
              detail="Bruk {title} for den foreslåtte tittelen og {project} for prosjektnavnet." placeholder="{project} · {title}"
              onSave={(threadTitleInstructions) => save({ threadTitleInstructions })} />
            <Row label="Inaktiv komprimering (minutter)" htmlFor={`${id}-idle`}
              detail="Minutter uten aktivitet før eldre samtalekontekst forkortes. Verdien 0 slår av funksjonen.">
              <NumberField id={`${id}-idle`} value={idleMinutes} max={IDLE_COMPACTION_MAX_MINUTES} disabled={busy}
                onSave={commitIdleMinutes} />
            </Row>
            <TagCatalog tags={s.threadTagsCatalog ?? []} busy={busy} save={save} />
          </div>
        </div>
      </Section>
    </div>
  );
}

/* ------------------------------------------------------------------------------------------------
 * Layout
 * ---------------------------------------------------------------------------------------------- */

function Section({ title, children }: { title: string; children: ReactNode }) {
  const id = useId();
  return (
    <section className="grid gap-2" aria-labelledby={id} data-setting={title}>
      <h3 id={id} className="px-1 text-base font-semibold tracking-tight"><Highlight text={title} /></h3>
      <div className="t3-settings-card gap-0">{children}</div>
    </section>
  );
}

/** SettingRow with T3's reset arrow beside the label when the value differs from the default. */
function Row({ label, detail, children, htmlFor, reset, busy, stacked, preview }: {
  label: string; detail?: ReactNode; children?: ReactNode; htmlFor?: string; reset?: () => void; busy?: boolean; stacked?: boolean;
  /** Saved for future backend support («Forhåndsvisning»). */
  preview?: boolean;
}) {
  const query = useContext(SettingsSearchContext);
  const detailId = useId();
  const Label = htmlFor ? "label" : "strong";
  return (
    <div className="t3-setting-row" data-stacked={stacked || undefined} data-match={textMatches(label, query) || undefined} data-setting={label}>
      <div className="t3-setting-text">
        <span className="flex min-w-0 items-center gap-1">
          <Label {...(htmlFor ? { htmlFor } : {})} className="t3-setting-label"><Highlight text={label} /></Label>
          {preview && <PreviewBadge />}
          {reset && (
            <button type="button" className="t3-icon-button !size-6" disabled={busy} onClick={reset}
              aria-label={`Tilbakestill ${label.toLocaleLowerCase("nb-NO")}`} title="Tilbakestill til standard">
              <RotateCcw size={12} aria-hidden="true" />
            </button>
          )}
        </span>
        {detail && <p id={detailId} className="t3-muted">{detail}</p>}
      </div>
      {children && <div className="t3-setting-control">{children}</div>}
    </div>
  );
}

function SwitchLine({ label, detail, checked, disabled, onChange, reset, children, preview }: {
  label: string; detail: string; checked: boolean; disabled?: boolean; onChange: (value: boolean) => void;
  reset?: () => void; children?: ReactNode; preview?: boolean;
}) {
  return (
    <Row label={label} detail={detail} reset={reset} busy={disabled} preview={preview}>
      {children}
      <PanelSwitch label={label} checked={checked} disabled={disabled} onChange={onChange} />
    </Row>
  );
}

/* ------------------------------------------------------------------------------------------------
 * Inputs
 * ---------------------------------------------------------------------------------------------- */

/**
 * Local value that changes at once and saves in the background, so repeated stepper clicks never
 * read a stale saved value. It follows the saved value again once no save is in flight.
 */
function useDraft<T>(saved: T, persist: (value: T) => Promise<boolean>): readonly [T, (value: T) => void] {
  const key = JSON.stringify(saved);
  const [draft, setDraft] = useState(saved);
  const [syncedKey, setSyncedKey] = useState(key);
  const inFlight = useRef(0);
  const latest = useRef(saved);
  latest.current = saved;
  if (key !== syncedKey && inFlight.current === 0) {
    setSyncedKey(key);
    setDraft(saved);
  }
  function commit(value: T) {
    setDraft(value);
    inFlight.current++;
    void persist(value).then((ok) => ok, () => false).then((ok) => {
      inFlight.current--;
      if (!ok && inFlight.current === 0) setDraft(latest.current);
    });
  }
  return [draft, commit] as const;
}

function TextField({ id, value, placeholder, disabled, mono, onSave }: {
  id: string; value: string; placeholder?: string; disabled?: boolean; mono?: boolean; onSave: (value: string) => Promise<boolean>;
}) {
  const [draft, setDraft] = useState(value);
  useEffect(() => setDraft(value), [value]);
  return (
    <input id={id} className={`${inputClass}${mono ? " font-mono" : ""}`} value={draft} placeholder={placeholder} disabled={disabled}
      spellCheck={false} autoComplete="off"
      onChange={(event) => setDraft(event.target.value)}
      onBlur={() => { if (draft.trim() !== value) void onSave(draft.trim()); }}
      onKeyDown={(event) => {
        if (event.key === "Enter") event.currentTarget.blur();
        if (event.key === "Escape" && draft !== value) { event.preventDefault(); event.stopPropagation(); setDraft(value); }
      }} />
  );
}

function NumberField({ id, value, max, disabled, onSave }: {
  id: string; value: number; max: number; disabled?: boolean; onSave: (value: number) => void;
}) {
  return (
    <input id={id} key={value} className={`${inputClass} !w-24 tabular-nums`} type="number" min={0} max={max} step={1}
      defaultValue={value} disabled={disabled}
      onBlur={(event) => {
        const input = event.currentTarget;
        const next = input.valueAsNumber;
        if (input.validity.valid && Number.isInteger(next) && next !== value) onSave(next);
      }}
      onKeyDown={(event) => { if (event.key === "Enter") event.currentTarget.blur(); }} />
  );
}

/** «− 1 +» with an editable number in the middle. */
function Stepper({ label, value, min, max, suffix, disabled, onChange }: {
  label: string; value: number; min: number; max: number; suffix?: string; disabled?: boolean; onChange: (value: number) => void;
}) {
  const [text, setText] = useState(String(value));
  useEffect(() => setText(String(value)), [value]);
  const clamp = (next: number) => Math.min(max, Math.max(min, Math.round(next)));
  function commitText() {
    const next = Number(text);
    if (text.trim() && Number.isFinite(next) && clamp(next) !== value) onChange(clamp(next));
    else setText(String(value));
  }
  return (
    <span className="inline-flex items-center gap-1.5">
      <span role="group" aria-label={label}
        className="inline-flex h-8 items-center rounded-md border border-control-border/60 bg-background">
        <button type="button" className="grid h-full w-8 place-items-center rounded-s-md text-muted hover:bg-raised hover:text-foreground disabled:opacity-40"
          aria-label={`Reduser ${label.toLocaleLowerCase("nb-NO")}`} disabled={disabled || value <= min} onClick={() => onChange(clamp(value - 1))}>
          <Minus size={14} aria-hidden="true" />
        </button>
        <input type="text" inputMode="numeric" aria-label={label} value={text} disabled={disabled}
          className="h-full w-11 min-w-0 bg-transparent text-center text-sm tabular-nums text-foreground outline-offset-[-2px]"
          onChange={(event) => setText(event.target.value.replace(/[^\d]/g, ""))} onBlur={commitText}
          onKeyDown={(event) => {
            if (event.key === "Enter") commitText();
            else if (event.key === "ArrowUp") { event.preventDefault(); onChange(clamp(value + 1)); }
            else if (event.key === "ArrowDown") { event.preventDefault(); onChange(clamp(value - 1)); }
          }} />
        <button type="button" className="grid h-full w-8 place-items-center rounded-e-md text-muted hover:bg-raised hover:text-foreground disabled:opacity-40"
          aria-label={`Øk ${label.toLocaleLowerCase("nb-NO")}`} disabled={disabled || value >= max} onClick={() => onChange(clamp(value + 1))}>
          <Plus size={14} aria-hidden="true" />
        </button>
      </span>
      {suffix && <span className="text-sm text-muted">{suffix}</span>}
    </span>
  );
}

/* ------------------------------------------------------------------------------------------------
 * Model picker
 * ---------------------------------------------------------------------------------------------- */

interface MenuItem {
  key: string;
  label: string;
  group?: string;
  icon?: ReactNode;
  checked: boolean;
  onSelect: () => void;
}

/** A pill button that opens a small radio menu, as in T3's model and effort pickers. */
function PillMenu({ label, children, items, disabled }: { label: string; children: ReactNode; items: readonly MenuItem[]; disabled?: boolean }) {
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLSpanElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const menuId = useId();

  useEffect(() => {
    if (!open) return;
    const root = rootRef.current;
    (root?.querySelector<HTMLElement>('[role="menuitemradio"][aria-checked="true"]')
      ?? root?.querySelector<HTMLElement>('[role="menuitemradio"]'))?.focus();
    const close = (event: PointerEvent) => { if (!root?.contains(event.target as Node)) setOpen(false); };
    document.addEventListener("pointerdown", close);
    return () => document.removeEventListener("pointerdown", close);
  }, [open]);

  function onMenuKey(event: KeyboardEvent<HTMLDivElement>) {
    const entries = [...event.currentTarget.querySelectorAll<HTMLElement>('[role="menuitemradio"]')];
    const index = entries.indexOf(document.activeElement as HTMLElement);
    const move = (next: number) => { event.preventDefault(); entries[(next + entries.length) % entries.length]?.focus(); };
    if (event.key === "ArrowDown") move(index + 1);
    else if (event.key === "ArrowUp") move(index - 1);
    else if (event.key === "Home") move(0);
    else if (event.key === "End") move(entries.length - 1);
    else if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      setOpen(false);
      triggerRef.current?.focus();
    } else if (event.key === "Tab") setOpen(false);
  }

  const groups = [...new Set(items.map((item) => item.group ?? ""))];
  return (
    <span ref={rootRef} className="relative inline-flex min-w-0" data-escape-scope={open || undefined}>
      <button ref={triggerRef} type="button" className={pillClass} aria-label={label} aria-haspopup="menu" aria-expanded={open}
        aria-controls={open ? menuId : undefined} disabled={disabled} onClick={() => setOpen(!open)}
        onKeyDown={(event) => { if (event.key === "ArrowDown" && !open) { event.preventDefault(); setOpen(true); } }}>
        {children}
        <ChevronDown size={13} aria-hidden="true" className="shrink-0 text-muted" />
      </button>
      {open && (
        <div id={menuId} role="menu" aria-label={label} onKeyDown={onMenuKey}
          className="absolute end-0 top-full z-30 mt-1 grid max-h-80 min-w-56 max-w-[min(22rem,80vw)] overflow-y-auto rounded-lg border border-border bg-surface p-1 shadow-xl">
          {groups.map((group) => (
            <div key={group} role="group" aria-label={group || undefined} className="grid">
              {group && <div aria-hidden="true" className="px-2 pb-1 pt-2 text-xs font-medium text-muted">{group}</div>}
              {items.filter((item) => (item.group ?? "") === group).map((item) => (
                <button key={item.key} type="button" role="menuitemradio" aria-checked={item.checked} tabIndex={-1}
                  className="flex min-h-8 items-center gap-2 rounded-md px-2 text-start text-sm text-foreground hover:bg-raised focus-visible:bg-raised aria-checked:font-medium"
                  onClick={() => { item.onSelect(); setOpen(false); triggerRef.current?.focus(); }}>
                  <span className="grid w-4 shrink-0 place-items-center">{item.icon}</span>
                  <span className="min-w-0 flex-1 truncate">{item.label}</span>
                  {item.checked && <span aria-hidden="true" className="size-1.5 shrink-0 rounded-full bg-primary" />}
                </button>
              ))}
            </div>
          ))}
        </div>
      )}
    </span>
  );
}

const optionKey = (agentId: string | null, modelId: string | null) => `${agentId ?? ""}\u0000${modelId ?? ""}`;

function ModelPicker({
  label, settings, agents, icon, agentId, modelId, effort, onModel, onEffort, noneLabel, excludeAgentId, disabled,
}: {
  label: string;
  settings: ExtendedSettings | ThreadsSettingsInput;
  agents: readonly AgentStatus[];
  icon: RenderAgentIcon;
  agentId: string | null;
  modelId: string | null;
  effort: ReasoningEffort;
  onModel: (agentId: string | null, modelId: string | null) => void;
  onEffort: (effort: ReasoningEffort) => void;
  /** Adds an empty choice with this label; without it a model must be chosen. */
  noneLabel?: string;
  excludeAgentId?: string;
  disabled?: boolean;
}) {
  const extended = settings as ExtendedSettings;
  const agent = agents.find(({ id }) => id === agentId);
  const model = agent?.models.find(({ id }) => id === modelId);
  const choices = agents.filter((entry) => (entry.enabled || entry.id === agentId) && entry.id !== excludeAgentId);
  const current = optionKey(agent ? agentId : null, agent ? modelId : null);
  const items: MenuItem[] = [
    ...(noneLabel ? [{ key: optionKey(null, null), label: noneLabel, checked: !agent, onSelect: () => onModel(null, null) }] : []),
    ...choices.flatMap((entry) => {
      const group = agentDisplayName(extended, entry);
      const brand = icon(entry.brand, 14);
      const own = entry.models.length
        ? entry.models.map((option) => ({ key: optionKey(entry.id, option.id), label: option.name, group, icon: brand,
          checked: current === optionKey(entry.id, option.id), onSelect: () => onModel(entry.id, option.id) }))
        : [];
      return [{ key: optionKey(entry.id, null), label: entry.models.length ? "Leverandørens standard" : group, group, icon: brand,
        checked: current === optionKey(entry.id, null), onSelect: () => onModel(entry.id, null) }, ...own];
    }),
  ];
  const efforts = agent?.reasoningEfforts ?? REASONING_EFFORTS;
  const name = model?.name ?? (agent ? agentDisplayName(extended, agent) : agentId ? "Utilgjengelig agent" : noneLabel ?? "Velg modell");

  return (
    <span className="inline-flex max-w-full flex-wrap items-center justify-end gap-1.5">
      <PillMenu label={`${label}: ${name}`} items={items} disabled={disabled}>
        {agent && <span className="grid shrink-0 place-items-center">{icon(agent.brand, 14)}</span>}
        <span className="min-w-0 truncate">{name}</span>
      </PillMenu>
      {agent && efforts.length > 0 && (
        <PillMenu label={`Tenkeinnsats for ${label.toLocaleLowerCase("nb-NO")}: ${EFFORT_LABELS[effort]}`} disabled={disabled}
          items={efforts.map((value) => ({ key: value, label: EFFORT_LABELS[value], checked: value === effort, onSelect: () => onEffort(value) }))}>
          <Gauge size={14} aria-hidden="true" className="shrink-0 text-muted" />
          <span>{EFFORT_LABELS[effort]}</span>
        </PillMenu>
      )}
    </span>
  );
}

/* ------------------------------------------------------------------------------------------------
 * Snooze builder
 * ---------------------------------------------------------------------------------------------- */

const UNITS: readonly SnoozeUnit[] = ["minutes", "hours", "days"];

function useNow(intervalMs = 30_000) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), intervalMs);
    return () => clearInterval(timer);
  }, [intervalMs]);
  return now;
}

function SnoozeBuilder({ rules: savedRules, save }: { rules: SnoozeOptionRule[]; save: ThreadsSettingsV2Props["save"] }) {
  const now = useNow();
  const id = useId();
  const query = useContext(SettingsSearchContext);
  const label = "Slumrevalg";
  const [rules, commit] = useDraft(savedRules,
    (snoozeOptions) => save({ snoozeOptions, snoozePresets: snoozeRulesToPresets(snoozeOptions) }));
  const previews = resolveSnoozePreviews(rules, now);
  const update = (index: number, rule: SnoozeOptionRule) => commit(rules.map((entry, at) => at === index ? rule : entry));

  return (
    <div className="t3-setting-row" data-stacked data-setting={label} data-match={textMatches(label, query) || undefined}>
      <div className="t3-setting-text">
        <strong id={`${id}-title`} className="t3-setting-label"><Highlight text={label} /></strong>
        <p id={`${id}-detail`} className="t3-muted">Valg i hver slumremeny, med det tidligste først. Ukedager betyr den neste etter i dag.</p>
      </div>
      <ul aria-labelledby={`${id}-title`} aria-describedby={`${id}-detail`} className="grid gap-1.5">
        {rules.map((rule, index) => {
          const preview = previews[index];
          const ordinal = `Valg ${index + 1}`;
          return (
            <li key={rule.id} className="flex flex-wrap items-center gap-2" data-snooze-status={preview.status}>
              <select aria-label={`${ordinal}: når`} className={`${smallSelectClass} !w-36`} value={snoozeKindChoice(rule)}
                onChange={(event) => update(index, withSnoozeKind(rule, event.target.value as SnoozeKindChoice))}>
                {SNOOZE_KIND_CHOICES.map(([value, text]) => <option key={value} value={value}>{text}</option>)}
              </select>
              {rule.kind === "relative" ? (
                <>
                  <Stepper label={`${ordinal}: antall`} value={rule.amount ?? 1} min={1} max={SNOOZE_AMOUNT_MAX[rule.unit ?? "hours"]}
                    onChange={(amount) => update(index, withSnoozeAmount(rule, amount))} />
                  <select aria-label={`${ordinal}: enhet`} className={`${smallSelectClass} !w-36`} value={rule.unit ?? "hours"}
                    onChange={(event) => update(index, withSnoozeUnit(rule, event.target.value as SnoozeUnit))}>
                    {UNITS.map((unit) => <option key={unit} value={unit}>{snoozeUnitLabel(unit, rule.amount ?? 1)}</option>)}
                  </select>
                </>
              ) : (
                <>
                  <span aria-hidden="true" className="text-sm text-muted">kl.</span>
                  <input type="time" step={60} required aria-label={`${ordinal}: klokkeslett`}
                    className={`${inputClass} !min-h-8 !w-32 py-1 tabular-nums`} value={rule.time ?? ""}
                    onChange={(event) => { if (event.target.value) update(index, { ...rule, time: event.target.value.slice(0, 5) }); }} />
                </>
              )}
              <span className="ms-auto flex min-w-0 items-center gap-2 text-xs" aria-live="polite">
                {preview.status === "ok" ? (
                  <><span className="text-foreground">{preview.label}</span><span className="tabular-nums text-muted">{preview.time}</span></>
                ) : <span className="text-muted">{preview.text}</span>}
              </span>
              <button type="button" className="t3-icon-button !size-7" aria-label={`Fjern ${ordinal.toLocaleLowerCase("nb-NO")} (${snoozeRuleLabel(rule)})`}
                onClick={() => commit(rules.filter((_, at) => at !== index))}>
                <X size={14} aria-hidden="true" />
              </button>
            </li>
          );
        })}
      </ul>
      <p className="t3-muted" data-snooze-summary>{formatSnoozeMenuSummary(rules, now)}</p>
      <button type="button" className={`${buttonClass} justify-self-start text-muted`} disabled={rules.length >= SNOOZE_MAX_RULES}
        onClick={() => commit([...rules, nextSnoozeRule(rules)])}>
        <Plus size={14} aria-hidden="true" /> Legg til valg
      </button>
    </div>
  );
}

/* ------------------------------------------------------------------------------------------------
 * Tag catalog
 * ---------------------------------------------------------------------------------------------- */

function TagCatalog({ tags, busy, save }: { tags: readonly string[]; busy: boolean; save: ThreadsSettingsV2Props["save"] }) {
  const [name, setName] = useState("");
  const id = useId();
  const next = addCatalogTag(tags, name);
  function submit(event: FormEvent) {
    event.preventDefault();
    if (next) void save({ threadTagsCatalog: next }).then((ok) => { if (ok) setName(""); });
  }
  return (
    <Row label="Merkelapp-katalog" htmlFor={id} stacked detail="Merkelapper du kan sette på tråder fra trådmenyen.">
      <div className="grid w-full gap-2">
        {tags.length > 0 ? (
          <ul className="flex flex-wrap gap-1.5" aria-label="Merkelapper">
            {tags.map((tag) => (
              <li key={tag} className="inline-flex items-center gap-0.5 rounded-full border border-border bg-raised/60 py-0.5 pe-0.5 ps-2.5 text-xs">
                {tag}
                <button type="button" className="grid size-5 place-items-center rounded-full text-muted hover:bg-raised hover:text-foreground"
                  aria-label={`Fjern merkelappen ${tag}`} disabled={busy}
                  onClick={() => void save({ threadTagsCatalog: tags.filter((value) => value !== tag) })}>
                  <X size={11} aria-hidden="true" />
                </button>
              </li>
            ))}
          </ul>
        ) : <p className="t3-muted">Ingen merkelapper ennå.</p>}
        <form className="flex flex-wrap gap-2" onSubmit={submit}>
          <input id={id} className={`${inputClass} !w-56`} placeholder="Ny merkelapp" value={name} maxLength={128}
            onChange={(event) => setName(event.target.value)} />
          <button className={outlineButtonClass} disabled={busy || !next}><Plus size={14} aria-hidden="true" /> Legg til</button>
        </form>
      </div>
    </Row>
  );
}

