import { useEffect, useRef, useState } from "react";
import { Check, CircleAlert, X } from "lucide-react";
import { AddProjectModal } from "./components/AddProjectModal.tsx";
import { AgentBrandIcon, GitHostBrandIcon } from "./components/BrandIcons.tsx";
import { CommandPalette, type PaletteActionId } from "./components/CommandPalette.tsx";
import { Composer } from "./components/Composer.tsx";
import { DraftHero } from "./components/DraftHero.tsx";
import { LinkReviewModal } from "./components/LinkReviewModal.tsx";
import { ProjectSettingsModal } from "./components/ProjectSettingsModal.tsx";
import { dangerButtonClass, ModalFrame, outlineButtonClass, SettingsModal, type RenderAgentIcon, type RenderGitHostIcon } from "./components/SettingsModal.tsx";
import { SetupWizard } from "./components/SetupWizard.tsx";
import { Sidebar, useNarrowSidebar } from "./components/Sidebar.tsx";
import { Timeline } from "./components/Timeline.tsx";
import { TopBar } from "./components/TopBar.tsx";
import { UsageView } from "./components/UsageView.tsx";
import { FileExplorer, WorkspaceTerminal } from "./components/WorkspaceTools.tsx";
import { ThreadDetailsPanel } from "./components/ThreadDetailsPanel.tsx";
import { commandFor, type CommandId, type CommandScope } from "./lib/keybindings.ts";
import { WorkspaceGit } from "./components/WorkspaceGit.tsx";
import type { GitPanelView } from "./components/GitPanel.tsx";
import { useCompletionNotifier } from "./lib/notify.ts";
import { useAppStore } from "./state/store.tsx";

type Overlay = { kind: "settings" | "palette" | "add" }
  | { kind: "project" | "review" | "delete" | "details"; id: string }
  | { kind: "setup"; agentId?: string };

const renderAgentIcon: RenderAgentIcon = (brand, size) => <AgentBrandIcon brand={brand} size={size} />;
const renderGitHostIcon: RenderGitHostIcon = (icon, size) => <GitHostBrandIcon icon={icon} size={size} />;

export function App() {
  const store = useAppStore();
  const { agents, projects, threads, project, thread, settings, reportError } = store;
  const narrow = useNarrowSidebar();
  const [desktopSidebar, setDesktopSidebar] = useState(true);
  const [drawer, setDrawer] = useState(false);
  const [gitOpen, setGitOpen] = useState(false);
  const [filesOpen, setFilesOpen] = useState(false);
  const [terminalOpen, setTerminalOpen] = useState(false);
  const [findRequest, setFindRequest] = useState(0);
  const [gitView, setGitView] = useState<{ view: GitPanelView; at: number }>({ view: "surfaces", at: 0 });
  /** Opens the Git panel on a view; an open panel switches to it. */
  const openGit = (view: GitPanelView) => { setGitView({ view, at: Date.now() }); setFilesOpen(false); setGitOpen(true); };
  const toggleGit = () => gitOpen ? setGitOpen(false) : openGit("surfaces");
  const [usage, setUsage] = useState(false);
  const [overlay, setOverlay] = useState<Overlay | null>(null);
  const [toast, setToast] = useState<{ message: string; detail?: string; failed?: boolean; undo?: () => void } | null>(null);
  const [runningActionId, setRunningActionId] = useState<string | null>(null);
  const runningAction = useRef(false);
  const [deleting, setDeleting] = useState(false);
  const main = useRef<HTMLElement>(null);
  const restoredFocus = useRef<HTMLElement | null>(null);
  const restoreWorkspace = useRef(false);
  const sidebarOpen = narrow ? drawer : desktopSidebar;
  const settingsProject = overlay?.kind === "project" ? projects.find(p => p.id === overlay.id) : null;
  const targetThread = overlay?.kind === "delete" || overlay?.kind === "review" ? threads.find(t => t.id === overlay.id) : null;
  const notify = (message: string) => setToast({ message });
  useCompletionNotifier(threads, store.threadId, store.preferences.notifyOnComplete);

  useEffect(() => {
    if (!toast) return;
    const timeout = window.setTimeout(() => setToast(null), toast.undo ? 10000 : 3500);
    return () => window.clearTimeout(timeout);
  }, [toast]);

  useEffect(() => { if (!narrow) setDrawer(false); }, [narrow]);
  useEffect(() => {
    if (!project) { setGitOpen(false); setFilesOpen(false); setTerminalOpen(false); }
  }, [project]);
  useEffect(() => {
    if (overlay?.kind === "project" && !settingsProject ||
        (overlay?.kind === "delete" || overlay?.kind === "review") && !targetThread) setOverlay(null);
  }, [overlay, settingsProject, targetThread]);

  function show(next: Overlay) {
    if (!overlay) {
      restoredFocus.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
      restoreWorkspace.current = next.kind === "palette";
    }
    setDrawer(false);
    setOverlay(next);
  }

  function focusWorkspace() {
    const target = main.current?.querySelector<HTMLElement>("[data-composer-input]") ?? main.current;
    target?.focus({ preventScroll: true });
  }

  function focusAfterNavigation() {
    requestAnimationFrame(() => {
      if (!document.querySelector("dialog[open]")) focusWorkspace();
    });
  }

  function closeOverlay() {
    setOverlay(null);
    requestAnimationFrame(() => {
      if (document.querySelector("dialog[open]")) return;
      const trigger = restoredFocus.current;
      if (!restoreWorkspace.current && trigger?.isConnected && trigger.getClientRects().length) {
        trigger.focus({ preventScroll: true });
      } else focusWorkspace();
    });
  }

  function navigateWorkspace() {
    setUsage(false);
    setDrawer(false);
    focusAfterNavigation();
  }

  function newDraft(projectId?: string) {
    navigateWorkspace();
    setOverlay(null);
    store.newThread(projectId);
  }

  function openUsage() {
    setDrawer(false);
    setUsage(true);
    focusAfterNavigation();
    void store.refreshUsage().catch(reportError);
  }

  function closeGit() {
    setGitOpen(false);
    document.getElementById("git-toggle")?.focus();
  }

  function runCommand(action: CommandId) {
    switch (action) {
      case "palette": return show({ kind: "palette" });
      case "settings": return show({ kind: "settings" });
      case "new-thread": return newDraft();
      case "sidebar": return narrow ? setDrawer(value => !value) : setDesktopSidebar(value => !value);
      case "git-panel": return project ? toggleGit() : show({ kind: "add" });
      case "diff": if (project) return gitOpen && gitView.view === "diff" ? closeGit() : openGit("diff"); return;
      case "files": if (project) { setGitOpen(false); setFilesOpen(value => !value); } return;
      case "terminal": if (project) setTerminalOpen(value => !value); return;
      case "find-thread": if (thread) { setUsage(false); setFindRequest(value => value + 1); } return;
      case "pin-thread": if (thread) void store.updateThread(thread.id, { pinned: !thread.pinned }).catch(reportError); return;
      case "settle-thread":
        if (thread && !thread.archived && !store.running) {
          void store.updateThread(thread.id, { archived: true, unread: false }).then(() => {
            setToast({ message: "Tråden er arkivert.", undo: () => {
              setToast(null);
              void store.updateThread(thread.id, { archived: false, unread: thread.unread }).catch(reportError);
            } });
          }).catch(reportError);
        }
        return;
      case "model-picker":
      case "permissions": {
        const button = main.current?.querySelector<HTMLButtonElement>(`[data-command="${action}"]`);
        if (button && !button.disabled) { button.focus(); button.click(); }
        return;
      }
    }
  }

  useEffect(() => {
    function shortcut(event: KeyboardEvent) {
      if (event.defaultPrevented || event.repeat || event.isComposing) return;
      const modal = document.querySelector("dialog[open]:not(#workspace-sidebar)");
      if (overlay?.kind === "palette") {
        const command = commandFor(event, settings.keybindings, new Set<CommandScope>(["global"]));
        if (command?.id === "palette") { event.preventDefault(); closeOverlay(); }
        return;
      }
      if (overlay || modal) return;
      const scopes = new Set<CommandScope>(["global", "workspace"]);
      if (project && !drawer) scopes.add("project");
      if (thread && !usage && !drawer) scopes.add("thread");
      if (!drawer && main.current?.querySelector("[data-composer-input]")) scopes.add("composer");
      const command = commandFor(event, settings.keybindings, scopes);
      if (command) {
        event.preventDefault();
        runCommand(command.id);
      } else if (event.key === "Escape" && !event.altKey && !event.ctrlKey && !event.metaKey && !event.shiftKey
        && !store.pendingApproval && gitOpen && !drawer && !document.querySelector('[aria-haspopup="dialog"][aria-expanded="true"], [data-overflow]')) {
        event.preventDefault();
        closeGit();
      }
    }
    window.addEventListener("keydown", shortcut, true);
    return () => window.removeEventListener("keydown", shortcut, true);
  });

  function paletteAction(action: PaletteActionId) {
    switch (action) {
      case "setup": return show({ kind: "setup" });
      case "usage": return openUsage();
      case "details": if (thread) show({ kind: "details", id: thread.id }); return;
      case "toggle-theme": {
        const mode = settings.theme;
        const dark = mode === "dark" || mode === "system" && matchMedia("(prefers-color-scheme: dark)").matches;
        void store.updateSettings({ theme: dark ? "light" : "dark" }).catch(reportError);
        return;
      }
      default: return runCommand(action);
    }
  }

  async function runProjectAction(actionId: string) {
    if (!project || runningAction.current) return;
    runningAction.current = true;
    setRunningActionId(actionId);
    try {
      const result = await store.client.runProjectAction(project.id, actionId, thread?.id);
      const failed = result.exitCode !== 0;
      const duration = result.durationMs < 100 ? "<0,1 s" : `${new Intl.NumberFormat("nb-NO", { maximumFractionDigits: 1 }).format(result.durationMs / 1000)} s`;
      const output = (failed ? result.stderr.trim() || result.stdout.trim() : result.stdout.trim() || result.stderr.trim())
        .split(/\r?\n/).at(-1) ?? "";
      const detail = output.length > 160 ? `${output.slice(0, 157)}…` : output;
      const status = failed ? `Avsluttet med kode ${result.exitCode}` : "Fullført";
      setToast({ message: `${result.name} · ${status} · ${duration}`, detail, failed });
      store.refreshGit();
    } catch (error) {
      setToast({ message: "Kunne ikke kjøre prosjekthandlingen", detail: error instanceof Error ? error.message : undefined, failed: true });
    } finally {
      runningAction.current = false;
      setRunningActionId(null);
    }
  }

  const git = project && <WorkspaceGit key={`${project.id}/${thread?.id ?? ""}`} project={project} notify={notify} viewRequest={gitView}
    onRunProjectAction={runProjectAction} runningActionId={runningActionId}
    onOpenWorktreeThread={async (worktree) => {
      await store.openWorktreeThread(worktree.path, worktree.branch);
      setGitOpen(false);
      navigateWorkspace();
    }}
    onLinkReview={() => { if (thread) show({ kind: "review", id: thread.id }); }} />;

  const notification = <div role="status" aria-live="polite" className="pointer-events-none fixed top-14 right-4 z-50 max-w-[min(26rem,calc(100%-2rem))]">
    {toast && <div className="flex items-start gap-2 rounded-lg border border-border bg-surface px-3 py-2 text-sm shadow-popover">
      {toast.failed ? <CircleAlert size={15} className="mt-0.5 shrink-0 text-[var(--danger)]" />
        : <Check size={15} className="mt-0.5 shrink-0 text-accent" />}
      <div className="min-w-0 [overflow-wrap:anywhere]">
        <p>{toast.message}</p>
        {toast.detail && <p className="mt-0.5 text-xs text-muted">{toast.detail}</p>}
      </div>
      {toast.undo && <button type="button" onClick={toast.undo} className="pointer-events-auto rounded px-2 font-medium text-accent-fg">Angre</button>}
      <button aria-label="Lukk varsel" onClick={() => setToast(null)} className="pointer-events-auto shrink-0 rounded p-1 text-muted"><X size={14} /></button>
    </div>}
  </div>;

  return <div className="flex h-dvh overflow-hidden bg-background text-foreground">
    <Sidebar open={sidebarOpen} onClose={() => narrow ? setDrawer(false) : setDesktopSidebar(false)}
      onNavigate={navigateWorkspace} onOpenUsage={openUsage} onAddProject={() => show({ kind: "add" })}
      onOpenSettings={() => show({ kind: "settings" })} onOpenSetup={() => show({ kind: "setup" })}
      onOpenProjectSettings={p => show({ kind: "project", id: p.id })} onOpenCommandPalette={() => show({ kind: "palette" })}
      onToggleGitPanel={() => project ? toggleGit() : show({ kind: "add" })} gitPanelOpen={gitOpen} usageOpen={usage}
      onDeleteThread={t => show({ kind: "delete", id: t.id })} />
    <div className="flex min-w-0 flex-1 flex-col">
      <TopBar sidebarOpen={sidebarOpen} usageOpen={usage} onToggleSidebar={() => narrow ? setDrawer(!drawer) : setDesktopSidebar(!desktopSidebar)}
        gitPanelOpen={gitOpen} onToggleGitPanel={toggleGit}
        onRunProjectAction={runProjectAction} runningActionId={runningActionId}
        onOpenLinkReview={t => show({ kind: "review", id: t.id })} onDeleteThread={t => show({ kind: "delete", id: t.id })}
        onRegenerateTitle={async t => { await store.regenerateTitle(t.id); notify("Trådtittelen er oppdatert"); }}
        onNewThread={() => newDraft(project?.id)} onOpenProjectSettings={project ? () => show({ kind: "project", id: project.id }) : undefined} />
      <div className="flex min-h-0 flex-1">
        <main ref={main} tabIndex={-1} className="@container flex min-w-0 flex-1 flex-col">
          {usage ? <div className="min-h-0 flex-1 overflow-auto">
            <UsageView usage={store.usage} agents={agents} renderAgentIcon={renderAgentIcon} onBack={navigateWorkspace} />
          </div> : <div className={thread ? "flex min-h-0 flex-1 flex-col" : "flex min-h-0 flex-1 flex-col overflow-y-auto"}>
            <div className={thread ? "contents" : "my-auto w-full py-8"}>
              {thread ? <Timeline findRequest={findRequest} onOpenThread={id => { store.selectThread(id); navigateWorkspace(); }} onOpenDiff={project ? () => openGit("diff") : undefined} /> : <DraftHero onOpenSetup={agentId => show({ kind: "setup", agentId })}
                onOpenProjects={() => show({ kind: "add" })} onOpenProjectSettings={p => show({ kind: "project", id: p.id })} />}
              {(thread || (!store.loading && store.data)) && <Composer className={thread ? "pt-2 pb-5" : ""}
                onAddProject={() => show({ kind: "add" })} onOpenSetup={() => show({ kind: "setup" })}
                onOpenGitPanel={project ? () => openGit("diff") : undefined} />}
            </div>
          </div>}
          {terminalOpen && project && <WorkspaceTerminal key={`${project.id}/${thread?.id ?? ""}`} project={project} thread={thread} onClose={() => setTerminalOpen(false)} />}
        </main>
        {filesOpen && project && !narrow && <div className="w-[min(34%,26rem)] min-w-64">
          <FileExplorer key={`${project.id}/${thread?.id ?? ""}`} project={project} thread={thread} onClose={() => setFilesOpen(false)} />
        </div>}
        {gitOpen && !narrow && <div className="w-[min(34%,26rem)] min-w-64">{git}</div>}
      </div>
    </div>
    {gitOpen && narrow && <ModalFrame title="Git-panel" onClose={closeGit} widthClass="max-w-lg">
      <div className="h-[min(70dvh,40rem)]">{git}</div>
      {notification}
    </ModalFrame>}
    {filesOpen && project && narrow && <ModalFrame title="Filutforsker" widthClass="max-w-lg" onClose={() => setFilesOpen(false)}>
      <div className="h-[min(70dvh,40rem)]"><FileExplorer key={`${project.id}/${thread?.id ?? ""}`} project={project} thread={thread} onClose={() => setFilesOpen(false)} /></div>
    </ModalFrame>}
    {overlay?.kind === "details" && <ThreadDetailsPanel threadId={overlay.id} agents={agents} onClose={closeOverlay}
      onSelect={id => { closeOverlay(); store.selectThread(id); navigateWorkspace(); }} />}
    <CommandPalette settingsKeybindings={settings.keybindings} hasProject={!!project} hasThread={!!thread}
      canShowDetails={!!settings.labs?.threadDetails} open={overlay?.kind === "palette"} onClose={closeOverlay} onAction={paletteAction}
      projects={projects} threads={threads} agents={agents} renderAgentIcon={renderAgentIcon}
      onSelectProject={newDraft} onSelectThread={id => { store.selectThread(id); navigateWorkspace(); }}
      onSelectAgent={id => {
        if (!store.readyAgents.some(agent => agent.id === id)) return show({ kind: "setup", agentId: id });
        setUsage(false);
        void store.chooseModel(id, null).catch(reportError);
      }} />
    {overlay?.kind === "add" && <AddProjectModal onClose={closeOverlay} onCreate={async path => {
      const created = await store.createProject({ path });
      setUsage(false);
      notify(`Prosjekt lagt til · ${created.name}`);
    }} />}
    {overlay?.kind === "settings" && <SettingsModal settings={settings} agents={agents} gitHosts={store.data?.gitHosts}
      projects={projects} threads={threads} appVersion={store.data?.version}
      renderAgentIcon={renderAgentIcon} renderGitHostIcon={renderGitHostIcon} onClose={closeOverlay}
      onUpdateSettings={store.updateSettings} onProbeAgent={store.probeAgent} onAutoDetect={store.autoDetectAgents}
      onOpenSetupWizard={agentId => show({ kind: "setup", agentId })}
      onOpenProjectSettings={id => show({ kind: "project", id })}
      onUpdateProject={(id, patch) => store.updateProject(id, patch)} onDataChanged={store.refresh} />}
    {overlay?.kind === "setup" && <SetupWizard agents={agents} settings={settings} focusedAgentId={overlay.agentId} enabledAgentIds={settings.enabledAgents}
      fallbackAgentId={settings.fallbackAgentId} onUpdateSettings={store.updateSettings}
      renderAgentIcon={renderAgentIcon} onClose={closeOverlay} onProbeAgent={store.probeAgent} onAutoDetect={store.autoDetectAgents}
      onToggleAgent={(id, enabled) => store.updateSettings({ enabledAgents: enabled ? [...new Set([...settings.enabledAgents, id])] : settings.enabledAgents.filter(item => item !== id) })}
      onStart={() => newDraft()} />}
    {settingsProject && <ProjectSettingsModal project={settingsProject} agents={agents} appDefaultAgentId={settings.defaultAgentId}
      renderAgentIcon={renderAgentIcon} onClose={closeOverlay} onUpdateProject={patch => store.updateProject(settingsProject.id, patch)}
      onDeleteProject={async () => { await store.deleteProject(settingsProject.id); notify("Prosjektet er fjernet"); }} />}
    {overlay?.kind === "review" && targetThread && <LinkReviewModal customGitHosts={settings.customGitHosts}
      gitHosts={store.data?.gitHosts} renderGitHostIcon={renderGitHostIcon} onClose={closeOverlay}
      onLinkReview={async url => { await store.linkReview(targetThread.id, url); notify("Gjennomgangen er tilknyttet"); }} />}
    {overlay?.kind === "delete" && targetThread && <ModalFrame title="Slett tråden?" onClose={closeOverlay} widthClass="max-w-md">
      <div className="grid gap-4 p-5"><p className="text-sm">Tråden «{targetThread.title}» og meldingene slettes permanent.</p>
        <div className="flex justify-end gap-2"><button className={outlineButtonClass} onClick={closeOverlay}>Avbryt</button>
          <button disabled={deleting || !!targetThread.running} className={dangerButtonClass} onClick={async () => {
            setDeleting(true);
            try { await store.deleteThread(targetThread.id); closeOverlay(); notify("Tråden er slettet"); }
            catch (error) { reportError(error); closeOverlay(); }
            finally { setDeleting(false); }
          }}>Slett tråden</button></div></div>
    </ModalFrame>}
    {!(gitOpen && narrow) && notification}
  </div>;
}
