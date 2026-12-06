import { useEffect, useId, useMemo, useState } from "react";
import { LogOut, Plus, RefreshCw, RotateCcw, ScanSearch, Trash2 } from "lucide-react";
import { ANTIGRAVITY_API_KEY, ANTIGRAVITY_AUTH_METHODS } from "../../../../shared/protocol.ts";
import type { AgentStatus, AntigravityAuthMethod } from "../../../../shared/protocol.ts";
import { maskedInstanceEnv, instanceEnvChanges } from "../../lib/provider-instances.ts";
import { api } from "../../lib/api.ts";
import {
  agentConfigFor, authMethodFor, formatLaunchArgs, parseLaunchArgs, patchAgentConfig,
} from "../../lib/settings-compat.ts";
import type { AgentConfig, AgentStatusCompat, CustomAgent, ExtendedSettings, SettingsPatch } from "../../lib/settings-compat.ts";
import { AntigravitySetup, authLabels } from "../AntigravitySetup.tsx";
import { AgentLoginPanel, catalogBinary, ConfigInput, EnvVarEditor, findCustomStatus } from "../ProviderSettings.tsx";
import type { AuthView } from "../ProviderSettings.tsx";
import { registryAgentIcon } from "../SetupWizard.tsx";
import {
  BrandBadge, CopyCommand, Highlight, PanelSwitch, SettingRow, actionError, buttonClass, inputClass, outlineButtonClass, selectClass,
} from "../SettingsPrimitives.tsx";
import type { ActionResult, RenderAgentIcon } from "../SettingsPrimitives.tsx";
import {
  AccentDotPicker, AddProviderWizardV2, CATALOG_REGISTRY_AGENTS, PROVIDER_KINDS, buildInstanceDraft, isolationViolations, providerKindForAgentId, providerKindMeta,
} from "./AddProviderWizardV2.tsx";
import type {
  AcpRegistryAgent, ExistingProviderInstance, ProviderInstanceConfig, ProviderInstanceDraft, ProviderKind,
} from "./AddProviderWizardV2.tsx";

if (import.meta.env) void import("../../styles/t3-panels.css");

// #region providers-settings-logic
/* Pure helpers. No runtime imports, so web/test/settings-providers-v2.test.ts can evaluate this region under Node. */

/** «Sjekket nå nettopp», «Sjekket for 3m siden», «Sjekket for 2t siden», «Sjekket for 4d siden». */
export function formatCheckedAgo(checkedAt: number | null | undefined, now: number): string {
  if (!checkedAt || !Number.isFinite(checkedAt)) return "Ikke sjekket";
  const seconds = Math.max(0, Math.floor((now - checkedAt) / 1000));
  if (seconds < 45) return "Sjekket nå nettopp";
  const minutes = Math.max(1, Math.round(seconds / 60));
  if (minutes < 60) return `Sjekket for ${minutes}m siden`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `Sjekket for ${hours}t siden`;
  return `Sjekket for ${Math.round(hours / 24)}d siden`;
}

export function formatVersion(version: string | null | undefined): string {
  const value = version?.trim();
  if (!value) return "";
  return /^v\d/i.test(value) ? `v${value.slice(1)}` : /^\d/.test(value) ? `v${value}` : value;
}

export interface RailState {
  enabled: boolean;
  installed?: boolean;
  ready?: boolean;
  authenticated?: boolean;
  /** False when the server has not reported this provider yet. */
  known?: boolean;
}

/** The second line of a rail row: «Autentisert · ChatGPT», «Deaktivert», «Innlogging kreves» … */
export function railStatusLine(state: RailState, accountLabel?: string): string {
  if (!state.enabled) return "Deaktivert";
  if (state.known === false) return "Venter på serveren";
  if (!state.installed && !state.ready) return "Ikke installert";
  if (state.authenticated || state.ready) return accountLabel ? `Autentisert · ${accountLabel}` : "Autentisert";
  return "Innlogging kreves";
}

/** The account a signed-in built-in uses when the server does not name one. */
export function defaultAccountLabel(brand: string, authMethodLabel?: string): string | undefined {
  if (brand === "codex") return "ChatGPT";
  if (brand === "antigravity") return authMethodLabel ?? "Google-konto";
  return undefined;
}

interface RailCandidate { id: string; tier: string; installed: boolean; ready: boolean; brand: string }

/** Built-in agents worth a rail row: primary ones, Pi, and anything installed, ready or enabled. Never the demo unless enabled. */
export function visibleBuiltinAgents<T extends RailCandidate>(
  agents: readonly T[], enabledIds: readonly string[], hiddenIds: Iterable<string> = [],
): T[] {
  const hidden = new Set(hiddenIds);
  return agents.filter((agent) => {
    if (hidden.has(agent.id) || agent.id.startsWith("custom:")) return false;
    const enabled = enabledIds.includes(agent.id);
    if (agent.id === "demo" || agent.brand === "demo") return enabled;
    return agent.tier === "primary" || agent.id === "pi" || agent.installed || agent.ready || enabled;
  });
}

export interface ProvidersSearchItem {
  id: string;
  section: "providers";
  label: string;
  detail: string;
  keywords: readonly string[];
}

/** Search metadata for the Providers section and the Add provider wizard (nb-NO). */
export const PROVIDERS_SEARCH_ITEMS: readonly ProvidersSearchItem[] = [
  { id: "providers", section: "providers", label: "Leverandører", detail: "Agenter, kontoer og instanser på denne maskinen.",
    keywords: ["agenter", "providers", "codex", "claude", "antigravity", "pi", "opencode", "cursor", "copilot"] },
  { id: "providers.add", section: "providers", label: "Legg til leverandør", detail: "Ny konto eller instans i tre trinn.",
    keywords: ["ny", "konto", "instans", "add provider", "veiviser", "acp-registeret"] },
  { id: "providers.detect", section: "providers", label: "Finn installerte", detail: "Søker etter installerte agenter.",
    keywords: ["oppdag", "auto-detect", "skann"] },
  { id: "providers.checked", section: "providers", label: "Sjekk alle", detail: "Tester tilkoblingen til alle aktive leverandører.",
    keywords: ["sjekket", "oppdater", "refresh", "status"] },
  { id: "providers.status", section: "providers", label: "Status", detail: "Installasjon og innlogging.",
    keywords: ["logg inn", "logg ut", "test tilkobling", "autentisert", "chatgpt", "google-konto"] },
  { id: "providers.display-name", section: "providers", label: "Visningsnavn", detail: "Navnet i velgeren og sidepanelet.",
    keywords: ["navn", "etikett", "display name"] },
  { id: "providers.accent", section: "providers", label: "Aksentfarge", detail: "Valgfri markør i leverandørvelgeren.",
    keywords: ["farge", "prikk", "accent"] },
  { id: "providers.usage-access", section: "providers", label: "Brukstilgang", detail: "Leser øktloggen for å vise forbruk.",
    keywords: ["forbruk", "usage", "kvote", "økthistorikk"] },
  { id: "providers.antigravity", section: "providers", label: "Antigravity-kjøremiljø", detail: "Administrert kjøremiljø og fire innloggingsmetoder.",
    keywords: ["google", "vertex ai", "enterprise", "api-nøkkel", "gcp", "installer"] },
  { id: "providers.runtime", section: "providers", label: "Kjøretid", detail: "Binærsti, hjemmemapper og startargumenter.",
    keywords: ["runtime", "harness", "cli", "acp"] },
  { id: "providers.binary", section: "providers", label: "Binærsti", detail: "Kjørbar fil denne instansen bruker.",
    keywords: ["binary path", "kommando", "path"] },
  { id: "providers.codex-home", section: "providers", label: "CODEX_HOME-sti", detail: "Codex-hjemmemappe og konfigurasjon.",
    keywords: ["codex_home", "codex"] },
  { id: "providers.shadow-home", section: "providers", label: "Skyggemappe", detail: "Kontospesifikk Codex-mappe med egen auth.json.",
    keywords: ["shadow home", "auth.json", "flere kontoer"] },
  { id: "providers.claude-config", section: "providers", label: "CLAUDE_CONFIG_DIR", detail: "Egen Claude-konfigurasjonsmappe.",
    keywords: ["claude", "konfigurasjon"] },
  { id: "providers.launch-args", section: "providers", label: "Startargumenter", detail: "Ekstra CLI-argumenter ved øktstart.",
    keywords: ["launch arguments", "argumenter", "flagg"] },
  { id: "providers.env", section: "providers", label: "Miljøvariabler", detail: "Variabler som bare gjelder denne leverandøren.",
    keywords: ["env", "miljø", "api-nøkkel", "base-url"] },
  { id: "providers.instance-id", section: "providers", label: "Instans-ID", detail: "Unik ID for en ekstra konto (for eksempel codex_2).",
    keywords: ["instance id", "flere kontoer", "klon"] },
  { id: "providers.local-acp", section: "providers", label: "Lokal ACP-kommando", detail: "Start en egen agent over Agent Client Protocol.",
    keywords: ["acp", "egendefinert", "kommando", "registeret"] },
];
// #endregion providers-settings-logic

/** A cloned instance as stored by /api/agents/instances. */
export type ProviderInstance = ProviderInstanceDraft;

/** Per-instance fields the server stores for built-in providers too. */
export interface ProviderInstanceMeta {
  accentColor?: string;
  usageAccess?: boolean;
}

export interface ProviderInstancePatch {
  label?: string;
  accentColor?: string | null;
  enabled?: boolean;
  usageAccess?: boolean;
  config?: ProviderInstanceConfig;
  command?: ProviderInstanceDraft["command"];
}

type AuthClient = Pick<typeof api, "startAgentAuth" | "submitAgentAuthCode" | "getAgentAuthStatus" | "cancelAgentAuth">;

export const INSTANCES_UNSUPPORTED_MESSAGE =
  "Serveren støtter ikke flere instanser ennå. Oppdater Agentic Code-serveren for å legge til en ekstra konto.";

export interface ProvidersSettingsV2Props {
  settings: ExtendedSettings;
  agents: readonly AgentStatus[];
  /** Cloned instances from GET /api/agents/instances. */
  instances?: readonly ProviderInstance[];
  /** Accent color and usage access for built-in providers, keyed by agent ID. */
  builtinMeta?: Readonly<Record<string, ProviderInstanceMeta>>;
  busy: boolean;
  /** Shown in the Add provider subtitle. */
  hostName?: string;
  initialInstanceId?: string;
  initialAuthSession?: AuthView;
  /** When the providers were last probed, if the caller tracks it. */
  checkedAt?: number | null;
  registryAgents?: readonly AcpRegistryAgent[];
  save: (patch: SettingsPatch) => Promise<boolean>;
  run: (key: string, action: () => ActionResult) => Promise<void>;
  onProbeAgent: (agentId: string) => ActionResult;
  onAutoDetect: () => ActionResult;
  /** POST /api/agents/instances. Local ACP commands fall back to settings.customAgents without it. */
  onCreateInstance?: (draft: ProviderInstanceDraft, options: { startLogin: boolean }) => ActionResult;
  /** PATCH /api/agents/instances/:id — also receives accent and usage access for built-ins (ID = agent ID). */
  onUpdateInstance?: (instanceId: string, patch: ProviderInstancePatch) => ActionResult;
  /** DELETE /api/agents/instances/:id */
  onRemoveInstance?: (instanceId: string) => ActionResult;
  /** Defaults to POST /api/agents/:id/auth/logout. */
  onLogout?: (agentId: string) => ActionResult;
  renderAgentIcon?: RenderAgentIcon;
  authClient?: AuthClient;
}

interface Target {
  key: string;
  id: string;
  source: "builtin" | "instance" | "custom";
  kind: ProviderKind | null;
  name: string;
  defaultName: string;
  displayName: string;
  status?: AgentStatus;
  brand?: AgentStatus["brand"];
  accent?: string;
  accentColor?: string;
  usageAccess: boolean;
  enabled: boolean;
  config: ProviderInstanceConfig;
  parentId?: string;
}

function safeUrl(url: string | undefined) {
  if (!url || !URL.canParse(url)) return;
  const parsed = new URL(url);
  return ["https:", "http:"].includes(parsed.protocol) && !parsed.username && !parsed.password ? parsed.href : undefined;
}

function useNow(intervalMs: number) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), intervalMs);
    return () => window.clearInterval(timer);
  }, [intervalMs]);
  return now;
}

export function ProvidersSettingsV2({
  settings, agents, instances = [], builtinMeta = {}, busy, hostName, initialInstanceId, initialAuthSession, checkedAt: initialCheckedAt,
  registryAgents, save, run, onProbeAgent, onAutoDetect, onCreateInstance, onUpdateInstance, onRemoveInstance,
  onLogout = (agentId) => api.logoutAgent(agentId), renderAgentIcon, authClient = api,
}: ProvidersSettingsV2Props) {
  const [selected, setSelected] = useState<string | undefined>(initialInstanceId);
  const [checkedAt, setCheckedAt] = useState<number | null>(initialCheckedAt ?? null);
  const [wizard, setWizard] = useState<{ kind?: ProviderKind } | null>(null);
  const [pendingLogin, setPendingLogin] = useState<{ id: string; session: AuthView } | null>(initialInstanceId && initialAuthSession ? { id: initialInstanceId, session: initialAuthSession } : null);
  const [notice, setNotice] = useState("");
  const now = useNow(30_000);
  const customAgents = settings.customAgents ?? [];

  useEffect(() => { if (initialCheckedAt) setCheckedAt(initialCheckedAt); }, [initialCheckedAt]);

  const targets = useMemo<Target[]>(() => {
    const instanceIds = new Set(instances.map(({ instanceId }) => instanceId));
    const customStatusIds = new Set(customAgents.flatMap((custom) => findCustomStatus(agents, custom)?.id ?? []));
    const rank = (id: string) => {
      const index = PROVIDER_KINDS.findIndex(({ agentId }) => agentId === id);
      return index < 0 ? PROVIDER_KINDS.length : index;
    };
    // T3 order: Codex, Claude, Antigravity, OpenCode, Cursor, Copilot, Pi, then the rest in catalog order.
    const builtins = visibleBuiltinAgents(agents, settings.enabledAgents, [...instanceIds, ...customStatusIds])
      .map((agent, index) => ({ agent, index })).sort((a, b) => rank(a.agent.id) - rank(b.agent.id) || a.index - b.index)
      .map(({ agent }) => agent);
    const statusFor = (id: string) => agents.find((agent) => agent.id === id);

    const instanceTarget = (instance: ProviderInstance): Target => {
      const parent = instance.driverAgentId ? statusFor(instance.driverAgentId) : undefined;
      return {
        key: `instance/${instance.instanceId}`, id: instance.instanceId, source: "instance", kind: instance.kind,
        name: instance.label, defaultName: providerKindMeta(instance.kind).label, displayName: instance.label,
        status: statusFor(instance.instanceId), brand: parent?.brand, accent: parent?.accent,
        accentColor: instance.accentColor, usageAccess: instance.usageAccess, enabled: instance.enabled,
        config: instance.config, parentId: instance.driverAgentId ?? undefined,
      };
    };

    const rows: Target[] = [];
    for (const agent of builtins) {
      const config = agentConfigFor(settings, agent.id);
      const kind = providerKindForAgentId(agent.id);
      const defaultName = kind ? providerKindMeta(kind).label : agent.name;
      rows.push({
        key: `builtin/${agent.id}`, id: agent.id, source: "builtin", kind,
        name: agent.name, defaultName, displayName: config.displayName?.trim() || defaultName, status: agent,
        brand: agent.brand, accent: agent.accent, accentColor: builtinMeta[agent.id]?.accentColor,
        usageAccess: builtinMeta[agent.id]?.usageAccess ?? false, enabled: settings.enabledAgents.includes(agent.id),
        config: {
          binaryPath: config.binaryPath, homePath: config.homePath, shadowHomePath: config.shadowHomePath,
          launchArgs: config.launchArgs, envVars: config.envVars, authMethod: config.authMethod,
          gcpProject: config.gcpProject, gcpLocation: config.gcpLocation,
        },
      });
      for (const instance of instances) if (instance.driverAgentId === agent.id) rows.push(instanceTarget(instance));
    }
    const placed = new Set(rows.map(({ id }) => id));
    for (const instance of instances) if (!placed.has(instance.instanceId)) rows.push(instanceTarget(instance));
    for (const custom of customAgents) {
      const status = findCustomStatus(agents, custom);
      const enabledId = status?.id ?? custom.id;
      rows.push({
        key: `custom/${custom.id}`, id: custom.id, source: "custom", kind: "acp-local", name: custom.name,
        defaultName: custom.name, displayName: custom.name, status, brand: status?.brand,
        accentColor: builtinMeta[custom.id]?.accentColor, usageAccess: builtinMeta[custom.id]?.usageAccess ?? false,
        enabled: settings.enabledAgents.includes(enabledId) || settings.enabledAgents.includes(custom.id),
        config: { binaryPath: custom.command, launchArgs: custom.args, envVars: custom.envVars },
      });
    }
    return rows;
  }, [agents, instances, customAgents, settings, builtinMeta]);

  const current = targets.find(({ id }) => id === selected) ?? targets.find(({ enabled }) => enabled) ?? targets[0];

  const existing: ExistingProviderInstance[] = useMemo(() => targets.map((target) => ({
    instanceId: target.id, kind: target.kind, config: target.source === "custom" ? undefined : target.config,
  })), [targets]);

  async function setEnabled(target: Target, enabled: boolean) {
    if (target.source === "instance") {
      if (!onUpdateInstance) throw new Error(INSTANCES_UNSUPPORTED_MESSAGE);
      return onUpdateInstance(target.id, { enabled });
    }
    const ids = new Set(settings.enabledAgents);
    const id = target.status?.id ?? target.id;
    if (enabled) ids.add(id); else { ids.delete(id); ids.delete(target.id); }
    return save({ enabledAgents: [...ids] });
  }

  async function checkAll() {
    await run("probe-all", async () => {
      for (const target of targets) {
        if (!target.status || !(target.enabled || target.status.installed)) continue;
        await onProbeAgent(target.status.id);
      }
      setCheckedAt(Date.now());
    });
  }

  async function createInstance(draft: ProviderInstanceDraft, { startLogin }: { startLogin: boolean }) {
    setNotice("");
    if (draft.kind === "acp-local" || draft.kind === "acp-registry") {
      if (onCreateInstance) await onCreateInstance(draft, { startLogin: false });
      else {
        const created: CustomAgent = {
          id: draft.instanceId, name: draft.label, command: draft.command?.command ?? "",
          ...(draft.command?.args.length && { args: draft.command.args }),
          ...(draft.config.envVars && Object.keys(draft.config.envVars).length && { envVars: draft.config.envVars }),
        };
        const ok = await save({
          customAgents: [...customAgents, created],
          enabledAgents: [...new Set([...settings.enabledAgents, created.id])],
        });
        if (!ok) throw new Error("Leverandøren ble ikke lagret.");
      }
      setSelected(draft.instanceId);
      return;
    }
    if (!onCreateInstance) throw new Error(INSTANCES_UNSUPPORTED_MESSAGE);
    const created = await onCreateInstance(draft, { startLogin });
    // The server may assign its own ID (PR #4 uses `inst:<brand>:<id>`); follow it when the caller returns one.
    const createdId = created && typeof created === "object" && typeof (created as { id?: unknown }).id === "string"
      ? (created as { id: string }).id : draft.instanceId;
    setSelected(createdId);
    if (!startLogin) return;
    try {
      const session = await authClient.startAgentAuth(createdId);
      setPendingLogin({ id: createdId, session });
      const url = safeUrl(session.authUrl);
      if (url) window.open(url, "_blank", "noopener,noreferrer");
    } catch {
      setNotice(`${draft.label} er lagt til. Logg inn fra instansen når serveren har startet den.`);
    }
  }

  return (
    <div className="t3-settings-stack">
      <div className="t3-section-heading">
        <h3><Highlight text="Leverandører" />
          <button type="button" className="t3-icon-button" aria-label="Legg til leverandør" title="Legg til leverandør"
            onClick={() => setWizard({})}><Plus size={15} aria-hidden="true" /></button>
        </h3>
        <div className="t3-panel-actions">
          <button type="button" className={`${buttonClass} text-muted`} disabled={busy} onClick={() => void checkAll()}
            title={checkedAt ? new Intl.DateTimeFormat("nb-NO", { dateStyle: "short", timeStyle: "short" }).format(checkedAt) : "Sjekk alle"}>
            <RefreshCw size={13} aria-hidden="true" className={busy ? "animate-spin" : undefined} />
            <span>{checkedAt ? formatCheckedAgo(checkedAt, now) : "Sjekk alle"}</span>
          </button>
          <button type="button" className={buttonClass} disabled={busy} onClick={() => void run("detect", onAutoDetect)}>
            <ScanSearch size={14} aria-hidden="true" /> Finn installerte
          </button>
        </div>
      </div>
      {notice && <p role="status" className="t3-muted">{notice}</p>}

      <div className="t3-provider-layout">
        <ul aria-label="Leverandører" className="t3-provider-list">
          {targets.map((target) => {
            const status = target.status as AgentStatusCompat | undefined;
            const authLabel = target.brand === "antigravity" ? authLabels[target.config.authMethod ?? "google-account"] : undefined;
            const account = status?.accountLabel ?? (target.brand ? defaultAccountLabel(target.brand, authLabel) : undefined);
            const isSelected = target.key === current?.key;
            return (
              <li key={target.key} className="t3-provider-row" data-selected={isSelected} data-source={target.source}>
                <button type="button" className="t3-provider-select" aria-pressed={isSelected} onClick={() => setSelected(target.id)}>
                  <TargetIcon target={target} size={16} renderAgentIcon={renderAgentIcon} />
                  <span>
                    <strong className="flex items-center gap-1.5">
                      <span className="min-w-0 truncate"><Highlight text={target.displayName} /></span>
                      {target.accentColor && <span aria-label={`Aksentfarge ${target.accentColor}`} role="img"
                        className="size-2 shrink-0 rounded-full" style={{ background: target.accentColor }} />}
                      {status?.version && <span className="t3-version t3-number">{formatVersion(status.version)}</span>}
                    </strong>
                    <small><span data-state={status?.ready ? "ready" : status?.installed ? "login" : "missing"}>
                      {railStatusLine({
                        enabled: target.enabled, installed: status?.installed, ready: status?.ready,
                        authenticated: status?.authenticated, known: !!status,
                      }, account)}
                    </span></small>
                  </span>
                </button>
                <PanelSwitch label={`Aktiver ${target.displayName}`} checked={target.enabled}
                  disabled={busy || (target.source === "instance" && !onUpdateInstance)}
                  onChange={(value) => void run(`toggle/${target.id}`, () => setEnabled(target, value))} />
              </li>
            );
          })}
          <li className="t3-provider-add-row">
            <button type="button" className="t3-provider-add" onClick={() => setWizard({})}>
              <Plus size={15} aria-hidden="true" /> Legg til leverandør
            </button>
          </li>
        </ul>

        {current ? (
          <ProviderDetailsV2 key={`${current.key}/${pendingLogin?.id === current.id ? pendingLogin.session.sessionId : ""}`}
            target={current} targets={targets} settings={settings} busy={busy} save={save} run={run}
            onProbe={onProbeAgent} onUpdateInstance={onUpdateInstance} onRemoveInstance={onRemoveInstance} onLogout={onLogout}
            initialSession={pendingLogin?.id === current.id ? pendingLogin.session : undefined}
            onRemoved={() => setSelected(undefined)} renderAgentIcon={renderAgentIcon} authClient={authClient} />
        ) : <p className="t3-empty">Ingen leverandører er tilgjengelige.</p>}
      </div>

      {wizard && (
        <AddProviderWizardV2 agents={agents} existingInstances={existing} registryAgents={registryAgents ?? CATALOG_REGISTRY_AGENTS} hostName={hostName}
          initialKind={wizard.kind} onClose={() => setWizard(null)} onCreate={async (draft, options) => { await createInstance(draft, options); setWizard(null); }} renderAgentIcon={renderAgentIcon} />
      )}
    </div>
  );
}

function TargetIcon({ target, size, renderAgentIcon }: { target: Target; size: number; renderAgentIcon?: RenderAgentIcon }) {
  const command = target.source === "custom" ? target.config.binaryPath : undefined;
  return (
    <BrandBadge name={target.displayName} accent={target.accentColor ?? target.accent}>
      {registryAgentIcon({ brand: target.brand, id: target.parentId ?? target.id, name: target.name, command }, size, renderAgentIcon)}
    </BrandBadge>
  );
}

function ProviderDetailsV2({
  target, targets, settings, busy, save, run, onProbe, onUpdateInstance, onRemoveInstance, onLogout, initialSession,
  onRemoved, renderAgentIcon, authClient,
}: {
  target: Target;
  targets: readonly Target[];
  settings: ExtendedSettings;
  busy: boolean;
  save: (patch: SettingsPatch) => Promise<boolean>;
  run: (key: string, action: () => ActionResult) => Promise<void>;
  onProbe: (agentId: string) => ActionResult;
  onUpdateInstance?: ProvidersSettingsV2Props["onUpdateInstance"];
  onRemoveInstance?: ProvidersSettingsV2Props["onRemoveInstance"];
  onLogout: (agentId: string) => ActionResult;
  initialSession?: AuthView;
  onRemoved: () => void;
  renderAgentIcon?: RenderAgentIcon;
  authClient: AuthClient;
}) {
  const [confirm, setConfirm] = useState<"reset" | "logout" | "remove" | null>(null);
  const [error, setError] = useState("");
  const usageId = useId();
  const status = target.status as AgentStatusCompat | undefined;
  const kind = target.kind;
  const removable = target.source !== "builtin" && (target.source === "custom" || !!onRemoveInstance);
  const canUpdateMeta = !!onUpdateInstance;
  const statusText = !target.enabled ? "Deaktivert"
    : !status ? "Serveren har ikke startet denne instansen ennå."
    : status.authenticated || status.ready ? status.accountLabel ? `Autentisert som ${status.accountLabel}` : "Autentisert"
    : !status.installed ? "Ikke installert på denne maskinen" : "Innlogging kreves";

  function updateCustom(patch: Partial<CustomAgent>) {
    return save({ customAgents: (settings.customAgents ?? []).map((entry) => entry.id === target.id ? { ...entry, ...patch } : entry) });
  }

  async function saveConfig(patch: ProviderInstanceConfig) {
    if (kind && target.source !== "custom") {
      const others = targets.filter(other => other.kind && other.source !== "custom")
        .map(other => ({ instanceId: other.id, kind: other.kind!, config: other.config }));
      const config = { ...target.config, ...patch };
      if (patch.envPatch) config.envVars = Object.fromEntries(Object.entries(patch.envPatch)
        .filter((entry): entry is [string, string] => entry[1] !== null));
      const problems = isolationViolations({ instanceId: target.id, kind, config }, others, target.source === "builtin");
      if (problems.length) throw new Error(problems[0]);
    }
    if (target.source === "builtin") {
      const { managedRuntime: _managed, ...rest } = patch;
      return save(patchAgentConfig(settings, target.id, rest as AgentConfig));
    }
    if (target.source === "custom") {
      if (patch.binaryPath !== undefined && !patch.binaryPath.trim()) throw new Error("Kommandoen kan ikke være tom.");
      return updateCustom({
        ...(patch.binaryPath !== undefined && { command: patch.binaryPath.trim() }),
        ...(patch.launchArgs !== undefined && { args: patch.launchArgs }),
        ...("envVars" in patch && { envVars: patch.envVars }),
      });
    }
    if (!onUpdateInstance || !kind) throw new Error(INSTANCES_UNSUPPORTED_MESSAGE);
    return onUpdateInstance(target.id, { config: patch });
  }

  function saveName(name: string) {
    if (target.source === "builtin") return save(patchAgentConfig(settings, target.id, { displayName: name }));
    if (!name) throw new Error("Navnet kan ikke være tomt.");
    if (target.source === "custom") return updateCustom({ name });
    if (!onUpdateInstance) throw new Error(INSTANCES_UNSUPPORTED_MESSAGE);
    return onUpdateInstance(target.id, { label: name });
  }

  async function act(action: () => ActionResult) {
    setError("");
    try { await action(); } catch (failure) { setError(actionError(failure)); }
  }

  async function reset() {
    if (target.source === "builtin") {
      await save(patchAgentConfig(settings, target.id, {
        displayName: undefined, binaryPath: undefined, homePath: undefined, shadowHomePath: undefined,
        launchArgs: undefined, envVars: undefined,
      }));
    } else if (target.source === "instance" && kind && onUpdateInstance) {
      const defaults = buildInstanceDraft({ kind, instanceId: target.id });
      await onUpdateInstance(target.id, { label: defaults.label, config: { ...defaults.config, binaryPath: "", envVars: {}, launchArgs: [], gcpProject: "", gcpLocation: "" } });
    }
    setConfirm(null);
  }

  async function remove() {
    if (target.source === "custom") {
      const ok = await save({
        customAgents: (settings.customAgents ?? []).filter(({ id }) => id !== target.id),
        enabledAgents: settings.enabledAgents.filter((id) => id !== target.id && id !== status?.id),
      });
      if (!ok) return;
    } else if (onRemoveInstance) {
      await onRemoveInstance(target.id);
    }
    setConfirm(null);
    onRemoved();
  }

  async function logout() {
    await onLogout(target.id);
    setConfirm(null);
    await onProbe(target.id);
  }

  const method = status ? authMethodFor(status) : "cli";
  const isAntigravity = target.brand === "antigravity" || kind === "antigravity";

  const env = target.source === "instance" ? maskedInstanceEnv(target.id, settings.secretMetadata, isAntigravity) : target.config.envVars;
  const [envRevision, setEnvRevision] = useState(0);
  return (
    <div className="t3-provider-details" data-provider-kind={kind ?? undefined}>
      <div className="t3-provider-head">
        <h3><TargetIcon target={target} size={17} renderAgentIcon={renderAgentIcon} />{target.displayName}</h3>
        <div className="t3-panel-actions">
          {target.source !== "custom" && (
            <button type="button" className="t3-icon-button" aria-label="Tilbakestill til standard" title="Tilbakestill til standard"
              disabled={busy || (target.source === "instance" && !onUpdateInstance)} onClick={() => setConfirm("reset")}>
              <RotateCcw size={14} aria-hidden="true" />
            </button>
          )}
          {removable && (
            <button type="button" className="t3-icon-button" aria-label={`Fjern ${target.displayName}`} title="Fjern"
              disabled={busy} onClick={() => setConfirm("remove")}><Trash2 size={14} aria-hidden="true" /></button>
          )}
        </div>
      </div>

      {confirm && (
        <div className="t3-confirm" role="alertdialog" aria-label={confirm === "logout" ? "Logg ut" : confirm === "reset" ? "Tilbakestill" : "Fjern leverandøren"}>
          <p>{confirm === "reset"
            ? `Tilbakestille visningsnavn, kjøretid og miljøvariabler for ${target.displayName}?`
            : confirm === "logout" ? `Logge ut av ${target.displayName}? ${target.source === "instance" ? "Lagret innlogging fjernes. Hvis leverandøren mangler utlogging, nullstilles den isolerte profilen." : "Lagret innlogging fjernes."}`
            : target.source === "instance" ? `Fjerne ${target.displayName}? Den isolerte profilmappen og lagret innlogging på disken slettes permanent.`
            : `Fjerne ${target.displayName} fra Agentic Code?`}</p>
          <div className="t3-panel-actions">
            <button type="button" className={buttonClass} onClick={() => setConfirm(null)}>Avbryt</button>
            <button type="button" className={`${outlineButtonClass} t3-danger-text`} disabled={busy}
              onClick={() => void act(confirm === "logout" ? logout : confirm === "reset" ? reset : remove)}>
              {confirm === "logout" ? "Logg ut" : confirm === "reset" ? "Tilbakestill" : "Fjern leverandøren"}
            </button>
          </div>
        </div>
      )}
      {error && <p role="alert" className="t3-panel-error">{error}</p>}

      <section className="t3-provider-section" aria-label="Status og innlogging">
        <SettingRow label="Status" detail={<span data-state={status?.ready ? "ready" : "pending"}>{statusText}</span>}>
          {(target.source === "instance" || (status && target.enabled && (status.authenticated || status.ready) && method !== "cli" && !isAntigravity)) && (
            <button type="button" className={outlineButtonClass} disabled={busy}
              onClick={() => setConfirm("logout")}>
              <LogOut size={14} aria-hidden="true" /> Logg ut
            </button>
          )}
          {!status && (
            <button type="button" className={outlineButtonClass} disabled={busy}
              onClick={() => void run(`probe/${target.id}`, () => onProbe(target.id))}>
              <RefreshCw size={14} aria-hidden="true" /> Test tilkobling
            </button>
          )}
        </SettingRow>
        {status && target.source === "builtin" && isAntigravity && (
          <AntigravitySetup agent={status} config={agentConfigFor(settings, status.id)}
            secret={settings.secretMetadata?.[ANTIGRAVITY_API_KEY]}
            onSave={(patch) => save(patchAgentConfig(settings, status.id, patch))} onProbe={onProbe} />
        )}
        {target.source === "instance" && isAntigravity && (
          <AntigravityInstanceAuth hasKey={!!settings.secretMetadata?.[`env.instance.${target.id}.ANTIGRAVITY_API_KEY`]} config={target.config} disabled={busy || !onUpdateInstance} onSave={saveConfig} />
        )}
        {status && !isAntigravity && !status.installed && status.installCommand && (
          <CopyCommand command={status.installCommand} label="Kopier installasjonskommando" />
        )}
        {status && <AgentLoginPanel agent={status} onProbe={onProbe} client={authClient} initialSession={initialSession} />}
        {status?.error && <p className="t3-muted">{status.error}</p>}
      </section>

      <section className="t3-provider-section">
        <SettingRow label="Visningsnavn">
          <div className="flex items-center gap-1.5">
            <AccentDotPicker value={target.accentColor} disabled={busy || !canUpdateMeta}
              onChange={(accentColor) => void act(() => onUpdateInstance?.(target.id, { accentColor: accentColor ?? null }))} />
            <NameField value={target.source === "builtin" ? agentConfigFor(settings, target.id).displayName ?? "" : target.displayName}
              placeholder={target.defaultName} onSave={saveName} />
          </div>
        </SettingRow>
        <SettingRow label="Brukstilgang" id={usageId}
          detail={canUpdateMeta ? "Leser øktloggen for å vise forbruk og kvoter." : "Leser øktloggen. Krever en nyere server."}>
          <PanelSwitch label={`Brukstilgang for ${target.displayName}`} checked={target.usageAccess} describedBy={usageId}
            disabled={busy || !canUpdateMeta}
            onChange={(usageAccess) => void act(() => onUpdateInstance?.(target.id, { usageAccess }))} />
        </SettingRow>
      </section>

      <section className="t3-provider-section" aria-labelledby={`${usageId}-runtime`}>
        <h4 id={`${usageId}-runtime`}>Kjøretid</h4>
        <RuntimeFieldsV2 target={target} disabled={busy || (target.source === "instance" && !onUpdateInstance)} onSave={saveConfig} />
      </section>

      <section className="t3-provider-section" aria-labelledby={`${usageId}-env`}>
        <h4 id={`${usageId}-env`}>Miljø</h4>
        <EnvVarEditor key={`${envRevision}/${JSON.stringify(env ?? {})}`} value={env}
          disabled={target.source === "instance" && !onUpdateInstance}
          onSave={async envVars => {
            if (target.source !== "instance") return saveConfig({ envVars });
            await saveConfig({ envPatch: instanceEnvChanges(env ?? {}, envVars) });
            setEnvRevision(value => value + 1);
          }} />
      </section>
    </div>
  );
}

/** A display name input that saves on Enter or blur; sits beside the accent dot, as in T3 Code. */
function NameField({ value, placeholder, onSave }: { value: string; placeholder: string; onSave: (value: string) => ActionResult }) {
  const [draft, setDraft] = useState(value);
  const [state, setState] = useState<"idle" | "saving" | "saved">("idle");
  const [error, setError] = useState("");
  useEffect(() => setDraft(value), [value]);

  async function commit() {
    if (draft.trim() === value.trim()) return;
    setState("saving");
    setError("");
    try {
      const result = await onSave(draft.trim());
      setState(result === false ? "idle" : "saved");
    } catch (failure) {
      setState("idle");
      setDraft(value);
      setError(actionError(failure));
    }
  }

  return (
    <span className="grid gap-1">
      <input className="min-h-9 w-[min(16rem,100%)] min-w-0 rounded-md border border-control-border/60 bg-background px-2.5 py-1.5 text-sm text-foreground placeholder:text-muted"
        aria-label="Visningsnavn" value={draft} placeholder={placeholder} autoComplete="off" spellCheck={false}
        aria-invalid={error ? true : undefined}
        onChange={(event) => { setDraft(event.target.value); setState("idle"); }} onBlur={() => void commit()}
        onKeyDown={(event) => {
          if (event.key === "Enter") { event.preventDefault(); void commit(); }
          if (event.key === "Escape" && draft !== value) { event.preventDefault(); setDraft(value); }
        }} />
      {state !== "idle" && <span role="status" className="t3-save-state">{state === "saving" ? "Lagrer…" : "Lagret"}</span>}
      {error && <span role="alert" className="t3-field-error">{error}</span>}
    </span>
  );
}

function RuntimeFieldsV2({ target, onSave, disabled }: {
  target: Target; onSave: (patch: ProviderInstanceConfig) => ActionResult; disabled?: boolean;
}) {
  const { config, kind } = target;
  const meta = kind ? providerKindMeta(kind) : null;
  const harnessId = target.parentId ?? target.id;
  const binary = catalogBinary(harnessId);
  const label = meta && target.source !== "custom" ? meta.label : target.defaultName;

  if (target.source === "custom") {
    return (
      <>
        <ConfigInput label="Binærsti" mono value={config.binaryPath ?? ""} placeholder="min-agent" disabled={disabled}
          detail="Kommandoen som starter ACP-agenten." onSave={(binaryPath) => onSave({ binaryPath })} />
        <ConfigInput label="Startargumenter" mono value={formatLaunchArgs(config.launchArgs)} placeholder="--acp" disabled={disabled}
          detail="Argumenter som sendes til kommandoen ved oppstart." onSave={(text) => onSave({ launchArgs: parseLaunchArgs(text) })} />
      </>
    );
  }

  return (
    <>
      <ConfigInput label="Binærsti" mono value={config.binaryPath ?? ""} placeholder={binary || "kommando"} disabled={disabled}
        detail={kind === "antigravity"
          ? "La stå tomt for å bruke det administrerte kjøremiljøet eller søke i PATH."
          : `Sti til ${label}-binæren denne instansen bruker.`}
        onSave={(binaryPath) => onSave({ binaryPath })} />
      {target.source === "instance" && <SettingRow label="Profilmappe" detail="Serveren administrerer denne mappen.">
        <input className={inputClass} aria-label="Profilmappe" value={config.profileDir ?? ""} readOnly />
      </SettingRow>}
      {target.source === "builtin" && kind === "codex" && (
        <>
          <ConfigInput label="CODEX_HOME-sti" mono value={config.homePath ?? ""} placeholder="~/.codex" disabled={disabled}
            detail="Egen Codex-hjemmemappe og konfigurasjonsmappe." onSave={(homePath) => onSave({ homePath })} />
          <ConfigInput label="Skyggemappe" mono value={config.shadowHomePath ?? ""} disabled={disabled}
            placeholder={"~/.codex-t3/personlig"}
            detail="Kontospesifikk Codex-mappe. Holder auth.json atskilt, men deler tilstand fra CODEX_HOME."
            onSave={(shadowHomePath) => onSave({ shadowHomePath })} />
        </>
      )}
      {target.source === "builtin" && kind === "claude" && (
        <ConfigInput label="CLAUDE_CONFIG_DIR" mono value={config.homePath ?? ""} disabled={disabled}
          placeholder={"~/.claude"}
          detail="Egen Claude-konfigurasjonsmappe. Holder innloggingen atskilt fra andre Claude-instanser."
          onSave={(homePath) => onSave({ homePath })} />
      )}
      {target.source === "builtin" && kind === "pi" && (
        <ConfigInput label="PI_CODING_AGENT_DIR" mono value={config.homePath ?? ""} disabled={disabled}
          placeholder={"~/.pi/agent"}
          detail="Pis egen agentmappe. Pi bruker bare sine egne innlogginger."
          onSave={(homePath) => onSave({ homePath })} />
      )}
      <ConfigInput label="Startargumenter" mono value={formatLaunchArgs(config.launchArgs)} disabled={disabled}
        placeholder={kind === "codex" ? "" : undefined}
        detail={kind === "codex" ? "Ekstra CLI-argumenter som sendes til codex app-server når en økt starter."
          : `Ekstra argumenter som sendes til ${label} når en økt starter. Anførselstegn holder mellomrom samlet.`}
        onSave={(text) => onSave({ launchArgs: parseLaunchArgs(text) })} />
    </>
  );
}

/** Sign-in method and GCP settings for a cloned Antigravity instance, stored on the instance itself. */
function AntigravityInstanceAuth({ hasKey, config, disabled, onSave }: {
  hasKey: boolean;
  config: ProviderInstanceConfig; disabled?: boolean; onSave: (patch: ProviderInstanceConfig) => ActionResult;
}) {
  const id = useId();
  const [key, setKey] = useState("");
  const method = config.authMethod ?? "google-account";
  const [error, setError] = useState("");
  return (
    <>
      <SettingRow label="Innloggingsmetode" htmlFor={id} detail="Instansen logger inn med Antigravitys egen innlogging i sin egen profil.">
        <select id={id} className={selectClass} value={method} disabled={disabled}
          onChange={(event) => {
            setError("");
            void Promise.resolve(onSave({ authMethod: event.target.value as AntigravityAuthMethod }))
              .catch((failure: unknown) => setError(actionError(failure)));
          }}>
          {ANTIGRAVITY_AUTH_METHODS.map((value) => <option key={value} value={value}>{authLabels[value]}</option>)}
        </select>
      </SettingRow>
      {(method === "gemini-enterprise" || method === "vertex-ai") && (
        <>
          <ConfigInput label="GCP-prosjekt" mono value={config.gcpProject ?? ""} placeholder="mitt-prosjekt" disabled={disabled}
            onSave={(gcpProject) => onSave({ gcpProject })} />
          <ConfigInput label="GCP-region" mono value={config.gcpLocation ?? ""} placeholder="europe-west1" disabled={disabled}
            onSave={(gcpLocation) => onSave({ gcpLocation })} />
        </>
      )}
      <SettingRow label="API-nøkkel" htmlFor={`${id}-key`}>
        <input className={inputClass} type="password" id={`${id}-key`} value={key} autoComplete="new-password" placeholder={hasKey ? "•••••••• (lagret)" : "API-nøkkel"}
          disabled={disabled} onChange={event => setKey(event.target.value)} />
        <button type="button" className={buttonClass} disabled={disabled || !key.trim()}
          onClick={() => void Promise.resolve(onSave({ antigravityApiKey: key.trim() })).then(() => setKey("")).catch(e => setError(actionError(e)))}>Lagre</button>
        {hasKey && <button type="button" className={buttonClass} disabled={disabled}
          onClick={() => void Promise.resolve(onSave({ antigravityApiKey: null })).then(() => setKey("")).catch(e => setError(actionError(e)))}>Fjern</button>}
      </SettingRow>
      {error && <p role="alert" className="t3-panel-error">{error}</p>}
    </>
  );
}

export default ProvidersSettingsV2;
