/**
 * Pure logic shared by the project pickers: the sidebar's project filter popover and the keyboard-driven project
 * picker modal (Draft Hero link, command palette, Alt+1…9). Ordering follows «Sortering av prosjekter» in
 * Innstillinger › Prosjekter (`sidebarProjectSortOrder`); pinned projects always come first.
 */
import type { Project, Thread } from "../../../shared/protocol.ts";

export type ProjectSortOrder = "updated_at" | "created_at" | "manual";
export type ThreadSortOrder = "updated_at" | "created_at";

type Sortable = Pick<Project, "name" | "pinned" | "createdAt" | "updatedAt">;

/** Projects in the configured order. `manual` keeps the saved order (as the server lists them). */
export function sortProjects<T extends Sortable>(projects: readonly T[], order: ProjectSortOrder | undefined = "updated_at"): T[] {
  const indexed = projects.map((project, index) => ({ project, index }));
  return indexed.sort((a, b) => Number(b.project.pinned) - Number(a.project.pinned)
    || (order === "manual" ? a.index - b.index
      : order === "created_at" ? (b.project.createdAt ?? 0) - (a.project.createdAt ?? 0)
        : (b.project.updatedAt ?? 0) - (a.project.updatedAt ?? 0))
    || a.project.name.localeCompare(b.project.name, "nb")).map(({ project }) => project);
}

/** Pinned threads first, then newest by the configured timestamp (`sidebarThreadSortOrder`). */
export function compareThreads(order: ThreadSortOrder | undefined = "updated_at") {
  return (a: Pick<Thread, "pinned" | "createdAt" | "updatedAt">, b: Pick<Thread, "pinned" | "createdAt" | "updatedAt">) =>
    Number(b.pinned) - Number(a.pinned) || (order === "created_at" ? b.createdAt - a.createdAt : b.updatedAt - a.updatedAt);
}

function normalize(text: string) {
  return text.normalize("NFKD").replace(/\p{M}/gu, "").toLocaleLowerCase("nb").replace(/ø/g, "o").replace(/æ/g, "ae");
}

/** Every word of the query must appear in the project's name or folder path. */
export function filterProjects<T extends Pick<Project, "name" | "path">>(projects: readonly T[], query: string): T[] {
  const words = normalize(query).trim().split(/\s+/).filter(Boolean);
  if (!words.length) return [...projects];
  return projects.filter((project) => {
    const haystack = normalize(`${project.name} ${project.path}`);
    return words.every((word) => haystack.includes(word));
  });
}

/** «Gjeldende · Lokal · /sti/til/mappe» — the row's second line in the project picker. */
export function projectSubtitle(project: Pick<Project, "path" | "defaultWorkspaceMode">, current: boolean) {
  return [current && "Gjeldende", project.defaultWorkspaceMode === "worktree" ? "Arbeidstre" : "Lokal", project.path]
    .filter(Boolean).join(" · ");
}

export interface ProjectPickerRow<T> {
  project: T;
  current: boolean;
  subtitle: string;
  /** 1–9 for the first nine visible projects: Alt+digit picks it while the picker is open. */
  digit?: number;
}

/** The rows the picker shows: active projects in the configured order, filtered, with Alt+1…9 hints. */
export function projectPickerRows<T extends Sortable & Pick<Project, "id" | "path" | "archived" | "defaultWorkspaceMode">>(
  projects: readonly T[], currentId: string | null | undefined, query: string, order?: ProjectSortOrder,
): ProjectPickerRow<T>[] {
  const active = sortProjects(projects.filter((project) => !project.archived), order);
  return filterProjects(active, query).map((project, index) => ({
    project, current: project.id === currentId, subtitle: projectSubtitle(project, project.id === currentId),
    ...(index < 9 && { digit: index + 1 }),
  }));
}

/** Alt+1…9 (or a bare digit when the search is empty): the picked row's index, otherwise null. */
export function projectShortcutIndex(event: Pick<KeyboardEvent, "key" | "code" | "altKey" | "ctrlKey" | "metaKey" | "shiftKey">, queryEmpty: boolean) {
  if (event.ctrlKey || event.metaKey || event.shiftKey) return null;
  const digit = /^Digit([1-9])$/.exec(event.code)?.[1] ?? (/^[1-9]$/.test(event.key) ? event.key : undefined);
  if (!digit || (!event.altKey && !queryEmpty)) return null;
  return Number(digit) - 1;
}

/** Moves a keyboard cursor through `count` rows, wrapping at both ends. */
export function moveCursor(current: number, count: number, direction: 1 | -1) {
  if (count <= 0) return 0;
  return (current + direction + count) % count;
}
