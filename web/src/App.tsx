import { useEffect, useRef, useState } from "react";
import { Check, CircleAlert, X } from "lucide-react";
import { AddProjectModal } from "./components/AddProjectModal.tsx";
import { AgentBrandIcon, GitHostBrandIcon } from "./components/BrandIcons.tsx";
import { BottomTerminalDrawer, readDrawerOpen, writeDrawerOpen } from "./components/BottomTerminalDrawer.tsx";
import { CommandPalette, type PaletteActionId } from "./components/CommandPalette.tsx";
import { Composer } from "./components/Composer.tsx";
import { DraftHero } from "./components/DraftHero.tsx";
import { ProjectPickerModal } from "./components/ProjectPickerModal.tsx";
import { LinkReviewModal } from "./components/LinkReviewModal.tsx";
import { ProjectSettingsModal } from "./components/ProjectSettingsModal.tsx";
import { dangerButtonClass, ModalFrame, outlineButtonClass, SettingsModal, type RenderAgentIcon, type RenderGitHostIcon } from "./components/SettingsModal.tsx";
import { AddProviderWizardV2, CATALOG_REGISTRY_AGENTS, providerKindForAgentId } from "./components/settings/AddProviderWizardV2.tsx";
import { legacyOverridesV2 } from "./components/settings/keybindings-v2-model.ts";
import { Sidebar, useNarrowSidebar } from "./components/Sidebar.tsx";
import { Timeline } from "./components/Timeline.tsx";
import { TopBar } from "./components/TopBar.tsx";
import { UsageView } from "./components/UsageView.tsx";
import { ThreadDetailsPanel } from "./components/ThreadDetailsPanel.tsx";
import { ThreadDetailsCard } from "./components/ThreadDetailsCard.tsx";
import { RightPanel, type SurfaceContext } from "./components/RightPanel.tsx";
import { ReviewsView, type ReviewsMode } from "./components/ReviewsView.tsx";
import { FileLinks, workspaceRelativePath, type OpenFileReference } from "./components/RichMarkdown.tsx";
import type { CommandId } from "./lib/keybindings.ts";
import { commandForV2, threadJumpIndex, type ShortcutContext } from "./lib/keybindings-v2-dispatch.ts";
import { applyLiveAppearance } from "./lib/live-appearance.ts";
import { createProviderFromDraft, wireInstanceToDraft } from "./lib/provider-instances.ts";
import { editorLink, resolvePreferences, type SettingsSectionId } from "./lib/settings-compat.ts";
import { canTravel, emptyHistory, travel, visit } from "./lib/navigation.ts";
import { detectProjectIcon } from "./lib/project-icon.ts";
import type { SlashCommandIdV2 } from "./lib/follow-up.ts";
import { useCompletionNotifier } from "./lib/notify.ts";
import { COMPOSER_SUBMIT_EVENT } from "./lib/composer-commands.ts";
import { installUnloadGuard } from "./lib/dirty-files.ts";
import { EXTERNAL_LINK_ERROR_EVENT, openExternal } from "./lib/external-link.ts";
import { autoOpenPanelsAfterTurn } from "./lib/pr-detail.ts";
import { adoptTerminalScope, terminalScopeKey } from "./lib/terminal-sessions.ts";
import { useRightPanel, type SurfaceKind } from "./state/right-panel.ts";
import { useAppStore } from "./state/store.tsx";

import type { AuthView } from "./components/ProviderSettings.tsx";

type Overlay = { kind: "palette" | "add" }
  | { kind: "projects"; from?: "palette" }
  | { kind: "settings"; section?: SettingsSectionId; agentId?: string; session?: AuthView }
  | { kind: "project" | "review" | "delete" | "details"; id: string; focus?: "icon" | "folder" }
  | { kind: "setup"; agentId?: string };

const renderAgentIcon: RenderAgentIcon = (brand, size) => <AgentBrandIcon brand={brand} size={size} />;
const renderGitHostIcon: RenderGitHostIcon = (icon, size) => <GitHostBrandIcon icon={icon} size={size} />;

const LEGACY_COMMANDS = new Set<string>(["palette", "settings", "new-thread", "sidebar", "git-panel", "diff", "files", "terminal",
  "find-thread", "pin-thread", "settle-thread", "model-picker", "permissions"]);
const THREAD_COMMANDS = new Set(["find-thread", "pin-thread", "settle-thread", "archive-thread", "pr-copy-number", "pr-copy-link"]);
const PROJECT_COMMANDS = new Set(["diff", "files", "terminal", "file-picker", "project-search", "right-panel-new"]);
const COMPOSER_COMMANDS = new Set(["model-picker", "permissions", "queue-edit-last", "composer-steer-inverse"]);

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
  const [bottomTerminal, setBottomTerminal] = useState(readDrawerOpen);
  const toggleBottomTerminal = (open = !bottomTerminal) => { setBottomTerminal(open); writeDrawerOpen(open); };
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
  // The draft's shells move with its tabs (idempotent; in render so the thread's terminal views see them at once).
  if (adopt && thread) {
    adoptTerminalScope(terminalScopeKey(thread.projectId), terminalScopeKey(thread.projectId, thread.id),
      (id) => store.client.adoptTerminal(id, thread.id));
  }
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
  /** «Generer tittel på nytt» from the top-bar title menu and the sidebar thread menu. */
  const regenerateTitle = async (t: { id: string }) => { await store.regenerateTitle(t.id); notify("Trådtittelen er oppdatert"); };
  useCompletionNotifier(threads, store.threadId, store.preferences.notifyOnComplete);
  useEffect(() => {
    if (!settings.screenReaderWindowTitle || !thread) return;
    const original = document.title;
    const status = thread.awaitingApproval ? "Venter på godkjenning" : thread.running ? "Jobber"
      : thread.lastStatus === "done" ? "Ferdig" : thread.lastStatus === "error" ? "Feilet" : thread.lastStatus === "stopped" ? "Stoppet" : "Klar";
    document.title = `${status} · ${thread.title} · Agentic Code`;
    return () => { document.title = original; };
  }, [settings.screenReaderWindowTitle, thread?.id, thread?.title, thread?.running, thread?.awaitingApproval, thread?.lastStatus]);
  const legacyKeybindings = legacyOverridesV2(settings.keybindings);
  // «Åpne paneler automatisk» (Diffs → Pull requests): when a turn in the open thread finishes with ≥3 changed
  // files the diff opens, and with a linked PR the details card does. Diff stats refresh just after the turn.
  const turnWatch = useRef<{ id: string | null; running: boolean }>({ id: null, running: false });
  const latestTurn = useRef({ stats: store.diffStats, thread });
  latestTurn.current = { stats: store.diffStats, thread };
  useEffect(() => {
    const previous = turnWatch.current;
    turnWatch.current = { id: thread?.id ?? null, running: !!thread?.running };
    if (!settings.prAutoOpenPanels || !thread || previous.id !== thread.id || !previous.running || thread.running) return;
    const id = thread.id;
    const timer = setTimeout(() => {
      const current = latestTurn.current;
      if (current.thread?.id !== id) return;
      const plan = autoOpenPanelsAfterTurn({
        enabled: true, filesChanged: current.stats[id]?.files ?? 0, linkedPr: !!current.thread.linkedReview,
      });
      if (plan.diff) panel.open({ kind: "diff" });
      if (plan.details) setDetailsOpen(true);
    }, 1600);
    return () => clearTimeout(timer);
  }, [thread?.id, thread?.running, settings.prAutoOpenPanels]);
  // Unsaved file edits live in memory; the browser asks before a reload or close would drop them.
  useEffect(() => installUnloadGuard(), []);
  // Links the system refused to open (e.g. «Åpne i Antigravity» without the editor installed) show as an error toast.
  useEffect(() => {
    const failed = (event: Event) => reportError(new Error(String((event as CustomEvent<string>).detail)));
    window.addEventListener(EXTERNAL_LINK_ERROR_EVENT, failed);
    return () => window.removeEventListener(EXTERNAL_LINK_ERROR_EVENT, failed);
  }, [reportError]);

  // Settings V2 appearance and diff colours apply live to <html>: contrast, glass, font sizes, narrow chat, HTML
  // preview width, effort display, the active custom theme and the diff colour scheme.
  const liveKey = JSON.stringify([
    settings.contrast, settings.glassOpacity, settings.uiFontSizePx, settings.monoFontSizePx, settings.narrowChat, settings.chatWidth,
    settings.htmlPreviewWidth, settings.effortDisplay, settings.customThemeId, settings.customThemes, settings.diffColorScheme,
  ]);
  useEffect(() => { if (store.data) applyLiveAppearance(settings); }, [!!store.data, liveKey]);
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
  const deepLinked = useRef(false);
  useEffect(() => {
    if (deepLinked.current || !threads.length) return;
    const requested = new URLSearchParams(window.location.search).get("thread");
    if (!requested) { deepLinked.current = true; return; }
    if (threads.some((entry) => entry.id === requested)) {
      deepLinked.current = true;
      store.selectThread(requested);
    }
  }, [threads, store]);
  useEffect(() => {
    if (overlay?.kind === "project" && !settingsProject ||
        (overlay?.kind === "delete" || overlay?.kind === "review") && !targetThread) setOverlay(null);
  }, [overlay, settingsProject, targetThread]);

  function show(requested: Overlay) {
    // A specific provider that needs sign-in opens its own page; «Legg til leverandør» opens the 3-step wizard.
    const next: Overlay = requested.kind === "setup" && requested.agentId && agents.some(({ id }) => id === requested.agentId)
      ? { kind: "settings", section: "providers", agentId: requested.agentId } : requested;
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

  /** Threads in sidebar order for «Hopp til tråd 1–9»: pinned first, then the most recently updated. */
  function jumpTargets() {
    return threads.filter((entry) => !entry.archived && !entry.parentThreadId)
      .sort((a, b) => Number(b.pinned) - Number(a.pinned) || b.updatedAt - a.updatedAt);
  }

  function copyText(text: string, message: string) {
    void navigator.clipboard?.writeText(text).then(() => notify(message), () => notify("Kunne ikke kopiere til utklippstavlen."));
  }

  /** Keybindings V2 commands that the legacy command list does not have. Returns false when nothing happened. */
  function runCommandV2(action: string, event?: KeyboardEvent): boolean {
    const jump = threadJumpIndex(action);
    if (jump) {
      const target = jumpTargets()[jump - 1];
      if (target) openThread(target.id);
      return !!target;
    }
    switch (action) {
      case "nav-back": go(-1); return true;
      case "nav-forward": go(1); return true;
      case "new-local-thread": newDraft(project?.id); store.patchDraft({ workspaceMode: "local" }); return true;
      // Always consumed while bound, even with the panel closed: Mod+W must never fall through to closing the window.
      case "right-panel-close": if (panelOpen) closePanel(); return true;
      case "right-panel-new": if (!project) return false; panel.open({ kind: "terminal" }); return true;
      case "file-picker": case "project-search": if (!project) return false; panel.open({ kind: "files" }); return true;
      case "archive-thread": runCommand("settle-thread"); return !!thread;
      case "editor-open-favorite": {
        const target = thread?.worktreePath ?? project?.path;
        const link = target ? editorLink(target, resolvePreferences(settings).defaultEditor) : undefined;
        if (!link) return false;
        // Through the desktop bridge in Electron (the navigation guard would swallow a deep link), else the OS.
        openExternal(link, undefined, reportError);
        return true;
      }
      case "pr-copy-number": {
        const review = thread?.linkedReview;
        if (!review) return false;
        copyText(`#${review.number}`, `Kopierte #${review.number}`);
        return true;
      }
      case "pr-copy-link": {
        const review = thread?.linkedReview;
        if (!thread) return false;
        copyText(review?.url ?? thread.title, review ? "Kopierte lenken til pull requesten" : "Kopierte trådtittelen");
        return true;
      }
      case "queue-edit-last": {
        const last = store.queue.at(-1);
        if (!thread || !last) return false;
        if (store.draftText.length) { notify("Tøm utkastet før du redigerer en melding fra køen."); return true; }
        store.setDraftText(last.text);
        void store.removeQueuedTurn(thread.id, last.id).catch(reportError);
        return true;
      }
      case "composer-steer-inverse": {
        // The composer owns ⌘/Ctrl+Enter itself (attachments, `/commands`, «Enter sender melding», the approval
        // lock); a rebound chord is handed to it as an inverted submit instead of sending from here.
        if (!event || event.key === "Enter" || !store.running || !thread) return false;
        window.dispatchEvent(new CustomEvent(COMPOSER_SUBMIT_EVENT, { detail: { invert: true } }));
        return true;
      }
      default: return false;
    }
  }

  const settling = useRef<string | null>(null);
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
        // One settle per thread at a time: Ctrl+Shift+S (or «Arkiver tråd» on the same chord) never archives twice.
        if (thread && !thread.archived && !store.running && settling.current !== thread.id) {
          settling.current = thread.id;
          void store.updateThread(thread.id, { archived: true, unread: false }).finally(() => { settling.current = null; }).then(() => {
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
      const target = event.target instanceof HTMLElement ? event.target : null;
      const scope = target?.closest("[data-shortcut-scope]");
      const typing = !!target?.closest("input, textarea, select, [contenteditable=true]");
      const context: ShortcutContext = {
        typing, enterToSend: resolvePreferences(settings).enterToSend, modalOpen: !!(overlay || modal || document.querySelector('[aria-modal="true"]')),
        menuOpen: !!document.querySelector("[data-overflow]"), shortcutScope: !!scope,
        scope: scope?.matches(".t3-right-panel") ? "rightPanelOpen"
          : scope?.matches('[aria-label="Velg modell og tenkeinnsats"]') ? "modelPickerOpen" : scope ? "shortcutScope" : undefined,
        terminalFocus: !!target?.closest(".t3-terminal-surface, .t3-terminal, .xterm"),
        previewFocus: !!target?.closest(".md-html-card, iframe"),
        composerFocus: !!target?.closest("[data-composer-input]"),
        rightPanelOpen: panelOpen,
        modelPickerOpen: !!document.querySelector('[data-command="model-picker"][aria-expanded="true"]'),
        isDesktop: !narrow,
      };
      const command = commandForV2(event, settings.keybindings, context);
      if (overlay?.kind === "palette" && command === "palette") {
        event.preventDefault();
        closeOverlay();
        return;
      }
      if (!command && (context.modalOpen || context.menuOpen || scope || context.terminalFocus)) return;
      const legacy = command && LEGACY_COMMANDS.has(command) ? command as CommandId : undefined;
      // Thread-scoped and composer commands need their thread or composer in view, as before.
      const blocked = !!command && ((THREAD_COMMANDS.has(command) && (!thread || usage || drawer)) ||
        (PROJECT_COMMANDS.has(command) && (!project || drawer)) || (COMPOSER_COMMANDS.has(command) && (drawer || !main.current?.querySelector("[data-composer-input]"))));
      if (command && !blocked && legacy) {
        event.preventDefault();
        runCommand(legacy);
      } else if (command && !blocked && runCommandV2(command, event)) {
        event.preventDefault();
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
      case "projects": return show({ kind: "projects", from: "palette" });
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

  /** `src/app.ts:42` in a message opens that file in the right panel and marks the line. */
  const openFileReference: OpenFileReference | null = project ? (reference) => {
    const relative = workspaceRelativePath(reference.path, thread?.worktreePath || project.path);
    if (!relative) { notify("Filen ligger utenfor arbeidsområdet."); return; }
    panel.open({ kind: "file", resource: relative, line: reference.line, endLine: reference.endLine });
  } : null;

  function slashCommand(id: SlashCommandIdV2) {
    switch (id) {
      case "find": return runCommand("find-thread");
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
      onOpenSettings={section => show({ kind: "settings", section })} onOpenSetup={() => show({ kind: "setup" })}
      onOpenProjectSettings={p => show({ kind: "project", id: p.id })} onOpenCommandPalette={() => show({ kind: "palette" })}
      usageOpen={usage} onOpenReviews={openReviews} reviewsOpen={reviews}
      history={{ canBack: canTravel(history, -1, threadExists), canForward: canTravel(history, 1, threadExists), back: () => go(-1), forward: () => go(1) }}
      onDeleteThread={t => show({ kind: "delete", id: t.id })} notify={notify} onRegenerateTitle={regenerateTitle} />
    <div className="flex min-w-0 flex-1 flex-col">
      <TopBar sidebarOpen={sidebarOpen} usageOpen={usage} onToggleSidebar={() => narrow ? setDrawer(!drawer) : setDesktopSidebar(!desktopSidebar)}
        gitPanelOpen={panelOpen} onToggleGitPanel={() => panelOpen ? closePanel() : panel.setOpen(true)}
        detailsOpen={detailsOpen} onToggleDetails={() => setDetailsOpen(!detailsOpen)} liveChildren={liveChildren}
        onRunProjectAction={runProjectAction} runningActionId={runningActionId}
        onOpenLinkReview={t => show({ kind: "review", id: t.id })} onDeleteThread={t => show({ kind: "delete", id: t.id })}
        onRegenerateTitle={regenerateTitle}
        onNewThread={() => newDraft(project?.id)} onOpenProjectSettings={project ? () => show({ kind: "project", id: project.id }) : undefined}
        onOpenSnoozeSettings={() => show({ kind: "settings", section: "threads" })}
        bottomTerminalOpen={bottomTerminal && !!project} onToggleBottomTerminal={() => toggleBottomTerminal()} notify={notify}
        onFindInThread={() => runCommand("find-thread")}
        onNewThreadOnBranch={(source, branch) => {
          if (branch && !source.worktreePath) {
            void store.createThread({ projectId: source.projectId, workspaceMode: "local", branch })
              .then((created) => openThread(created.id), reportError);
          } else newDraft(source.projectId);
        }} />
      <div className="flex min-h-0 flex-1">
        <main ref={main} tabIndex={-1} className="@container relative flex min-w-0 flex-1 flex-col" hidden={panelOpen && panel.state.maximized && !narrow}>
          {usage ? <div className="min-h-0 flex-1 overflow-auto">
            <UsageView usage={store.usage} agents={agents} renderAgentIcon={renderAgentIcon} onBack={navigateWorkspace} />
          </div> : reviews ? <div className="min-h-0 flex-1 overflow-auto">
            <ReviewsView mode={reviews} onModeChange={setReviews} onBack={navigateWorkspace} onOpenThread={openThread} onNotify={notify}
              onOpenFile={project ? (path) => panel.open({ kind: "file", resource: path }) : undefined}
              onAddProject={() => show({ kind: "add" })} />
          </div> : <div className={thread ? "flex min-h-0 flex-1 flex-col" : "flex min-h-0 flex-1 flex-col overflow-y-auto"}>
            <div className={thread ? "contents" : "my-auto w-full py-8"}>
              {thread ? <FileLinks onOpen={openFileReference}><Timeline findRequest={findRequest} onOpenThread={openThread}
                onOpenDiff={project ? () => panel.open({ kind: "diff" }) : undefined}
                onOpenSubagent={(id, title) => panel.open({ kind: "thread", resource: id, title })}
                onRewound={(text) => { store.setDraftText(text); notify("Tråden er spolt tilbake"); focusAfterNavigation(); }}
                onForked={(created) => { notify("Tråden er forgrenet"); openThread(created.id); }} /></FileLinks>
                : <DraftHero onOpenSetup={agentId => show({ kind: "setup", agentId })}
                  onOpenProjectPicker={() => show({ kind: "projects" })} />}
              {(thread || (!store.loading && store.data)) && <Composer className={thread ? "pt-2 pb-5" : ""}
                onAddProject={() => show({ kind: "add" })} onOpenSetup={() => show({ kind: "setup" })}
                onOpenGitPanel={project ? () => panel.open({ kind: "diff" }) : undefined} onSlashCommand={slashCommand}
                // The affected project's settings, with the missing folder explained there (M8).
                onChangeProjectFolder={project ? () => show({ kind: "project", id: project.id, focus: "folder" }) : undefined}
                onOpenMcpSettings={() => show({ kind: "settings", section: "tools" })} />}
            </div>
          </div>}
          {bottomTerminal && project && !usage && !reviews && <BottomTerminalDrawer key={`bottom/${panelKey}`} projectId={project.id}
            threadId={thread?.id} actions={project.actions}
            onClose={() => { toggleBottomTerminal(false); document.getElementById("bottom-terminal-toggle")?.focus(); }} />}
          {detailsOpen && thread && project && !usage && !reviews && <ThreadDetailsCard key={thread.id} project={project} thread={thread} notify={notify}
            onOpenFile={(path) => panel.open({ kind: "file", resource: path })}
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
    <CommandPalette settingsKeybindings={legacyKeybindings} hasProject={!!project} hasThread={!!thread}
      canShowDetails open={overlay?.kind === "palette"} onClose={closeOverlay} onAction={paletteAction}
      projects={projects} threads={threads} agents={agents} renderAgentIcon={renderAgentIcon}
      onSelectProject={newDraft} onSelectThread={openThread}
      onSelectAgent={id => {
        if (!store.readyAgents.some(agent => agent.id === id)) return show({ kind: "setup", agentId: id });
        setUsage(false);
        void store.chooseModel(id, null).catch(reportError);
      }} />
    {overlay?.kind === "projects" && <ProjectPickerModal open projects={projects} currentProjectId={project?.id}
      sortOrder={settings.sidebarProjectSortOrder} onClose={closeOverlay}
      onBack={overlay.from === "palette" ? () => show({ kind: "palette" }) : undefined}
      onSelect={id => { setUsage(false); newDraft(id); }} onAddProject={() => show({ kind: "add" })} />}
    {overlay?.kind === "add" && <AddProjectModal onClose={closeOverlay} onCreate={async path => {
      const created = await store.createProject({ path, defaultWorkspaceMode: settings.defaultProjectWorkspaceMode ?? "local" });
      setUsage(false);
      notify(`Prosjekt lagt til · ${created.name}`);
      // Pick a stack icon from the project files; the monogram stays when nothing is recognised.
      if (settings.autoDetectProjectIcons !== false && !created.icon) void detectProjectIcon(store.client, created.id)
        .then((icon) => icon ? store.updateProject(created.id, { icon }) : undefined).catch(() => {});
    }} />}
    {overlay?.kind === "settings" && <SettingsModal settings={settings} agents={agents} gitHosts={store.data?.gitHosts}
      projects={projects} threads={threads} appVersion={store.data?.version}
      initialTab={overlay.section} initialAgentId={overlay.agentId} initialAuthSession={overlay.session}
      renderAgentIcon={renderAgentIcon} renderGitHostIcon={renderGitHostIcon} onClose={closeOverlay}
      onUpdateSettings={store.updateSettings} onProbeAgent={store.probeAgent} onAutoDetect={store.autoDetectAgents}
      onOpenProjectSettings={id => show({ kind: "project", id })}
      onCreateProject={input => store.createProject(input)}
      onUpdateProject={(id, patch) => store.updateProject(id, patch)}
      onDeleteProject={async id => { await store.deleteProject(id); notify("Prosjektet er fjernet"); }}
      providerInstances={{
        create: store.createProviderInstance, update: store.updateProviderInstance,
        remove: store.deleteProviderInstance, logout: store.logoutAgent,
      }}
      onRunCleanup={store.runMaintenanceCleanup} onSaveSecret={store.setSecret} onDeleteSecret={store.deleteSecret}
      onRunScheduledTask={task => {
        if (!task.projectId) throw new Error("Velg et prosjekt for oppgaven før du klargjør utkastet.");
        setOverlay(null);
        navigateWorkspace();
        store.startDraftWith(task.projectId, task.prompt);
        notify(`Klargjort i utkast · ${task.name}`);
      }}
      onDataChanged={store.refresh} />}
    {overlay?.kind === "setup" && <AddProviderWizardV2 agents={agents} renderAgentIcon={renderAgentIcon} onClose={closeOverlay}
      registryAgents={CATALOG_REGISTRY_AGENTS}
      initialKind={overlay.agentId ? providerKindForAgentId(overlay.agentId) ?? undefined : undefined}
      existingInstances={[...(settings.customAgents ?? []).map(agent => ({ instanceId: agent.id, kind: "acp-local" as const })),
        ...(settings.providerInstances ?? []).map(instance =>
        wireInstanceToDraft(instance, settings.enabledAgents, providerKindForAgentId))]}
      onCreate={async (draft, { startLogin }) => {
        const created = await createProviderFromDraft(draft, {
          settings, saveSettings: store.updateSettings, createInstance: store.createProviderInstance,
        });
        let session: AuthView | undefined;
        try {
          if (startLogin) {
            session = await store.client.startAgentAuth(created.id);
            if (session.authUrl && /^https?:\/\//i.test(session.authUrl)) window.open(session.authUrl, "_blank", "noopener,noreferrer");
          }
          notify(`${draft.label} er lagt til`);
        } catch { notify(`${draft.label} er lagt til. Prøv innlogging fra innstillingene.`); }
        setOverlay({ kind: "settings", section: "providers", agentId: created.id, session });
      }} />}
    {settingsProject && <ProjectSettingsModal project={settingsProject} agents={agents} appDefaultAgentId={settings.defaultAgentId}
      focus={overlay?.kind === "project" ? overlay.focus : undefined} onAddProjectFromFolder={() => show({ kind: "add" })}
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
