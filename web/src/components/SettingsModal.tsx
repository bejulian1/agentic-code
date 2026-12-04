import { useId, useLayoutEffect, useRef, useState } from "react";
import type { FormEvent, KeyboardEvent, ReactNode } from "react";
import { ChevronRight, Plus, Trash2, X } from "lucide-react";
import type { AgentBrandId } from "../../../shared/agents.ts";
import { GIT_HOST_CATALOG, normalizeGitHostSshHost, normalizeGitHostWebBase } from "../../../shared/git-hosts.ts";
import type { CustomGitHostConfig, GitHostCatalogEntry } from "../../../shared/git-hosts.ts";
import type { AgentStatus, AppSettings } from "../../../shared/protocol.ts";

export type ActionResult = void | Promise<unknown>;
export type RenderAgentIcon = (brand: AgentBrandId, size?: number) => ReactNode;
export type RenderGitHostIcon = (icon: string, size?: number) => ReactNode;

export const buttonClass = "inline-flex min-h-8 shrink-0 items-center justify-center gap-1.5 rounded-md px-2.5 py-1.5 text-sm font-medium text-foreground hover:bg-raised disabled:cursor-not-allowed disabled:opacity-50";
export const primaryButtonClass = `${buttonClass} bg-accent text-on-accent hover:bg-accent/85`;
export const outlineButtonClass = `${buttonClass} border border-border`;
export const inputClass = "min-h-9 w-full min-w-0 rounded-md border border-control-border/60 bg-background px-2.5 py-1.5 text-sm text-foreground placeholder:text-muted";
export const selectClass = `${inputClass} cursor-pointer disabled:cursor-default disabled:opacity-60`;
export const cardClass = "min-w-0 rounded-lg border border-border bg-background";
export const errorClass = "rounded-md border border-red-500/35 bg-red-500/10 px-3 py-2 text-sm text-red-800 dark:text-red-300 [color:light-dark(#991b1b,#fca5a5)]";
export const detailClass = "min-w-0 text-xs text-muted";

export function groupSetupAgents(agents: readonly AgentStatus[]) {
  const primary: AgentStatus[] = [];
  const extra: AgentStatus[] = [];
  for (const agent of agents) {
    (agent.tier === "extra" && agent.id !== "demo" ? extra : primary).push(agent);
  }
  return { primary, extra };
}

interface ModalFrameProps {
  open?: boolean;
  onClose: () => void;
  title: string;
  children: ReactNode;
  widthClass?: string;
  layoutClass?: string;
  header?: boolean;
}

export function ModalFrame({
  open = true, onClose, title, children, widthClass = "max-w-3xl",
  layoutClass = "max-h-[calc(100dvh-2rem)] overflow-y-auto", header = true,
}: ModalFrameProps) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const titleRef = useRef<HTMLHeadingElement>(null);
  const id = useId();

  useLayoutEffect(() => {
    const dialog = dialogRef.current;
    if (!open || !dialog) return;
    const trigger = document.activeElement;
    dialog.showModal();
    (dialog.querySelector<HTMLElement>("[data-modal-initial]") ?? titleRef.current)?.focus();
    return () => {
      const restore = dialog.contains(document.activeElement) || document.activeElement === document.body;
      dialog.close();
      if (restore && trigger instanceof HTMLElement && trigger.isConnected) trigger.focus();
    };
  }, [open]);

  return (
    <dialog
      ref={dialogRef}
      aria-labelledby={id}
      onCancel={(event) => { event.preventDefault(); onClose(); }}
      onKeyDownCapture={(event) => {
        if (event.key !== "Escape" || event.nativeEvent.isComposing) return;
        event.preventDefault();
        event.stopPropagation();
        onClose();
      }}
      className={`fixed inset-0 m-auto w-[calc(100%-2rem)] ${widthClass} ${layoutClass} rounded-2xl border border-border bg-surface p-0 text-foreground shadow-2xl backdrop:bg-black/55`}
    >
      {open && (
        <>
          {header ? (
            <div className="sticky top-0 z-10 flex shrink-0 items-start justify-between gap-3 border-b border-border bg-surface px-5 py-4 sm:px-6">
              <h2 ref={titleRef} id={id} tabIndex={-1} className="min-w-0 text-lg font-semibold tracking-tight">{title}</h2>
              <button type="button" className={buttonClass} aria-label="Lukk" onClick={onClose}><X size={17} aria-hidden="true" /></button>
            </div>
          ) : <h2 ref={titleRef} id={id} tabIndex={-1} className="sr-only">{title}</h2>}
          {children}
        </>
      )}
    </dialog>
  );
}

export function BrandBadge({ name, accent = "var(--accent)", children }: {
  name: string; accent?: string; children?: ReactNode;
}) {
  return (
    <span aria-hidden="true" className="inline-grid size-8 shrink-0 place-items-center rounded-md bg-raised text-[11px] font-semibold"
      style={{ color: accent }}>
      {children ?? name.trim().slice(0, 2).toLocaleUpperCase("nb")}
    </span>
  );
}

export function AgentState({ agent }: { agent: AgentStatus }) {
  const status = agent.ready ? "Klar" : !agent.installed ? "Ikke installert" : !agent.authenticated ? "Innlogging kreves" : "Ikke klar";
  return (
    <span className={`inline-flex items-center gap-1.5 rounded-full bg-raised px-2 py-0.5 text-xs ${agent.ready ? "text-foreground" : "text-muted"}`}>
      {agent.ready && <span aria-hidden="true" className="size-1.5 rounded-full bg-emerald-500" />}
      {status}
    </span>
  );
}

export function actionError(error: unknown): string {
  return error instanceof Error && error.message ? error.message : "Handlingen kunne ikke fullføres. Prøv igjen.";
}

export interface CustomGitHostDraft {
  hostId: CustomGitHostConfig["hostId"];
  webBaseUrl: string;
  name?: string;
  sshHost?: string;
  iconVariant?: CustomGitHostConfig["iconVariant"];
}

export function validateCustomGitHostDraft(draft: CustomGitHostDraft, existing: readonly CustomGitHostConfig[] = []):
  | { ok: true; value: Omit<CustomGitHostConfig, "id"> }
  | { ok: false; field: "webBaseUrl" | "sshHost"; error: string } {
  const webBaseUrl = normalizeGitHostWebBase(draft.webBaseUrl);
  if (!webBaseUrl) return { ok: false, field: "webBaseUrl", error: "Skriv inn en gyldig HTTP- eller HTTPS-adresse uten innlogging eller parametere." };
  const web = new URL(webBaseUrl);
  const instance = web.host + web.pathname;
  const usesPublicHost = GIT_HOST_CATALOG.some(({ domains }) => domains.some((domain) =>
    !web.port && (domain.startsWith("*.") ? web.hostname.endsWith(domain.slice(1)) : web.hostname === domain)));
  if (usesPublicHost || existing.some((host) => {
    const normalized = normalizeGitHostWebBase(host.webBaseUrl);
    if (!normalized) return false;
    const registered = new URL(normalized);
    return registered.host + registered.pathname === instance;
  })) {
    return { ok: false, field: "webBaseUrl", error: "Denne nettadressen er allerede tilknyttet en Git-leverandør." };
  }
  const rawSsh = draft.sshHost?.trim();
  const sshHost = rawSsh ? normalizeGitHostSshHost(rawSsh) : undefined;
  if (sshHost === null) return { ok: false, field: "sshHost", error: "Skriv inn et vertsnavn med eventuell port, for eksempel git.example.org:2222." };
  const name = draft.name?.trim();
  return {
    ok: true,
    value: {
      hostId: draft.hostId, webBaseUrl,
      ...(sshHost && { sshHost }),
      ...(name && { name }),
      ...(draft.hostId === "gitea" && { iconVariant: draft.iconVariant ?? "gitea" }),
    },
  };
}

const tabs = [
  ["general", "Generelt"], ["agents", "Agenter"], ["git", "Git-leverandører"], ["shortcuts", "Snarveier"],
] as const;
type Tab = typeof tabs[number][0];

export interface SettingsModalProps {
  open?: boolean;
  settings: AppSettings;
  agents: readonly AgentStatus[];
  gitHosts?: readonly GitHostCatalogEntry[];
  initialTab?: Tab;
  onClose: () => void;
  onUpdateSettings: (patch: Partial<AppSettings>) => ActionResult;
  onProbeAgent: (agentId: string) => ActionResult;
  onAutoDetect: () => ActionResult;
  onOpenSetupWizard: (agentId?: string) => void;
  renderAgentIcon?: RenderAgentIcon;
  renderGitHostIcon?: RenderGitHostIcon;
}

export function SettingsModal({ open = true, ...props }: SettingsModalProps) {
  return (
    <ModalFrame open={open} onClose={props.onClose} title="Innstillinger"
      layoutClass="h-[min(640px,84vh)] flex-col overflow-hidden open:flex">
      <SettingsContent {...props} />
    </ModalFrame>
  );
}

function SettingsContent({
  settings, agents, gitHosts = GIT_HOST_CATALOG, initialTab = "general", onUpdateSettings,
  onProbeAgent, onAutoDetect, onOpenSetupWizard, renderAgentIcon, renderGitHostIcon,
}: Omit<SettingsModalProps, "open" | "onClose">) {
  const [tab, setTab] = useState<Tab>(initialTab);
  const [showAgents, setShowAgents] = useState(false);
  const [showHosts, setShowHosts] = useState(false);
  const [activeHost, setActiveHost] = useState<CustomGitHostConfig["hostId"] | null>(null);
  const [pending, setPending] = useState<string | null>(null);
  const [error, setError] = useState("");
  const id = useId();
  const { primary, extra } = groupSetupAgents(agents);

  async function run(key: string, action: () => ActionResult) {
    setPending(key);
    setError("");
    try { await action(); }
    catch (failure) { setError(actionError(failure)); }
    finally { setPending(null); }
  }

  function changeTab(event: KeyboardEvent<HTMLButtonElement>, index: number) {
    const next = {
      ArrowLeft: (index + tabs.length - 1) % tabs.length,
      ArrowRight: (index + 1) % tabs.length,
      Home: 0,
      End: tabs.length - 1,
    }[event.key];
    if (next === undefined) return;
    event.preventDefault();
    const key = tabs[next][0];
    setTab(key);
    document.getElementById(`${id}-${key}`)?.focus();
  }

  function agentRow(agent: AgentStatus) {
    const enabled = settings.enabledAgents.includes(agent.id);
    return (
      <li key={agent.id} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2.5">
        <div className="flex min-w-0 items-center gap-2.5">
          <BrandBadge name={agent.name} accent={agent.accent}>{renderAgentIcon?.(agent.brand, 17)}</BrandBadge>
          <div className="min-w-0">
            <p className="truncate text-sm font-medium">{agent.name}</p>
            <div className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-1">
              <AgentState agent={agent} />
              {agent.version && <small className="text-muted">{agent.version}</small>}
            </div>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-1">
          <button type="button" className={buttonClass} aria-label={`Sjekk ${agent.name}`}
            disabled={pending !== null} onClick={() => void run(agent.id, () => onProbeAgent(agent.id))}>
            {pending === agent.id ? "Sjekker…" : "Sjekk"}
          </button>
          <button type="button" className={buttonClass} aria-label={`Sett opp ${agent.name}`}
            onClick={() => onOpenSetupWizard(agent.id)}>Oppsett</button>
          <label className={`${buttonClass} cursor-pointer`}>
            <input type="checkbox" className="size-4 accent-accent" aria-label={`Aktiver ${agent.name}`}
              checked={enabled} disabled={pending !== null} onChange={(event) => {
                const enabledAgents = event.target.checked
                  ? [...settings.enabledAgents, agent.id]
                  : settings.enabledAgents.filter((item) => item !== agent.id);
                void run("settings", () => onUpdateSettings({ enabledAgents }));
              }} />
            Aktiv
          </label>
        </div>
      </li>
    );
  }

  function hostRow(host: GitHostCatalogEntry) {
    const hostId = host.domains.length === 0 ? host.id as CustomGitHostConfig["hostId"] : null;
    const triggerId = `${id}-add-${host.id}`;
    function closeHostForm() {
      setActiveHost(null);
      document.getElementById(triggerId)?.focus();
    }
    return (
      <li key={host.id} className="px-3 py-2.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex min-w-0 items-center gap-2.5">
            <BrandBadge name={host.name}>{renderGitHostIcon?.(host.icon, 17)}</BrandBadge>
            <div className="min-w-0">
              <p className="truncate text-sm font-medium">{host.name}</p>
              <p className={detailClass}>{hostId ? "Selvhostet" : host.domains[0]}</p>
            </div>
          </div>
          {hostId && (
            <button type="button" id={triggerId} className={outlineButtonClass} aria-label={`Legg til ${host.name}-instans`}
              aria-expanded={activeHost === hostId} aria-controls={activeHost === hostId ? `${id}-host-form` : undefined}
              onClick={() => setActiveHost(activeHost === hostId ? null : hostId)}>
              <Plus size={14} aria-hidden="true" /> Legg til instans
            </button>
          )}
        </div>
        {hostId && settings.customGitHosts.filter((instance) => instance.hostId === hostId).map((instance) => (
          <div key={instance.id} className="mt-2 flex items-center gap-2 rounded-md bg-raised px-2 py-1.5">
            <BrandBadge name={instance.name ?? host.name}>{renderGitHostIcon?.(instance.iconVariant ?? host.icon, 15)}</BrandBadge>
            <div className="min-w-0 flex-1 text-sm">
              {instance.name && <p className="break-words font-medium">{instance.name}</p>}
              <p className="break-all text-xs text-muted">{instance.webBaseUrl}</p>
              {instance.sshHost && <p className="break-all text-xs text-muted">SSH · {instance.sshHost}</p>}
            </div>
            <button type="button" className={buttonClass} aria-label={`Fjern ${instance.name ?? instance.webBaseUrl}`}
              disabled={pending !== null}
              onClick={() => void run(instance.id, () => onUpdateSettings({
                customGitHosts: settings.customGitHosts.filter(({ id }) => id !== instance.id),
              }))}><Trash2 size={15} aria-hidden="true" /></button>
          </div>
        ))}
        {hostId && activeHost === hostId && (
          <GitHostForm id={`${id}-host-form`} hostId={hostId} existing={settings.customGitHosts} busy={pending !== null}
            onCancel={closeHostForm}
            onAdd={async (value) => {
              await onUpdateSettings({ customGitHosts: [...settings.customGitHosts, { id: crypto.randomUUID(), ...value }] });
              closeHostForm();
            }} />
        )}
      </li>
    );
  }

  return (
    <>
      <div role="tablist" aria-label="Innstillinger" className="flex shrink-0 flex-wrap gap-x-3 gap-y-1 border-b border-border px-5 sm:px-6">
        {tabs.map(([key, label], index) => (
          <button key={key} id={`${id}-${key}`} type="button" role="tab" aria-controls={`${id}-${key}-panel`}
            data-modal-initial={key === tab ? "" : undefined}
            aria-selected={key === tab} tabIndex={key === tab ? 0 : -1}
            className={`border-b-2 px-2 py-3 text-sm font-medium ${tab === key ? "border-accent text-foreground" : "border-transparent text-muted hover:text-foreground"}`}
            onClick={() => setTab(key)} onKeyDown={(event) => changeTab(event, index)}>
            {label}
          </button>
        ))}
      </div>
      <div className="min-h-0 overflow-y-auto px-5 py-5 sm:px-6">
        {error && <p role="alert" className={`mb-4 ${errorClass}`}>{error}</p>}
        {tabs.map(([key]) => (
          <section key={key} role="tabpanel" id={`${id}-${key}-panel`} aria-labelledby={`${id}-${key}`} hidden={tab !== key}>
            {key === tab && key === "general" && (
              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                <label className="grid gap-1.5 text-sm font-medium">Tema
                  <select className={selectClass} value={settings.theme} disabled={pending !== null}
                    onChange={(event) => {
                      const theme = event.target.value as AppSettings["theme"];
                      void run("settings", () => onUpdateSettings({ theme }));
                    }}>
                    <option value="system">System</option><option value="dark">Mørk</option><option value="light">Lys</option>
                  </select>
                </label>
                <label className="grid gap-1.5 text-sm font-medium">Skrivefelt
                  <select className={selectClass} value={settings.composerStyle} disabled={pending !== null}
                    onChange={(event) => {
                      const composerStyle = event.target.value as AppSettings["composerStyle"];
                      void run("settings", () => onUpdateSettings({ composerStyle }));
                    }}>
                    <option value="roomy">Romslig</option><option value="compact">Kompakt</option>
                  </select>
                </label>
                <label className="grid gap-1.5 text-sm font-medium">Standardagent
                  <select className={selectClass} value={settings.defaultAgentId} disabled={pending !== null}
                    onChange={(event) => {
                      const defaultAgentId = event.target.value;
                      void run("settings", () => onUpdateSettings({ defaultAgentId }));
                    }}>
                    {!agents.some(({ id }) => id === settings.defaultAgentId) &&
                      <option value={settings.defaultAgentId}>{settings.defaultAgentId || "Velg agent"}</option>}
                    {agents.map((agent) => <option key={agent.id} value={agent.id}>{agent.name}</option>)}
                  </select>
                </label>
                <label className="grid gap-1.5 text-sm font-medium">Reserveagent (fallback)
                  <select className={selectClass} value={settings.fallbackAgentId ?? ""} disabled={pending !== null}
                    onChange={(event) => {
                      const fallbackAgentId = event.target.value || null;
                      void run("settings", () => onUpdateSettings({ fallbackAgentId }));
                    }}>
                    <option value="">Ingen</option>
                    {settings.fallbackAgentId && !agents.some(({ id }) => id === settings.fallbackAgentId)
                      && <option value={settings.fallbackAgentId}>{settings.fallbackAgentId}</option>}
                    {agents.map((agent) => <option key={agent.id} value={agent.id}>{agent.name}</option>)}
                  </select>
                </label>
              </div>
            )}
            {key === tab && key === "agents" && (
              <div className="grid gap-3">
                <div className="flex flex-wrap justify-end gap-2">
                  <button type="button" className={outlineButtonClass} disabled={pending !== null}
                    onClick={() => void run("detect", onAutoDetect)}>{pending === "detect" ? "Søker…" : "Finn installerte agenter"}</button>
                  <button type="button" className={primaryButtonClass} onClick={() => onOpenSetupWizard()}>Åpne oppsett</button>
                </div>
                <ul className={`${cardClass} divide-y divide-border`}>{primary.map(agentRow)}</ul>
                {extra.length > 0 && (
                  <>
                    <Disclosure open={showAgents} onToggle={() => setShowAgents(!showAgents)} controls={`${id}-extra-agents`}
                      label={showAgents ? "Skjul ekstra agenter" : `Flere agenter (${extra.length})`} />
                    <ul id={`${id}-extra-agents`} hidden={!showAgents} className={`${cardClass} divide-y divide-border`}>{extra.map(agentRow)}</ul>
                  </>
                )}
              </div>
            )}
            {key === tab && key === "git" && (
              <div className="grid gap-3">
                <ul className={`${cardClass} divide-y divide-border`}>{gitHosts.filter(({ tier }) => tier === "primary").map(hostRow)}</ul>
                {gitHosts.some(({ tier }) => tier === "extra") && (
                  <>
                    <Disclosure open={showHosts} onToggle={() => {
                      setShowHosts(!showHosts);
                      if (showHosts && activeHost !== "gitea") setActiveHost(null);
                    }} controls={`${id}-extra-hosts`}
                      label={showHosts ? "Skjul ekstra Git-leverandører" : `Flere Git-leverandører (${gitHosts.filter(({ tier }) => tier === "extra").length})`} />
                    <ul id={`${id}-extra-hosts`} hidden={!showHosts} className={`${cardClass} divide-y divide-border`}>
                      {gitHosts.filter(({ tier }) => tier === "extra").map(hostRow)}
                    </ul>
                  </>
                )}
              </div>
            )}
            {key === tab && key === "shortcuts" && (
              <table className={`${cardClass} w-full border-separate text-left text-sm`}>
                <thead className="text-xs text-muted"><tr><th scope="col" className="px-3 py-2">Handling</th><th scope="col" className="px-3 py-2">Snarvei</th></tr></thead>
                <tbody>{[
                  ["Åpne kommandopaletten", "Ctrl/Cmd+K"], ["Ny tråd", "Alt+N"],
                  ["Lukk dialogen", "Esc"], ["Godkjenn valgt handling", "Enter"], ["Ny linje i skrivefeltet", "Shift+Enter"],
                ].map(([label, keys]) => (
                  <tr key={keys}><th scope="row" className="border-t border-border px-3 py-2.5 font-normal">{label}</th>
                    <td className="border-t border-border px-3 py-2.5"><kbd className="rounded bg-raised px-1.5 py-0.5 font-mono text-xs">{keys}</kbd></td></tr>
                ))}</tbody>
              </table>
            )}
          </section>
        ))}
      </div>
    </>
  );
}

export function Disclosure({ open, label, controls, onToggle }: {
  open: boolean; label: string; controls: string; onToggle: () => void;
}) {
  return (
    <button type="button" aria-expanded={open} aria-controls={controls} onClick={onToggle}
      className={`${buttonClass} justify-self-start text-muted`}>
      <ChevronRight size={15} aria-hidden="true" className={open ? "rotate-90" : undefined} />
      {label}
    </button>
  );
}

function GitHostForm({ id, hostId, existing, busy, onAdd, onCancel }: {
  id: string;
  hostId: CustomGitHostConfig["hostId"];
  existing: readonly CustomGitHostConfig[];
  busy: boolean;
  onAdd: (value: Omit<CustomGitHostConfig, "id">) => Promise<void>;
  onCancel: () => void;
}) {
  const [draft, setDraft] = useState<CustomGitHostDraft>({ hostId, webBaseUrl: "" });
  const [error, setError] = useState<{ field?: "webBaseUrl" | "sshHost"; message: string } | null>(null);
  const [saving, setSaving] = useState(false);
  const urlRef = useRef<HTMLInputElement>(null);
  const sshRef = useRef<HTMLInputElement>(null);
  useLayoutEffect(() => { urlRef.current?.focus(); }, []);

  async function submit(event: FormEvent) {
    event.preventDefault();
    const result = validateCustomGitHostDraft(draft, existing);
    if (!result.ok) {
      setError({ field: result.field, message: result.error });
      (result.field === "webBaseUrl" ? urlRef : sshRef).current?.focus();
      return;
    }
    setSaving(true);
    setError(null);
    try { await onAdd(result.value); }
    catch (failure) { setError({ message: actionError(failure) }); }
    finally { setSaving(false); }
  }

  return (
    <form id={id} noValidate onSubmit={(event) => void submit(event)}
      className="mt-3 grid grid-cols-1 gap-3 rounded-lg border border-border bg-surface p-3 min-[900px]:grid-cols-2">
      <label className="grid gap-1.5 text-sm font-medium min-[900px]:col-span-2">Nettadresse
        <input ref={urlRef} className={inputClass} type="url" required placeholder="https://git.example.org"
          aria-invalid={error?.field === "webBaseUrl"} aria-describedby={error?.field === "webBaseUrl" ? `${id}-error` : undefined}
          value={draft.webBaseUrl} onChange={(event) => { setDraft({ ...draft, webBaseUrl: event.target.value }); setError(null); }} />
      </label>
      <label className="grid gap-1.5 text-sm font-medium">SSH-vert (valgfritt)
        <input ref={sshRef} className={inputClass} placeholder="git.example.org:2222"
          aria-invalid={error?.field === "sshHost"} aria-describedby={error?.field === "sshHost" ? `${id}-error` : undefined}
          value={draft.sshHost ?? ""} onChange={(event) => { setDraft({ ...draft, sshHost: event.target.value }); setError(null); }} />
      </label>
      <label className="grid gap-1.5 text-sm font-medium">Visningsnavn (valgfritt)
        <input className={inputClass} value={draft.name ?? ""} onChange={(event) => setDraft({ ...draft, name: event.target.value })} />
      </label>
      {hostId === "gitea" && (
        <label className="grid gap-1.5 text-sm font-medium">Variant
          <select className={selectClass} value={draft.iconVariant ?? "gitea"}
            onChange={(event) => setDraft({ ...draft, iconVariant: event.target.value === "forgejo" ? "forgejo" : "gitea" })}>
            <option value="gitea">Gitea</option><option value="forgejo">Forgejo</option>
          </select>
        </label>
      )}
      {error && <p id={`${id}-error`} role="alert" className={`${errorClass} min-[900px]:col-span-2`}>{error.message}</p>}
      <div className="flex justify-end gap-2 min-[900px]:col-span-2">
        <button type="button" className={buttonClass} disabled={saving} onClick={onCancel}>Avbryt</button>
        <button type="submit" className={primaryButtonClass} disabled={saving || busy}>{saving ? "Lagrer…" : "Lagre instans"}</button>
      </div>
    </form>
  );
}

export default SettingsModal;
