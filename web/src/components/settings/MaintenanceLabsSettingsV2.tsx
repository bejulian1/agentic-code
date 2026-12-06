/**
 * Maintenance, Labs and Scheduled tasks in T3 Code's layout. New keys are optional on the wire and resolve
 * to documented defaults, so the pages work against both the current AppSettings and a newer server.
 */
import { useEffect, useId, useState } from "react";
import { ChevronDown, Info, Pencil, Play, Plus, Trash2 } from "lucide-react";
import type { MaintenanceRun, Project, ScheduledTask as WireScheduledTask, Thread } from "../../../../shared/protocol.ts";
import type { ExtendedSettings, SettingsPatch } from "../../lib/settings-compat.ts";
import { DiagnosticsSettings } from "../DiagnosticsSettings.tsx";
import {
  PanelSwitch, PreviewBadge, SettingRow, actionError, buttonClass, inputClass, outlineButtonClass, primaryButtonClass, selectClass,
} from "../SettingsPrimitives.tsx";
import type { ActionResult } from "../SettingsPrimitives.tsx";
import { StorageSection } from "../SystemSettings.tsx";
import {
  AdvancedDisclosure, DaysToggleRow, SettingsGroup, SubSetting, ToggleRow, hasWorktreeCleanupRule, normalizeDays,
  resolveWorktreeSettings,
} from "./WorktreesSettingsV2.tsx";
import type { SettingsSearchItem, WorktreeSettingsFields } from "./WorktreesSettingsV2.tsx";

const numberFormat = new Intl.NumberFormat("nb-NO");
const bool = (value: unknown, fallback: boolean) => typeof value === "boolean" ? value : fallback;

/* ================================================================================================
 * Maintenance
 * ============================================================================================== */

export type BackgroundActivity = "balanced" | "low" | "off";

/**
 * Result of one "Slett nå" run as `POST /api/maintenance/cleanup` returns it: `at` is Unix milliseconds and
 * `items` lists what the run touched as plain labels.
 */
export type CleanupRunSummary = MaintenanceRun;

export interface MaintenanceSettingsFields {
  providerUpdateChecks: boolean;
  resumeThreadsAfterRestart: boolean;
  backgroundActivity: BackgroundActivity;
  keepAwakeWhileWorking: boolean;
  /** `null` keeps browser captures forever. */
  browserArtifactRetentionDays: number | null;
  /** `null` keeps rotated logs forever. */
  rotatedLogRetentionDays: number | null;
  /** Written by the server after each cleanup run. */
  maintenanceLastRun: CleanupRunSummary | null;
}

export type MaintenanceSettingsSource = Partial<ExtendedSettings> & Partial<MaintenanceSettingsFields> & Partial<WorktreeSettingsFields>;
export type MaintenanceSettingsPatch = SettingsPatch & Partial<MaintenanceSettingsFields>;

export const MAINTENANCE_SETTINGS_DEFAULTS: MaintenanceSettingsFields = {
  providerUpdateChecks: true,
  resumeThreadsAfterRestart: true,
  backgroundActivity: "balanced",
  keepAwakeWhileWorking: true,
  browserArtifactRetentionDays: null,
  rotatedLogRetentionDays: null,
  maintenanceLastRun: null,
};

export const BACKGROUND_ACTIVITY_OPTIONS: readonly (readonly [BackgroundActivity, string, string])[] = [
  ["balanced", "Balansert", "Pauser kontroller for inaktive klienter, låste maskiner og strømsparing."],
  ["low", "Lav", "Sjekker sjeldnere, også når appen er åpen. Statusen kan henge litt etter."],
  ["off", "Av", "Ingen bakgrunnskontroller. Status og modeller oppdateres bare når du åpner dem."],
];

/** Epoch milliseconds from the wire; ISO strings from the first settings UI are still accepted. */
export function runTimestamp(value: unknown): number | null {
  if (typeof value === "number") return Number.isFinite(value) && value >= 0 ? value : null;
  if (typeof value !== "string" || !value.trim()) return null;
  const parsed = /^\d+$/.test(value) ? Number(value) : Date.parse(value);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : null;
}

function resolveLastRun(value: unknown): CleanupRunSummary | null {
  if (!value || typeof value !== "object") return null;
  const run = value as { at?: unknown; removed?: unknown; kept?: unknown; items?: unknown };
  const at = runTimestamp(run.at);
  if (at === null) return null;
  const count = (n: unknown) => typeof n === "number" && Number.isFinite(n) && n >= 0 ? Math.floor(n) : 0;
  const items = Array.isArray(run.items) ? run.items.flatMap((item): string[] => {
    if (typeof item === "string") return item ? [item] : [];
    const label = item && typeof item === "object" ? (item as { label?: unknown }).label : undefined;
    return typeof label === "string" && label ? [label] : [];
  }) : undefined;
  return { at, removed: count(run.removed), kept: count(run.kept), ...(items && { items }) };
}

export function resolveMaintenanceSettings(settings: MaintenanceSettingsSource | null | undefined): MaintenanceSettingsFields {
  const s = settings ?? {};
  const d = MAINTENANCE_SETTINGS_DEFAULTS;
  return {
    providerUpdateChecks: bool(s.providerUpdateChecks, d.providerUpdateChecks),
    resumeThreadsAfterRestart: bool(s.resumeThreadsAfterRestart, d.resumeThreadsAfterRestart),
    backgroundActivity: BACKGROUND_ACTIVITY_OPTIONS.some(([key]) => key === s.backgroundActivity)
      ? s.backgroundActivity as BackgroundActivity : d.backgroundActivity,
    keepAwakeWhileWorking: bool(s.keepAwakeWhileWorking, d.keepAwakeWhileWorking),
    browserArtifactRetentionDays: normalizeDays(s.browserArtifactRetentionDays, 1),
    rotatedLogRetentionDays: normalizeDays(s.rotatedLogRetentionDays, 1),
    maintenanceLastRun: resolveLastRun(s.maintenanceLastRun),
  };
}

/** "Slett nå" is useful only when a worktree, artifact or log rule is on. */
export function hasActiveCleanupRule(settings: MaintenanceSettingsSource | null | undefined) {
  const maintenance = resolveMaintenanceSettings(settings);
  return hasWorktreeCleanupRule(resolveWorktreeSettings(settings)) ||
    maintenance.browserArtifactRetentionDays !== null || maintenance.rotatedLogRetentionDays !== null;
}

export function cleanupRunLabel(run: Pick<CleanupRunSummary, "removed" | "kept"> | null) {
  return `${numberFormat.format(run?.removed ?? 0)} fjernet, ${numberFormat.format(run?.kept ?? 0)} beholdt`;
}

export interface MaintenanceSettingsV2Props {
  settings: MaintenanceSettingsSource;
  save: (patch: MaintenanceSettingsPatch) => Promise<unknown>;
  busy?: boolean;
  /** Runs every active cleanup rule now. Leave out when the server has no cleanup endpoint yet. */
  onRunCleanup?: () => Promise<CleanupRunSummary>;
  projects?: readonly Project[];
  threads?: readonly Thread[];
  onDataChanged?: () => ActionResult;
  /** Embedded "Lagring og eksport" and "Diagnostikk"; both are on by default. */
  showStorage?: boolean;
  showDiagnostics?: boolean;
}

export function MaintenanceSettingsV2({
  settings: source, save, busy = false, onRunCleanup, projects, threads, onDataChanged,
  showStorage = true, showDiagnostics = true,
}: MaintenanceSettingsV2Props) {
  const settings = resolveMaintenanceSettings(source);
  const id = useId();
  const [running, setRunning] = useState(false);
  const [runError, setRunError] = useState("");
  const [freshRun, setFreshRun] = useState<CleanupRunSummary | null>(null);
  const [showLastRun, setShowLastRun] = useState(false);
  const lastRun = freshRun ?? settings.maintenanceLastRun;
  const ruleActive = hasActiveCleanupRule(source);
  const activity = BACKGROUND_ACTIVITY_OPTIONS.find(([key]) => key === settings.backgroundActivity)!;
  const patch = (value: MaintenanceSettingsPatch) => void save(value);

  async function runCleanup() {
    if (!onRunCleanup) return;
    setRunning(true);
    setRunError("");
    try {
      setFreshRun(resolveLastRun(await onRunCleanup()));
      await onDataChanged?.();
    } catch (failure) {
      setRunError(actionError(failure));
    } finally {
      setRunning(false);
    }
  }

  const cleanupDetail = !ruleActive ? "Slå på en oppryddingsregel for å bruke dette."
    : !onRunCleanup ? "Serveren støtter ikke opprydding på forespørsel ennå. Reglene kjører ved neste planlagte opprydding."
    : "Kjører alle aktive oppryddingsregler for arbeidstrær, artifakter og logger nå.";

  return (
    <div className="t3-settings-stack gap-7" data-settings-page="maintenance">
      <SettingsGroup title="Oppdateringer og gjenopptakelse">
        <ToggleRow label="Se etter leverandøroppdateringer" checked={settings.providerUpdateChecks} disabled={busy} preview
          detail="Ser etter nyere versjoner av installerte leverandør-CLI-er og henter oppdaterte modellkataloger. Når den er av, kan nye modeller mangle."
          onChange={(providerUpdateChecks) => patch({ providerUpdateChecks })} />
        <ToggleRow label="Fortsett tråder etter omstart" checked={settings.resumeThreadsAfterRestart} disabled={busy} preview
          detail="Gjenopptar avbrutte tråder automatisk etter en oppdatering, et krasj eller en omstart av maskinen."
          onChange={(resumeThreadsAfterRestart) => patch({ resumeThreadsAfterRestart })} />
      </SettingsGroup>

      <SettingsGroup title="Bakgrunnsaktivitet">
        <SettingRow label="Bakgrunnsaktivitet" htmlFor={`${id}-activity`} detail={activity[2]} preview>
          <span className="inline-flex text-muted" title={BACKGROUND_ACTIVITY_OPTIONS.map(([, label, text]) => `${label}: ${text}`).join("\n")}>
            <Info size={14} aria-hidden="true" />
            <span className="sr-only">Bakgrunnsaktivitet styrer hvor ofte appen sjekker agenter, Git og modeller i bakgrunnen.</span>
          </span>
          <select id={`${id}-activity`} className={selectClass} style={{ width: "auto" }} disabled={busy} value={settings.backgroundActivity}
            onChange={(event) => patch({ backgroundActivity: event.target.value as BackgroundActivity })}>
            {BACKGROUND_ACTIVITY_OPTIONS.map(([key, label]) => <option key={key} value={key}>{label}</option>)}
          </select>
        </SettingRow>
        <ToggleRow label="Hold maskinen våken mens agenter jobber" checked={settings.keepAwakeWhileWorking} disabled={busy} preview
          detail="Hindrer maskinen i å gå i dvale mens agenter jobber, og lar den sove når de er ferdige. Å lukke lokket på en bærbar setter den fortsatt i dvale."
          onChange={(keepAwakeWhileWorking) => patch({ keepAwakeWhileWorking })} />
      </SettingsGroup>

      <SettingsGroup title="Artifakter og logger">
        <DaysToggleRow label="Slett gamle artifakter" days={settings.browserArtifactRetentionDays} defaultDays={30} disabled={busy} preview
          detail="Sletter lagrede nettleseropptak og skjermbilder etter så mange dager. Eldre lenker til opptak åpnes ikke lenger."
          onChange={(browserArtifactRetentionDays) => patch({ browserArtifactRetentionDays })} />
        <DaysToggleRow label="Slett roterte logger" days={settings.rotatedLogRetentionDays} defaultDays={14} disabled={busy} preview
          detail="Sletter inaktive, roterte loggfiler etter så mange dager. Gjeldende logger beholdes."
          onChange={(rotatedLogRetentionDays) => patch({ rotatedLogRetentionDays })} />
      </SettingsGroup>

      <SettingsGroup title="Opprydding" footer={
        <div className="t3-settings-card gap-0 py-1">
          <AdvancedDisclosure label="Siste kjøring" open={showLastRun} controls={`${id}-last-run`}
            onToggle={() => setShowLastRun((open) => !open)} summary={cleanupRunLabel(lastRun)} />
          {showLastRun && (
            <div id={`${id}-last-run`} className="grid gap-1.5 border-t border-[color:var(--t3-line)] px-1 py-2 text-sm">
              {lastRun ? <>
                <p className="t3-muted">Kjørt {new Date(lastRun.at).toLocaleString("nb-NO", { dateStyle: "medium", timeStyle: "short" })}.</p>
                {lastRun.items?.length ? (
                  <ul className="grid gap-1">
                    {lastRun.items.map((item, index) => (
                      <li key={`${item}-${index}`} className="flex min-w-0 items-baseline gap-2">
                        <span className="t3-truncate t3-number text-xs">{/^(Fjernet|Beholdt): /.test(item) ? item : `${index < lastRun.removed ? "Fjernet" : "Beholdt"}: ${item}`}</span>
                      </li>
                    ))}
                  </ul>
                ) : <p className="t3-muted">Ingenting å rydde.</p>}
              </> : <p className="t3-muted">Opprydding har ikke kjørt ennå.</p>}
            </div>
          )}
        </div>
      }>
        <SettingRow label="Slett nå" detail={cleanupDetail}>
          <button type="button" className={outlineButtonClass} disabled={busy || running || !ruleActive || !onRunCleanup}
            onClick={() => void runCleanup()}>{running ? "Sletter…" : "Slett nå"}</button>
        </SettingRow>
        {runError && <p role="alert" className="t3-panel-error">{runError}</p>}
        {freshRun && !runError && <p role="status" className="t3-muted py-1 text-xs">Ferdig: {cleanupRunLabel(freshRun)}.</p>}
      </SettingsGroup>

      {showStorage && (
        <section className="grid min-w-0 gap-2.5" data-setting="Lagring og eksport">
          <h3 className="px-1 text-[0.95rem] font-semibold tracking-tight">Lagring og eksport</h3>
          <StorageSection settings={source as ExtendedSettings} projects={projects} threads={threads} onDataChanged={onDataChanged} />
        </section>
      )}
      {showDiagnostics && (
        <section className="grid min-w-0 gap-2.5" data-setting="Diagnostikk">
          <h3 className="px-1 text-[0.95rem] font-semibold tracking-tight">Diagnostikk</h3>
          <DiagnosticsSettings />
        </section>
      )}
    </div>
  );
}

/* ================================================================================================
 * Labs
 * ============================================================================================== */

export type LabFlag =
  | "twoLineFolderRows" | "workflows" | "suggestNextPrompt" | "mcpGateway" | "proactiveReviewPanels" | "goalMode" | "threadDetails";

export interface LabDefinition {
  key: LabFlag;
  label: string;
  detail: string;
}

/** Local-only experiments; cloud relay items (guest links, linked machines, device pools) are left out. */
export const LAB_FLAGS: readonly LabDefinition[] = [
  { key: "workflows", label: "Arbeidsflyter",
    detail: "Kjør flertrinns arbeidsflyter fra filer i workflows-mappen i Agentic Codes hjemmemappe. Åpne dem fra kommandopaletten. Når den er av, kjøres ingenting fra mappen, og kjøringer venter til den er på igjen." },
  { key: "suggestNextPrompt", label: "Foreslå neste melding",
    detail: "Viser en foreslått neste melding i det tomme skrivefeltet etter en tur fra Claude eller Codex. Tab bruker den. Hvert forslag er en ekstra bufret forespørsel på abonnementet ditt." },
  { key: "mcpGateway", label: "MCP-gateway",
    detail: "Agenter når HTTP MCP-servere gjennom Agentic Code, som logger dem inn og holder innloggingen utenfor agentens konfigurasjon. Åpne tråder bytter over når agenten starter på nytt." },
  { key: "proactiveReviewPanels", label: "Proaktive gjennomgangs- og diff-paneler",
    detail: "Åpner diff- og gjennomgangspanelet av seg selv når en tur endrer filer eller en pull request får nye kommentarer." },
  { key: "goalMode", label: "Eksperimentell mål-modus (/goal)",
    detail: "Legger til /goal i skrivefeltet. Agenten jobber mot målet over flere turer og stopper når det er nådd eller den trenger deg." },
  { key: "threadDetails", label: "Tråddetaljer",
    detail: "Vis sjekkpunkter, underagenter og tokenbruk for den aktive tråden." },
];

export const TWO_LINE_FOLDER_ROWS: LabDefinition = {
  key: "twoLineFolderRows", label: "Tolinjers mapperader",
  detail: "Viser tråder i mapper på to linjer: tittelen, deretter elementene du har lagt på trådkortet i Utseende.",
};

export type ResolvedLabs = Record<LabFlag, boolean>;

export function resolveLabs(settings: Pick<Partial<ExtendedSettings>, "labs"> | null | undefined): ResolvedLabs {
  const labs = settings?.labs ?? {};
  const keys: LabFlag[] = [TWO_LINE_FOLDER_ROWS.key, ...LAB_FLAGS.map(({ key }) => key)];
  return Object.fromEntries(keys.map((key) => [key, labs[key] === true])) as ResolvedLabs;
}

/** Patch for one lab; keeps every other saved flag, including ones this build does not know. */
export function labPatch(settings: Pick<Partial<ExtendedSettings>, "labs"> | null | undefined, key: LabFlag, value: boolean): SettingsPatch {
  return { labs: { ...settings?.labs, [key]: value } };
}

export interface LabsSettingsV2Props {
  settings: Pick<Partial<ExtendedSettings>, "labs" | "sidebarGroupByProject">;
  save: (patch: SettingsPatch) => Promise<unknown>;
  busy?: boolean;
}

export function LabsSettingsV2({ settings, save, busy = false }: LabsSettingsV2Props) {
  const labs = resolveLabs(settings);
  const set = (key: LabFlag) => (value: boolean) => void save(labPatch(settings, key, value));
  return (
    <div className="t3-settings-stack gap-7" data-settings-page="labs">
      <SettingsGroup title="Beta">
        <ToggleRow label="Gruppert sidepanel (etter prosjekt)" checked={settings.sidebarGroupByProject ?? false} disabled={busy}
          detail="Grupperer tråder i sidepanelet i prosjektmapper. Festede tråder blir øverst, og slumrede og avsluttede blir under mappene."
          onChange={(sidebarGroupByProject) => void save({ sidebarGroupByProject })}>
          <SubSetting>
            <ToggleRow label={TWO_LINE_FOLDER_ROWS.label} detail={TWO_LINE_FOLDER_ROWS.detail} checked={labs.twoLineFolderRows}
              disabled={busy} onChange={set("twoLineFolderRows")} />
          </SubSetting>
        </ToggleRow>
        {LAB_FLAGS.map(({ key, label, detail }) => (
          // Saved for later: no lab flag below is read by the app yet, so each one says so.
          <ToggleRow key={key} label={label} detail={detail} checked={labs[key]} disabled={busy} onChange={set(key)} preview />
        ))}
      </SettingsGroup>
    </div>
  );
}

/* ================================================================================================
 * Scheduled tasks
 * ============================================================================================== */

/**
 * A scheduled task as `AppSettings.scheduledTasks` stores it. `schedule` is a five-field cron ("0 9 * * 1-5"),
 * a macro ("@daily") or an interval ("30m", "2t", "1d"); timestamps are Unix milliseconds.
 */
export type ScheduledTask = WireScheduledTask;

export interface ScheduledTaskSettingsFields { scheduledTasks: ScheduledTask[] }
export type ScheduledTasksSettingsSource = Partial<ExtendedSettings> & Partial<ScheduledTaskSettingsFields>;
export type ScheduledTasksSettingsPatch = SettingsPatch & Partial<ScheduledTaskSettingsFields>;

export type ParsedSchedule =
  | { ok: true; kind: "interval"; minutes: number }
  | { ok: true; kind: "cron"; expression: string }
  | { ok: false; error: string };

const CRON_MACROS: Record<string, string> = {
  "@hourly": "0 * * * *", "@daily": "0 0 * * *", "@midnight": "0 0 * * *", "@weekly": "0 0 * * 0", "@monthly": "0 0 1 * *",
};
const CRON_FIELDS: readonly (readonly [string, number, number])[] = [
  ["minutt", 0, 59], ["time", 0, 23], ["dag i måneden", 1, 31], ["måned", 1, 12], ["ukedag", 0, 7],
];
const INTERVAL_UNITS: Record<string, number> = {
  m: 1, min: 1, minutt: 1, minutter: 1, t: 60, h: 60, time: 60, timer: 60, d: 1440, dag: 1440, dager: 1440, døgn: 1440,
};
const MAX_INTERVAL_MINUTES = 365 * 1440;

function cronFieldValid(field: string, min: number, max: number) {
  return field.split(",").every((part) => {
    const match = /^(\*|(\d+)(?:-(\d+))?)(?:\/(\d+))?$/.exec(part);
    if (!match) return false;
    const [, , start, end, step] = match;
    if (step !== undefined && Number(step) < 1) return false;
    if (start === undefined) return true;
    const low = Number(start);
    const high = end === undefined ? low : Number(end);
    return low >= min && high <= max && low <= high;
  });
}

export function parseSchedule(input: string): ParsedSchedule {
  const value = input.trim().toLocaleLowerCase("nb-NO").replace(/\s+/g, " ");
  if (!value) return { ok: false, error: "Skriv inn en tidsplan, for eksempel 30m, 1d eller 0 9 * * 1-5." };
  const interval = /^(?:hver |hvert )?(\d+)\s*([a-zø]+)$/.exec(value);
  if (interval && INTERVAL_UNITS[interval[2]] !== undefined) {
    const minutes = Number(interval[1]) * INTERVAL_UNITS[interval[2]];
    if (minutes < 1) return { ok: false, error: "Intervallet må være minst 1 minutt." };
    if (minutes > MAX_INTERVAL_MINUTES) return { ok: false, error: "Intervallet kan være på høyst 365 dager." };
    return { ok: true, kind: "interval", minutes };
  }
  const expression = CRON_MACROS[value] ?? value;
  const fields = expression.split(" ");
  if (fields.length !== 5) {
    return { ok: false, error: "Bruk et intervall som 30m, 2t eller 1d, eller cron med fem felt: minutt time dag måned ukedag." };
  }
  const invalid = fields.findIndex((field, index) => !cronFieldValid(field, CRON_FIELDS[index][1], CRON_FIELDS[index][2]));
  if (invalid >= 0) {
    const [name, min, max] = CRON_FIELDS[invalid];
    return { ok: false, error: `Ugyldig ${name} «${fields[invalid]}». Tillatt: ${min}–${max}, *, lister, områder og /steg.` };
  }
  return { ok: true, kind: "cron", expression };
}

const pad = (n: string) => n.padStart(2, "0");

/** Plain Norwegian for the common schedules; anything else shows the cron expression itself. */
export function describeSchedule(input: string): string {
  const parsed = parseSchedule(input);
  if (!parsed.ok) return "Ugyldig tidsplan";
  if (parsed.kind === "interval") {
    const { minutes } = parsed;
    if (minutes % 1440 === 0) return minutes === 1440 ? "Hver dag" : `Hver ${minutes / 1440}. dag`;
    if (minutes % 60 === 0) return minutes === 60 ? "Hver time" : `Hver ${minutes / 60}. time`;
    return minutes === 1 ? "Hvert minutt" : `Hvert ${minutes}. minutt`;
  }
  const [minute, hour, day, month, weekday] = parsed.expression.split(" ");
  const fixedTime = /^\d+$/.test(minute) && /^\d+$/.test(hour);
  if (fixedTime && day === "*" && month === "*") {
    const time = `kl. ${pad(hour)}:${pad(minute)}`;
    if (weekday === "*") return `Hver dag ${time}`;
    if (weekday === "1-5") return `Hverdager ${time}`;
    const names = ["søndag", "mandag", "tirsdag", "onsdag", "torsdag", "fredag", "lørdag", "søndag"];
    if (/^\d$/.test(weekday)) return `Hver ${names[Number(weekday)]} ${time}`;
  }
  if (/^\d+$/.test(minute) && hour === "*" && day === "*" && month === "*" && weekday === "*") return `Hver time, ${Number(minute)} min over`;
  return `Cron: ${parsed.expression}`;
}

function newTaskId() {
  try { if (typeof crypto !== "undefined" && "randomUUID" in crypto) return crypto.randomUUID(); } catch { /* Not a secure context. */ }
  return `task-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

export interface ScheduledTaskDraft {
  name: string;
  schedule: string;
  projectId: string | null;
  prompt: string;
  enabled: boolean;
}

export type TaskDraftErrors = Partial<Record<"name" | "schedule" | "projectId" | "prompt", string>>;

export function validateTaskDraft(draft: ScheduledTaskDraft, projects: readonly Pick<Project, "id">[] = []): TaskDraftErrors {
  const errors: TaskDraftErrors = {};
  if (!draft.name.trim()) errors.name = "Gi oppgaven et navn.";
  else if (draft.name.trim().length > 80) errors.name = "Navnet kan være på høyst 80 tegn.";
  const schedule = parseSchedule(draft.schedule);
  if (!schedule.ok) errors.schedule = schedule.error;
  if (!draft.projectId) errors.projectId = "Velg prosjektet oppgaven skal kjøre i.";
  else if (projects.length && !projects.some(({ id }) => id === draft.projectId)) errors.projectId = "Prosjektet finnes ikke lenger.";
  if (!draft.prompt.trim()) errors.prompt = "Skriv meldingen agenten skal få.";
  return errors;
}

/** Adds a new task or replaces the one with `id`; returns the next list. */
export function upsertScheduledTask(tasks: readonly ScheduledTask[], draft: ScheduledTaskDraft, id?: string, now = new Date()): ScheduledTask[] {
  const clean = { name: draft.name.trim(), schedule: draft.schedule.trim(), projectId: draft.projectId, prompt: draft.prompt.trim(), enabled: draft.enabled };
  const at = now.getTime();
  if (id && tasks.some((task) => task.id === id)) return tasks.map((task) => task.id === id ? { ...task, ...clean, updatedAt: at } : task);
  return [...tasks, { id: newTaskId(), ...clean, createdAt: at }];
}

export function resolveScheduledTasks(settings: ScheduledTasksSettingsSource | null | undefined): ScheduledTask[] {
  const raw = settings?.scheduledTasks;
  if (!Array.isArray(raw)) return [];
  return raw.filter((task): task is ScheduledTask => !!task && typeof task === "object" &&
    typeof task.id === "string" && typeof task.name === "string" && typeof task.schedule === "string" &&
    typeof task.prompt === "string" && (task.projectId === null || typeof task.projectId === "string"))
    .map((task) => ({ ...task, enabled: task.enabled !== false, createdAt: runTimestamp(task.createdAt) ?? 0 }));
}

export type EnvironmentScope = "all" | "local";

/** Tasks for the scope bar; every task here runs on this machine, so both environment choices show them. */
export function filterScheduledTasks(tasks: readonly ScheduledTask[], projectId: string | null, _environment: EnvironmentScope = "all") {
  return projectId ? tasks.filter((task) => task.projectId === projectId) : [...tasks];
}

const EMPTY_DRAFT: ScheduledTaskDraft = { name: "", schedule: "1d", projectId: null, prompt: "", enabled: true };

export interface ScheduledTasksSettingsV2Props {
  settings: ScheduledTasksSettingsSource;
  save: (patch: ScheduledTasksSettingsPatch) => Promise<unknown>;
  projects?: readonly Pick<Project, "id" | "name">[];
  busy?: boolean;
  /** Starts a task right away in a new thread. Leave out to hide "Kjør nå". */
  onRunTask?: (task: ScheduledTask) => ActionResult;
}

function ScopeSelect<T extends string>({ label, value, options, onChange }: {
  label: string; value: T; options: readonly (readonly [T, string])[]; onChange: (value: T) => void;
}) {
  return (
    <label className="t3-scope-select">
      <span className="sr-only">{label}</span>
      <select value={value} onChange={(event) => onChange(event.target.value as T)}>
        {options.map(([key, text]) => <option key={key} value={key}>{text}</option>)}
      </select>
      <ChevronDown size={12} aria-hidden="true" />
    </label>
  );
}

function TaskEditor({ initial, projects, busy, onCancel, onSave }: {
  initial: ScheduledTaskDraft;
  projects: readonly Pick<Project, "id" | "name">[];
  busy: boolean;
  onCancel: () => void;
  onSave: (draft: ScheduledTaskDraft) => Promise<boolean>;
}) {
  const id = useId();
  const [draft, setDraft] = useState(initial);
  const [touched, setTouched] = useState(false);
  const [saving, setSaving] = useState(false);
  const errors = validateTaskDraft(draft, projects);
  const shown = touched ? errors : {};
  const parsed = parseSchedule(draft.schedule);
  const update = (patch: Partial<ScheduledTaskDraft>) => setDraft((current) => ({ ...current, ...patch }));
  const describe = (key: keyof TaskDraftErrors) => shown[key] ? `${id}-${key}-error` : undefined;

  async function submit() {
    setTouched(true);
    if (Object.keys(errors).length) return;
    setSaving(true);
    try { if (await onSave(draft)) setTouched(false); } finally { setSaving(false); }
  }

  return (
    <form className="t3-settings-card gap-3" aria-label="Planlagt oppgave" data-escape-scope
      onSubmit={(event) => { event.preventDefault(); void submit(); }}
      onKeyDown={(event) => { if (event.key === "Escape") { event.preventDefault(); onCancel(); } }}>
      <div className="grid gap-3 sm:grid-cols-2">
        <label className="grid gap-1 text-sm" htmlFor={`${id}-name`}>
          <span className="font-medium">Navn</span>
          <input id={`${id}-name`} autoFocus className={inputClass} value={draft.name} maxLength={80}
            placeholder="Morgengjennomgang" aria-invalid={shown.name ? true : undefined} aria-describedby={describe("name")}
            onChange={(event) => update({ name: event.target.value })} />
          {shown.name && <span id={`${id}-name-error`} className="t3-field-error text-left!">{shown.name}</span>}
        </label>
        <label className="grid gap-1 text-sm" htmlFor={`${id}-schedule`}>
          <span className="font-medium">Tidsplan</span>
          <input id={`${id}-schedule`} className={`${inputClass} t3-number`} value={draft.schedule} spellCheck={false}
            placeholder="0 9 * * 1-5" aria-invalid={shown.schedule ? true : undefined}
            aria-describedby={describe("schedule") ?? `${id}-schedule-help`}
            onChange={(event) => update({ schedule: event.target.value })} />
          {shown.schedule ? <span id={`${id}-schedule-error`} className="t3-field-error text-left!">{shown.schedule}</span>
            : <span id={`${id}-schedule-help`} className="t3-muted text-xs">
              {parsed.ok ? describeSchedule(draft.schedule) : "Intervall (30m, 2t, 1d) eller cron (0 9 * * 1-5)."}
            </span>}
        </label>
        <label className="grid gap-1 text-sm sm:col-span-2" htmlFor={`${id}-project`}>
          <span className="font-medium">Prosjekt</span>
          <select id={`${id}-project`} className={selectClass} value={draft.projectId ?? ""} disabled={!projects.length}
            aria-invalid={shown.projectId ? true : undefined} aria-describedby={describe("projectId")}
            onChange={(event) => update({ projectId: event.target.value || null })}>
            <option value="">{projects.length ? "Velg prosjekt" : "Legg til et prosjekt først"}</option>
            {projects.map((project) => <option key={project.id} value={project.id}>{project.name}</option>)}
          </select>
          {shown.projectId && <span id={`${id}-projectId-error`} className="t3-field-error text-left!">{shown.projectId}</span>}
        </label>
        <label className="grid gap-1 text-sm sm:col-span-2" htmlFor={`${id}-prompt`}>
          <span className="font-medium">Melding</span>
          <textarea id={`${id}-prompt`} rows={4} className={`${inputClass} min-h-24 resize-y`} value={draft.prompt}
            placeholder="Gå gjennom åpne pull requests og oppsummer hva som trenger meg i dag."
            aria-invalid={shown.prompt ? true : undefined} aria-describedby={describe("prompt")}
            onChange={(event) => update({ prompt: event.target.value })} />
          {shown.prompt && <span id={`${id}-prompt-error`} className="t3-field-error text-left!">{shown.prompt}</span>}
        </label>
      </div>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <label className="inline-flex items-center gap-2 text-sm">
          <PanelSwitch label="Aktivert" checked={draft.enabled} onChange={(enabled) => update({ enabled })} />
          Aktivert
        </label>
        <div className="t3-panel-actions">
          <button type="button" className={buttonClass} onClick={onCancel}>Avbryt</button>
          <button type="submit" className={primaryButtonClass} disabled={busy || saving}>{saving ? "Lagrer…" : "Lagre oppgave"}</button>
        </div>
      </div>
    </form>
  );
}

export function ScheduledTasksSettingsV2({ settings, save, projects = [], busy = false, onRunTask }: ScheduledTasksSettingsV2Props) {
  const tasks = resolveScheduledTasks(settings);
  const [projectScope, setProjectScope] = useState<string>("");
  const [environment, setEnvironment] = useState<EnvironmentScope>("all");
  const [editing, setEditing] = useState<{ id?: string; draft: ScheduledTaskDraft } | null>(null);
  const [confirmDelete, setConfirmDelete] = useState<string | null>(null);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  useEffect(() => {
    if (projectScope && !projects.some(({ id }) => id === projectScope)) setProjectScope("");
  }, [projects, projectScope]);
  const visible = filterScheduledTasks(tasks, projectScope || null, environment);
  const projectName = (id: string | null) => projects.find((project) => project.id === id)?.name ?? "Ukjent prosjekt";

  async function persist(next: ScheduledTask[], message: string) {
    setError("");
    setNotice("");
    try {
      const ok = (await save({ scheduledTasks: next })) !== false;
      if (ok) setNotice(message);
      return ok;
    } catch (failure) {
      setError(actionError(failure));
      return false;
    }
  }

  async function run(task: ScheduledTask) {
    setError("");
    try { await onRunTask?.(task); setNotice(`Klargjort i utkast · ${task.name}`); }
    catch (failure) { setError(actionError(failure)); }
  }

  return (
    <div className="t3-settings-stack gap-6" data-settings-page="scheduled-tasks">
      <div className="flex flex-wrap items-center gap-2 text-sm text-muted" role="group" aria-label="Omfang">
        <span>Bruker innstillinger for</span>
        <ScopeSelect label="Prosjekt" value={projectScope} onChange={setProjectScope}
          options={[["", "Alle prosjekter"], ...projects.map((project) => [project.id, project.name] as const)]} />
        <span>på tvers av</span>
        <ScopeSelect label="Miljø" value={environment} onChange={setEnvironment}
          options={[["all", "Alle miljøer"], ["local", "Denne maskinen"]]} />
      </div>

      <section className="grid min-w-0 gap-2.5" data-setting="Planlagte oppgaver">
        <div className="flex min-h-7 items-center justify-between gap-3 px-1">
          <h3 className="text-[0.95rem] font-semibold tracking-tight">Planlagte oppgaver <PreviewBadge /></h3>
          <button type="button" className={`${buttonClass} text-muted`} disabled={busy || (editing !== null && editing.id === undefined)}
            onClick={() => { setNotice(""); setEditing({ draft: { ...EMPTY_DRAFT, projectId: projectScope || (projects.length === 1 ? projects[0].id : null) } }); }}>
            <Plus size={14} aria-hidden="true" /> Ny oppgave
          </button>
        </div>

        {editing && editing.id === undefined && (
          <TaskEditor initial={editing.draft} projects={projects} busy={busy} onCancel={() => setEditing(null)}
            onSave={async (draft) => {
              const ok = await persist(upsertScheduledTask(tasks, draft), `«${draft.name.trim()}» er lagt til.`);
              if (ok) setEditing(null);
              return ok;
            }} />
        )}

        {visible.length === 0 ? (
          <div className="t3-settings-card gap-1">
            <strong className="font-medium">Ingen planlagte oppgaver</strong>
            <p className="t3-muted text-sm">
              {tasks.length ? "Ingen oppgaver passer til valgt miljø og prosjekt." : "Lagre en melding og en tidsplan. Meldingen kan klargjøres manuelt i et utkast."}
            </p>
          </div>
        ) : (
          <ul className="t3-settings-card gap-0 py-1 [&>*+*]:border-t [&>*+*]:border-[color:var(--t3-line)]" aria-label="Planlagte oppgaver">
            {visible.map((task) => editing?.id === task.id ? (
              <li key={task.id} className="py-2">
                <TaskEditor initial={editing.draft} projects={projects} busy={busy} onCancel={() => setEditing(null)}
                  onSave={async (draft) => {
                    const ok = await persist(upsertScheduledTask(tasks, draft, task.id), `«${draft.name.trim()}» er oppdatert.`);
                    if (ok) setEditing(null);
                    return ok;
                  }} />
              </li>
            ) : (
              <li key={task.id} className="grid min-w-0 gap-2 py-2.5" data-task-id={task.id}>
                <div className="flex min-w-0 items-start justify-between gap-3">
                  <div className="grid min-w-0 gap-0.5">
                    <strong className={`t3-truncate font-medium ${task.enabled ? "" : "text-muted"}`}>{task.name}</strong>
                    <span className="t3-muted text-xs">
                      {describeSchedule(task.schedule)} · {projectName(task.projectId)}{task.enabled ? "" : " · Pauset"}
                    </span>
                    <p className="t3-muted line-clamp-2 text-xs">{task.prompt}</p>
                  </div>
                  <div className="flex shrink-0 items-center gap-1">
                    {onRunTask && (
                      <button type="button" className="t3-icon-button" aria-label={`Klargjør «${task.name}» i utkast`} title="Klargjør i utkast"
                        disabled={busy} onClick={() => void run(task)}><Play size={14} aria-hidden="true" /></button>
                    )}
                    <button type="button" className="t3-icon-button" aria-label={`Rediger «${task.name}»`} title="Rediger" disabled={busy}
                      onClick={() => setEditing({ id: task.id, draft: { name: task.name, schedule: task.schedule, projectId: task.projectId, prompt: task.prompt, enabled: task.enabled } })}>
                      <Pencil size={14} aria-hidden="true" />
                    </button>
                    <button type="button" className="t3-icon-button" aria-label={`Slett «${task.name}»`} title="Slett" disabled={busy}
                      onClick={() => setConfirmDelete(task.id)}><Trash2 size={14} aria-hidden="true" /></button>
                    <PanelSwitch label={`${task.name} aktivert`} checked={task.enabled} disabled={busy}
                      onChange={(enabled) => void persist(tasks.map((entry) => entry.id === task.id ? { ...entry, enabled, updatedAt: Date.now() } : entry),
                        enabled ? `«${task.name}» er på.` : `«${task.name}» er pauset.`)} />
                  </div>
                </div>
                {confirmDelete === task.id && (
                  <div className="t3-confirm" role="group" aria-label="Bekreft sletting">
                    <p>Slette oppgaven «{task.name}» og tidsplanen?</p>
                    <div className="t3-panel-actions">
                      <button type="button" className={buttonClass} onClick={() => setConfirmDelete(null)}>Avbryt</button>
                      <button type="button" className={`${outlineButtonClass} t3-danger-text`} disabled={busy}
                        onClick={() => void persist(tasks.filter(({ id }) => id !== task.id), `«${task.name}» er slettet.`).then(() => setConfirmDelete(null))}>
                        Slett oppgave
                      </button>
                    </div>
                  </div>
                )}
              </li>
            ))}
          </ul>
        )}
        {error && <p role="alert" className="t3-panel-error">{error}</p>}
        {notice && !error && <p role="status" className="t3-muted px-1 text-xs">{notice}</p>}
      </section>
    </div>
  );
}

/* ================================================================================================
 * Search metadata
 * ============================================================================================== */

export const MAINTENANCE_SEARCH_ITEMS: readonly SettingsSearchItem[] = [
  { section: "maintenance", group: "Oppdateringer og gjenopptakelse", label: "Se etter leverandøroppdateringer", keywords: "provider update cli modellkatalog" },
  { section: "maintenance", group: "Oppdateringer og gjenopptakelse", label: "Fortsett tråder etter omstart", keywords: "resume restart krasj gjenoppta" },
  { section: "maintenance", group: "Bakgrunnsaktivitet", label: "Bakgrunnsaktivitet", keywords: "background balansert lav av strømsparing" },
  { section: "maintenance", group: "Bakgrunnsaktivitet", label: "Hold maskinen våken mens agenter jobber", keywords: "keep awake dvale søvn sleep" },
  { section: "maintenance", group: "Artifakter og logger", label: "Slett gamle artifakter", keywords: "artifacts nettleser opptak skjermbilder dager" },
  { section: "maintenance", group: "Artifakter og logger", label: "Slett roterte logger", keywords: "logs rotated logg dager" },
  { section: "maintenance", group: "Opprydding", label: "Slett nå", keywords: "cleanup delete now rydd" },
  { section: "maintenance", group: "Opprydding", label: "Siste kjøring", keywords: "last run fjernet beholdt" },
  { section: "maintenance", group: "Lagring og eksport", label: "Databasestørrelse", keywords: "storage database" },
  { section: "maintenance", group: "Lagring og eksport", label: "Eksporter tråder", keywords: "export json markdown" },
  { section: "maintenance", group: "Lagring og eksport", label: "Rydd arkiverte tråder", keywords: "purge archive" },
  { section: "maintenance", group: "Diagnostikk", label: "Systemstatus", keywords: "diagnostics node sqlite" },
  { section: "maintenance", group: "Diagnostikk", label: "Kopier diagnoserapport", keywords: "diagnostics report" },
];

export const LABS_SEARCH_ITEMS: readonly SettingsSearchItem[] = [
  { section: "labs", group: "Beta", label: "Gruppert sidepanel (etter prosjekt)", keywords: "boring sidebar group by project mapper" },
  { section: "labs", group: "Beta", label: TWO_LINE_FOLDER_ROWS.label, keywords: "two-line folder rows to linjer trådkort" },
  ...LAB_FLAGS.map(({ key, label }) => ({ section: "labs" as const, group: "Beta", label, keywords: ({
    workflows: "workflows kommandopalett", suggestNextPrompt: "suggest next prompt forslag tab",
    mcpGateway: "mcp gateway http innlogging", proactiveReviewPanels: "review diff panel proaktiv",
    goalMode: "goal mål /goal", threadDetails: "thread details sjekkpunkter tokenbruk", twoLineFolderRows: "",
  } satisfies Record<LabFlag, string>)[key] })),
];

export const SCHEDULED_SEARCH_ITEMS: readonly SettingsSearchItem[] = [
  { section: "scheduled-tasks", group: "Planlagte oppgaver", label: "Planlagte oppgaver", keywords: "scheduled tasks cron tidsplan automatisering" },
  { section: "scheduled-tasks", group: "Planlagte oppgaver", label: "Ny oppgave", keywords: "new task legg til" },
  { section: "scheduled-tasks", group: "Omfang", label: "Alle prosjekter", keywords: "scope prosjekt filter" },
  { section: "scheduled-tasks", group: "Omfang", label: "Alle miljøer", keywords: "environment miljø maskin" },
];
