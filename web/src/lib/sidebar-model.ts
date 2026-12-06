/**
 * Pure helpers for the T3-style project-grouped sidebar and its thread hover card. Free of React and the DOM so
 * `node --experimental-strip-types --test` can import them directly.
 */
import {
  isIndefiniteSnooze, SNOOZE_INDEFINITE_UNTIL, type AgentStatus, type LinkedReview, type Project, type Thread, type WorkspaceDiffStats,
} from "../../../shared/protocol.ts";
import {
  DEFAULT_SIDEBAR_ROW, readAppearanceExtra, SIDEBAR_ROW_ITEMS, type SidebarRowItemId, type SidebarRowLayout,
} from "../components/settings/appearance-v2-model.ts";

/** How many threads a project folder shows before «Vis N flere». */
export const PROJECT_THREAD_LIMIT = 5;
/** Hover delay before the thread card appears, like T3 Code. */
export const HOVER_CARD_DELAY_MS = 280;
/** PRs listed in the hover card before «Vis N flere». */
export const HOVER_STACK_LIMIT = 3;

/**
 * The threads a project folder shows: everything when expanded or short, otherwise the first `limit` in order plus
 * the selected thread (so the open thread never hides behind «Vis N flere»). `hidden` is what the button counts.
 */
export function visibleProjectThreads<T extends { id: string }>(
  rows: readonly T[], expanded: boolean, selectedId: string | null | undefined, limit = PROJECT_THREAD_LIMIT,
): { shown: T[]; hidden: number } {
  if (expanded || rows.length <= limit) return { shown: [...rows], hidden: 0 };
  const shown = rows.filter((row, index) => index < limit || row.id === selectedId);
  return { shown, hidden: rows.length - shown.length };
}

/** «Vis 3 flere» / «Vis færre». */
export function showMoreLabel(hidden: number, expanded: boolean) {
  return expanded ? "Vis færre" : `Vis ${hidden} flere`;
}

/** Compact line counts: 999 → «999», 1 234 → «1,2k», 12 345 → «12k», 2 400 000 → «2,4M». */
export function compactCount(value: number): string {
  const n = Math.max(0, Math.round(Number.isFinite(value) ? value : 0));
  const short = (amount: number, unit: string) => {
    const fixed = amount < 10 ? amount.toFixed(1) : String(Math.round(amount));
    return `${fixed.replace(/\.0$/, "").replace(".", ",")}${unit}`;
  };
  if (n < 1000) return String(n);
  if (n < 1_000_000) return short(n / 1000, "k");
  return short(n / 1_000_000, "M");
}

export interface DiffDelta { added: string; removed: string; label: string }

/** The `+30 −4` badge for a thread's workspace; null when there is nothing to show. */
export function formatDiffDelta(stats: Pick<WorkspaceDiffStats, "additions" | "deletions"> | null | undefined): DiffDelta | null {
  const additions = Math.max(0, stats?.additions ?? 0);
  const deletions = Math.max(0, stats?.deletions ?? 0);
  if (!additions && !deletions) return null;
  return {
    added: `+${compactCount(additions)}`,
    removed: `−${compactCount(deletions)}`,
    label: `${additions.toLocaleString("nb-NO")} linjer lagt til, ${deletions.toLocaleString("nb-NO")} fjernet`,
  };
}

/** Number of subagent threads per parent thread ID. */
export function childCounts(threads: readonly Pick<Thread, "parentThreadId">[]) {
  const counts = new Map<string, number>();
  for (const { parentThreadId } of threads) if (parentThreadId) counts.set(parentThreadId, (counts.get(parentThreadId) ?? 0) + 1);
  return counts;
}

/** «Sidepanelrad» placements from Innstillinger › Utseende, with defaults for missing or invalid values. */
export function sidebarRowLayout(settings: unknown): SidebarRowLayout {
  return settings ? readAppearanceExtra(settings).sidebarThreadRow : { ...DEFAULT_SIDEBAR_ROW };
}

/** The row items placed on one line, in the settings' order. */
export function rowItems(layout: SidebarRowLayout, line: "top" | "bottom"): SidebarRowItemId[] {
  return SIDEBAR_ROW_ITEMS.map(([id]) => id).filter((id) => layout[id] === line);
}

const LOCAL_HOSTS = new Set(["", "localhost", "127.0.0.1", "::1", "[::1]", "0.0.0.0"]);

/** A readable machine name: the page's host name, or «denne maskinen» for loopback and file URLs. */
export function machineLabel(hostname: string | null | undefined) {
  const host = (hostname ?? "").trim();
  return LOCAL_HOSTS.has(host.toLowerCase()) ? "denne maskinen" : host;
}

export interface StackEntry { number: number; label: string; title: string; url: string; threadId: string; depth: number; current: boolean }

/**
 * The PR stack a thread belongs to: every linked review in its lineage (root ancestor and all descendants through
 * `parentThreadId`), deduplicated by URL and ordered by number. Fewer than two PRs is not a stack.
 */
export function prStack(thread: Pick<Thread, "id" | "parentThreadId">, threads: readonly Thread[]): StackEntry[] {
  const byId = new Map(threads.map((entry) => [entry.id, entry]));
  let root = byId.get(thread.id) ?? (thread as Thread);
  const seen = new Set<string>([root.id]);
  while (root.parentThreadId && byId.has(root.parentThreadId) && !seen.has(root.parentThreadId)) {
    root = byId.get(root.parentThreadId)!;
    seen.add(root.id);
  }
  const lineage: Thread[] = [];
  const visited = new Set<string>();
  const queue = [root];
  while (queue.length) {
    const next = queue.shift()!;
    if (visited.has(next.id)) continue;
    visited.add(next.id);
    lineage.push(next);
    for (const entry of threads) if (entry.parentThreadId === next.id && !visited.has(entry.id)) queue.push(entry);
  }
  const reviews = new Map<string, { review: LinkedReview; thread: Thread }>();
  for (const entry of lineage) {
    if (entry.linkedReview && !reviews.has(entry.linkedReview.url)) reviews.set(entry.linkedReview.url, { review: entry.linkedReview, thread: entry });
  }
  if (reviews.size < 2) return [];
  return [...reviews.values()].sort((a, b) => a.review.number - b.review.number).map(({ review, thread: owner }, depth) => ({
    number: review.number, label: `${review.label === "MR" ? "!" : "#"}${review.number}`, title: owner.title || "Ny tråd",
    url: review.url, threadId: owner.id, depth, current: owner.id === thread.id,
  }));
}

export interface HoverCardModel {
  title: string;
  project: Pick<Project, "name" | "color" | "icon"> | null;
  projectName: string;
  machine: string;
  branch: string | null;
  agent: Pick<AgentStatus, "brand" | "name"> | null;
  modelLabel: string;
  review: (LinkedReview & { text: string }) | null;
  stack: StackEntry[];
  hiddenStack: number;
  goal: string | null;
  children: number;
}

export interface HoverCardContext {
  threads: readonly Thread[];
  projects: readonly Project[];
  agents: readonly AgentStatus[];
  hostname?: string | null;
  /** Show the whole PR stack instead of the first {@link HOVER_STACK_LIMIT}. */
  expandStack?: boolean;
}

/** Everything the hover card shows for one thread. */
export function hoverCardModel(thread: Thread, context: HoverCardContext): HoverCardModel {
  const project = context.projects.find(({ id }) => id === thread.projectId) ?? null;
  const agent = context.agents.find(({ id }) => id === thread.agentId) ?? null;
  const model = agent?.models.find(({ id }) => id === thread.modelId);
  const stack = prStack(thread, context.threads);
  const shown = context.expandStack || stack.length <= HOVER_STACK_LIMIT ? stack : stack.slice(0, HOVER_STACK_LIMIT);
  const review = thread.linkedReview ?? null;
  return {
    title: thread.title || "Ny tråd",
    project: project && { name: project.name, color: project.color, icon: project.icon },
    projectName: project?.name ?? "Uten prosjekt",
    machine: machineLabel(context.hostname),
    branch: thread.branch ?? (thread.worktreePath ? "Arbeidstre" : null),
    agent: agent && { brand: agent.brand, name: agent.name },
    modelLabel: model?.name ?? thread.modelId ?? agent?.name ?? thread.agentId,
    review: review && { ...review, text: `${review.label === "MR" ? "!" : "#"}${review.number}` },
    stack: shown,
    hiddenStack: stack.length - shown.length,
    goal: thread.goalMode ? thread.goalSummary?.trim() || "Mål" : null,
    children: context.threads.filter((entry) => entry.parentThreadId === thread.id).length,
  };
}

/**
 * Where the floating card goes: just right of the sidebar, top-aligned with the hovered row and kept inside the
 * viewport (it flips up when the row is near the bottom).
 */
export function hoverCardPosition(
  row: { top: number; bottom: number }, sidebarRight: number, card: { width: number; height: number },
  viewport: { width: number; height: number }, margin = 8,
) {
  const left = Math.max(margin, Math.min(sidebarRight + margin, viewport.width - card.width - margin));
  const top = Math.max(margin, Math.min(row.top, viewport.height - card.height - margin));
  return { left: Math.round(left), top: Math.round(top) };
}

export interface ThreadCopyTargets {
  /** Effective checkout/worktree or project path, or null when the project is unknown. */
  path: string | null;
  /** Git branch for the thread (active status branch falls back to thread.branch), or null. */
  branch: string | null;
  /** Direct link that opens this thread (`<origin>/?thread=<id>`), or `thread:<id>` outside a browser. */
  thread: string;
  /** Thread title (falls back to «Ny tråd»). */
  title: string;
  /** Thread UUID / ID. */
  id: string;
}

/** Builds a clean deep link to open a thread in the workspace. */
export function threadDeepLink(threadId: string, origin?: string | null): string {
  const base = (origin ?? (typeof window !== "undefined" ? window.location.origin : "")).replace(/\/+$/, "");
  return base ? `${base}/?thread=${encodeURIComponent(threadId)}` : `thread:${threadId}`;
}

/** Resolves all copyable identifiers for a thread (path, branch, deep-link, title, and thread ID). */
export function threadCopyTargets(
  thread: Pick<Thread, "id" | "title" | "worktreePath" | "branch">,
  options: { projectPath?: string | null; branch?: string | null; origin?: string | null } = {},
): ThreadCopyTargets {
  const path = (thread.worktreePath || options.projectPath || "").trim() || null;
  const branch = (options.branch ?? thread.branch ?? "").trim() || null;
  return {
    path,
    branch,
    thread: threadDeepLink(thread.id, options.origin),
    title: (thread.title || "").trim() || "Ny tråd",
    id: thread.id,
  };
}

export type ThreadMenuAction =
  | "new-on-branch" | "pin" | "settle" | "restore" | "snooze-menu" | "unsnooze" | "snooze" | "snooze-custom" | "snooze-settings"
  | "rename" | "regenerate" | "mark-unread" | "move-menu" | "move" | "filter-project"
  | "copy-menu" | "copy-path" | "copy-branch" | "copy-thread" | "copy-title" | "copy-id"
  | "project-settings" | "archive" | "delete";

/** One row of the sidebar's right-click menu, as data. `submenu` makes it a «▸» flyout. */
export interface ThreadMenuEntry {
  id: ThreadMenuAction;
  label: string;
  /** Right-aligned detail such as the snooze time («15:00»). */
  hint?: string;
  disabled?: boolean;
  /** Why the entry is disabled, shown as a tooltip. */
  reason?: string;
  danger?: boolean;
  /** Snooze time for `snooze` entries. */
  at?: number;
  /** Target project for `move` entries. */
  projectId?: string;
  /** Draws a hairline above the entry inside a submenu. */
  separator?: boolean;
  submenu?: ThreadMenuEntry[];
}

export interface ThreadMenuContext {
  now: number;
  /** The thread's project, when it still exists. */
  project?: Pick<Project, "id" | "name"> | null;
  /** Active (non-archived) projects the thread could move to. */
  projects: readonly Pick<Project, "id" | "name">[];
  /** Effective branch (live Git status for the open thread). */
  branch: string | null;
  path: string | null;
  /** Snooze presets resolved to real times («I kveld» · «18:00»). */
  snoozeOptions: readonly { label: string; time: string; at: number }[];
  canDelete: boolean;
  canRegenerate: boolean;
  canOpenSnoozeSettings: boolean;
}

/** The «Slumre ▸» flyout: unsnooze, presets, «På ubestemt tid», then «Velg tidspunkt …» and the settings link. */
export function snoozeMenuEntries(thread: Pick<Thread, "snoozedUntil">, context: Pick<ThreadMenuContext, "now" | "snoozeOptions" | "canOpenSnoozeSettings">): ThreadMenuEntry[] {
  const snoozed = !!thread.snoozedUntil && thread.snoozedUntil > context.now;
  return [
    ...(snoozed ? [{ id: "unsnooze" as const, label: "Fjern slumring" }] : []),
    ...context.snoozeOptions.map((option) => ({ id: "snooze" as const, label: option.label, hint: option.time, at: option.at })),
    ...(isIndefiniteSnooze(thread.snoozedUntil) ? [] : [{ id: "snooze" as const, label: "På ubestemt tid", at: SNOOZE_INDEFINITE_UNTIL }]),
    { id: "snooze-custom", label: "Velg tidspunkt …", separator: true },
    ...(context.canOpenSnoozeSettings ? [{ id: "snooze-settings" as const, label: "Rediger slumrealternativer" }] : []),
  ];
}

/** Why a thread cannot move to another project right now, or null when it can. Mirrors the server's 409s. */
export function threadMoveBlocker(thread: Pick<Thread, "running" | "awaitingApproval" | "worktreePath" | "parentThreadId">): string | null {
  if (thread.running || thread.awaitingApproval) return "Stopp den aktive turen før du flytter tråden.";
  if (thread.worktreePath) return "Tråder i et eget arbeidstre hører til Git-repoet i prosjektet sitt og kan ikke flyttes.";
  if (thread.parentThreadId) return "Undertråder følger den overordnede tråden.";
  return null;
}

/**
 * T3's right-click thread menu as data, in four groups: new thread, pin, settle and «Slumre ▸»; rename, regenerate
 * title, mark unread, «Flytt til prosjekt ▸» and the project filter; «Kopier ▸» and project settings; archive and delete.
 */
export function threadContextMenu(
  thread: Pick<Thread, "id" | "projectId" | "pinned" | "archived" | "unread" | "snoozedUntil" | "running" | "awaitingApproval" | "worktreePath" | "branch" | "parentThreadId">,
  context: ThreadMenuContext,
): ThreadMenuEntry[][] {
  const working = thread.running || thread.awaitingApproval;
  const snoozed = !!thread.snoozedUntil && thread.snoozedUntil > context.now;
  const onBranch = thread.branch && !thread.worktreePath ? thread.branch : null;
  const targets = context.projects.filter(({ id }) => id !== thread.projectId);
  const blocker = threadMoveBlocker(thread) ?? (targets.length ? null : "Ingen andre aktive prosjekter.");
  const project = context.project;
  return [
    [
      { id: "new-on-branch", label: onBranch ? `Ny tråd på ${onBranch}` : `Ny tråd i ${project?.name ?? "prosjektet"}` },
      { id: "pin", label: thread.pinned ? "Løsne tråd" : "Fest tråd" },
      thread.archived ? { id: "restore", label: "Flytt tilbake til innboks" } : { id: "settle", label: "Fullfør tråd", disabled: working },
      { id: "snooze-menu", label: "Slumre", disabled: !snoozed && (thread.archived || working),
        submenu: snoozeMenuEntries(thread, context) },
    ],
    [
      { id: "rename", label: "Gi nytt navn" },
      { id: "regenerate", label: "Generer tittel på nytt", disabled: !context.canRegenerate || working },
      ...(thread.unread ? [] : [{ id: "mark-unread" as const, label: "Merk som ulest" }]),
      { id: "move-menu", label: "Flytt til prosjekt", disabled: !!blocker, ...(blocker && { reason: blocker }),
        submenu: targets.map((target) => ({ id: "move" as const, label: target.name, projectId: target.id })) },
      ...(project ? [{ id: "filter-project" as const, label: `Filtrer på ${project.name}` }] : []),
    ],
    [
      { id: "copy-menu", label: "Kopier", submenu: [
        { id: "copy-path", label: "Sti", disabled: !context.path },
        { id: "copy-branch", label: "Gren", disabled: !context.branch },
        { id: "copy-thread", label: "Trådlenke" },
        { id: "copy-title", label: "Trådtittel" },
        { id: "copy-id", label: "Tråd-ID" },
      ] },
      ...(project ? [{ id: "project-settings" as const, label: "Prosjektinnstillinger" }] : []),
    ],
    [
      ...(thread.archived ? [] : [{ id: "archive" as const, label: "Arkiver tråd", disabled: working }]),
      ...(context.canDelete ? [{ id: "delete" as const, label: "Slett", danger: true, disabled: working }] : []),
    ],
  ];
}
