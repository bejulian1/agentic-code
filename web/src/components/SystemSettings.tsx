import { useEffect, useId, useState } from "react";
import { Download, ExternalLink, FileJson, FileText, RefreshCw, Settings2, Trash2 } from "lucide-react";
import type { AgentStatus, PermissionMode, Project, Thread } from "../../../shared/protocol.ts";
import { api, isUnsupportedEndpoint, UNSUPPORTED_ENDPOINT_MESSAGE, type ThreadExportFormat } from "../lib/api.ts";
import {
  driverLabel, formatBytes, loginStateLabel, validateWorktreePrefix, worktreeBranchName,
} from "../lib/settings-compat.ts";
import type { AgentStatusCompat, ExtendedSettings, PreferenceFields, SettingsPatch, StorageStats } from "../lib/settings-compat.ts";
import {
  BrandBadge, Highlight, SettingRow, SettingsCard, actionError, buttonClass, dangerButtonClass, inputClass,
  outlineButtonClass, selectClass,
} from "./SettingsPrimitives.tsx";
import type { ActionResult, RenderAgentIcon } from "./SettingsPrimitives.tsx";

export const PERMISSION_OPTIONS: readonly (readonly [PermissionMode, string])[] = [
  ["ask", "Spør først"], ["auto", "Automatisk"], ["full", "Full tilgang"],
];

const numberFormat = new Intl.NumberFormat("nb-NO");

/* ------------------------------------------------------------------------------------------------
 * Projects
 * ---------------------------------------------------------------------------------------------- */

export function ProjectsSection({ projects: given, threads, defaultPermissionMode, onUpdateProject, onOpenProjectSettings, reportError }: {
  projects?: readonly Project[];
  threads?: readonly Thread[];
  defaultPermissionMode: PermissionMode;
  onUpdateProject?: (id: string, patch: { permissionMode: PermissionMode }) => Promise<unknown>;
  onOpenProjectSettings?: (projectId: string) => void;
  reportError: (message: string) => void;
}) {
  const [fetched, setFetched] = useState<Project[] | null>(null);
  const [saving, setSaving] = useState<string | null>(null);
  const [notice, setNotice] = useState("");
  const projects = given ?? fetched;
  const active = projects?.filter(({ archived }) => !archived) ?? [];
  const archived = projects?.filter(({ archived }) => archived) ?? [];
  const differing = active.filter(({ permissionMode }) => permissionMode !== defaultPermissionMode);
  const update = onUpdateProject ?? ((id: string, patch: { permissionMode: PermissionMode }) => api.updateProject(id, patch));

  useEffect(() => {
    if (given) return;
    let live = true;
    void api.listProjects().then(
      (items) => { if (live) setFetched(items); },
      (error: unknown) => { if (live) reportError(actionError(error)); },
    );
    return () => { live = false; };
  }, [given, reportError]);

  async function setPermission(items: readonly Project[], permissionMode: PermissionMode, key: string) {
    setSaving(key);
    reportError("");
    setNotice("");
    try {
      const updated = await Promise.all(items.map((project) => update(project.id, { permissionMode })));
      if (!given) {
        setFetched((current) => current?.map((project) =>
          (updated.find((entry) => (entry as Project | undefined)?.id === project.id) as Project | undefined) ?? project) ?? null);
      }
      if (items.length > 1) setNotice(`${items.length} prosjekter bruker nå appstandarden.`);
    } catch (error) { reportError(actionError(error)); }
    finally { setSaving(null); }
  }

  function row(project: Project) {
    const count = threads?.filter(({ projectId, archived }) => projectId === project.id && !archived).length;
    return (
      <li key={project.id} className="t3-project-row" data-archived={project.archived || undefined}>
        <span className="t3-project-dot" style={{ background: project.color ?? "var(--accent)" }} aria-hidden="true" />
        <div className="min-w-0 flex-1">
          <p className="t3-project-name"><Highlight text={project.name} />{project.archived && <span className="t3-tag">Arkivert</span>}</p>
          <p className="t3-muted t3-number t3-truncate" title={project.path}>{project.path}</p>
        </div>
        {count !== undefined && <span className="t3-muted t3-number" title="Aktive tråder">{count} {count === 1 ? "tråd" : "tråder"}</span>}
        <select className={`${selectClass} t3-compact-select`} aria-label={`Tillatelsesnivå for ${project.name}`}
          value={project.permissionMode} disabled={saving !== null}
          onChange={(event) => void setPermission([project], event.target.value as PermissionMode, project.id)}>
          {PERMISSION_OPTIONS.map(([id, label]) => <option key={id} value={id}>{label}</option>)}
        </select>
        {onOpenProjectSettings && (
          <button type="button" className="t3-icon-button" aria-label={`Innstillinger og skript for ${project.name}`}
            title="Prosjektinnstillinger og skript" onClick={() => onOpenProjectSettings(project.id)}>
            <Settings2 size={15} aria-hidden="true" />
          </button>
        )}
      </li>
    );
  }

  return (
    <div className="t3-settings-stack">
      <SettingsCard title="Prosjektliste" actions={projects && <span className="t3-muted">{active.length} aktive · {archived.length} arkiverte</span>}>
        {projects === null ? <p className="t3-muted" role="status">Henter prosjekter…</p>
          : projects.length === 0 ? <p className="t3-muted">Ingen prosjekter er lagt til ennå. Legg til en mappe fra sidepanelet.</p>
          : <ul className="t3-project-list" aria-label="Prosjekter">{[...active, ...archived].map(row)}</ul>}
      </SettingsCard>
      <SettingsCard title="Tillatelsesnivå per prosjekt">
        <SettingRow label="Bruk appstandarden på alle prosjekter"
          detail={`Appstandarden er «${PERMISSION_OPTIONS.find(([id]) => id === defaultPermissionMode)?.[1]}». ${differing.length
            ? `${differing.length} aktive prosjekter bruker et annet nivå.` : "Alle aktive prosjekter følger den."}`}>
          <button type="button" className={outlineButtonClass} disabled={!differing.length || saving !== null}
            onClick={() => void setPermission(differing, defaultPermissionMode, "all")}>
            {saving === "all" ? "Oppdaterer…" : "Bruk på alle"}
          </button>
        </SettingRow>
        {notice && <p role="status" className="t3-muted">{notice}</p>}
      </SettingsCard>
    </div>
  );
}

/* ------------------------------------------------------------------------------------------------
 * Worktrees
 * ---------------------------------------------------------------------------------------------- */

export function WorktreesSection({ preferences, save }: {
  preferences: PreferenceFields;
  save: (patch: SettingsPatch) => Promise<boolean>;
}) {
  const [draft, setDraft] = useState(preferences.worktreePrefix);
  const [saved, setSaved] = useState(false);
  const id = useId();
  useEffect(() => setDraft(preferences.worktreePrefix), [preferences.worktreePrefix]);
  const error = validateWorktreePrefix(draft.trim());
  const example = worktreeBranchName(draft.trim() && !error ? draft.trim() : preferences.worktreePrefix, "Fiks innlogging", "3f9a");

  async function commit() {
    const value = draft.trim();
    if (error || value === preferences.worktreePrefix) return;
    setSaved(await save({ worktreePrefix: value }));
  }

  return (
    <div className="t3-settings-stack">
      <SettingsCard>
        <SettingRow label="Gren-prefiks" htmlFor={id}
          detail={<>Nye arbeidstrær får en gren som <code className="t3-number">{example}</code> når du ikke skriver et eget navn.</>}>
          <input id={id} className={`${inputClass} t3-number`} value={draft} placeholder="ac/" spellCheck={false} autoComplete="off"
            aria-invalid={error ? true : undefined} aria-describedby={error ? `${id}-error` : undefined}
            onChange={(event) => { setDraft(event.target.value); setSaved(false); }}
            onBlur={() => void commit()}
            onKeyDown={(event) => { if (event.key === "Enter") { event.preventDefault(); void commit(); } }} />
          {saved && <span role="status" className="t3-save-state">Lagret</span>}
        </SettingRow>
        {error && <p id={`${id}-error`} role="alert" className="t3-panel-error">{error}</p>}
      </SettingsCard>
      <SettingsCard title="Slik fungerer arbeidstrær">
        <ol className="t3-steps-list">
          <li>Velg <strong>Arbeidstre</strong> under skrivefeltet før du sender første melding i en ny tråd.</li>
          <li>Agentic Code lager en egen Git-gren og en egen mappe ved siden av prosjektet med <code>git worktree add</code>.</li>
          <li>Agenten jobber bare i den mappen, så hovedmappen og andre tråder står urørt.</li>
          <li>Git-panelet viser endringer, commit og sammenligning for trådens gren. Slå sammen grenen når du er fornøyd.</li>
        </ol>
      </SettingsCard>
    </div>
  );
}

/* ------------------------------------------------------------------------------------------------
 * Storage
 * ---------------------------------------------------------------------------------------------- */

export function StorageStatsView({ stats, local = false }: { stats: Partial<StorageStats>; local?: boolean }) {
  const tiles: [string, string][] = [
    ["Databasestørrelse", stats.dbSizeBytes === undefined ? "—" : formatBytes(stats.dbSizeBytes)],
    ["Prosjekter", stats.projectCount === undefined ? "—" : numberFormat.format(stats.projectCount)],
    ["Aktive tråder", stats.activeThreadCount === undefined ? "—" : numberFormat.format(stats.activeThreadCount)],
    ["Arkiverte tråder", stats.archivedThreadCount === undefined ? "—" : numberFormat.format(stats.archivedThreadCount)],
    ["Meldinger", stats.messageCount === undefined ? "—" : numberFormat.format(stats.messageCount)],
    ["Egendefinerte agenter", stats.customAgentCount === undefined ? "—" : numberFormat.format(stats.customAgentCount)],
  ];
  return (
    <>
      <dl className="t3-kpis t3-storage-kpis" aria-label="Lagringsstatistikk">
        {tiles.map(([label, value]) => (
          <div key={label}><dt><Highlight text={label} /></dt><dd className="t3-number">{value}</dd></div>
        ))}
      </dl>
      {local && <p className="t3-muted">Tallene er telt i appen. {UNSUPPORTED_ENDPOINT_MESSAGE}</p>}
    </>
  );
}

function download(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  document.body.append(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function StorageSection({ settings, projects, threads, onDataChanged, client = api }: {
  settings: ExtendedSettings;
  projects?: readonly Project[];
  threads?: readonly Thread[];
  onDataChanged?: () => ActionResult;
  client?: Pick<typeof api, "getStorageStats" | "exportThreads" | "purgeArchivedThreads">;
}) {
  const [stats, setStats] = useState<StorageStats | null>(null);
  const [unsupported, setUnsupported] = useState(false);
  const [revision, setRevision] = useState(0);
  const [pending, setPending] = useState<string | null>(null);
  const [confirmPurge, setConfirmPurge] = useState(false);
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");

  useEffect(() => {
    const controller = new AbortController();
    void client.getStorageStats(controller.signal).then((result) => {
      if (!controller.signal.aborted) { setStats(result); setUnsupported(false); }
    }).catch((failure: unknown) => {
      if (controller.signal.aborted) return;
      if (isUnsupportedEndpoint(failure)) setUnsupported(true);
      else setError(actionError(failure));
    });
    return () => controller.abort();
  }, [client, revision]);

  const localStats: Partial<StorageStats> | null = unsupported && projects && threads ? {
    projectCount: projects.length,
    threadCount: threads.length,
    activeThreadCount: threads.filter(({ archived }) => !archived).length,
    archivedThreadCount: threads.filter(({ archived }) => archived).length,
    customAgentCount: settings.customAgents?.length ?? 0,
  } : null;
  const archivedCount = stats?.archivedThreadCount ?? localStats?.archivedThreadCount ?? 0;

  async function act(key: string, action: () => Promise<void>) {
    setPending(key);
    setError("");
    setNotice("");
    try { await action(); }
    catch (failure) { setError(isUnsupportedEndpoint(failure) ? UNSUPPORTED_ENDPOINT_MESSAGE : actionError(failure)); }
    finally { setPending(null); }
  }

  const exportAs = (format: ThreadExportFormat) => act(`export/${format}`, async () => {
    const { blob, filename } = await client.exportThreads(format);
    download(blob, filename);
    setNotice(`Lastet ned ${filename}.`);
  });

  return (
    <div className="t3-settings-stack">
      <SettingsCard title="Databasestørrelse" actions={
        <button type="button" className={buttonClass} onClick={() => setRevision((value) => value + 1)}>
          <RefreshCw size={14} aria-hidden="true" /> Oppdater
        </button>}>
        {stats ? <StorageStatsView stats={stats} />
          : localStats ? <StorageStatsView stats={localStats} local />
          : unsupported ? <p className="t3-muted">{UNSUPPORTED_ENDPOINT_MESSAGE}</p>
          : <p className="t3-muted" role="status">Henter lagringsstatistikk…</p>}
        <p className="t3-muted">Alt lagres lokalt på denne maskinen i Agentic Codes database. Ingenting sendes til en sky.</p>
      </SettingsCard>
      <SettingsCard title="Eksporter tråder">
        <SettingRow label="Eksporter tråder" detail="Alle prosjekter, tråder og meldinger i én fil. API-nøkler og miljøvariabler tas ikke med.">
          <div className="t3-panel-actions">
            <button type="button" className={outlineButtonClass} disabled={pending !== null} onClick={() => void exportAs("json")}>
              <FileJson size={14} aria-hidden="true" /> {pending === "export/json" ? "Eksporterer…" : "Eksporter tråder (JSON)"}
            </button>
            <button type="button" className={outlineButtonClass} disabled={pending !== null} onClick={() => void exportAs("markdown")}>
              <FileText size={14} aria-hidden="true" /> {pending === "export/markdown" ? "Eksporterer…" : "Eksporter som Markdown"}
            </button>
          </div>
        </SettingRow>
      </SettingsCard>
      <SettingsCard title="Rydd arkiverte tråder">
        <SettingRow label="Rydd arkiverte tråder"
          detail={`Sletter ${archivedCount === 1 ? "den arkiverte tråden" : `de ${numberFormat.format(archivedCount)} arkiverte trådene`} og meldingene deres permanent. Aktive tråder berøres ikke.`}>
          {!confirmPurge && (
            <button type="button" className={`${outlineButtonClass} t3-danger-text`} disabled={pending !== null || archivedCount === 0}
              onClick={() => setConfirmPurge(true)}>
              <Trash2 size={14} aria-hidden="true" /> Rydd arkiverte tråder
            </button>
          )}
        </SettingRow>
        {confirmPurge && (
          <div className="t3-confirm" role="group" aria-label="Bekreft sletting">
            <p>Slette {numberFormat.format(archivedCount)} arkiverte {archivedCount === 1 ? "tråd" : "tråder"} permanent? Dette kan ikke angres.</p>
            <div className="t3-panel-actions">
              <button type="button" className={buttonClass} onClick={() => setConfirmPurge(false)}>Avbryt</button>
              <button type="button" className={dangerButtonClass} disabled={pending !== null} onClick={() => void act("purge", async () => {
                const { deletedThreads } = await client.purgeArchivedThreads();
                setConfirmPurge(false);
                setNotice(`${numberFormat.format(deletedThreads)} arkiverte ${deletedThreads === 1 ? "tråd er" : "tråder er"} slettet.`);
                setRevision((value) => value + 1);
                await onDataChanged?.();
              })}>{pending === "purge" ? "Sletter…" : "Slett permanent"}</button>
            </div>
          </div>
        )}
      </SettingsCard>
      {notice && <p role="status" className="t3-muted"><Download size={13} aria-hidden="true" className="inline" /> {notice}</p>}
      {error && <p role="alert" className="t3-panel-error">{error}</p>}
    </div>
  );
}

/* ------------------------------------------------------------------------------------------------
 * About
 * ---------------------------------------------------------------------------------------------- */

export const REPOSITORY_URL = "https://github.com/bejulian1/agentic-code";

export function AboutSection({ appVersion, agents, busy, onAutoDetect, run, renderAgentIcon }: {
  appVersion?: string;
  agents: readonly AgentStatus[];
  busy: boolean;
  onAutoDetect: () => ActionResult;
  run: (key: string, action: () => ActionResult) => Promise<void>;
  renderAgentIcon?: RenderAgentIcon;
}) {
  const sorted = [...agents].filter(({ id }) => id !== "demo")
    .sort((a, b) => Number(b.installed) - Number(a.installed) || Number(b.ready) - Number(a.ready));
  return (
    <div className="t3-settings-stack">
      <SettingsCard>
        <SettingRow label="Versjon"><span className="t3-number">{appVersion ? `v${appVersion}` : "Ukjent"}</span></SettingRow>
        <SettingRow label="Lisens" detail="Fri og åpen kildekode. Du kan bruke, endre og dele programmet.">
          <span>MIT</span>
        </SettingRow>
        <SettingRow label="Kildekode" detail="Feilrapporter, forslag og bidrag tas imot på GitHub.">
          <a className={outlineButtonClass} href={REPOSITORY_URL} target="_blank" rel="noopener noreferrer">
            bejulian1/agentic-code <ExternalLink size={13} aria-hidden="true" />
          </a>
        </SettingRow>
      </SettingsCard>
      <SettingsCard title="Helsesjekk" actions={
        <button type="button" className={buttonClass} disabled={busy} onClick={() => void run("detect", onAutoDetect)}>
          <RefreshCw size={14} aria-hidden="true" /> {busy ? "Sjekker…" : "Sjekk på nytt"}
        </button>}>
        <div className="t3-table-scroll">
          <table className="t3-health-table">
            <thead><tr><th scope="col">Verktøy</th><th scope="col">Driver</th><th scope="col">Versjon</th><th scope="col">Status</th></tr></thead>
            <tbody>
              {sorted.map((base) => {
                const agent = base as AgentStatusCompat;
                return (
                  <tr key={agent.id} data-ready={agent.ready || undefined}>
                    <th scope="row">
                      <span className="t3-health-name"><BrandBadge name={agent.name} accent={agent.accent}>{renderAgentIcon?.(agent.brand, 14)}</BrandBadge>
                        <Highlight text={agent.name} /></span>
                    </th>
                    <td><span className="t3-driver-tag">{driverLabel(agent)}</span></td>
                    <td className="t3-number">{agent.version ?? "—"}</td>
                    <td><span className="t3-health-state" data-state={agent.ready ? "ready" : agent.installed ? "login" : "missing"}>
                      {agent.ready ? "Klar" : loginStateLabel(agent)}</span></td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </SettingsCard>
    </div>
  );
}

