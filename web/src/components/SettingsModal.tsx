import { useId, useLayoutEffect, useRef, useState } from "react";
import type { FormEvent, KeyboardEvent, ReactNode } from "react";
import {
  Archive, Bell, Bot, Database, FlaskConical, FileDiff, HeartPulse, Plug, FolderGit2, FolderKanban, GitBranch, Info, Keyboard, ListTree, MessageSquareText, Palette,
  Plus, Search, Settings2, Trash2, X,
} from "lucide-react";
import type { LucideIcon } from "lucide-react";
import { GIT_HOST_CATALOG } from "../../../shared/git-hosts.ts";
import type { CustomGitHostConfig, GitHostCatalogEntry } from "../../../shared/git-hosts.ts";
import type { AgentStatus, AppSettings, PermissionMode, Project, ReasoningEffort, Thread } from "../../../shared/protocol.ts";
import { useDefaultPlanMode, writeDefaultPlanMode } from "../lib/device-prefs.ts";
import { playChime, requestNotificationPermission } from "../lib/notify.ts";
import {
  DROPPED_SETTINGS_MESSAGE, EDITOR_OPTIONS, SETTINGS_GROUPS, SETTINGS_SECTIONS, PREFERENCE_DEFAULTS, rankSettings, agentDisplayName, droppedSettingKeys,
  normalizeSectionId, resolvePreferences, textMatches,
} from "../lib/settings-compat.ts";
import type {
  EditorId, ExtendedSettings, SettingsPatch, SettingsSectionId,
} from "../lib/settings-compat.ts";
import { AppearanceSettings } from "./AppearanceSettings.tsx";
import { EditorBrandIcon } from "./BrandIcons.tsx";
import { DiagnosticsSettings } from "./DiagnosticsSettings.tsx";
import { KeybindingsSettings } from "./KeybindingsSettings.tsx";
import { ThreadPreferences, ArchiveSettings } from "./ThreadPreferences.tsx";
import { ToolsSettings } from "./ToolsSettings.tsx";
import { APPEARANCE_DEFAULTS } from "../lib/themes.ts";
import { ConfigInput, ProvidersSection } from "./ProviderSettings.tsx";
import {
  BrandBadge, Disclosure, Highlight, PanelSegments, SettingRow, SettingsCard, SettingsSearchContext, SwitchRow,
  actionError, buttonClass, cardClass, detailClass, errorClass, inputClass, outlineButtonClass, primaryButtonClass,
  selectClass, validateCustomGitHostDraft, ModalFrame,
} from "./SettingsPrimitives.tsx";
import type { ActionResult, CustomGitHostDraft, RenderAgentIcon, RenderGitHostIcon } from "./SettingsPrimitives.tsx";
import { SetupWizard } from "./SetupWizard.tsx";
import { AboutSection, PERMISSION_OPTIONS, ProjectsSection, StorageSection, WorktreesSection } from "./SystemSettings.tsx";

if (import.meta.env) void import("../styles/t3-panels.css");

export * from "./SettingsPrimitives.tsx";

const SECTION_ICONS: Record<SettingsSectionId, LucideIcon> = {
  general: Settings2, appearance: Palette, chat: MessageSquareText, diffs: FileDiff, shortcuts: Keyboard,
  providers: Bot, tools: Plug, threads: ListTree, archive: Archive,
  projects: FolderKanban, "source-control": GitBranch, worktrees: FolderGit2,
  storage: Database, diagnostics: HeartPulse, labs: FlaskConical, about: Info,
};

const EFFORT_OPTIONS: readonly (readonly [ReasoningEffort, string])[] = [
  ["low", "Lav"], ["medium", "Middels"], ["high", "Høy"], ["xhigh", "Ekstra høy"], ["max", "Maks"],
];

type LegacyTab = "agents" | "git";

export interface SettingsModalProps {
  open?: boolean;
  settings: AppSettings | ExtendedSettings;
  agents: readonly AgentStatus[];
  gitHosts?: readonly GitHostCatalogEntry[];
  projects?: readonly Project[];
  threads?: readonly Thread[];
  appVersion?: string;
  initialTab?: SettingsSectionId | LegacyTab;
  /** Opens Leverandører with this agent selected. */
  initialAgentId?: string;
  /** Starts with this search, for example from the command palette. */
  initialQuery?: string;
  initialSetting?: string;
  onClose: () => void;
  onUpdateSettings: (patch: SettingsPatch) => ActionResult;
  onProbeAgent: (agentId: string) => ActionResult;
  onAutoDetect: () => ActionResult;
  /** Kept for callers that open the wizard on their own; the modal opens it in place. */
  onOpenSetupWizard?: (agentId?: string) => void;
  onOpenProjectSettings?: (projectId: string) => void;
  onUpdateProject?: (id: string, patch: { permissionMode: PermissionMode }) => Promise<unknown>;
  /** Called after data was removed, so the app can refresh its lists. */
  onDataChanged?: () => ActionResult;
  renderAgentIcon?: RenderAgentIcon;
  renderGitHostIcon?: RenderGitHostIcon;
}

export function SettingsModal({ open = true, ...props }: SettingsModalProps) {
  return (
    <ModalFrame open={open} onClose={props.onClose} title="Innstillinger" header={false}
      widthClass="max-w-6xl" className="t3-modal"
      layoutClass="h-[min(780px,90dvh)] flex-col overflow-hidden open:flex">
      <SettingsContent {...props} />
    </ModalFrame>
  );
}

function isTextEntry(target: EventTarget | null) {
  if (!(target instanceof HTMLElement)) return false;
  if (target.isContentEditable || target instanceof HTMLTextAreaElement || target instanceof HTMLSelectElement) return true;
  return target instanceof HTMLInputElement && !["checkbox", "radio", "button", "submit", "reset", "range"].includes(target.type);
}

function SettingsContent({
  settings: rawSettings, agents, gitHosts = GIT_HOST_CATALOG, projects, threads, appVersion, initialTab, initialAgentId, initialQuery = "", initialSetting,
  onClose, onUpdateSettings, onProbeAgent, onAutoDetect, onOpenProjectSettings, onUpdateProject, onDataChanged,
  renderAgentIcon, renderGitHostIcon,
}: Omit<SettingsModalProps, "open">) {
  const settings = rawSettings as ExtendedSettings;
  const preferences = resolvePreferences(settings);
  const defaultPlanMode = useDefaultPlanMode();
  const [section, setSection] = useState<SettingsSectionId>(() =>
    initialAgentId && !initialTab ? "providers" : normalizeSectionId(initialTab));
  const [query, setQuery] = useState(initialQuery);
  const [jump, setJump] = useState(initialSetting);
  const [confirmReset, setConfirmReset] = useState(false);
  const contentRef = useRef<HTMLDivElement>(null);
  const [wizard, setWizard] = useState<{ agentId?: string } | null>(null);
  const [focusAgentId, setFocusAgentId] = useState(initialAgentId);
  const [showHosts, setShowHosts] = useState(false);
  const [activeHost, setActiveHost] = useState<CustomGitHostConfig["hostId"] | null>(null);
  const [pending, setPending] = useState<string | null>(null);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const searchRef = useRef<HTMLInputElement>(null);
  const navRef = useRef<HTMLElement>(null);
  const id = useId();
  const busy = pending !== null;
  const results = rankSettings(query);
  const active = section;
  const activeMeta = SETTINGS_SECTIONS.find(meta => meta.id === active)!;

  useLayoutEffect(() => {
    if (!jump) { if (contentRef.current) contentRef.current.scrollTop = 0; return; }
    const target = [...(contentRef.current?.querySelectorAll<HTMLElement>("[data-setting]") ?? [])].find(row => row.dataset.setting === jump);
    const node = target ?? contentRef.current;
    if (!node) return;
    node.classList.add("t3-setting-jump");
    node.tabIndex = -1;
    node.scrollIntoView({ block: "nearest" });
    node.focus({ preventScroll: true });
    const timer = setTimeout(() => node.classList.remove("t3-setting-jump"), 2200);
    return () => { clearTimeout(timer); node.classList.remove("t3-setting-jump"); };
  }, [active, jump]);

  function openResult(result: (typeof results)[number]) {
    setSection(result.section.id);
    setJump(result.label === result.section.label ? undefined : result.label);
    setQuery("");
    if (result.section.id === "source-control") setShowHosts(true);
  }

  async function run(key: string, action: () => ActionResult) {
    setPending(key);
    setError("");
    try { await action(); }
    catch (failure) { setError(actionError(failure)); }
    finally { setPending(null); }
  }

  async function save(patch: SettingsPatch): Promise<boolean> {
    setPending("settings");
    setError("");
    try {
      const saved = await onUpdateSettings(patch);
      setNotice(droppedSettingKeys(patch, saved).length ? DROPPED_SETTINGS_MESSAGE : "");
      return true;
    } catch (failure) {
      setError(actionError(failure));
      return false;
    } finally { setPending(null); }
  }

  function setAgentEnabled(agentId: string, enabled: boolean) {
    const ids = new Set(settings.enabledAgents);
    if (enabled) ids.add(agentId); else ids.delete(agentId);
    return onUpdateSettings({ enabledAgents: [...ids] });
  }

  function selectSection(next: SettingsSectionId) {
    setSection(next);
    setJump(undefined);
    setError("");
  }

  function navKey(event: KeyboardEvent<HTMLButtonElement>) {
    const buttons = [...navRef.current?.querySelectorAll<HTMLButtonElement>("[data-settings-nav]") ?? []];
    const index = buttons.indexOf(event.currentTarget);
    const next = { ArrowUp: index - 1, ArrowDown: index + 1, Home: 0, End: buttons.length - 1 }[event.key];
    if (next === undefined) return;
    event.preventDefault();
    if (next < 0) return searchRef.current?.focus();
    const target = buttons[Math.min(next, buttons.length - 1)];
    target?.focus();
    target?.click();
  }

  function agentOptions(excludeId?: string, value?: string | null) {
    return (
      <>
        {value && !agents.some(({ id }) => id === value) && <option value={value}>{value}</option>}
        {agents.filter(({ id }) => id !== excludeId || id === value)
          .map((agent) => <option key={agent.id} value={agent.id}>{agentDisplayName(settings, agent)}</option>)}
      </>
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
      <li key={host.id} className="px-3 py-2.5" data-match={textMatches(host.name, query) || undefined}>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex min-w-0 items-center gap-2.5">
            <BrandBadge name={host.name}>{renderGitHostIcon?.(host.icon, 17)}</BrandBadge>
            <div className="min-w-0">
              <p className="truncate text-sm font-medium"><Highlight text={host.name} /></p>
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
              disabled={busy}
              onClick={() => void save({ customGitHosts: settings.customGitHosts.filter(({ id }) => id !== instance.id) })}>
              <Trash2 size={15} aria-hidden="true" />
            </button>
          </div>
        ))}
        {hostId && activeHost === hostId && (
          <GitHostForm id={`${id}-host-form`} hostId={hostId} existing={settings.customGitHosts} busy={busy}
            onCancel={closeHostForm}
            onAdd={async (value) => {
              if (await save({ customGitHosts: [...settings.customGitHosts, { id: crypto.randomUUID(), ...value }] })) closeHostForm();
            }} />
        )}
      </li>
    );
  }

  function content(): ReactNode {
    switch (active) {
      case "general": return (
        <div className="t3-settings-stack">
          <SettingsCard title="Innboks">
            <SwitchRow label="Grupper tråder etter prosjekt" checked={settings.sidebarGroupByProject ?? false}
              detail="Skru av for en samlet innboks på tvers av prosjekter, eller på for å sortere tråder under hvert prosjekt."
              disabled={busy} onChange={(sidebarGroupByProject) => void save({ sidebarGroupByProject })} />
            <SwitchRow label="Flytt aktive tråder til «Arbeider»-seksjonen" checked={settings.sidebarSeparateWorking ?? true}
              detail="Samler kjørende tråder nederst i sidepanelet over «Ferdig». Skru av for å beholde dem på plass i listen."
              disabled={busy} onChange={(sidebarSeparateWorking) => void save({ sidebarSeparateWorking })} />
          </SettingsCard>
          <SettingsCard title="Nye tråder">
            <SettingRow label="Standard tillatelsesnivå"
              detail="Gjelder nye prosjekter. Hvert prosjekt kan overstyre nivået under Kode › Prosjekter.">
              <PanelSegments label="Standard tillatelsesnivå" options={PERMISSION_OPTIONS} value={preferences.defaultPermissionMode}
                disabled={busy} onChange={(defaultPermissionMode) => void save({ defaultPermissionMode })} />
            </SettingRow>
            <SwitchRow label="Start nye tråder i planmodus" checked={defaultPlanMode}
              detail="Agenten legger fram en plan før den endrer filer. Gjelder denne enheten, og kan endres per tråd."
              onChange={(value) => {
                try { writeDefaultPlanMode(value); } catch (failure) { setError(actionError(failure)); }
              }} />
          </SettingsCard>
          <SettingsCard title="Varsler og automatikk">
            <SwitchRow label="Varsel når et svar er ferdig" checked={preferences.notifyOnComplete} disabled={busy}
              detail="Spiller en rolig lyd, og viser et systemvarsel hvis nettleseren tillater det, når en tråd blir ferdig i bakgrunnen."
              onChange={(notifyOnComplete) => void (async () => {
                if (notifyOnComplete) {
                  await requestNotificationPermission();
                  playChime();
                }
                await save({ notifyOnComplete });
              })()} />
            {preferences.notifyOnComplete && (
              <SettingRow label="Prøv varselet" detail="Spiller av lyden slik den høres når et svar blir ferdig.">
                <button type="button" className={outlineButtonClass} onClick={() => {
                  if (!playChime()) setNotice("Nettleseren kan ikke spille av lyd her.");
                }}><Bell size={14} aria-hidden="true" /> Spill av</button>
              </SettingRow>
            )}
            <NumberPreference label="Automatisk ferdigstilling etter antall dager" detail="Verdien 0 slår av automatisk ferdigstilling."
              value={settings.sidebarAutoSettleDays ?? 0} max={3650} disabled={busy}
              onSave={sidebarAutoSettleDays => save({ sidebarAutoSettleDays })} />
            <SwitchRow label="Ferdigstill tråder automatisk" checked={preferences.autoSettleOnMerge} disabled={busy}
              detail="Arkiverer tråden når den tilknyttede pull- eller merge-forespørselen er slått sammen."
              onChange={(autoSettleOnMerge) => void save({ autoSettleOnMerge })} />
          </SettingsCard>
        </div>
      );
      case "appearance": return <AppearanceSettings settings={settings} busy={busy} save={save} />;
      case "chat": return (
        <div className="t3-settings-stack">
          <SettingsCard>
            <SettingRow label="Standard tenkeinnsats" detail="Utgangspunktet for nye tråder. Agenter som ikke kan variere innsatsen, ignorerer valget.">
              <PanelSegments label="Standard tenkeinnsats" options={EFFORT_OPTIONS} value={preferences.defaultReasoningEffort}
                disabled={busy} onChange={(defaultReasoningEffort) => void save({ defaultReasoningEffort })} />
            </SettingRow>
            <SwitchRow label="Fold arbeidssteg automatisk" checked={preferences.autoFoldWork} disabled={busy}
              detail="Ferdige svar samler verktøykall og tenkning under «Jobbet i 42 s». Skru av for å vise alt utfoldet."
              onChange={(autoFoldWork) => void save({ autoFoldWork })} />
            <SwitchRow label="Enter sender melding" checked={preferences.enterToSend} disabled={busy}
              detail={preferences.enterToSend ? "Enter sender, og Shift+Enter gir ny linje."
                : "Ctrl/⌘+Enter sender, og Enter gir ny linje."}
              onChange={(enterToSend) => void save({ enterToSend })} />
            <SwitchRow label="Vis tokenantall" detail="Vis samlet tokenbruk i tråden." checked={settings.showTokenCounts ?? false}
              disabled={busy} onChange={showTokenCounts => void save({ showTokenCounts })} />
            <ConfigInput label="Tittelinstruksjoner" value={settings.threadTitleInstructions ?? ""} disabled={busy}
              detail="Bruk {title} for den foreslåtte tittelen og {project} for prosjektnavnet." placeholder="{project} · {title}"
              onSave={threadTitleInstructions => save({ threadTitleInstructions })} />
            <NumberPreference label="Automatisk komprimering" detail="Minutter uten aktivitet før eldre samtalekontekst forkortes. Verdien 0 slår av funksjonen."
              value={settings.idleCompactionMinutes ?? 0} max={10_080} disabled={busy}
              onSave={idleCompactionMinutes => save({ idleCompactionMinutes })} />
          </SettingsCard>
        </div>
      );
      case "shortcuts": return <KeybindingsSettings overrides={settings.keybindings} busy={busy} save={save} />;
      case "diffs": return <SettingsCard title="Diff og gjennomgang">
        <SettingRow label="Diffvisning">
          <PanelSegments label="Diffvisning" value={settings.diffLayout ?? "stacked"} disabled={busy}
            options={[["stacked", "Samlet"], ["split", "Side om side"]]} onChange={diffLayout => void save({ diffLayout })} />
        </SettingRow>
        <SwitchRow label="Linjebryting" detail="Vis hele linjen uten vannrett rulling." checked={settings.diffWordWrap ?? false}
          disabled={busy} onChange={diffWordWrap => void save({ diffWordWrap })} />
        <SwitchRow label="Skjul testfiler" detail="Skjul vanlige testfiler fra listen over endringer." checked={settings.diffHideTestFiles ?? false}
          disabled={busy} onChange={diffHideTestFiles => void save({ diffHideTestFiles })} />
      </SettingsCard>;
      case "tools": return <ToolsSettings projects={projects ?? []} disabledSkills={settings.disabledSkills ?? []} />;
      case "archive": return <ArchiveSettings projects={projects ?? []} threads={threads ?? []}
        timestampFormat={settings.timestampFormat} onDataChanged={onDataChanged} />;
      case "diagnostics": return <DiagnosticsSettings />;
      case "labs": return <SettingsCard title="Eksperimenter">
        <SwitchRow label="Tråddetaljer" detail="Vis sjekkpunkter, underagenter og tokenbruk for den aktive tråden."
          checked={settings.labs?.threadDetails ?? false} disabled={busy}
          onChange={threadDetails => void save({ labs: { ...settings.labs, threadDetails } })} />
      </SettingsCard>;
      case "providers": return (
        <ProvidersSection key={focusAgentId ?? ""} settings={settings} agents={agents} busy={busy} initialAgentId={focusAgentId}
          save={save} run={run}
          onProbeAgent={onProbeAgent} onAutoDetect={onAutoDetect} onAddProvider={() => setWizard({})}
          onOpenSetupWizard={(agentId) => setWizard({ agentId })} renderAgentIcon={renderAgentIcon} />
      );
      case "threads": return (
        <div className="t3-settings-stack">
          <SettingsCard>
            <SettingRow label="Standardagent" htmlFor={`${id}-default-agent`}
              detail="Brukes i nye tråder når prosjektet ikke har valgt en egen agent.">
              <select id={`${id}-default-agent`} className={selectClass} value={settings.defaultAgentId} disabled={busy}
                onChange={(event) => void save({ defaultAgentId: event.target.value })}>
                {agentOptions(undefined, settings.defaultAgentId || null)}
              </select>
            </SettingRow>
            <SettingRow label="Reserveagent" htmlFor={`${id}-fallback`}
              detail="Tar over når standardagenten når kvotegrensen eller feiler. Gjelder alle prosjekter uten egen reserve.">
              <select id={`${id}-fallback`} className={selectClass} value={settings.fallbackAgentId ?? ""} disabled={busy}
                onChange={(event) => void save({ fallbackAgentId: event.target.value || null })}>
                <option value="">Ingen</option>
                {agentOptions(settings.defaultAgentId, settings.fallbackAgentId)}
              </select>
            </SettingRow>
          </SettingsCard>
          <ThreadPreferences settings={settings} busy={busy} save={save} />
        </div>
      );
      case "projects": return (
        <ProjectsSection projects={projects} threads={threads} defaultPermissionMode={preferences.defaultPermissionMode}
          onUpdateProject={onUpdateProject} onOpenProjectSettings={onOpenProjectSettings} reportError={setError} />
      );
      case "source-control": return (
        <div className="t3-settings-stack">
          <SettingsCard>
            <SettingRow label="Standard editor" detail="Brukes av «Åpne i editor» i arbeidsområdet.">
              <EditorBrandIcon editor={preferences.defaultEditor} />
              <select aria-label="Standard editor" value={preferences.defaultEditor} disabled={busy} className={selectClass}
                onChange={event => void save({ defaultEditor: event.target.value as EditorId })}>
                {EDITOR_OPTIONS.map(([id, name]) => <option key={id} value={id}>{name}</option>)}
              </select>
            </SettingRow>
            <SettingRow label="Standard flettemetode">
              <PanelSegments label="Standard flettemetode" value={settings.mergeMethod ?? "merge"} disabled={busy}
                options={[["merge", "Flett"], ["squash", "Slå sammen commits"], ["rebase", "Rebase"]]} onChange={mergeMethod => void save({ mergeMethod })} />
            </SettingRow>
          </SettingsCard>
          <SettingsCard title="Git-leverandører">
            <p className="t3-muted">Agentic Code kjenner igjen disse vertene og lenker til gjennomganger. Legg til egne instanser for selvhostede tjenester.</p>
            <ul className={`${cardClass} divide-y divide-border`}>{gitHosts.filter(({ tier }) => tier === "primary").map(hostRow)}</ul>
            {gitHosts.some(({ tier }) => tier === "extra") && (
              <>
                <Disclosure open={showHosts || !!query} onToggle={() => {
                  setShowHosts(!showHosts);
                  if (showHosts && activeHost !== "gitea") setActiveHost(null);
                }} controls={`${id}-extra-hosts`}
                  label={showHosts ? "Skjul ekstra Git-leverandører" : `Flere Git-leverandører (${gitHosts.filter(({ tier }) => tier === "extra").length})`} />
                <ul id={`${id}-extra-hosts`} hidden={!showHosts && !query} className={`${cardClass} divide-y divide-border`}>
                  {gitHosts.filter(({ tier }) => tier === "extra").map(hostRow)}
                </ul>
              </>
            )}
          </SettingsCard>
        </div>
      );
      case "worktrees": return <div className="t3-settings-stack">
        <WorktreesSection preferences={preferences} save={save} />
        <SettingsCard title="Opprettelse og opprydding">
          <ConfigInput label="Mal for grennavn" detail="Bruk {prefix}, {title} og {id} i malen." value={settings.branchNamingTemplate ?? ""}
            placeholder="{prefix}{title}-{id}" disabled={busy}
            onSave={branchNamingTemplate => save({ branchNamingTemplate })} />
          <SwitchRow label="Automatisk opprydding" detail="Fjern ubrukte, rene arbeidstrær når siste tilknyttede tråd slettes."
            checked={settings.worktreeAutoPrune ?? false} disabled={busy} onChange={worktreeAutoPrune => void save({ worktreeAutoPrune })} />
          <SettingRow label="Oppsettsskript" detail="Kjøres i mappen når et nytt arbeidstre opprettes." stacked>
            <textarea key={settings.worktreeSetupScript} className={`${inputClass} min-h-24 w-full font-mono`} aria-label="Oppsettsskript"
              defaultValue={settings.worktreeSetupScript} disabled={busy}
              onBlur={event => { if (event.target.value !== (settings.worktreeSetupScript ?? "")) void save({ worktreeSetupScript: event.target.value }); }} />
          </SettingRow>
        </SettingsCard>
      </div>;
      case "storage": return <StorageSection settings={settings} projects={projects} threads={threads} onDataChanged={onDataChanged} />;
      case "about": return (
        <AboutSection appVersion={appVersion} agents={agents} busy={busy} onAutoDetect={onAutoDetect} run={run}
          renderAgentIcon={renderAgentIcon} />
      );
    }
  }

  return (
    <SettingsSearchContext.Provider value={query}>
      <div className="t3-settings" onKeyDown={(event) => {
        if (event.key !== "/" || event.ctrlKey || event.metaKey || event.altKey || isTextEntry(event.target) ||
            !(event.target instanceof Element) || event.target.closest("dialog") !== event.currentTarget.closest("dialog")) return;
        event.preventDefault();
        searchRef.current?.focus();
        searchRef.current?.select();
      }}>
        <nav ref={navRef} className="t3-settings-nav" aria-label="Innstillinger">
          <div className="t3-settings-search">
            <Search size={15} aria-hidden="true" />
            <input ref={searchRef} type="search" aria-label="Søk i innstillinger" placeholder="Søk" aria-keyshortcuts="/"
              data-escape-scope="" value={query} spellCheck={false} autoComplete="off"
              aria-controls={`${id}-content`}
              onChange={(event) => setQuery(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Enter" && results.length) { event.preventDefault(); openResult(results[0]); }
                if (event.key === "ArrowDown") {
                  event.preventDefault();
                  navRef.current?.querySelector<HTMLButtonElement>("[data-settings-nav]")?.focus();
                }
              }} />
            {query ? <button type="button" className="t3-icon-button t3-clear-settings-search" aria-label="Tøm søk" onClick={() => {
              setQuery(""); searchRef.current?.focus();
            }}><X size={14} /></button> : <kbd aria-hidden="true">/</kbd>}
          </div>
          {query.trim() ? <ul className="t3-settings-search-results" aria-label="Søketreff">
            {results.map(result => <li key={`${result.section.id}/${result.label}`}>
              <button type="button" data-settings-nav="" className="t3-settings-search-result" onClick={() => openResult(result)}
                onKeyDown={event => {
                  const buttons = [...(navRef.current?.querySelectorAll<HTMLButtonElement>("[data-settings-nav]") ?? [])];
                  const position = buttons.indexOf(event.currentTarget);
                  if (event.key === "ArrowUp" || event.key === "ArrowDown") {
                    event.preventDefault();
                    if (!position && event.key === "ArrowUp") searchRef.current?.focus();
                    else buttons[position + (event.key === "ArrowDown" ? 1 : -1)]?.focus();
                  }
                }}>
                <strong className="text-sm font-medium"><Highlight text={result.label} /></strong>
                <span className="t3-muted">{result.section.label}</span>
              </button>
            </li>)}
            {!results.length && <li className="t3-muted t3-settings-empty" role="status">Ingen treff for «{query.trim()}».</li>}
          </ul> : SETTINGS_GROUPS.map(group => <div key={group} role="group" aria-labelledby={`${id}-group-${group}`} className="t3-settings-group">
            <p id={`${id}-group-${group}`} className="t3-settings-group-label">{group}</p>
            <ul>{SETTINGS_SECTIONS.filter(meta => meta.group === group).map(meta => {
              const Icon = SECTION_ICONS[meta.id];
              return <li key={meta.id}>
                <button type="button" className="t3-settings-tab" data-settings-nav="" aria-current={meta.id === active ? "page" : undefined}
                  data-modal-initial={meta.id === active ? "" : undefined} onClick={() => selectSection(meta.id)} onKeyDown={navKey}>
                  <Icon size={16} aria-hidden="true" /><span>{meta.label}</span>
                </button>
              </li>;
            })}</ul>
          </div>)}
        </nav>
        <div className="t3-settings-main">
          <header className="t3-settings-header">
            <p className="t3-breadcrumb"><span>Innstillinger</span><span aria-hidden="true">/</span><strong>{activeMeta.label}</strong></p>
            <div className="ml-auto flex items-center gap-2">
              <button type="button" className={buttonClass} disabled={busy} onClick={() => setConfirmReset(true)}>Tilbakestill standarder</button>
            <button type="button" className="t3-icon-button" aria-label="Lukk innstillingene" onClick={onClose}>
              <X size={17} aria-hidden="true" />
            </button>
            </div>
          </header>
          <div id={`${id}-content`} ref={contentRef} className="t3-settings-content" role="region" aria-label={activeMeta.label}>
            {error && <p role="alert" className={`mb-4 ${errorClass}`}>{error}</p>}
            {notice && <p role="status" className="t3-notice">{notice}</p>}
            {content()}
          </div>
        </div>
        {confirmReset && <ModalFrame title="Tilbakestill innstillinger?" onClose={() => setConfirmReset(false)} widthClass="max-w-md">
          <div className="grid gap-3 p-5">
            <p>Gjenopprett standardvalg for appen, utseende, chat, Git og tastatursnarveier.</p>
            <div className="t3-panel-actions">
              <button className={buttonClass} onClick={() => setConfirmReset(false)}>Avbryt</button>
              <button className={primaryButtonClass} disabled={busy} onClick={() => void save({
                ...PREFERENCE_DEFAULTS, ...APPEARANCE_DEFAULTS, composerStyle: "roomy", sidebarGroupByProject: false,
                sidebarSeparateWorking: true, sidebarAutoSettleDays: 0, showTokenCounts: false,
                threadTitleInstructions: "", idleCompactionMinutes: 0, diffLayout: "stacked", diffWordWrap: false,
                diffHideTestFiles: false, keybindings: {}, snoozePresets: [60, 240, 1440],
                mergeMethod: "merge", branchNamingTemplate: "", worktreeAutoPrune: false, worktreeSetupScript: "", labs: {},
              }).then(ok => { if (ok) { writeDefaultPlanMode(false); setConfirmReset(false); } })}>Tilbakestill</button>
            </div>
          </div>
        </ModalFrame>}
        {wizard && <SetupWizard agents={agents} settings={settings} focusedAgentId={wizard.agentId}
          enabledAgentIds={settings.enabledAgents} fallbackAgentId={settings.fallbackAgentId}
          onClose={() => setWizard(null)} onAutoDetect={onAutoDetect} onProbeAgent={onProbeAgent}
          onToggleAgent={setAgentEnabled} onUpdateSettings={onUpdateSettings}
          onStart={(agentId) => {
            setFocusAgentId(agentId);
            setQuery("");
            setSection("providers");
            setWizard(null);
          }} renderAgentIcon={renderAgentIcon} />}
      </div>
    </SettingsSearchContext.Provider>
  );
}

function NumberPreference({ label, detail, value, max, disabled, onSave }: {
  label: string; detail: string; value: number; max: number; disabled: boolean; onSave: (value: number) => Promise<boolean>;
}) {
  const id = useId();
  return <SettingRow label={label} detail={detail} htmlFor={id}>
    <input id={id} key={value} className={`${inputClass} w-24`} type="number" min={0} max={max} step={1} defaultValue={value} disabled={disabled}
      onBlur={event => {
        const input = event.currentTarget;
        const next = input.valueAsNumber;
        if (input.validity.valid && Number.isInteger(next) && next !== value) void onSave(next);
      }} onKeyDown={event => { if (event.key === "Enter") event.currentTarget.blur(); }} />
  </SettingRow>;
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
