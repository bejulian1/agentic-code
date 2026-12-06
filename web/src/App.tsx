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
import { ThreadDetailsPanel } from "./components/ThreadDetailsPanel.tsx";
import { ThreadDetailsCard } from "./components/ThreadDetailsCard.tsx";
import { RightPanel, type SurfaceContext } from "./components/RightPanel.tsx";
import { ReviewsView, type ReviewsMode } from "./components/ReviewsView.tsx";
import { commandFor, type CommandId, type CommandScope } from "./lib/keybindings.ts";
import { canTravel, emptyHistory, travel, visit } from "./lib/navigation.ts";
import { detectProjectIcon } from "./lib/project-icon.ts";
import type { SlashCommand } from "./lib/composer-suggest.ts";
import { useCompletionNotifier } from "./lib/notify.ts";
import { useRightPanel, type SurfaceKind } from "./state/right-panel.ts";
import { useAppStore } from "./state/store.tsx";

type Overlay = { kind: "settings" | "palette" | "add" }
  | { kind: "project" | "review" | "delete" | "details"; id: string; focus?: "icon" }
  | { kind: "setup"; agentId?: string };

const renderAgentIcon: RenderAgentIcon = (brand, size) => <AgentBrandIcon brand={brand} size={size} />;
const renderGitHostIcon: RenderGitHostIcon = (icon, size) => <GitHostBrandIcon icon={icon} size={size} />;

export function App() {
  const store = useAppStore();
  const { agents, projects, threads, project, thread, settings, reportError } = store;
  const narrow = useNarrowSidebar();
  const [desktopSidebar, setDesktopSidebar] = useState(true);
  const [drawer, setDrawer] = useState(false);
  const [findRequest, setFindRequest] = useState(0);
  const [usage, setUsage] = useState(false);
  const [reviews, setReviews] = useState<ReviewsMode | null>(null);
  const [detailsOpen, setDetailsOpen] = useState(false);
  const [workspaceFocus, setWorkspaceFocus] = useState<{ focus: "scripts" | "commit" | null; at: number }>({ focus: null, at: 0 });
  const openWorkspace = (focus: "scripts" | "commit" | null) => { panel.open({ kind: "workspace" }); if (focus) setWorkspaceFocus({ focus, at: Date.now() }); };
  const [history, setHistory] = useState(emptyHistory);
  const travelling = useRef(false);
  // One right panel per thread (`thread/<id>`) or per project draft (`draft/<projectId>`). A thread that was just
  // created from a draft inherits the draft's tabs, so a diff or terminal opened before sending stays put.
  const panelKey = thread ? `thread/${thread.id}` : project ? `draft/${project.id}` : "none";
  const previousKey = useRef(panelKey);
  const adopt = thread && previousKey.current === `draft/${thread.projectId}` && Date.now() - thread.createdAt < 30_000 ? previousKey.current : null;
  const panel = useRightPanel(panelKey, adopt);
  useEffect(() => { previousKey.current = panelKey; }, [panelKey]);
  const panelOpen = !!project && panel.state.open;
  const activeKind = panel.state.surfaces.find((surface) => surface.id === panel.state.activeId)?.kind ?? null;
  /** Opens a surface, or closes the panel when that surface is already in front (toggle shortcuts). */
  const toggleSurface = (kind: SurfaceKind) => panelOpen && activeKind === kind ? closePanel() : panel.open({ kind });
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
  useEffect(() => { if (!thread) setDetailsOpen(false); }, [thread?.id]);
  useEffect(() => {
    if (!store.threadId) return;
    if (travelling.current) { travelling.current = false; return; }
    setHistory((current) => visit(current, store.threadId!));
  }, [store.threadId]);
  const threadExists = (id: string) => threads.some((entry) => entry.id === id);
  function go(delta: -1 | 1) {
    const next = travel(history, delta, threadExists);
    if (next === history) return;
    travelling.current = true;
    setHistory(next);
    store.selectThread(next.entries[next.index]);
    navigateWorkspace();
  }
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
    setReviews(null);
    setDrawer(false);
    focusAfterNavigation();
  }

  function openThread(id: string) {
    store.selectThread(id);
    navigateWorkspace();
  }

  function closePanel() {
    panel.setOpen(false);
    document.getElementById("git-toggle")?.focus();
  }

  function openReviews(mode: ReviewsMode) {
    setDrawer(false);
    setUsage(false);
    setReviews(mode);
    focusAfterNavigation();
  }

  function newDraft(projectId?: string) {
    navigateWorkspace();
    setOverlay(null);
    store.newThread(projectId);
  }

  function openUsage() {
    setDrawer(false);
    setReviews(null);
    setUsage(true);
    focusAfterNavigation();
    void store.refreshUsage().catch(reportError);
  }

  function runCommand(action: CommandId) {
    switch (action) {
      case "palette": return show({ kind: "palette" });
      case "settings": return show({ kind: "settings" });
      case "new-thread": return newDraft();
      case "sidebar": return narrow ? setDrawer(value => !value) : setDesktopSidebar(value => !value);
      case "git-panel": return project ? panelOpen ? closePanel() : panel.setOpen(true) : show({ kind: "add" });
      case "diff": if (project) toggleSurface("diff"); return;
      case "files": if (project) toggleSurface("files"); return;
      case "terminal": if (project) toggleSurface("terminal"); return;
      case "find-thread": if (thread) { setUsage(false); setReviews(null); setFindRequest(value => value + 1); } return;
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
      const target = event.target instanceof HTMLElement ? event.target : null;
      const typing = !!target?.closest("input, textarea, select, [contenteditable=true]");
      if (command) {
        event.preventDefault();
        runCommand(command.id);
      } else if (event.altKey && !event.ctrlKey && !event.metaKey && !event.shiftKey && !typing && (event.key === "ArrowLeft" || event.key === "ArrowRight")) {
        event.preventDefault();
        go(event.key === "ArrowLeft" ? -1 : 1);
      } else if (event.key === "Escape" && !event.altKey && !event.ctrlKey && !event.metaKey && !event.shiftKey && !store.pendingApproval && !drawer
        && !document.querySelector('[aria-haspopup="dialog"][aria-expanded="true"], [aria-haspopup="menu"][aria-expanded="true"], [data-overflow], [aria-modal="true"]')
        && !target?.closest("[data-shortcut-scope], .t3-terminal-surface, [role=search]")) {
        // The right panel and the details card are their own shortcut scopes and close themselves on Escape (bubble
        // phase, after inner inputs such as the file search had a chance to clear first). From the main column,
        // Escape closes the details card; it never reaches Composer's stop() because it is prevented here.
        if (detailsOpen) { event.preventDefault(); setDetailsOpen(false); document.getElementById("details-toggle")?.focus(); }
      }
    }
    window.addEventListener("keydown", shortcut, true);
    return () => window.removeEventListener("keydown", shortcut, true);
  });

  function paletteAction(action: PaletteActionId) {
    switch (action) {
      case "setup": return show({ kind: "setup" });
      case "usage": return openUsage();
      case "details": if (thread) setDetailsOpen(true); return;
      case "workspace": if (project) openWorkspace(null); return;
      case "scripts": if (project) openWorkspace("scripts"); return;
      case "prs": return openReviews("prs");
      case "issues": return openReviews("issues");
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

  const surfaceContext: SurfaceContext = {
    notify,
    openWorktreeThread: async (worktree) => {
      await store.openWorktreeThread(worktree.path, worktree.branch);
      navigateWorkspace();
    },
    linkReview: () => { if (thread) show({ kind: "review", id: thread.id }); },
    attachFile: (path) => {
      const mention = /\s/.test(path) ? `@"${path}"` : `@${path}`;
      store.setDraftText(`${store.draftText.trimEnd()}${store.draftText.trim() ? " " : ""}${mention} `);
      if (narrow) panel.setOpen(false);
      focusAfterNavigation();
    },
    openThread,
    openProjectSettings: () => { if (project) show({ kind: "project", id: project.id }); },
  };

  function slashCommand(id: SlashCommand["id"]) {
    switch (id) {
      case "diff": case "files": case "terminal": if (project) panel.open({ kind: id }); return;
      case "details": if (thread) setDetailsOpen(true); return;
      case "settings": return show({ kind: "settings" });
      case "clear": return newDraft(project?.id);
      case "fork": if (thread) void store.client.forkThread(thread.id, {}).then((created) => { notify("Tråden er forgrenet"); openThread(created.id); }, reportError); return;
      default: return;
    }
  }

  const liveChildren = thread ? threads.filter((entry) => entry.parentThreadId === thread.id && (entry.running || entry.awaitingApproval)).length : 0;

  // Above the narrow sheet (z 60/61) so toasts and their «Angre» button stay readable and clickable.
  const notification = <div role="status" aria-live="polite" className="pointer-events-none fixed top-14 right-4 z-[70] max-w-[min(26rem,calc(100%-2rem))]">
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
      usageOpen={usage} onOpenReviews={openReviews} reviewsOpen={reviews}
      history={{ canBack: canTravel(history, -1, threadExists), canForward: canTravel(history, 1, threadExists), back: () => go(-1), forward: () => go(1) }}
      onDeleteThread={t => show({ kind: "delete", id: t.id })} />
    <div className="flex min-w-0 flex-1 flex-col">
      <TopBar sidebarOpen={sidebarOpen} usageOpen={usage} onToggleSidebar={() => narrow ? setDrawer(!drawer) : setDesktopSidebar(!desktopSidebar)}
        gitPanelOpen={panelOpen} onToggleGitPanel={() => panelOpen ? closePanel() : panel.setOpen(true)}
        detailsOpen={detailsOpen} onToggleDetails={() => setDetailsOpen(!detailsOpen)} liveChildren={liveChildren}
        onRunProjectAction={runProjectAction} runningActionId={runningActionId}
        onOpenLinkReview={t => show({ kind: "review", id: t.id })} onDeleteThread={t => show({ kind: "delete", id: t.id })}
        onRegenerateTitle={async t => { await store.regenerateTitle(t.id); notify("Trådtittelen er oppdatert"); }}
        onNewThread={() => newDraft(project?.id)} onOpenProjectSettings={project ? () => show({ kind: "project", id: project.id }) : undefined} />
      <div className="flex min-h-0 flex-1">
        <main ref={main} tabIndex={-1} className="@container relative flex min-w-0 flex-1 flex-col" hidden={panelOpen && panel.state.maximized && !narrow}>
          {usage ? <div className="min-h-0 flex-1 overflow-auto">
            <UsageView usage={store.usage} agents={agents} renderAgentIcon={renderAgentIcon} onBack={navigateWorkspace} />
          </div> : reviews ? <div className="min-h-0 flex-1 overflow-auto">
            <ReviewsView mode={reviews} onModeChange={setReviews} onBack={navigateWorkspace} onOpenThread={openThread} />
          </div> : <div className={thread ? "flex min-h-0 flex-1 flex-col" : "flex min-h-0 flex-1 flex-col overflow-y-auto"}>
            <div className={thread ? "contents" : "my-auto w-full py-8"}>
              {thread ? <Timeline findRequest={findRequest} onOpenThread={openThread}
                onOpenDiff={project ? () => panel.open({ kind: "diff" }) : undefined}
                onOpenSubagent={(id, title) => panel.open({ kind: "thread", resource: id, title })}
                onRewound={(text) => { store.setDraftText(text); notify("Tråden er spolt tilbake"); focusAfterNavigation(); }}
                onForked={(created) => { notify("Tråden er forgrenet"); openThread(created.id); }} />
                : <DraftHero onOpenSetup={agentId => show({ kind: "setup", agentId })}
                  onOpenProjects={() => show({ kind: "add" })} onOpenProjectSettings={p => show({ kind: "project", id: p.id })} />}
              {(thread || (!store.loading && store.data)) && <Composer className={thread ? "pt-2 pb-5" : ""}
                onAddProject={() => show({ kind: "add" })} onOpenSetup={() => show({ kind: "setup" })}
                onOpenGitPanel={project ? () => panel.open({ kind: "diff" }) : undefined} onSlashCommand={slashCommand} />}
            </div>
          </div>}
          {detailsOpen && thread && project && !usage && !reviews && <ThreadDetailsCard key={thread.id} project={project} thread={thread} notify={notify}
            onClose={() => { setDetailsOpen(false); document.getElementById("details-toggle")?.focus(); }}
            onOpenDiff={() => panel.open({ kind: "diff" })}
            onOpenWorkspace={openWorkspace}
            onOpenSubagent={(id, title) => panel.open({ kind: "thread", resource: id, title })}
            onOpenThread={(id) => { setDetailsOpen(false); openThread(id); }}
            onDelegate={() => show({ kind: "details", id: thread.id })} />}
        </main>
        {panelOpen && project && <RightPanel key={panelKey} controller={panel} project={project} thread={thread} narrow={narrow}
          context={surfaceContext} onClose={closePanel} workspaceFocus={workspaceFocus} />}
      </div>
    </div>
    {overlay?.kind === "details" && <ThreadDetailsPanel threadId={overlay.id} agents={agents} onClose={closeOverlay}
      onSelect={id => { closeOverlay(); store.selectThread(id); navigateWorkspace(); }} />}
    <CommandPalette settingsKeybindings={settings.keybindings} hasProject={!!project} hasThread={!!thread}
      canShowDetails open={overlay?.kind === "palette"} onClose={closeOverlay} onAction={paletteAction}
      projects={projects} threads={threads} agents={agents} renderAgentIcon={renderAgentIcon}
      onSelectProject={newDraft} onSelectThread={openThread}
      onSelectAgent={id => {
        if (!store.readyAgents.some(agent => agent.id === id)) return show({ kind: "setup", agentId: id });
        setUsage(false);
        void store.chooseModel(id, null).catch(reportError);
      }} />
    {overlay?.kind === "add" && <AddProjectModal onClose={closeOverlay} onCreate={async path => {
      const created = await store.createProject({ path });
      setUsage(false);
      notify(`Prosjekt lagt til · ${created.name}`);
      // Pick a stack icon from the project files; the monogram stays when nothing is recognised.
      if (!created.icon) void detectProjectIcon(store.client, created.id)
        .then((icon) => icon ? store.updateProject(created.id, { icon }) : undefined).catch(() => {});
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
    {notification}
  </div>;
}
