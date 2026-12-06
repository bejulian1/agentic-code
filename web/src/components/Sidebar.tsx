import { shortcutHint } from "../lib/keybindings.ts";
import { legacyOverridesV2 } from "./settings/keybindings-v2-model.ts";
import { buildSnoozeMenu, normalizeSnoozeRules, SNOOZE_INDEFINITE_LABEL } from "./settings/threads-settings-model.ts";
import { submenuPosition } from "../lib/menu-position.ts";
import type { SettingsSectionId } from "../lib/settings-compat.ts";
import {
  useEffect, useId, useLayoutEffect, useRef, useState, useSyncExternalStore,
  type CSSProperties, type HTMLAttributes, type KeyboardEvent as ReactKeyboardEvent, type MouseEvent as ReactMouseEvent, type ReactNode,
} from "react";
import {
  AlarmClock, AlarmClockOff, Archive, ArchiveRestore, ArrowLeft, ArrowRight, Bot, CalendarClock, ChartNoAxesColumn, Check, ChevronDown, ChevronRight,
  CircleCheck, CircleDot, Clock3, Copy, Ellipsis, Filter, Folder, FolderGit2, FolderInput, FolderPlus, GitBranch, GitPullRequest, Hash, Layers, Link2, ListTree, Monitor, Moon, Pencil, Pin, PinOff,
  Plus, RefreshCw, Search, Settings, SlidersHorizontal, Sparkles, SquarePen, SquareTerminal, Target, Trash2, X,
} from "lucide-react";
import { isIndefiniteSnooze, type AgentStatus, type Project, type Thread, type WorkspaceDiffStats } from "../../../shared/protocol.ts";
import {
  childCounts, formatDiffDelta, machineLabel, rowItems, showMoreLabel, sidebarRowLayout, snoozeMenuEntries, threadContextMenu, threadCopyTargets,
  visibleProjectThreads, type ThreadMenuAction, type ThreadMenuEntry,
} from "../lib/sidebar-model.ts";
import { DEFAULT_SIDEBAR_ROW, type SidebarRowItemId, type SidebarRowLayout } from "./settings/appearance-v2-model.ts";
import { resolveLabs } from "./settings/MaintenanceLabsSettingsV2.tsx";
import { currentHostname, ThreadHoverCard, useThreadHoverCard } from "./ThreadHoverCard.tsx";
import { clampSidebarWidth, separatorKey, SIDEBAR_WIDTH } from "../lib/navigation.ts";
import { useAppStore } from "../state/store.tsx";
import { compareThreads, filterProjects, moveCursor, sortProjects, type ThreadSortOrder } from "../lib/project-picker.ts";
import { AgentBrandIcon, GitHostBrandIcon } from "./BrandIcons.tsx";
import { ProjectIcon } from "./ProjectIcon.tsx";
import { ModalFrame, outlineButtonClass, primaryButtonClass } from "./SettingsPrimitives.tsx";

const narrowQuery = "(width < 860px)";
/** Smaller, quieter icon triggers for the top chrome. */
const quietButton = "inline-grid size-6.5 shrink-0 place-items-center rounded-md text-faint hover:bg-hover hover:text-foreground aria-pressed:bg-raised aria-pressed:text-foreground focus-visible:outline-2 focus-visible:outline-ring";
/** Compact hover actions on a thread card: 20 px tall so they sit inside the top metadata row. */
const quickAction = "inline-grid h-5 w-6 shrink-0 place-items-center rounded text-muted hover:bg-hover hover:text-foreground aria-expanded:bg-raised aria-expanded:text-foreground";
const iconButton = "inline-grid size-7 shrink-0 place-items-center rounded-md text-muted hover:bg-hover hover:text-foreground aria-pressed:bg-raised aria-pressed:text-foreground aria-expanded:bg-raised aria-expanded:text-foreground";
const sidebarSurface = "h-dvh max-w-[calc(100vw-2rem)] overflow-hidden border-r border-border bg-sidebar text-foreground";
const WIDTH_KEY = "agentic.sidebar.width";

function readSidebarWidth() {
  try { const value = Number(localStorage.getItem(WIDTH_KEY)); return value ? clampSidebarWidth(value) : SIDEBAR_WIDTH.default; }
  catch { return SIDEBAR_WIDTH.default; }
}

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

/** Threads that need the user (approval or unread) and the rest, without archived or snoozed threads. */
export function getInboxSections(threads: readonly Thread[], now = Date.now()) {
  const current = threads.filter((thread) => !thread.archived && !(thread.snoozedUntil && thread.snoozedUntil > now));
  return {
    attention: current.filter((thread) => thread.awaitingApproval || thread.unread),
    recent: current.filter((thread) => !thread.awaitingApproval && !thread.unread),
  };
}

/** A thread counts as working while a turn runs or waits for an approval. */
export function isWorking(thread: Pick<Thread, "running" | "awaitingApproval">) {
  return thread.running || thread.awaitingApproval;
}

export interface SidebarFilter {
  now?: number;
  separateWorking: boolean;
  projectId?: string | null;
  query?: string;
  /** Only threads carrying this tag. */
  tag?: string | null;
  projects?: readonly Pick<Project, "id" | "name">[];
  /** «Sortering av tråder» (`sidebarThreadSortOrder`); pinned threads stay first. */
  threadSort?: ThreadSortOrder;
}

/**
 * Splits threads into the inbox, the docked Arbeider drawer and the Ferdig drawer.
 * Settled (archived) threads never appear in the inbox. Working threads stay in the inbox
 * unless separateWorking is set. Snoozed threads are hidden until they wake up.
 */
export function getSidebarSections(threads: readonly Thread[], filter: SidebarFilter) {
  const now = filter.now ?? Date.now();
  const normalize = (text: string) => text.normalize("NFKC").toLocaleLowerCase("nb");
  const terms = normalize(filter.query ?? "").trim().split(/\s+/).filter(Boolean);
  const names = new Map(filter.projects?.map(({ id, name }) => [id, name]));
  const matches = (thread: Thread) => {
    if (filter.projectId && thread.projectId !== filter.projectId) return false;
    if (filter.tag && !thread.tags.includes(filter.tag)) return false;
    if (!terms.length) return true;
    const haystack = normalize([thread.title, names.get(thread.projectId), thread.branch,
      thread.linkedReview && `#${thread.linkedReview.number}`].filter(Boolean).join(" "));
    return terms.every((term) => haystack.includes(term));
  };
  const ordered = threads.filter(matches).sort(compareThreads(filter.threadSort));
  const active = ordered.filter((thread) => !thread.archived && !(thread.snoozedUntil && thread.snoozedUntil > now));
  return {
    inbox: filter.separateWorking ? active.filter((thread) => !isWorking(thread)) : active,
    working: filter.separateWorking ? active.filter(isWorking) : [],
    settled: ordered.filter((thread) => thread.archived),
    snoozed: ordered.filter((thread) => !thread.archived && !!thread.snoozedUntil && thread.snoozedUntil > now)
      .sort((a, b) => (a.snoozedUntil ?? 0) - (b.snoozedUntil ?? 0)),
  };
}

/** Tags on threads that are still in play, most used first. */
export function sidebarTags(threads: readonly Pick<Thread, "tags" | "archived">[]) {
  const counts = new Map<string, number>();
  for (const thread of threads) if (!thread.archived) for (const tag of thread.tags) counts.set(tag, (counts.get(tag) ?? 0) + 1);
  return [...counts].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0], "nb")).map(([tag]) => tag);
}

/** Compact Norwegian age or duration: «nå», «45s», «7m», «14t», «3d», «2u». */
export function formatAge(ms: number, { seconds = false } = {}): string {
  const s = Math.max(0, Math.floor(ms / 1000));
  if (s < 60) return seconds ? `${s}s` : "nå";
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h}t`;
  const d = Math.floor(h / 24);
  return d < 14 ? `${d}d` : `${Math.floor(d / 7)}u`;
}

export type ThreadStatus =
  | { kind: "working" | "waiting"; elapsed: number }
  | { kind: "done" | "error" }
  | { kind: "age"; age: number };

export function threadStatus(thread: Thread, now: number, since?: number): ThreadStatus {
  const elapsed = now - (since ?? thread.updatedAt);
  if (thread.awaitingApproval) return { kind: "waiting", elapsed };
  if (thread.running) return { kind: "working", elapsed };
  if (thread.unread && thread.lastStatus === "done") return { kind: "done" };
  if (thread.unread && thread.lastStatus === "error") return { kind: "error" };
  return { kind: "age", age: now - thread.updatedAt };
}

export function StatusLabel({ status }: { status: ThreadStatus }) {
  switch (status.kind) {
    case "working":
    case "waiting": {
      const waiting = status.kind === "waiting";
      return (
        <span role="status" className={`inline-flex shrink-0 items-center gap-1 text-[0.71875rem] font-medium tabular-nums ${waiting ? "text-warning" : "text-accent-fg"}`}>
          <span aria-hidden="true" className="working-ring size-[11px]" />
          {waiting ? "Venter" : "Jobber"} {formatAge(status.elapsed, { seconds: true })}
        </span>
      );
    }
    case "done":
      return <span className="inline-flex shrink-0 items-center gap-1 text-[0.71875rem] font-medium text-success">
        <CircleCheck size={12} aria-hidden="true" /> Ferdig
      </span>;
    case "error":
      return <span className="shrink-0 text-[0.71875rem] font-medium text-danger">Feilet</span>;
    case "age":
      return <span className="shrink-0 text-[0.71875rem] tabular-nums text-faint">{formatAge(status.age)}</span>;
  }
}

export interface ThreadCardProps {
  thread: Thread;
  project?: Project;
  agent?: AgentStatus;
  selected: boolean;
  status: ThreadStatus;
  hideProject?: boolean;
  renaming?: boolean;
  menuOpen?: boolean;
  onSelect: () => void;
  onSettle?: () => void;
  /** Opens the snooze presets under the clock button. */
  onSnooze?: (trigger: HTMLElement) => void;
  /** Opens the thread menu at the pointer (right-click) or under the given button. */
  onOpenMenu?: (point: { x: number; y: number }, trigger: HTMLElement) => void;
  onRename?: (title: string | null) => void;
  /** Live change counts for the thread's workspace (`store.diffStats[thread.id]`), shown as `+30 −4`. */
  diff?: WorkspaceDiffStats | null;
  /** Number of subagent threads under this thread. */
  subagents?: number;
  /** «Sidepanelrad» placements from Innstillinger › Utseende. Defaults to DEFAULT_SIDEBAR_ROW. */
  rowLayout?: SidebarRowLayout;
  /** T3 two-line rows (Eksperimenter › Tolinjers mapperader): title + status, then machine + badges. */
  twoLine?: boolean;
  /** Machine label for the second line of two-line rows. */
  machine?: string;
  /** Hover-card handlers (pointer enter/leave, focus/blur) for the row. */
  hoverProps?: Pick<HTMLAttributes<HTMLLIElement>, "onPointerEnter" | "onPointerLeave" | "onFocus" | "onBlur">;
}

/** The small badges a row can carry: diff delta, goal, subagent count. */
function DiffDeltaBadge({ diff }: { diff?: WorkspaceDiffStats | null }) {
  const delta = formatDiffDelta(diff);
  if (!delta) return null;
  return <span className="t3-diff-delta" title={delta.label}>
    <span className="sr-only">{delta.label}</span>
    <span aria-hidden="true" className="t3-diff-delta-add">{delta.added}</span>
    <span aria-hidden="true" className="t3-diff-delta-del">{delta.removed}</span>
  </span>;
}

function GoalBadge({ thread }: { thread: Pick<Thread, "goalMode" | "goalSummary"> }) {
  if (!thread.goalMode) return null;
  return <span className="t3-goal-badge" title={thread.goalSummary ? `Mål: ${thread.goalSummary}` : "Jobber mot et mål"}>
    <Target size={10} aria-hidden="true" />Mål
  </span>;
}

function SubagentCount({ count }: { count?: number }) {
  if (!count) return null;
  return <span className="t3-sub-count" title={count === 1 ? "1 underagent" : `${count} underagenter`}>
    <Layers size={11} aria-hidden="true" />{count}<span className="sr-only"> underagenter</span>
  </span>;
}

function ReviewBadge({ review }: { review: Thread["linkedReview"] }) {
  if (!review) return null;
  return <span className="inline-flex shrink-0 items-center gap-0.5 text-accent-fg" title={`${review.label} #${review.number}`}>
    <GitHostBrandIcon icon={review.hostId} size={11} />
    <span className="tabular-nums">{review.label === "MR" ? "!" : "#"}{review.number}</span>
  </span>;
}

/** T3 two-line row: title and status on top, machine (or project) and badges below; items follow «Sidepanelrad». */
function TwoLineRow({ thread, project, agent, selected, status, hideProject, diff, subagents, layout, machine }: {
  thread: Thread; project?: Project; agent?: AgentStatus; selected: boolean; status: ThreadStatus; hideProject?: boolean;
  diff?: WorkspaceDiffStats | null; subagents?: number; layout: SidebarRowLayout; machine: string;
}) {
  const title = thread.title || "Ny tråd";
  const working = status.kind === "working" || status.kind === "waiting";
  const emphasis = thread.unread || selected ? "font-semibold text-foreground" : working ? "font-medium text-foreground/90" : "font-medium text-foreground/80";
  const item = (id: SidebarRowItemId): ReactNode => {
    switch (id) {
      case "project": return hideProject ? null : <span key={id} className="inline-flex min-w-0 items-center gap-1 text-muted">
        <ProjectIcon project={project} size={12} /><span className="truncate">{project?.name ?? "Uten prosjekt"}</span></span>;
      case "branch": return thread.branch ? <span key={id} className="inline-flex min-w-0 items-center gap-1">
        <GitBranch size={11} aria-hidden="true" className="shrink-0" /><span className="truncate font-mono text-[0.6875rem]">{thread.branch}</span></span> : null;
      case "diff": return <DiffDeltaBadge key={id} diff={diff} />;
      case "elapsed": return working ? null : <StatusLabel key={id} status={status} />;
      case "agent": return agent ? <AgentBrandIcon key={id} brand={agent.brand} size={12} label={agent.name} /> : null;
      case "pr": return <ReviewBadge key={id} review={thread.linkedReview} />;
      case "goal": return <GoalBadge key={id} thread={thread} />;
      case "tags": return thread.tags.length ? <span key={id} className="truncate text-faint">{thread.tags.slice(0, 2).map((tag) => `#${tag}`).join(" ")}</span> : null;
    }
  };
  const top = rowItems(layout, "top").map(item);
  const bottom = rowItems(layout, "bottom").map(item);
  // Subagents sit next to the diff (bottom when the diff is off). «Mål: Av» hides the goal badge, like every item.
  const subLine = layout.diff === "top" ? "top" : "bottom";
  const unreadDot = thread.unread && !working && <span role="img" aria-label="Ulest" className="size-1.5 shrink-0 rounded-full bg-accent" />;
  return <>
    <span className="flex min-w-0 items-center gap-1.5">
      {unreadDot}
      <span className={`min-w-0 flex-1 truncate text-[0.84375rem] leading-5 ${emphasis}`}>{title}</span>
      {thread.pinned && <span className="sr-only">Festet. </span>}
      {working && <StatusLabel status={status} />}
      <span className="t3-row-badges text-[0.6875rem]">
        {subLine === "top" && <SubagentCount count={subagents} />}
        {top}
      </span>
    </span>
    <span className="mt-0.5 flex min-w-0 items-center gap-1.5 text-[0.71875rem] text-faint">
      <Monitor size={11} aria-hidden="true" className="shrink-0" />
      <span className="min-w-0 flex-1 truncate" title={thread.worktreePath ?? undefined}>{machine}</span>
      <span className="t3-row-badges">
        {subLine === "bottom" && <SubagentCount count={subagents} />}
        {bottom}
      </span>
    </span>
  </>;
}

/** Inline title editor: Enter or blur saves, Escape cancels. */
function RenameField({ title, onDone }: { title: string; onDone: (title: string | null) => void }) {
  const [value, setValue] = useState(title);
  const done = useRef(false);
  const finish = (next: string | null) => {
    if (done.current) return;
    done.current = true;
    onDone(next === null || !next.trim() || next.trim() === title ? null : next.trim());
  };
  return (
    <input autoFocus value={value} maxLength={200} aria-label="Nytt navn på tråden" spellCheck={false}
      onFocus={(event) => event.currentTarget.select()} onChange={(event) => setValue(event.target.value)}
      onBlur={() => finish(value)}
      onKeyDown={(event) => {
        if (event.key === "Enter") { event.preventDefault(); finish(value); }
        else if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); finish(null); }
      }}
      className="h-7 w-full min-w-0 rounded-md border border-border-strong bg-surface px-2 text-[0.84375rem] text-foreground focus:outline-none focus-visible:outline-2 focus-visible:outline-ring" />
  );
}

/** The pointer position, or just below the element for keyboard activation (Enter, Shift+F10, the menu key). */
function menuPoint(event: ReactMouseEvent<HTMLElement>) {
  if (event.detail === 0 && event.clientX === 0 && event.clientY === 0 || event.type === "click" && event.detail === 0) {
    const rect = event.currentTarget.getBoundingClientRect();
    return { x: rect.left, y: rect.bottom + 4 };
  }
  return { x: event.clientX, y: event.clientY };
}

/** Three calm lines: project and status, the title, then workspace, review and agent. */
export function ThreadCard({
  thread, project, agent, selected, status, hideProject, renaming, menuOpen, onSelect, onSettle, onSnooze, onOpenMenu, onRename,
  diff, subagents, rowLayout, twoLine = false, machine = "denne maskinen", hoverProps,
}: ThreadCardProps) {
  const review = thread.linkedReview;
  // Classic rows keep their three-line structure; «Sidepanelrad» decides which items show (Av hides them).
  const layout = rowLayout ?? DEFAULT_SIDEBAR_ROW;
  const show = (id: SidebarRowItemId) => layout[id] !== "off";
  const showProject = !hideProject && show("project");
  const WorkspaceIcon = thread.worktreePath ? FolderGit2 : GitBranch;
  const title = thread.title || "Ny tråd";
  const emphasis = thread.unread || selected ? "font-semibold text-foreground" : "font-medium text-foreground/90";
  const unreadDot = thread.unread && !isWorking(thread)
    && <span role="img" aria-label="Ulest" className="size-1.5 shrink-0 rounded-full bg-accent" />;
  if (renaming && onRename) return (
    <li className="min-w-0 rounded-lg bg-raised px-1.5 py-1.5"><RenameField title={title} onDone={onRename} /></li>
  );
  return (
    <li className={`group relative min-w-0 rounded-lg transition-colors ${selected ? "bg-raised" : "hover:bg-hover/70 focus-within:bg-hover/70"}`}
      data-thread-row={thread.id} {...hoverProps}
      onContextMenu={onOpenMenu && ((event) => {
        event.preventDefault();
        onOpenMenu(menuPoint(event), event.currentTarget.querySelector("button") ?? event.currentTarget);
      })}>
      <button type="button" onClick={onSelect} aria-current={selected ? "page" : undefined} title={hoverProps ? undefined : title}
        className={`block w-full min-w-0 rounded-lg px-2.5 text-left ${twoLine ? "py-1.5" : "py-2"}`}>
        {twoLine ? <TwoLineRow thread={thread} project={project} agent={agent} selected={selected} status={status} hideProject={hideProject}
          diff={diff} subagents={subagents} layout={rowLayout ?? DEFAULT_SIDEBAR_ROW} machine={machine} /> : <>
        <span className="flex min-w-0 items-center gap-1.5">
          {showProject && <>
            <ProjectIcon project={project} size={14} />
            <span className="min-w-0 flex-1 truncate text-[0.71875rem] text-muted">{project?.name ?? "Uten prosjekt"}</span>
          </>}
          {!showProject && <>
            {unreadDot}
            <span className={`min-w-0 flex-1 truncate text-[0.84375rem] leading-5 ${emphasis}`}>{title}</span>
          </>}
          {thread.pinned && <span className="sr-only">Festet. </span>}
          {(status.kind === "working" || status.kind === "waiting" || show("elapsed")) && <StatusLabel status={status} />}
        </span>
        {showProject && (
          <span className={`mt-0.5 flex min-w-0 items-center gap-1.5 text-[0.84375rem] leading-5 ${emphasis}`}>
            {unreadDot}
            <span className="truncate">{title}</span>
          </span>
        )}
        <span className="mt-0.5 flex min-w-0 items-center gap-1.5 text-[0.71875rem] text-faint">
          {(thread.branch || thread.worktreePath) ? <>
            <WorkspaceIcon size={11} aria-hidden="true" className="shrink-0" />
            <span className="min-w-0 truncate font-mono text-[0.6875rem]" title={thread.worktreePath ?? undefined}>
              {thread.branch ?? "Arbeidstre"}
            </span>
          </> : <span className="min-w-0 truncate">Gjeldende mappe</span>}
          {show("pr") && <ReviewBadge review={review} />}
          {show("tags") && thread.tags.length > 0 && <span className="truncate text-faint">{thread.tags.slice(0, 2).map((tag) => `#${tag}`).join(" ")}</span>}
          <span className="t3-row-badges ml-auto">
            <SubagentCount count={subagents} />
            {show("diff") && <DiffDeltaBadge diff={diff} />}
            {show("goal") && <GoalBadge thread={thread} />}
            {agent && show("agent") && <AgentBrandIcon brand={agent.brand} size={12} label={agent.name} />}
          </span>
        </span>
        </>}
      </button>
      {(onSettle || onSnooze || onOpenMenu) && (
        // Pinned to the top metadata row (h-5) so the title on row 2 is never covered; a short fade on the left keeps
        // the clipped metadata from ending in a hard edge.
        <div className={`pointer-events-none absolute top-1.5 right-1.5 flex h-5 items-center gap-0.5 rounded opacity-0 transition-opacity duration-150 before:pointer-events-none before:absolute before:inset-y-0 before:-left-4 before:w-4 before:bg-linear-to-l before:to-transparent ${selected ? "before:from-raised" : "before:from-(--quick-bg)"} group-hover:pointer-events-auto group-hover:opacity-100 group-focus-within:pointer-events-auto group-focus-within:opacity-100 has-[[aria-expanded=true]]:pointer-events-auto has-[[aria-expanded=true]]:opacity-100 ${selected ? "bg-raised" : "bg-(--quick-bg)"}`}
          /* The row is hover/70 over the sidebar while the actions show; match it with a solid colour. */
          style={{ "--quick-bg": "color-mix(in srgb, var(--hover) 70%, var(--sidebar))" } as CSSProperties}>
          {onSnooze && <button type="button" onClick={(event) => onSnooze(event.currentTarget)} className={quickAction} aria-haspopup="menu"
            title="Slumre …" aria-label={`Slumre ${title}`}><Clock3 size={12} aria-hidden="true" /></button>}
          {onSettle && <button type="button" onClick={onSettle} className={quickAction}
            title="Marker som ferdig" aria-label={`Marker ${title} som ferdig`}><Check size={13} aria-hidden="true" /></button>}
          {onOpenMenu && <button type="button" aria-haspopup="menu" aria-expanded={!!menuOpen} className={quickAction} title="Flere valg"
            aria-label={`Flere valg for ${title}`} onClick={(event) => onOpenMenu(menuPoint(event), event.currentTarget)}>
            <Ellipsis size={13} aria-hidden="true" /></button>}
        </div>
      )}
    </li>
  );
}

/** One muted line per settled thread, as in the collapsed archive. */
export function SettledRow({ thread, project, selected, now, onSelect, onRestore, onOpenMenu, renaming, onRename,
  restoreLabel = "Flytt tilbake til innboksen", restoreIcon, meta }: {
  thread: Thread; project?: Project; selected: boolean; now: number; onSelect: () => void; onRestore: () => void;
  onOpenMenu?: ThreadCardProps["onOpenMenu"]; renaming?: boolean; onRename?: (title: string | null) => void;
  restoreLabel?: string; restoreIcon?: ReactNode; meta?: string;
}) {
  const review = thread.linkedReview;
  const title = thread.title || "Ny tråd";
  if (renaming && onRename) return <li className="min-w-0 rounded-md bg-raised p-1"><RenameField title={title} onDone={onRename} /></li>;
  return (
    <li className={`group relative flex min-w-0 items-center rounded-md ${selected ? "bg-raised" : "hover:bg-hover focus-within:bg-hover"}`}
      onContextMenu={onOpenMenu && ((event) => {
        event.preventDefault();
        onOpenMenu(menuPoint(event), event.currentTarget.querySelector("button") ?? event.currentTarget);
      })}>
      <button type="button" onClick={onSelect} title={title} aria-current={selected ? "page" : undefined}
        className="flex min-w-0 flex-1 items-center gap-2 rounded-md px-2.5 py-1.5 text-left text-[0.78125rem] text-muted">
        <span className="opacity-70 grayscale"><ProjectIcon project={project} size={14} /></span>
        <span className={`min-w-0 flex-1 truncate ${selected ? "text-foreground" : ""}`}>{title}</span>
        {review && <span className="shrink-0 text-[0.6875rem] tabular-nums text-faint">{review.label === "MR" ? "!" : "#"}{review.number}</span>}
        <span className="shrink-0 text-[0.6875rem] tabular-nums text-faint group-hover:invisible group-focus-within:invisible">{meta ?? formatAge(now - thread.updatedAt)}</span>
      </button>
      <button type="button" onClick={onRestore} title={restoreLabel} aria-label={`${restoreLabel}: ${title}`}
        className={`${iconButton} pointer-events-none absolute right-1 opacity-0 group-hover:pointer-events-auto group-hover:opacity-100 group-focus-within:pointer-events-auto group-focus-within:opacity-100`}>
        {restoreIcon ?? <ArchiveRestore size={13} aria-hidden="true" />}
      </button>
    </li>
  );
}

export interface ThreadMenuItem {
  label: string;
  icon?: ReactNode;
  onSelect?: () => void;
  danger?: boolean;
  disabled?: boolean;
  /** Right-aligned detail, e.g. the snooze time. */
  hint?: string;
  /** Tooltip, e.g. why the entry is disabled. */
  title?: string;
  /** Hairline above the entry inside a flyout. */
  separator?: boolean;
  /** Makes the entry a «▸» flyout: hover, → or Enter opens it; ← or Escape closes it. */
  submenu?: readonly ThreadMenuItem[];
}

const contextItem = "flex w-full items-center gap-2.5 rounded-md px-2.5 py-1.5 text-left hover:bg-hover focus:bg-hover focus:outline-none disabled:opacity-40 aria-expanded:bg-hover";
const contextFrame = "fixed z-50 max-h-[calc(100dvh-1rem)] overflow-y-auto rounded-xl border border-border-strong bg-surface p-1 text-[0.8125rem] shadow-popover";

/** Arrow keys, Home and End over the enabled items of one menu list. Returns whether the key was handled. */
function roveFocus(event: ReactKeyboardEvent<HTMLElement>) {
  const items = [...event.currentTarget.querySelectorAll<HTMLButtonElement>('[role="menuitem"]:not(:disabled)')];
  const index = items.indexOf(document.activeElement as HTMLButtonElement);
  const move = (next: number) => { event.preventDefault(); items.at(next % items.length)?.focus(); };
  if (event.key === "ArrowDown") move(index + 1);
  else if (event.key === "ArrowUp") move(index - 1);
  else if (event.key === "Home") move(0);
  else if (event.key === "End") move(items.length - 1);
  else return false;
  return true;
}

/**
 * Right-click and «…» menu for a thread: groups separated by hairlines, kept inside the viewport, with T3's «▸»
 * flyouts («Slumre», «Flytt til prosjekt», «Kopier») placed beside their row by `submenuPosition` (flipped and
 * clamped, never clipped by the scrolling list). Escape, Tab, a click outside, scrolling the page or resizing closes it.
 */
export function ThreadContextMenu({ label, point, trigger, groups, onClose }: {
  label: string;
  point: { x: number; y: number };
  /** A «…» button that toggles the menu itself, so pressing it should not count as a click outside. */
  trigger?: HTMLElement | null;
  groups: readonly (readonly ThreadMenuItem[])[];
  onClose: (restoreFocus: boolean) => void;
}) {
  const menu = useRef<HTMLDivElement>(null);
  const sub = useRef<HTMLDivElement>(null);
  const [position, setPosition] = useState<{ left: number; top: number } | null>(null);
  const [flyout, setFlyout] = useState<{ label: string; anchor: HTMLElement; focus: boolean } | null>(null);
  const [subPlace, setSubPlace] = useState<{ left: number; top: number } | null>(null);
  const openItem = flyout ? groups.flat().find((item) => item.label === flyout.label && item.submenu && !item.disabled) : undefined;

  useLayoutEffect(() => {
    const element = menu.current;
    if (!element) return;
    const margin = 8;
    const { width, height } = element.getBoundingClientRect();
    setPosition({
      left: Math.max(margin, Math.min(point.x, window.innerWidth - width - margin)),
      top: Math.max(margin, Math.min(point.y, window.innerHeight - height - margin)),
    });
    setFlyout(null);
    // Not visibility:hidden while measuring: hidden elements cannot take focus.
    element.querySelector<HTMLButtonElement>('[role="menuitem"]:not(:disabled)')?.focus({ preventScroll: true });
  }, [point]);

  useLayoutEffect(() => {
    const list = sub.current;
    if (!flyout || !list) { setSubPlace(null); return; }
    setSubPlace(submenuPosition(flyout.anchor.getBoundingClientRect(), { width: list.offsetWidth, height: list.offsetHeight },
      { width: window.innerWidth, height: window.innerHeight }));
    if (flyout.focus) list.querySelector<HTMLButtonElement>('[role="menuitem"]:not(:disabled)')?.focus({ preventScroll: true });
  }, [flyout, position, !!openItem]);

  useEffect(() => {
    const inside = (event: Event) => event.target instanceof Node && (!!menu.current?.contains(event.target) || !!sub.current?.contains(event.target));
    const pointer = (event: PointerEvent) => {
      const toggles = trigger?.hasAttribute("aria-haspopup") && event.target instanceof Node && trigger.contains(event.target);
      if (!inside(event) && !toggles) onClose(false);
    };
    const scroll = (event: Event) => { if (!inside(event)) onClose(false); };
    const dismiss = () => onClose(false);
    document.addEventListener("pointerdown", pointer, true);
    document.addEventListener("scroll", scroll, true);
    window.addEventListener("resize", dismiss);
    window.addEventListener("blur", dismiss);
    return () => {
      document.removeEventListener("pointerdown", pointer, true);
      document.removeEventListener("scroll", scroll, true);
      window.removeEventListener("resize", dismiss);
      window.removeEventListener("blur", dismiss);
    };
  }, [onClose, trigger]);

  function choose(item: ThreadMenuItem, element: HTMLElement) {
    if (item.disabled) return;
    if (item.submenu) { setFlyout({ label: item.label, anchor: element, focus: true }); return; }
    onClose(false);
    item.onSelect?.();
  }

  function closeFlyout() {
    const anchor = flyout?.anchor;
    setFlyout(null);
    if (anchor?.isConnected) anchor.focus({ preventScroll: true });
  }

  function keyDown(event: ReactKeyboardEvent<HTMLDivElement>) {
    if (roveFocus(event)) return;
    if (event.key === "ArrowRight") {
      const active = document.activeElement as HTMLElement | null;
      const item = groups.flat().find((entry) => entry.label === active?.dataset.label);
      if (active && item?.submenu && !item.disabled) { event.preventDefault(); setFlyout({ label: item.label, anchor: active, focus: true }); }
    } else if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); onClose(true); }
    else if (event.key === "Tab") { event.preventDefault(); onClose(true); }
  }

  function subKeyDown(event: ReactKeyboardEvent<HTMLDivElement>) {
    event.stopPropagation();
    if (roveFocus(event)) return;
    if (event.key === "ArrowLeft" || event.key === "Escape") { event.preventDefault(); closeFlyout(); }
    else if (event.key === "Tab") { event.preventDefault(); onClose(true); }
  }

  const row = (item: ThreadMenuItem, nested: boolean) => (
    <button key={item.label} type="button" role="menuitem" disabled={item.disabled} title={item.title} data-label={item.label}
      aria-haspopup={item.submenu ? "menu" : undefined} aria-expanded={item.submenu ? openItem?.label === item.label : undefined}
      onPointerEnter={nested ? undefined : (event) => {
        const anchor = event.currentTarget;
        if (item.submenu && !item.disabled) setFlyout((current) => current?.anchor === anchor ? current : { label: item.label, anchor, focus: false });
        else setFlyout(null);
      }}
      onClick={(event) => choose(item, event.currentTarget)}
      className={`${contextItem} ${item.danger ? "text-danger" : "text-foreground"}`}>
      {!nested && <span aria-hidden="true" className="grid size-4 shrink-0 place-items-center text-muted">{item.icon}</span>}
      {nested && item.icon && <span aria-hidden="true" className="grid size-4 shrink-0 place-items-center text-muted">{item.icon}</span>}
      <span className="min-w-0 flex-1 truncate">{item.label}</span>
      {item.hint && <span className="shrink-0 text-[0.6875rem] tabular-nums text-faint">{item.hint}</span>}
      {item.submenu && <ChevronRight size={13} aria-hidden="true" className="shrink-0 text-faint" />}
    </button>
  );

  return <>
    <div ref={menu} role="menu" aria-label={label} data-overflow="" tabIndex={-1} onKeyDown={keyDown}
      onContextMenu={(event) => event.preventDefault()} onScroll={() => setFlyout(null)}
      style={{ left: position?.left ?? point.x, top: position?.top ?? point.y, opacity: position ? undefined : 0 }}
      className={`${contextFrame} w-max min-w-56 max-w-[min(22rem,calc(100vw-1rem))]`}>
      {groups.filter((group) => group.length).map((group, index) => (
        <div key={index} role="group" className={index ? "mt-1 border-t border-border pt-1" : ""}>
          {group.map((item) => row(item, false))}
        </div>
      ))}
    </div>
    {openItem?.submenu && <div ref={sub} role="menu" aria-label={openItem.label} data-overflow="" data-submenu="" tabIndex={-1} onKeyDown={subKeyDown}
      onContextMenu={(event) => event.preventDefault()}
      style={subPlace ? { left: subPlace.left, top: subPlace.top } : { left: 0, top: 0, opacity: 0 }}
      className={`${contextFrame} w-max min-w-48 max-w-[min(20rem,calc(100vw-1rem))]`}>
      {openItem.submenu.length ? openItem.submenu.map((item, index) => [
        item.separator && index > 0 ? <div key={`sep-${index}`} role="separator" className="my-1 border-t border-border" /> : null,
        row(item, true),
      ]) : <p className="px-2.5 py-1.5 text-faint">Ingen valg</p>}
    </div>}
  </>;
}

/** 08:00 tomorrow in local time. */
export function tomorrowMorning(now = Date.now()) {
  const date = new Date(now);
  date.setDate(date.getDate() + 1);
  date.setHours(8, 0, 0, 0);
  return date.getTime();
}

/** A docked, collapsible drawer header: «Arbeider 2 ›» or «Ferdig 43 ›». */
export function DockSection({ id, label, count, open, onToggle, children }: {
  id: string; label: string; count: number; open: boolean; onToggle: () => void; children: ReactNode;
}) {
  return (
    <section aria-label={label} className="min-h-0 shrink-0">
      <button type="button" aria-expanded={open} aria-controls={id} onClick={onToggle}
        className="flex w-full items-center gap-2 rounded-md px-2.5 py-1.5 text-[0.78125rem] text-muted hover:bg-hover hover:text-foreground">
        <span className="font-medium">{label}</span>
        <span className="ml-auto tabular-nums text-faint">{count}</span>
        <ChevronRight size={13} aria-hidden="true" className={`shrink-0 transition-transform ${open ? "-rotate-90" : ""}`} />
      </button>
      <div id={id} hidden={!open}>{children}</div>
    </section>
  );
}

export interface SidebarProps {
  open: boolean;
  onClose: () => void;
  /** Opens Settings, optionally at a section such as «threads» for the snooze options. */
  onOpenSettings: (section?: SettingsSectionId) => void;
  onAddProject: () => void;
  onNavigate: () => void;
  onOpenSetup: () => void;
  onOpenUsage: () => void;
  onOpenProjectSettings: (project: Project) => void;
  onOpenCommandPalette: () => void;
  onToggleGitPanel?: () => void;
  onDeleteThread?: (thread: Thread) => void;
  gitPanelOpen?: boolean;
  usageOpen?: boolean;
  /** Footer PR and issue views; the open one is marked as current. */
  onOpenReviews?: (mode: "prs" | "issues") => void;
  reviewsOpen?: "prs" | "issues" | null;
  /** Back/forward through visited threads. */
  history?: { canBack: boolean; canForward: boolean; back: () => void; forward: () => void };
  /** Short toast notice for clipboard copy and snooze feedback. */
  notify?: (message: string) => void;
  /** «Generer tittel på nytt» from the thread menu (same as the top bar). */
  onRegenerateTitle?: (thread: Thread) => Promise<unknown>;
}

/** Remembers when each thread started working, so «Jobber 18s» counts from the start of the turn. */
function useWorkingSince(threads: readonly Thread[]) {
  const since = useRef(new Map<string, number>());
  const map = since.current;
  for (const thread of threads) {
    if (isWorking(thread)) {
      if (!map.has(thread.id)) map.set(thread.id, Math.min(thread.updatedAt, Date.now()));
    } else map.delete(thread.id);
  }
  return map;
}

/** «i morgen 08:00», «tor. 14:30» or «14:30» for when a snoozed thread wakes up. */
export function formatWake(at: number, now = Date.now()) {
  if (isIndefiniteSnooze(at)) return SNOOZE_INDEFINITE_LABEL;
  const date = new Date(at);
  const time = date.toLocaleTimeString("nb-NO", { hour: "2-digit", minute: "2-digit" });
  const day = new Date(now);
  day.setHours(0, 0, 0, 0);
  const days = Math.floor((at - day.getTime()) / 86_400_000);
  if (days <= 0) return time;
  if (days === 1) return `i morgen ${time}`;
  if (days < 7) return `${date.toLocaleDateString("nb-NO", { weekday: "short" })} ${time}`;
  return `${date.toLocaleDateString("nb-NO", { day: "numeric", month: "short" })} ${time}`;
}

/** Value for a datetime-local input, in local time. */
function localInputValue(at: number) {
  const date = new Date(at - new Date(at).getTimezoneOffset() * 60_000);
  return date.toISOString().slice(0, 16);
}

export function Sidebar({
  open, onClose, onAddProject, onNavigate, onOpenSettings, onOpenSetup, onOpenUsage, onOpenProjectSettings,
  onOpenCommandPalette, onToggleGitPanel, onDeleteThread, gitPanelOpen = false, usageOpen = false, onOpenReviews, reviewsOpen = null, history, notify,
  onRegenerateTitle,
}: SidebarProps) {
  const {
    agents, readyAgents, projects, threads, projectId, threadId, gitStatus, settings, newThread, selectThread, updateThread,
    updateSettings, reportError, createThread, refresh, diffStats,
  } = useAppStore();
  const narrow = useNarrowSidebar();
  const dialog = useRef<HTMLDialogElement>(null);
  const search = useRef<HTMLInputElement>(null);
  const filterMenu = useRef<HTMLDivElement>(null);
  const restoreFocus = useRef(true);
  const menuId = useId();
  const [query, setQuery] = useState("");
  const [projectFilter, setProjectFilter] = useState<string | null>(null);
  const [menuOpen, setMenuOpen] = useState(false);
  const [projectQuery, setProjectQuery] = useState("");
  const [projectCursor, setProjectCursor] = useState(0);
  const [collapsed, setCollapsed] = useState<string[]>([]);
  const [workingOpen, setWorkingOpen] = useState(true);
  const [settledOpen, setSettledOpen] = useState(false);
  const [threadMenu, setThreadMenu] = useState<{ thread: Thread; point: { x: number; y: number }; trigger: HTMLElement } | null>(null);
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [now, setNow] = useState(() => Date.now());
  const [tagFilter, setTagFilter] = useState<string | null>(null);
  const [snoozedOpen, setSnoozedOpen] = useState(false);
  const [snoozeMenu, setSnoozeMenu] = useState<{ thread: Thread; point: { x: number; y: number }; trigger: HTMLElement } | null>(null);
  const [customSnooze, setCustomSnooze] = useState<{ thread: Thread; value: string } | null>(null);
  const [width, setWidth] = useState(readSidebarWidth);
  const [refreshing, setRefreshing] = useState(false);
  const drag = useRef<{ x: number; width: number } | null>(null);
  /** Ends a resize drag; also runs on pointercancel and lost capture so `data-resizing` never sticks. */
  const endDrag = () => { drag.current = null; delete document.documentElement.dataset.resizing; };
  useEffect(() => endDrag, []);
  const newThreadKeys = shortcutHint("new-thread", legacyOverridesV2(settings.keybindings));
  const paletteKeys = shortcutHint("palette", legacyOverridesV2(settings.keybindings));
  const groupByProject = settings.sidebarGroupByProject;
  const separateWorking = settings.sidebarSeparateWorking;
  const visibleProjects = sortProjects(projects.filter(({ archived }) => !archived), settings.sidebarProjectSortOrder);
  const filterProject = projects.find(({ id }) => id === projectFilter) ?? null;
  const tags = sidebarTags(threads);
  const { inbox, working, settled, snoozed } = getSidebarSections(threads, {
    now, separateWorking, projectId: filterProject?.id ?? null, query, projects, tag: tagFilter, threadSort: settings.sidebarThreadSortOrder,
  });
  const since = useWorkingSince(threads);
  const anyWorking = threads.some(isWorking);
  // Indefinite snoozes never wake on their own, so they never arm the timer (and never overflow its 32-bit delay).
  const nextSnooze = threads.reduce((next, { snoozedUntil }) =>
    snoozedUntil && snoozedUntil > now && !isIndefiniteSnooze(snoozedUntil) ? Math.min(next, snoozedUntil) : next, Infinity);
  const projectById = new Map(projects.map((project) => [project.id, project]));
  const agentById = new Map(agents.map((agent) => [agent.id, agent]));
  const [expandedProjects, setExpandedProjects] = useState<string[]>([]);
  const rowLayout = sidebarRowLayout(settings);
  const twoLine = resolveLabs(settings).twoLineFolderRows;
  const machine = machineLabel(currentHostname());
  const subagentsByThread = childCounts(threads);
  const hover = useThreadHoverCard(!narrow && open);
  const hoveredThread = hover.target ? threads.find(({ id }) => id === hover.target!.threadId) : undefined;

  useEffect(() => {
    if (projectFilter && !filterProject) setProjectFilter(null);
  }, [projectFilter, filterProject]);

  useEffect(() => {
    if (tagFilter && !tags.includes(tagFilter)) setTagFilter(null);
  }, [tagFilter, tags]);

  function resize(next: number) {
    const value = clampSidebarWidth(next);
    setWidth(value);
    try { localStorage.setItem(WIDTH_KEY, String(value)); } catch { /* private mode */ }
  }

  // Live «Jobber 18s» needs a one-second tick; ages only need a minute.
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), anyWorking ? 1000 : 60_000);
    return () => window.clearInterval(timer);
  }, [anyWorking]);

  useEffect(() => {
    if (!Number.isFinite(nextSnooze)) return;
    const timer = window.setTimeout(() => setNow(Date.now()), Math.min(Math.max(nextSnooze - Date.now(), 1), 2_147_483_647));
    return () => window.clearTimeout(timer);
  }, [nextSnooze, now]);

  useEffect(() => {
    if (!menuOpen) return;
    function outside(event: PointerEvent) {
      if (!filterMenu.current?.contains(event.target as Node)) setMenuOpen(false);
    }
    document.addEventListener("pointerdown", outside);
    return () => document.removeEventListener("pointerdown", outside);
  }, [menuOpen]);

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

  function act(action: () => void, keepFocus = true) {
    if (narrow) {
      restoreFocus.current = keepFocus;
      onClose();
    }
    action();
  }

  function openThread(thread: Thread) {
    act(() => { selectThread(thread.id); onNavigate(); }, false);
  }

  function patch(thread: Thread, change: Parameters<typeof updateThread>[1]) {
    void updateThread(thread.id, change).catch(reportError);
  }

  function copyText(text: string, message: string) {
    void navigator.clipboard?.writeText(text).then(() => notify?.(message), () => notify?.("Kunne ikke kopiere til utklippstavlen."));
  }

  function snooze(thread: Thread, until: number | null, hint?: string) {
    setNow(Date.now());
    void updateThread(thread.id, { snoozedUntil: until }).then(() => {
      if (until === null) notify?.("Slumring er fjernet");
      else if (isIndefiniteSnooze(until)) notify?.("Slumret på ubestemt tid");
      else notify?.(`Slumret til ${hint ?? formatWake(until, Date.now())}`);
    }, reportError);
  }

  const openMenu = (thread: Thread) => (point: { x: number; y: number }, trigger: HTMLElement) =>
    setThreadMenu((current) => current?.trigger === trigger && trigger.hasAttribute("aria-haspopup") ? null : { thread, point, trigger });

  function rename(thread: Thread) {
    return (title: string | null) => {
      setRenamingId(null);
      if (title) patch(thread, { title });
    };
  }

  function closeMenu(restoreFocus: boolean) {
    const trigger = threadMenu?.trigger;
    setThreadMenu(null);
    if (restoreFocus && trigger?.isConnected) trigger.focus({ preventScroll: true });
  }

  function newThreadLike(thread: Thread) {
    // A thread in a worktree keeps its own checkout. Start a draft in the project instead of reusing it.
    if (thread.branch && !thread.worktreePath) {
      act(() => {
        void createThread({ projectId: thread.projectId, workspaceMode: "local", branch: thread.branch ?? undefined })
          .then((created) => { selectThread(created.id); onNavigate(); }, reportError);
      }, false);
    } else act(() => { newThread(thread.projectId); onNavigate(); }, false);
  }

  /** «Slumrevalg» from Settings › Tråder, resolved to real times right now (falls back to the older minute presets). */
  function snoozeOptions() {
    return buildSnoozeMenu(normalizeSnoozeRules(settings.snoozeOptions, settings.snoozePresets), Date.now()).flatMap((option) =>
      option.at === null ? [] : [{ label: option.label, time: option.time, at: option.at }]);
  }

  const menuIcons: Partial<Record<ThreadMenuAction, ReactNode>> = {
    pin: <Pin size={14} />, restore: <ArchiveRestore size={14} />, settle: <Check size={14} />, "snooze-menu": <AlarmClock size={14} />,
    unsnooze: <AlarmClockOff size={14} />, "snooze-custom": <CalendarClock size={14} />, "snooze-settings": <SlidersHorizontal size={14} />,
    rename: <Pencil size={14} />, regenerate: <Sparkles size={14} />, "mark-unread": <CircleDot size={14} />, "move-menu": <FolderInput size={14} />,
    "filter-project": <Filter size={14} />, "copy-menu": <Copy size={14} />, "copy-path": <Folder size={14} />, "copy-branch": <GitBranch size={14} />,
    "copy-thread": <Link2 size={14} />, "copy-title": <Copy size={14} />, "copy-id": <Hash size={14} />,
    "project-settings": <Settings size={14} />, archive: <Archive size={14} />, delete: <Trash2 size={14} />, "new-on-branch": <SquarePen size={14} />,
  };

  /** Runs one entry of the thread menu (or its flyouts). */
  function runMenuAction(thread: Thread, entry: ThreadMenuEntry, copy: ReturnType<typeof threadCopyTargets>) {
    const project = projectById.get(thread.projectId);
    switch (entry.id) {
      case "new-on-branch": return newThreadLike(thread);
      case "pin": return patch(thread, { pinned: !thread.pinned });
      case "settle": return patch(thread, { archived: true, unread: false });
      case "restore": return patch(thread, { archived: false });
      case "unsnooze": return snooze(thread, null);
      case "snooze": return entry.at === undefined ? undefined : snooze(thread, entry.at, entry.hint);
      case "snooze-custom": return setCustomSnooze({ thread, value: localInputValue(Date.now() + 2 * 3_600_000) });
      case "snooze-settings": return act(() => onOpenSettings("threads"), false);
      case "rename": return setRenamingId(thread.id);
      case "regenerate": return onRegenerateTitle ? void Promise.resolve().then(() => onRegenerateTitle(thread)).catch(reportError) : undefined;
      case "mark-unread": return patch(thread, { unread: true });
      case "move": {
        const target = entry.projectId ? projectById.get(entry.projectId) : undefined;
        if (!target) return;
        return void updateThread(thread.id, { projectId: target.id }).then(() => notify?.(`Tråden er flyttet til ${target.name}`), reportError);
      }
      case "filter-project": return project ? setProjectFilter(project.id) : undefined;
      case "copy-path": return copy.path ? copyText(copy.path, "Stien er kopiert") : undefined;
      case "copy-branch": return copy.branch ? copyText(copy.branch, "Grenen er kopiert") : undefined;
      case "copy-thread": return copyText(copy.thread, "Trådlenken er kopiert");
      case "copy-title": return copyText(copy.title, "Trådtittelen er kopiert");
      case "copy-id": return copyText(copy.id, "Tråd-ID-en er kopiert");
      case "project-settings": return project ? act(() => onOpenProjectSettings(project), false) : undefined;
      case "archive": return void updateThread(thread.id, { archived: true, unread: false, pinned: false, snoozedUntil: null })
        .then(() => notify?.("Tråden er arkivert"), reportError);
      case "delete": return onDeleteThread ? act(() => onDeleteThread(thread), false) : undefined;
      default: return;
    }
  }

  function menuContext(thread: Thread) {
    const project = projectById.get(thread.projectId);
    const activeBranch = thread.id === threadId ? gitStatus?.branch ?? thread.branch : thread.branch;
    const copy = threadCopyTargets(thread, { projectPath: project?.path, branch: activeBranch });
    return {
      copy,
      context: {
        now, project, projects: visibleProjects, branch: copy.branch, path: copy.path, snoozeOptions: snoozeOptions(),
        canDelete: !!onDeleteThread, canRegenerate: !!onRegenerateTitle, canOpenSnoozeSettings: true,
      },
    };
  }

  function toItems(thread: Thread, entries: readonly ThreadMenuEntry[], copy: ReturnType<typeof threadCopyTargets>): ThreadMenuItem[] {
    return entries.map((entry) => ({
      label: entry.label, hint: entry.hint, disabled: entry.disabled, danger: entry.danger, title: entry.reason, separator: entry.separator,
      icon: entry.id === "move" ? <ProjectIcon project={projectById.get(entry.projectId ?? "")} size={14} />
        : entry.id === "snooze" ? (isIndefiniteSnooze(entry.at) ? <Moon size={14} /> : <Clock3 size={14} />)
        : entry.id === "pin" && thread.pinned ? <PinOff size={14} /> : menuIcons[entry.id],
      submenu: entry.submenu && toItems(thread, entry.submenu, copy),
      onSelect: () => runMenuAction(thread, entry, copy),
    }));
  }

  /** The clock button's menu: the «Slumre ▸» flyout as hairline-separated groups. */
  function snoozeGroups(thread: Thread): ThreadMenuItem[][] {
    const { context, copy } = menuContext(thread);
    const groups: ThreadMenuItem[][] = [[]];
    for (const item of toItems(thread, snoozeMenuEntries(thread, context), copy)) {
      if (item.separator && groups.at(-1)!.length) groups.push([]);
      groups.at(-1)!.push(item);
    }
    return groups;
  }

  function menuGroups(thread: Thread): ThreadMenuItem[][] {
    const { context, copy } = menuContext(thread);
    return threadContextMenu(thread, context).map((group) => toItems(thread, group, copy));
  }

  function card(thread: Thread, hideProject = false) {
    return <ThreadCard key={thread.id} thread={thread} project={projectById.get(thread.projectId)}
      agent={agentById.get(thread.agentId)} selected={thread.id === threadId} hideProject={hideProject}
      diff={diffStats[thread.id]} subagents={subagentsByThread.get(thread.id)} rowLayout={rowLayout} twoLine={twoLine} machine={machine}
      hoverProps={renamingId === thread.id ? undefined : hover.rowProps(thread.id)}
      status={threadStatus(thread, now, since.get(thread.id))} onSelect={() => openThread(thread)}
      onSettle={() => patch(thread, { archived: true, unread: false })}
      onSnooze={isWorking(thread) ? undefined : (trigger) => {
        const rect = trigger.getBoundingClientRect();
        setSnoozeMenu((current) => current?.trigger === trigger ? null : { thread, point: { x: rect.left, y: rect.bottom + 4 }, trigger });
      }}
      onOpenMenu={openMenu(thread)} menuOpen={threadMenu?.thread.id === thread.id} renaming={renamingId === thread.id}
      onRename={rename(thread)} />;
  }

  function chooseProject(id: string | null) {
    setProjectFilter(id);
    setMenuOpen(false);
  }

  if (!open) return null;

  const emptyText = query.trim() ? "Ingen tråder passer søket."
    : filterProject ? `Ingen aktive tråder i ${filterProject.name}.`
      : working.length ? "Ingen andre tråder i innboksen." : "Innboksen er tom.";

  const grouped = (filterProject ? [filterProject] : visibleProjects).map((project) => {
    const rows = inbox.filter((thread) => thread.projectId === project.id);
    const expanded = !collapsed.includes(project.id);
    const searching = !!query.trim();
    const preview = visibleProjectThreads(rows, false, threadId);
    const { shown, hidden } = visibleProjectThreads(rows, searching || expandedProjects.includes(project.id), threadId);
    const canCollapse = !searching && expandedProjects.includes(project.id) && preview.hidden > 0;
    const listId = `project-threads-${project.id}`;
    if (query.trim() && !rows.length) return null;
    return (
      <section key={project.id} className="mb-1.5">
        <div className="group/project flex items-center gap-0.5 rounded-md hover:bg-hover">
          <button type="button" title={project.name} aria-expanded={expanded} aria-controls={listId}
            onClick={() => setCollapsed((current) => expanded ? [...current, project.id] : current.filter((id) => id !== project.id))}
            className={`flex min-w-0 flex-1 items-center gap-2 rounded-md py-1.5 pl-2 text-left text-[0.8125rem] font-semibold ${project.id === projectId ? "text-foreground" : "text-foreground/85"}`}>
            <ProjectIcon project={project} size={16} />
            <span className="min-w-0 flex-1 truncate">{project.name}</span>
            <ChevronDown size={13} aria-hidden="true" className={`shrink-0 text-faint transition-transform ${expanded ? "" : "-rotate-90"}`} />
          </button>
          <button type="button" className={`${iconButton} opacity-0 group-hover/project:opacity-100 focus-visible:opacity-100`} title="Prosjektinnstillinger"
            aria-label={`Innstillinger for ${project.name}`} onClick={() => act(() => onOpenProjectSettings(project), false)}>
            <Settings size={13} aria-hidden="true" />
          </button>
          <button type="button" className={iconButton} title="Ny tråd" aria-label={`Ny tråd i ${project.name}`}
            onClick={() => act(() => { newThread(project.id); onNavigate(); }, false)}><Plus size={14} aria-hidden="true" /></button>
        </div>
        <ul id={listId} hidden={!expanded} className="mt-0.5 space-y-px">
          {shown.map((thread) => card(thread, true))}
          {(hidden > 0 || canCollapse) && <li>
            <button type="button" className="t3-show-more" aria-expanded={hidden === 0}
              onClick={() => setExpandedProjects((current) => hidden > 0 ? [...current, project.id] : current.filter((id) => id !== project.id))}>
              <ChevronDown size={13} aria-hidden="true" className={`shrink-0 transition-transform ${hidden > 0 ? "" : "rotate-180"}`} />
              {showMoreLabel(hidden, hidden === 0)}
            </button>
          </li>}
          {!rows.length && <li className="px-2.5 py-1 text-[0.71875rem] text-faint">Ingen aktive tråder.</li>}
        </ul>
      </section>
    );
  });

  const contents = (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex items-center gap-1.5 py-3 pr-2 pl-3.5">
        <span className="grid size-5 shrink-0 place-items-center rounded-[5px] bg-raised text-accent-fg">
          <SquareTerminal size={12} aria-hidden="true" />
        </span>
        <span id="workspace-sidebar-title" className="min-w-0 flex-1 truncate text-[0.8125rem] font-semibold tracking-tight">Agentic Code</span>
        {history && <div role="group" aria-label="Historikk" className="t3-nav-arrows">
          <button type="button" className={quietButton} disabled={!history.canBack} title="Tilbake (Alt+←)" aria-label="Gå tilbake" aria-keyshortcuts="Alt+ArrowLeft"
            onClick={history.back}><ArrowLeft size={14} aria-hidden="true" /></button>
          <button type="button" className={quietButton} disabled={!history.canForward} title="Fram (Alt+→)" aria-label="Gå fram" aria-keyshortcuts="Alt+ArrowRight"
            onClick={history.forward}><ArrowRight size={14} aria-hidden="true" /></button>
        </div>}
        <div role="group" aria-label="Snarveier" className="flex shrink-0 items-center">
          <button type="button" className={quietButton} title={newThreadKeys.label ? `Ny tråd (${newThreadKeys.label})` : "Ny tråd"} aria-label="Ny tråd" aria-keyshortcuts={newThreadKeys.aria}
            onClick={() => act(() => { newThread(filterProject?.id); onNavigate(); }, false)}><SquarePen size={14} aria-hidden="true" /></button>
          <button type="button" className={quietButton} title="Nytt prosjekt" aria-label="Nytt prosjekt"
            onClick={() => act(onAddProject, false)}><FolderPlus size={14} aria-hidden="true" /></button>
          {narrow && <button type="button" onClick={onClose} className={quietButton} aria-label="Lukk sidepanelet"><X size={15} aria-hidden="true" /></button>}
        </div>
      </div>
      <div className="space-y-1 px-2">
        <div className="flex items-center">
          <label className="flex h-8 min-w-0 flex-1 items-center gap-2 rounded-lg border border-border px-2.5 text-faint transition-colors hover:border-border-strong focus-within:border-border-strong focus-within:text-foreground">
            <Search size={13} aria-hidden="true" className="shrink-0" />
            <input ref={search} type="search" value={query} placeholder="Søk" aria-label="Søk i tråder" spellCheck={false} autoComplete="off"
              onChange={(event) => setQuery(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Escape" && query) { event.preventDefault(); event.stopPropagation(); setQuery(""); }
              }}
              className="h-full min-w-0 flex-1 bg-transparent text-[0.8125rem] text-foreground placeholder:text-muted focus:outline-none [&::-webkit-search-cancel-button]:hidden" />
            <button type="button" onClick={() => act(onOpenCommandPalette, false)} tabIndex={-1}
              title={paletteKeys.label ? `Kommandopalett (${paletteKeys.label})` : "Kommandopalett"} aria-label="Kommandopalett" aria-keyshortcuts={paletteKeys.aria}
              className="shrink-0 rounded bg-hover px-1 font-sans text-[0.625rem] leading-4 text-faint hover:text-foreground">{paletteKeys.label || "Åpne"}</button>
          </label>
        </div>
        <div className="flex items-center gap-0.5">
          <div ref={filterMenu} className="relative min-w-0 flex-1" data-shortcut-scope=""
            onKeyDown={(event) => {
              if (event.key !== "Escape" || !menuOpen) return;
              event.preventDefault();
              event.stopPropagation();
              setMenuOpen(false);
              filterMenu.current?.querySelector<HTMLButtonElement>("button")?.focus();
            }}>
            <button type="button" aria-expanded={menuOpen} aria-controls={menuId} aria-haspopup="dialog"
              onClick={() => { setProjectQuery(""); setProjectCursor(0); setMenuOpen(!menuOpen); }}
              className="flex h-7 w-full min-w-0 items-center gap-2 rounded-md px-2.5 text-left text-[0.75rem] text-faint hover:bg-hover/60 hover:text-foreground aria-expanded:bg-hover/60">
              {filterProject ? <ProjectIcon project={filterProject} size={13} /> : <Folder size={13} aria-hidden="true" className="shrink-0" />}
              <span className={`min-w-0 flex-1 truncate ${filterProject ? "text-foreground" : ""}`}>{filterProject?.name ?? "Alle prosjekter"}</span>
              <ChevronDown size={12} aria-hidden="true" className="shrink-0 text-faint" />
            </button>
            {menuOpen && <ProjectFilterPopover id={menuId} projects={visibleProjects} selectedId={filterProject?.id ?? null}
              query={projectQuery} cursor={projectCursor} onQuery={(value) => { setProjectQuery(value); setProjectCursor(0); }}
              onCursor={setProjectCursor} onChoose={chooseProject}
              onAddProject={() => { setMenuOpen(false); act(onAddProject, false); }}
              onOpenSettings={(project) => { setMenuOpen(false); act(() => onOpenProjectSettings(project), false); }} />}
          </div>
          <button type="button" className={quietButton} aria-pressed={groupByProject}
            title={groupByProject ? "Vis som én innboks" : "Grupper etter prosjekt"} aria-label="Grupper etter prosjekt"
            onClick={() => { void updateSettings({ sidebarGroupByProject: !groupByProject }).catch(reportError); }}>
            <ListTree size={14} aria-hidden="true" />
          </button>
        </div>
      </div>
      {tags.length > 0 && <div role="group" aria-label="Filtrer på merkelapp" className="t3-tag-filters mt-1.5">
        {tags.slice(0, 12).map((tag) => <button key={tag} type="button" className="t3-tag-filter" aria-pressed={tagFilter === tag}
          onClick={() => setTagFilter(tagFilter === tag ? null : tag)}>#{tag}</button>)}
      </div>}
      <nav aria-label="Innboks" className="mt-1 min-h-0 flex-1 overflow-y-auto overscroll-contain px-2 pb-2">
        {groupByProject ? <>
          {grouped}
          {!visibleProjects.length && <p className="px-2.5 py-2 text-xs text-muted">Ingen prosjekter ennå.</p>}
          {query.trim() && !inbox.length && <p className="px-2.5 py-2 text-xs text-muted">{emptyText}</p>}
        </> : <>
          <ul className="space-y-px">{inbox.map((thread) => card(thread))}</ul>
          {!inbox.length && <p className="px-2.5 py-2 text-xs text-muted">{emptyText}</p>}
        </>}
      </nav>
      {(working.length > 0 || settled.length > 0 || snoozed.length > 0) && (
        <div className="flex max-h-[55%] min-h-0 shrink-0 flex-col gap-0.5 overflow-y-auto overscroll-contain border-t border-border px-2 py-1.5">
          {working.length > 0 && (
            <DockSection id="sidebar-working" label="Arbeider" count={working.length} open={workingOpen} onToggle={() => setWorkingOpen(!workingOpen)}>
              <ul className="space-y-px pb-1">{working.map((thread) => card(thread))}</ul>
            </DockSection>
          )}
          {snoozed.length > 0 && (
            <DockSection id="sidebar-snoozed" label="Slumret" count={snoozed.length} open={snoozedOpen} onToggle={() => setSnoozedOpen(!snoozedOpen)}>
              <ul className="space-y-px pb-1">
                {snoozed.map((thread) => <SettledRow key={thread.id} thread={thread} project={projectById.get(thread.projectId)}
                  selected={thread.id === threadId} now={now} onSelect={() => openThread(thread)} onOpenMenu={openMenu(thread)}
                  renaming={renamingId === thread.id} onRename={rename(thread)} meta={formatWake(thread.snoozedUntil ?? now, now)}
                  restoreLabel="Fjern slumring" restoreIcon={<AlarmClockOff size={13} aria-hidden="true" />}
                  onRestore={() => snooze(thread, null)} />)}
              </ul>
            </DockSection>
          )}
          {settled.length > 0 && (
            <DockSection id="sidebar-settled" label="Ferdig" count={settled.length} open={settledOpen} onToggle={() => setSettledOpen(!settledOpen)}>
              <ul className="space-y-px pb-1">
                {settled.map((thread) => <SettledRow key={thread.id} thread={thread} project={projectById.get(thread.projectId)}
                  selected={thread.id === threadId} now={now} onSelect={() => openThread(thread)} onOpenMenu={openMenu(thread)}
                  renaming={renamingId === thread.id} onRename={rename(thread)}
                  onRestore={() => patch(thread, { archived: false })} />)}
              </ul>
            </DockSection>
          )}
        </div>
      )}
      <footer className="t3-sidebar-footer shrink-0">
        <button type="button" className={iconButton} onClick={() => act(() => onOpenSettings(), false)} title="Innstillinger" aria-label="Innstillinger">
          <Settings size={15} aria-hidden="true" />
        </button>
        {onOpenReviews ? <>
          {/* Never disabled: with no project the view explains how to add one. Clicking the open view goes back. */}
          <button type="button" className={iconButton} aria-pressed={reviewsOpen === "prs"}
            onClick={() => act(() => reviewsOpen === "prs" ? onNavigate() : onOpenReviews("prs"), false)}
            title={reviewsOpen === "prs" ? "Lukk pull requests" : "Pull requests"} aria-label="Pull requests">
            <GitPullRequest size={15} aria-hidden="true" />
          </button>
          <button type="button" className={iconButton} aria-pressed={reviewsOpen === "issues"}
            onClick={() => act(() => reviewsOpen === "issues" ? onNavigate() : onOpenReviews("issues"), false)}
            title={reviewsOpen === "issues" ? "Lukk GitHub-saker" : "GitHub-saker"} aria-label="GitHub-saker">
            <CircleDot size={15} aria-hidden="true" />
          </button>
        </> : onToggleGitPanel && <button type="button" className={iconButton} aria-pressed={gitPanelOpen} disabled={!projectId}
          onClick={() => act(onToggleGitPanel, false)} title="Git og PR" aria-label="Git og PR">
          <GitPullRequest size={15} aria-hidden="true" />
        </button>}
        <button type="button" className={iconButton} aria-pressed={usageOpen} onClick={() => act(onOpenUsage, false)} title="Bruk" aria-label="Bruk">
          <ChartNoAxesColumn size={15} aria-hidden="true" />
        </button>
        <button type="button" className={iconButton} disabled={refreshing} title="Oppdater" aria-label="Oppdater tråder og prosjekter"
          onClick={() => { setRefreshing(true); void Promise.resolve(refresh()).catch(reportError).finally(() => setRefreshing(false)); }}>
          <RefreshCw size={14} aria-hidden="true" className={refreshing ? "motion-safe:animate-spin" : ""} />
        </button>
        <button type="button" onClick={() => act(onOpenSetup, false)}
          title={`Agentoppsett · ${readyAgents.length} av ${agents.length} klare`}
          aria-label={`Agentoppsett, ${readyAgents.length} av ${agents.length} agenter klare`}
          className="ml-auto inline-flex h-7 items-center gap-1.5 rounded-md px-1.5 text-[0.71875rem] tabular-nums text-faint hover:bg-hover hover:text-foreground">
          <Bot size={14} aria-hidden="true" /> {readyAgents.length}
        </button>
      </footer>
      {hover.target && hoveredThread && !threadMenu && !snoozeMenu && <ThreadHoverCard thread={hoveredThread} target={hover.target}
        threads={threads} projects={projects} agents={agents} hostname={currentHostname()} cardProps={hover.cardProps} />}
      {threadMenu && <ThreadContextMenu label={`Valg for ${threadMenu.thread.title || "Ny tråd"}`} point={threadMenu.point} trigger={threadMenu.trigger}
        groups={menuGroups(threads.find(({ id }) => id === threadMenu.thread.id) ?? threadMenu.thread)} onClose={closeMenu} />}
      {snoozeMenu && <ThreadContextMenu label={`Slumre ${snoozeMenu.thread.title || "Ny tråd"}`} point={snoozeMenu.point} trigger={snoozeMenu.trigger}
        groups={snoozeGroups(snoozeMenu.thread)} onClose={(restore) => {
          const trigger = snoozeMenu.trigger;
          setSnoozeMenu(null);
          if (restore && trigger.isConnected) trigger.focus({ preventScroll: true });
        }} />}
      {customSnooze && <ModalFrame title="Slumre til et tidspunkt" widthClass="max-w-sm" onClose={() => setCustomSnooze(null)}>
        <form className="grid gap-4 p-5" onSubmit={(event) => {
          event.preventDefault();
          const at = new Date(customSnooze.value).getTime();
          if (!Number.isFinite(at) || at <= Date.now()) return;
          snooze(customSnooze.thread, at);
          setCustomSnooze(null);
        }}>
          <label className="grid gap-1.5 text-sm">
            <span className="text-muted">«{customSnooze.thread.title || "Ny tråd"}» kommer tilbake i innboksen</span>
            <input type="datetime-local" required value={customSnooze.value} min={localInputValue(Date.now())}
              onChange={(event) => setCustomSnooze({ ...customSnooze, value: event.target.value })}
              className="h-9 rounded-lg border border-border bg-surface px-2.5 text-sm text-foreground" />
          </label>
          <div className="flex justify-end gap-2">
            <button type="button" className={outlineButtonClass} onClick={() => setCustomSnooze(null)}>Avbryt</button>
            <button type="submit" className={primaryButtonClass} disabled={!(new Date(customSnooze.value).getTime() > Date.now())}>Slumre</button>
          </div>
        </form>
      </ModalFrame>}
    </div>
  );

  if (!narrow) return <aside id="workspace-sidebar" aria-labelledby="workspace-sidebar-title" className={`${sidebarSurface.replace(" overflow-hidden", "")} relative shrink-0`}
    style={{ width }}>
    {contents}
    <div role="separator" aria-orientation="vertical" aria-label="Endre bredden på sidepanelet" tabIndex={0} className="t3-sidebar-resize"
      aria-valuemin={SIDEBAR_WIDTH.min} aria-valuemax={SIDEBAR_WIDTH.max} aria-valuenow={width}
      onPointerDown={(event) => {
        event.preventDefault();
        event.currentTarget.setPointerCapture(event.pointerId);
        drag.current = { x: event.clientX, width };
        document.documentElement.dataset.resizing = "col";
      }}
      onPointerMove={(event) => { if (drag.current) resize(drag.current.width + event.clientX - drag.current.x); }}
      onPointerUp={endDrag}
      onPointerCancel={endDrag}
      onLostPointerCapture={endDrag}
      onDoubleClick={() => resize(SIDEBAR_WIDTH.default)}
      onKeyDown={(event) => {
        const next = separatorKey(event.key, event.shiftKey, width, SIDEBAR_WIDTH, 1);
        if (next !== null) { event.preventDefault(); resize(next); }
      }} />
  </aside>;

  return (
    <dialog ref={dialog} id="workspace-sidebar" role="dialog" aria-labelledby="workspace-sidebar-title" aria-modal="true"
      onCancel={(event) => { event.preventDefault(); onClose(); }}
      onClick={(event) => { if (event.target === event.currentTarget) onClose(); }}
      onKeyDown={(event) => {
        if (event.key !== "Tab") return;
        const controls = [...event.currentTarget.querySelectorAll<HTMLElement>("button:not(:disabled), input")]
          .filter((control) => control.tabIndex >= 0 && control.getClientRects().length > 0);
        const edge = event.shiftKey ? controls[0] : controls.at(-1);
        if (document.activeElement !== edge) return;
        event.preventDefault();
        (event.shiftKey ? controls.at(-1) : controls[0])?.focus();
      }}
      style={{ width: Math.min(width, 340) }}
      className={`${sidebarSurface} fixed inset-y-0 left-0 m-0 max-h-none border-y-0 border-l-0 p-0 shadow-2xl backdrop:bg-black/50`}>
      {contents}
    </dialog>
  );
}

/**
 * The sidebar's project filter: an auto-focused search, «Legg til prosjekt» at the top, «Alle prosjekter» and the
 * matching projects. ↑/↓ move through the rows, Enter picks one; Escape (handled by the wrapper) closes it.
 */
export function ProjectFilterPopover({ id, projects, selectedId, query, cursor, onQuery, onCursor, onChoose, onAddProject, onOpenSettings }: {
  id: string;
  projects: readonly Project[];
  selectedId: string | null;
  query: string;
  cursor: number;
  onQuery: (value: string) => void;
  onCursor: (index: number) => void;
  onChoose: (projectId: string | null) => void;
  onAddProject: () => void;
  onOpenSettings: (project: Project) => void;
}) {
  const matches = filterProjects(projects, query);
  // Row 0 is «Alle prosjekter» (hidden while searching); the projects follow.
  const rows: (Project | null)[] = [...(query.trim() ? [] : [null]), ...matches];
  const active = Math.min(cursor, Math.max(rows.length - 1, 0));
  const optionId = (index: number) => `${id}-option-${index}`;
  const row = "flex w-full min-w-0 items-center gap-2 rounded-md px-2 py-1.5 text-left text-[0.8125rem]";
  return (
    <div id={id} data-overflow="" role="dialog" aria-label="Velg prosjekt"
      className="absolute inset-x-0 top-full z-30 mt-1 flex max-h-[min(26rem,70dvh)] flex-col rounded-xl border border-border bg-surface p-1.5 shadow-popover">
      <label className="mb-1 flex items-center gap-2 border-b border-border px-2 pb-1.5 text-faint focus-within:text-foreground">
        <Search size={13} aria-hidden="true" className="shrink-0" />
        <span className="sr-only">Søk etter prosjekter</span>
        <input autoFocus type="search" role="combobox" aria-expanded="true" aria-controls={`${id}-list`} aria-autocomplete="list"
          aria-activedescendant={rows.length ? optionId(active) : undefined} value={query} placeholder="Søk etter prosjekter…"
          spellCheck={false} autoComplete="off"
          className="h-7 min-w-0 flex-1 bg-transparent text-[0.8125rem] text-foreground placeholder:text-muted focus:outline-none [&::-webkit-search-cancel-button]:hidden"
          onChange={(event) => onQuery(event.target.value)}
          onKeyDown={(event) => {
            if (event.nativeEvent.isComposing) return;
            if (event.key === "ArrowDown" || event.key === "ArrowUp") {
              event.preventDefault();
              const next = moveCursor(active, rows.length, event.key === "ArrowDown" ? 1 : -1);
              onCursor(next);
              document.getElementById(optionId(next))?.scrollIntoView({ block: "nearest" });
            } else if (event.key === "Enter" && rows.length) {
              event.preventDefault();
              onChoose(rows[active]?.id ?? null);
            }
          }} />
      </label>
      <button type="button" onClick={onAddProject} className={`${row} text-muted hover:bg-hover hover:text-foreground`}>
        <FolderPlus size={14} aria-hidden="true" className="shrink-0" /> Legg til prosjekt
      </button>
      <div id={`${id}-list`} role="listbox" aria-label="Prosjekter" className="min-h-0 flex-1 overflow-y-auto">
        {rows.map((project, index) => {
          const selected = project ? selectedId === project.id : selectedId === null;
          return (
            <div key={project?.id ?? "all"} id={optionId(index)} role="option" aria-selected={index === active}
              data-active={index === active || undefined} onPointerMove={() => onCursor(index)}
              className="group/item flex items-center rounded-md data-[active]:bg-hover">
              <button type="button" tabIndex={-1} aria-pressed={selected} title={project?.path}
                onMouseDown={(event) => event.preventDefault()} onClick={() => onChoose(project?.id ?? null)} className={row}>
                {project ? <ProjectIcon project={project} size={14} />
                  : <span className="relative grid size-3.5 shrink-0 place-items-center">
                    <Folder size={14} aria-hidden="true" className="text-muted" />
                  </span>}
                <span className="min-w-0 flex-1 truncate">{project?.name ?? "Alle prosjekter"}</span>
                {selected && <Check size={13} aria-hidden="true" className="shrink-0 text-accent-fg" />}
              </button>
              {project && <button type="button" tabIndex={-1} title="Prosjektinnstillinger" aria-label={`Innstillinger for ${project.name}`}
                onClick={() => onOpenSettings(project)}
                className="mr-0.5 grid size-6 shrink-0 place-items-center rounded-md text-faint opacity-0 hover:bg-hover hover:text-foreground group-hover/item:opacity-100 group-data-[active]/item:opacity-100">
                <Settings size={13} aria-hidden="true" />
              </button>}
            </div>
          );
        })}
        {!rows.length && <p role="status" className="px-2 py-1.5 text-[0.75rem] text-muted">Ingen prosjekter passer søket.</p>}
      </div>
    </div>
  );
}
