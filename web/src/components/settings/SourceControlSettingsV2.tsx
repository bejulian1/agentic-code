/**
 * Kildekontroll og saker: the T3 Code «Source control & issues» settings page in Norwegian Bokmål.
 *
 * Self-contained so SettingsModal can mount it without other changes. Every new setting is optional on the
 * wire and resolves to a documented default, so the page works against servers that do not know the keys yet.
 * Tokens and API keys never live in settings: they go through the secret callbacks, and the page only ever
 * shows the masked hint the server returns.
 */
import { useContext, useId, useState } from "react";
import type { FormEvent, ReactNode } from "react";
import { ChevronDown, Plus, RefreshCw, Trash2 } from "lucide-react";
import type { AgentStatus, Diagnostics, SecretMetadata } from "../../../../shared/protocol.ts";
import { GIT_HOST_CATALOG } from "../../../../shared/git-hosts.ts";
import type { CustomGitHostConfig } from "../../../../shared/git-hosts.ts";
import {
  EDITOR_OPTIONS, resolvePreferences, textMatches, type EditorId, type ExtendedSettings, type SettingsPatch,
} from "../../lib/settings-compat.ts";
import { EditorBrandIcon, GitHostBrandIcon, SiteOrStackIcon } from "../BrandIcons.tsx";
import {
  actionError, buttonClass, Disclosure, errorClass, Highlight, inputClass, outlineButtonClass, PanelSwitch,
  primaryButtonClass, selectClass, SettingRow, SettingsSearchContext, SwitchRow, validateCustomGitHostDraft, type CustomGitHostDraft,
} from "../SettingsPrimitives.tsx";

/* ------------------------------------------------------------------------------------------------
 * Settings contract
 * ---------------------------------------------------------------------------------------------- */

export type MergeMethodPreference = "last-selected" | "merge" | "squash" | "rebase";
export type CommitWritingStyle = "repository" | "conventional" | "concise" | "detailed";
export type SourceControlProviderId = "github" | "gitlab" | "forgejo" | "bitbucket" | "azure-devops";
export type IssueTrackerId = "github-issues" | "linear";

/** New AppSettings keys this page reads and writes. All are optional on the wire. */
export interface SourceControlSettingsFields {
  /** Pull the default branch when the checkout has no local changes or commits. */
  autoPull: boolean;
  /** Strip recognised agent credit lines from merge and squash messages, keeping human co-authors. */
  stripAgentCredits: boolean;
  /** «last-selected» reuses the method chosen most recently on this device. */
  mergeMethodPreference: MergeMethodPreference;
  gitEnabled: boolean;
  sourceControlProviders: Record<SourceControlProviderId, boolean>;
  issueTrackers: Record<IssueTrackerId, boolean>;
  commitWritingStyle: CommitWritingStyle;
  reviewGuides: boolean;
  followPrTemplates: boolean;
  sourceControlWriterModelEnabled: boolean;
  /** Full agent ID, a slash, then the provider's model ID, as in favoriteModels. */
  sourceControlWriterModel: string | null;
}

export const SOURCE_CONTROL_SETTING_KEYS = [
  "autoPull", "stripAgentCredits", "mergeMethodPreference", "gitEnabled", "sourceControlProviders", "issueTrackers",
  "commitWritingStyle", "reviewGuides", "followPrTemplates", "sourceControlWriterModelEnabled", "sourceControlWriterModel",
] as const satisfies readonly (keyof SourceControlSettingsFields)[];

export type SourceControlSettings = ExtendedSettings & Partial<SourceControlSettingsFields>;
export type SourceControlSettingsPatch = SettingsPatch & Partial<SourceControlSettingsFields>;

export const SOURCE_CONTROL_DEFAULTS: SourceControlSettingsFields = {
  autoPull: false,
  stripAgentCredits: false,
  mergeMethodPreference: "last-selected",
  gitEnabled: true,
  sourceControlProviders: { github: true, gitlab: false, forgejo: false, bitbucket: false, "azure-devops": false },
  issueTrackers: { "github-issues": true, linear: false },
  commitWritingStyle: "repository",
  reviewGuides: false,
  followPrTemplates: true,
  sourceControlWriterModelEnabled: false,
  sourceControlWriterModel: null,
};

export const MERGE_METHOD_OPTIONS: readonly (readonly [MergeMethodPreference, string])[] = [
  ["last-selected", "Sist valgte"], ["merge", "Flett (Merge)"], ["squash", "Slå sammen (Squash)"], ["rebase", "Rebase"],
];

export const COMMIT_STYLE_OPTIONS: readonly (readonly [CommitWritingStyle, string])[] = [
  ["repository", "Repositoriets konvensjoner"], ["conventional", "Conventional Commits"], ["concise", "Kortfattet"], ["detailed", "Detaljert"],
];

/** Editors offered here, in T3 order; the full list stays in settings-compat. */
const EDITOR_CHOICES: readonly EditorId[] = ["vscode", "cursor", "zed", "neovim", "terminal"];

/**
 * Secret store keys. Values are write-only from the browser; only SecretMetadata comes back. The GitHub token uses the
 * server's `git.<host>.token` key, so pull request lists, details, merges and check reruns run with it.
 */
export const SOURCE_CONTROL_SECRET_KEYS = {
  github: "git.github.com.token",
  gitlab: "sourceControl.gitlab.token",
  forgejo: "sourceControl.forgejo.token",
  bitbucket: "sourceControl.bitbucket.token",
  "azure-devops": "sourceControl.azureDevops.token",
  linear: "issues.linear.apiKey",
} as const satisfies Record<SourceControlProviderId | "linear", string>;

const oneOf = <T extends string>(values: readonly (readonly [T, string])[], value: unknown, fallback: T): T =>
  values.some(([key]) => key === value) ? value as T : fallback;
const bool = (value: unknown, fallback: boolean) => typeof value === "boolean" ? value : fallback;
function flags<K extends string>(defaults: Record<K, boolean>, value: unknown): Record<K, boolean> {
  const source = value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
  return Object.fromEntries(Object.entries(defaults).map(([key, fallback]) =>
    [key, bool(Object.hasOwn(source, key) ? source[key] : undefined, fallback as boolean)])) as Record<K, boolean>;
}

/** Every source-control setting with its default. Unknown wire values fall back safely. */
export function resolveSourceControlSettings(settings: Partial<SourceControlSettings> | null | undefined): SourceControlSettingsFields {
  const s = settings ?? {};
  const d = SOURCE_CONTROL_DEFAULTS;
  // Older servers only know mergeMethod; an explicit method there still counts as the user's choice.
  const legacyMerge = oneOf(MERGE_METHOD_OPTIONS, s.mergeMethod, d.mergeMethodPreference);
  return {
    autoPull: bool(s.autoPull, d.autoPull),
    stripAgentCredits: bool(s.stripAgentCredits, d.stripAgentCredits),
    mergeMethodPreference: oneOf(MERGE_METHOD_OPTIONS, s.mergeMethodPreference, legacyMerge),
    gitEnabled: bool(s.gitEnabled, d.gitEnabled),
    sourceControlProviders: flags(d.sourceControlProviders, s.sourceControlProviders),
    issueTrackers: flags(d.issueTrackers, s.issueTrackers),
    commitWritingStyle: oneOf(COMMIT_STYLE_OPTIONS, s.commitWritingStyle, d.commitWritingStyle),
    reviewGuides: bool(s.reviewGuides, d.reviewGuides),
    followPrTemplates: bool(s.followPrTemplates, d.followPrTemplates),
    sourceControlWriterModelEnabled: bool(s.sourceControlWriterModelEnabled, d.sourceControlWriterModelEnabled),
    sourceControlWriterModel: typeof s.sourceControlWriterModel === "string" && s.sourceControlWriterModel.includes("/")
      ? s.sourceControlWriterModel : d.sourceControlWriterModel,
  };
}

/** The patch for a merge method choice; an explicit method also updates the legacy mergeMethod key. */
export function mergeMethodPatch(value: MergeMethodPreference): SourceControlSettingsPatch {
  return value === "last-selected" ? { mergeMethodPreference: value } : { mergeMethodPreference: value, mergeMethod: value };
}

/* ------------------------------------------------------------------------------------------------
 * Tool detection
 * ---------------------------------------------------------------------------------------------- */

export interface CliProbe {
  available: boolean;
  version: string | null;
  /** null or missing when the CLI cannot report its sign-in state. */
  authenticated?: boolean | null;
}

/** What the server found. Diagnostics from /diagnostics fits as-is; the extra CLIs are optional. */
export interface SourceControlDiagnostics {
  gitVersion?: string | null;
  gh?: CliProbe;
  glab?: CliProbe;
  fj?: CliProbe;
  gt?: CliProbe;
  tea?: CliProbe;
  az?: CliProbe;
}

/** `gh auth status --json` first shipped in 2.81.0; older builds cannot report the sign-in state. */
export const GH_MIN_AUTH_STATUS_VERSION = "2.81.0";

/** The first dotted version in a string such as «gh version 2.46.0 (2025-12-13 Ubuntu 2.46.0-4)». */
export function parseVersion(text: string | null | undefined): number[] | null {
  const match = text ? /(\d+)\.(\d+)(?:\.(\d+))?/.exec(text) : null;
  return match ? [Number(match[1]), Number(match[2]), Number(match[3] ?? 0)] : null;
}

/** Negative when a is older than b, 0 when equal, positive when newer. Unparseable versions sort first. */
export function compareVersions(a: string | null | undefined, b: string | null | undefined): number {
  const left = parseVersion(a);
  const right = parseVersion(b);
  if (!left || !right) return left ? 1 : right ? -1 : 0;
  for (let index = 0; index < 3; index++) if (left[index] !== right[index]) return left[index] - right[index];
  return 0;
}

/** The version line as the CLI prints it, e.g. «git version 2.53.0». */
export function versionLabel(command: string, version: string | null | undefined): string | null {
  const text = version?.trim();
  if (!text) return null;
  return text.toLocaleLowerCase("en").startsWith(`${command} version`) ? text : `${command} version ${text}`;
}

export type ProviderTone = "ready" | "warning" | "missing" | "unknown";
export interface ProviderStatus {
  tone: ProviderTone;
  /** Help text; `backticks` mark commands. */
  text: string;
  /** Mono version line next to the name. */
  version: string | null;
  badge: string | null;
  /** The provider can be used for issues, pull requests or links. */
  configured: boolean;
}

interface ProviderMeta {
  id: SourceControlProviderId;
  name: string;
  icon: string;
  /** CLIs that work for this provider, in order of preference. */
  clis: readonly (keyof Omit<SourceControlDiagnostics, "gitVersion">)[];
  install: string;
  auth: string;
  tokenLabel: string;
  tokenHelp: string;
}

export const SOURCE_CONTROL_PROVIDERS: readonly ProviderMeta[] = [
  {
    id: "github", name: "GitHub", icon: "github", clis: ["gh"],
    install: "Installer GitHub CLI (`gh`) fra https://cli.github.com, og kjør `gh auth login`.",
    auth: "Kjør `gh auth login` for å logge inn.",
    tokenLabel: "GitHub-token", tokenHelp: "Personlig tilgangstoken med omfangene repo og read:org.",
  },
  {
    id: "gitlab", name: "GitLab", icon: "gitlab", clis: ["glab"],
    install: "Installer GitLab-kommandolinjeverktøyet (`glab`) fra https://gitlab.com/gitlab-org/cli eller med pakkebehandleren din (for eksempel `brew install glab`).",
    auth: "Kjør `glab auth login` for å logge inn.",
    tokenLabel: "GitLab-token", tokenHelp: "Personlig tilgangstoken med omfanget api.",
  },
  {
    id: "forgejo", name: "Forgejo / Gitea", icon: "forgejo", clis: ["fj", "gt", "tea"],
    install: "Installer `fj` 0.6 eller nyere fra https://codeberg.org/forgejo-contrib/forgejo-cli og kjør `fj --host <server-url> auth add-token`, eller installer `gt` 2.0 eller nyere fra https://gitea.com/gitea/cli og kjør `gt auth login --host <server-url>` for hver Forgejo- eller Gitea-server.",
    auth: "Kjør `fj --host <server-url> auth add-token` eller `gt auth login --host <server-url>` for hver server.",
    tokenLabel: "Forgejo/Gitea-token", tokenHelp: "Tilgangstoken med lese- og skrivetilgang til repositorier og saker.",
  },
  {
    id: "bitbucket", name: "Bitbucket", icon: "bitbucket", clis: [],
    install: "Legg til et Bitbucket-token nedenfor.",
    auth: "Legg til et Bitbucket-token nedenfor.",
    tokenLabel: "Bitbucket-token", tokenHelp: "API-token eller app-passord med lesetilgang til repositorier og pull requests.",
  },
  {
    id: "azure-devops", name: "Azure DevOps", icon: "azure-devops", clis: ["az"],
    install: "Installer Azure-kommandolinjeverktøyene (`az`), og slå på Azure DevOps-støtte med `az extension add --name azure-devops`.",
    auth: "Kjør `az devops login` for å logge inn.",
    tokenLabel: "Azure DevOps-token", tokenHelp: "Personlig tilgangstoken (PAT) med omfanget Code (Read & Write).",
  },
];

/** Status line for one provider card, from the CLI probe and any saved token. */
export function providerStatus(
  provider: Pick<ProviderMeta, "id" | "clis" | "install" | "auth">,
  diagnostics: SourceControlDiagnostics | null | undefined,
  token: SecretMetadata | null | undefined,
): ProviderStatus {
  const tokenText = token ? ` Token lagret (${token.hint}).` : "";
  if (provider.clis.length === 0) {
    return token
      ? { tone: "ready", text: `Tilgjengelig.${tokenText}`, version: null, badge: null, configured: true }
      : { tone: "warning", text: `Tilgjengelig. ${provider.auth}`, version: null, badge: "Ikke autentisert", configured: false };
  }
  const probes = provider.clis.map((cli) => [cli, diagnostics?.[cli]] as const);
  const found = probes.find(([, probe]) => probe?.available);
  if (!found) {
    const checked = !!diagnostics && probes.some(([, probe]) => probe);
    if (token) return { tone: "ready", text: `Bruker lagret token.${tokenText}`, version: null, badge: null, configured: true };
    return checked
      ? { tone: "missing", text: `Ikke tilgjengelig på denne serveren: ${provider.install}`, version: null, badge: null, configured: false }
      : { tone: "unknown", text: `Ikke sjekket ennå. ${provider.install}`, version: null, badge: null, configured: false };
  }
  const [cli, probe] = found;
  const version = versionLabel(cli, probe!.version);
  if (cli === "gh" && probe!.authenticated == null && compareVersions(probe!.version, GH_MIN_AUTH_STATUS_VERSION) < 0) {
    return {
      tone: token ? "ready" : "warning", version, badge: null, configured: !!token,
      text: "Kunne ikke verifisere GitHub. GitHub CLI er for gammel til å rapportere innloggingsstatus. Oppdater `gh` til "
        + `${GH_MIN_AUTH_STATUS_VERSION} eller nyere (for eksempel \`brew upgrade gh\`) og søk på nytt.${tokenText}`,
    };
  }
  if (probe!.authenticated === false && !token) {
    return { tone: "warning", text: `Ikke logget inn. ${provider.auth}`, version, badge: "Ikke autentisert", configured: false };
  }
  return {
    tone: "ready", version, badge: null, configured: true,
    text: probe!.authenticated ? `Tilgjengelig og logget inn.${tokenText}` : `Tilgjengelig.${tokenText}`,
  };
}

/* ------------------------------------------------------------------------------------------------
 * Search metadata
 * ---------------------------------------------------------------------------------------------- */

export interface SourceControlSearchItem {
  /** Stable anchor; the row carries the label in data-setting for search jumps. */
  id: string;
  label: string;
  group: "Repositorier" | "Versjonskontroll" | "Kildekontroll-leverandører" | "Saksystemer" | "Commits og pull requests";
  keywords: string;
}

export const SOURCE_CONTROL_SEARCH_ITEMS: readonly SourceControlSearchItem[] = [
  { id: "scope", label: "Gjelder for", group: "Repositorier", keywords: "prosjekt omfang alle prosjekter scope" },
  { id: "auto-pull", label: "Pull automatisk", group: "Repositorier", keywords: "pull fetch standardgren oppdater auto" },
  { id: "strip-agent-credits", label: "Fjern agent-kreditering ved fletting", group: "Repositorier", keywords: "co-authored-by medforfatter kreditering squash merge" },
  { id: "merge-method", label: "Standard flettemetode", group: "Repositorier", keywords: "merge squash rebase flett sist valgte" },
  { id: "default-editor", label: "Standard editor", group: "Repositorier", keywords: "vs code cursor zed neovim terminal editor åpne" },
  { id: "git", label: "Git", group: "Versjonskontroll", keywords: "git versjon installert" },
  { id: "jujutsu", label: "Jujutsu", group: "Versjonskontroll", keywords: "jj jujutsu kommer snart" },
  { id: "github", label: "GitHub", group: "Kildekontroll-leverandører", keywords: "gh cli token pull request" },
  { id: "gitlab", label: "GitLab", group: "Kildekontroll-leverandører", keywords: "glab merge request token" },
  { id: "forgejo", label: "Forgejo / Gitea", group: "Kildekontroll-leverandører", keywords: "fj gt tea codeberg selvhostet" },
  { id: "bitbucket", label: "Bitbucket", group: "Kildekontroll-leverandører", keywords: "atlassian token app-passord" },
  { id: "azure-devops", label: "Azure DevOps", group: "Kildekontroll-leverandører", keywords: "az microsoft pat token" },
  { id: "custom-hosts", label: "Egne selvhostede Git-verter", group: "Kildekontroll-leverandører", keywords: "selvhostet enterprise gitea gerrit vert instans" },
  { id: "github-issues", label: "GitHub-saker", group: "Saksystemer", keywords: "issues saker github" },
  { id: "linear", label: "Linear", group: "Saksystemer", keywords: "linear api-nøkkel saker issues" },
  { id: "commit-style", label: "Skriving av commits og pull requests", group: "Commits og pull requests", keywords: "commit-melding conventional commits kortfattet detaljert pr-tekst" },
  { id: "review-guides", label: "Gjennomgangsguider (beta)", group: "Commits og pull requests", keywords: "guide gjennomgang review beta" },
  { id: "pr-templates", label: "Følg pull request-maler", group: "Commits og pull requests", keywords: "mal template pull request" },
  { id: "writer-model", label: "Skribentmodell for kildekontroll", group: "Commits og pull requests", keywords: "modell commit-melding grennavn tekstgenerering" },
];

/* ------------------------------------------------------------------------------------------------
 * Component
 * ---------------------------------------------------------------------------------------------- */

export interface SourceControlScopeProject { id: string; name: string }

export interface SourceControlSettingsV2Props {
  settings: SourceControlSettings;
  /** Persists a settings patch. Return false (or throw) when it was not saved. */
  onSave: (patch: SourceControlSettingsPatch) => unknown | Promise<unknown>;
  /** Live detection, e.g. the server's Diagnostics. Missing means not checked yet. */
  diagnostics?: SourceControlDiagnostics | Pick<Diagnostics, "gitVersion" | "gh"> | null;
  /** Re-runs detection; the header button is disabled without it. */
  onRescan?: () => unknown | Promise<unknown>;
  /** Masked secret hints. Falls back to settings.secretMetadata. */
  secrets?: Record<string, SecretMetadata>;
  /** Stores a token or API key on the server. Without it the token fields are read-only. */
  onSaveSecret?: (key: string, value: string) => Promise<SecretMetadata | unknown>;
  onDeleteSecret?: (key: string) => Promise<unknown>;
  /** Agents whose models can write commit messages and pull request text. */
  agents?: readonly Pick<AgentStatus, "id" | "name" | "models">[];
  projects?: readonly SourceControlScopeProject[];
  /**
   * "all" or a project ID. Uncontrolled when omitted. The page does not store project overrides itself: when the
   * scope changes, the parent passes the settings and onSave for that project.
   */
  scope?: string;
  onScopeChange?: (scope: string) => void;
  busy?: boolean;
  /** Opens «Avansert» on mount, e.g. when a search result jumps to one of its rows. */
  initialAdvancedOpen?: boolean;
}

const ADVANCED_LABELS = ["Følg pull request-maler", "Skribentmodell for kildekontroll"] as const;

type Secrets = Record<string, SecretMetadata | null>;

export function SourceControlSettingsV2({
  settings, onSave, diagnostics, onRescan, secrets, onSaveSecret, onDeleteSecret, agents = [], projects = [],
  scope: controlledScope, onScopeChange, busy: externalBusy = false, initialAdvancedOpen = false,
}: SourceControlSettingsV2Props) {
  const id = useId();
  const values = resolveSourceControlSettings(settings);
  const editor = resolvePreferences(settings).defaultEditor;
  const [localScope, setLocalScope] = useState("all");
  const scope = controlledScope ?? localScope;
  const [pending, setPending] = useState<string | null>(null);
  const [scanning, setScanning] = useState(false);
  const [error, setError] = useState("");
  const [expanded, setExpanded] = useState<string | null>(null);
  const [advanced, setAdvanced] = useState(initialAdvancedOpen);
  const query = useContext(SettingsSearchContext);
  // A search hit inside «Avansert» must be visible, so matching rows open the disclosure.
  const advancedOpen = advanced || ADVANCED_LABELS.some((label) => textMatches(label, query));
  const [addingHost, setAddingHost] = useState(false);
  const [savedSecrets, setSavedSecrets] = useState<Secrets>({});
  const busy = externalBusy || pending !== null;
  const probes = (diagnostics ?? null) as SourceControlDiagnostics | null;
  const customHosts = settings.customGitHosts ?? [];

  const secretFor = (key: string): SecretMetadata | null => {
    if (Object.hasOwn(savedSecrets, key)) return savedSecrets[key];
    return (secrets ?? settings.secretMetadata ?? {})[key] ?? null;
  };

  async function save(key: string, patch: SourceControlSettingsPatch) {
    setPending(key);
    setError("");
    try {
      const result = await onSave(patch);
      if (result === false) throw new Error("Innstillingen ble ikke lagret. Prøv igjen.");
      return true;
    } catch (failure) {
      setError(actionError(failure));
      return false;
    } finally {
      setPending(null);
    }
  }

  async function rescan() {
    if (!onRescan) return;
    setScanning(true);
    setError("");
    try { await onRescan(); } catch (failure) { setError(actionError(failure)); } finally { setScanning(false); }
  }

  const secretActions = {
    canSave: !!onSaveSecret,
    async save(key: string, value: string) {
      const result = await onSaveSecret!(key, value);
      const hint = result && typeof result === "object" && "hint" in result && typeof result.hint === "string"
        ? result.hint : value.length > 4 ? `•••${value.slice(-4)}` : "•••";
      setSavedSecrets((current) => ({ ...current, [key]: { configured: true, hint } }));
    },
    remove: onDeleteSecret ? async (key: string) => {
      await onDeleteSecret(key);
      setSavedSecrets((current) => ({ ...current, [key]: null }));
    } : undefined,
  };

  const statuses = Object.fromEntries(SOURCE_CONTROL_PROVIDERS.map((provider) =>
    [provider.id, providerStatus(provider, probes, secretFor(SOURCE_CONTROL_SECRET_KEYS[provider.id]))])) as Record<SourceControlProviderId, ProviderStatus>;
  const githubReady = statuses.github.configured || !!probes?.gh?.available;
  const linearKey = secretFor(SOURCE_CONTROL_SECRET_KEYS.linear);

  const writerModels = agents.flatMap((agent) => agent.models.map((model) => ({
    value: `${agent.id}/${model.id}`, label: `${agent.name} · ${model.name}`,
  })));
  const writerModel = values.sourceControlWriterModel && writerModels.some(({ value }) => value === values.sourceControlWriterModel)
    ? values.sourceControlWriterModel : "";

  const toggle = (key: string) => setExpanded(expanded === key ? null : key);
  const providerPatch = (providerId: SourceControlProviderId, enabled: boolean) =>
    ({ sourceControlProviders: { ...values.sourceControlProviders, [providerId]: enabled } });

  return (
    <div className="t3-settings-stack" data-settings-module="source-control-v2">
      <div className="flex flex-wrap items-center gap-2 px-1 text-sm text-muted" data-setting="Gjelder for">
        <label htmlFor={`${id}-scope`}><Highlight text="Gjelder for" /></label>
        <select id={`${id}-scope`} className={`${selectClass} w-auto font-medium`} value={scope}
          onChange={(event) => { setLocalScope(event.target.value); onScopeChange?.(event.target.value); }}>
          <option value="all">Alle prosjekter</option>
          {projects.map((project) => <option key={project.id} value={project.id}>{project.name}</option>)}
        </select>
        {scope !== "all" && <span>Prosjektet arver resten fra de globale innstillingene.</span>}
      </div>

      {error && <p role="alert" className={errorClass}>{error}</p>}

      <Section title="Repositorier">
        <SwitchRow label="Pull automatisk" checked={values.autoPull} disabled={busy}
          detail="Holder standardgrenen oppdatert når arbeidsmappen ikke har lokale endringer eller commits. Prosjekter kan overstyre dette."
          onChange={(autoPull) => void save("autoPull", { autoPull })} />
        <SwitchRow label="Fjern agent-kreditering ved fletting" checked={values.stripAgentCredits} disabled={busy}
          detail="Fjerner gjenkjente agent-krediteringslinjer fra flette- og squash-meldinger, og beholder menneskelige medforfattere. Gjelder også automatisk fletting, men ikke flettekøer, stablede flettinger eller eksisterende commits."
          onChange={(stripAgentCredits) => void save("stripAgentCredits", { stripAgentCredits })} />
        <SettingRow label="Standard flettemetode" htmlFor={`${id}-merge`}
          detail="Pull requests starter med denne metoden. «Sist valgte» gjenbruker det du valgte sist på denne enheten.">
          <select id={`${id}-merge`} className={selectClass} value={values.mergeMethodPreference} disabled={busy}
            onChange={(event) => void save("mergeMethod", mergeMethodPatch(event.target.value as MergeMethodPreference))}>
            {MERGE_METHOD_OPTIONS.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
          </select>
        </SettingRow>
        <SettingRow label="Standard editor" htmlFor={`${id}-editor`} detail="Brukes av «Åpne i editor» i arbeidsområdet.">
          <EditorBrandIcon editor={editor} />
          <select id={`${id}-editor`} className={selectClass} value={editor} disabled={busy}
            onChange={(event) => void save("defaultEditor", { defaultEditor: event.target.value as EditorId })}>
            {EDITOR_OPTIONS.filter(([value]) => EDITOR_CHOICES.includes(value) || value === editor)
              .map(([value, label]) => <option key={value} value={value}>{label}</option>)}
          </select>
        </SettingRow>
      </Section>

      <Section title="Versjonskontroll" actions={
        <button type="button" className="t3-icon-button" aria-label="Søk etter verktøy på nytt" title="Søk på nytt"
          disabled={!onRescan || scanning} aria-busy={scanning || undefined} onClick={() => void rescan()}>
          <RefreshCw size={14} aria-hidden="true" className={scanning ? "animate-spin" : undefined} />
        </button>
      }>
        <ToolRow name="Git" icon={<GitMark />} tone={probes?.gitVersion ? "ready" : probes ? "missing" : "unknown"}
          version={versionLabel("git", probes?.gitVersion)}
          detail={probes?.gitVersion ? "Tilgjengelig" : probes ? "Ikke funnet. Installer Git fra https://git-scm.com og søk på nytt." : "Ikke sjekket ennå."}>
          <PanelSwitch label="Git" checked={values.gitEnabled} disabled={busy}
            onChange={(gitEnabled) => void save("gitEnabled", { gitEnabled })} />
        </ToolRow>
        <ToolRow name="Jujutsu" icon={<JujutsuMark />} tone="unknown" badge={<SoonBadge />}
          detail="Støtte for Jujutsu kommer snart." />
      </Section>

      <Section title="Kildekontroll-leverandører">
        {SOURCE_CONTROL_PROVIDERS.map((provider) => {
          const status = statuses[provider.id];
          const key = SOURCE_CONTROL_SECRET_KEYS[provider.id];
          const panelId = `${id}-${provider.id}-panel`;
          return (
            <ToolRow key={provider.id} name={provider.name} tone={status.tone} version={status.version}
              icon={<GitHostBrandIcon icon={provider.icon} size={17} />}
              badge={status.badge ? <StatusBadge text={status.badge} /> : null}
              detail={<CodeText text={status.text} />}
              expanded={expanded === provider.id} panelId={panelId} onExpand={() => toggle(provider.id)}
              panel={
                <div className="grid gap-3">
                  {status.tone !== "ready" && provider.clis.length > 0 && <p className="t3-muted"><CodeText text={provider.auth} /></p>}
                  <SecretField secretKey={key} label={provider.tokenLabel} help={provider.tokenHelp}
                    metadata={secretFor(key)} actions={secretActions} onError={setError} />
                </div>
              }>
              <PanelSwitch label={`Bruk ${provider.name}`} checked={values.sourceControlProviders[provider.id]} disabled={busy}
                onChange={(enabled) => void save(`provider:${provider.id}`, providerPatch(provider.id, enabled))} />
            </ToolRow>
          );
        })}
        <ToolRow name="Egne selvhostede Git-verter" tone={customHosts.length ? "ready" : "unknown"}
          icon={<GitHostBrandIcon icon="gitea" size={17} />}
          detail={customHosts.length
            ? `${customHosts.length} ${customHosts.length === 1 ? "vert" : "verter"} registrert. Lenker og gjennomganger gjenkjennes på disse adressene.`
            : "GitHub Enterprise, GitLab Self-Managed, Gitea, Forgejo eller Gerrit på egne adresser."}
          expanded={expanded === "custom-hosts"} panelId={`${id}-hosts-panel`} onExpand={() => toggle("custom-hosts")}
          panel={
            <div className="grid gap-2">
              {customHosts.length > 0 && (
                <ul className="grid gap-1.5">
                  {customHosts.map((host) => {
                    const meta = GIT_HOST_CATALOG.find(({ id: hostId }) => hostId === host.hostId);
                    return (
                      <li key={host.id} className="flex items-center gap-2 rounded-md bg-raised px-2 py-1.5">
                        <GitHostBrandIcon icon={host.iconVariant ?? meta?.icon ?? host.hostId} size={15} />
                        <div className="min-w-0 flex-1 text-sm">
                          <p className="break-words font-medium">{host.name ?? meta?.name ?? host.hostId}</p>
                          <p className="break-all text-xs text-muted">{host.webBaseUrl}{host.sshHost ? ` · SSH ${host.sshHost}` : ""}</p>
                        </div>
                        <button type="button" className={buttonClass} disabled={busy}
                          aria-label={`Fjern ${host.name ?? host.webBaseUrl}`}
                          onClick={() => void save("customGitHosts", { customGitHosts: customHosts.filter(({ id: hostId }) => hostId !== host.id) })}>
                          <Trash2 size={15} aria-hidden="true" />
                        </button>
                      </li>
                    );
                  })}
                </ul>
              )}
              {addingHost ? (
                <CustomHostForm id={`${id}-host-form`} existing={customHosts} busy={busy} onCancel={() => setAddingHost(false)}
                  onAdd={async (value) => {
                    if (await save("customGitHosts", { customGitHosts: [...customHosts, { id: crypto.randomUUID(), ...value }] })) setAddingHost(false);
                  }} />
              ) : (
                <button type="button" className={`${outlineButtonClass} justify-self-start`} onClick={() => setAddingHost(true)}>
                  <Plus size={14} aria-hidden="true" /> Legg til egen vert
                </button>
              )}
            </div>
          } />
      </Section>

      <Section title="Saksystemer">
        <ToolRow name="GitHub-saker" tone={githubReady ? "ready" : "unknown"} icon={<GitHostBrandIcon icon="github" size={17} />}
          detail={githubReady ? "List og koble GitHub-saker til tråder." : "Krever GitHub CLI (`gh`) eller et lagret GitHub-token."}>
          <PanelSwitch label="Bruk GitHub-saker" checked={githubReady && values.issueTrackers["github-issues"]} disabled={busy || !githubReady}
            onChange={(enabled) => void save("issues:github", { issueTrackers: { ...values.issueTrackers, "github-issues": enabled } })} />
        </ToolRow>
        <ToolRow name="Linear" tone={linearKey ? "ready" : "unknown"} icon={<SiteOrStackIcon name="linear" size={17} />}
          detail={linearKey ? `Tilkoblet. API-nøkkel lagret (${linearKey.hint}).` : "Ikke tilkoblet. Legg til din personlige API-nøkkel for å liste sakene dine."}
          expanded={expanded === "linear"} panelId={`${id}-linear-panel`} onExpand={() => toggle("linear")}
          panel={
            <SecretField secretKey={SOURCE_CONTROL_SECRET_KEYS.linear} label="Personlig API-nøkkel for Linear"
              help="Lag en nøkkel under Settings → Security & access → Personal API keys i Linear. Nøkkelen lagres på serveren, og her vises bare de siste tegnene."
              placeholder="lin_api_…" metadata={linearKey} actions={secretActions} onError={setError} />
          }>
          <PanelSwitch label="Bruk Linear" checked={!!linearKey && values.issueTrackers.linear} disabled={busy || !linearKey}
            onChange={(enabled) => void save("issues:linear", { issueTrackers: { ...values.issueTrackers, linear: enabled } })} />
        </ToolRow>
      </Section>

      <Section title="Commits og pull requests">
        <SettingRow label="Skriving av commits og pull requests" htmlFor={`${id}-style`}
          detail="Commit-meldinger og titler og beskrivelser for pull requests følger historikken i hvert prosjekt.">
          <select id={`${id}-style`} className={selectClass} value={values.commitWritingStyle} disabled={busy}
            onChange={(event) => void save("commitWritingStyle", { commitWritingStyle: event.target.value as CommitWritingStyle })}>
            {COMMIT_STYLE_OPTIONS.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
          </select>
        </SettingRow>
        <SwitchRow label="Gjennomgangsguider (beta)" checked={values.reviewGuides} disabled={busy}
          detail="Legg til en Guide-fane på pull requests der en agent forklarer endringene og peker ut beslutninger som trenger gjennomgang."
          onChange={(reviewGuides) => void save("reviewGuides", { reviewGuides })} />
        <div className="t3-setting-row py-1">
          <Disclosure open={advancedOpen} label="Avansert" controls={`${id}-advanced`} onToggle={() => setAdvanced(!advancedOpen)} />
        </div>
        {advancedOpen && <div id={`${id}-advanced`} className="grid border-t border-[color:var(--t3-line)]">
          <SwitchRow label="Følg pull request-maler" checked={values.followPrTemplates} disabled={busy}
            detail="Bruk repositoriets mal for pull requests når den finnes."
            onChange={(followPrTemplates) => void save("followPrTemplates", { followPrTemplates })} />
          <SettingRow label="Skribentmodell for kildekontroll" htmlFor={`${id}-writer`}
            detail="Modell for commit-meldinger, pull request-tekst og navn på grener eller bokmerker. Når den er av, brukes tekstgenereringsmodellen som er satt opp for dette miljøet.">
            <select id={`${id}-writer`} className={selectClass} value={writerModel}
              disabled={busy || !values.sourceControlWriterModelEnabled || writerModels.length === 0}
              onChange={(event) => void save("sourceControlWriterModel", { sourceControlWriterModel: event.target.value || null })}>
              <option value="">{writerModels.length ? "Velg modell" : "Ingen modeller funnet"}</option>
              {writerModels.map(({ value, label }) => <option key={value} value={value}>{label}</option>)}
            </select>
            <PanelSwitch label="Bruk egen skribentmodell" checked={values.sourceControlWriterModelEnabled} disabled={busy}
              onChange={(enabled) => void save("sourceControlWriterModelEnabled", { sourceControlWriterModelEnabled: enabled })} />
          </SettingRow>
        </div>}
      </Section>
    </div>
  );
}

export default SourceControlSettingsV2;

/* ------------------------------------------------------------------------------------------------
 * Building blocks
 * ---------------------------------------------------------------------------------------------- */

function Section({ title, actions, children }: { title: string; actions?: ReactNode; children: ReactNode }) {
  const headingId = useId();
  return (
    <section aria-labelledby={headingId} className="grid gap-2" data-setting={title}>
      <div className="flex min-h-8 items-center justify-between gap-2 px-1">
        <h3 id={headingId} className="text-[0.95rem] font-semibold tracking-tight"><Highlight text={title} /></h3>
        {actions}
      </div>
      <div className="t3-settings-card gap-0 py-1.5">{children}</div>
    </section>
  );
}

const DOT: Record<ProviderTone, string> = {
  ready: "bg-emerald-500", warning: "bg-amber-500", missing: "bg-muted/60", unknown: "bg-muted/60",
};
const TONE_LABEL: Record<ProviderTone, string> = {
  ready: "Klar", warning: "Trenger oppsett", missing: "Ikke installert", unknown: "Ukjent status",
};

/** A tool or provider: status dot on the mark, name, mono version, help text, then chevron and switch. */
function ToolRow({ name, icon, tone, version, badge, detail, children, expanded, panelId, onExpand, panel }: {
  name: string; icon: ReactNode; tone: ProviderTone; version?: string | null; badge?: ReactNode; detail: ReactNode;
  children?: ReactNode; expanded?: boolean; panelId?: string; onExpand?: () => void; panel?: ReactNode;
}) {
  const detailId = useId();
  return (
    <div className="t3-setting-row" data-setting={name} data-tone={tone}>
      <div className="t3-setting-text">
        <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5">
          <span className="relative inline-grid size-5 shrink-0 place-items-center">
            {icon}
            <span role="img" aria-label={TONE_LABEL[tone]} title={TONE_LABEL[tone]}
              className={`absolute -left-1 -top-1 size-2 rounded-full ring-2 ring-[var(--t3-panel)] ${DOT[tone]}`} />
          </span>
          <strong className="t3-setting-label"><Highlight text={name} /></strong>
          {version && <code className="t3-truncate font-mono text-xs text-muted">{version}</code>}
          {badge}
        </div>
        <p id={detailId} className="t3-muted">{detail}</p>
      </div>
      {(children || onExpand) && (
        <div className="t3-setting-control">
          {onExpand && (
            <button type="button" className="t3-icon-button" aria-expanded={!!expanded} aria-controls={panelId}
              aria-label={expanded ? `Skjul oppsett for ${name}` : `Vis oppsett for ${name}`} onClick={onExpand}>
              <ChevronDown size={15} aria-hidden="true" className={expanded ? "rotate-180" : undefined} />
            </button>
          )}
          {children}
        </div>
      )}
      {panel && expanded && <div id={panelId} className="col-span-full pt-1">{panel}</div>}
    </div>
  );
}

function SoonBadge() {
  return (
    <span className="inline-flex items-center rounded px-1.5 py-px text-[0.6875rem] font-medium text-warning bg-warning/15">
      Kommer snart
    </span>
  );
}

function StatusBadge({ text }: { text: string }) {
  return <span className="inline-flex items-center rounded bg-raised px-1.5 py-px text-[0.6875rem] font-medium text-foreground">{text}</span>;
}

/** Help text where `backticks` mark commands, as in T3 Code. */
export function CodeText({ text }: { text: string }) {
  return <>{text.split("`").map((part, index) => index % 2
    ? <code key={index} className="rounded bg-raised px-1 font-mono text-[0.92em]">{part}</code>
    : part)}</>;
}

interface SecretActions {
  canSave: boolean;
  save: (key: string, value: string) => Promise<void>;
  remove?: (key: string) => Promise<void>;
}

/**
 * Write-only token input. The typed value lives only in this field's state and is cleared after saving;
 * afterwards only the server's masked hint is shown.
 */
function SecretField({ secretKey, label, help, placeholder, metadata, actions, onError }: {
  secretKey: string; label: string; help: string; placeholder?: string; metadata: SecretMetadata | null;
  actions: SecretActions; onError: (message: string) => void;
}) {
  const inputId = useId();
  const [value, setValue] = useState("");
  const [saving, setSaving] = useState(false);
  const [status, setStatus] = useState("");

  async function submit(event: FormEvent) {
    event.preventDefault();
    const trimmed = value.trim();
    if (!trimmed || !actions.canSave) return;
    setSaving(true);
    setStatus("");
    try {
      await actions.save(secretKey, trimmed);
      setValue("");
      setStatus("Lagret");
    } catch (failure) {
      onError(actionError(failure));
    } finally {
      setSaving(false);
    }
  }

  async function remove() {
    if (!actions.remove) return;
    setSaving(true);
    setStatus("");
    try {
      await actions.remove(secretKey);
      setStatus("Fjernet");
    } catch (failure) {
      onError(actionError(failure));
    } finally {
      setSaving(false);
    }
  }

  return (
    <form className="grid gap-1.5" onSubmit={(event) => void submit(event)} data-secret={secretKey}>
      <label htmlFor={inputId} className="text-sm font-medium">{label}</label>
      <div className="flex flex-wrap items-center gap-2">
        <input id={inputId} type="password" className={`${inputClass} flex-1`} value={value}
          autoComplete="off" spellCheck={false} disabled={!actions.canSave || saving}
          placeholder={metadata ? `Lagret (${metadata.hint}). Skriv inn for å erstatte` : placeholder ?? "Lim inn token"}
          onChange={(event) => { setValue(event.target.value); setStatus(""); }} />
        <button type="submit" className={primaryButtonClass} disabled={!actions.canSave || saving || !value.trim()}>
          {saving ? "Lagrer…" : "Lagre"}
        </button>
        {metadata && actions.remove && (
          <button type="button" className={buttonClass} disabled={saving} onClick={() => void remove()}>Fjern</button>
        )}
      </div>
      <p className="t3-muted">
        {actions.canSave ? <CodeText text={help} /> : "Lagring av hemmeligheter er ikke tilgjengelig her."}
        {status && <span role="status" className="t3-save-state ms-2">{status}</span>}
      </p>
    </form>
  );
}

const CUSTOM_HOST_TYPES = GIT_HOST_CATALOG.filter(({ domains }) => domains.length === 0) as readonly
  (typeof GIT_HOST_CATALOG[number] & { id: CustomGitHostConfig["hostId"] })[];

function CustomHostForm({ id, existing, busy, onAdd, onCancel }: {
  id: string;
  existing: readonly CustomGitHostConfig[];
  busy: boolean;
  onAdd: (value: Omit<CustomGitHostConfig, "id">) => Promise<void>;
  onCancel: () => void;
}) {
  const [draft, setDraft] = useState<CustomGitHostDraft>({ hostId: "gitea", webBaseUrl: "" });
  const [error, setError] = useState<{ field?: "webBaseUrl" | "sshHost"; message: string } | null>(null);
  const [saving, setSaving] = useState(false);

  async function submit(event: FormEvent) {
    event.preventDefault();
    const result = validateCustomGitHostDraft(draft, existing);
    if (!result.ok) {
      setError({ field: result.field, message: result.error });
      document.getElementById(`${id}-${result.field}`)?.focus();
      return;
    }
    setSaving(true);
    setError(null);
    try { await onAdd(result.value); } catch (failure) { setError({ message: actionError(failure) }); } finally { setSaving(false); }
  }

  const describedBy = (field: "webBaseUrl" | "sshHost") => error?.field === field ? `${id}-error` : undefined;
  return (
    <form id={id} noValidate onSubmit={(event) => void submit(event)}
      className="grid grid-cols-1 gap-3 rounded-lg border border-border bg-surface p-3 min-[720px]:grid-cols-2">
      <label className="grid gap-1.5 text-sm font-medium">Type
        <select className={selectClass} value={draft.hostId}
          onChange={(event) => { setDraft({ ...draft, hostId: event.target.value as CustomGitHostConfig["hostId"] }); setError(null); }}>
          {CUSTOM_HOST_TYPES.map((host) => <option key={host.id} value={host.id}>{host.name}</option>)}
        </select>
      </label>
      {draft.hostId === "gitea" ? (
        <label className="grid gap-1.5 text-sm font-medium">Variant
          <select className={selectClass} value={draft.iconVariant ?? "gitea"}
            onChange={(event) => setDraft({ ...draft, iconVariant: event.target.value === "forgejo" ? "forgejo" : "gitea" })}>
            <option value="gitea">Gitea</option><option value="forgejo">Forgejo</option>
          </select>
        </label>
      ) : <span aria-hidden="true" className="max-[719px]:hidden" />}
      <label className="grid gap-1.5 text-sm font-medium min-[720px]:col-span-2">Nettadresse
        <input id={`${id}-webBaseUrl`} className={inputClass} type="url" required placeholder="https://git.example.org"
          aria-invalid={error?.field === "webBaseUrl"} aria-describedby={describedBy("webBaseUrl")} value={draft.webBaseUrl}
          onChange={(event) => { setDraft({ ...draft, webBaseUrl: event.target.value }); setError(null); }} />
      </label>
      <label className="grid gap-1.5 text-sm font-medium">SSH-vert (valgfritt)
        <input id={`${id}-sshHost`} className={inputClass} placeholder="git.example.org:2222"
          aria-invalid={error?.field === "sshHost"} aria-describedby={describedBy("sshHost")} value={draft.sshHost ?? ""}
          onChange={(event) => { setDraft({ ...draft, sshHost: event.target.value }); setError(null); }} />
      </label>
      <label className="grid gap-1.5 text-sm font-medium">Visningsnavn (valgfritt)
        <input className={inputClass} value={draft.name ?? ""} onChange={(event) => setDraft({ ...draft, name: event.target.value })} />
      </label>
      {error && <p id={`${id}-error`} role="alert" className={`${errorClass} min-[720px]:col-span-2`}>{error.message}</p>}
      <div className="flex justify-end gap-2 min-[720px]:col-span-2">
        <button type="button" className={buttonClass} disabled={saving} onClick={onCancel}>Avbryt</button>
        <button type="submit" className={primaryButtonClass} disabled={saving || busy}>{saving ? "Lagrer…" : "Legg til vert"}</button>
      </div>
    </form>
  );
}

/** Git logo by Jason Long (git-scm.com, CC BY 3.0; path from simple-icons), bundled inline. */
function GitMark() {
  return (
    <svg width={17} height={17} viewBox="0 0 24 24" aria-hidden="true" className="shrink-0">
      <path fill="#F05032" d="M23.546 10.93 13.067.452c-.604-.603-1.582-.603-2.188 0L8.708 2.627l2.76 2.76c.645-.215 1.379-.07 1.889.441.516.515.658 1.258.438 1.9l2.658 2.66c.645-.223 1.387-.078 1.9.435.721.72.721 1.884 0 2.604-.719.719-1.881.719-2.6 0-.539-.541-.674-1.337-.404-1.996L12.86 8.955v6.525c.176.086.342.203.488.348.713.721.713 1.883 0 2.6-.719.721-1.889.721-2.609 0-.719-.719-.719-1.879 0-2.598.182-.18.387-.316.605-.406V8.835c-.217-.091-.424-.222-.6-.401-.545-.545-.676-1.342-.396-2.009L7.636 3.7.45 10.881c-.6.605-.6 1.584 0 2.189l10.48 10.477c.604.604 1.582.604 2.186 0l10.43-10.43c.605-.603.605-1.582 0-2.187" />
    </svg>
  );
}

/** Neutral «jj» mark until Jujutsu ships an openly licensed logo we can bundle. */
function JujutsuMark() {
  return (
    <svg width={17} height={17} viewBox="0 0 24 24" aria-hidden="true" className="shrink-0">
      <rect x="1.5" y="1.5" width="21" height="21" rx="5" fill="#3B82C4" />
      <text x="12" y="16.5" textAnchor="middle" fontSize="11" fontWeight="700" fontFamily="ui-monospace, monospace" fill="#fff">jj</text>
    </svg>
  );
}
