import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import {
  ChartNoAxesColumn, Check, ChevronsUpDown, Clock3, Folder, GitBranch,
  Plus, Search, Settings, SquareTerminal, X,
} from "lucide-react";
import type { Project, SidebarView, Thread } from "../../../shared/protocol.ts";
import { useAppStore } from "../state/store.tsx";
import { GitHostBrandIcon } from "./BrandIcons.tsx";

const narrowQuery = "(width < 860px)";
const groupButton = "inline-flex size-7 shrink-0 items-center justify-center rounded-md text-muted hover:bg-raised hover:text-foreground";
const footerButton = "flex min-w-0 shrink items-center justify-center gap-1 rounded-md px-1 py-1.5 text-xs whitespace-nowrap text-muted hover:bg-raised hover:text-foreground";
const quietButton = "flex shrink-0 items-center justify-center gap-1 rounded-md px-1.5 py-1.5 text-xs whitespace-nowrap text-muted hover:bg-raised hover:text-foreground";
const sidebarSurface = "h-dvh w-[248px] max-w-[calc(100vw-2rem)] overflow-hidden border-r border-border bg-surface text-foreground";

function subscribeToWidth(onChange: () => void) {
  const media = window.matchMedia(narrowQuery);
  media.addEventListener("change", onChange);
  return () => media.removeEventListener("change", onChange);
}
function readWidth() {
  return window.matchMedia(narrowQuery).matches;
}
export function useNarrowSidebar() {
  return useSyncExternalStore(subscribeToWidth, readWidth, () => false);
}

export function getInboxSections(threads: readonly Thread[], now = Date.now()) {
  const current = threads.filter((thread) => !thread.archived && !(thread.snoozedUntil && thread.snoozedUntil > now));
  return {
    attention: current.filter((thread) => thread.awaitingApproval || thread.unread),
    recent: current.filter((thread) => !thread.awaitingApproval && !thread.unread),
  };
}

interface ThreadRowProps {
  thread: Thread;
  selected: boolean;
  onSelect: () => void;
  onArchive?: () => void;
  onSnooze?: () => void;
  context?: string;
  showWorkspace?: boolean;
}

function ThreadRow({ thread, selected, onSelect, onArchive, onSnooze, context, showWorkspace }: ThreadRowProps) {
  const review = thread.linkedReview;
  return (
    <li className={`group relative min-w-0 rounded-lg hover:bg-raised focus-within:bg-raised ${selected ? "bg-raised" : ""}`}>
      <button type="button" onClick={onSelect} aria-current={selected ? "page" : undefined}
        title={thread.title} className="block w-full min-w-0 rounded-md px-2.5 py-2 text-left">
        <span className="flex min-w-0 items-center gap-2">
          {(thread.awaitingApproval || thread.unread || thread.running) && (
            <span className={`size-1.5 shrink-0 rounded-full ${thread.awaitingApproval ? "bg-amber-500" : "bg-accent"} ${thread.running && !thread.awaitingApproval ? "motion-safe:animate-pulse" : ""}`}
              role="img" aria-label={thread.awaitingApproval ? "Venter på godkjenning" : thread.running ? "Kjører" : "Ulest"} />
          )}
          <span className={`truncate text-[13px] ${thread.unread || selected ? "font-semibold" : ""}`}>{thread.title || "Ny tråd"}</span>
          {review && <GitHostBrandIcon icon={review.hostId} size={13} label={`${review.label} #${review.number}`} />}
        </span>
        {context && <span className="mt-0.5 block truncate text-[11px] text-muted">{context}</span>}
        {showWorkspace && (thread.branch || thread.worktreePath) && (
          <span className="mt-1 flex min-w-0 items-center gap-1.5 text-[11px] text-muted">
            {thread.branch && (
              <span className="inline-flex min-w-0 items-center gap-1 rounded bg-background px-1.5" title={thread.branch}>
                <GitBranch size={11} aria-hidden="true" className="shrink-0" />
                <span className="truncate">{thread.branch}</span>
              </span>
            )}
            {thread.worktreePath && <span className="shrink-0 rounded bg-background px-1.5" title={thread.worktreePath}>Arbeidstre</span>}
          </span>
        )}
      </button>
      {(onArchive || onSnooze) && (
        <div className="pointer-events-none absolute top-1/2 right-1.5 flex -translate-y-1/2 rounded-r-md bg-linear-to-r from-transparent from-0% via-raised via-25% to-raised pl-4 opacity-0 transition-opacity group-hover:pointer-events-auto group-hover:opacity-100 group-focus-within:pointer-events-auto group-focus-within:opacity-100">
          {onArchive && <button type="button" onClick={onArchive} className={groupButton}
            title="Arkiver tråden" aria-label={`Arkiver ${thread.title}`}><Check size={13} aria-hidden="true" /></button>}
          {onSnooze && <button type="button" onClick={onSnooze} className={groupButton}
            title="Utsett i én time" aria-label={`Utsett ${thread.title} i én time`}><Clock3 size={13} aria-hidden="true" /></button>}
        </div>
      )}
    </li>
  );
}

function Section({ label, children }: { label: string; children: ReactNode }) {
  return (
    <section className="mb-4">
      <h2 className="mb-1 px-2.5 text-xs font-medium text-muted">{label}</h2>
      {children}
    </section>
  );
}

export interface SidebarProps {
  open: boolean;
  onClose: () => void;
  onOpenSettings: () => void;
  onAddProject: () => void;
  onNavigate: () => void;
  onOpenSetup: () => void;
  onOpenUsage: () => void;
  onOpenProjectSettings: (project: Project) => void;
  onOpenCommandPalette: () => void;
}

const tabs: Array<{ id: SidebarView; label: string }> = [
  { id: "inbox", label: "Innboks" }, { id: "threads", label: "Tråder" }, { id: "projects", label: "Prosjekter" },
];

export function Sidebar({
  open, onClose, onAddProject, onNavigate, onOpenSettings, onOpenSetup, onOpenUsage, onOpenProjectSettings, onOpenCommandPalette,
}: SidebarProps) {
  const { agents, readyAgents, projects, threads, projectId, threadId, newThread, selectThread, updateThread, reportError } = useAppStore();
  const narrow = useNarrowSidebar();
  const dialog = useRef<HTMLDialogElement>(null);
  const search = useRef<HTMLButtonElement>(null);
  const restoreFocus = useRef(true);
  const [view, setView] = useState<SidebarView>("inbox");
  const [collapsed, setCollapsed] = useState<string[]>([]);
  const [now, setNow] = useState(() => Date.now());
  const ordered = [...threads].sort((a, b) => Number(b.pinned) - Number(a.pinned) || b.updatedAt - a.updatedAt);
  const { attention, recent } = getInboxSections(ordered, now);
  const nextSnooze = threads.reduce((next, { snoozedUntil }) =>
    snoozedUntil && snoozedUntil > now ? Math.min(next, snoozedUntil) : next, Infinity);
  const visibleProjects = projects.filter(({ archived }) => !archived)
    .sort((a, b) => Number(b.pinned) - Number(a.pinned) || a.name.localeCompare(b.name, "nb"));

  useEffect(() => {
    if (!Number.isFinite(nextSnooze)) return;
    const timer = window.setTimeout(() => setNow(Date.now()), Math.min(Math.max(nextSnooze - Date.now(), 1), 2_147_483_647));
    return () => window.clearTimeout(timer);
  }, [nextSnooze, now]);

  useLayoutEffect(() => {
    if (!narrow || !open) return;
    const drawer = dialog.current;
    if (!drawer) return;
    const toggle = document.getElementById("sidebar-toggle");
    restoreFocus.current = true;
    drawer.showModal();
    search.current?.focus();
    return () => {
      if (drawer.open) drawer.close();
      if (restoreFocus.current) toggle?.focus({ preventScroll: true });
    };
  }, [narrow, open]);

  useEffect(() => {
    function handleSearch(event: KeyboardEvent) {
      if (event.defaultPrevented || event.repeat || event.isComposing || !(event.ctrlKey || event.metaKey)
        || event.altKey || event.shiftKey || event.key.toLowerCase() !== "k") return;
      event.preventDefault();
      if (narrow && open) {
        restoreFocus.current = false;
        onClose();
      }
      onOpenCommandPalette();
    }
    document.addEventListener("keydown", handleSearch);
    return () => document.removeEventListener("keydown", handleSearch);
  }, [narrow, onClose, onOpenCommandPalette, open]);

  function act(action: () => void, keepFocus = true) {
    if (narrow) {
      restoreFocus.current = keepFocus;
      onClose();
    }
    action();
  }

  function renderThreads(rows: Thread[], mode: "inbox" | "list" | "project") {
    return (
      <ul className="space-y-0.5">
        {rows.map((thread) => <ThreadRow key={thread.id} thread={thread} selected={thread.id === threadId}
          onSelect={() => act(() => { selectThread(thread.id); onNavigate(); }, false)}
          context={mode === "project" ? undefined : projects.find(({ id }) => id === thread.projectId)?.name}
          showWorkspace={mode === "project"}
          onArchive={!thread.archived ? () => {
            void updateThread(thread.id, { archived: true }).catch(reportError);
          } : undefined}
          onSnooze={!thread.archived ? () => {
            const clickedAt = Date.now();
            setNow(clickedAt);
            void updateThread(thread.id, { snoozedUntil: clickedAt + 60 * 60 * 1000 }).catch(reportError);
          } : undefined}
        />)}
      </ul>
    );
  }

  if (!open) return null;

  const contents = (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex items-center gap-2.5 px-3.5 pt-4 pb-3.5">
        <span className="grid size-7 shrink-0 place-items-center rounded-md bg-raised text-accent">
          <SquareTerminal size={17} aria-hidden="true" />
        </span>
        <span id="workspace-sidebar-title" className="flex-1 truncate text-sm font-semibold tracking-tight">Agentic Code</span>
        {narrow && <button type="button" onClick={onClose} className={groupButton} aria-label="Lukk sidepanelet"><X size={17} aria-hidden="true" /></button>}
      </div>
      <div className="px-3">
        <div className="mb-3 flex gap-1.5">
          <button ref={search} type="button" onClick={() => act(onOpenCommandPalette, false)}
            aria-label="Hurtigsøk" aria-keyshortcuts="Control+k Meta+k" title="Hurtigsøk (Ctrl+K)"
            className="flex h-8 min-w-0 flex-1 items-center justify-between gap-1 rounded-lg border border-border px-2 text-muted hover:bg-raised hover:text-foreground">
            <Search size={14} aria-hidden="true" />
            <kbd className="truncate font-sans text-[11px]">Ctrl+K</kbd>
          </button>
          <button type="button" onClick={() => act(() => { newThread(); onNavigate(); }, false)} aria-keyshortcuts="Alt+N"
            className="inline-flex h-8 shrink-0 items-center justify-center gap-1.5 rounded-lg bg-accent px-3 text-xs font-semibold text-on-accent hover:opacity-90">
            <Plus size={14} aria-hidden="true" /> Ny tråd
          </button>
        </div>
        <div role="group" aria-label="Visning" className="mb-4 grid grid-cols-[1.15fr_.9fr_1fr] gap-0.5 rounded-lg bg-raised p-0.5">
          {tabs.map(({ id, label }) => (
            <button key={id} type="button" aria-pressed={view === id} onClick={() => setView(id)}
              className="flex min-w-0 items-center justify-center gap-1 rounded-md px-0.5 py-1.5 text-xs font-medium text-muted hover:text-foreground aria-pressed:bg-surface aria-pressed:text-foreground aria-pressed:shadow-xs">
              {label}
              {id === "inbox" && attention.length > 0 && (
                <span className="rounded bg-accent/15 px-1 text-[10px] tabular-nums text-accent"
                  aria-label={`${attention.length} trenger deg`}>{attention.length}</span>
              )}
            </button>
          ))}
        </div>
      </div>
      <nav aria-label="Arbeidsområde" className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-2.5">
        {view === "inbox" && <>
          {!!attention.length && <Section label="Trenger deg">{renderThreads(attention, "inbox")}</Section>}
          {!!recent.length && <Section label="Nylig">{renderThreads(recent, "inbox")}</Section>}
          {!attention.length && !recent.length && <p className="px-2.5 py-2 text-xs text-muted">Innboksen er tom.</p>}
        </>}
        {view === "threads" && <>
          {renderThreads(ordered.filter(({ archived }) => !archived), "list")}
          {!ordered.some(({ archived }) => !archived) && <p className="px-2.5 py-2 text-xs text-muted">Ingen aktive tråder.</p>}
          {ordered.some(({ archived }) => archived) && (
            <details className="mt-4">
              <summary className="cursor-pointer px-2.5 py-1 text-xs text-muted">Arkiverte</summary>
              {renderThreads(ordered.filter(({ archived }) => archived), "list")}
            </details>
          )}
        </>}
        {view === "projects" && <>
          <button type="button" className="mb-2 flex h-8 w-full items-center gap-2 rounded-md px-2 text-xs font-medium text-accent hover:bg-raised"
            onClick={() => act(onAddProject, false)}><Plus size={14} aria-hidden="true" /> Prosjekt</button>
          {!visibleProjects.length && <p className="px-2.5 py-2 text-xs text-muted">Ingen prosjekter ennå.</p>}
          {visibleProjects.map((project) => {
            const expanded = !collapsed.includes(project.id);
            const rows = ordered.filter((thread) => thread.projectId === project.id && !thread.archived);
            const listId = `project-threads-${project.id}`;
            return (
              <section key={project.id} className="mb-2">
                <div className="flex items-center gap-0.5 rounded-md hover:bg-raised">
                  <button type="button" title={project.name} aria-expanded={expanded} aria-controls={listId}
                    onClick={() => setCollapsed((current) => expanded ? [...current, project.id] : current.filter((id) => id !== project.id))}
                    className={`flex min-w-0 flex-1 items-center gap-1.5 rounded-md py-1.5 pl-1.5 text-left text-[13px] font-medium ${project.id === projectId ? "text-foreground" : "text-muted"}`}>
                    <ChevronsUpDown size={12} aria-hidden="true" className="shrink-0 opacity-70" />
                    <Folder size={14} aria-hidden="true" className="shrink-0" />
                    <span className="truncate">{project.name}</span>
                  </button>
                  <button type="button" className={groupButton} title="Ny tråd" aria-label={`Ny tråd i ${project.name}`}
                    onClick={() => act(() => { newThread(project.id); onNavigate(); }, false)}><Plus size={14} aria-hidden="true" /></button>
                  <button type="button" className={groupButton} title="Prosjektinnstillinger" aria-label={`Innstillinger for ${project.name}`}
                    onClick={() => act(() => onOpenProjectSettings(project), false)}><Settings size={13} aria-hidden="true" /></button>
                </div>
                <div id={listId} hidden={!expanded} className="ml-3 border-l border-border pl-1">
                  {renderThreads(rows, "project")}
                </div>
              </section>
            );
          })}
        </>}
      </nav>
      <footer className="flex shrink-0 flex-nowrap items-center justify-between gap-0.5 border-t border-border px-1.5 py-2">
        <button type="button" className={footerButton} onClick={() => act(onOpenUsage, false)}>
          <ChartNoAxesColumn size={13} className="shrink-0" aria-hidden="true" /> Bruk
        </button>
        <button type="button" className={footerButton} onClick={() => act(onOpenSetup, false)}
          aria-label={`Oppsett, ${readyAgents.length} av ${agents.length} agenter klare`}
          title={`${readyAgents.length} av ${agents.length} agenter klare`}>
          <Check size={13} className="shrink-0" aria-hidden="true" /> Oppsett
        </button>
        <button type="button" className={footerButton} onClick={() => act(onOpenSettings, false)}>
          <Settings size={13} className="shrink-0" aria-hidden="true" /> Innstillinger
        </button>
      </footer>
    </div>
  );

  if (!narrow) return <aside id="workspace-sidebar" aria-labelledby="workspace-sidebar-title" className={`${sidebarSurface} shrink-0`}>{contents}</aside>;

  return (
    <dialog ref={dialog} id="workspace-sidebar" role="dialog" aria-labelledby="workspace-sidebar-title" aria-modal="true"
      onCancel={(event) => { event.preventDefault(); onClose(); }}
      onClick={(event) => { if (event.target === event.currentTarget) onClose(); }}
      onKeyDown={(event) => {
        if (event.key !== "Tab") return;
        const buttons = [...event.currentTarget.querySelectorAll<HTMLButtonElement>("button:not(:disabled), summary")]
          .filter((button) => button.tabIndex >= 0 && button.getClientRects().length > 0);
        const edge = event.shiftKey ? buttons[0] : buttons.at(-1);
        if (document.activeElement !== edge) return;
        event.preventDefault();
        (event.shiftKey ? buttons.at(-1) : buttons[0])?.focus();
      }}
      className={`${sidebarSurface} fixed inset-y-0 left-0 m-0 max-h-none border-y-0 border-l-0 p-0 shadow-2xl backdrop:bg-black/45`}>
      {contents}
    </dialog>
  );
}
