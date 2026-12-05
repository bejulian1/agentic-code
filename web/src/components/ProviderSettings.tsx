import { useEffect, useId, useRef, useState } from "react";
import type { FormEvent } from "react";
import {
  ArrowDown, ArrowUp, Eye, EyeOff, ExternalLink, KeyRound, LogIn, Plus, RefreshCw, ScanSearch, Star, Trash2,
} from "lucide-react";
import { AGENT_CATALOG } from "../../../shared/agents.ts";
import { ANTIGRAVITY_API_KEY } from "../../../shared/protocol.ts";
import type { AgentStatus } from "../../../shared/protocol.ts";
import { api, isUnsupportedEndpoint, UNSUPPORTED_ENDPOINT_MESSAGE } from "../lib/api.ts";
import {
  agentConfigFor, agentDisplayName, authMethodFor, driverLabel, envRowsToMap, formatLaunchArgs, LOGIN_LABELS,
  loginStateLabel, parseLaunchArgs, patchAgentConfig,
} from "../lib/settings-compat.ts";
import type {
  AgentConfig, AgentStatusCompat, AuthSessionStatus, CustomAgent, EnvRow, ExtendedSettings, SettingsPatch,
} from "../lib/settings-compat.ts";
import {
  BrandBadge, CopyCommand, Highlight, PanelSwitch, SettingRow, actionError, buttonClass, inputClass,
  orderProviderModels, outlineButtonClass, primaryButtonClass, readProviderProfiles,
} from "./SettingsPrimitives.tsx";
import { AntigravitySetup } from "./AntigravitySetup.tsx";
import type { ActionResult, RenderAgentIcon } from "./SettingsPrimitives.tsx";

type Client = Pick<typeof api, "startAgentAuth" | "submitAgentAuthCode" | "getAgentAuthStatus" | "cancelAgentAuth">;

export function catalogBinary(agentId: string) {
  return AGENT_CATALOG.find(({ id }) => id === agentId)?.command ?? "";
}

export function isCodex(agent: Pick<AgentStatus, "brand">) {
  return agent.brand === "codex";
}

/** A custom agent's runtime status, whether the server reports it under its own ID or with a custom: prefix. */
export function findCustomStatus(agents: readonly AgentStatus[], custom: CustomAgent) {
  return agents.find(({ id }) => id === custom.id || id === `custom:${custom.id}`);
}

export function customAgentId(name: string, existing: readonly CustomAgent[]) {
  const base = name.normalize("NFKD").replace(/[̀-ͯ]/g, "").toLowerCase()
    .replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 32) || "agent";
  let id = base;
  for (let index = 2; existing.some((agent) => agent.id === id); index++) id = `${base}-${index}`;
  return id;
}

/* ------------------------------------------------------------------------------------------------
 * Login
 * ---------------------------------------------------------------------------------------------- */

export interface AuthView {
  sessionId: string;
  status: AuthSessionStatus;
  authUrl?: string;
  userCode?: string;
  needsCodePaste: boolean;
  message: string;
}

function safeUrl(url: string | undefined) {
  if (!url || !URL.canParse(url)) return;
  const parsed = new URL(url);
  return ["https:", "http:"].includes(parsed.protocol) && !parsed.username && !parsed.password ? parsed.href : undefined;
}

export interface AgentLoginPanelProps {
  agent: AgentStatus;
  onProbe: (agentId: string) => ActionResult;
  /** Called after a completed login, with the refreshed agent when the server sent one. */
  onAuthenticated?: (agent?: AgentStatus) => void;
  /** Hide the connection test when the surrounding form has its own. */
  showProbe?: boolean;
  /** Resumes a login that is already in progress. */
  initialSession?: AuthView;
  client?: Client;
}

/**
 * ChatGPT and Claude logins open the provider's page; Google logins for Antigravity also
 * take the code the browser shows back. Other agents use a live connection test.
 */
export function AgentLoginPanel({ agent: base, onProbe, onAuthenticated, showProbe = true, initialSession, client = api }: AgentLoginPanelProps) {
  const agent = base as AgentStatusCompat;
  const method = authMethodFor(agent);
  const [session, setSession] = useState<AuthView | null>(initialSession ?? null);
  const [code, setCode] = useState("");
  const [pending, setPending] = useState<"start" | "code" | "cancel" | "probe" | null>(null);
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const [unsupported, setUnsupported] = useState(false);
  const sessionRef = useRef<AuthView | null>(null);
  const codeId = useId();
  sessionRef.current = session;
  const active = session && (session.status === "pending" || session.status === "awaiting-code");
  const showCodeField = !!active && (session.needsCodePaste || session.status === "awaiting-code" || method === "google-code");
  const authUrl = safeUrl(session?.authUrl);

  useEffect(() => () => {
    const current = sessionRef.current;
    if (current && (current.status === "pending" || current.status === "awaiting-code")) {
      void client.cancelAgentAuth(agent.id, current.sessionId).catch(() => undefined);
    }
  }, [agent.id, client]);

  useEffect(() => {
    if (!active || !session) return;
    const controller = new AbortController();
    const timer = window.setInterval(() => {
      void client.getAgentAuthStatus(agent.id, session.sessionId, controller.signal).then((status) => {
        if (controller.signal.aborted) return;
        setSession((current) => current && current.sessionId === status.sessionId ? { ...current, ...status } : current);
        if (status.status === "completed") finishLogin(status.message, status.agent);
        if (status.status === "failed") setError(status.message || "Innloggingen mislyktes.");
      }).catch((failure: unknown) => {
        if (controller.signal.aborted) return;
        if (isUnsupportedEndpoint(failure)) window.clearInterval(timer);
      });
    }, 2000);
    return () => {
      controller.abort();
      window.clearInterval(timer);
    };
  }, [active, session?.sessionId, agent.id, client]);

  function finishLogin(message: string, updated?: AgentStatus) {
    setNotice(message || "Innloggingen er fullført.");
    setCode("");
    onAuthenticated?.(updated);
    void Promise.resolve(onProbe(agent.id)).catch(() => undefined);
  }

  async function act(key: NonNullable<typeof pending>, action: () => Promise<void>) {
    setPending(key);
    setError("");
    try { await action(); }
    catch (failure) {
      if (isUnsupportedEndpoint(failure)) setUnsupported(true);
      else setError(actionError(failure));
    } finally { setPending(null); }
  }

  function start() {
    void act("start", async () => {
      setNotice("");
      const started = await client.startAgentAuth(agent.id);
      setSession(started);
      if (started.status === "completed") finishLogin(started.message);
      else if (started.status === "failed") setError(started.message || "Innloggingen kunne ikke starte.");
      else if (safeUrl(started.authUrl)) window.open(safeUrl(started.authUrl), "_blank", "noopener,noreferrer");
    });
  }

  function submitCode(event: FormEvent) {
    event.preventDefault();
    if (!session || !code.trim()) return;
    void act("code", async () => {
      const result = await client.submitAgentAuthCode(agent.id, session.sessionId, code.trim());
      setSession({ ...session, status: result.status, message: result.message });
      if (result.status === "completed") finishLogin(result.message);
      else if (result.status === "failed") setError(result.message || "Koden ble ikke godtatt. Prøv igjen.");
    });
  }

  function cancel() {
    if (!session) return;
    void act("cancel", async () => {
      await client.cancelAgentAuth(agent.id, session.sessionId).catch((failure: unknown) => {
        if (!isUnsupportedEndpoint(failure)) throw failure;
      });
      setSession(null);
      setCode("");
      setNotice("Innloggingen er avbrutt.");
    });
  }

  const probe = (
    <button type="button" className={method === "cli" ? primaryButtonClass : outlineButtonClass} disabled={pending !== null}
      onClick={() => void act("probe", async () => {
        await onProbe(agent.id);
        setNotice("Tilkoblingen er sjekket på nytt.");
      })}>
      <RefreshCw size={14} aria-hidden="true" /> {pending === "probe" ? "Tester…" : "Test tilkobling"}
    </button>
  );

  return (
    <div className="t3-login" data-method={method}>
      <div className="t3-panel-actions">
        {method !== "cli" && !active && !unsupported && (
          <button type="button" className={agent.authenticated ? outlineButtonClass : primaryButtonClass}
            disabled={pending !== null || !agent.installed} onClick={start}>
            <LogIn size={14} aria-hidden="true" />
            {pending === "start" ? "Starter…" : agent.authenticated ? "Logg inn på nytt" : LOGIN_LABELS[method]}
          </button>
        )}
        {showProbe && probe}
        {active && <button type="button" className={buttonClass} disabled={pending !== null} onClick={cancel}>Avbryt innlogging</button>}
      </div>
      {method !== "cli" && !agent.installed && (
        <p className="t3-muted">Installer {agent.name} først, så kan du logge inn herfra.</p>
      )}
      {session && active && (
        <div className="t3-login-session">
          {session.message && <p role="status" className="t3-muted">{session.message}</p>}
          {authUrl && (
            <div className="t3-panel-actions">
              <a className={outlineButtonClass} href={authUrl} target="_blank" rel="noopener noreferrer">
                Åpne innloggingssiden <ExternalLink size={13} aria-hidden="true" />
              </a>
            </div>
          )}
          {authUrl && <CopyCommand command={authUrl} label="Kopier innloggingslenken" />}
          {session.userCode && (
            <p className="t3-user-code">Engangskode: <code className="t3-number">{session.userCode}</code></p>
          )}
          {showCodeField && (
            <form className="t3-inline-field" onSubmit={submitCode}>
              <label className="t3-field" htmlFor={codeId}>Kode eller returadresse fra nettleseren
                <input id={codeId} className={`${inputClass} t3-number`} value={code} autoComplete="off" spellCheck={false}
                  placeholder="Lim inn kode fra Chrome/nettleser…" onChange={(event) => setCode(event.target.value)} />
              </label>
              <button type="submit" className={primaryButtonClass} disabled={!code.trim() || pending !== null}>
                <KeyRound size={14} aria-hidden="true" /> {pending === "code" ? "Kobler til…" : "Koble til"}
              </button>
            </form>
          )}
        </div>
      )}
      {unsupported && (
        <div className="t3-login-session">
          <p className="t3-muted" role="status">{UNSUPPORTED_ENDPOINT_MESSAGE} Du kan også logge inn i terminalen:</p>
          {agent.loginCommand.length > 0 && <CopyCommand command={agent.loginCommand.join(" ")} label="Kopier innloggingskommando" />}
        </div>
      )}
      {method === "cli" && !agent.authenticated && agent.installed && agent.loginCommand.length > 0 && (
        <CopyCommand command={agent.loginCommand.join(" ")} label="Kopier innloggingskommando" />
      )}
      {notice && !active && <p role="status" className="t3-muted">{notice}</p>}
      {error && <p role="alert" className="t3-panel-error">{error}</p>}
    </div>
  );
}

/* ------------------------------------------------------------------------------------------------
 * Fields
 * ---------------------------------------------------------------------------------------------- */

/** A text setting that saves on Enter or when focus leaves, and says so. */
export function ConfigInput({ label, detail, value, placeholder, onSave, mono = false, disabled }: {
  label: string;
  detail?: string;
  value: string;
  placeholder?: string;
  onSave: (value: string) => ActionResult;
  mono?: boolean;
  disabled?: boolean;
}) {
  const [draft, setDraft] = useState(value);
  const [state, setState] = useState<"idle" | "saving" | "saved">("idle");
  const [error, setError] = useState("");
  const id = useId();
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
      setError(actionError(failure));
    }
  }

  return (
    <SettingRow label={label} detail={detail} htmlFor={id}>
      <input id={id} className={`${inputClass}${mono ? " t3-number" : ""}`} value={draft} placeholder={placeholder}
        disabled={disabled} spellCheck={false} autoComplete="off" aria-invalid={error ? true : undefined}
        aria-describedby={state === "saved" ? `${id}-saved` : error ? `${id}-error` : undefined}
        onChange={(event) => { setDraft(event.target.value); setState("idle"); }}
        onBlur={() => void commit()}
        onKeyDown={(event) => {
          if (event.key === "Enter") { event.preventDefault(); void commit(); }
          if (event.key === "Escape" && draft !== value) { event.preventDefault(); setDraft(value); }
        }} />
      {state !== "idle" && <span id={`${id}-saved`} role="status" className="t3-save-state">{state === "saving" ? "Lagrer…" : "Lagret"}</span>}
      {error && <span id={`${id}-error`} role="alert" className="t3-field-error">{error}</span>}
    </SettingRow>
  );
}

function rowsFrom(map: Record<string, string> | undefined): EnvRow[] {
  return Object.entries(map ?? {}).map(([key, value]) => ({ key, value }));
}

/** Key/value environment variables with masked values. Saves explicitly, or reports changes upward. */
export function EnvVarEditor({ value, onSave, onChange, disabled, detail }: {
  value: Record<string, string> | undefined;
  onSave?: (vars: Record<string, string>) => ActionResult;
  onChange?: (vars: Record<string, string> | null) => void;
  disabled?: boolean;
  detail?: string;
}) {
  const [rows, setRows] = useState<EnvRow[]>(() => rowsFrom(value));
  const [revealed, setRevealed] = useState<Set<number>>(() => new Set());
  const [error, setError] = useState("");
  const [saved, setSaved] = useState(false);
  const listRef = useRef<HTMLUListElement>(null);
  const focusLast = useRef(false);
  const original = JSON.stringify(value ?? {});
  const parsed = envRowsToMap(rows);
  const dirty = !parsed.ok || JSON.stringify(parsed.value) !== original;

  useEffect(() => {
    if (!focusLast.current) return;
    focusLast.current = false;
    listRef.current?.querySelector<HTMLInputElement>("li:last-child input")?.focus();
  }, [rows.length]);

  function update(next: EnvRow[]) {
    setRows(next);
    setSaved(false);
    setError("");
    const result = envRowsToMap(next);
    onChange?.(result.ok ? result.value : null);
  }

  async function save() {
    const result = envRowsToMap(rows);
    if (!result.ok) return setError(result.error);
    try {
      setSaved(await onSave?.(result.value) !== false);
    } catch (failure) { setError(actionError(failure)); }
  }

  return (
    <div className="t3-env">
      <SettingRow label="Variabler" detail={detail ?? "API-nøkler, base-URL-er og andre innstillinger som bare gjelder denne leverandøren."}>
        <button type="button" className={outlineButtonClass} disabled={disabled}
          onClick={() => { focusLast.current = true; update([...rows, { key: "", value: "" }]); }}>
          <Plus size={14} aria-hidden="true" /> Legg til variabel
        </button>
      </SettingRow>
      {rows.length > 0 && (
        <ul ref={listRef} className="t3-env-list" aria-label="Miljøvariabler">
          {rows.map((row, index) => {
            const shown = revealed.has(index);
            const name = row.key.trim() || `variabel ${index + 1}`;
            return (
              <li key={index}>
                <input className={`${inputClass} t3-number`} value={row.key} placeholder="NAVN" aria-label={`Navn på ${name}`}
                  spellCheck={false} autoComplete="off" disabled={disabled}
                  onChange={(event) => update(rows.map((entry, i) => i === index ? { ...entry, key: event.target.value } : entry))} />
                <input className={`${inputClass} t3-number`} value={row.value} placeholder="verdi" aria-label={`Verdi for ${name}`}
                  type={shown ? "text" : "password"} spellCheck={false} autoComplete="off" disabled={disabled}
                  onChange={(event) => update(rows.map((entry, i) => i === index ? { ...entry, value: event.target.value } : entry))} />
                <button type="button" className="t3-icon-button" aria-label={shown ? `Skjul verdien for ${name}` : `Vis verdien for ${name}`}
                  aria-pressed={shown} onClick={() => setRevealed((current) => {
                    const next = new Set(current);
                    if (next.has(index)) next.delete(index); else next.add(index);
                    return next;
                  })}>
                  {shown ? <EyeOff size={14} aria-hidden="true" /> : <Eye size={14} aria-hidden="true" />}
                </button>
                <button type="button" className="t3-icon-button" aria-label={`Fjern ${name}`} disabled={disabled}
                  onClick={() => {
                    setRevealed(new Set());
                    update(rows.filter((_, i) => i !== index));
                  }}>
                  <Trash2 size={14} aria-hidden="true" />
                </button>
              </li>
            );
          })}
        </ul>
      )}
      {onSave && (dirty || saved) && (
        <div className="t3-panel-actions t3-env-actions">
          {dirty && <button type="button" className={primaryButtonClass} disabled={disabled} onClick={() => void save()}>Lagre variabler</button>}
          {dirty && <button type="button" className={buttonClass} onClick={() => update(rowsFrom(value))}>Forkast</button>}
          {saved && !dirty && <span role="status" className="t3-save-state">Lagret</span>}
        </div>
      )}
      {error && <p role="alert" className="t3-panel-error">{error}</p>}
    </div>
  );
}

/** Binary path, Codex homes and launch arguments, saved to agentConfigs. */
export function RuntimeFields({ agent, config, onSave, disabled }: {
  agent: AgentStatus;
  config: AgentConfig;
  onSave: (patch: AgentConfig) => ActionResult;
  disabled?: boolean;
}) {
  const binary = catalogBinary(agent.id);
  return (
    <>
      <ConfigInput label="Binærsti" mono value={config.binaryPath ?? ""} placeholder={binary || "kommando"}
        detail={agent.brand === "antigravity" ? "La stå tomt for å bruke et administrert kjøremiljø eller søke i PATH." : `Sti til ${agent.name}-binæren denne leverandøren bruker. La stå tomt for å finne «${binary || "kommandoen"}» i PATH.`}
        onSave={(binaryPath) => onSave({ binaryPath })} />
      {isCodex(agent) && (
        <>
          <ConfigInput label="CODEX_HOME" mono value={config.homePath ?? ""} placeholder="~/.codex"
            detail="Egen Codex-hjemmemappe og konfigurasjonsmappe." onSave={(homePath) => onSave({ homePath })} />
          <ConfigInput label="Skyggemappe (Shadow home)" mono value={config.shadowHomePath ?? ""}
            placeholder="~/.codex-ac/personlig"
            detail="Kontospesifikk Codex-mappe. Holder auth.json atskilt, men deler øvrig tilstand med CODEX_HOME."
            onSave={(shadowHomePath) => onSave({ shadowHomePath })} />
        </>
      )}
      <ConfigInput label="Startargumenter" mono value={formatLaunchArgs(config.launchArgs)}
        placeholder={AGENT_CATALOG.find(({ id }) => id === agent.id)?.args?.join(" ") ?? ""}
        detail="Ekstra argumenter som sendes til agenten når en økt starter. Anførselstegn holder mellomrom samlet."
        onSave={(text) => onSave({ launchArgs: parseLaunchArgs(text) })} />
    </>
  );
}

/* ------------------------------------------------------------------------------------------------
 * Providers section
 * ---------------------------------------------------------------------------------------------- */

export interface ProvidersSectionProps {
  settings: ExtendedSettings;
  agents: readonly AgentStatus[];
  busy: boolean;
  initialAgentId?: string;
  save: (patch: SettingsPatch) => Promise<boolean>;
  run: (key: string, action: () => ActionResult) => Promise<void>;
  onProbeAgent: (agentId: string) => ActionResult;
  onAutoDetect: () => ActionResult;
  onAddProvider: () => void;
  onOpenSetupWizard: (agentId?: string) => void;
  renderAgentIcon?: RenderAgentIcon;
  /** Test seam for the login client. */
  authClient?: Client;
}

type Selection = { kind: "agent"; id: string } | { kind: "custom"; id: string };

export function ProvidersSection({
  settings, agents, busy, initialAgentId, save, run, onProbeAgent, onAutoDetect, onAddProvider, onOpenSetupWizard,
  renderAgentIcon, authClient,
}: ProvidersSectionProps) {
  const customAgents = settings.customAgents ?? [];
  const unregistered = customAgents.filter((custom) => !findCustomStatus(agents, custom));
  const [selection, setSelection] = useState<Selection | null>(() =>
    initialAgentId ? { kind: "agent", id: initialAgentId } : null);
  const [checkedAt, setCheckedAt] = useState<number | null>(null);
  const selectedAgent = selection?.kind === "agent" ? agents.find(({ id }) => id === selection.id) : undefined;
  const selectedCustom = selection?.kind === "custom" ? unregistered.find(({ id }) => id === selection.id) : undefined;
  const fallbackAgent = !selectedAgent && !selectedCustom
    ? agents.find(({ id }) => settings.enabledAgents.includes(id)) ?? agents[0] : undefined;
  const current = selectedAgent ?? fallbackAgent;

  function setEnabled(agentId: string, enabled: boolean) {
    const ids = new Set(settings.enabledAgents);
    if (enabled) ids.add(agentId); else ids.delete(agentId);
    return save({ enabledAgents: [...ids] });
  }

  async function checkAll() {
    await run("probe-all", async () => {
      for (const agent of agents.filter(({ installed, id }) => installed || settings.enabledAgents.includes(id))) {
        await onProbeAgent(agent.id);
      }
      setCheckedAt(Date.now());
    });
  }

  function agentRow(base: AgentStatus) {
    const agent = base as AgentStatusCompat;
    const enabled = settings.enabledAgents.includes(agent.id);
    const name = agentDisplayName(settings, agent);
    const selected = !selectedCustom && agent.id === current?.id;
    return (
      <li key={agent.id} className="t3-provider-row" data-selected={selected}>
        <button type="button" className="t3-provider-select" aria-pressed={selected}
          onClick={() => setSelection({ kind: "agent", id: agent.id })}>
          <BrandBadge name={name} accent={agent.accent}>{renderAgentIcon?.(agent.brand, 16)}</BrandBadge>
          <span>
            <strong><Highlight text={name} />{agent.version && <span className="t3-version t3-number">{agent.version}</span>}</strong>
            <small>
              <span className="t3-driver-tag">{driverLabel(agent)}</span>
              <span data-state={agent.ready ? "ready" : agent.installed ? "login" : "missing"}>{loginStateLabel(agent)}</span>
              {agent.accountLabel && <span className="t3-account">{agent.accountLabel}</span>}
            </small>
          </span>
        </button>
        <PanelSwitch label={`Aktiver ${name}`} checked={enabled} disabled={busy}
          onChange={(value) => void setEnabled(agent.id, value)} />
      </li>
    );
  }

  return (
    <div className="t3-settings-stack">
      <div className="t3-section-heading">
        <h3>Leverandører
          <button type="button" className="t3-icon-button" aria-label="Legg til leverandør" title="Legg til leverandør"
            onClick={onAddProvider}><Plus size={15} aria-hidden="true" /></button>
        </h3>
        <div className="t3-panel-actions">
          <button type="button" className={buttonClass} disabled={busy} onClick={() => void run("detect", onAutoDetect)}>
            <ScanSearch size={14} aria-hidden="true" /> Finn installerte
          </button>
          <button type="button" className={buttonClass} disabled={busy} onClick={() => void checkAll()}>
            <RefreshCw size={14} aria-hidden="true" /> Sjekk alle
          </button>
          {checkedAt && <span className="t3-muted" role="status">Sjekket {new Intl.DateTimeFormat("nb-NO", { timeStyle: "short" }).format(checkedAt)}</span>}
        </div>
      </div>
      <div className="t3-provider-layout">
        <ul aria-label="Leverandører" className="t3-provider-list">
          {agents.map(agentRow)}
          {unregistered.map((custom) => (
            <li key={`custom/${custom.id}`} className="t3-provider-row" data-selected={selectedCustom?.id === custom.id}>
              <button type="button" className="t3-provider-select" aria-pressed={selectedCustom?.id === custom.id}
                onClick={() => setSelection({ kind: "custom", id: custom.id })}>
                <BrandBadge name={custom.name} />
                <span>
                  <strong><Highlight text={custom.name} /></strong>
                  <small><span className="t3-driver-tag">ACP</span><span>Egendefinert</span></small>
                </span>
              </button>
              <PanelSwitch label={`Aktiver ${custom.name}`} checked={settings.enabledAgents.includes(custom.id)} disabled={busy}
                onChange={(value) => void setEnabled(custom.id, value)} />
            </li>
          ))}
          <li className="t3-provider-add-row">
            <button type="button" className="t3-provider-add" onClick={onAddProvider}>
              <Plus size={15} aria-hidden="true" /> Legg til leverandør
            </button>
          </li>
        </ul>
        {selectedCustom ? (
          <CustomAgentDetails key={selectedCustom.id} custom={selectedCustom} settings={settings} busy={busy} save={save}
            onProbe={() => run(`probe/${selectedCustom.id}`, () => onProbeAgent(selectedCustom.id))}
            onRemoved={() => setSelection(null)} />
        ) : current ? (
          <ProviderDetails key={current.id} agent={current} settings={settings} busy={busy} save={save}
            onProbe={onProbeAgent} onSetup={() => onOpenSetupWizard(current.id)}
            onRemoved={() => setSelection(null)}
            renderAgentIcon={renderAgentIcon} authClient={authClient} />
        ) : <p className="t3-empty">Ingen leverandører er tilgjengelige.</p>}
      </div>
    </div>
  );
}

function ProviderDetails({ agent: base, settings, busy, save, onProbe, onSetup, onRemoved, renderAgentIcon, authClient }: {
  agent: AgentStatus;
  settings: ExtendedSettings;
  busy: boolean;
  save: (patch: SettingsPatch) => Promise<boolean>;
  onProbe: (agentId: string) => ActionResult;
  onSetup: () => void;
  onRemoved?: () => void;
  renderAgentIcon?: RenderAgentIcon;
  authClient?: Client;
}) {
  const agent = base as AgentStatusCompat;
  const [showHidden, setShowHidden] = useState(false);
  const [confirmRemove, setConfirmRemove] = useState(false);
  const [legacy] = useState(() => readProviderProfiles()[agent.id] ?? {});
  const config = agentConfigFor(settings, agent.id);
  const custom = (settings.customAgents ?? []).find((entry) => findCustomStatus([agent], entry));
  const modelOrder = config.modelOrder ?? legacy.modelOrder;
  const hiddenModels = config.hiddenModels ?? legacy.hiddenModels ?? [];
  const models = orderProviderModels(agent.models, modelOrder);
  const hiddenCount = models.filter(({ id }) => hiddenModels.includes(id)).length;
  const visibleModels = models.filter(({ id }) => showHidden || !hiddenModels.includes(id));
  const displayName = config.displayName ?? legacy.name ?? "";
  const saveConfig = (patch: AgentConfig) => save(patchAgentConfig(settings, agent.id, patch));
  const statusText = agent.authenticated || agent.ready
    ? agent.accountLabel ? `Innlogget som ${agent.accountLabel}` : "Innlogget"
    : !agent.installed ? "Ikke installert på denne maskinen" : "Innlogging kreves";

  function moveModel(index: number, direction: -1 | 1) {
    const order = models.map(({ id }) => id);
    const target = index + direction;
    [order[index], order[target]] = [order[target], order[index]];
    void saveConfig({ modelOrder: order });
  }

  function toggleFavorite(modelId: string) {
    const key = `${agent.id}/${modelId}`;
    void save({
      favoriteModels: settings.favoriteModels.includes(key)
        ? settings.favoriteModels.filter((model) => model !== key) : [...settings.favoriteModels, key],
    });
  }

  return (
    <div className="t3-provider-details">
      <div className="t3-provider-head">
        <h3><BrandBadge name={agent.name} accent={agent.accent}>{renderAgentIcon?.(agent.brand, 17)}</BrandBadge>
          {agentDisplayName(settings, agent)}</h3>
        {agent.version && <span className="t3-number t3-muted">{agent.version}</span>}
      </div>

      <section className="t3-provider-section" aria-label="Status og innlogging">
        <SettingRow label="Status" detail={<span data-state={agent.ready ? "ready" : "pending"}>{statusText}</span>}>
          <span className="t3-driver-tag">{driverLabel(agent)}</span>
        </SettingRow>
        {agent.brand === "antigravity" && <AntigravitySetup agent={agent} config={config}
          secret={settings.secretMetadata?.[ANTIGRAVITY_API_KEY]} onSave={saveConfig} onProbe={onProbe} />}
        {agent.brand !== "antigravity" && !agent.installed && agent.installCommand && <CopyCommand command={agent.installCommand} label="Kopier installasjonskommando" />}
        <AgentLoginPanel agent={agent} onProbe={onProbe} client={authClient} />
        {agent.error && <p className="t3-muted">{agent.error}</p>}
      </section>

      <section className="t3-provider-section">
        <ConfigInput label="Visningsnavn" value={displayName} placeholder={agent.name}
          detail="Navnet som vises i modellvelgeren, sidepanelet og trådene."
          onSave={(name) => saveConfig({ displayName: name })} />
      </section>

      <section className="t3-provider-section" aria-labelledby={`${agent.id}-runtime`}>
        <h4 id={`${agent.id}-runtime`}>Kjøretid</h4>
        {custom ? (
          <CustomCommandFields custom={custom} settings={settings} save={save} />
        ) : (
          <RuntimeFields agent={agent} config={config} onSave={saveConfig} />
        )}
        <div className="t3-panel-actions">
          <button type="button" className={buttonClass} onClick={onSetup}>Åpne agentoppsett</button>
        </div>
      </section>

      <section className="t3-provider-section" aria-labelledby={`${agent.id}-env`}>
        <h4 id={`${agent.id}-env`}>Miljø</h4>
        <EnvVarEditor key={JSON.stringify(custom?.envVars ?? config.envVars ?? {})} value={custom ? custom.envVars : config.envVars}
         
          onSave={(envVars) => custom
            ? save({ customAgents: (settings.customAgents ?? []).map((entry) => entry.id === custom.id ? { ...entry, envVars } : entry) })
            : saveConfig({ envVars })} />
      </section>

      <section className="t3-provider-section" aria-labelledby={`${agent.id}-models`}>
        <div className="t3-section-heading">
          <h4 id={`${agent.id}-models`}><Highlight text="Modeller" /></h4>
          {hiddenCount > 0 && <button type="button" className={buttonClass} aria-pressed={showHidden}
            onClick={() => setShowHidden(!showHidden)}>{showHidden ? "Skjul skjulte" : `Vis skjulte (${hiddenCount})`}</button>}
        </div>
        <p className="t3-muted">{models.length === 0 ? "Agenten har ikke rapportert noen modeller ennå."
          : "Favoritter vises øverst i modellvelgeren. Rekkefølge og synlighet lagres for alle enheter."}</p>
        <ul className="t3-provider-models">
          {visibleModels.map((model) => {
            const index = models.indexOf(model);
            const favorite = settings.favoriteModels.includes(`${agent.id}/${model.id}`);
            return (
              <li key={model.id}>
                <button type="button" className="t3-icon-button t3-favorite" aria-label={`Favoritt: ${model.name}`}
                  aria-pressed={favorite} disabled={busy} onClick={() => toggleFavorite(model.id)}>
                  <Star size={14} aria-hidden="true" fill={favorite ? "currentColor" : "none"} /></button>
                <span title={model.description ?? model.id}>
                  <strong>{model.name}</strong>{model.id !== model.name && <small>{model.id}</small>}
                </span>
                <button type="button" className="t3-icon-button" aria-label={`Flytt ${model.name} opp`}
                  disabled={index === 0 || busy} onClick={() => moveModel(index, -1)}><ArrowUp size={13} aria-hidden="true" /></button>
                <button type="button" className="t3-icon-button" aria-label={`Flytt ${model.name} ned`}
                  disabled={index === models.length - 1 || busy} onClick={() => moveModel(index, 1)}><ArrowDown size={13} aria-hidden="true" /></button>
                <PanelSwitch label={`Vis ${model.name}`} checked={!hiddenModels.includes(model.id)} disabled={busy}
                  onChange={(visible) => void saveConfig({
                    hiddenModels: visible ? hiddenModels.filter((id) => id !== model.id) : [...hiddenModels, model.id],
                  })} />
              </li>
            );
          })}
        </ul>
      </section>

      {custom && (
        <section className="t3-provider-section">
          {confirmRemove ? (
            <div className="t3-panel-actions">
              <span>Fjerne {agentDisplayName(settings, agent)}?</span>
              <button type="button" className={buttonClass} onClick={() => setConfirmRemove(false)}>Avbryt</button>
              <button type="button" className={`${outlineButtonClass} t3-danger-text`} disabled={busy} onClick={() => void save({
                customAgents: (settings.customAgents ?? []).filter(({ id }) => id !== custom.id),
                enabledAgents: settings.enabledAgents.filter((id) => id !== custom.id && id !== agent.id),
              }).then((ok) => { if (ok) onRemoved?.(); })}>Fjern leverandøren</button>
            </div>
          ) : (
            <button type="button" className={`${buttonClass} t3-danger-text justify-self-start`} onClick={() => setConfirmRemove(true)}>
              <Trash2 size={14} aria-hidden="true" /> Fjern leverandøren
            </button>
          )}
        </section>
      )}
    </div>
  );
}

function CustomCommandFields({ custom, settings, save, disabled }: {
  custom: CustomAgent; settings: ExtendedSettings; save: (patch: SettingsPatch) => Promise<boolean>; disabled?: boolean;
}) {
  const update = (patch: Partial<CustomAgent>) => save({
    customAgents: (settings.customAgents ?? []).map((entry) => entry.id === custom.id ? { ...entry, ...patch } : entry),
  });
  return (
    <>
      <ConfigInput label="Binærsti" mono value={custom.command} placeholder="min-agent"
        detail="Kommandoen som starter ACP-agenten." onSave={(command) => {
          if (!command) throw new Error("Kommandoen kan ikke være tom.");
          return update({ command });
        }} />
      <ConfigInput label="Startargumenter" mono value={formatLaunchArgs(custom.args)} placeholder="--acp"
        detail="Argumenter som sendes til kommandoen ved oppstart." onSave={(text) => update({ args: parseLaunchArgs(text) })} />
    </>
  );
}

function CustomAgentDetails({ custom, settings, busy, save, onProbe, onRemoved }: {
  custom: CustomAgent;
  settings: ExtendedSettings;
  busy: boolean;
  save: (patch: SettingsPatch) => Promise<boolean>;
  onProbe: () => Promise<void>;
  onRemoved: () => void;
}) {
  const [confirm, setConfirm] = useState(false);
  const update = (patch: Partial<CustomAgent>) => save({
    customAgents: (settings.customAgents ?? []).map((entry) => entry.id === custom.id ? { ...entry, ...patch } : entry),
  });
  return (
    <div className="t3-provider-details">
      <div className="t3-provider-head">
        <h3><BrandBadge name={custom.name} />{custom.name}</h3>
        <span className="t3-driver-tag">ACP</span>
      </div>
      <section className="t3-provider-section" aria-label="Status">
        <SettingRow label="Status" detail="Lagret. Serveren starter agenten når den er aktivert og serveren har lest den nye listen.">
          <button type="button" className={outlineButtonClass} disabled={busy} onClick={() => void onProbe()}>
            <RefreshCw size={14} aria-hidden="true" /> Test tilkobling
          </button>
        </SettingRow>
      </section>
      <section className="t3-provider-section">
        <ConfigInput label="Visningsnavn" value={custom.name} onSave={(name) => {
          if (!name) throw new Error("Navnet kan ikke være tomt.");
          return update({ name });
        }} />
        <ConfigInput label="Beskrivelse" value={custom.description ?? ""}
          onSave={(description) => update({ description: description || undefined })} />
      </section>
      <section className="t3-provider-section">
        <h4>Kjøretid</h4>
        <CustomCommandFields custom={custom} settings={settings} save={save} />
      </section>
      <section className="t3-provider-section">
        <h4>Miljø</h4>
        <EnvVarEditor key={JSON.stringify(custom.envVars ?? {})} value={custom.envVars}
          onSave={(envVars) => update({ envVars })} />
      </section>
      <section className="t3-provider-section">
        {confirm ? (
          <div className="t3-panel-actions">
            <span>Fjerne {custom.name}?</span>
            <button type="button" className={buttonClass} onClick={() => setConfirm(false)}>Avbryt</button>
            <button type="button" className={`${outlineButtonClass} t3-danger-text`} disabled={busy} onClick={() => void save({
              customAgents: (settings.customAgents ?? []).filter(({ id }) => id !== custom.id),
              enabledAgents: settings.enabledAgents.filter((id) => id !== custom.id),
            }).then((ok) => { if (ok) onRemoved(); })}>Fjern leverandøren</button>
          </div>
        ) : (
          <button type="button" className={`${buttonClass} t3-danger-text justify-self-start`} onClick={() => setConfirm(true)}>
            <Trash2 size={14} aria-hidden="true" /> Fjern leverandøren
          </button>
        )}
      </section>
    </div>
  );
}
