import { useId, useState } from "react";
import type { FormEvent } from "react";
import { LoaderCircle, Plus, Trash2, WandSparkles } from "lucide-react";
import type { AgentStatus, Project, ProjectAction, UpdateProject } from "../../../shared/protocol.ts";
import {
  BrandBadge, ModalFrame, actionError, buttonClass, cardClass, dangerButtonClass, detailClass, errorClass, inputClass,
  outlineButtonClass, primaryButtonClass, selectClass,
} from "./SettingsModal.tsx";
import type { ActionResult, RenderAgentIcon } from "./SettingsModal.tsx";
import { api } from "../lib/api.ts";
import { detectProjectIcon, PROJECT_ICON_CHOICES } from "../lib/project-icon.ts";
import { SiteOrStackIcon } from "./BrandIcons.tsx";
import { ProjectIcon } from "./ProjectIcon.tsx";

export const NO_PROJECT_FALLBACK = "none";
const defaultColor = "#818cf8";
const colors = [
  ["Indigo", defaultColor], ["Blå", "#3b82f6"], ["Turkis", "#14b8a6"], ["Grønn", "#22c55e"],
  ["Gul", "#eab308"], ["Oransje", "#f97316"], ["Rosa", "#ec4899"], ["Lilla", "#a855f7"],
] as const;

export interface ProjectSettingsModalProps {
  open?: boolean;
  project: Project;
  agents: readonly AgentStatus[];
  appDefaultAgentId?: string;
  onClose: () => void;
  onUpdateProject: (patch: UpdateProject) => ActionResult;
  onDeleteProject: () => ActionResult;
  renderAgentIcon?: RenderAgentIcon;
}

export function ProjectSettingsModal({ open = true, ...props }: ProjectSettingsModalProps) {
  return (
    <ModalFrame open={open} title="Prosjektinnstillinger" onClose={props.onClose}>
      <ProjectSettingsForm key={props.project.id} {...props} />
    </ModalFrame>
  );
}

function ProjectSettingsForm({
  project, agents, appDefaultAgentId, onClose, onUpdateProject, onDeleteProject, renderAgentIcon,
}: Omit<ProjectSettingsModalProps, "open">) {
  const [color, setColor] = useState(project.color ?? null);
  const [icon, setIcon] = useState(project.icon ?? null);
  const [detecting, setDetecting] = useState(false);
  const [detected, setDetected] = useState<string | null | undefined>(undefined);
  const [permissionMode, setPermissionMode] = useState(project.permissionMode);
  const [defaultWorkspaceMode, setDefaultWorkspaceMode] = useState(project.defaultWorkspaceMode);
  const [defaultAgentId, setDefaultAgentId] = useState(project.defaultAgentId);
  const [defaultModelId, setDefaultModelId] = useState(project.defaultModelId);
  const [fallbackAgentId, setFallbackAgentId] = useState(project.fallbackAgentId);
  const [actions, setActions] = useState(project.actions);
  const [confirmation, setConfirmation] = useState<"archive" | "delete" | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const errorId = useId();
  const selectedAgent = agents.find(({ id }) => id === (defaultAgentId ?? appDefaultAgentId));
  const configured = agents.filter((agent) => agent.ready || agent.authenticated || agent.enabled);
  const defaultOptions = agents.filter((agent) => configured.includes(agent) || agent.id === defaultAgentId);
  const fallbackOptions = agents.filter((agent) => configured.includes(agent) || agent.id === fallbackAgentId);

  function editAction(id: string, patch: Partial<ProjectAction>) {
    setActions((current) => current.map((action) => action.id === id ? { ...action, ...patch } : action));
  }

  async function perform(action: () => ActionResult) {
    setSaving(true);
    setError("");
    try { await action(); onClose(); }
    catch (failure) { setError(actionError(failure)); }
    finally { setSaving(false); }
  }

  function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (actions.some(({ name, command }) => !name.trim() || !command.trim())) {
      setError("Skriv inn både navn og kommando for alle prosjekthandlingene.");
      return;
    }
    const savedActions = actions.map(({ id, name, command, shortcut }) => ({
      id, name: name.trim(), command: command.trim(),
      ...(shortcut?.trim() && { shortcut: shortcut.trim() }),
    }));
    void perform(() => onUpdateProject({
      color, icon, permissionMode, defaultWorkspaceMode, defaultAgentId, defaultModelId, fallbackAgentId, actions: savedActions,
    }));
  }

  return (
    <form onSubmit={save} className="grid gap-5 px-5 py-5 sm:px-6">
      <div className={`${cardClass} flex items-center gap-3 px-3 py-2.5`}>
        <span className="grid size-9 shrink-0 place-items-center rounded-md bg-raised">
          <ProjectIcon project={{ name: project.name, color, icon }} size={22} />
        </span>
        <div className="min-w-0">
          <p className="break-words text-sm font-semibold">{project.name}</p>
          <p className="break-all font-mono text-xs text-muted">{project.path}</p>
        </div>
      </div>
      <fieldset disabled={saving} className="grid min-w-0 gap-5">
        <fieldset className="grid min-w-0 gap-2">
          <legend className="mb-2 text-sm font-medium">Prosjektikon</legend>
          <div role="radiogroup" aria-label="Prosjektikon" className="t3-icon-grid">
            <button type="button" className="t3-icon-choice t3-icon-choice-auto" disabled={detecting}
              title="Velg ikon ut fra filene i prosjektet"
              onClick={async () => {
                setDetecting(true);
                try { const value = await detectProjectIcon(api, project.id); setDetected(value); setIcon(value); }
                catch { setDetected(null); }
                finally { setDetecting(false); }
              }}>
              {detecting ? <LoaderCircle size={14} aria-hidden="true" className="motion-safe:animate-spin" /> : <WandSparkles size={14} aria-hidden="true" />} Automatisk
            </button>
            <button type="button" role="radio" aria-checked={icon === null} className="t3-icon-choice" title="Monogram" aria-label="Monogram"
              onClick={() => setIcon(null)}>
              <ProjectIcon project={{ name: project.name, color, icon: null }} size={20} />
            </button>
            {PROJECT_ICON_CHOICES.map((name) => <button key={name} type="button" role="radio" aria-checked={icon === name} className="t3-icon-choice text-foreground"
              title={name} aria-label={name} onClick={() => setIcon(name)}>
              <SiteOrStackIcon name={name} size={20} />
            </button>)}
          </div>
          {detected !== undefined && <p role="status" className="text-xs text-muted">
            {detected ? `Fant ${detected} i prosjektet.` : "Fant ingen kjent stack – bruker monogram."}</p>}
        </fieldset>
        <fieldset className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-2">
          <legend className="mb-2 text-sm font-medium">Prosjektfarge</legend>
          {colors.map(([name, value]) => (
            <button type="button" key={value} title={name} aria-label={name} aria-pressed={color === value}
              onClick={() => setColor(value)}
              className={`size-6 rounded-full border-2 border-surface ${color === value ? "ring-2 ring-ring" : "ring-1 ring-border"}`}
              style={{ backgroundColor: value }} />
          ))}
          <label className="flex items-center gap-1.5 text-xs text-muted">Egendefinert
            <input className="h-7 w-9 rounded border border-border bg-background p-0.5" type="color"
              value={color && /^#[0-9a-f]{6}$/i.test(color) ? color : defaultColor}
              onChange={(event) => setColor(event.target.value)} />
          </label>
          <button type="button" className={buttonClass} onClick={() => setColor(null)} aria-pressed={color === null}>Standard</button>
        </fieldset>
        <div className="grid gap-4 sm:grid-cols-2">
          <label className="grid gap-1.5 text-sm font-medium">Standard tillatelser
            <select className={selectClass} value={permissionMode}
              onChange={(event) => setPermissionMode(event.target.value as Project["permissionMode"])}>
              <option value="ask">Spør</option><option value="auto">Auto</option><option value="full">Full</option>
            </select>
          </label>
          <label className="grid gap-1.5 text-sm font-medium">Standard arbeidsområde
            <select className={selectClass} value={defaultWorkspaceMode}
              onChange={(event) => setDefaultWorkspaceMode(event.target.value as Project["defaultWorkspaceMode"])}>
              <option value="local">Lokalt</option><option value="worktree">Nytt arbeidstre</option>
            </select>
          </label>
          <label className="grid gap-1.5 text-sm font-medium">
            Standardagent (ACP)
            <span className="flex min-w-0 items-center gap-1.5">
              {selectedAgent && <BrandBadge name={selectedAgent.name} accent={selectedAgent.accent}>
                {renderAgentIcon?.(selectedAgent.brand, 16)}
              </BrandBadge>}
              <select className={selectClass} value={defaultAgentId ?? ""} onChange={(event) => {
                const nextAgentId = event.target.value || null;
                const nextAgent = agents.find(({ id }) => id === (nextAgentId ?? appDefaultAgentId));
                setDefaultAgentId(nextAgentId);
                if (!nextAgent?.models.some(({ id }) => id === defaultModelId)) setDefaultModelId(null);
              }}>
                <option value="">Appens standard</option>
                {defaultAgentId && !defaultOptions.some(({ id }) => id === defaultAgentId) &&
                  <option value={defaultAgentId}>{defaultAgentId}</option>}
                {defaultOptions.map(({ id, name }) => <option key={id} value={id}>{name}</option>)}
              </select>
            </span>
          </label>
          <label className="grid gap-1.5 text-sm font-medium">Standardmodell
            <select className={selectClass} value={defaultModelId ?? ""}
              disabled={!selectedAgent?.models.length && !defaultModelId}
              onChange={(event) => setDefaultModelId(event.target.value || null)}>
              <option value="">Agentens standard</option>
              {defaultModelId && !selectedAgent?.models.some(({ id }) => id === defaultModelId) &&
                <option value={defaultModelId}>{defaultModelId}</option>}
              {selectedAgent?.models.map(({ id, name }) => <option key={id} value={id}>{name}</option>)}
            </select>
          </label>
          <label className="grid gap-1.5 text-sm font-medium">Reserveagent (fallback)
            <select className={selectClass} value={fallbackAgentId ?? ""} onChange={(event) => setFallbackAgentId(event.target.value || null)}>
              <option value="">Appens standard</option><option value={NO_PROJECT_FALLBACK}>Ingen</option>
              {fallbackAgentId && fallbackAgentId !== NO_PROJECT_FALLBACK &&
                !fallbackOptions.some(({ id }) => id === fallbackAgentId) && <option value={fallbackAgentId}>{fallbackAgentId}</option>}
              {fallbackOptions.map(({ id, name }) => <option key={id} value={id}>{name}</option>)}
            </select>
          </label>
        </div>

        <section aria-labelledby={`${errorId}-actions`} className="border-t border-border pt-4">
          <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
            <h3 id={`${errorId}-actions`} className="text-sm font-semibold">Prosjekthandlinger</h3>
            <button type="button" className={outlineButtonClass} onClick={() => {
              setActions((current) => [...current, { id: crypto.randomUUID(), name: "", command: "" }]);
            }}><Plus size={14} aria-hidden="true" /> Legg til handling</button>
          </div>
          {actions.length === 0 && <p className={detailClass}>Ingen kommandoer er lagt til.</p>}
          <div className="grid gap-2">
            {actions.map((action, index) => (
              <fieldset key={action.id} className={`${cardClass} grid grid-cols-[minmax(0,1fr)_auto] items-end gap-2 p-3 sm:grid-cols-[minmax(0,1fr)_minmax(0,2fr)_minmax(0,1fr)_auto]`}>
                <legend className="sr-only">Prosjekthandling {index + 1}</legend>
                <label className="col-span-2 grid gap-1 text-xs font-medium sm:col-span-1">Navn
                  <input className={inputClass} value={action.name} required
                    onChange={(event) => editAction(action.id, { name: event.target.value })} />
                </label>
                <label className="col-span-2 grid gap-1 text-xs font-medium sm:col-span-1">Kommando
                  <input className={`${inputClass} font-mono`} value={action.command} required spellCheck={false}
                    onChange={(event) => editAction(action.id, { command: event.target.value })} />
                </label>
                <label className="grid gap-1 text-xs font-medium">Snarvei (valgfritt)
                  <input className={inputClass} value={action.shortcut ?? ""} placeholder="Ctrl+Shift+R"
                    onChange={(event) => editAction(action.id, { shortcut: event.target.value })} />
                </label>
                <button type="button" className={buttonClass} aria-label={`Fjern ${action.name || `handling ${index + 1}`}`}
                  onClick={() => setActions((current) => current.filter(({ id }) => id !== action.id))}>
                  <Trash2 size={16} aria-hidden="true" />
                </button>
              </fieldset>
            ))}
          </div>
        </section>
      </fieldset>

      <div className="grid gap-3 border-t border-border pt-4">
        {confirmation && (
          <div className="grid gap-2 rounded-lg border border-border bg-raised p-3">
            <p className="text-sm font-medium" role="status">
              {confirmation === "delete" ? `Vil du slette prosjektet «${project.name}»?`
                : project.archived ? `Vil du gjenåpne prosjektet «${project.name}»?` : `Vil du arkivere prosjektet «${project.name}»?`}
            </p>
            <div className="flex flex-wrap gap-2">
              <button type="button" className={outlineButtonClass} disabled={saving} onClick={() => setConfirmation(null)}>Avbryt</button>
              <button type="button" className={confirmation === "delete" ? dangerButtonClass : primaryButtonClass}
                disabled={saving} onClick={() => void perform(confirmation === "delete"
                  ? onDeleteProject
                  : () => onUpdateProject({ archived: !project.archived }))}>
                {confirmation === "delete" ? "Bekreft sletting" : project.archived ? "Gjenåpne prosjekt" : "Bekreft arkivering"}
              </button>
            </div>
          </div>
        )}
        {error && <p role="alert" className={errorClass}>{error}</p>}
        <div className="flex flex-wrap justify-between gap-2">
          <div className="flex flex-wrap gap-1">
            <button type="button" className={buttonClass} disabled={saving || confirmation !== null}
              onClick={() => { setError(""); setConfirmation("archive"); }}>{project.archived ? "Gjenåpne" : "Arkiver"}</button>
            <button type="button" className={`${outlineButtonClass} border-[var(--danger)]/40 text-[var(--danger)]`} disabled={saving || confirmation !== null}
              onClick={() => { setError(""); setConfirmation("delete"); }}>Slett prosjekt</button>
          </div>
          <button type="submit" className={primaryButtonClass} disabled={saving || confirmation !== null}>{saving ? "Lagrer…" : "Lagre endringer"}</button>
        </div>
      </div>
    </form>
  );
}

export default ProjectSettingsModal;
