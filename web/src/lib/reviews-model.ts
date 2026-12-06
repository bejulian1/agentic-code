/**
 * Pure model for the T3-style Pull Requests and Issues views: cross-project («Alle») fetch planning and merging,
 * search with `label:` / `author:` / `repo:` / `is:draft` tokens, sorting, filters and saved views. Free of React and
 * the DOM so `node --experimental-strip-types --test` can import it directly.
 */
import type { GitHubItem, GitHubList, Project } from "../../../shared/protocol.ts";

export type ReviewsMode = "prs" | "issues";

/** One list row, tagged with the project (and repository) it was fetched through. */
export interface ReviewRow extends GitHubItem {
  projectId: string;
  /** `owner/repo`, from the list response or the item URL. */
  repo: string | null;
}

/** `owner/repo` from a GitHub PR or issue URL. */
export function repoFromUrl(url: string): string | null {
  const parsed = URL.parse(url);
  const [owner, name] = parsed?.pathname.split("/").filter(Boolean) ?? [];
  return owner && name ? `${owner}/${name}` : null;
}

const repoKey = (repo: string | null | undefined) => repo?.trim().toLowerCase() || null;
const pathKey = (path: string) => path.replace(/[\\/]+$/, "");

/**
 * The projects «Alle» asks GitHub about: active projects, the preferred (open) one first, skipping a second project
 * on the same folder or on a repository an earlier load already tied to another project, so `gh` never runs twice
 * for one repo.
 */
export function planReviewFetch<P extends Pick<Project, "id" | "path" | "archived">>(
  projects: readonly P[], knownRepos: ReadonlyMap<string, string | null> = new Map(), preferredId?: string | null,
): P[] {
  const active = projects.filter(({ archived }) => !archived);
  const ordered = [...active.filter(({ id }) => id === preferredId), ...active.filter(({ id }) => id !== preferredId)];
  const paths = new Set<string>();
  const repos = new Set<string>();
  return ordered.filter((project) => {
    const path = pathKey(project.path);
    const repo = repoKey(knownRepos.get(project.id));
    if (paths.has(path) || (repo && repos.has(repo))) return false;
    paths.add(path);
    if (repo) repos.add(repo);
    return true;
  });
}

export interface MergedReviews {
  /** At least one project answered with a GitHub list. */
  available: boolean;
  rows: ReviewRow[];
  /** Distinct repositories that answered, in fetch order. */
  repos: string[];
  /** Hosts (github.com, an Enterprise host) seen in the rows or repos. */
  hosts: string[];
  /** Projects that contributed a GitHub list. */
  projectCount: number;
  /** The first «not available» answer, shown when no project could reach GitHub. */
  failure: GitHubList | null;
  /** `projectId → repo` from the responses, for the next `planReviewFetch`. */
  knownRepos: Map<string, string | null>;
}

/**
 * Merges per-project lists for «Alle»: rows deduplicated by URL (two projects on one repo list it once, under the
 * first project), projects that are not GitHub repos skipped quietly as long as one repo answered.
 */
export function mergeReviewLists(results: readonly { projectId: string; list: GitHubList | null }[]): MergedReviews {
  const seen = new Set<string>();
  const rows: ReviewRow[] = [];
  const repos: string[] = [];
  const hosts = new Set<string>();
  const knownRepos = new Map<string, string | null>();
  let failure: GitHubList | null = null;
  let projectCount = 0;
  for (const { projectId, list } of results) {
    if (!list) continue;
    knownRepos.set(projectId, list.repo ?? null);
    if (!list.available) { failure ??= list; continue; }
    projectCount++;
    if (list.repo && !repos.some((repo) => repoKey(repo) === repoKey(list.repo))) repos.push(list.repo);
    for (const item of list.items) {
      const url = item.url.replace(/\/+$/, "").toLowerCase();
      if (seen.has(url)) continue;
      seen.add(url);
      const host = URL.parse(item.url)?.hostname;
      if (host) hosts.add(host);
      rows.push({ ...item, projectId, repo: list.repo ?? repoFromUrl(item.url) });
    }
  }
  if (!hosts.size && repos.length) hosts.add("github.com");
  return { available: projectCount > 0, rows, repos, hosts: [...hosts], projectCount, failure, knownRepos };
}

/** «GitHub · github.com · 3 prosjekter» above the «Alle» list. */
export function repoContextLine(merged: Pick<MergedReviews, "hosts" | "projectCount">): string {
  const projects = merged.projectCount === 1 ? "1 prosjekt" : `${merged.projectCount} prosjekter`;
  return ["GitHub", merged.hosts.join(", ") || "github.com", projects].join(" · ");
}

export interface ReviewSearch {
  terms: string[];
  labels: string[];
  authors: string[];
  repos: string[];
  /** `is:draft` → true, `is:ready` / `-is:draft` → false. */
  draft: boolean | null;
}

const fold = (text: string) => text.normalize("NFKC").toLocaleLowerCase("nb");

/**
 * Parses the search field: plain words (title, `#number`, author, branch, repo, labels) plus `label:bug`,
 * `label:"needs review"`, `author:octocat`, `repo:owner/name`, `is:draft`, `is:ready` and `-is:draft`.
 */
export function parseReviewSearch(input: string): ReviewSearch {
  const search: ReviewSearch = { terms: [], labels: [], authors: [], repos: [], draft: null };
  for (const match of input.matchAll(/(-?)([a-z]+):(?:"([^"]*)"|(\S+))|"([^"]*)"|(\S+)/gi)) {
    const [, negate, key, quoted, bare, phrase, word] = match;
    if (key) {
      const value = fold(quoted ?? bare ?? "").trim();
      const name = key.toLowerCase();
      if (!value) continue;
      if (name === "label" || name === "etikett") search.labels.push(value);
      else if (name === "author" || name === "forfatter") search.authors.push(value.replace(/^@/, ""));
      else if (name === "repo") search.repos.push(value);
      else if (name === "is" && (value === "draft" || value === "utkast")) search.draft = !negate;
      else if (name === "is" && (value === "ready" || value === "klar")) search.draft = !!negate;
      else if (name !== "is") search.terms.push(fold(match[0]));
      continue;
    }
    const term = fold(phrase ?? word ?? "").trim();
    if (term) search.terms.push(term);
  }
  return search;
}

/** Adds `label:<name>` (quoted when it has spaces) to the search unless the search already asks for that label. */
export function withLabelToken(query: string, label: string): string {
  if (parseReviewSearch(query).labels.includes(fold(label))) return query;
  return `${query.trim()} label:${/\s/.test(label) ? `"${label}"` : label}`.trim();
}

export function matchesReviewSearch(row: ReviewRow, search: ReviewSearch): boolean {
  const labels = row.labels.map(fold);
  if (search.labels.some((label) => !labels.includes(label))) return false;
  if (search.authors.length && !search.authors.includes(fold(row.author ?? ""))) return false;
  if (search.repos.some((repo) => !fold(row.repo ?? "").includes(repo))) return false;
  if (search.draft !== null && !!row.isDraft !== search.draft) return false;
  if (!search.terms.length) return true;
  const haystack = fold([row.title, `#${row.number}`, String(row.number), row.author, row.branch, row.repo, ...row.labels]
    .filter(Boolean).join(" "));
  return search.terms.every((term) => haystack.includes(term));
}

export type ReviewSort = "updated" | "newest" | "oldest" | "number";
export const REVIEW_SORTS: readonly { id: ReviewSort; label: string }[] = [
  { id: "updated", label: "Nylig oppdatert" },
  { id: "newest", label: "Nyeste" },
  { id: "oldest", label: "Eldste" },
  { id: "number", label: "Nummer (høy–lav)" },
];

const time = (value: string | undefined) => {
  const at = value ? Date.parse(value) : Number.NaN;
  return Number.isFinite(at) ? at : 0;
};

/** Sorts a copy. Without `createdAt` (older servers) the number stands in for age within one repo. */
export function sortReviews<T extends Pick<ReviewRow, "number" | "updatedAt" | "createdAt" | "repo">>(rows: readonly T[], sort: ReviewSort): T[] {
  const created = (row: T) => time(row.createdAt);
  const byNumber = (a: T, b: T) => b.number - a.number || (a.repo ?? "").localeCompare(b.repo ?? "");
  const compare: Record<ReviewSort, (a: T, b: T) => number> = {
    updated: (a, b) => time(b.updatedAt) - time(a.updatedAt) || byNumber(a, b),
    newest: (a, b) => created(b) - created(a) || byNumber(a, b),
    oldest: (a, b) => created(a) - created(b) || -byNumber(a, b),
    number: byNumber,
  };
  return [...rows].sort(compare[sort]);
}

export type ReviewStatus = "all" | "ready" | "draft";
export interface ReviewFilters {
  status: ReviewStatus;
  /** Every chosen label must be on the row. */
  labels: string[];
  linkedOnly: boolean;
}
export const EMPTY_REVIEW_FILTERS: ReviewFilters = { status: "all", labels: [], linkedOnly: false };

export function reviewStatusOptions(mode: ReviewsMode): readonly { id: ReviewStatus; label: string }[] {
  return mode === "prs"
    ? [{ id: "all", label: "Alle" }, { id: "ready", label: "Klar for gjennomgang" }, { id: "draft", label: "Utkast" }]
    : [{ id: "all", label: "Alle" }];
}

export function activeFilterCount(filters: ReviewFilters): number {
  return (filters.status === "all" ? 0 : 1) + filters.labels.length + (filters.linkedOnly ? 1 : 0);
}

export function applyReviewFilters(rows: readonly ReviewRow[], filters: ReviewFilters, isLinked: (row: ReviewRow) => boolean): ReviewRow[] {
  const labels = filters.labels.map(fold);
  return rows.filter((row) => {
    if (filters.status === "draft" && !row.isDraft) return false;
    if (filters.status === "ready" && row.isDraft) return false;
    if (labels.length && labels.some((label) => !row.labels.map(fold).includes(label))) return false;
    return !filters.linkedOnly || isLinked(row);
  });
}

/** Labels on the loaded rows, most used first, for the quick chips in «Filtre». */
export function discoverLabels(rows: readonly Pick<ReviewRow, "labels">[], limit = 12): string[] {
  const counts = new Map<string, number>();
  for (const row of rows) for (const label of row.labels) counts.set(label, (counts.get(label) ?? 0) + 1);
  return [...counts].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0], "nb")).slice(0, limit).map(([label]) => label);
}

export type ReviewViewId = "open" | "drafts" | "linked" | "labeled";
export interface ReviewView { id: ReviewViewId; label: string }

/** «Visninger ▾»: quick presets. Drafts and thread links only exist for pull requests. */
export function reviewViews(mode: ReviewsMode): ReviewView[] {
  return mode === "prs"
    ? [{ id: "open", label: "Alle åpne" }, { id: "drafts", label: "Utkast" }, { id: "linked", label: "Koblet til tråder" }, { id: "labeled", label: "Med etiketter" }]
    : [{ id: "open", label: "Alle åpne" }, { id: "labeled", label: "Med etiketter" }];
}

export function matchesView(row: ReviewRow, view: ReviewViewId, isLinked: (row: ReviewRow) => boolean): boolean {
  switch (view) {
    case "drafts": return !!row.isDraft;
    case "linked": return isLinked(row);
    case "labeled": return row.labels.length > 0;
    default: return true;
  }
}

/** «Åpne pull requests · 12» / «Åpne saker · 3», the group header in «Visninger». */
export function reviewsHeading(mode: ReviewsMode, count: number): string {
  return `${mode === "prs" ? "Åpne pull requests" : "Åpne saker"} · ${count}`;
}

export function reviewSearchPlaceholder(mode: ReviewsMode): string {
  return mode === "prs" ? "Søk i pull requests, eller label:bug" : "Søk i saker, eller label:bug";
}

/** Search, view, filters and sort, in that order: the rows the list shows. */
export function visibleReviews(rows: readonly ReviewRow[], options: {
  query: string; sort: ReviewSort; filters: ReviewFilters; view: ReviewViewId; isLinked: (row: ReviewRow) => boolean;
}): ReviewRow[] {
  const search = parseReviewSearch(options.query);
  const matched = rows.filter((row) => matchesReviewSearch(row, search) && matchesView(row, options.view, options.isLinked));
  return sortReviews(applyReviewFilters(matched, options.filters, options.isLinked), options.sort);
}
