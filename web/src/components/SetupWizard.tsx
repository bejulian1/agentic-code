import { useId, useRef, useState } from "react";
import { ArrowLeft, ArrowRight, Check, Copy, ScanSearch, Terminal } from "lucide-react";
import type { AgentStatus } from "../../../shared/protocol.ts";
import {
  AgentState, BrandBadge, Disclosure, ModalFrame, actionError, buttonClass, cardClass, errorClass,
  groupSetupAgents, outlineButtonClass, primaryButtonClass,
} from "./SettingsModal.tsx";
import type { ActionResult, RenderAgentIcon } from "./SettingsModal.tsx";

const steps = ["Oppdag og installer CLI", "Logg inn og verifiser", "Aktiver og start"] as const;
type Step = 0 | 1 | 2;

export interface SetupWizardProps {
  open?: boolean;
  agents: readonly AgentStatus[];
  enabledAgentIds?: readonly string[];
  focusedAgentId?: string;
  onClose: () => void;
  onAutoDetect: () => ActionResult;
  onProbeAgent: (agentId: string) => ActionResult;
  onToggleAgent: (agentId: string, enabled: boolean) => ActionResult;
  onTerminalInstall?: (agentId: string) => ActionResult;
  onStart: () => ActionResult;
  renderAgentIcon?: RenderAgentIcon;
}

export function SetupWizard({ open = true, ...props }: SetupWizardProps) {
  return (
    <ModalFrame open={open} title="Sett opp agenter" onClose={props.onClose}
      layoutClass="max-h-[84vh] flex-col overflow-hidden open:flex">
      <SetupSteps {...props} />
    </ModalFrame>
  );
}

function SetupSteps({
  agents, enabledAgentIds, focusedAgentId, onAutoDetect, onProbeAgent, onToggleAgent, onTerminalInstall, onStart, renderAgentIcon,
}: Omit<SetupWizardProps, "open" | "onClose">) {
  const [step, setStep] = useState<Step>(0);
  const { primary, extra } = groupSetupAgents(agents);
  const [showExtra, setShowExtra] = useState(() => extra.some(({ id }) => id === focusedAgentId));
  const [pending, setPending] = useState<string | null>(null);
  const [error, setError] = useState("");
  const id = useId();
  const scrollArea = useRef<HTMLDivElement>(null);
  const ready = agents.filter((agent) => agent.ready);
  const forLogin = agents.filter((agent) => agent.installed || agent.ready || agent.id === focusedAgentId);
  const isEnabled = (agent: AgentStatus) => enabledAgentIds?.includes(agent.id) ?? agent.enabled;
  const canStart = ready.some(isEnabled);

  async function run(key: string, action: () => ActionResult) {
    setPending(key);
    setError("");
    try { await action(); }
    catch (failure) { setError(actionError(failure)); }
    finally { setPending(null); }
  }

  function goTo(next: Step) {
    setError("");
    setStep(next);
    if (scrollArea.current) scrollArea.current.scrollTop = 0;
    document.getElementById(`${id}-step`)?.focus({ preventScroll: true });
  }

  function renderAgent(agent: AgentStatus) {
    const install = step === 0 && !agent.installed && !agent.ready && agent.installCommand;
    const login = step === 1 && agent.loginCommand.join(" ");
    const agentError = step !== 2 && agent.error && (agent.installed || step === 1);
    return (
      <li key={agent.id} className={`${cardClass} grid content-start gap-2.5 p-3`}>
        <div className="flex flex-wrap items-center gap-2">
          <BrandBadge name={agent.name} accent={agent.accent}>{renderAgentIcon?.(agent.brand, 17)}</BrandBadge>
          <div className="min-w-0 flex-1">
            <h4 className="break-words text-sm font-semibold">{agent.name}</h4>
            <div className="mt-0.5 flex flex-wrap items-center gap-1.5">
              <AgentState agent={agent} />
              {(agent.installed || agent.ready) && agent.version && <span className="text-xs text-muted">{agent.version}</span>}
            </div>
          </div>
          {step === 2 && (
            <label className={`${buttonClass} cursor-pointer`}>
              <input type="checkbox" aria-label={`Aktiver ${agent.name}`} className="size-4 accent-accent" checked={isEnabled(agent)}
                disabled={pending !== null}
                onChange={(event) => {
                  const enabled = event.target.checked;
                  void run(agent.id, () => onToggleAgent(agent.id, enabled));
                }} />
              Aktiv
            </label>
          )}
        </div>
        {install && (
          <>
            <CopyCommand command={install} label={`Kopier installasjonskommando for ${agent.name}`} />
            {onTerminalInstall && agent.canTerminalInstall && agent.brand !== "mistral" && (
              <button type="button" className={`${outlineButtonClass} justify-self-start`} disabled={pending !== null}
                onClick={() => void run(agent.id, () => onTerminalInstall(agent.id))}>
                <Terminal size={14} aria-hidden="true" /> {pending === agent.id ? "Installerer…" : "Installer i terminal"}
              </button>
            )}
          </>
        )}
        {step === 1 && (
          <>
            {login ? <CopyCommand command={login} label={`Kopier innloggingskommando for ${agent.name}`} />
              : <p className="text-sm text-muted">Ingen innlogging kreves.</p>}
            <button type="button" className={`${outlineButtonClass} justify-self-start`} disabled={pending !== null}
              aria-label={`Verifiser ${agent.name} på nytt`} onClick={() => void run(agent.id, () => onProbeAgent(agent.id))}>
              {pending === agent.id ? "Verifiserer…" : "Verifiser på nytt"}
            </button>
          </>
        )}
        {agentError && <p className="break-words text-xs text-muted">{agent.error}</p>}
      </li>
    );
  }

  const grid = "grid grid-cols-1 gap-2.5 sm:grid-cols-2";

  return (
    <>
      <div ref={scrollArea} className="min-h-0 space-y-4 overflow-y-auto px-5 py-5 sm:px-6">
        <ol aria-label="Oppsettets trinn" className="grid grid-cols-3 gap-2 border-b border-border pb-3 text-xs">
          {steps.map((label, index) => (
            <li key={label} aria-current={step === index ? "step" : undefined}
              className={`flex items-center gap-1.5 ${step === index ? "font-semibold text-foreground" : "text-muted"}`}>
              <span className={`inline-grid size-5 shrink-0 place-items-center rounded-full ${step === index ? "bg-accent text-on-accent" : "bg-raised"}`}>
                {index < step ? <><Check size={12} aria-hidden="true" /><span className="sr-only">{index + 1}, fullført</span></> : index + 1}
              </span>
              <span>{label}</span>
            </li>
          ))}
        </ol>

        <section aria-labelledby={`${id}-step`} className="grid gap-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 id={`${id}-step`} tabIndex={-1} className="text-base font-semibold">{steps[step]}</h3>
            {step === 0 && (
              <button type="button" className={outlineButtonClass} disabled={pending !== null}
                onClick={() => void run("detect", onAutoDetect)}>
                <ScanSearch size={15} aria-hidden="true" /> {pending === "detect" ? "Søker…" : "Finn installerte agenter"}
              </button>
            )}
          </div>
          {error && <p role="alert" className={errorClass}>{error}</p>}

          {step === 0 && (
            <>
              <ul className={grid}>{primary.map(renderAgent)}</ul>
              {extra.length > 0 && (
                <>
                  <Disclosure open={showExtra} controls={`${id}-extra`} onToggle={() => setShowExtra(!showExtra)}
                    label={showExtra ? "Skjul ekstra agenter" : `Flere agenter (${extra.length})`} />
                  <ul id={`${id}-extra`} className={grid} hidden={!showExtra}>{showExtra && extra.map(renderAgent)}</ul>
                </>
              )}
            </>
          )}
          {step === 1 && (forLogin.length > 0 ? <ul className={grid}>{forLogin.map(renderAgent)}</ul>
            : <p className="text-sm text-muted">Ingen agenter ble funnet. Gå tilbake for å installere eller søke på nytt.</p>)}
          {step === 2 && (ready.length > 0 ? <ul className={grid}>{ready.map(renderAgent)}</ul>
            : <p className="text-sm text-muted">Ingen agenter er klare. Gå tilbake for å kontrollere installasjon og innlogging.</p>)}
        </section>
      </div>

      <footer className="sticky bottom-0 flex shrink-0 flex-wrap items-center justify-between gap-2 border-t border-border bg-surface px-5 py-3 sm:px-6">
        <button type="button" className={buttonClass} disabled={step === 0 || pending !== null} onClick={() => goTo(step === 2 ? 1 : 0)}>
          <ArrowLeft size={15} aria-hidden="true" /> Tilbake
        </button>
        <div className="flex flex-wrap items-center justify-end gap-2">
          {step === 2 && !canStart && <p id={`${id}-hint`} className="text-xs text-muted">Aktiver minst én klar agent for å fortsette.</p>}
          {step < 2 ? (
            <button type="button" className={primaryButtonClass} disabled={pending !== null} onClick={() => goTo(step === 0 ? 1 : 2)}>
              Neste <ArrowRight size={15} aria-hidden="true" />
            </button>
          ) : (
            <button type="button" className={primaryButtonClass} disabled={!canStart || pending !== null}
              aria-describedby={!canStart ? `${id}-hint` : undefined} onClick={() => void run("start", onStart)}>
              {pending === "start" ? "Starter…" : "Start koding"}
            </button>
          )}
        </div>
      </footer>
    </>
  );
}

function CopyCommand({ command, label }: { command: string; label: string }) {
  const [status, setStatus] = useState("");
  async function copy() {
    try {
      await navigator.clipboard.writeText(command);
      setStatus("Kopiert");
    } catch {
      setStatus("Kunne ikke kopiere. Marker kommandoen og kopier den manuelt.");
    }
  }

  return (
    <div className="min-w-0">
      <div className="flex items-start gap-2 rounded-md bg-raised p-1.5">
        <code className="min-w-0 flex-1 break-words px-1 py-1 font-mono text-xs">{command}</code>
        <button type="button" className={buttonClass} aria-label={label} title={label} onClick={() => void copy()}>
          {status === "Kopiert" ? <Check size={14} aria-hidden="true" /> : <Copy size={14} aria-hidden="true" />}
        </button>
      </div>
      {status && <p role="status" className="mt-1 text-xs text-muted">{status}</p>}
    </div>
  );
}

export default SetupWizard;
