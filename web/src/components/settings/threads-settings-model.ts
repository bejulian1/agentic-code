/**
 * Pure model behind the Tråder settings page: the structured snooze rules, the extra AppSettings keys
 * the page reads and writes, and its search metadata. It has no React or DOM dependency, so Node tests
 * can import it directly; ThreadsSettingsV2.tsx re-exports everything here.
 */
import type { AppSettings, PermissionMode, ReasoningEffort, WorkspaceMode } from "../../../../shared/protocol.ts";

/* ------------------------------------------------------------------------------------------------
 * Snooze rules
 * ---------------------------------------------------------------------------------------------- */

export type SnoozeRuleKind = "relative" | "today" | "tomorrow" | "weekday";
export type SnoozeUnit = "minutes" | "hours" | "days";
/** ISO weekday: 1 is Monday and 7 is Sunday. */
export type IsoWeekday = 1 | 2 | 3 | 4 | 5 | 6 | 7;

export interface SnoozeOptionRule {
  id: string;
  kind: SnoozeRuleKind;
  /** relative only: how many units from now. */
  amount?: number;
  /** relative only. */
  unit?: SnoozeUnit;
  /** today, tomorrow and weekday: local wall-clock time as HH:MM (24-hour). */
  time?: string;
  /** weekday only: the next such day after today. */
  weekday?: IsoWeekday;
}

export type SnoozePreviewStatus = "ok" | "duplicate" | "past";

export interface SnoozePreview {
  id: string;
  /** Menu label, for example «Om 1 time», «I kveld» or «Mandag». */
  label: string;
  /** Wake time as shown beside the label, for example «09:35» or «tor. 09:00». */
  time: string;
  /** Wake time in epoch milliseconds, or null when the time has already passed today. */
  at: number | null;
  status: SnoozePreviewStatus;
  /** Exactly what the settings row shows on the right. */
  text: string;
}

export const SNOOZE_MAX_RULES = 10;
export const SNOOZE_UNIT_MS: Record<SnoozeUnit, number> = { minutes: 60_000, hours: 3_600_000, days: 86_400_000 };
export const SNOOZE_AMOUNT_MAX: Record<SnoozeUnit, number> = { minutes: 1_440, hours: 168, days: 365 };
export const SNOOZE_DUPLICATE_TEXT = "Samme tidspunkt som valget over";
export const SNOOZE_PAST_TEXT = "Tidspunktet har passert i dag";
export const SNOOZE_INDEFINITE_LABEL = "På ubestemt tid";
/** From this hour, a same-day option is called «I kveld» instead of «I dag». */
export const SNOOZE_EVENING_HOUR = 17;

export const WEEKDAY_NAMES: Record<IsoWeekday, string> = {
  1: "Mandag", 2: "Tirsdag", 3: "Onsdag", 4: "Torsdag", 5: "Fredag", 6: "Lørdag", 7: "Søndag",
};
const WEEKDAY_SHORT: Record<IsoWeekday, string> = { 1: "man.", 2: "tir.", 3: "ons.", 4: "tor.", 5: "fre.", 6: "lør.", 7: "søn." };

const UNIT_WORDS: Record<SnoozeUnit, readonly [singular: string, plural: string]> = {
  minutes: ["minutt", "minutter"], hours: ["time", "timer"], days: ["dag", "dager"],
};

export function snoozeUnitLabel(unit: SnoozeUnit, amount: number) {
  return UNIT_WORDS[unit][amount === 1 ? 0 : 1];
}

export const DEFAULT_SNOOZE_RULES: readonly SnoozeOptionRule[] = Object.freeze([
  { id: "default-1h", kind: "relative", amount: 1, unit: "hours" },
  { id: "default-3h", kind: "relative", amount: 3, unit: "hours" },
  { id: "default-evening", kind: "today", time: "18:00" },
  { id: "default-tomorrow", kind: "tomorrow", time: "09:00" },
] satisfies SnoozeOptionRule[]);

const TIME_PATTERN = /^([01]\d|2[0-3]):([0-5]\d)$/;

export function isValidSnoozeTime(time: unknown): time is string {
  return typeof time === "string" && TIME_PATTERN.test(time);
}

function pad(value: number) {
  return String(value).padStart(2, "0");
}

export function formatClock(at: number) {
  const date = new Date(at);
  return `${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

function isoWeekday(date: Date): IsoWeekday {
  return (((date.getDay() + 6) % 7) + 1) as IsoWeekday;
}

/** The given local date, `days` later, at HH:MM. setDate keeps wall-clock time across DST changes. */
function atLocalTime(now: number, days: number, time: string) {
  const [hours, minutes] = time.split(":").map(Number);
  const date = new Date(now);
  date.setDate(date.getDate() + days);
  date.setHours(hours, minutes, 0, 0);
  return date.getTime();
}

function clampAmount(amount: unknown, unit: SnoozeUnit) {
  const value = typeof amount === "number" && Number.isFinite(amount) ? Math.round(amount) : 1;
  return Math.min(SNOOZE_AMOUNT_MAX[unit], Math.max(1, value));
}

/** When the rule would wake a thread snoozed at `now`, or null when today's time has passed. */
export function resolveSnoozeAt(rule: SnoozeOptionRule, now: number): number | null {
  switch (rule.kind) {
    case "relative": {
      const unit = rule.unit ?? "hours";
      return now + clampAmount(rule.amount, unit) * SNOOZE_UNIT_MS[unit];
    }
    case "today": {
      const at = atLocalTime(now, 0, rule.time ?? "18:00");
      return at > now ? at : null;
    }
    case "tomorrow":
      return atLocalTime(now, 1, rule.time ?? "09:00");
    case "weekday": {
      const today = isoWeekday(new Date(now));
      const days = ((((rule.weekday ?? 1) - today) % 7) + 7) % 7 || 7;
      return atLocalTime(now, days, rule.time ?? "09:00");
    }
  }
}

export function snoozeRuleLabel(rule: SnoozeOptionRule): string {
  switch (rule.kind) {
    case "relative": {
      const unit = rule.unit ?? "hours";
      const amount = clampAmount(rule.amount, unit);
      return `Om ${new Intl.NumberFormat("nb-NO").format(amount)} ${snoozeUnitLabel(unit, amount)}`;
    }
    case "today": {
      const hour = Number((rule.time ?? "18:00").slice(0, 2));
      return hour >= SNOOZE_EVENING_HOUR ? "I kveld" : "I dag";
    }
    case "tomorrow": return "I morgen";
    case "weekday": return WEEKDAY_NAMES[rule.weekday ?? 1];
  }
}

const sameMinute = (a: number, b: number) => Math.floor(a / 60_000) === Math.floor(b / 60_000);

/**
 * The live preview for one rule. Pass the rules listed above it to detect a duplicate: a rule that
 * lands on the same minute as an earlier one shows «Samme tidspunkt som valget over» and is left out
 * of the menu.
 */
export function resolveSnoozePreview(
  rule: SnoozeOptionRule, now: number, earlierRules: readonly SnoozeOptionRule[] = [],
): SnoozePreview {
  const label = snoozeRuleLabel(rule);
  const at = resolveSnoozeAt(rule, now);
  if (at === null) return { id: rule.id, label, time: rule.time ?? "", at, status: "past", text: SNOOZE_PAST_TEXT };
  const longRelative = rule.kind === "relative" && at - now >= SNOOZE_UNIT_MS.days;
  const time = longRelative ? `${WEEKDAY_SHORT[isoWeekday(new Date(at))]} ${formatClock(at)}` : formatClock(at);
  const duplicate = earlierRules.some((earlier) => {
    const other = resolveSnoozeAt(earlier, now);
    return other !== null && sameMinute(other, at);
  });
  return duplicate
    ? { id: rule.id, label, time, at, status: "duplicate", text: SNOOZE_DUPLICATE_TEXT }
    : { id: rule.id, label, time, at, status: "ok", text: `${label} ${time}` };
}

/** Previews for every rule in list order, each checked against the rules above it. */
export function resolveSnoozePreviews(rules: readonly SnoozeOptionRule[], now: number): SnoozePreview[] {
  return rules.map((rule, index) => resolveSnoozePreview(rule, now, rules.slice(0, index)));
}

/** The snooze menu as it reads right now: usable, distinct options, soonest first. */
export function buildSnoozeMenu(rules: readonly SnoozeOptionRule[], now: number): SnoozePreview[] {
  return resolveSnoozePreviews(rules, now)
    .filter((preview) => preview.status === "ok")
    .sort((a, b) => (a.at ?? 0) - (b.at ?? 0));
}

/** «Meny nå: Om 1 time · Om 3 timer · I kveld · I morgen · På ubestemt tid» */
export function formatSnoozeMenuSummary(rules: readonly SnoozeOptionRule[], now: number): string {
  return `Meny nå: ${[...buildSnoozeMenu(rules, now).map(({ label }) => label), SNOOZE_INDEFINITE_LABEL].join(" · ")}`;
}

let idCounter = 0;
export function createSnoozeRuleId() {
  const random = globalThis.crypto?.randomUUID?.();
  return random ? `snooze-${random}` : `snooze-${Date.now().toString(36)}-${(idCounter++).toString(36)}`;
}

function normalizeRule(value: unknown, index: number): SnoozeOptionRule | null {
  if (!value || typeof value !== "object") return null;
  const raw = value as Record<string, unknown>;
  const id = typeof raw.id === "string" && raw.id.trim() ? raw.id.trim().slice(0, 80) : `snooze-${index + 1}`;
  const time = isValidSnoozeTime(raw.time) ? raw.time : undefined;
  switch (raw.kind) {
    case "relative": {
      const unit = raw.unit === "minutes" || raw.unit === "hours" || raw.unit === "days" ? raw.unit : "hours";
      return { id, kind: "relative", amount: clampAmount(raw.amount, unit), unit };
    }
    case "today": return { id, kind: "today", time: time ?? "18:00" };
    case "tomorrow": return { id, kind: "tomorrow", time: time ?? "09:00" };
    case "weekday": {
      const weekday = typeof raw.weekday === "number" && Number.isInteger(raw.weekday) && raw.weekday >= 1 && raw.weekday <= 7
        ? raw.weekday as IsoWeekday : 1;
      return { id, kind: "weekday", weekday, time: time ?? "09:00" };
    }
    default: return null;
  }
}

/** Minutes from the older `snoozePresets` setting as relative rules in the largest whole unit. */
export function snoozePresetsToRules(presets: readonly number[]): SnoozeOptionRule[] {
  return [...new Set(presets.filter((minutes) => Number.isInteger(minutes) && minutes > 0))]
    .sort((a, b) => a - b)
    .map((minutes) => {
      const unit: SnoozeUnit = minutes % 1_440 === 0 ? "days" : minutes % 60 === 0 ? "hours" : "minutes";
      const amount = unit === "days" ? minutes / 1_440 : unit === "hours" ? minutes / 60 : minutes;
      return { id: `preset-${minutes}`, kind: "relative", amount: clampAmount(amount, unit), unit } satisfies SnoozeOptionRule;
    });
}

/**
 * The saved rules with unknown entries dropped and values clamped. Without saved rules it falls back
 * to the older minute presets, and then to T3's default menu.
 */
export function normalizeSnoozeRules(value: unknown, legacyPresets?: readonly number[] | null): SnoozeOptionRule[] {
  if (Array.isArray(value)) {
    const seen = new Set<string>();
    return value.flatMap((entry, index) => {
      const rule = normalizeRule(entry, index);
      if (!rule) return [];
      if (seen.has(rule.id)) rule.id = `${rule.id}-${index + 1}`;
      seen.add(rule.id);
      return [rule];
    }).slice(0, SNOOZE_MAX_RULES);
  }
  if (legacyPresets?.length) return snoozePresetsToRules(legacyPresets).slice(0, SNOOZE_MAX_RULES);
  return DEFAULT_SNOOZE_RULES.map((rule) => ({ ...rule }));
}

/** Relative rules as minutes, mirrored to `snoozePresets` so older menus keep working. */
export function snoozeRulesToPresets(rules: readonly SnoozeOptionRule[]): number[] {
  return [...new Set(rules.flatMap((rule) => rule.kind === "relative"
    ? [clampAmount(rule.amount, rule.unit ?? "hours") * (SNOOZE_UNIT_MS[rule.unit ?? "hours"] / 60_000)] : []))]
    .sort((a, b) => a - b);
}

/** Select value for the first control in a row: relative, today, tomorrow or weekday-1..7. */
export type SnoozeKindChoice = "relative" | "today" | "tomorrow" | `weekday-${IsoWeekday}`;

export const SNOOZE_KIND_CHOICES: readonly (readonly [SnoozeKindChoice, string])[] = [
  ["relative", "Om"], ["today", "I dag"], ["tomorrow", "I morgen"],
  ...([1, 2, 3, 4, 5, 6, 7] as const).map((day) => [`weekday-${day}`, WEEKDAY_NAMES[day]] as const),
];

export function snoozeKindChoice(rule: SnoozeOptionRule): SnoozeKindChoice {
  return rule.kind === "weekday" ? `weekday-${rule.weekday ?? 1}` : rule.kind;
}

/** Switches a row's kind and keeps whatever still applies, such as the time of day. */
export function withSnoozeKind(rule: SnoozeOptionRule, choice: SnoozeKindChoice): SnoozeOptionRule {
  const time = isValidSnoozeTime(rule.time) ? rule.time : undefined;
  if (choice === "relative") return { id: rule.id, kind: "relative", amount: 1, unit: "hours" };
  if (choice === "today") return { id: rule.id, kind: "today", time: time ?? "18:00" };
  if (choice === "tomorrow") return { id: rule.id, kind: "tomorrow", time: time ?? "09:00" };
  return { id: rule.id, kind: "weekday", weekday: Number(choice.slice(8)) as IsoWeekday, time: time ?? "09:00" };
}

export function withSnoozeAmount(rule: SnoozeOptionRule, amount: number): SnoozeOptionRule {
  const unit = rule.unit ?? "hours";
  return { ...rule, amount: clampAmount(amount, unit), unit };
}

export function withSnoozeUnit(rule: SnoozeOptionRule, unit: SnoozeUnit): SnoozeOptionRule {
  return { ...rule, unit, amount: clampAmount(rule.amount, unit) };
}

/** A new row that does not repeat the menu: the first free whole hour after the existing ones. */
export function nextSnoozeRule(rules: readonly SnoozeOptionRule[]): SnoozeOptionRule {
  const used = new Set(snoozeRulesToPresets(rules));
  let hours = 1;
  while (used.has(hours * 60) && hours < SNOOZE_AMOUNT_MAX.hours) hours++;
  return { id: createSnoozeRuleId(), kind: "relative", amount: hours, unit: "hours" };
}

/* ------------------------------------------------------------------------------------------------
 * Settings fields
 * ---------------------------------------------------------------------------------------------- */

/** Permission choice for new threads; «Plan» starts them in plan mode with the saved permission. */
export type ThreadPermissionChoice = PermissionMode | "plan";

/**
 * New, optional AppSettings keys this page writes. An older server drops them and the page falls back
 * to the defaults in `resolveThreadsSettings`.
 */
export interface ThreadsSettingsFields {
  /** Folder the Add Project browser opens in. Empty: «~/». */
  addProjectBaseDirectory: string;
  /** Clone into <base>/github.com/owner/repo, like ghq. */
  cloneIntoHostFolders: boolean;
  /** Model for new threads within `defaultAgentId`; null uses the provider's own default. */
  defaultModelId: string | null;
  /** Model within `fallbackAgentId`. */
  fallbackModelId: string | null;
  fallbackReasoningEffort: ReasoningEffort;
  defaultWorkspaceMode: WorkspaceMode;
  snoozeOptions: SnoozeOptionRule[];
  resumeAfterUsageLimits: boolean;
  snoozeUntilUsageReset: boolean;
  /** Agent for thread titles and other generated text; null follows the default model. */
  textGenerationAgentId: string | null;
  textGenerationModelId: string | null;
  textGenerationReasoningEffort: ReasoningEffort;
}

export const THREADS_SETTINGS_KEYS = [
  "addProjectBaseDirectory", "cloneIntoHostFolders", "defaultModelId", "fallbackModelId", "fallbackReasoningEffort",
  "defaultWorkspaceMode", "snoozeOptions", "resumeAfterUsageLimits", "snoozeUntilUsageReset",
  "textGenerationAgentId", "textGenerationModelId", "textGenerationReasoningEffort",
] as const satisfies readonly (keyof ThreadsSettingsFields)[];

export type ThreadsSettingsInput = Partial<AppSettings> & Partial<ThreadsSettingsFields>;
export type ThreadsSettingsPatch = ThreadsSettingsInput;

export const THREADS_SETTINGS_DEFAULTS = {
  addProjectBaseDirectory: "",
  cloneIntoHostFolders: false,
  defaultModelId: null,
  fallbackModelId: null,
  fallbackReasoningEffort: "medium",
  defaultWorkspaceMode: "local",
  resumeAfterUsageLimits: false,
  snoozeUntilUsageReset: false,
  textGenerationAgentId: null,
  textGenerationModelId: null,
  textGenerationReasoningEffort: "medium",
} as const satisfies Omit<ThreadsSettingsFields, "snoozeOptions">;

/** Days a sidebar thread stays idle before it settles, used when the switch is turned on. */
export const DEFAULT_AUTO_SETTLE_DAYS = 7;
export const IDLE_COMPACTION_MAX_MINUTES = 10_080;

const EFFORTS: readonly ReasoningEffort[] = ["low", "medium", "high", "xhigh", "max"];
const effortOr = (value: unknown, fallback: ReasoningEffort) => EFFORTS.includes(value as ReasoningEffort) ? value as ReasoningEffort : fallback;
const stringOrNull = (value: unknown) => typeof value === "string" && value.trim() ? value : null;
const boolOr = (value: unknown, fallback: boolean) => typeof value === "boolean" ? value : fallback;

export function resolveThreadsSettings(settings: ThreadsSettingsInput | null | undefined): ThreadsSettingsFields {
  const s = settings ?? {};
  const d = THREADS_SETTINGS_DEFAULTS;
  return {
    addProjectBaseDirectory: typeof s.addProjectBaseDirectory === "string" ? s.addProjectBaseDirectory : d.addProjectBaseDirectory,
    cloneIntoHostFolders: boolOr(s.cloneIntoHostFolders, d.cloneIntoHostFolders),
    defaultModelId: stringOrNull(s.defaultModelId),
    fallbackModelId: stringOrNull(s.fallbackModelId),
    fallbackReasoningEffort: effortOr(s.fallbackReasoningEffort, d.fallbackReasoningEffort),
    defaultWorkspaceMode: s.defaultWorkspaceMode === "worktree" ? "worktree" : "local",
    snoozeOptions: normalizeSnoozeRules(s.snoozeOptions, s.snoozePresets),
    resumeAfterUsageLimits: boolOr(s.resumeAfterUsageLimits, d.resumeAfterUsageLimits),
    snoozeUntilUsageReset: boolOr(s.snoozeUntilUsageReset, d.snoozeUntilUsageReset),
    textGenerationAgentId: stringOrNull(s.textGenerationAgentId),
    textGenerationModelId: stringOrNull(s.textGenerationModelId),
    textGenerationReasoningEffort: effortOr(s.textGenerationReasoningEffort, d.textGenerationReasoningEffort),
  };
}

export function permissionChoice(mode: PermissionMode, planMode: boolean): ThreadPermissionChoice {
  return planMode ? "plan" : mode;
}

/** The saved permission and the device's plan-mode default for a choice. */
export function permissionChoicePatch(choice: ThreadPermissionChoice, current: PermissionMode): { mode: PermissionMode; planMode: boolean } {
  return choice === "plan" ? { mode: current, planMode: true } : { mode: choice, planMode: false };
}

export const PERMISSION_CHOICES: readonly (readonly [ThreadPermissionChoice, string])[] = [
  ["auto", "Auto"], ["ask", "Spør først"], ["full", "Full tilgang"], ["plan", "Plan"],
];

export const WORKSPACE_CHOICES: readonly (readonly [WorkspaceMode, string])[] = [
  ["local", "Gjeldende mappe"], ["worktree", "Nytt arbeidstre"],
];

export const EFFORT_LABELS: Record<ReasoningEffort, string> = {
  low: "Lav", medium: "Middels", high: "Høy", xhigh: "Ekstra høy", max: "Maks",
};

/** Adds a tag unless it is empty or already in the catalog (case-insensitive). */
export function addCatalogTag(tags: readonly string[], tag: string): string[] | null {
  const value = tag.trim().slice(0, 128);
  if (!value || tags.some((existing) => existing.toLocaleLowerCase("nb-NO") === value.toLocaleLowerCase("nb-NO"))) return null;
  return [...tags, value];
}

/* ------------------------------------------------------------------------------------------------
 * Search
 * ---------------------------------------------------------------------------------------------- */

export interface ThreadsSearchItem {
  /** Stable key; also the setting's `data-setting` jump target is its label. */
  id: string;
  section: "threads";
  group: string;
  label: string;
  keywords: string;
}

export const THREADS_SEARCH_ITEMS: readonly ThreadsSearchItem[] = Object.freeze([
  { id: "scope", group: "Tråder", label: "Gjelder for", keywords: "omfang prosjekt alle prosjekter scope" },
  { id: "add-project-starts-in", group: "Nye prosjekter", label: "Legg til prosjekt starter i", keywords: "mappe sti hjemmemappe prosjektvelger add project" },
  { id: "clone-into-host-folders", group: "Nye prosjekter", label: "Klon inn i vertsmapper", keywords: "ghq github klon clone eier repo" },
  { id: "model", group: "Nye tråder", label: "Modell", keywords: "standardmodell agent tenkeinnsats effort model" },
  { id: "fallback-model", group: "Nye tråder", label: "Reservemodell", keywords: "fallback kvote reserve leverandør bruksgrense" },
  { id: "permissions", group: "Nye tråder", label: "Tillatelser", keywords: "auto spør først full tilgang plan permissions" },
  { id: "workspace", group: "Nye tråder", label: "Arbeidsområde", keywords: "gjeldende mappe nytt arbeidstre worktree workspace" },
  { id: "snooze-options", group: "Slumre", label: "Slumrevalg", keywords: "slumre snooze i kveld i morgen ukedag meny påminnelse" },
  { id: "resume-after-usage-limits", group: "Bruksgrenser", label: "Fortsett etter bruksgrenser", keywords: "kvote gjenoppta usage limits resume" },
  { id: "snooze-until-limits-reset", group: "Bruksgrenser", label: "Slumre til grenser tilbakestilles", keywords: "kvote slumre tilbakestill reset" },
  { id: "auto-settle-merged", group: "Automatisk avslutning", label: "Avslutt flettede tråder automatisk", keywords: "pull request fletting merge auto-settle ferdig" },
  { id: "auto-settle-inactive", group: "Automatisk avslutning", label: "Avslutt inaktive tråder automatisk", keywords: "inaktiv dager sidepanel auto-settle ferdig" },
  { id: "text-generation-model", group: "Tekstgenerering", label: "Modell for tekstgenerering", keywords: "trådtitler titler generert tekst haiku" },
  { id: "thread-title-instructions", group: "Tekstgenerering", label: "Instruksjoner for trådtitler", keywords: "tittel mal avansert" },
  { id: "idle-compaction", group: "Tekstgenerering", label: "Inaktiv komprimering (minutter)", keywords: "komprimering kontekst minutter avansert" },
  { id: "tag-catalog", group: "Tekstgenerering", label: "Merkelapp-katalog", keywords: "tagger merkelapper etiketter avansert" },
].map((item) => ({ ...item, section: "threads" as const })));
