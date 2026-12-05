import { useEffect, useId, useRef, useState } from "react";
import type { FormEvent } from "react";
import { ArrowLeft, ArrowRight, Check, ExternalLink, RefreshCw, ScanSearch, Search, Terminal } from "lucide-react";
import { AGENT_CATALOG } from "../../../shared/agents.ts";
import { ANTIGRAVITY_API_KEY, ANTIGRAVITY_AUTH_METHODS } from "../../../shared/protocol.ts";
import type { AgentStatus, AppSettings, Project, AntigravityAuthMethod } from "../../../shared/protocol.ts";
import { api } from "../lib/api.ts";
import {
  agentConfigFor, formatLaunchArgs, parseLaunchArgs, patchAgentConfig,
} from "../lib/settings-compat.ts";
import type { AgentConfig, CustomAgent, ExtendedSettings, SettingsPatch } from "../lib/settings-compat.ts";
import { AntigravitySetup, authLabels } from "./AntigravitySetup.tsx";
import { KnownAgentIcon, matchAgentMark, type KnownAgentMark } from "./BrandIcons.tsx";
import { AgentLoginPanel, catalogBinary, customAgentId, EnvVarEditor, findCustomStatus, isCodex } from "./ProviderSettings.tsx";
import {
  AgentState, BrandBadge, CopyCommand, ModalFrame, PanelSwitch, actionError, buttonClass, inputClass, orderProviderModels,
  outlineButtonClass, primaryButtonClass, readProviderProfiles, selectClass,
} from "./SettingsPrimitives.tsx";
import type { ActionResult, RenderAgentIcon } from "./SettingsPrimitives.tsx";

if (import.meta.env) void import("../styles/t3-panels.css");

const steps = ["Leverandør", "Identitet", "Oppsett og innlogging"] as const;
const registryUrl = "https://agentclientprotocol.com/registry";
export const FEATURED_AGENTS = [
  ["acp:codex", "Codex"], ["acp:claude-code", "Claude Code"], ["acp:antigravity", "Antigravity"],
  ["acp:opencode", "OpenCode"], ["acp:cursor", "Cursor"], ["acp:copilot", "GitHub Copilot"], ["pi", "Pi"],
] as const;
type Step = 0 | 1 | 2;
type Selection = { kind: "agent"; id: string } | { kind: "custom"; id: string };

export interface SetupWizardProps {
  open?: boolean;
  agents: readonly AgentStatus[];
  settings?: AppSettings | ExtendedSettings;
  enabledAgentIds?: readonly string[];
  focusedAgentId?: string;
  fallbackAgentId?: string | null;
  onClose: () => void;
  onAutoDetect: () => ActionResult;
  onProbeAgent: (agentId: string) => ActionResult;
  onToggleAgent: (agentId: string, enabled: boolean) => ActionResult;
  onTerminalInstall?: (agentId: string) => ActionResult;
  onUpdateSettings?: (patch: SettingsPatch) => ActionResult;
  onStart: (agentId: string) => ActionResult;
  renderAgentIcon?: RenderAgentIcon;
}

/**
 * The official mark for a registry or custom agent: its catalog brand, or a match on id, name
 * and command (so a local «amp» or «kimi» command also gets its real logo). Null keeps the letter badge.
 */
export function registryAgentIcon(
  hints: { brand?: AgentStatus["brand"]; id?: string; name?: string; command?: string; args?: readonly string[] },
  size: number, renderAgentIcon?: RenderAgentIcon,
) {
  const mark: KnownAgentMark | null = hints.brand && hints.brand !== "demo" ? hints.brand
    : matchAgentMark(hints.id, hints.name, hints.command, hints.args?.join(" "));
  if (!mark) return undefined;
  return (mark !== "amp" && renderAgentIcon?.(mark, size)) || <KnownAgentIcon mark={mark} size={size} />;
}

export function filterRegistryAgents(agents: readonly AgentStatus[], query: string) {
  const terms = query.trim().toLocaleLowerCase("nb-NO").split(/\s+/).filter(Boolean);
  const highlighted = new Set<string>(FEATURED_AGENTS.map(([id]) => id));
  return agents.filter((agent) => {
    if ((!terms.length && highlighted.has(agent.id)) || agent.id === "demo") return false;
    const description = AGENT_CATALOG.find(({ id }) => id === agent.id)?.authHint ?? "";
    const searchable = `${agent.name} ${agent.id} ${description}`.toLocaleLowerCase("nb-NO");
    return terms.every((term) => searchable.includes(term));
  });
}

export function SetupWizard({ open = true, ...props }: SetupWizardProps) {
  return (
    <ModalFrame open={open} title="Legg til leverandør" onClose={props.onClose} className="t3-modal t3-wizard"
      layoutClass="max-h-[88dvh] flex-col overflow-hidden open:flex">
      <SetupSteps {...props} />
    </ModalFrame>
  );
}

interface Draft {
  name: string;
  homePath: string;
  shadowHomePath: string;
  binaryPath: string;
  args: string;
  envVars: Record<string, string> | null;
  authMethod?: AntigravityAuthMethod;
  gcpProject?: string;
  gcpLocation?: string;
}

function draftFor(settings: ExtendedSettings | undefined, selection: Selection | null, custom?: CustomAgent): Draft {
  if (selection?.kind === "custom" && custom) {
    return { name: custom.name, homePath: "", shadowHomePath: "", binaryPath: custom.command,
      args: formatLaunchArgs(custom.args), envVars: custom.envVars ?? {} };
  }
  const config: AgentConfig = selection && settings ? agentConfigFor(settings, selection.id) : {};
  const legacy = selection ? readProviderProfiles()[selection.id]?.name : undefined;
  return {
    name: config.displayName ?? legacy ?? "", homePath: config.homePath ?? "", shadowHomePath: config.shadowHomePath ?? "",
    authMethod: config.authMethod, gcpProject: config.gcpProject, gcpLocation: config.gcpLocation,
    binaryPath: config.binaryPath ?? "", args: formatLaunchArgs(config.launchArgs), envVars: config.envVars ?? {},
  };
}

function SetupSteps({
  agents, settings: rawSettings, enabledAgentIds, focusedAgentId, fallbackAgentId, onClose, onAutoDetect, onProbeAgent,
  onToggleAgent, onTerminalInstall, onUpdateSettings = api.updateSettings, onStart, renderAgentIcon,
}: Omit<SetupWizardProps, "open">) {
  const settings = rawSettings as ExtendedSettings | undefined;
  const [step, setStep] = useState<Step>(0);
  const [selection, setSelection] = useState<Selection | null>(() => focusedAgentId ? { kind: "agent", id: focusedAgentId } : null);
  const [customAgents, setCustomAgents] = useState<CustomAgent[]>(() => settings?.customAgents ?? []);
  const [filter, setFilter] = useState("");
  const [localOpen, setLocalOpen] = useState(false);
  const [draft, setDraft] = useState<Draft>(() => draftFor(settings, selection));
  const [makeDefault, setMakeDefault] = useState(false);
  const [fallback, setFallback] = useState<string | undefined>();
  const [model, setModel] = useState("");
  const [projectId, setProjectId] = useState("");
  const [projects, setProjects] = useState<Project[] | null>(null);
  const [pending, setPending] = useState<string | null>(null);
  const [error, setError] = useState("");
  const [testStatus, setTestStatus] = useState("");
  const titleRef = useRef<HTMLHeadingElement>(null);
  const scrollArea = useRef<HTMLDivElement>(null);
  const id = useId();
  const custom = selection?.kind === "custom" ? customAgents.find(({ id }) => id === selection.id) : undefined;
  const selected = selection?.kind === "agent" ? agents.find(({ id }) => id === selection.id)
    : custom ? findCustomStatus(agents, custom) : undefined;
  const selectedId = custom ? selected?.id ?? custom.id : selected?.id;
  const selectedName = custom?.name ?? selected?.name ?? "";
  const matches = filterRegistryAgents(agents, filter);
  const demo = agents.find((agent) => agent.id === "demo");
  const models = selected && !custom ? orderProviderModels(selected.models, agentConfigFor(settings ?? {}, selected.id).modelOrder) : [];
  const canContinue = !!(custom || selected);

  useEffect(() => {
    if (step === 0 || projects !== null) return;
    let active = true;
    void api.listProjects().then(
      (items) => { if (active) setProjects(items.filter(({ archived }) => !archived)); },
      () => { if (active) setProjects([]); },
    );
    return () => { active = false; };
  }, [step, projects]);

  useEffect(() => {
    if (step !== 0) titleRef.current?.focus({ preventScroll: true });
    if (scrollArea.current) scrollArea.current.scrollTop = 0;
  }, [step]);

  async function run(key: string, action: () => ActionResult) {
    setPending(key);
    setError("");
    try { await action(); return true; }
    catch (failure) { setError(actionError(failure)); return false; }
    finally { setPending(null); }
  }

  function select(next: Selection, customEntry?: CustomAgent) {
    if (next.kind !== selection?.kind || next.id !== selection.id) {
      setSelection(next);
      setDraft(draftFor(settings, next, customEntry ?? customAgents.find(({ id }) => id === next.id)));
      setModel("");
      setTestStatus("");
      if (fallback === next.id) setFallback(undefined);
    }
    setError("");
  }

  function addLocalAgent(entry: Omit<CustomAgent, "id">) {
    const created: CustomAgent = { id: customAgentId(entry.name, customAgents), ...entry };
    const next = [...customAgents, created];
    return run("local", async () => {
      await onUpdateSettings({ customAgents: next });
      setCustomAgents(next);
      setLocalOpen(false);
      select({ kind: "custom", id: created.id }, created);
    });
  }

  function configPatch(): SettingsPatch {
    if (!selectedId) return {};
    if (custom) {
      return {
        customAgents: customAgents.map((entry) => entry.id === custom.id ? {
          ...entry, name: draft.name.trim() || entry.name, command: draft.binaryPath.trim() || entry.command,
          args: parseLaunchArgs(draft.args), envVars: draft.envVars ?? entry.envVars,
        } : entry),
      };
    }
    return patchAgentConfig(settings ?? {}, selectedId, {
      displayName: draft.name, binaryPath: draft.binaryPath,
      homePath: selected && isCodex(selected) ? draft.homePath : undefined,
      shadowHomePath: selected && isCodex(selected) ? draft.shadowHomePath : undefined,
      launchArgs: parseLaunchArgs(draft.args), envVars: draft.envVars ?? undefined,
      ...(selected?.brand === "antigravity" && {
        authMethod: draft.authMethod, gcpProject: draft.gcpProject, gcpLocation: draft.gcpLocation,
      }),
    });
  }

  async function saveAndTest() {
    if (!selectedId) return;
    if (draft.envVars === null) return setError("Rett opp miljøvariablene før du tester.");
    await run("test", async () => {
      await onUpdateSettings(configPatch());
      try {
        await onProbeAgent(selectedId);
        setTestStatus("tested");
      } catch (failure) {
        if (!custom) throw failure;
        setTestStatus("Serveren har ikke startet agenten ennå. Fullfør, og start serveren på nytt hvis den ikke dukker opp.");
      }
    });
  }

  function finish() {
    if (!selectedId) return;
    if (draft.envVars === null) return setError("Rett opp miljøvariablene før du fullfører.");
    const agentId = selectedId;
    void run("finish", async () => {
      const enabled = enabledAgentIds?.includes(agentId) ?? settings?.enabledAgents.includes(agentId) ?? selected?.enabled ?? false;
      await onUpdateSettings({
        ...configPatch(),
        ...(makeDefault && { defaultAgentId: agentId }),
        ...(fallback !== undefined && { fallbackAgentId: fallback || null }),
      });
      if (projectId && (!model || models.some(({ id }) => id === model))) {
        await api.updateProject(projectId, { defaultAgentId: agentId, defaultModelId: model || null });
      }
      if (!enabled) await onToggleAgent(agentId, true);
      await onStart(agentId);
    });
  }

  function featuredCard(agentId: string, label: string, agent = agents.find(({ id }) => id === agentId)) {
    const checked = selection?.kind === "agent" && selection.id === agentId;
    return (
      <li key={agentId}>
        <button type="button" className="t3-agent-choice" aria-pressed={checked} disabled={!agent || pending !== null}
          onClick={() => { if (agent) select({ kind: "agent", id: agent.id }); }}>
          <BrandBadge name={label} accent={agent?.accent}>{agent && registryAgentIcon(agent, 17, renderAgentIcon)}</BrandBadge>
          <span><strong>{label}</strong><small>{!agent ? "Ikke tilgjengelig" : agent.ready ? "Klar" :
            agent.installed ? "Innlogging kreves" : "Installeres separat"}</small></span>
          {checked && <span className="t3-choice-check"><Check size={13} aria-hidden="true" /></span>}
        </button>
      </li>
    );
  }

  const field = (label: string, key: keyof Omit<Draft, "envVars">, options: { placeholder?: string; detail?: string; mono?: boolean } = {}) => (
    <label className="t3-field">{label}
      <input className={`${inputClass}${options.mono ? " t3-number" : ""}`} value={draft[key] ?? ""} placeholder={options.placeholder}
        spellCheck={false} autoComplete="off" onChange={(event) => setDraft({ ...draft, [key]: event.target.value })} />
      {options.detail && <span className="t3-muted t3-field-detail">{options.detail}</span>}
    </label>
  );

  return (
    <>
      <ol aria-label="Oppsettets trinn" className="t3-stepper">
        {steps.map((label, index) => (
          <li key={label} aria-current={step === index ? "step" : undefined} data-done={step > index || undefined}>
            <span>{step > index ? <Check size={12} aria-hidden="true" /> : index + 1}</span>{label}
          </li>
        ))}
      </ol>

      <div ref={scrollArea} className="t3-wizard-body">
        <section className="t3-settings-stack" aria-labelledby={`${id}-step`}>
          <div className="t3-section-heading">
            <h3 ref={titleRef} id={`${id}-step`} tabIndex={-1}>{step === 0 ? "Velg leverandør" : steps[step]}</h3>
            {step === 0 && <button type="button" className={outlineButtonClass} disabled={pending !== null}
              onClick={() => void run("detect", onAutoDetect)}>
              <ScanSearch size={15} aria-hidden="true" /> {pending === "detect" ? "Søker…" : "Finn installerte agenter"}
            </button>}
            {step > 0 && <span className="t3-muted">{draft.name.trim() || selectedName}</span>}
          </div>
          {error && <p role="alert" className="t3-panel-error">{error}</p>}

          {step === 0 && (
            <>
              <ul className="t3-agent-grid">{FEATURED_AGENTS.filter(([agentId]) => agents.some(({ id }) => id === agentId))
                .map(([agentId, label]) => featuredCard(agentId, label))}</ul>
              {demo && <ul className="t3-agent-grid t3-demo-choice">{featuredCard(demo.id, demo.name, demo)}</ul>}

              <div className="t3-divider">Eller velg fra ACP-registeret</div>
              <div className="t3-registry-toolbar">
                <label className="t3-registry-search">
                  <Search size={16} aria-hidden="true" />
                  <input className={inputClass} type="search" aria-label="Søk etter agenter"
                    placeholder="Søk etter agenter…" value={filter} onChange={(event) => setFilter(event.target.value)} />
                </label>
                <button type="button" className={outlineButtonClass} aria-expanded={localOpen} aria-controls={`${id}-local`}
                  onClick={() => setLocalOpen(!localOpen)}><Terminal size={15} aria-hidden="true" /> Lokal ACP-kommando</button>
              </div>
              {localOpen && <LocalAgentForm id={`${id}-local`} busy={pending !== null} onCancel={() => setLocalOpen(false)}
                onAdd={(entry) => void addLocalAgent(entry)} />}
              {customAgents.length > 0 && (
                <ul className="t3-registry-list" aria-label="Egendefinerte agenter">
                  {customAgents.map((entry) => {
                    const checked = selection?.kind === "custom" && selection.id === entry.id;
                    return (
                      <li key={entry.id} data-selected={checked}>
                        <BrandBadge name={entry.name}>{registryAgentIcon(entry, 16)}</BrandBadge>
                        <span><strong>{entry.name}</strong><small className="t3-number">{[entry.command, ...entry.args ?? []].join(" ")}</small></span>
                        <button type="button" className={outlineButtonClass} aria-label={`Velg ${entry.name}`} aria-pressed={checked}
                          disabled={pending !== null} onClick={() => select({ kind: "custom", id: entry.id })}>
                          {checked ? <><Check size={14} aria-hidden="true" /> Valgt</> : "Velg"}
                        </button>
                      </li>
                    );
                  })}
                </ul>
              )}
              <ul className="t3-registry-list" aria-label="ACP-registeret">
                {matches.map((agent) => {
                  const catalog = AGENT_CATALOG.find(({ id }) => id === agent.id);
                  const checked = selection?.kind === "agent" && agent.id === selection.id;
                  return (
                    <li key={agent.id} data-selected={checked}>
                      <BrandBadge name={agent.name} accent={agent.accent}>{registryAgentIcon(agent, 16, renderAgentIcon)}</BrandBadge>
                      <span><strong>{agent.name}</strong><small>{catalog?.authHint || agent.models[0]?.description || "ACP-agent"}</small></span>
                      <button type="button" className={outlineButtonClass} aria-label={`Legg til ${agent.name}`}
                        aria-pressed={checked} disabled={pending !== null} onClick={() => select({ kind: "agent", id: agent.id })}>
                        {checked ? <><Check size={14} aria-hidden="true" /> Valgt</> : "Legg til"}
                      </button>
                    </li>
                  );
                })}
              </ul>
              {!matches.length && <p className="t3-muted" role="status">Ingen agenter samsvarer med søket.</p>}
              <div className="t3-section-heading">
                <span className="t3-muted">Flere agenter i ACP-registeret</span>
                <a className={outlineButtonClass} href={registryUrl} target="_blank" rel="noopener noreferrer">
                  Bla gjennom <ExternalLink size={13} aria-hidden="true" />
                </a>
              </div>
            </>
          )}

          {step === 1 && canContinue && (
            <div className="t3-settings-card">
              <div className="t3-form-grid">
                {field("Visningsnavn", "name", { placeholder: selectedName })}
                {selected && !custom && isCodex(selected) && (
                  <>
                    {field("CODEX_HOME (valgfritt)", "homePath", { placeholder: "~/.codex", mono: true,
                      detail: "Egen Codex-mappe for konfigurasjon." })}
                    {field("Skyggemappe (Shadow home)", "shadowHomePath", { placeholder: "~/.codex-ac/personlig", mono: true,
                      detail: "Holder auth.json for denne kontoen atskilt." })}
                  </>
                )}
                {selected?.brand === "antigravity" && <>
                  <label className="t3-field">Innloggingsmetode
                    <select className={selectClass} value={draft.authMethod ?? "google-account"}
                      onChange={event => setDraft(current => ({ ...current, authMethod: event.target.value as AntigravityAuthMethod }))}>
                      {ANTIGRAVITY_AUTH_METHODS.map(method => <option key={method} value={method}>{authLabels[method]}</option>)}
                    </select>
                  </label>
                  {(draft.authMethod === "gemini-enterprise" || draft.authMethod === "vertex-ai") && <>
                    {field("GCP-prosjekt", "gcpProject", { mono: true, placeholder: "mitt-prosjekt" })}
                    {field("GCP-region", "gcpLocation", { mono: true, placeholder: "europe-west1" })}
                  </>}
                </>}
                {!!projects?.length && (
                  <>
                    <label className="t3-field">Prosjekt for standardmodell
                      <select className={selectClass} value={projectId} disabled={!projects?.length}
                        onChange={(event) => { setProjectId(event.target.value); setModel(""); }}>
                        <option value="">Ingen endring</option>
                        {projects?.map(({ id, name }) => <option key={id} value={id}>{name}</option>)}
                      </select>
                    </label>
                    <label className="t3-field">Standardmodell (valgfritt)
                      <select className={selectClass} value={model} disabled={!projectId}
                        onChange={(event) => setModel(event.target.value)}>
                        <option value="">Leverandørens standardmodell</option>
                        {models.map(({ id, name }) => <option key={id} value={id}>{name}</option>)}
                      </select>
                    </label>
                  </>
                )}
                <label className="t3-field">Reserveagent for appen (valgfritt)
                  <select className={selectClass} value={fallback ?? "unchanged"}
                    onChange={(event) => setFallback(event.target.value === "unchanged" ? undefined : event.target.value)}>
                    <option value="unchanged">{fallbackAgentId
                      ? `Behold ${agents.find(({ id }) => id === fallbackAgentId)?.name ?? fallbackAgentId}` : "Ingen endring"}</option>
                    <option value="">Ingen</option>
                    {agents.filter(({ id, ready }) => id !== selectedId && ready)
                      .map(({ id, name }) => <option key={id} value={id}>{name}</option>)}
                  </select>
                </label>
              </div>
              <div className="t3-switch-row">
                <div><strong>Bruk som standardagent</strong>
                  <p className="t3-muted">Nye tråder starter med {draft.name.trim() || selectedName} når prosjektet ikke har valgt en annen.</p></div>
                <PanelSwitch label="Bruk som standardagent" checked={makeDefault} onChange={setMakeDefault} />
              </div>
            </div>
          )}

          {step === 2 && canContinue && (
            <div className="t3-settings-stack">
              <section className="t3-settings-card">
                <div className="t3-section-heading"><h4>Kjøretid</h4>{selected && <AgentState agent={selected} />}</div>
                <div className="t3-form-grid">
                  {field(custom ? "Kommando" : "Binærsti", "binaryPath", {
                    mono: true, placeholder: custom ? "min-agent" : catalogBinary(selectedId ?? "") || "kommando",
                    detail: custom ? undefined : selected?.brand === "antigravity"
                      ? "La stå tomt for å bruke et administrert kjøremiljø eller søke i PATH."
                      : "La stå tomt for å finne kommandoen i PATH.",
                  })}
                  {field("Startargumenter", "args", { mono: true,
                    placeholder: AGENT_CATALOG.find(({ id }) => id === selectedId)?.args?.join(" ") ?? "--acp" })}
                </div>
                {selected && selected.brand !== "antigravity" && !selected.installed && selected.installCommand && !custom && (
                  <>
                    <CopyCommand command={selected.installCommand} label="Kopier installasjonskommando" />
                    {onTerminalInstall && selected.canTerminalInstall && selected.brand !== "mistral" && (
                      <button type="button" className={outlineButtonClass} disabled={pending !== null}
                        onClick={() => void run("install", () => onTerminalInstall(selected.id))}>Installer i terminal</button>
                    )}
                  </>
                )}
                <div className="t3-panel-actions">
                  <button type="button" className={outlineButtonClass} disabled={pending !== null} onClick={() => void saveAndTest()}>
                    <RefreshCw size={14} aria-hidden="true" /> {pending === "test" ? "Tester…" : "Lagre og test tilkobling"}
                  </button>
                  {testStatus && <p className="t3-muted" role="status">{testStatus !== "tested" ? testStatus
                    : selected?.ready ? "Tilkoblingen er bekreftet." : selected?.error || "Agenten er ikke klar ennå. Kontroller installasjon og innlogging."}</p>}
                </div>
              </section>
              {selected && !custom && (
                <section className="t3-settings-card" aria-label="Innlogging">
                  <h4>Innlogging</h4>
                  {selected.authenticated
                    ? <p className="t3-muted">{(selected as { accountLabel?: string }).accountLabel
                      ? `Innlogget som ${(selected as { accountLabel?: string }).accountLabel}.` : "Du er allerede innlogget."}</p>
                    : <p className="t3-muted">Logg inn for å bruke {selectedName}. Innloggingen lagres av agentens eget verktøy på denne maskinen.</p>}
                  {selected.brand === "antigravity" && <AntigravitySetup agent={selected}
                    config={{ ...agentConfigFor(settings ?? {}, selected.id), authMethod: draft.authMethod,
                      gcpProject: draft.gcpProject, gcpLocation: draft.gcpLocation }} secret={settings?.secretMetadata?.[ANTIGRAVITY_API_KEY]}
                    onSave={async config => {
                      await onUpdateSettings(patchAgentConfig(settings ?? {}, selected.id, config));
                      setDraft(current => ({ ...current, ...config }));
                    }} onProbe={onProbeAgent} />}
                  <AgentLoginPanel agent={selected} onProbe={onProbeAgent} showProbe={false} />
                </section>
              )}
              <section className="t3-settings-card" aria-label="Miljø">
                <h4>Miljø</h4>
                <EnvVarEditor value={draft.envVars ?? undefined} onChange={(envVars) => setDraft((current) => ({ ...current, envVars }))} />
              </section>
            </div>
          )}
        </section>
      </div>

      <footer className="t3-wizard-footer">
        <button type="button" className={buttonClass} disabled={pending !== null}
          onClick={() => step === 0 ? onClose() : setStep(step === 2 ? 1 : 0)}>
          {step > 0 && <ArrowLeft size={15} aria-hidden="true" />}{step === 0 ? "Avbryt" : "Tilbake"}
        </button>
        <div className="t3-panel-actions">
          {step === 2 && selected && !selected.ready && (
            <p id={`${id}-hint`} className="t3-muted">Agenten lagres og aktiveres, men er ikke klar før innloggingen er fullført.</p>
          )}
          {step < 2 ? (
            <button type="button" className={primaryButtonClass} disabled={!canContinue || pending !== null}
              onClick={() => {
                if (step === 0) { setStep(1); return; }
                void run("identity", async () => {
                  await onUpdateSettings(configPatch());
                  setStep(2);
                });
              }}>
              Neste <ArrowRight size={15} aria-hidden="true" />
            </button>
          ) : (
            <button type="button" className={primaryButtonClass} disabled={!canContinue || pending !== null}
              aria-describedby={selected && !selected.ready ? `${id}-hint` : undefined} onClick={finish}>
              {pending === "finish" ? "Lagrer…" : "Fullfør"}
            </button>
          )}
        </div>
      </footer>
    </>
  );
}

function LocalAgentForm({ id, busy, onAdd, onCancel }: {
  id: string;
  busy: boolean;
  onAdd: (entry: Omit<CustomAgent, "id">) => void;
  onCancel: () => void;
}) {
  const [name, setName] = useState("");
  const [command, setCommand] = useState("");
  const [args, setArgs] = useState("");
  const [description, setDescription] = useState("");
  const [error, setError] = useState("");

  function submit(event: FormEvent) {
    event.preventDefault();
    if (!name.trim()) return setError("Gi agenten et navn.");
    if (!command.trim() || /\s/.test(command.trim())) {
      return setError("Skriv inn én kommando uten mellomrom, for eksempel min-agent. Argumenter skrives i feltet under.");
    }
    setError("");
    onAdd({
      name: name.trim(), command: command.trim(), args: parseLaunchArgs(args),
      ...(description.trim() && { description: description.trim() }),
    });
  }

  return (
    <form id={id} className="t3-settings-card" onSubmit={submit} noValidate>
      <p className="t3-muted">Start en hvilken som helst agent som snakker Agent Client Protocol over stdio. Kommandoen lagres i innstillingene.</p>
      <div className="t3-form-grid">
        <label className="t3-field">Navn
          <input className={inputClass} value={name} placeholder="Min agent" onChange={(event) => setName(event.target.value)} />
        </label>
        <label className="t3-field">Kommando
          <input className={`${inputClass} t3-number`} value={command} placeholder="min-agent" spellCheck={false}
            onChange={(event) => setCommand(event.target.value)} />
        </label>
        <label className="t3-field">Argumenter (valgfritt)
          <input className={`${inputClass} t3-number`} value={args} placeholder="--acp" spellCheck={false}
            onChange={(event) => setArgs(event.target.value)} />
        </label>
        <label className="t3-field">Beskrivelse (valgfritt)
          <input className={inputClass} value={description} onChange={(event) => setDescription(event.target.value)} />
        </label>
      </div>
      {error && <p role="alert" className="t3-panel-error">{error}</p>}
      <div className="t3-panel-actions">
        <button type="button" className={buttonClass} onClick={onCancel}>Avbryt</button>
        <button type="submit" className={primaryButtonClass} disabled={busy}>{busy ? "Lagrer…" : "Legg til kommando"}</button>
      </div>
    </form>
  );
}

export default SetupWizard;
