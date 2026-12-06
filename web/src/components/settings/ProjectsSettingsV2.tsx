/**
 * Innstillinger › Prosjekter, laget etter T3 Code: legg til/importer øverst, «Gjelder for»-velger, standardvalg for
 * alle prosjekter, handlinger, og en prosjektliste der hvert prosjekt åpnes i en full redigeringsvisning på stedet.
 *
 */
import { useEffect, useId, useMemo, useRef, useState } from "react";
import type { FormEvent, KeyboardEvent as ReactKeyboardEvent } from "react";
import {
  Archive, ArchiveRestore, ArrowLeft, ChevronRight, FolderOpen, Layers, LoaderCircle, Maximize2, Monitor, Pencil, Pin,
  PinOff, Plus, Search, Trash2, WandSparkles,
} from "lucide-react";
import type {
  AgentStatus, CreateProject, PermissionMode, Project, ProjectAction, Thread, UpdateProject, WorkspaceMode,
} from "../../../../shared/protocol.ts";
import { api } from "../../lib/api.ts";
import { bindingFor, COMMANDS, eventChord, keyLabel } from "../../lib/keybindings.ts";
import { detectProjectIcon } from "../../lib/project-icon.ts";
import type { ExtendedSettings, SettingsPatch } from "../../lib/settings-compat.ts";
import { ProjectIcon } from "../ProjectIcon.tsx";
import { ProjectIconDialog } from "../ProjectIconPicker.tsx";
import {
  BrandBadge, Disclosure, Highlight, PanelSegments, PanelSwitch, SettingRow, SettingsCard, actionError, buttonClass,
  dangerButtonClass, errorClass, inputClass, outlineButtonClass, primaryButtonClass, selectClass,
} from "../SettingsPrimitives.tsx";
import type { ActionResult, RenderAgentIcon } from "../SettingsPrimitives.tsx";

// #region projects-settings-pure
// Avhengighetsfri logikk. web/test/settings-projects-v2.test.ts transpilerer og kjører denne regionen direkte,
// så den kan bare bruke typer (som fjernes) og ingen importerte verdier.

/** Verdien i «Gjelder for»-velgeren som betyr alle prosjekter. */
export const ALL_PROJECTS = "all";
/** Samme verdi som prosjektdialogen bruker for «Ingen reserveagent». */
export const NO_FALLBACK_AGENT = "none";

export const PROJECT_PERMISSION_CHOICES = [
  ["ask", "Spør først"], ["auto", "Automatisk"], ["full", "Full tilgang"],
] as const satisfies readonly (readonly [PermissionMode, string])[];

export const DEFAULT_WORKSPACE_CHOICES = [
  ["local", "Gjeldende mappe"], ["worktree", "Nytt arbeidstre"],
] as const satisfies readonly (readonly [WorkspaceMode, string])[];

export const PROJECT_WORKSPACE_CHOICES = [
  ["local", "Lokal mappe"], ["worktree", "Arbeidstre"],
] as const satisfies readonly (readonly [WorkspaceMode, string])[];

/** Verdiene serveren godtar for `sidebarProjectSortOrder`. */
export const PROJECT_SORT_CHOICES = [
  ["updated_at", "Sist oppdatert"], ["created_at", "Sist opprettet"], ["manual", "Manuell rekkefølge"],
] as const;
export type ProjectSortOrder = typeof PROJECT_SORT_CHOICES[number][0];

export const PROJECT_COLOR_CHOICES = [
  ["Indigo", "#818cf8"], ["Blå", "#3b82f6"], ["Turkis", "#14b8a6"], ["Grønn", "#22c55e"],
  ["Gul", "#eab308"], ["Oransje", "#f97316"], ["Rosa", "#ec4899"], ["Lilla", "#a855f7"],
] as const;

export interface ProjectsSearchItem {
  id: string;
  /** Nøyaktig etikett på raden eller kortet, så søket kan markere den. */
  label: string;
  detail: string;
  keywords: string;
  /** "overview": på hovedsiden. "project": i redigeringsvisningen for ett prosjekt. */
  scope: "overview" | "project";
}

export const PROJECTS_SEARCH_ITEMS: readonly ProjectsSearchItem[] = [
  { id: "import", label: "Legg til eller importer prosjekter", scope: "overview",
    detail: "Legg til en lokal mappe som prosjekt.", keywords: "ny mappe importer legg til sti" },
  { id: "scope", label: "Gjelder for", scope: "overview",
    detail: "Velg om innstillingene gjelder alle prosjekter eller ett prosjekt.", keywords: "omfang filter alle prosjekter" },
  { id: "default-workspace", label: "Standard arbeidsområde", scope: "overview",
    detail: "Gjeldende mappe eller nytt arbeidstre for nye tråder.", keywords: "arbeidstre worktree mappe lokal" },
  { id: "default-permissions", label: "Standard tillatelser", scope: "overview",
    detail: "Tillatelsesnivå for nye prosjekter, og bruk det på alle.", keywords: "tilgang spør først full automatisk" },
  { id: "sidebar-sort", label: "Sortering av prosjekter i sidepanelet", scope: "overview",
    detail: "Rekkefølgen prosjektene vises i.", keywords: "sorter rekkefølge sist oppdatert opprettet manuell" },
  { id: "sidebar-group", label: "Grupper sidepanelet etter prosjekt", scope: "overview",
    detail: "Vis tråder under prosjektene sine.", keywords: "innboks gruppering sidepanel" },
  { id: "auto-icons", label: "Gjenkjenn prosjektikoner automatisk", scope: "overview",
    detail: "Velg stack-ikon ut fra filene i prosjektet.", keywords: "ikon stack react rust automatisk" },
  { id: "actions", label: "Handlinger", scope: "overview",
    detail: "Kommandoer som kjøres i prosjektets mappe eller arbeidstre.", keywords: "skript kommando snarvei hurtigtast actions" },
  { id: "project-list", label: "Prosjektliste", scope: "overview",
    detail: "Velg et prosjekt for å redigere det.", keywords: "prosjekter aktive arkiverte" },
  { id: "project-name", label: "Prosjektnavn", scope: "project", detail: "Navnet i sidepanelet.", keywords: "navn gi nytt navn" },
  { id: "project-icon", label: "Prosjektikon", scope: "project", detail: "Stack-ikon, Lucide-ikon, emoji eller monogram.", keywords: "ikon logo monogram emoji lucide" },
  { id: "project-color", label: "Prosjektfarge", scope: "project", detail: "Farge på monogrammet.", keywords: "farge" },
  { id: "project-permissions", label: "Tillatelser", scope: "project", detail: "Tillatelsesnivå for nye tråder.", keywords: "tilgang" },
  { id: "project-workspace", label: "Arbeidsområde", scope: "project", detail: "Lokal mappe eller arbeidstre.", keywords: "worktree" },
  { id: "project-agent", label: "Standardagent", scope: "project", detail: "Agenten nye tråder starter med.", keywords: "acp agent" },
  { id: "project-model", label: "Standardmodell", scope: "project", detail: "Modellen nye tråder starter med.", keywords: "modell" },
  { id: "project-fallback", label: "Reserveagent", scope: "project", detail: "Brukes når standardagenten feiler.", keywords: "fallback" },
  { id: "project-state", label: "Fest, arkiver eller slett", scope: "project", detail: "Fest, arkiver, gjenåpne eller slett prosjektet.", keywords: "arkiv gjenopprett slett fest" },
];

/** Etikettene alene, klare for `SETTINGS_SECTIONS[...].settings`. */
export const PROJECTS_SEARCH_LABELS: readonly string[] = PROJECTS_SEARCH_ITEMS.map(({ label }) => label);

const collator = new Intl.Collator("nb-NO", { sensitivity: "base", numeric: true });

/** Aktive prosjekter (festede først) og arkiverte, hver gruppe alfabetisk. */
export function orderProjects(projects: readonly Project[]) {
  const byName = (a: Project, b: Project) => collator.compare(a.name, b.name) || collator.compare(a.path, b.path);
  const active = projects.filter(({ archived }) => !archived)
    .sort((a, b) => Number(b.pinned) - Number(a.pinned) || byName(a, b));
  const archived = projects.filter(({ archived }) => archived).sort(byName);
  return { active, archived };
}

/** Antall aktive (ikke-arkiverte) tråder per prosjekt. */
export function countActiveThreads(threads: readonly Pick<Thread, "projectId" | "archived">[]) {
  const counts = new Map<string, number>();
  for (const { projectId, archived } of threads) if (!archived) counts.set(projectId, (counts.get(projectId) ?? 0) + 1);
  return counts;
}

export function threadCountLabel(count: number) {
  return count === 1 ? "1 aktiv tråd" : `${count} aktive tråder`;
}

/** Felles verdi, eller undefined når listen er tom eller verdiene er ulike. */
export function commonValue<T, V>(items: readonly T[], pick: (item: T) => V): V | undefined {
  if (!items.length) return undefined;
  const first = pick(items[0]);
  return items.every((item) => Object.is(pick(item), first)) ? first : undefined;
}

export function matchesProject(project: Pick<Project, "name" | "path">, query: string) {
  const terms = query.normalize("NFKC").toLocaleLowerCase("nb-NO").trim().split(/\s+/).filter(Boolean);
  const haystack = `${project.name} ${project.path}`.normalize("NFKC").toLocaleLowerCase("nb-NO");
  return terms.every((term) => haystack.includes(term));
}

/** Feilmelding for en prosjektsti, eller null når den ser ut som en absolutt sti. */
export function validateProjectPath(path: string): string | null {
  const value = path.trim();
  if (!value) return "Oppgi en sti til prosjektmappen.";
  if (value.includes("\0")) return "Stien inneholder et ugyldig tegn.";
  if (!/^(?:\/|~(?:\/|$)|[A-Za-z]:[\\/]|\\\\)/.test(value)) return "Bruk en fullstendig sti, for eksempel /home/deg/prosjekt.";
  return null;
}

/** Mappenavnet sist i stien, brukt som forslag til prosjektnavn. */
export function projectNameFromPath(path: string) {
  const parts = path.trim().replace(/[\\/]+$/, "").split(/[\\/]/).filter(Boolean);
  const last = parts.at(-1) ?? "";
  return last === "~" ? "" : last;
}

export interface ActionDraft { name: string; command: string; shortcut?: string }
export type ActionValue = Pick<ProjectAction, "name" | "command"> & { shortcut?: string };

/** Navn+kommando identifiserer en handling på tvers av prosjekter, der ID-ene er ulike. */
export function actionKey(action: Pick<ProjectAction, "name" | "command">) {
  return `${action.name.trim()}\n${action.command.trim()}`;
}

export function validateActionDraft(draft: ActionDraft, existing: readonly Pick<ProjectAction, "id" | "name">[], ignoreId?: string):
  | { ok: true; value: ActionValue }
  | { ok: false; field: "name" | "command"; error: string } {
  const name = draft.name.trim();
  const command = draft.command.trim();
  const shortcut = draft.shortcut?.trim();
  if (!name) return { ok: false, field: "name", error: "Gi handlingen et navn." };
  if (name.length > 80) return { ok: false, field: "name", error: "Navnet kan ha høyst 80 tegn." };
  if (!command) return { ok: false, field: "command", error: "Skriv inn kommandoen som skal kjøres." };
  if (command.length > 4_000) return { ok: false, field: "command", error: "Kommandoen kan ha høyst 4000 tegn." };
  if (name.includes("\0") || command.includes("\0")) return { ok: false, field: "command", error: "Fjern ugyldige tegn." };
  if (existing.some(({ id, name: other }) => id !== ignoreId && collator.compare(other.trim(), name) === 0)) {
    return { ok: false, field: "name", error: `Det finnes allerede en handling som heter «${name}».` };
  }
  return { ok: true, value: { name, command, ...(shortcut && { shortcut }) } };
}

/** Handlinger som finnes i alle aktive prosjekter (sammenlignet på navn og kommando), i rekkefølgen til det første. */
export function sharedActions(projects: readonly Pick<Project, "archived" | "actions">[]): ProjectAction[] {
  const active = projects.filter(({ archived }) => !archived);
  if (!active.length) return [];
  const [first, ...rest] = active;
  return first.actions.filter((action) =>
    rest.every((project) => project.actions.some((other) => actionKey(other) === actionKey(action))));
}

export interface ActionsPatch { id: string; actions: ProjectAction[] }

/** Legger handlingen til i hvert aktive prosjekt som ikke har den fra før. */
export function addActionPatches(projects: readonly Project[], value: ActionValue, makeId: () => string): ActionsPatch[] {
  return projects.filter(({ archived, actions }) => !archived && !actions.some((action) => actionKey(action) === actionKey(value)))
    .map(({ id, actions }) => ({ id, actions: [...actions, { id: makeId(), ...value }] }));
}

/** Endrer handlingen med denne nøkkelen i alle aktive prosjekter som har den. */
export function editActionPatches(projects: readonly Project[], key: string, value: ActionValue): ActionsPatch[] {
  return projects.filter(({ archived, actions }) => !archived && actions.some((action) => actionKey(action) === key))
    .map(({ id, actions }) => ({
      id,
      actions: actions.map((action) => {
        if (actionKey(action) !== key) return action;
        const next: ProjectAction = { id: action.id, name: value.name, command: value.command };
        if (value.shortcut) next.shortcut = value.shortcut;
        return next;
      }),
    }));
}

/** Fjerner handlingen med denne nøkkelen fra alle aktive prosjekter som har den. */
export function removeActionPatches(projects: readonly Project[], key: string): ActionsPatch[] {
  return projects.filter(({ archived, actions }) => !archived && actions.some((action) => actionKey(action) === key))
    .map(({ id, actions }) => ({ id, actions: actions.filter((action) => actionKey(action) !== key) }));
}

/** Gjør en vist snarvei («Ctrl+Shift+R», «⌘+K») om til akkordformen i keybindings.ts («Mod+Shift+R»). */
export function shortcutChord(label: string) {
  return label.trim().replace(/^(?:Ctrl|Control|⌘|Cmd|Meta)(?=\+)/i, "Mod");
}
// #endregion projects-settings-pure

/* ------------------------------------------------------------------------------------------------
 * Komponenten
 * ---------------------------------------------------------------------------------------------- */

export interface ProjectsSettingsV2Props {
  /** Prosjektene fra appens lager. Utelatt: siden henter dem selv med api.listProjects(). */
  projects?: readonly Project[];
  threads?: readonly Thread[];
  agents?: readonly AgentStatus[];
  settings: Partial<ExtendedSettings>;
  /** Lagrer app-innstillinger (defaultPermissionMode, sidebarGroupByProject, sidebarProjectSortOrder, labs). */
  save: (patch: SettingsPatch) => ActionResult;
  busy?: boolean;
  /** Navnet på maskinen prosjektene ligger på. */
  machineLabel?: string;
  /** Legger til et prosjekt. Utelatt: api.createProject(). Returner gjerne det nye prosjektet. */
  onAddProject?: (input: CreateProject) => ActionResult;
  /** Utelatt: api.updateProject(). Returner gjerne det oppdaterte prosjektet. */
  onUpdateProject?: (id: string, patch: UpdateProject) => ActionResult;
  /** Utelatt: slett-knappen vises ikke. */
  onDeleteProject?: (id: string) => ActionResult;
  /** Åpner den eksisterende prosjektdialogen. Utelatt: knappen vises ikke. */
  onOpenProjectSettings?: (id: string) => void;
  /** Meldes også ut av siden, i tillegg til feltet øverst. */
  reportError?: (message: string) => void;
  renderAgentIcon?: RenderAgentIcon;
  /** Åpner redigeringsvisningen for dette prosjektet. */
  initialProjectId?: string;
}

function isProject(value: unknown, id?: string): value is Project {
  return !!value && typeof value === "object" && typeof (value as Project).id === "string" &&
    typeof (value as Project).path === "string" && (id === undefined || (value as Project).id === id);
}

const newId = () => globalThis.crypto?.randomUUID?.() ?? `action-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;

export function ProjectsSettingsV2({
  projects: given, threads = [], agents = [], settings, save, busy = false, machineLabel = "Denne maskinen",
  onAddProject, onUpdateProject, onDeleteProject, onOpenProjectSettings, reportError, renderAgentIcon, initialProjectId,
}: ProjectsSettingsV2Props) {
  const [fetched, setFetched] = useState<Project[] | null>(null);
  const [overrides, setOverrides] = useState<Record<string, Project>>({});
  const [added, setAdded] = useState<Project[]>([]);
  const [removed, setRemoved] = useState<ReadonlySet<string>>(new Set());
  const [scope, setScope] = useState<string>(initialProjectId ?? ALL_PROJECTS);
  const [pending, setPending] = useState<string | null>(null);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const scopeId = useId();

  useEffect(() => {
    if (given) return;
    let live = true;
    void api.listProjects().then(
      (items) => { if (live) setFetched(items); },
      (failure: unknown) => { if (live) fail(failure); },
    );
    return () => { live = false; };
  }, [given]);

  // Ferske data fra lageret vinner over lokale overstyringer.
  useEffect(() => { setOverrides({}); setAdded([]); setRemoved(new Set()); }, [given]);

  const base = given ?? fetched;
  const projects = useMemo(() => {
    if (!base) return null;
    const known = new Set(base.map(({ id }) => id));
    return [...base, ...added.filter(({ id }) => !known.has(id))]
      .filter(({ id }) => !removed.has(id))
      .map((project) => overrides[project.id] ?? project);
  }, [base, added, overrides, removed]);
  const { active, archived } = useMemo(() => orderProjects(projects ?? []), [projects]);
  const counts = useMemo(() => countActiveThreads(threads), [threads]);
  const selected = scope === ALL_PROJECTS ? undefined : projects?.find(({ id }) => id === scope);
  const appPermission: PermissionMode = settings.defaultPermissionMode ?? "ask";
  const appWorkspace: WorkspaceMode = settings.defaultProjectWorkspaceMode ?? "local";
  const autoIcons = settings.autoDetectProjectIcons ?? true;
  const working = busy || pending !== null;

  useEffect(() => {
    if (projects && scope !== ALL_PROJECTS && !projects.some(({ id }) => id === scope)) setScope(ALL_PROJECTS);
  }, [projects, scope]);

  function fail(failure: unknown) {
    const message = actionError(failure);
    setError(message);
    reportError?.(message);
  }

  /** Kjører én lagring om gangen og viser resultatet øverst. true når den lyktes. */
  async function run(key: string, task: () => Promise<unknown>, success?: string): Promise<boolean> {
    setPending(key);
    setError("");
    setNotice("");
    try { await task(); if (success) setNotice(success); return true; }
    catch (failure) { fail(failure); return false; }
    finally { setPending(null); }
  }

  async function update(id: string, patch: UpdateProject) {
    const current = projects?.find((project) => project.id === id);
    const result = await (onUpdateProject ? onUpdateProject(id, patch) : api.updateProject(id, patch));
    const next = isProject(result, id) ? result : current && { ...current, ...patch };
    if (next) setOverrides((all) => ({ ...all, [id]: next }));
    if (!given && next) setFetched((list) => list?.map((project) => project.id === id ? next : project) ?? list);
  }

  async function updateMany(patches: readonly { id: string; patch: UpdateProject }[]) {
    // Én om gangen, så en feil midt i stopper resten og ikke etterlater halve parallelle skriv.
    for (const { id, patch } of patches) await update(id, patch);
  }

  async function addProject(input: CreateProject) {
    const result = await (onAddProject ? onAddProject(input) : api.createProject(input));
    if (!isProject(result)) return undefined;
    setAdded((list) => [...list.filter(({ id }) => id !== result.id), result]);
    if (!given) setFetched((list) => list && [...list.filter(({ id }) => id !== result.id), result]);
    if (autoIcons && !result.icon) {
      try {
        const icon = await detectProjectIcon(api, result.id);
        if (icon) await update(result.id, { icon });
      } catch { /* Ikonet er bare pynt; prosjektet er lagt til. */ }
    }
    return result;
  }

  async function removeProject(id: string) {
    await onDeleteProject?.(id);
    setRemoved((set) => new Set(set).add(id));
    if (!given) setFetched((list) => list?.filter((project) => project.id !== id) ?? list);
    setScope(ALL_PROJECTS);
  }

  const scopeBar = (
    <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1.5 px-1 text-sm text-muted" data-setting="Gjelder for">
      <label htmlFor={scopeId}><Highlight text="Gjelder for" /></label>
      <select id={scopeId} className={`${selectClass} t3-compact-select font-medium text-foreground`} value={selected ? selected.id : ALL_PROJECTS}
        disabled={!projects} onChange={(event) => { setError(""); setNotice(""); setScope(event.target.value); }}>
        <option value={ALL_PROJECTS}>Alle prosjekter</option>
        {active.length > 0 && <optgroup label="Aktive">{active.map(({ id, name }) => <option key={id} value={id}>{name}</option>)}</optgroup>}
        {archived.length > 0 && <optgroup label="Arkiverte">{archived.map(({ id, name }) => <option key={id} value={id}>{name}</option>)}</optgroup>}
      </select>
      <span>på</span>
      <span className="inline-flex min-w-0 items-center gap-1.5 rounded-md border border-border px-2 py-1 font-medium text-foreground">
        <Monitor size={13} aria-hidden="true" /><span className="t3-truncate">{machineLabel}</span>
      </span>
    </div>
  );

  const status = (
    <>
      {error && <p role="alert" className={errorClass}>{error}</p>}
      {notice && <p role="status" className="px-1 text-sm text-muted">{notice}</p>}
    </>
  );

  if (selected) {
    return (
      <div className="t3-settings-stack" data-projects-settings="v2">
        <nav aria-label="Brødsmuler" className="flex min-w-0 items-center gap-1 text-sm">
          <button type="button" className={`${buttonClass} text-muted`} onClick={() => { setError(""); setNotice(""); setScope(ALL_PROJECTS); }}>
            <ArrowLeft size={15} aria-hidden="true" /> Alle prosjekter
          </button>
          <ChevronRight size={14} aria-hidden="true" className="shrink-0 text-muted" />
          <span aria-current="page" className="t3-truncate font-medium">{selected.name}</span>
        </nav>
        {scopeBar}
        {status}
        <ProjectDetail key={selected.id} project={selected} agents={agents} appDefaultAgentId={settings.defaultAgentId}
          threadCount={threads.filter(thread => thread.projectId === selected.id).length} disabled={working} pending={pending} renderAgentIcon={renderAgentIcon}
          run={run} update={(patch) => update(selected.id, patch)} keybindings={settings.keybindings}
          onOpenFull={onOpenProjectSettings && (() => onOpenProjectSettings(selected.id))}
          onDelete={onDeleteProject && (() => removeProject(selected.id))} />
      </div>
    );
  }

  const differingPermission = active.filter(({ permissionMode }) => permissionMode !== appPermission);
  const differingWorkspace = active.filter(({ defaultWorkspaceMode }) => defaultWorkspaceMode !== appWorkspace);
  const shared = sharedActions(projects ?? []);
  const withoutIcon = active.filter(({ icon }) => !icon);

  return (
    <div className="t3-settings-stack" data-projects-settings="v2">
      <AddProjectCard machineLabel={machineLabel} disabled={working} adding={pending === "add"} startOpen={projects?.length === 0}
        defaults={{ permissionMode: appPermission, defaultWorkspaceMode: appWorkspace }}
        onAdd={async (input) => {
          let created: Project | undefined;
          const ok = await run("add", async () => { created = await addProject(input); },
            `«${input.name || projectNameFromPath(input.path)}» er lagt til.`);
          if (created) setScope(created.id);
          return ok;
        }} />

      {scopeBar}
      {status}

      <SettingsCard title="Standardinnstillinger for prosjekter">
        <SettingRow label="Standard arbeidsområde"
          detail={differingWorkspace.length
            ? `Gjelder nye prosjekter. ${differingWorkspace.length} aktive prosjekter bruker et annet valg.`
            : "Gjelder nye prosjekter."}>
          <PanelSegments label="Standard arbeidsområde" options={DEFAULT_WORKSPACE_CHOICES} value={appWorkspace} disabled={working}
            onChange={(mode) => void run("workspace", async () => { await save({ defaultProjectWorkspaceMode: mode }); })} />
          <button type="button" className={outlineButtonClass} disabled={working || !differingWorkspace.length}
            onClick={() => void run("workspace-all", () => updateMany(differingWorkspace.map(({ id }) => ({ id, patch: { defaultWorkspaceMode: appWorkspace } }))))}>
            Bruk på alle
          </button>
        </SettingRow>
        <SettingRow label="Standard tillatelser"
          detail={`Appstandarden er «${PROJECT_PERMISSION_CHOICES.find(([id]) => id === appPermission)?.[1]}». ${differingPermission.length
            ? `${differingPermission.length} aktive prosjekter bruker et annet nivå.` : active.length ? "Alle aktive prosjekter følger den." : "Nye prosjekter følger den."}`}>
          <select aria-label="Standard tillatelser" className={`${selectClass} t3-compact-select`} value={appPermission} disabled={working}
            onChange={(event) => void run("permission", async () => { await save({ defaultPermissionMode: event.target.value as PermissionMode }); })}>
            {PROJECT_PERMISSION_CHOICES.map(([id, label]) => <option key={id} value={id}>{label}</option>)}
          </select>
          <button type="button" className={outlineButtonClass} disabled={working || !differingPermission.length}
            title="Bruk appstandard på alle prosjekter"
            onClick={() => void run("permission-all", () => updateMany(differingPermission.map(({ id }) => ({ id, patch: { permissionMode: appPermission } }))),
              `${differingPermission.length} ${differingPermission.length === 1 ? "prosjekt" : "prosjekter"} bruker nå appstandarden.`)}>
            {pending === "permission-all" ? "Oppdaterer…" : "Bruk på alle"}
          </button>
        </SettingRow>
        <SettingRow label="Sortering av prosjekter i sidepanelet">
          <select aria-label="Sortering av prosjekter i sidepanelet" className={`${selectClass} t3-compact-select`} disabled={working}
            value={settings.sidebarProjectSortOrder ?? "updated_at"}
            onChange={(event) => void run("sort", async () => { await save({ sidebarProjectSortOrder: event.target.value as ProjectSortOrder }); })}>
            {PROJECT_SORT_CHOICES.map(([id, label]) => <option key={id} value={id}>{label}</option>)}
          </select>
        </SettingRow>
        <SettingRow label="Sortering av tråder i sidepanelet" detail="Festede tråder ligger alltid øverst.">
          <select aria-label="Sortering av tråder i sidepanelet" className={`${selectClass} t3-compact-select`} disabled={working}
            value={settings.sidebarThreadSortOrder ?? "updated_at"}
            onChange={(event) => void run("thread-sort", async () => { await save({ sidebarThreadSortOrder: event.target.value as "updated_at" | "created_at" }); })}>
            <option value="updated_at">Sist oppdatert</option>
            <option value="created_at">Sist opprettet</option>
          </select>
        </SettingRow>
        <SettingRow label="Grupper sidepanelet etter prosjekt" detail="Av: én rolig innboks i tidsrekkefølge. På: tråder under prosjektene sine.">
          <PanelSwitch label="Grupper sidepanelet etter prosjekt" checked={settings.sidebarGroupByProject ?? false} disabled={working}
            onChange={(value) => void run("group", async () => { await save({ sidebarGroupByProject: value }); })} />
        </SettingRow>
        <SettingRow label="Gjenkjenn prosjektikoner automatisk"
          detail="Velger et stack-ikon (React, Rust, Python …) ut fra filene når du legger til et prosjekt.">
          {withoutIcon.length > 0 && (
            <button type="button" className={buttonClass} disabled={working}
              title={`Finn ikon for ${withoutIcon.length} prosjekter uten ikon`}
              onClick={() => void run("detect-all", async () => {
                let found = 0;
                for (const project of withoutIcon) {
                  const icon = await detectProjectIcon(api, project.id).catch(() => null);
                  if (icon) { await update(project.id, { icon }); found++; }
                }
                setNotice(found ? `Fant ikon for ${found} av ${withoutIcon.length} prosjekter.` : "Fant ingen kjente stacker.");
              })}>
              {pending === "detect-all" ? <LoaderCircle size={14} aria-hidden="true" className="motion-safe:animate-spin" />
                : <WandSparkles size={14} aria-hidden="true" />} Kjør nå
            </button>
          )}
          <PanelSwitch label="Gjenkjenn prosjektikoner automatisk" checked={autoIcons} disabled={working}
            onChange={(value) => void run("icons", async () => { await save({ autoDetectProjectIcons: value }); })} />
        </SettingRow>
      </SettingsCard>

      <ActionsEditor layered actions={shared} disabled={working || !active.length} keybindings={settings.keybindings}
        detail={active.length
          ? "Kommandoer som kjøres i prosjektets mappe eller arbeidstre, med valgfrie snarveier. Her vises handlinger alle aktive prosjekter har; nye legges til i hvert av dem."
          : "Kommandoer som kjøres i prosjektets mappe eller arbeidstre, med valgfrie snarveier. Legg til et prosjekt først."}
        emptyText={active.length > 1 ? "Ingen handlinger er felles for alle prosjektene." : "Ingen handlinger er satt opp."}
        onAdd={(value) => run("action", () => updateMany(addActionPatches(active, value, newId).map(({ id, actions }) => ({ id, patch: { actions } }))),
          `«${value.name}» er lagt til i ${active.length === 1 ? "prosjektet" : `${active.length} prosjekter`}.`)}
        onEdit={(action, value) => run("action", () => updateMany(editActionPatches(active, actionKey(action), value).map(({ id, actions }) => ({ id, patch: { actions } }))))}
        onRemove={(action) => run("action", () => updateMany(removeActionPatches(active, actionKey(action)).map(({ id, actions }) => ({ id, patch: { actions } }))),
          `«${action.name}» er fjernet.`)} />

      <ProjectList projects={projects} active={active} archived={archived} counts={counts}
        onSelect={(id) => { setError(""); setNotice(""); setScope(id); }} />
    </div>
  );
}

/* ------------------------------------------------------------------------------------------------
 * Legg til eller importer
 * ---------------------------------------------------------------------------------------------- */

function AddProjectCard({ machineLabel, disabled, adding, startOpen, defaults, onAdd }: {
  machineLabel: string;
  disabled: boolean;
  adding: boolean;
  startOpen: boolean;
  defaults: Pick<Project, "permissionMode" | "defaultWorkspaceMode">;
  /** true: prosjektet ble lagt til. */
  onAdd: (input: CreateProject) => Promise<boolean>;
}) {
  const [open, setOpen] = useState(startOpen);
  const [path, setPath] = useState("");
  const [name, setName] = useState("");
  const [error, setError] = useState("");
  const id = useId();
  const bridge = typeof window === "undefined" ? undefined : window.agenticDesktopBridge;
  const suggested = projectNameFromPath(path);

  async function submit(event: FormEvent) {
    event.preventDefault();
    const problem = validateProjectPath(path);
    if (problem) { setError(problem); return; }
    setError("");
    const closed = await onAdd({ path: path.trim(), ...(name.trim() && { name: name.trim() }), ...defaults });
    if (closed) { setPath(""); setName(""); setOpen(false); }
  }

  return (
    <SettingsCard>
      <SettingRow label="Legg til eller importer prosjekter"
        detail={<span className="inline-flex items-center gap-1.5"><Monitor size={12} aria-hidden="true" />{machineLabel}</span>}>
        {!open && (
          <button type="button" className={outlineButtonClass} disabled={disabled} onClick={() => setOpen(true)}>
            <Plus size={14} aria-hidden="true" /> Legg til prosjekt
          </button>
        )}
      </SettingRow>
      {open && (
        <form onSubmit={(event) => void submit(event)} aria-label="Legg til prosjekt" className="grid gap-3 border-t border-border pt-3"
          data-escape-scope={startOpen ? undefined : ""}
          onKeyDown={(event) => { if (event.key === "Escape" && !startOpen) { event.preventDefault(); event.stopPropagation(); setOpen(false); } }}>
          <div className="grid gap-3 sm:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
            <label className="grid gap-1.5 text-xs font-medium" htmlFor={`${id}-path`}>Lokal prosjektmappe
              <span className="flex min-w-0 gap-1.5">
                <input id={`${id}-path`} className={`${inputClass} font-mono`} value={path} autoFocus={!startOpen} required
                  autoComplete="off" spellCheck={false} placeholder="/home/deg/prosjekt" aria-invalid={!!error || undefined}
                  aria-describedby={error ? `${id}-error` : undefined}
                  onChange={(event) => { setPath(event.target.value); setError(""); }} />
                {bridge && (
                  <button type="button" className={outlineButtonClass} disabled={disabled} title="Velg mappe"
                    onClick={async () => {
                      try { const picked = await bridge.pickFolder(); if (picked) { setPath(picked); setError(""); } }
                      catch (failure) { setError(actionError(failure)); }
                    }}>
                    <FolderOpen size={15} aria-hidden="true" /><span className="sr-only sm:not-sr-only">Velg mappe…</span>
                  </button>
                )}
              </span>
            </label>
            <label className="grid gap-1.5 text-xs font-medium">Navn (valgfritt)
              <input className={inputClass} value={name} placeholder={suggested || "Mappenavnet"} autoComplete="off"
                onChange={(event) => setName(event.target.value)} />
            </label>
          </div>
          {error && <p id={`${id}-error`} role="alert" className={errorClass}>{error}</p>}
          <p className="text-xs text-muted">
            Nye prosjekter får standard tillatelser og arbeidsområde fra innstillingene under. Trådene i mappen hentes inn automatisk.
          </p>
          <div className="flex flex-wrap justify-end gap-2">
            {!startOpen && <button type="button" className={buttonClass} disabled={disabled} onClick={() => { setOpen(false); setError(""); }}>Avbryt</button>}
            <button type="submit" className={primaryButtonClass} disabled={disabled || !path.trim()}>
              {adding ? "Legger til…" : <><Plus size={14} aria-hidden="true" /> Legg til prosjekt</>}
            </button>
          </div>
        </form>
      )}
    </SettingsCard>
  );
}

/* ------------------------------------------------------------------------------------------------
 * Prosjektliste
 * ---------------------------------------------------------------------------------------------- */

function ProjectList({ projects, active, archived, counts, onSelect }: {
  projects: readonly Project[] | null;
  active: readonly Project[];
  archived: readonly Project[];
  counts: ReadonlyMap<string, number>;
  onSelect: (id: string) => void;
}) {
  const [query, setQuery] = useState("");
  const [showArchived, setShowArchived] = useState(false);
  const id = useId();
  const visible = active.filter((project) => matchesProject(project, query));
  const visibleArchived = archived.filter((project) => matchesProject(project, query));

  const row = (project: Project) => {
    const count = counts.get(project.id) ?? 0;
    return (
      <li key={project.id}>
        <button type="button" onClick={() => onSelect(project.id)} data-archived={project.archived || undefined}
          aria-label={`${project.name}, ${project.path}, ${threadCountLabel(count)}${project.archived ? ", arkivert" : ""}. Rediger prosjektet`}
          className="group flex w-full min-w-0 items-center gap-3 rounded-md px-2.5 py-2.5 text-left hover:bg-raised focus-visible:bg-raised data-[archived]:opacity-70">
          <span className="grid size-8 shrink-0 place-items-center rounded-md bg-raised group-hover:bg-background">
            <ProjectIcon project={project} size={18} />
          </span>
          <span className="grid min-w-0 flex-1 gap-0.5">
            <span className="flex min-w-0 items-center gap-1.5 text-sm font-medium">
              <span className="t3-truncate"><Highlight text={project.name} /></span>
              {project.pinned && <Pin size={12} aria-hidden="true" className="shrink-0 text-muted" />}
              {project.archived && <span className="t3-tag">Arkivert</span>}
            </span>
            <span className="t3-truncate font-mono text-xs text-muted" title={project.path}>{project.path}</span>
          </span>
          <span className="hidden shrink-0 text-xs text-muted tabular-nums sm:inline">{threadCountLabel(count)}</span>
          <ChevronRight size={16} aria-hidden="true" className="shrink-0 text-muted group-hover:text-foreground" />
        </button>
      </li>
    );
  };

  return (
    <SettingsCard title="Prosjektliste" actions={projects && <span className="t3-muted">{active.length} aktive · {archived.length} arkiverte</span>}>
      <p className="t3-muted">Velg et prosjekt for å redigere navn, ikon, arbeidsområder og handlinger.</p>
      {projects && projects.length > 6 && (
        <label className="relative block">
          <span className="sr-only">Filtrer prosjekter</span>
          <Search size={14} aria-hidden="true" className="pointer-events-none absolute top-1/2 left-2.5 -translate-y-1/2 text-muted" />
          <input type="search" className={`${inputClass} pl-8`} placeholder="Filtrer på navn eller sti" value={query}
            onChange={(event) => setQuery(event.target.value)} />
        </label>
      )}
      {projects === null ? <p className="t3-muted" role="status">Henter prosjekter…</p>
        : projects.length === 0 ? (
          <div className="grid justify-items-start gap-1 rounded-md border border-dashed border-border px-3 py-4">
            <p className="text-sm font-medium">Ingen prosjekter ennå</p>
            <p className="t3-muted">Legg til en mappe over. Standardinnstillingene og handlingene gjelder også prosjekter du legger til senere.</p>
          </div>
        ) : (
          <>
            {visible.length > 0 && <ul aria-label="Aktive prosjekter" className="grid divide-y divide-border">{visible.map(row)}</ul>}
            {query && !visible.length && !visibleArchived.length && <p className="t3-muted" role="status">Ingen prosjekter passer «{query}».</p>}
            {archived.length > 0 && (
              <>
                <Disclosure open={showArchived || !!query} controls={`${id}-archived`} onToggle={() => setShowArchived((value) => !value)}
                  label={`Arkiverte prosjekter (${archived.length})`} />
                {(showArchived || !!query) && visibleArchived.length > 0 && (
                  <ul id={`${id}-archived`} aria-label="Arkiverte prosjekter" className="grid divide-y divide-border">{visibleArchived.map(row)}</ul>
                )}
              </>
            )}
          </>
        )}
    </SettingsCard>
  );
}

/* ------------------------------------------------------------------------------------------------
 * Ett prosjekt
 * ---------------------------------------------------------------------------------------------- */

function ProjectDetail({
  project, agents, appDefaultAgentId, threadCount, disabled, pending, renderAgentIcon, run, update, onOpenFull, onDelete, keybindings,
}: {
  project: Project;
  agents: readonly AgentStatus[];
  appDefaultAgentId?: string;
  threadCount: number;
  disabled: boolean;
  pending: string | null;
  renderAgentIcon?: RenderAgentIcon;
  run: (key: string, task: () => Promise<unknown>, success?: string) => Promise<boolean>;
  update: (patch: UpdateProject) => Promise<void>;
  onOpenFull?: () => void;
  onDelete?: () => Promise<unknown>;
  keybindings?: Record<string, string>;
}) {
  const [name, setName] = useState(project.name);
  const [detected, setDetected] = useState<string | null | undefined>(undefined);
  const [picking, setPicking] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [customColor, setCustomColor] = useState(project.color && /^#[0-9a-f]{6}$/i.test(project.color) ? project.color : "#818cf8");
  const colorTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const id = useId();
  useEffect(() => setName(project.name), [project.name]);
  useEffect(() => () => clearTimeout(colorTimer.current), []);

  const configured = agents.filter((agent) => agent.ready || agent.authenticated || agent.enabled);
  const agentOptions = (current: string | null) => agents.filter((agent) => configured.includes(agent) || agent.id === current);
  const effectiveAgent = agents.find(({ id: agentId }) => agentId === (project.defaultAgentId ?? appDefaultAgentId));
  const presetColor = PROJECT_COLOR_CHOICES.some(([, value]) => value === project.color);

  function saveName() {
    const next = name.trim();
    if (!next) { setName(project.name); return; }
    if (next !== project.name) void run("name", () => update({ name: next }), "Navnet er lagret.");
  }

  function set(key: string, patch: UpdateProject, success?: string) {
    void run(key, () => update(patch), success);
  }

  return (
    <>
      <SettingsCard>
        <div className="flex min-w-0 items-center gap-3">
          <span className="grid size-11 shrink-0 place-items-center rounded-lg bg-raised">
            <ProjectIcon project={project} size={26} />
          </span>
          <div className="grid min-w-0 flex-1 gap-0.5">
            <p className="flex min-w-0 items-center gap-1.5 text-base font-semibold">
              <span className="t3-truncate">{project.name}</span>
              {project.pinned && <Pin size={13} aria-hidden="true" className="shrink-0 text-muted" />}
              {project.archived && <span className="t3-tag">Arkivert</span>}
            </p>
            <p className="t3-muted">{threadCount} {threadCount === 1 ? "tråd" : "tråder"}</p>
          </div>
        </div>
        <SettingRow label="Prosjektnavn" htmlFor={`${id}-name`}>
          <input id={`${id}-name`} className={`${inputClass} sm:w-64`} value={name} disabled={disabled} maxLength={200}
            data-escape-scope={name !== project.name ? "" : undefined}
            onChange={(event) => setName(event.target.value)} onBlur={saveName}
            onKeyDown={(event) => {
              if (event.key === "Enter") { event.preventDefault(); event.currentTarget.blur(); }
              if (event.key === "Escape" && name !== project.name) { event.preventDefault(); event.stopPropagation(); setName(project.name); }
            }} />
        </SettingRow>
        <SettingRow label="Mappe" detail={<span className="break-all font-mono" title={project.path}>{project.path}</span>} />
      </SettingsCard>

      <SettingsCard title="Utseende">
        <SettingRow label="Prosjektikon" stacked detail="Stack, ikoner, emoji eller monogram. Automatisk ser på filene i prosjektet.">
          <div className="flex flex-wrap items-center gap-3">
            <span className="grid size-10 shrink-0 place-items-center rounded-lg border border-border bg-raised">
              <ProjectIcon project={project} size={22} />
            </span>
            <button type="button" className={outlineButtonClass} disabled={disabled} onClick={() => setPicking(true)}>Velg ikon…</button>
            <button type="button" className={buttonClass} disabled={disabled} title="Velg ikon ut fra filene i prosjektet"
              onClick={() => void run("detect", async () => {
                const value = await detectProjectIcon(api, project.id).catch(() => null);
                setDetected(value);
                if (value !== (project.icon ?? null)) await update({ icon: value });
              })}>
              {pending === "detect" ? <LoaderCircle size={14} aria-hidden="true" className="motion-safe:animate-spin" />
                : <WandSparkles size={14} aria-hidden="true" />} Automatisk
            </button>
          </div>
          {detected !== undefined && <p role="status" className="text-xs text-muted">
            {detected ? `Fant ${detected} i prosjektet.` : "Fant ingen kjent stack – bruker monogram."}</p>}
          {picking && <ProjectIconDialog name={project.name} icon={project.icon ?? null} color={project.color ?? null}
            onClose={() => setPicking(false)} onDetect={() => detectProjectIcon(api, project.id)}
            onSave={(next) => update({ icon: next.icon, color: next.color })} />}
        </SettingRow>
        <SettingRow label="Prosjektfarge" detail="Brukes på monogrammet i sidepanelet.">
          <div className="flex flex-wrap items-center gap-2" role="group" aria-label="Prosjektfarge">
            {PROJECT_COLOR_CHOICES.map(([label, value]) => (
              <button type="button" key={value} title={label} aria-label={label} aria-pressed={project.color === value} disabled={disabled}
                onClick={() => set("color", { color: value })}
                className={`size-6 rounded-full border-2 border-surface ${project.color === value ? "ring-2 ring-ring" : "ring-1 ring-border"}`}
                style={{ backgroundColor: value }} />
            ))}
            <label className={`flex items-center gap-1 rounded-full text-xs text-muted ${project.color && !presetColor ? "ring-2 ring-ring" : ""}`}
              title="Egendefinert farge">
              <span className="sr-only">Egendefinert farge</span>
              <input type="color" className="h-6 w-8 cursor-pointer rounded border border-border bg-background p-0.5" value={customColor} disabled={disabled}
                onChange={(event) => {
                  const value = event.target.value;
                  setCustomColor(value);
                  clearTimeout(colorTimer.current);
                  colorTimer.current = setTimeout(() => set("color", { color: value }), 350);
                }} />
            </label>
            <button type="button" className={buttonClass} aria-pressed={!project.color} disabled={disabled}
              onClick={() => set("color", { color: null })}>Standard</button>
          </div>
        </SettingRow>
      </SettingsCard>

      <SettingsCard title="Standardvalg for nye tråder">
        <SettingRow label="Tillatelser" detail="Hvor mye agenten kan gjøre uten å spørre.">
          <PanelSegments label="Tillatelser" options={PROJECT_PERMISSION_CHOICES} value={project.permissionMode} disabled={disabled}
            onChange={(permissionMode) => set("permission", { permissionMode })} />
        </SettingRow>
        <SettingRow label="Arbeidsområde" detail="Arbeidstre gir hver tråd en egen gren og kopi av prosjektet.">
          <PanelSegments label="Arbeidsområde" options={PROJECT_WORKSPACE_CHOICES} value={project.defaultWorkspaceMode} disabled={disabled}
            onChange={(defaultWorkspaceMode) => set("workspace", { defaultWorkspaceMode })} />
        </SettingRow>
        <SettingRow label="Standardagent" htmlFor={`${id}-agent`}>
          {effectiveAgent && renderAgentIcon && (
            <BrandBadge name={effectiveAgent.name} accent={effectiveAgent.accent}>{renderAgentIcon(effectiveAgent.brand, 16)}</BrandBadge>
          )}
          <select id={`${id}-agent`} className={`${selectClass} sm:w-56`} value={project.defaultAgentId ?? ""} disabled={disabled}
            onChange={(event) => {
              const defaultAgentId = event.target.value || null;
              const next = agents.find(({ id: agentId }) => agentId === (defaultAgentId ?? appDefaultAgentId));
              const keepModel = next?.models.some(({ id: modelId }) => modelId === project.defaultModelId);
              set("agent", !keepModel && project.defaultModelId ? { defaultAgentId, defaultModelId: null } : { defaultAgentId });
            }}>
            <option value="">Appens standard</option>
            {project.defaultAgentId && !agentOptions(project.defaultAgentId).some(({ id: agentId }) => agentId === project.defaultAgentId) &&
              <option value={project.defaultAgentId}>{project.defaultAgentId}</option>}
            {agentOptions(project.defaultAgentId).map(({ id: agentId, name: agentName }) => <option key={agentId} value={agentId}>{agentName}</option>)}
          </select>
        </SettingRow>
        <SettingRow label="Standardmodell" htmlFor={`${id}-model`}>
          <select id={`${id}-model`} className={`${selectClass} sm:w-56`} value={project.defaultModelId ?? ""}
            disabled={disabled || (!effectiveAgent?.models.length && !project.defaultModelId)}
            onChange={(event) => set("model", { defaultModelId: event.target.value || null })}>
            <option value="">Agentens standard</option>
            {project.defaultModelId && !effectiveAgent?.models.some(({ id: modelId }) => modelId === project.defaultModelId) &&
              <option value={project.defaultModelId}>{project.defaultModelId}</option>}
            {effectiveAgent?.models.map(({ id: modelId, name: modelName }) => <option key={modelId} value={modelId}>{modelName}</option>)}
          </select>
        </SettingRow>
        <SettingRow label="Reserveagent" htmlFor={`${id}-fallback`} detail="Tar over når standardagenten er utilgjengelig eller går tom for kvote.">
          <select id={`${id}-fallback`} className={`${selectClass} sm:w-56`} value={project.fallbackAgentId ?? ""} disabled={disabled}
            onChange={(event) => set("fallback", { fallbackAgentId: event.target.value || null })}>
            <option value="">Appens standard</option>
            <option value={NO_FALLBACK_AGENT}>Ingen</option>
            {project.fallbackAgentId && project.fallbackAgentId !== NO_FALLBACK_AGENT &&
              !agentOptions(project.fallbackAgentId).some(({ id: agentId }) => agentId === project.fallbackAgentId) &&
              <option value={project.fallbackAgentId}>{project.fallbackAgentId}</option>}
            {agentOptions(project.fallbackAgentId).map(({ id: agentId, name: agentName }) => <option key={agentId} value={agentId}>{agentName}</option>)}
          </select>
        </SettingRow>
      </SettingsCard>

      <ActionsEditor actions={project.actions} disabled={disabled} keybindings={keybindings}
        detail="Kommandoer som kjøres i prosjektets mappe eller arbeidstre, med valgfrie snarveier."
        emptyText="Ingen handlinger er satt opp."
        onAdd={(value) => run("action", () => update({ actions: [...project.actions, { id: newId(), ...value }] }), `«${value.name}» er lagt til.`)}
        onEdit={(action, value) => run("action", () => update({
          actions: project.actions.map((entry) => entry.id === action.id ? { id: entry.id, ...value } : entry),
        }))}
        onRemove={(action) => run("action", () => update({ actions: project.actions.filter(({ id: actionId }) => actionId !== action.id) }),
          `«${action.name}» er fjernet.`)} />

      <SettingsCard title="Prosjekt">
        <SettingRow label="Fest, arkiver eller slett"
          detail={project.archived ? "Arkiverte prosjekter er skjult fra sidepanelet. Gjenåpne for å bruke det igjen."
            : "Festede prosjekter ligger øverst. Arkivering skjuler prosjektet uten å slette trådene."}>
          <div className="flex flex-wrap justify-end gap-1.5">
            {!project.archived && (
              <button type="button" className={outlineButtonClass} disabled={disabled} aria-pressed={project.pinned}
                onClick={() => set("pin", { pinned: !project.pinned }, project.pinned ? "Prosjektet er løsnet." : "Prosjektet er festet.")}>
                {project.pinned ? <PinOff size={14} aria-hidden="true" /> : <Pin size={14} aria-hidden="true" />}
                {project.pinned ? "Løsne" : "Fest"}
              </button>
            )}
            <button type="button" className={outlineButtonClass} disabled={disabled}
              onClick={() => set("archive", { archived: !project.archived, ...(!project.archived && project.pinned && { pinned: false }) },
                project.archived ? "Prosjektet er gjenåpnet." : "Prosjektet er arkivert.")}>
              {project.archived ? <ArchiveRestore size={14} aria-hidden="true" /> : <Archive size={14} aria-hidden="true" />}
              {project.archived ? "Gjenåpne" : "Arkiver"}
            </button>
            {onOpenFull && (
              <button type="button" className={buttonClass} disabled={disabled} onClick={onOpenFull} title="Åpne prosjektdialogen">
                <Maximize2 size={14} aria-hidden="true" /> Åpne dialog
              </button>
            )}
            {onDelete && !confirmDelete && (
              <button type="button" className={`${buttonClass} text-[var(--danger)]`} disabled={disabled} onClick={() => setConfirmDelete(true)}>
                <Trash2 size={14} aria-hidden="true" /> Slett
              </button>
            )}
          </div>
        </SettingRow>
        {onDelete && confirmDelete && (
          <div className="grid gap-2 rounded-lg border border-border bg-raised p-3" data-escape-scope=""
            onKeyDown={(event) => { if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); setConfirmDelete(false); } }}>
            <p className="text-sm font-medium" role="status">
              Vil du fjerne «{project.name}» fra Agentic Code? {threadCount} {threadCount === 1 ? "tråd" : "tråder"} med kontrollpunkter og vedlegg slettes permanent. Filene i prosjektmappen beholdes.
            </p>
            <div className="flex flex-wrap gap-2">
              <button type="button" className={outlineButtonClass} disabled={disabled} autoFocus onClick={() => setConfirmDelete(false)}>Avbryt</button>
              <button type="button" className={dangerButtonClass} disabled={disabled}
                onClick={() => void run("delete", onDelete, "Prosjektet er fjernet.")}>
                {pending === "delete" ? "Fjerner…" : "Bekreft sletting"}
              </button>
            </div>
          </div>
        )}
      </SettingsCard>
    </>
  );
}

/* ------------------------------------------------------------------------------------------------
 * Handlinger
 * ---------------------------------------------------------------------------------------------- */

function ActionsEditor({ actions, disabled, detail, emptyText, layered = false, keybindings, onAdd, onEdit, onRemove }: {
  actions: readonly ProjectAction[];
  disabled: boolean;
  detail: string;
  emptyText: string;
  /** Viser lag-ikonet: endringene gjelder flere prosjekter. */
  layered?: boolean;
  keybindings?: Record<string, string>;
  /** true når lagringen lyktes; skjemaet lukkes bare da, så utkastet ikke går tapt. */
  onAdd: (value: ActionValue) => Promise<boolean>;
  onEdit: (action: ProjectAction, value: ActionValue) => Promise<boolean>;
  onRemove: (action: ProjectAction) => Promise<boolean>;
}) {
  const [editing, setEditing] = useState<string | null>(null);
  const headingId = useId();
  const NEW = "\0new";

  return (
    <section className="t3-settings-card" data-setting="Handlinger" aria-labelledby={headingId}>
      <div className="flex min-w-0 flex-wrap items-start justify-between gap-2">
        <div className="grid min-w-0 flex-1 gap-0.5">
          <h4 id={headingId} className="flex items-center gap-1.5 font-semibold">
            <Highlight text="Handlinger" />
            {layered && <Layers size={14} aria-label="Gjelder alle prosjekter" className="text-muted" />}
          </h4>
          <p className="t3-muted">{detail}</p>
        </div>
        <button type="button" className={outlineButtonClass} disabled={disabled || editing === NEW}
          onClick={() => setEditing(NEW)}>
          <Plus size={14} aria-hidden="true" /> Legg til handling
        </button>
      </div>
      <div className="grid divide-y divide-border border-t border-border">
        {actions.length === 0 && editing !== NEW && <p className="py-2.5 text-sm text-muted">{emptyText}</p>}
        {actions.map((action) => editing === action.id ? (
          <ActionForm key={action.id} initial={action} existing={actions} ignoreId={action.id} disabled={disabled} keybindings={keybindings}
            onCancel={() => setEditing(null)}
            onSubmit={async (value) => { if (await onEdit(action, value)) setEditing(null); }} />
        ) : (
          <div key={action.id} className="flex min-w-0 items-center gap-3 py-2.5">
            <div className="grid min-w-0 flex-1 gap-0.5">
              <p className="t3-truncate text-sm font-medium">{action.name}</p>
              <code className="t3-truncate font-mono text-xs text-muted" title={action.command}>{action.command}</code>
            </div>
            {action.shortcut && <kbd className="shrink-0 rounded border border-border px-1.5 py-0.5 font-sans text-[0.6875rem] text-muted">{action.shortcut}</kbd>}
            <button type="button" className="t3-icon-button" disabled={disabled || editing !== null} aria-label={`Rediger ${action.name}`}
              title="Rediger" onClick={() => setEditing(action.id)}><Pencil size={14} aria-hidden="true" /></button>
            <button type="button" className="t3-icon-button" disabled={disabled || editing !== null} aria-label={`Fjern ${action.name}`}
              title="Fjern" onClick={() => void onRemove(action)}><Trash2 size={14} aria-hidden="true" /></button>
          </div>
        ))}
        {editing === NEW && (
          <ActionForm existing={actions} disabled={disabled} keybindings={keybindings} onCancel={() => setEditing(null)}
            onSubmit={async (value) => { if (await onAdd(value)) setEditing(null); }} />
        )}
      </div>
    </section>
  );
}

function ActionForm({ initial, existing, ignoreId, disabled, keybindings, onCancel, onSubmit }: {
  initial?: ProjectAction;
  existing: readonly ProjectAction[];
  ignoreId?: string;
  disabled: boolean;
  keybindings?: Record<string, string>;
  onCancel: () => void;
  onSubmit: (value: ActionValue) => Promise<void>;
}) {
  const [name, setName] = useState(initial?.name ?? "");
  const [command, setCommand] = useState(initial?.command ?? "");
  const [shortcut, setShortcut] = useState(initial?.shortcut ?? "");
  const [error, setError] = useState<{ field: "name" | "command"; message: string } | null>(null);
  const id = useId();
  const chord = shortcutChord(shortcut);
  const conflict = shortcut ? COMMANDS.find((entry) => bindingFor(entry, keybindings) === chord) : undefined;

  function recordShortcut(event: ReactKeyboardEvent<HTMLInputElement>) {
    if (event.key === "Tab" || event.key === "Escape") return;
    if ((event.key === "Backspace" || event.key === "Delete") && !event.ctrlKey && !event.metaKey && !event.altKey) {
      event.preventDefault();
      setShortcut("");
      return;
    }
    const recorded = eventChord(event.nativeEvent);
    if (recorded) { event.preventDefault(); setShortcut(keyLabel(recorded)); }
  }

  async function submit(event: FormEvent) {
    event.preventDefault();
    const result = validateActionDraft({ name, command, shortcut }, existing, ignoreId);
    if (!result.ok) { setError({ field: result.field, message: result.error }); return; }
    setError(null);
    await onSubmit(result.value);
  }

  const field = (key: "name" | "command"): { "aria-invalid"?: true; "aria-describedby"?: string } =>
    error?.field === key ? { "aria-invalid": true, "aria-describedby": `${id}-error` } : {};

  return (
    <form aria-label={initial ? `Rediger ${initial.name}` : "Ny handling"} onSubmit={(event) => void submit(event)}
      className="grid gap-2.5 py-3" data-escape-scope=""
      onKeyDown={(event) => { if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); onCancel(); } }}>
      <div className="grid gap-2.5 sm:grid-cols-[minmax(0,1fr)_minmax(0,2fr)_minmax(0,1fr)]">
        <label className="grid gap-1 text-xs font-medium">Navn
          <input className={inputClass} value={name} autoFocus placeholder="Start utviklingsserver" maxLength={80} {...field("name")}
            onChange={(event) => { setName(event.target.value); setError(null); }} />
        </label>
        <label className="grid gap-1 text-xs font-medium">Kommando
          <input className={`${inputClass} font-mono`} value={command} spellCheck={false} placeholder="npm run dev" {...field("command")}
            onChange={(event) => { setCommand(event.target.value); setError(null); }} />
        </label>
        <label className="grid gap-1 text-xs font-medium">Snarvei (valgfritt)
          <input className={`${inputClass} font-mono`} value={shortcut} readOnly placeholder="Trykk en tastekombinasjon"
            aria-describedby={`${id}-shortcut`} onKeyDown={recordShortcut} />
        </label>
      </div>
      <p id={`${id}-shortcut`} className={`text-xs ${conflict ? "text-[var(--danger)]" : "text-muted"}`}>
        {conflict ? `Snarveien brukes allerede av «${conflict.label}».`
          : "Klikk i snarveifeltet og trykk for eksempel Ctrl+Shift+R. Backspace fjerner snarveien."}
      </p>
      {error && <p id={`${id}-error`} role="alert" className={errorClass}>{error.message}</p>}
      <div className="flex flex-wrap justify-end gap-2">
        <button type="button" className={buttonClass} disabled={disabled} onClick={onCancel}>Avbryt</button>
        <button type="submit" className={primaryButtonClass} disabled={disabled}>{initial ? "Lagre handling" : "Legg til"}</button>
      </div>
    </form>
  );
}

export default ProjectsSettingsV2;
