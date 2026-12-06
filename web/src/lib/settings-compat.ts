/**
 * Web-side seam for the settings, agent-login and storage contract. The fields below are optional on
 * the wire, so the web app compiles against both the current shared types and a server that already
 * declares them, and it falls back to the documented defaults when an older server leaves them out.
 */
import type {
  AgentRuntimeConfig, AgentStatus, AppSettings, PermissionMode, ReasoningEffort,
} from "../../../shared/protocol.ts";

import { COMMANDS } from "./keybindings.ts";

export type Density = "compact" | "comfortable";
export type FontSize = "sm" | "md" | "lg";
export type EditorId = NonNullable<AppSettings["defaultEditor"]>;
export type DriverMode = "native-cli" | "acp" | "demo";
export type AuthMethod = "chatgpt-oauth" | "claude-oauth" | "google-code" | "cli";
export type AuthSessionStatus = "pending" | "awaiting-code" | "completed" | "failed";

export type AgentConfig = AgentRuntimeConfig;

export interface CustomAgent {
  id: string;
  name: string;
  command: string;
  args?: string[];
  envVars?: Record<string, string>;
  description?: string;
}

export interface PreferenceFields {
  density: Density;
  fontSize: FontSize;
  defaultReasoningEffort: ReasoningEffort;
  defaultPermissionMode: PermissionMode;
  autoFoldWork: boolean;
  renderMath: boolean;
  enterToSend: boolean;
  notifyOnComplete: boolean;
  autoSettleOnMerge: boolean;
  defaultEditor: EditorId;
  worktreePrefix: string;
}

export interface CompatSettingsFields extends PreferenceFields {
  agentConfigs: Record<string, AgentConfig>;
  customAgents: CustomAgent[];
}

/** AppSettings as the web app reads it: every new field may be missing on an older server. */
export type ExtendedSettings = AppSettings & Partial<CompatSettingsFields>;
export type SettingsPatch = Partial<ExtendedSettings>;

export type AgentStatusCompat = AgentStatus & {
  accountLabel?: string;
  driverMode?: DriverMode;
  authMethod?: AuthMethod;
};

export interface AuthStartResponse {
  sessionId: string;
  agentId: string;
  method: AuthMethod;
  status: AuthSessionStatus;
  authUrl?: string;
  userCode?: string;
  needsCodePaste: boolean;
  message: string;
}

export interface AuthCodeResponse {
  sessionId: string;
  status: AuthSessionStatus;
  message: string;
}

export interface AuthStatusResponse {
  sessionId: string;
  status: AuthSessionStatus;
  authUrl?: string;
  userCode?: string;
  needsCodePaste: boolean;
  message: string;
  agent?: AgentStatus;
}

export interface StorageStats {
  dbSizeBytes: number;
  projectCount: number;
  threadCount: number;
  activeThreadCount: number;
  archivedThreadCount: number;
  messageCount: number;
  customAgentCount: number;
  appVersion: string;
}

export const PREFERENCE_DEFAULTS: PreferenceFields = {
  density: "comfortable",
  fontSize: "md",
  defaultReasoningEffort: "high",
  defaultPermissionMode: "ask",
  autoFoldWork: true,
  renderMath: true,
  enterToSend: true,
  notifyOnComplete: false,
  autoSettleOnMerge: false,
  defaultEditor: "vscode",
  worktreePrefix: "ac/",
};

const oneOf = <T extends string>(values: readonly T[], value: unknown, fallback: T): T =>
  values.includes(value as T) ? value as T : fallback;

/** Every preference with its documented default; unknown values from the wire fall back safely. */
export function resolvePreferences(settings: Partial<ExtendedSettings> | null | undefined): PreferenceFields {
  const s = settings ?? {};
  const d = PREFERENCE_DEFAULTS;
  return {
    density: oneOf(["compact", "comfortable"], s.density, d.density),
    fontSize: oneOf(["sm", "md", "lg"], s.fontSize, d.fontSize),
    defaultReasoningEffort: oneOf(["low", "medium", "high", "xhigh", "max"], s.defaultReasoningEffort, d.defaultReasoningEffort),
    defaultPermissionMode: oneOf(["ask", "auto", "full"], s.defaultPermissionMode, d.defaultPermissionMode),
    autoFoldWork: typeof s.autoFoldWork === "boolean" ? s.autoFoldWork : d.autoFoldWork,
    renderMath: typeof s.renderMath === "boolean" ? s.renderMath : d.renderMath,
    enterToSend: typeof s.enterToSend === "boolean" ? s.enterToSend : d.enterToSend,
    notifyOnComplete: typeof s.notifyOnComplete === "boolean" ? s.notifyOnComplete : d.notifyOnComplete,
    autoSettleOnMerge: typeof s.autoSettleOnMerge === "boolean" ? s.autoSettleOnMerge : d.autoSettleOnMerge,
    defaultEditor: oneOf(["vscode", "cursor", "zed", "terminal", "antigravity", "neovim"], s.defaultEditor, d.defaultEditor),
    worktreePrefix: typeof s.worktreePrefix === "string" ? s.worktreePrefix : d.worktreePrefix,
  };
}

/** Patched keys that the saved settings did not keep; an older server drops fields it does not know. */
export function droppedSettingKeys(patch: SettingsPatch, saved: unknown): string[] {
  if (!saved || typeof saved !== "object") return [];
  return Object.keys(patch).filter((key) =>
    (patch as Record<string, unknown>)[key] !== undefined && !(key in saved));
}

export const DROPPED_SETTINGS_MESSAGE =
  "Serveren lagret ikke denne innstillingen. Oppdater Agentic Code-serveren for å bruke den.";

export function agentConfigFor(settings: Partial<ExtendedSettings>, agentId: string): AgentConfig {
  return settings.agentConfigs?.[agentId] ?? {};
}

function compactConfig(config: AgentConfig): AgentConfig {
  const result: AgentConfig = {};
  for (const [key, value] of Object.entries(config) as [keyof AgentConfig, AgentConfig[keyof AgentConfig]][]) {
    if (value === undefined) continue;
    if (typeof value === "string" && !value.trim()) continue;
    if (Array.isArray(value) && value.length === 0) continue;
    if (!Array.isArray(value) && value !== null && typeof value === "object" && Object.keys(value).length === 0) continue;
    Object.assign(result, { [key]: typeof value === "string" ? value.trim() : value });
  }
  return result;
}

/** PATCH replaces top-level values, so this returns the full map with one agent's entry merged. */
export function patchAgentConfig(
  settings: Partial<ExtendedSettings>, agentId: string, patch: AgentConfig,
): Pick<CompatSettingsFields, "agentConfigs"> {
  const agentConfigs = { ...settings.agentConfigs };
  const merged = compactConfig({ ...agentConfigs[agentId], ...patch });
  if (Object.keys(merged).length) agentConfigs[agentId] = merged;
  else delete agentConfigs[agentId];
  return { agentConfigs };
}

export function agentDisplayName(settings: Partial<ExtendedSettings>, agent: Pick<AgentStatus, "id" | "name">) {
  return agentConfigFor(settings, agent.id).displayName?.trim() || agent.name;
}

export function authMethodFor(agent: Pick<AgentStatusCompat, "brand" | "authMethod">): AuthMethod {
  if (agent.authMethod) return agent.authMethod;
  switch (agent.brand) {
    case "codex": return "chatgpt-oauth";
    case "claude": return "claude-oauth";
    case "antigravity": return "google-code";
    default: return "cli";
  }
}

export const LOGIN_LABELS: Record<AuthMethod, string> = {
  "chatgpt-oauth": "Logg inn med ChatGPT",
  "claude-oauth": "Logg inn med Claude",
  "google-code": "Logg inn med Google",
  cli: "Test tilkobling",
};

export function driverLabel(agent: Pick<AgentStatusCompat, "driverMode" | "id" | "brand">): "CLI" | "ACP" | "Demo" {
  if (agent.driverMode === "native-cli") return "CLI";
  if (agent.driverMode === "demo" || agent.brand === "demo") return "Demo";
  if (agent.driverMode === "acp") return "ACP";
  return agent.id.startsWith("acp:") || agent.id.startsWith("custom:") ? "ACP" : "CLI";
}

export function loginStateLabel(agent: Pick<AgentStatus, "installed" | "ready" | "authenticated">) {
  if (!agent.installed && !agent.ready) return "Ikke installert";
  return agent.authenticated || agent.ready ? "Innlogget" : "Innlogging kreves";
}

/** Splits launch arguments like a shell would for quotes and spaces, without expanding anything. */
export function parseLaunchArgs(input: string): string[] {
  const args: string[] = [];
  let current = "";
  let quote: "'" | "\"" | null = null;
  let started = false;
  for (let index = 0; index < input.length; index++) {
    const char = input[index];
    if (quote) {
      if (char === quote) quote = null;
      else if (char === "\\" && quote === "\"" && index + 1 < input.length) current += input[++index];
      else current += char;
    } else if (char === "'" || char === "\"") {
      quote = char;
      started = true;
    } else if (/\s/.test(char)) {
      if (started) args.push(current);
      current = "";
      started = false;
    } else if (char === "\\" && index + 1 < input.length) {
      current += input[++index];
      started = true;
    } else {
      current += char;
      started = true;
    }
  }
  if (started) args.push(current);
  return args;
}

export function formatLaunchArgs(args: readonly string[] | undefined): string {
  return (args ?? []).map((arg) => /^[\w@%+=:,./-]+$/.test(arg) ? arg : `"${arg.replace(/(["\\])/g, "\\$1")}"`).join(" ");
}

export const ENV_KEY_PATTERN = /^[A-Za-z_][A-Za-z0-9_]*$/;

export interface EnvRow { key: string; value: string }

/** Validates editable rows and returns the map to save, or the first problem in Norwegian. */
export function envRowsToMap(rows: readonly EnvRow[]): { ok: true; value: Record<string, string> } | { ok: false; error: string } {
  const value: Record<string, string> = {};
  for (const row of rows) {
    const key = row.key.trim();
    if (!key && !row.value) continue;
    if (!ENV_KEY_PATTERN.test(key)) {
      return { ok: false, error: `«${key || "(tomt navn)"}» er ikke et gyldig variabelnavn. Bruk bokstaver, tall og _.` };
    }
    if (key in value) return { ok: false, error: `Variabelen ${key} finnes allerede.` };
    value[key] = row.value;
  }
  return { ok: true, value };
}

export function formatBytes(bytes: number): string {
  const format = (value: number, digits = 1) =>
    new Intl.NumberFormat("nb-NO", { maximumFractionDigits: digits }).format(value);
  if (!Number.isFinite(bytes) || bytes < 0) return "—";
  if (bytes < 1024) return `${format(bytes, 0)} B`;
  if (bytes < 1024 ** 2) return `${format(bytes / 1024)} kB`;
  if (bytes < 1024 ** 3) return `${format(bytes / 1024 ** 2)} MB`;
  return `${format(bytes / 1024 ** 3)} GB`;
}

export { isValidBranchName, slugifyBranch, validateWorktreePrefix, worktreeBranchName } from "../../../shared/worktrees.ts";

export const EDITOR_OPTIONS: readonly (readonly [EditorId, string])[] = [
  ["vscode", "VS Code"], ["cursor", "Cursor"], ["zed", "Zed"], ["antigravity", "Antigravity"], ["neovim", "Neovim"], ["terminal", "Terminal"],
];

export function openInEditorLabel(editor: EditorId) {
  return editor === "terminal" ? "Åpne mappe" : `Åpne i ${EDITOR_OPTIONS.find(([id]) => id === editor)?.[1]}`;
}

const EDITOR_SCHEMES: Partial<Record<EditorId, string>> = { vscode: "vscode", cursor: "cursor", zed: "zed", antigravity: "antigravity" };
const EDITOR_BINARIES: Record<Exclude<EditorId, "terminal">, string> = { vscode: "code", cursor: "cursor", zed: "zed", antigravity: "antigravity", neovim: "nvim" };

/** A deep link for the chosen editor, or undefined for the terminal and relative paths. */
export function editorLink(path: string, editor: EditorId = "vscode") {
  const scheme = EDITOR_SCHEMES[editor];
  if (!scheme) return;
  const normalized = path.replace(/\\/g, "/");
  if (!normalized.startsWith("/") && !/^[A-Za-z]:\//.test(normalized)) return;
  const encoded = normalized.split("/").map((segment, index) =>
    index === 0 && /^[A-Za-z]:$/.test(segment) ? segment : encodeURIComponent(segment)).join("/");
  return `${scheme}://file${encoded.startsWith("/") ? "" : "/"}${encoded}`;
}

export function editorShellCommand(path: string, editor: EditorId = "vscode") {
  const windows = /^[A-Za-z]:[\\/]/.test(path) || path.startsWith("\\\\");
  const quoted = windows ? `'${path.replace(/'/g, "''")}'` : `'${path.replace(/'/g, "'\\''")}'`;
  return editor === "terminal" ? `cd ${quoted}` : `${EDITOR_BINARIES[editor]} -- ${quoted}`;
}

/* ------------------------------------------------------------------------------------------------
 * Settings navigation and search
 * ---------------------------------------------------------------------------------------------- */

export type SettingsSectionId =
  | "general" | "appearance" | "chat" | "diffs" | "shortcuts"
  | "providers" | "tools" | "threads" | "scheduled" | "archive"
  | "projects" | "source-control" | "worktrees"
  | "maintenance" | "labs" | "about";

/** Section IDs from earlier releases that still open the right page (bookmarks, palette history, links). */
export type LegacySettingsSectionId = "agents" | "git" | "storage" | "diagnostics";

export const LEGACY_SECTION_REDIRECTS: Readonly<Record<LegacySettingsSectionId, SettingsSectionId>> = {
  agents: "providers", git: "source-control", storage: "maintenance", diagnostics: "maintenance",
};

export interface SettingsSectionMeta {
  id: SettingsSectionId;
  group: "App" | "Agenter" | "Kode" | "System";
  label: string;
  /** Visible setting labels in the section; search highlights rows whose label matches. */
  settings: readonly string[];
  keywords?: string;
}

export const SHORTCUTS: readonly (readonly [string, string])[] = [
  ["Åpne kommandopaletten", "Ctrl/⌘+K"],
  ["Ny tråd", "Alt+N"],
  ["Åpne innstillinger", "Ctrl/⌘+,"],
  ["Søk i innstillinger", "/"],
  ["Velg modell 1–8 i modellvelgeren", "Alt+1..8"],
  ["Godkjenn forespørsel", "Enter"],
  ["Avslå forespørsel", "Esc"],
  ["Send melding", "Enter eller Ctrl/⌘+Enter"],
  ["Ny linje i skrivefeltet", "Shift+Enter"],
  ["Stopp kjørende svar", "Esc"],
  ["Lukk dialogen", "Esc"],
];

/**
 * The Settings sidebar, mirroring T3 Code. `settings` holds the labels that need no component metadata; the
 * Settings V2 pages add every row from their own `*_SEARCH_ITEMS` through `withSearchItems` (see
 * components/settings/settings-search-index.ts), so global search reaches every row on all 16 pages.
 */
export const SETTINGS_SECTIONS: readonly SettingsSectionMeta[] = [
  { id: "general", group: "App", label: "Generelt", settings: [
    "Grupper tråder etter prosjekt", "Flytt aktive tråder til «Arbeider»-seksjonen", "Standard tenkeinnsats",
  ], keywords: "innboks sidepanel arbeider tenkeinnsats effort resonnering" },
  { id: "appearance", group: "App", label: "Utseende", settings: [],
    keywords: "mørkt lyst system kompakt komfortabel romslig font skrift grensesnittskrift kodeskrift temabibliotek chatbredde komponiststil matematikk latex katex formler kontrast glass" },
  { id: "chat", group: "App", label: "Chat", settings: [],
    keywords: "jobbet tidslinje ctrl enter send varsel lyd notifikasjon oppfølging kø styr steer queue" },
  { id: "diffs", group: "App", label: "Diff og pull requests", settings: [],
    keywords: "split samlet side om side diff kodegjennomgang pull request pr" },
  { id: "shortcuts", group: "App", label: "Tastatursnarveier", settings: COMMANDS.map(command => command.label),
    keywords: "tastatur hurtigtast keybindings" },
  { id: "providers", group: "Agenter", label: "Leverandører", settings: [],
    keywords: "agent codex claude antigravity innlogging chatgpt google miljø env acp cli instans konto" },
  { id: "tools", group: "Agenter", label: "Verktøy og MCP", settings: ["MCP-servere", "Ferdigheter"], keywords: "skills verktøy mcp server" },
  { id: "threads", group: "Agenter", label: "Tråder", settings: [],
    keywords: "standardagent reserveagent fallback kvote feil slumre snooze tittel komprimering tagger" },
  { id: "scheduled", group: "Agenter", label: "Planlagte oppgaver", settings: [],
    keywords: "cron tidsplan automatisering gjentakende oppgave schedule" },
  { id: "archive", group: "Agenter", label: "Arkiv", settings: ["Arkiverte tråder"], keywords: "gjenopprett slett" },
  { id: "projects", group: "Kode", label: "Prosjekter", settings: [], keywords: "mappe skript handlinger tillatelsesnivå" },
  { id: "source-control", group: "Kode", label: "Kildekontroll og saker", settings: ["Git-leverandører"],
    keywords: "github gitlab bitbucket gitea forgejo linear saker issues vs code cursor zed terminal editor selvhostet token flettemetode" },
  { id: "worktrees", group: "Kode", label: "Arbeidstrær", settings: [], keywords: "worktree gren branch opprydding" },
  { id: "maintenance", group: "System", label: "Vedlikehold", settings: [],
    keywords: "lagring eksport json markdown slett arkiv database diagnostikk opprydding logger bakgrunn antigravity-kjøremiljø" },
  { id: "labs", group: "System", label: "Eksperimenter", settings: [], keywords: "labs eksperimenter beta" },
  { id: "about", group: "System", label: "Om", settings: ["Versjon", "Lisens", "Helsesjekk"],
    keywords: "mit github kildekode verktøy installert" },
];

export const SETTINGS_GROUPS = ["App", "Agenter", "Kode", "System"] as const;

/** Old tab IDs from earlier releases still open the right section. */
export function normalizeSectionId(id: string | undefined): SettingsSectionId {
  if (id && Object.hasOwn(LEGACY_SECTION_REDIRECTS, id)) return LEGACY_SECTION_REDIRECTS[id as LegacySettingsSectionId];
  return SETTINGS_SECTIONS.some((section) => section.id === id) ? id as SettingsSectionId : "general";
}

/** One searchable row from a Settings V2 page. */
export interface SettingsSearchEntry {
  label: string;
  keywords?: string | readonly string[];
  detail?: string;
}

/**
 * Sections with extra searchable rows merged in: labels are appended once, and their keywords and details extend the
 * section keywords so a search for any word on a row finds its page.
 */
export function withSearchItems(
  sections: readonly SettingsSectionMeta[], items: Partial<Record<SettingsSectionId, readonly SettingsSearchEntry[]>>,
): SettingsSectionMeta[] {
  return sections.map((section) => {
    const extra = items[section.id] ?? [];
    if (!extra.length) return section;
    const settings = [...new Set([...section.settings, ...extra.map(({ label }) => label)])];
    const words = extra.flatMap(({ keywords }) => typeof keywords === "string" ? [keywords] : keywords ?? []);
    return { ...section, settings, keywords: [section.keywords ?? "", ...words].filter(Boolean).join(" ") };
  });
}

export function normalizeSearch(text: string) {
  return text.normalize("NFKC").toLocaleLowerCase("nb-NO");
}

export function searchTerms(query: string) {
  return normalizeSearch(query).trim().split(/\s+/).filter(Boolean);
}

export function textMatches(text: string, query: string) {
  const terms = searchTerms(query);
  if (!terms.length) return false;
  const haystack = normalizeSearch(text);
  return terms.every((term) => haystack.includes(term));
}

export interface SettingsSearchResult {
  section: SettingsSectionMeta;
  /** Setting labels in the section that match on their own. */
  matches: string[];
}

/** Sections whose name, group, keywords or settings match every term of the query. */
export function searchSettings(query: string, sections: readonly SettingsSectionMeta[] = SETTINGS_SECTIONS): SettingsSearchResult[] {
  const terms = searchTerms(query);
  if (!terms.length) return sections.map((section) => ({ section, matches: [] }));
  return sections.flatMap((section) => {
    const haystack = normalizeSearch([section.group, section.label, section.keywords ?? "", ...section.settings].join(" "));
    if (!terms.every((term) => haystack.includes(term))) return [];
    return [{ section, matches: section.settings.filter((label) => textMatches(label, query)) }];
  });
}


export function rankSettings(query: string, sections: readonly SettingsSectionMeta[] = SETTINGS_SECTIONS) {
  const needle = normalizeSearch(query).trim();
  if (!needle) return [];
  return sections.flatMap(section => [section.label, ...section.settings].flatMap(label => {
    const name = normalizeSearch(label);
    const command = section.id === "shortcuts" && COMMANDS.find(entry => entry.label === label);
    const rank = name === needle ? 0 : name.startsWith(needle) ? 1 : name.includes(needle) ? 2
      : textMatches(label, needle) ? 3 : command && textMatches(command.keys, needle) ? 4
      : label === section.label && textMatches(section.keywords ?? "", needle) ? 5 : undefined;
    return rank === undefined ? [] : [{ section, label, rank }];
  })).sort((a, b) => a.rank - b.rank).slice(0, 25);
}
