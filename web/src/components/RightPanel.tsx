import { useEffect, useId, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type PointerEvent as ReactPointerEvent } from "react";
import {
  Bot, FileDiff, FolderTree, GitPullRequest, LayoutPanelTop, Maximize2, Minimize2, Plus, SquareTerminal, X, type LucideIcon,
} from "lucide-react";
import type { GitWorktree, Project, Thread } from "../../../shared/protocol.ts";
import { confirmDiscard, dirtyFilePaths, fileDraftKey, isFileDirty, panelScope, useDirtyFilesVersion } from "../lib/dirty-files.ts";
import { separatorKey } from "../lib/navigation.ts";
import { clampPanelWidth, PANEL_WIDTH, type PanelController, type Surface, type SurfaceKind } from "../state/right-panel.ts";
import { useAppStore } from "../state/store.tsx";
import { AgentBrandIcon } from "./BrandIcons.tsx";
import { FileTypeIcon } from "./FileTypeIcon.tsx";
import { ReviewsView, type ReviewsMode } from "./ReviewsView.tsx";
import { FileLinks, workspaceRelativePath } from "./RichMarkdown.tsx";
import { DiffSurface } from "./surfaces/DiffSurface.tsx";
import { FilePreviewSurface, FilesSurface } from "./surfaces/FilesSurface.tsx";
import { TerminalSurface } from "./surfaces/TerminalSurface.tsx";
import { ThreadSurface } from "./surfaces/ThreadSurface.tsx";
import { WorkspaceSurface, type WorkspaceFocus } from "./surfaces/WorkspaceSurface.tsx";

export interface SurfaceContext {
  notify: (message: string) => void;
  openWorktreeThread: (worktree: GitWorktree) => Promise<void>;
  linkReview: () => void;
  attachFile: (path: string) => void;
  /** Selects a thread in the main pane. */
  openThread: (id: string) => void;
  openProjectSettings: () => void;
}

const KIND_META: Record<SurfaceKind, { label: string; icon: LucideIcon }> = {
  workspace: { label: "Arbeidsområde", icon: LayoutPanelTop },
  diff: { label: "Endringer", icon: FileDiff },
  files: { label: "Filer", icon: FolderTree },
  file: { label: "Fil", icon: FolderTree },
  terminal: { label: "Terminal", icon: SquareTerminal },
  thread: { label: "Underagent", icon: Bot },
  reviews: { label: "PR-er og saker", icon: GitPullRequest },
};

export const LAUNCHER: ReadonlyArray<{ key: string; label: string; hint: string; kind: SurfaceKind; focus?: WorkspaceFocus; icon: LucideIcon }> = [
  { key: "D", label: "Diff", hint: "Endrede filer linje for linje", kind: "diff", icon: FileDiff },
  { key: "F", label: "Filer", hint: "Filutforsker og forhåndsvisning", kind: "files", icon: FolderTree },
  { key: "X", label: "Terminal", hint: "Vedvarende terminal for tråden", kind: "terminal", icon: SquareTerminal },
  { key: "W", label: "Arbeidsområde og Git", hint: "Gren, synk, commit og arbeidstrær", kind: "workspace", icon: LayoutPanelTop },
  { key: "S", label: "Prosjektskript", hint: "Kjør prosjektets handlinger", kind: "workspace", focus: "scripts", icon: SquareTerminal },
  { key: "P", label: "PR-er og saker", hint: "Pull requests og GitHub-saker", kind: "reviews", icon: GitPullRequest },
];

function surfaceTitle(surface: Surface, threads: readonly Thread[]) {
  if (surface.kind === "file") return surface.resource?.split("/").at(-1) ?? "Fil";
  if (surface.kind === "thread") return threads.find((entry) => entry.id === surface.resource)?.title || surface.title || "Underagent";
  return surface.title ?? KIND_META[surface.kind].label;
}

function SurfaceIcon({ surface, threads }: { surface: Surface; threads: readonly Thread[] }) {
  const { agents } = useAppStore();
  if (surface.kind === "file" && surface.resource) return <FileTypeIcon name={surface.resource} size={13} fallback={<FolderTree size={13} aria-hidden="true" />} />;
  if (surface.kind === "thread") {
    const thread = threads.find((entry) => entry.id === surface.resource);
    const agent = agents.find((entry) => entry.id === thread?.agentId);
    if (agent) return <span className="relative inline-flex"><AgentBrandIcon brand={agent.brand} size={13} />
      {thread?.running && <span aria-hidden="true" className="t3-live-dot t3-live-dot-sm" />}</span>;
  }
  const Icon = KIND_META[surface.kind].icon;
  return <Icon size={13} aria-hidden="true" />;
}

/** «Åpne en flate»: the surface launcher with single-letter keys, used for the empty panel and the + menu. */
export function SurfaceLauncherList({ onPick, autoFocus = false }: { onPick: (entry: typeof LAUNCHER[number]) => void; autoFocus?: boolean }) {
  const list = useRef<HTMLUListElement>(null);
  useEffect(() => { if (autoFocus) list.current?.querySelector<HTMLButtonElement>("button")?.focus(); }, [autoFocus]);
  return <ul ref={list} className="t3-launcher-list" onKeyDown={(event) => {
    if (event.altKey || event.ctrlKey || event.metaKey) return;
    const items = [...event.currentTarget.querySelectorAll<HTMLButtonElement>("button:not(:disabled)")];
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      const at = items.indexOf(document.activeElement as HTMLButtonElement);
      items[(at + (event.key === "ArrowDown" ? 1 : -1) + items.length) % items.length]?.focus();
      return;
    }
    const entry = LAUNCHER.find((item) => item.key.toLowerCase() === event.key.toLowerCase());
    if (entry) { event.preventDefault(); onPick(entry); }
  }}>
    {LAUNCHER.map((entry) => <li key={entry.key}>
      <button type="button" className="t3-launcher-item" aria-keyshortcuts={entry.key} title={entry.hint} onClick={() => onPick(entry)}>
        <entry.icon size={15} strokeWidth={1.75} aria-hidden="true" />
        <span className="flex-1 text-left">{entry.label}</span>
        <kbd aria-hidden="true">{entry.key}</kbd>
      </button>
    </li>)}
  </ul>;
}

/**
 * The T3-style right panel: a sticky strip of surface tabs (icon, compact title, ×), a + launcher, maximize
 * and close, a draggable and keyboard-resizable edge, and surface hosts that stay mounted so terminals and
 * subagent streams keep running while another tab is shown.
 */
export function RightPanel({ controller, project, thread, narrow, context, onClose, workspaceFocus }: {
  controller: PanelController; project: Project; thread: Thread | null; narrow: boolean; context: SurfaceContext; onClose: () => void;
  /** Scrolls the workspace surface to a section (from the details card or the palette). */
  workspaceFocus?: { focus: WorkspaceFocus; at: number };
}) {
  const { threads } = useAppStore();
  const { state, width } = controller;
  const [launcher, setLauncher] = useState(false);
  const [focusRequest, setFocusRequest] = useState<{ focus: WorkspaceFocus; at: number }>({ focus: null, at: 0 });
  const [reviewsMode, setReviewsMode] = useState<ReviewsMode>("prs");
  const strip = useRef<HTMLDivElement>(null);
  useEffect(() => { if (workspaceFocus?.at) setFocusRequest(workspaceFocus); }, [workspaceFocus?.at]);
  const drag = useRef<{ x: number; width: number } | null>(null);
  const aside = useRef<HTMLElement>(null);
  const id = useId();
  const active = state.surfaces.find((surface) => surface.id === state.activeId) ?? null;
  const root = thread?.worktreePath || project.path;
  // Unsaved file edits: a dot on their tabs, and closing such a tab asks first (`lib/dirty-files.ts`).
  useDirtyFilesVersion();
  const scope = panelScope(project.id, thread?.id);
  const draftKeyFor = (surface: Surface) => surface.kind === "file" && surface.resource ? fileDraftKey(scope, surface.resource) : null;
  const closeTab = (surface: Surface) => {
    const key = draftKeyFor(surface);
    if (key && !confirmDiscard([key])) return;
    controller.close(surface.id);
  };
  // The row the panel shares with the chat column (window minus sidebar). Re-measured on every resize, so the
  // stored width is re-clamped and the chat column keeps its minimum width.
  const [available, setAvailable] = useState<number | undefined>(undefined);
  const shownWidth = clampPanelWidth(width, available);

  useEffect(() => {
    const row = aside.current?.parentElement;
    if (!row || narrow) return;
    const measure = () => setAvailable(row.getBoundingClientRect().width);
    measure();
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(measure);
    observer?.observe(row);
    window.addEventListener("resize", measure);
    return () => { observer?.disconnect(); window.removeEventListener("resize", measure); };
  }, [narrow]);

  // Keep the active tab visible in an overflowing strip.
  useEffect(() => {
    strip.current?.querySelector<HTMLElement>('[role="tab"][aria-selected="true"]')?.closest(".t3-tab")
      ?.scrollIntoView?.({ inline: "nearest", block: "nearest" });
  }, [state.activeId, state.surfaces.length]);

  // The narrow bottom sheet is a modal dialog: move focus into it and give it back when it closes.
  useEffect(() => {
    if (!narrow) return;
    const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const node = aside.current;
    if (node && !node.contains(document.activeElement)) {
      (node.querySelector<HTMLElement>('[role="tab"][aria-selected="true"]') ?? node).focus({ preventScroll: true });
    }
    return () => {
      const current = document.activeElement;
      if ((!current || current === document.body || !current.isConnected) && previous?.isConnected) previous.focus({ preventScroll: true });
    };
  }, [narrow]);

  function pick(entry: typeof LAUNCHER[number]) {
    setLauncher(false);
    controller.open({ kind: entry.kind });
    if (entry.focus) setFocusRequest({ focus: entry.focus, at: Date.now() });
  }

  function onTabKey(event: ReactKeyboardEvent) {
    if (event.key === "ArrowRight" || event.key === "ArrowLeft") {
      event.preventDefault();
      controller.step(event.key === "ArrowRight" ? 1 : -1);
    } else if (event.key === "Home" || event.key === "End") {
      event.preventDefault();
      const target = event.key === "Home" ? state.surfaces[0] : state.surfaces.at(-1);
      if (target) controller.activate(target.id);
    } else if (event.key === "Delete" && active) {
      event.preventDefault();
      closeTab(active);
    } else return;
    requestAnimationFrame(() => strip.current?.querySelector<HTMLElement>('[role="tab"][aria-selected="true"]')?.focus());
  }

  function startDrag(event: ReactPointerEvent<HTMLDivElement>) {
    event.preventDefault();
    event.currentTarget.setPointerCapture(event.pointerId);
    drag.current = { x: event.clientX, width: shownWidth };
    document.documentElement.dataset.resizing = "col";
  }

  /** Ends a drag on pointerup, pointercancel or a lost capture, so `data-resizing` never sticks. */
  function endDrag() {
    drag.current = null;
    delete document.documentElement.dataset.resizing;
  }

  function onPanelKey(event: ReactKeyboardEvent<HTMLElement>) {
    if (event.key === "Tab" && narrow) {
      // Keep keyboard focus inside the modal sheet.
      const items = [...event.currentTarget.querySelectorAll<HTMLElement>(
        'button:not(:disabled), [href], input:not(:disabled), select:not(:disabled), textarea:not(:disabled), [tabindex]:not([tabindex="-1"])',
      )].filter((element) => element.getClientRects().length > 0);
      const first = items[0];
      const last = items.at(-1);
      if (first && last && event.shiftKey && document.activeElement === first) { event.preventDefault(); last.focus(); }
      else if (first && last && !event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus(); }
      return;
    }
    if (event.key !== "Escape" || event.defaultPrevented || event.nativeEvent.isComposing
      || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    // Only close when no inner scope (terminal, find, a surface's own popover or input) owns the key.
    const target = event.target instanceof Element ? event.target : null;
    const scope = target?.closest("[data-shortcut-scope], [role=search], [data-overflow], .t3-terminal-surface");
    if (scope && scope !== event.currentTarget) return;
    event.preventDefault();
    event.stopPropagation();
    onClose();
  }

  useEffect(() => () => { delete document.documentElement.dataset.resizing; }, []);

  const panel = (
    <aside ref={aside} className="t3-right-panel" aria-label="Høyrepanel" data-shortcut-scope=""
      data-maximized={state.maximized || undefined} data-sheet={narrow || undefined}
      role={narrow ? "dialog" : undefined} aria-modal={narrow ? true : undefined} tabIndex={narrow ? -1 : undefined}
      style={narrow || state.maximized ? undefined : { width: shownWidth }}
      onKeyDown={onPanelKey}>
      {!narrow && !state.maximized && <div role="separator" aria-orientation="vertical" aria-label="Endre bredden på høyrepanelet"
        aria-valuemin={PANEL_WIDTH.min} aria-valuemax={clampPanelWidth(PANEL_WIDTH.max, available)} aria-valuenow={shownWidth} tabIndex={0}
        className="t3-resize-handle t3-resize-left"
        onPointerDown={startDrag}
        onPointerMove={(event) => { if (drag.current) controller.setWidth(drag.current.width + drag.current.x - event.clientX, available); }}
        onPointerUp={endDrag} onPointerCancel={endDrag} onLostPointerCapture={endDrag}
        onDoubleClick={() => controller.setWidth(PANEL_WIDTH.default, available)}
        onKeyDown={(event) => {
          const next = separatorKey(event.key, event.shiftKey, shownWidth, PANEL_WIDTH, -1);
          if (next !== null) { event.preventDefault(); controller.setWidth(next, available); }
        }} />}
      <div className="t3-tab-strip" ref={strip}>
        <div role="tablist" aria-label="Flater" className="t3-tabs" onKeyDown={onTabKey}>
          {state.surfaces.map((surface) => {
            const selected = surface.id === state.activeId;
            const title = surfaceTitle(surface, threads);
            const draftKey = draftKeyFor(surface);
            // File tabs show their own unsaved edits; the «Filer» explorer tab shows any in this panel.
            const dirtyTab = draftKey ? isFileDirty(draftKey) : surface.kind === "files" && dirtyFilePaths(scope).length > 0;
            return <div key={surface.id} className="t3-tab" data-active={selected || undefined} data-dirty={dirtyTab || undefined}
              onAuxClick={(event) => { if (event.button === 1) closeTab(surface); }}>
              <button type="button" role="tab" id={`${id}-tab-${surface.id}`} aria-selected={selected} aria-controls={`${id}-panel-${surface.id}`}
                tabIndex={selected ? 0 : -1} title={surface.kind === "file" ? surface.resource : title} onClick={() => controller.activate(surface.id)}>
                <SurfaceIcon surface={surface} threads={threads} />
                <span className="truncate">{title}</span>
                {dirtyTab && <span className="t3-fe-dirty" role="img" aria-label="Ulagrede endringer" title="Ulagrede endringer" />}
              </button>
              <button type="button" className="t3-tab-close" aria-label={`Lukk fane ${title}`} title="Lukk fane" tabIndex={-1}
                onClick={() => closeTab(surface)}><X size={12} aria-hidden="true" /></button>
            </div>;
          })}
        </div>
        <div className="relative shrink-0">
          <button type="button" className="t3-tool" aria-label="Ny fane" title="Åpne en flate" aria-haspopup="menu" aria-expanded={launcher}
            onClick={() => setLauncher(!launcher)}><Plus size={15} aria-hidden="true" /></button>
          {launcher && <div className="t3-launcher-popover" role="menu" aria-label="Åpne en flate" data-overflow=""
            onKeyDown={(event) => { if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); setLauncher(false); } }}
            onBlur={(event) => { if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setLauncher(false); }}>
            <p className="t3-launcher-title">Åpne en flate</p>
            <SurfaceLauncherList onPick={pick} autoFocus />
          </div>}
        </div>
        <span className="flex-1" />
        {!narrow && <button type="button" className="t3-tool" aria-pressed={state.maximized} aria-label={state.maximized ? "Gjenopprett høyrepanelet" : "Maksimer høyrepanelet"}
          title={state.maximized ? "Gjenopprett" : "Maksimer høyrepanelet"} disabled={!state.surfaces.length} onClick={controller.toggleMaximize}>
          {state.maximized ? <Minimize2 size={14} aria-hidden="true" /> : <Maximize2 size={14} aria-hidden="true" />}
        </button>}
        <button type="button" className="t3-tool" aria-label="Lukk høyrepanelet" title="Lukk høyrepanelet" onClick={onClose}><X size={15} aria-hidden="true" /></button>
      </div>
      <FileLinks onOpen={(reference) => {
        const relative = workspaceRelativePath(reference.path, root);
        if (relative) controller.open({ kind: "file", resource: relative, line: reference.line, endLine: reference.endLine });
        else context.notify("Filen ligger utenfor arbeidsområdet.");
      }}>
      <div className="t3-panel-body">
        {!active && <div className="t3-panel-empty">
          <p className="t3-launcher-title">Åpne en flate</p>
          <SurfaceLauncherList onPick={pick} autoFocus />
        </div>}
        {state.surfaces.map((surface) => {
          const selected = surface.id === state.activeId;
          return <div key={surface.id} role="tabpanel" id={`${id}-panel-${surface.id}`} aria-labelledby={`${id}-tab-${surface.id}`}
            hidden={!selected} className="t3-surface-host">
            {surface.kind === "diff" && <DiffSurface projectId={project.id} threadId={thread?.id} notify={context.notify} />}
            {surface.kind === "files" && <FilesSurface projectId={project.id} threadId={thread?.id}
              onOpenFile={(path) => controller.open({ kind: "file", resource: path })} />}
            {surface.kind === "file" && surface.resource && <FilePreviewSurface projectId={project.id} threadId={thread?.id} path={surface.resource}
              root={root} notify={context.notify} onAttach={context.attachFile} line={surface.line} endLine={surface.endLine}
              draftKey={fileDraftKey(scope, surface.resource)} />}
            {surface.kind === "terminal" && <TerminalSurface projectId={project.id} threadId={thread?.id} actions={project.actions} active={selected} />}
            {surface.kind === "thread" && surface.resource && <ThreadSurface threadId={surface.resource} active={selected} onOpenThread={context.openThread} />}
            {surface.kind === "workspace" && <WorkspaceSurface project={project} thread={thread} notify={context.notify}
              focus={selected && focusRequest.at ? focusRequest.focus : null} key={`workspace-${focusRequest.at}`}
              onOpenDiff={() => controller.open({ kind: "diff" })} onLinkReview={context.linkReview}
              onOpenWorktreeThread={context.openWorktreeThread} onOpenProjectSettings={context.openProjectSettings} />}
            {surface.kind === "reviews" && <ReviewsView embedded mode={reviewsMode} onModeChange={setReviewsMode} onOpenThread={context.openThread}
              onOpenFile={(path) => controller.open({ kind: "file", resource: path })} onNotify={context.notify} />}
          </div>;
        })}
      </div>
      </FileLinks>
    </aside>
  );

  if (!narrow) return panel;
  return <div className="t3-sheet-backdrop" onClick={(event) => { if (event.target === event.currentTarget) onClose(); }}>{panel}</div>;
}
