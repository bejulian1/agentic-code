import { useEffect, useId, useMemo, useRef, useState } from "react";
import type { ReactNode } from "react";
import { ArrowLeft, Check, ChevronDown, ChevronUp, ExternalLink, Info, Plus, Search, Terminal, X } from "lucide-react";
import { AGENT_CATALOG, isLegacyGoogleAgentCommand } from "../../../../shared/agents.ts";
import { ANTIGRAVITY_AUTH_METHODS } from "../../../../shared/protocol.ts";
import type { AgentRuntimeConfig, AgentStatus, AntigravityAuthMethod } from "../../../../shared/protocol.ts";
import { formatLaunchArgs, parseLaunchArgs } from "../../lib/settings-compat.ts";
import { authLabels } from "../AntigravitySetup.tsx";
import { EnvVarEditor } from "../ProviderSettings.tsx";
import { registryAgentIcon } from "../SetupWizard.tsx";
import {
  BrandBadge, ModalFrame, actionError, buttonClass, inputClass, outlineButtonClass, primaryButtonClass, selectClass,
} from "../SettingsPrimitives.tsx";
import type { ActionResult, RenderAgentIcon } from "../SettingsPrimitives.tsx";

if (import.meta.env) void import("../../styles/t3-panels.css");

// #region provider-wizard-logic
/*
 * Pure wizard logic. This region has no runtime imports (type imports are erased), so
 * web/test/settings-providers-v2.test.ts can evaluate it under plain Node.
 *
 * Isolation contract: every built-in provider and every cloned instance launches only its
 * own official CLI/ACP harness, with its own credential directory. No instance may borrow
 * another provider's login — Pi is its own provider and never fronts Codex, Claude or
 * Antigravity accounts. Antigravity is the Google coding provider.
 */

export type ProviderKind =
  | "codex" | "claude" | "antigravity" | "opencode" | "cursor" | "copilot" | "pi"
  | "goose" | "qwen" | "mistral" | "auggie" | "cline" | "kilo" | "junie" | "kimi" | "kiro"
  | "acp-local" | "acp-registry";

/** Where an instance keeps its own credentials, and which environment variable the server derives from it. */
export interface ProviderIsolation {
  field: "homePath" | "shadowHomePath";
  /** What the directory is called in the UI (the variable the server sets from it, where there is one). */
  label: string;
  root: string;
}

export interface ProviderKindMeta {
  kind: ProviderKind;
  label: string;
  /** Catalog ID of the official harness this kind launches. Null for a user-supplied ACP command. */
  agentId: string | null;
  tier: "primary" | "extra" | "custom";
  idBase: string;
  /** Step 1 primary button. Kinds with an official browser login go straight to it. */
  cta: string;
  quickLogin: boolean;
  isolation: ProviderIsolation | null;
}

export const PROVIDER_KINDS: readonly ProviderKindMeta[] = [
  { kind: "codex", label: "Codex", agentId: "acp:codex", tier: "primary", idBase: "codex",
    cta: "Fortsett med ChatGPT", quickLogin: true,
    isolation: { field: "shadowHomePath", label: "skyggemappen (CODEX_HOME)", root: "~/.codex-t3" } },
  { kind: "claude", label: "Claude", agentId: "acp:claude-code", tier: "primary", idBase: "claude",
    cta: "Fortsett med Claude", quickLogin: true,
    isolation: { field: "homePath", label: "CLAUDE_CONFIG_DIR", root: "~/.claude-t3" } },
  { kind: "antigravity", label: "Antigravity", agentId: "acp:antigravity", tier: "primary", idBase: "antigravity",
    cta: "Fortsett med Google", quickLogin: true,
    isolation: { field: "shadowHomePath", label: "profilmappen", root: "~/.antigravity-t3" } },
  { kind: "opencode", label: "OpenCode", agentId: "acp:opencode", tier: "primary", idBase: "opencode", cta: "Neste", quickLogin: false, isolation: null },
  { kind: "cursor", label: "Cursor", agentId: "acp:cursor", tier: "primary", idBase: "cursor", cta: "Neste", quickLogin: false, isolation: null },
  { kind: "copilot", label: "GitHub Copilot", agentId: "acp:copilot", tier: "primary", idBase: "copilot", cta: "Neste", quickLogin: false, isolation: null },
  { kind: "pi", label: "Pi", agentId: "pi", tier: "primary", idBase: "pi", cta: "Neste", quickLogin: false,
    isolation: { field: "homePath", label: "PI_CODING_AGENT_DIR", root: "~/.pi-t3" } },
  { kind: "goose", label: "Goose", agentId: "acp:goose", tier: "extra", idBase: "goose", cta: "Neste", quickLogin: false, isolation: null },
  { kind: "qwen", label: "Qwen Code", agentId: "acp:qwen-code", tier: "extra", idBase: "qwen", cta: "Neste", quickLogin: false, isolation: null },
  { kind: "mistral", label: "Mistral Vibe", agentId: "acp:mistral-vibe", tier: "extra", idBase: "mistral", cta: "Neste", quickLogin: false, isolation: null },
  { kind: "auggie", label: "Auggie", agentId: "acp:auggie", tier: "extra", idBase: "auggie", cta: "Neste", quickLogin: false, isolation: null },
  { kind: "cline", label: "Cline", agentId: "acp:cline", tier: "extra", idBase: "cline", cta: "Neste", quickLogin: false, isolation: null },
  { kind: "kilo", label: "Kilo", agentId: "acp:kilo", tier: "extra", idBase: "kilo", cta: "Neste", quickLogin: false, isolation: null },
  { kind: "junie", label: "Junie", agentId: "acp:junie", tier: "extra", idBase: "junie", cta: "Neste", quickLogin: false, isolation: null },
  { kind: "kimi", label: "Kimi Code", agentId: "acp:kimi-code", tier: "extra", idBase: "kimi", cta: "Neste", quickLogin: false, isolation: null },
  { kind: "kiro", label: "Kiro", agentId: "acp:kiro", tier: "extra", idBase: "kiro", cta: "Neste", quickLogin: false, isolation: null },
  { kind: "acp-local", label: "Lokal ACP-kommando", agentId: null, tier: "custom", idBase: "acp", cta: "Neste", quickLogin: false, isolation: null },
  { kind: "acp-registry", label: "ACP-registeret", agentId: null, tier: "custom", idBase: "acp", cta: "Neste", quickLogin: false, isolation: null },
];

export function providerKindMeta(kind: ProviderKind): ProviderKindMeta {
  return PROVIDER_KINDS.find((meta) => meta.kind === kind) ?? PROVIDER_KINDS[PROVIDER_KINDS.length - 2];
}

/** The kind of a server agent ID, or null for agents the wizard does not offer (the demo, custom agents). */
export function providerKindForAgentId(agentId: string): ProviderKind | null {
  return PROVIDER_KINDS.find((meta) => meta.agentId === agentId)?.kind ?? null;
}

export function primaryCtaFor(kind: ProviderKind | null): string {
  return kind ? providerKindMeta(kind).cta : "Neste";
}

export const INSTANCE_ID_PATTERN = /^[a-zA-Z0-9][a-zA-Z0-9_-]*$/;
export const INSTANCE_ID_MAX_LENGTH = 64;

/** An error message, or null when the ID is valid and free. */
export function validateInstanceId(id: string, taken: Iterable<string> = []): string | null {
  const value = id.trim();
  if (!value) return "Skriv inn en instans-ID.";
  if (value.length > INSTANCE_ID_MAX_LENGTH) return `Instans-ID-en kan ha høyst ${INSTANCE_ID_MAX_LENGTH} tegn.`;
  if (!INSTANCE_ID_PATTERN.test(value)) return "Bruk bare bokstaver, sifre, «-» eller «_».";
  for (const existing of taken) if (comparableId(existing) === comparableId(value)) return "Denne instans-ID-en er allerede i bruk.";
  return null;
}

export function instanceIdBase(name: string): string {
  return name.normalize("NFKD").replace(/[̀-ͯ]/g, "").toLowerCase()
    .replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "").slice(0, 40) || "agent";
}

/** The base itself while it is free, otherwise base_2, base_3 … — so a second Codex becomes codex_2. */
function comparableId(id: string) {
  return id.toLowerCase().replace(/^inst:[a-z0-9-]+:/, "").replace(/_+$/, "");
}

export function suggestInstanceId(base: string, taken: Iterable<string> = []): string {
  const used = new Set([...taken].map(comparableId));
  const clean = instanceIdBase(base);
  if (!used.has(clean)) return clean;
  let index = 2;
  while (used.has(`${clean}_${index}`)) index++;
  return `${clean}_${index}`;
}

/** Credential directories an instance of this kind gets by default, so it never reuses another login. */
export function isolationDefaults(kind: ProviderKind, instanceId: string): Pick<AgentRuntimeConfig, "homePath" | "shadowHomePath"> {
  const isolation = providerKindMeta(kind).isolation;
  if (!isolation) return {};
  const dir = `${isolation.root}/${instanceId}`;
  if (kind === "codex") return { homePath: "~/.codex", shadowHomePath: dir };
  return { [isolation.field]: dir };
}

export function shouldWarnMultipleCodex(kind: ProviderKind | null, existingKinds: Iterable<ProviderKind | null>): boolean {
  if (kind !== "codex") return false;
  for (const existing of existingKinds) if (existing === "codex") return true;
  return false;
}

export const ACCENT_SWATCHES = [
  "#5ec8d8", "#7aa2f7", "#a78bfa", "#f472b6", "#f87171", "#fb923c", "#facc15", "#4ade80",
] as const;

export function isHexColor(value: string | undefined): value is string {
  return !!value && /^#[0-9a-fA-F]{6}$/.test(value);
}

export interface ProviderInstanceConfig extends Pick<AgentRuntimeConfig,
  "binaryPath" | "homePath" | "shadowHomePath" | "launchArgs" | "envVars" | "authMethod" | "gcpProject" | "gcpLocation"> {
  /** Antigravity only: use the managed runtime (true) or the binary path below. */
  managedRuntime?: boolean;
  profileDir?: string;
  antigravityApiKey?: string | null;
  envPatch?: Record<string, string | null>;
}

/** The record the wizard asks the server to create through POST /api/agents/instances. */
export interface ProviderInstanceDraft {
  instanceId: string;
  kind: ProviderKind;
  /** The official harness this instance launches; null for a local or registry ACP command. */
  driverAgentId: string | null;
  label: string;
  accentColor?: string;
  enabled: boolean;
  usageAccess: boolean;
  config: ProviderInstanceConfig;
  /** Only for ACP commands. */
  command?: { command: string; args: string[]; registryId?: string };
  isolation: { harness: "official"; credentials: "instance"; sharedWith: null };
}

export function buildInstanceDraft(input: {
  kind: ProviderKind;
  instanceId: string;
  label?: string;
  accentColor?: string;
  config?: ProviderInstanceConfig;
  command?: ProviderInstanceDraft["command"];
}): ProviderInstanceDraft {
  const meta = providerKindMeta(input.kind);
  const instanceId = input.instanceId.trim();
  const config: ProviderInstanceConfig = { ...isolationDefaults(input.kind, instanceId), ...stripEmpty(input.config ?? {}) };
  if (input.kind === "antigravity") {
    config.authMethod ??= "google-account";
    config.managedRuntime ??= !config.binaryPath;
  } else {
    delete config.authMethod; delete config.gcpProject; delete config.gcpLocation; delete config.managedRuntime;
  }
  if (input.kind !== "codex" && meta.isolation?.field !== "shadowHomePath") delete config.shadowHomePath;
  return {
    instanceId,
    kind: input.kind,
    driverAgentId: meta.agentId,
    label: input.label?.trim() || meta.label,
    ...(isHexColor(input.accentColor) && { accentColor: input.accentColor }),
    enabled: true,
    usageAccess: false,
    config,
    ...(input.command && { command: { ...input.command, command: input.command.command.trim() } }),
    isolation: { harness: "official", credentials: "instance", sharedWith: null },
  };
}

function stripEmpty(config: ProviderInstanceConfig): ProviderInstanceConfig {
  const result: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(config)) {
    if (value === undefined || value === null) continue;
    if (typeof value === "string" && !value.trim()) continue;
    if (Array.isArray(value) && !value.length) continue;
    if (typeof value === "object" && !Array.isArray(value) && !Object.keys(value).length) continue;
    result[key] = typeof value === "string" ? value.trim() : value;
  }
  return result as ProviderInstanceConfig;
}

/** Credential roots that belong to one official provider and must never be read by another. */
const CREDENTIAL_OWNERS: readonly (readonly [ProviderKind | "server" | "google", RegExp])[] = [
  ["server", /(?:^|\/)\.t3(?:\/|$)/],
  // Shared Google logins no provider here may read: ~/.gemini and the gcloud SDK's credentials.
  ["google", /(?:^|\/)\.gemini(?:[-_/]|$)/],
  ["google", /(?:^|\/)\.config\/gcloud(?:\/|$)/],
  ["pi", /(?:^|\/)\.pi(?:[-_/]|$)/],
  ["opencode", /(?:^|\/)\.opencode(?:[-_/]|$)/],
  ["cursor", /(?:^|\/)\.cursor(?:[-_/]|$)/],
  ["copilot", /(?:^|\/)\.copilot(?:[-_/]|$)/],
  ["codex", /^~?\/?\.codex(?:[-_/]|$)|\/\.codex(?:[-_/]|$)/],
  ["claude", /^~?\/?\.claude(?:[-_/.]|$)|\/\.claude(?:[-_/.]|$)/],
  ["antigravity", /^~?\/?\.antigravity(?:[-_/]|$)|\/\.antigravity(?:[-_/]|$)/],
];
const OWNED_ENV: Readonly<Record<string, ProviderKind | "server">> = {
  HOME: "server", USERPROFILE: "server", DBUS_SESSION_BUS_ADDRESS: "server", PI_CODING_AGENT_DIR: "pi",
  CODEX_HOME: "codex", CLAUDE_CONFIG_DIR: "claude", AGY_ACP_ENABLE_OAUTH: "antigravity", AGY_ACP_CCPA_PROJECT: "antigravity",
};

function credentialDir(draft: Pick<ProviderInstanceDraft, "kind" | "config">): string | undefined {
  const isolation = providerKindMeta(draft.kind).isolation;
  const path = draft.config.profileDir ?? (isolation && draft.config[isolation.field]);
  return path?.trim().replaceAll("\\", "/").replace(/\/+$/, "").toLowerCase() || undefined;
}

/**
 * Reasons a draft would break harness isolation: another provider's credential directory or
 * environment variable, a missing private credential directory, or a directory that another
 * instance already uses.
 */
export function isolationViolations(
  draft: Pick<ProviderInstanceDraft, "kind" | "config" | "instanceId">,
  others: readonly Pick<ProviderInstanceDraft, "kind" | "config" | "instanceId">[] = [],
  builtin = false,
): string[] {
  const problems: string[] = [];
  const env = draft.config.envVars ?? {};
  const paths = [draft.config.binaryPath, ...(!draft.config.profileDir ? [draft.config.homePath, draft.config.shadowHomePath] : []),
    ...Object.entries(env).filter(([key]) => ["CODEX_HOME", "CLAUDE_CONFIG_DIR", "PI_CODING_AGENT_DIR"].includes(key.toUpperCase())).map(([, value]) => value)]
    .map((path) => path?.trim().replaceAll("\\", "/").toLowerCase()).filter((path): path is string => !!path);
  for (const [owner, pattern] of CREDENTIAL_OWNERS) {
    if (owner === draft.kind) continue;
    if (paths.some((path) => pattern.test(path))) {
      problems.push(owner === "google"
        ? "Mappen inneholder en delt Google-innlogging (~/.gemini eller gcloud). Hver leverandør bruker bare sin egen innlogging."
        : `Mappen tilhører ${owner === "server" ? "serveren" : providerKindMeta(owner).label}. Hver leverandør bruker bare sin egen innlogging.`);
    }
  }
  for (const key of Object.keys(draft.config.envVars ?? {})) {
    const name = key.toUpperCase();
    const owner = name.startsWith("XDG_") ? "server" : OWNED_ENV[name];
    if (owner && (owner !== draft.kind || draft.config.profileDir)) problems.push(`${key} tilhører ${owner === "server" ? "serveren" : providerKindMeta(owner).label} og kan ikke settes her.`);
  }
  const isolation = providerKindMeta(draft.kind).isolation;
  const dir = credentialDir(draft);
  if (!builtin && isolation && !draft.config.profileDir && !dir) problems.push(`Velg en egen mappe for ${isolation.label}, slik at instansen får sin egen innlogging.`);
  if (!builtin && !draft.config.profileDir && draft.kind === "codex" && dir && dir === (draft.config.homePath ?? "~/.codex").replaceAll("\\", "/").replace(/\/+$/, "").toLowerCase()) {
    problems.push("Skyggemappen må være forskjellig fra CODEX_HOME, ellers deler kontoene auth.json.");
  }
  if (dir) {
    const clash = others.find((other) => other.instanceId !== draft.instanceId && credentialDir(other) === dir);
    if (clash) problems.push(`Mappen brukes allerede av ${clash.instanceId}. Velg en egen mappe.`);
  }
  return problems;
}

export interface AcpRegistryAgent {
  id: string;
  name: string;
  description?: string;
  command: string;
  args?: string[];
  url?: string;
}

export function filterRegistryAgents(agents: readonly AcpRegistryAgent[], query: string): AcpRegistryAgent[] {
  const terms = query.trim().toLocaleLowerCase("nb-NO").split(/\s+/).filter(Boolean);
  return agents.filter((agent) => {
    const text = `${agent.name} ${agent.id} ${agent.description ?? ""}`.toLocaleLowerCase("nb-NO");
    return terms.every((term) => text.includes(term));
  });
}

export function validateAcpCommand(command: string, args: readonly string[] = []): string | null {
  const value = command.trim();
  if (!value) return "Skriv inn kommandoen som starter agenten.";
  // Mirrors `isLegacyGoogleAgentCommand` (shared/agents.ts), which the server enforces too: Antigravity replaces it.
  const parts = [value, ...args].map((part) => part.trim().replaceAll("\\", "/"));
  if (/(?:^|\/)gemini(?:-?cli)?(?:\.(?:cmd|exe|ps1))?$/i.test(parts[0]) || parts.some((part) => /@google\/gemini(?:-|_)cli/i.test(part))) {
    return "Denne kommandoen støttes ikke. Bruk Antigravity i stedet.";
  }
  if (/\s/.test(value)) return "Skriv inn én kommando uten mellomrom. Argumenter hører hjemme i feltet under.";
  return null;
}
// #endregion provider-wizard-logic

/**
 * The ACP registry entries this build knows: every ACP agent in the built-in catalog (never the deprecated Google
 * command-line agent). Picking one that has its own provider card opens that card, so its isolation rules apply.
 */
export const CATALOG_REGISTRY_AGENTS: readonly AcpRegistryAgent[] = AGENT_CATALOG
  .filter((agent) => agent.id.startsWith("acp:") && agent.command && !isLegacyGoogleAgentCommand(agent.command, agent.args))
  .map((agent) => ({ id: agent.id, name: agent.name, description: agent.authHint, command: agent.command, ...(agent.args && { args: [...agent.args] }) }));


export type WizardStep = 0 | 1 | 2;
const STEP_LABELS = ["Leverandør", "Identitet", "Konfigurasjon"] as const;
const REGISTRY_URL = "https://agentclientprotocol.com/registry";

/** An instance that already exists, used to suggest free IDs and to keep credential directories apart. */
export interface ExistingProviderInstance {
  instanceId: string;
  kind: ProviderKind | null;
  config?: ProviderInstanceConfig;
}

export interface AddProviderWizardV2Props {
  open?: boolean;
  /** Shown in «Legg til en konto eller konfigurer en leverandør på …». */
  hostName?: string;
  agents: readonly AgentStatus[];
  existingInstances: readonly ExistingProviderInstance[];
  /** Live ACP registry entries. Without them the list explains where to browse. */
  registryAgents?: readonly AcpRegistryAgent[];
  initialKind?: ProviderKind;
  onClose: () => void;
  /** Creates the instance. With startLogin the caller starts the official browser login right after. */
  onCreate: (draft: ProviderInstanceDraft, options: { startLogin: boolean }) => ActionResult;
  renderAgentIcon?: RenderAgentIcon;
}

interface Identity { label: string; instanceId: string; accentColor?: string; idEdited: boolean }
interface ConfigDraft {
  binaryPath: string;
  args: string;
  envVars: Record<string, string> | null;
  antigravityApiKey: string;
  authMethod: AntigravityAuthMethod;
  gcpProject: string;
  gcpLocation: string;
  managedRuntime: boolean;
  command: string;
}

function emptyConfig(registry?: AcpRegistryAgent): ConfigDraft {
  return {
    binaryPath: "",
    args: registry ? formatLaunchArgs(registry.args) : "", envVars: {}, authMethod: "google-account",
    antigravityApiKey: "", gcpProject: "", gcpLocation: "", managedRuntime: true, command: registry?.command ?? "",
  };
}

export function AddProviderWizardV2({ open = true, ...props }: AddProviderWizardV2Props) {
  return (
    <ModalFrame open={open} title="Legg til leverandør" onClose={props.onClose} header={false}
      className="t3-modal t3-wizard" widthClass="max-w-[48rem]" layoutClass="max-h-[90dvh] flex-col overflow-hidden open:flex">
      <WizardBody {...props} />
    </ModalFrame>
  );
}

function WizardBody({
  hostName = "denne maskinen", agents, existingInstances, registryAgents, initialKind, onClose, onCreate, renderAgentIcon,
}: Omit<AddProviderWizardV2Props, "open">) {
  const [step, setStep] = useState<WizardStep>(0);
  const [kind, setKind] = useState<ProviderKind | null>(initialKind ?? "codex");
  const [registryEntry, setRegistryEntry] = useState<AcpRegistryAgent | undefined>();
  const [showMore, setShowMore] = useState(false);
  const [codexInfo, setCodexInfo] = useState(false);
  const [query, setQuery] = useState("");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const id = useId();
  const bodyRef = useRef<HTMLDivElement>(null);
  const headingRef = useRef<HTMLHeadingElement>(null);

  const taken = useMemo(() => {
    const ids = new Set(existingInstances.map(({ instanceId }) => instanceId));
    for (const agent of agents) {
      ids.add(agent.id);
      const agentKind = providerKindForAgentId(agent.id);
      if (agentKind) ids.add(providerKindMeta(agentKind).idBase);
    }
    return ids;
  }, [agents, existingInstances]);
  const existingKinds = useMemo(() => [
    ...existingInstances.map((instance) => instance.kind),
    ...agents.map((agent) => providerKindForAgentId(agent.id)),
  ], [agents, existingInstances]);

  const meta = kind ? providerKindMeta(kind) : null;
  const baseName = registryEntry?.name ?? meta?.label ?? "";
  const suggested = suggestInstanceId(kind === "acp-registry" || kind === "acp-local" ? instanceIdBase(baseName || "acp") : meta?.idBase ?? "agent", taken);
  const [identity, setIdentity] = useState<Identity>({ label: baseName, instanceId: suggested, idEdited: false });
  const [config, setConfig] = useState<ConfigDraft>(() => emptyConfig());
  const idError = validateInstanceId(identity.instanceId, taken);

  useEffect(() => {
    if (bodyRef.current) bodyRef.current.scrollTop = 0;
    if (step > 0) headingRef.current?.focus({ preventScroll: true });
  }, [step]);

  function choose(next: ProviderKind, registry?: AcpRegistryAgent) {
    setKind(next);
    setRegistryEntry(registry);
    setError("");
    const label = registry?.name ?? providerKindMeta(next).label;
    const base = next === "acp-registry" || next === "acp-local" ? instanceIdBase(registry?.name ?? "acp") : providerKindMeta(next).idBase;
    const instanceId = suggestInstanceId(base, taken);
    setIdentity({ label: next === "acp-local" ? "" : label, instanceId, idEdited: false });
    setConfig(emptyConfig(registry));
  }

  function setInstanceId(instanceId: string) {
    setIdentity((current) => ({ ...current, instanceId, idEdited: true }));
  }

  function draft(): ProviderInstanceDraft | null {
    if (!kind) return null;
    const isCommand = kind === "acp-local" || kind === "acp-registry";
    return buildInstanceDraft({
      kind, instanceId: identity.instanceId, label: identity.label || baseName, accentColor: identity.accentColor,
      config: {
        binaryPath: isCommand || (kind === "antigravity" && config.managedRuntime) ? undefined : config.binaryPath,
        launchArgs: isCommand ? undefined : parseLaunchArgs(config.args),
        envVars: config.envVars ?? undefined,
        ...(kind === "antigravity" && {
          antigravityApiKey: config.antigravityApiKey, authMethod: config.authMethod, managedRuntime: config.managedRuntime,
          ...((config.authMethod === "gemini-enterprise" || config.authMethod === "vertex-ai") && {
            gcpProject: config.gcpProject, gcpLocation: config.gcpLocation,
          }),
        }),
      },
      ...(isCommand && { command: { command: config.command, args: parseLaunchArgs(config.args), registryId: registryEntry?.id } }),
    });
  }

  const current = draft();
  const others = existingInstances.flatMap((instance) => instance.kind && instance.config
    ? [{ kind: instance.kind, instanceId: instance.instanceId, config: instance.config }] : []);
  const violations = current ? isolationViolations(current, others) : [];
  const commandError = kind === "acp-local" || kind === "acp-registry" ? validateAcpCommand(config.command, parseLaunchArgs(config.args)) : null;

  async function submit(startLogin: boolean, value = current) {
    if (!value) return;
    if (config.envVars === null) return setError("Rett opp miljøvariablene før du legger til instansen.");
    setPending(true);
    setError("");
    try {
      await onCreate(value, { startLogin });
    } catch (failure) {
      setError(actionError(failure));
    } finally {
      setPending(false);
    }
  }

  function quickStart() {
    if (!kind || !meta?.quickLogin) return setStep(1);
    const instanceId = suggestInstanceId(meta.idBase, taken);
    const value = buildInstanceDraft({ kind, instanceId, label: meta.label });
    const problems = isolationViolations(value, others);
    if (problems.length) return setError(problems[0]);
    void submit(true, value);
  }

  const primaryCards = PROVIDER_KINDS.filter((entry) => entry.tier === "primary");
  const extraCards = PROVIDER_KINDS.filter((entry) => entry.tier === "extra");
  const registryMatches = filterRegistryAgents(registryAgents ?? [], query);
  const agentFor = (entry: ProviderKindMeta) => entry.agentId ? agents.find(({ id }) => id === entry.agentId) : undefined;

  function card(entry: ProviderKindMeta) {
    const agent = agentFor(entry);
    const catalog = AGENT_CATALOG.find(({ id }) => id === entry.agentId);
    const checked = kind === entry.kind;
    return (
      <li key={entry.kind}>
        <button type="button" className="t3-agent-choice" aria-pressed={checked} disabled={pending}
          data-provider-kind={entry.kind} onClick={() => choose(entry.kind)}>
          <BrandBadge name={entry.label} accent={agent?.accent ?? catalog?.accent}>
            {registryAgentIcon({ brand: agent?.brand ?? catalog?.brand, id: entry.agentId ?? undefined, name: entry.label }, 17, renderAgentIcon)}
          </BrandBadge>
          <span><strong>{entry.label}</strong></span>
          {checked && <span className="t3-choice-check"><Check size={13} aria-hidden="true" /></span>}
        </button>
      </li>
    );
  }

  return (
    <>
      <header className="relative grid gap-1 px-5 pt-5 sm:px-6">
        <p aria-hidden="true" className="text-lg font-semibold tracking-tight">Legg til leverandør</p>
        <p className="t3-muted">Legg til en konto eller konfigurer en leverandør på {hostName}.</p>
        <button type="button" className="t3-icon-button absolute right-3 top-3" aria-label="Lukk" onClick={onClose}>
          <X size={16} aria-hidden="true" />
        </button>
      </header>

      <ol aria-label="Trinn" className="t3-stepper">
        {STEP_LABELS.map((label, index) => (
          <li key={label} aria-current={step === index ? "step" : undefined} data-done={step > index || undefined}>
            <span>{step > index ? <Check size={12} aria-hidden="true" /> : index + 1}</span>{label}
          </li>
        ))}
      </ol>

      <div ref={bodyRef} className="t3-wizard-body mt-3 border-t border-border">
        <section className="t3-settings-stack" aria-labelledby={`${id}-heading`}>
          <h3 ref={headingRef} id={`${id}-heading`} tabIndex={-1} className={step === 0 ? "text-sm font-semibold" : "sr-only"}>
            {step === 0 ? "Leverandør" : STEP_LABELS[step]}
          </h3>

          {step === 0 && (
            <>
              <ul className="t3-agent-grid" aria-label="Leverandører">{primaryCards.map(card)}</ul>
              {shouldWarnMultipleCodex(kind, existingKinds) && (
                <div role="note" className="flex items-start gap-2 rounded-lg border border-primary/45 bg-primary/10 px-3 py-2.5 text-sm">
                  <Info size={15} aria-hidden="true" className="mt-0.5 shrink-0 text-primary" />
                  <div className="grid gap-1.5">
                    <p>Vi anbefaler ikke å administrere flere Codex-kontoer samtidig.{" "}
                      <button type="button" className="underline underline-offset-2" aria-expanded={codexInfo}
                        aria-controls={`${id}-codex-info`} onClick={() => setCodexInfo(!codexInfo)}>Mer info</button>
                    </p>
                    {codexInfo && (
                      <p id={`${id}-codex-info`} className="t3-muted">
                        Hver Codex-instans får sin egen skyggemappe med egen auth.json, men deler øvrig tilstand fra CODEX_HOME.
                        Kvoter og bruksgrenser følger kontoen, og to kontoer i samme prosjekt kan gjøre forbruket vanskeligere å følge.
                      </p>
                    )}
                  </div>
                </div>
              )}
              <button type="button" className={`${buttonClass} justify-self-start text-muted`} aria-expanded={showMore}
                aria-controls={`${id}-more`} onClick={() => setShowMore(!showMore)}>
                {showMore ? "Vis færre" : "Vis flere"}
                {showMore ? <ChevronUp size={14} aria-hidden="true" /> : <ChevronDown size={14} aria-hidden="true" />}
              </button>
              {showMore && (
                <div id={`${id}-more`} className="t3-settings-stack">
                  <ul className="t3-agent-grid" aria-label="Flere leverandører">{extraCards.map(card)}</ul>
                  <div className="t3-divider">Eller velg fra ACP-registeret</div>
                  <div className="t3-registry-toolbar">
                    <label className="t3-registry-search">
                      <Search size={16} aria-hidden="true" />
                      <input className={inputClass} type="search" aria-label="Søk etter agenter" placeholder="Søk etter agenter…"
                        value={query} onChange={(event) => setQuery(event.target.value)} />
                    </label>
                    <button type="button" className={outlineButtonClass} aria-pressed={kind === "acp-local"} disabled={pending}
                      onClick={() => { choose("acp-local"); setStep(1); }}>
                      <Terminal size={14} aria-hidden="true" /> Lokal ACP-kommando
                    </button>
                  </div>
                  {registryMatches.length > 0 ? (
                    <ul className="t3-registry-list" aria-label="ACP-registeret">
                      {registryMatches.map((entry) => {
                        const checked = kind === "acp-registry" && registryEntry?.id === entry.id;
                        return (
                          <li key={entry.id} data-selected={checked}>
                            <BrandBadge name={entry.name}>{registryAgentIcon(entry, 16, renderAgentIcon)}</BrandBadge>
                            <span><strong>{entry.name}</strong>{entry.description && <small>{entry.description}</small>}</span>
                            {entry.url && URL.canParse(entry.url) && /^https?:$/.test(new URL(entry.url).protocol) && (
                              <a className="t3-icon-button" href={entry.url} target="_blank" rel="noopener noreferrer"
                                aria-label={`Åpne ${entry.name}`}><ExternalLink size={14} aria-hidden="true" /></a>
                            )}
                            <button type="button" className={outlineButtonClass} aria-label={`Legg til ${entry.name}`} disabled={pending}
                              onClick={() => {
                                const builtIn = providerKindForAgentId(entry.id);
                                if (builtIn) choose(builtIn); else choose("acp-registry", entry);
                                setStep(1);
                              }}>Legg til</button>
                          </li>
                        );
                      })}
                    </ul>
                  ) : (
                    <p className="t3-muted" role="status">
                      {query.trim() ? "Ingen agenter samsvarer med søket." : "Registeret er ikke lastet her. "}
                      {!query.trim() && <a className="underline underline-offset-2" href={REGISTRY_URL} target="_blank" rel="noopener noreferrer">
                        Bla gjennom ACP-registeret</a>}
                    </p>
                  )}
                </div>
              )}
            </>
          )}

          {step === 1 && kind && (
            <div className="grid">
              <WizardRow label="Etikett" detail="Vises i leverandørlisten." htmlFor={`${id}-label`}>
                <input id={`${id}-label`} className={inputClass} value={identity.label} placeholder={baseName || "Min agent"}
                  autoComplete="off" data-modal-initial
                  onChange={(event) => setIdentity({ ...identity, label: event.target.value })} />
              </WizardRow>
              <WizardRow label="Instans-ID" detail="Bokstaver, sifre, «-» eller «_»." htmlFor={`${id}-instance`}>
                <input id={`${id}-instance`} className={`${inputClass} t3-number`} value={identity.instanceId} spellCheck={false}
                  autoComplete="off" aria-invalid={idError ? true : undefined} aria-describedby={idError ? `${id}-instance-error` : undefined}
                  onChange={(event) => setInstanceId(event.target.value)} />
                {idError && <span id={`${id}-instance-error`} role="alert" className="t3-field-error text-xs text-red-500">{idError}</span>}
              </WizardRow>
              <WizardRow label="Aksentfarge" detail="Valgfri markør som vises i velgeren.">
                <AccentDotPicker value={identity.accentColor} onChange={(accentColor) => setIdentity({ ...identity, accentColor })} />
              </WizardRow>
            </div>
          )}

          {step === 2 && kind && (
            <ConfigStep kind={kind} agent={meta ? agents.find(({ id: agentId }) => agentId === meta.agentId) : undefined}
              config={config} setConfig={setConfig} id={id} />
          )}

          {step === 2 && (violations.length > 0 || commandError) && (
            <ul role="alert" className="t3-panel-error grid gap-1 text-sm">
              {[commandError, ...violations].filter(Boolean).map((problem) => <li key={problem}>{problem}</li>)}
            </ul>
          )}
          {error && <p role="alert" className="t3-panel-error">{error}</p>}
        </section>
      </div>

      <footer className="t3-wizard-footer justify-end">
        {step === 0 ? (
          <div className="t3-panel-actions">
            <button type="button" className={`${buttonClass} text-muted`} disabled={pending} onClick={onClose}>Avbryt</button>
            <button type="button" className={outlineButtonClass} disabled={!kind || pending} onClick={() => setStep(1)}>
              Konfigurer manuelt
            </button>
            <button type="button" className={primaryButtonClass} disabled={!kind || pending} onClick={quickStart}>
              {meta?.quickLogin && kind && registryAgentIcon({ brand: agentFor(meta)?.brand ?? AGENT_CATALOG.find(({ id: agentId }) => agentId === meta.agentId)?.brand, name: meta.label }, 15, renderAgentIcon)}
              {pending ? "Legger til…" : primaryCtaFor(kind)}
            </button>
          </div>
        ) : (
          <div className="t3-panel-actions">
            <button type="button" className={outlineButtonClass} disabled={pending} onClick={() => setStep(step === 2 ? 1 : 0)}>
              <ArrowLeft size={14} aria-hidden="true" /> Tilbake
            </button>
            {step === 1 ? (
              <button type="button" className={primaryButtonClass} disabled={!!idError || pending} onClick={() => setStep(2)}>Neste</button>
            ) : (
              <button type="button" className={primaryButtonClass}
                disabled={!!idError || !!commandError || violations.length > 0 || pending} onClick={() => void submit(false)}>
                {pending ? "Legger til…" : "Legg til instans"}
              </button>
            )}
          </div>
        )}
      </footer>
    </>
  );
}

/** Label and help text on the left, control on the right, as in the T3 Code wizard. */
export function WizardRow({ label, detail, htmlFor, children }: { label: string; detail?: string; htmlFor?: string; children: ReactNode }) {
  const Label = htmlFor ? "label" : "strong";
  return (
    <div className="grid grid-cols-1 items-center gap-2 py-3 sm:grid-cols-[minmax(0,1fr)_minmax(0,14rem)] sm:gap-6">
      <div className="min-w-0">
        <Label {...(htmlFor ? { htmlFor } : {})} className="block text-sm font-semibold">{label}</Label>
        {detail && <p className="t3-muted mt-0.5 text-xs">{detail}</p>}
      </div>
      <div className="grid min-w-0 justify-items-stretch gap-1">{children}</div>
    </div>
  );
}

/** The optional accent dot: «+» opens a swatch row, a chosen color shows as a dot that can be cleared. */
export function AccentDotPicker({ value, onChange, disabled, label = "Aksentfarge" }: {
  value?: string; onChange: (color: string | undefined) => void; disabled?: boolean; label?: string;
}) {
  const [open, setOpen] = useState(false);
  const id = useId();
  return (
    <div className="flex flex-wrap items-center justify-end gap-1.5">
      {open && (
        <div id={id} role="radiogroup" aria-label={label} className="flex flex-wrap items-center gap-1">
          {ACCENT_SWATCHES.map((color) => (
            <button key={color} type="button" role="radio" aria-checked={value === color} aria-label={color} disabled={disabled}
              className="grid size-5 place-items-center rounded-full ring-offset-1 ring-offset-transparent aria-checked:ring-2 aria-checked:ring-foreground"
              style={{ background: color }} onClick={() => { onChange(color); setOpen(false); }}>
              {value === color && <Check size={11} aria-hidden="true" className="text-black/70" />}
            </button>
          ))}
          {value && <button type="button" className="t3-icon-button" aria-label="Fjern aksentfarge" disabled={disabled}
            onClick={() => { onChange(undefined); setOpen(false); }}><X size={13} aria-hidden="true" /></button>}
        </div>
      )}
      <button type="button" className="t3-icon-button" aria-expanded={open} aria-controls={id} disabled={disabled}
        aria-label={value ? `${label}: ${value}. Endre` : `Legg til ${label.toLowerCase()}`} onClick={() => setOpen(!open)}>
        {value && isHexColor(value)
          ? <span aria-hidden="true" className="size-3 rounded-full" style={{ background: value }} />
          : <Plus size={15} aria-hidden="true" />}
      </button>
    </div>
  );
}

function ConfigStep({ kind, agent, config, setConfig, id }: {
  kind: ProviderKind;
  agent?: AgentStatus;
  config: ConfigDraft;
  setConfig: (update: (current: ConfigDraft) => ConfigDraft) => void;
  id: string;
}) {
  const meta = providerKindMeta(kind);
  const catalog = AGENT_CATALOG.find(({ id: agentId }) => agentId === meta.agentId);
  const binary = catalog?.command ?? "";
  const harness = catalog ? [catalog.command, ...catalog.args ?? []].join(" ") : "";
  const field = (key: keyof ConfigDraft, label: string, detail: string, placeholder = "") => (
    <WizardRow key={key} label={label} detail={detail} htmlFor={`${id}-${key}`}>
      <input id={`${id}-${key}`} className={`${inputClass} t3-number`} value={String(config[key] ?? "")} placeholder={placeholder}
        spellCheck={false} autoComplete="off" onChange={(event) => setConfig((current) => ({ ...current, [key]: event.target.value }))} />
    </WizardRow>
  );

  if (kind === "acp-local" || kind === "acp-registry") {
    return (
      <div className="grid">
        {field("command", "Kommando", "Kjørbar fil som snakker Agent Client Protocol over stdio.", "min-agent")}
        {field("args", "Argumenter", "Argumenter som sendes til kommandoen ved oppstart.", "--acp")}
        <div className="py-3">
          <p className="mb-2 text-sm font-semibold">Miljøvariabler</p>
          <EnvVarEditor value={config.envVars ?? undefined} detail="Bare for denne agenten. Verdiene lagres maskert."
            onChange={(envVars) => setConfig((current) => ({ ...current, envVars }))} />
        </div>
      </div>
    );
  }

  return (
    <div className="grid">
      {kind === "antigravity" ? (
        <>
          <WizardRow label="Kjøremiljø" detail="Det administrerte kjøremiljøet installeres og oppdateres av Agentic Code." htmlFor={`${id}-runtime`}>
            <select id={`${id}-runtime`} className={selectClass} value={config.managedRuntime ? "managed" : "binary"}
              onChange={(event) => setConfig((current) => ({ ...current, managedRuntime: event.target.value === "managed" }))}>
              <option value="managed">Administrert (anbefalt)</option>
              <option value="binary">Egen binærfil</option>
            </select>
          </WizardRow>
          {!config.managedRuntime && field("binaryPath", "Binærsti", "Sti til Antigravity-binæren (agy) denne instansen bruker.", binary)}
          <WizardRow label="Innloggingsmetode" detail="Instansen logger inn med Antigravitys egen innlogging." htmlFor={`${id}-auth`}>
            <select id={`${id}-auth`} className={selectClass} value={config.authMethod}
              onChange={(event) => setConfig((current) => ({ ...current, authMethod: event.target.value as AntigravityAuthMethod }))}>
              {ANTIGRAVITY_AUTH_METHODS.map((method) => <option key={method} value={method}>{authLabels[method]}</option>)}
            </select>
          </WizardRow>
          {(config.authMethod === "gemini-enterprise" || config.authMethod === "vertex-ai") && (
            <>
              {field("gcpProject", "GCP-prosjekt", "Prosjektet som faktureres for forespørslene.", "mitt-prosjekt")}
              {field("gcpLocation", "GCP-region", "Regionen modellen kjører i.", "europe-west1")}
            </>
          )}
          {(config.authMethod === "gemini-api-key" || config.authMethod === "vertex-ai") && (
            <WizardRow label="API-nøkkel" htmlFor={`${id}-key`} detail="Lagres bare for denne instansen.">
              <input type="password" id={`${id}-key`} className={inputClass} autoComplete="new-password"
                value={config.antigravityApiKey} onChange={(event) => setConfig(current => ({ ...current, antigravityApiKey: event.target.value }))} />
            </WizardRow>
          )}
        </>
      ) : (
        field("binaryPath", "Binærsti", `Sti til ${meta.label}-binæren denne instansen bruker.`, binary || "kommando")
      )}
      <p className="t3-muted py-2">Serveren oppretter en egen profilmappe for denne instansen.</p>
      {field("args", "Startargumenter",
        kind === "codex" ? "Ekstra CLI-argumenter som sendes til codex app-server når en økt starter."
          : `Ekstra argumenter som sendes til ${meta.label} når en økt starter.`,
        catalog?.args?.join(" ") ?? "")}
      <p className="t3-muted py-2 text-xs">
        Kjører bare {meta.label}s offisielle harness{harness && <> (<code className="t3-number">{harness}</code>)</>} med egen innlogging
        {agent?.version ? ` · ${agent.version}` : ""}.
      </p>
    </div>
  );
}

export default AddProviderWizardV2;
