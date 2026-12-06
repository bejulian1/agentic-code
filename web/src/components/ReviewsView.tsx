import { lazy, Suspense, useEffect, useRef, useState, type ReactNode } from "react";
import {
  ArrowLeft, Check, ChevronDown, CircleDot, ExternalLink, FolderPlus, GitBranch, GitPullRequest, GitPullRequestDraft, Layers, ListFilter,
  MessageSquarePlus, Plus, RefreshCw, Search, X,
} from "lucide-react";
import type { Project } from "../../../shared/protocol.ts";
import { useAppStore } from "../state/store.tsx";
import { GitHostBrandIcon } from "./BrandIcons.tsx";
import { ProjectIcon } from "./ProjectIcon.tsx";
import { actionError } from "./SettingsPrimitives.tsx";
import { formatAge } from "./Sidebar.tsx";
import { issuePrompt } from "../lib/pr-merge-wiring.ts";
import { openExternal } from "../lib/external-link.ts";
import { prClickTarget } from "../lib/pr-detail.ts";
import {
  activeFilterCount, discoverLabels, EMPTY_REVIEW_FILTERS, matchesView, mergeReviewLists, planReviewFetch, repoContextLine, REVIEW_SORTS,
  reviewSearchPlaceholder, reviewStatusOptions, reviewsHeading, reviewViews, visibleReviews,
  withLabelToken, type MergedReviews, type ReviewFilters, type ReviewRow, type ReviewSort, type ReviewsMode, type ReviewViewId,
} from "../lib/reviews-model.ts";

export { issuePrompt };

// The detail panes (and their stylesheet) load the first time a PR or issue is opened.
const PrDetailLoader = lazy(() => import("./PrDetailLoader.tsx").then((module) => ({ default: module.PrDetailLoader })));
const IssueDetailLoader = lazy(() => import("./PrDetailLoader.tsx").then((module) => ({ default: module.IssueDetailLoader })));

export type { ReviewsMode };

/**
 * The project the view shows: the one the user picked here, else the active project, else the first active one.
 * Archived projects only count when nothing else exists.
 */
export function reviewsProject(projects: readonly Project[], chosenId: string | null, activeId: string | null | undefined) {
  return projects.find(({ id }) => id === chosenId) ?? projects.find(({ id }) => id === activeId)
    ?? projects.find(({ archived }) => !archived) ?? projects[0] ?? null;
}

/** «Alle» (every active project) or one project id. */
export type ReviewsScope = "all" | string;

/** «Alle» by default when there are several active projects; otherwise the single project. */
export function defaultReviewsScope(projects: readonly Pick<Project, "archived">[]): "all" | null {
  return projects.filter(({ archived }) => !archived).length > 1 ? "all" : null;
}

/** A small dropdown that closes on outside clicks and Escape (focus goes back to its button). */
function Dropdown({ label, icon, badge, open, onOpen, children, className = "" }: {
  label: string; icon: ReactNode; badge?: number; open: boolean; onOpen: (open: boolean) => void; children: ReactNode; className?: string;
}) {
  const root = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const outside = (event: PointerEvent) => { if (!root.current?.contains(event.target as Node)) onOpen(false); };
    document.addEventListener("pointerdown", outside);
    return () => document.removeEventListener("pointerdown", outside);
  }, [open, onOpen]);
  return <div ref={root} className={`t3-reviews-dropdown ${className}`} data-shortcut-scope=""
    onKeyDown={(event) => {
      if (event.key !== "Escape" || !open) return;
      event.preventDefault();
      event.stopPropagation();
      onOpen(false);
      root.current?.querySelector<HTMLButtonElement>("button")?.focus();
    }}>
    <button type="button" className="t3-chip-button" aria-haspopup="dialog" aria-expanded={open} onClick={() => onOpen(!open)} title={label}>
      {icon}<span className="t3-reviews-btn-label">{label}</span>
      {!!badge && <span className="t3-reviews-badge" aria-label={`${badge} aktive`}>{badge}</span>}
      <ChevronDown size={12} aria-hidden="true" className="text-faint" />
    </button>
    {open && <div role="dialog" aria-label={label} className="t3-reviews-popover" data-overflow="">{children}</div>}
  </div>;
}

/**
 * T3's Pull Requests and Issues views: «Alle» lists every active GitHub project at once (one `gh` call per repo, rows
 * tagged with `owner/repo`), or one project from the switcher. Search (`label:`, `author:`, `repo:`, `is:draft`),
 * «Visninger», «Filtre» and «Sorter» work on the loaded rows. When gh is missing or no project is on GitHub the view
 * says so and still lists PRs linked to threads; without projects it offers to add one.
 */
export function ReviewsView({ mode, onModeChange, onBack, onOpenThread, onAddProject, onOpenFile, onNotify, embedded = false }: {
  mode: ReviewsMode; onModeChange?: (mode: ReviewsMode) => void; onBack?: () => void; onOpenThread: (id: string) => void;
  /** «+ Legg til prosjekt» in the empty state. */
  onAddProject?: () => void;
  /** Opens a changed file from the PR detail in the Files surface. */
  onOpenFile?: (path: string) => void;
  /** Toast after a merge or «Start tråd fra sak». */
  onNotify?: (message: string) => void;
  embedded?: boolean;
}) {
  const { client, project: activeProject, projects, threads, startDraftWith, thread, settings } = useAppStore();
  const openInApp = settings.prOpenInApp !== false;
  const [chosen, setChosen] = useState<ReviewsScope | null>(null);
  const scope = chosen ?? defaultReviewsScope(projects);
  const all = scope === "all";
  const project = all ? null : reviewsProject(projects, scope, activeProject?.id);
  const activeProjects = projects.filter((entry) => !entry.archived);
  const choices = projects.filter((entry) => !entry.archived || entry.id === project?.id);
  const threadFor = (projectId: string) => thread?.projectId === projectId ? thread.id : undefined;
  const plan = all ? planReviewFetch(activeProjects, undefined, activeProject?.id) : project ? [project] : [];
  // The list and error belong to one scope + mode; a response or row from another never renders, not even for the
  // first frame after a switch (PR rows must never offer the issue-only «Start tråd fra sak»).
  const keyThread = plan.some(({ id }) => id === thread?.projectId) ? thread?.id ?? "" : "";
  const key = `${all ? "all:" + plan.map(({ id }) => id).join(",") : project?.id ?? ""}/${keyThread}/${mode}`;
  const [result, setResult] = useState<{ key: string; merged: MergedReviews | null; error: string } | null>(null);
  const [loading, setLoading] = useState(false);
  const [revision, setRevision] = useState(0);
  const merged = result?.key === key ? result.merged : null;
  const error = result?.key === key ? result.error : "";
  const sequence = useRef(0);
  // Repos learned from earlier answers, so two projects on one repo never cost two `gh` calls in «Alle».
  const knownRepos = useRef(new Map<string, string | null>());
  // The open PR or issue, shown in place of the list. It belongs to one scope + mode, like the list.
  const [opened, setOpened] = useState<{ key: string; projectId: string; number: number } | null>(null);
  const openedItem = opened?.key === key ? opened : null;
  const openedProject = openedItem ? projects.find(({ id }) => id === openedItem.projectId) ?? null : null;
  const [query, setQuery] = useState("");
  const [sort, setSort] = useState<ReviewSort>("updated");
  const [filters, setFilters] = useState<ReviewFilters>(EMPTY_REVIEW_FILTERS);
  const [view, setView] = useState<ReviewViewId>("open");
  const [menu, setMenu] = useState<"filters" | "views" | null>(null);

  useEffect(() => {
    // Drafts and thread links only exist for pull requests.
    if (mode === "issues") { setFilters((current) => ({ ...current, status: "all", linkedOnly: false })); setView((current) => current === "drafts" || current === "linked" ? "open" : current); }
  }, [mode]);

  useEffect(() => {
    const targets = all ? planReviewFetch(activeProjects, knownRepos.current, activeProject?.id) : project ? [project] : [];
    if (!targets.length) return;
    const controller = new AbortController();
    const request = ++sequence.current;
    const current = () => !controller.signal.aborted && request === sequence.current;
    setLoading(true);
    setResult((previous) => previous?.key === key ? { ...previous, error: "" } : null);
    const load = mode === "prs" ? client.listPullRequests : client.listIssues;
    void Promise.all(targets.map((target) => load(target.id, threadFor(target.id), controller.signal)
      .then((list) => ({ projectId: target.id, list, error: "" }), (failure) => ({ projectId: target.id, list: null, error: actionError(failure) }))))
      .then((answers) => {
        if (!current()) return;
        const next = mergeReviewLists(answers);
        for (const [id, repo] of next.knownRepos) knownRepos.current.set(id, repo);
        const failed = answers.find((answer) => answer.error)?.error ?? "";
        // In «Alle» a failing project is skipped as long as another repo answered.
        setResult({ key, merged: next.available || next.failure ? next : null, error: next.available ? "" : failed });
      })
      .finally(() => { if (current()) setLoading(false); });
    return () => controller.abort();
  }, [client, key, revision]);

  const linked = threads.filter((entry) => entry.linkedReview && !entry.archived);
  const linkedUrls = new Map(linked.map((entry) => [entry.linkedReview!.url, entry]));
  const isLinked = (row: ReviewRow) => linkedUrls.has(row.url);
  const projectById = new Map(projects.map((entry) => [entry.id, entry]));
  const title = mode === "prs" ? "Pull requests" : "Saker";
  const rows = merged?.available ? merged.rows : [];
  const shown = visibleReviews(rows, { query, sort, filters, view, isLinked });
  const labels = discoverLabels(rows);
  const filterCount = activeFilterCount(filters);
  const views = reviewViews(mode);
  const narrowed = !!query.trim() || filterCount > 0 || view !== "open";
  const noun = mode === "prs" ? "pull requests" : "saker";

  return (
    <section className={`t3-reviews ${embedded ? "t3-reviews-embedded" : ""}`} aria-label={title}>
      <header className="t3-reviews-head">
        {onBack && <button type="button" className="t3-tool" onClick={onBack} aria-label="Tilbake"><ArrowLeft size={15} aria-hidden="true" /></button>}
        {!embedded && <h1>{title}</h1>}
        {onModeChange && <div role="tablist" aria-label="Visning" className="t3-segmented">
          <button type="button" role="tab" aria-selected={mode === "prs"} onClick={() => onModeChange("prs")}>
            <GitPullRequest size={13} aria-hidden="true" /><span className="t3-seg-label">PR-er</span></button>
          <button type="button" role="tab" aria-selected={mode === "issues"} onClick={() => onModeChange("issues")}>
            <CircleDot size={13} aria-hidden="true" /><span className="t3-seg-label">Saker</span></button>
        </div>}
        <span className="flex-1" />
        {activeProjects.length > 1 ? <div className="t3-reviews-scope" role="radiogroup" aria-label="Prosjekter">
          <button type="button" role="radio" aria-checked={all} className="t3-reviews-scope-all" onClick={() => setChosen("all")}>
            <Layers size={13} aria-hidden="true" /> Alle
          </button>
          <label className="t3-reviews-project t3-reviews-switcher" title={project?.path ?? "Velg ett prosjekt"} data-active={!all || undefined}>
            {project && <ProjectIcon project={project} size={14} />}
            <span className="sr-only">Prosjekt</span>
            <select value={project?.id ?? ""} aria-label="Velg prosjekt" onChange={(event) => setChosen(event.target.value || "all")}>
              {all && <option value="">Prosjekt …</option>}
              {choices.map((entry) => <option key={entry.id} value={entry.id}>{entry.name}</option>)}
            </select>
            <ChevronDown size={12} aria-hidden="true" />
          </label>
        </div> : project && <span className="t3-reviews-project" title={project.path}><ProjectIcon project={project} size={14} /> {merged?.repos[0] ?? project.name}</span>}
        <button type="button" className="t3-tool" aria-label="Oppdater" title="Oppdater" disabled={loading || !plan.length} onClick={() => setRevision((value) => value + 1)}>
          <RefreshCw size={14} aria-hidden="true" className={loading ? "motion-safe:animate-spin" : ""} />
        </button>
      </header>
      {openedItem && openedProject && <div className="t3-reviews-detail">
        <button type="button" className="t3-reviews-back" onClick={() => setOpened(null)}>
          <ArrowLeft size={13} aria-hidden="true" /> Tilbake til listen
        </button>
        <Suspense fallback={<p className="t3-surface-empty" role="status">Laster …</p>}>
        {mode === "prs"
          ? <PrDetailLoader key={key + openedProject.id + openedItem.number} projectId={openedProject.id} threadId={threadFor(openedProject.id)} number={openedItem.number}
            // Changed files open in the Files surface only for the workspace that is open; another project's PR
            // lists its files without a link that would show the wrong project's file.
            onOpenFile={openedProject.id === activeProject?.id ? onOpenFile : undefined}
            onClose={() => setOpened(null)} onMerged={(message) => { onNotify?.(message); setRevision((value) => value + 1); }} />
          : <IssueDetailLoader key={key + openedProject.id + openedItem.number} projectId={openedProject.id} threadId={threadFor(openedProject.id)} number={openedItem.number}
            onClose={() => setOpened(null)} onStartedThread={() => onNotify?.("Saken er lagt i en ny tråd. Send når du vil.")} />}
        </Suspense>
      </div>}
      {!openedItem && <>
      {!plan.length && <div className="t3-reviews-empty" role="status">
        <FolderPlus size={22} aria-hidden="true" />
        <p className="font-medium">Ingen prosjekter ennå</p>
        <p className="text-muted">Legg til et Git-prosjekt for å se {mode === "prs" ? "pull requests" : "GitHub-saker"} her.</p>
        {onAddProject && <button type="button" className="t3-reviews-cta" onClick={onAddProject}>
          <Plus size={14} aria-hidden="true" /> Legg til prosjekt
        </button>}
      </div>}
      {merged?.available && <p className="t3-reviews-context">
        <GitHostBrandIcon icon="github" size={13} />
        <span className="truncate">{all ? repoContextLine(merged) : merged.repos[0] ?? project?.name}</span>
      </p>}
      {merged?.available && <div className="t3-reviews-toolbar" role="toolbar" aria-label={`Søk og filtrer ${noun}`}>
        <label className="t3-search-field t3-reviews-search">
          <Search size={13} aria-hidden="true" className="shrink-0" />
          <span className="sr-only">Søk</span>
          <input type="search" value={query} placeholder={reviewSearchPlaceholder(mode)} spellCheck={false} autoComplete="off"
            onChange={(event) => setQuery(event.target.value)}
            onKeyDown={(event) => { if (event.key === "Escape" && query) { event.preventDefault(); event.stopPropagation(); setQuery(""); } }} />
          {query && <button type="button" className="t3-reviews-clear" aria-label="Tøm søket" onClick={() => setQuery("")}><X size={12} aria-hidden="true" /></button>}
        </label>
        <Dropdown label="Visninger" icon={<Layers size={13} aria-hidden="true" />} open={menu === "views"} onOpen={(open) => setMenu(open ? "views" : null)}>
          <p className="t3-reviews-popover-head">{reviewsHeading(mode, rows.length)}</p>
          {views.map((entry) => <button key={entry.id} type="button" className="t3-reviews-option" aria-current={view === entry.id || undefined}
            onClick={() => { setView(entry.id); setMenu(null); }}>
            <span className="min-w-0 flex-1 truncate">{entry.label}</span>
            <span className="tabular-nums text-faint">{rows.filter((row) => matchesView(row, entry.id, isLinked)).length}</span>
            {view === entry.id && <Check size={13} aria-hidden="true" className="text-accent-fg" />}
          </button>)}
        </Dropdown>
        <Dropdown label="Filtre" icon={<ListFilter size={13} aria-hidden="true" />} badge={filterCount} open={menu === "filters"}
          onOpen={(open) => setMenu(open ? "filters" : null)}>
          {mode === "prs" && <fieldset className="t3-reviews-fieldset">
            <legend>Status</legend>
            <div className="t3-segmented">
              {reviewStatusOptions(mode).map((option) => <button key={option.id} type="button" role="radio" aria-checked={filters.status === option.id}
                aria-selected={filters.status === option.id} onClick={() => setFilters({ ...filters, status: option.id })}>{option.label}</button>)}
            </div>
          </fieldset>}
          <fieldset className="t3-reviews-fieldset">
            <legend>Etiketter</legend>
            {labels.length ? <div className="t3-reviews-chips">
              {labels.map((label) => {
                const on = filters.labels.includes(label);
                return <button key={label} type="button" className="t3-tag-filter" role="checkbox" aria-checked={on}
                  onClick={() => setFilters({ ...filters, labels: on ? filters.labels.filter((entry) => entry !== label) : [...filters.labels, label] })}>{label}</button>;
              })}
            </div> : <p className="text-faint">Ingen etiketter i listen.</p>}
          </fieldset>
          {mode === "prs" && <label className="t3-reviews-toggle">
            <input type="checkbox" checked={filters.linkedOnly} onChange={(event) => setFilters({ ...filters, linkedOnly: event.target.checked })} />
            Kun koblet til tråd
          </label>}
          <div className="t3-reviews-popover-foot">
            <button type="button" className="t3-chip-button" disabled={!filterCount} onClick={() => setFilters(EMPTY_REVIEW_FILTERS)}>Nullstill</button>
          </div>
        </Dropdown>
        <label className="t3-reviews-sort" title="Sorter">
          <span className="t3-reviews-btn-label text-faint">Sorter</span>
          <select value={sort} aria-label="Sorter" onChange={(event) => setSort(event.target.value as ReviewSort)}>
            {REVIEW_SORTS.map((option) => <option key={option.id} value={option.id}>{option.label}</option>)}
          </select>
          <ChevronDown size={12} aria-hidden="true" />
        </label>
      </div>}
      {error && <p role="alert" className="t3-surface-error">{error}</p>}
      {merged && !merged.available && merged.failure && <div className="t3-reviews-note" role="status">
        <GitHostBrandIcon icon="github" size={16} />
        <div><p className="font-medium">{merged.failure.reason === "gh_missing" ? "GitHub CLI er ikke installert"
          : merged.failure.reason === "not_github" ? all ? "Ingen prosjekter ligger på GitHub" : "Ikke et GitHub-repo"
          : merged.failure.reason === "not_repo" ? all ? "Ingen prosjekter er GitHub-repoer" : "Ikke et Git-repo"
          : merged.failure.reason === "gh_auth" ? "GitHub CLI er ikke logget inn" : "Kunne ikke hente fra GitHub"}</p>
        <p className="text-muted">{merged.failure.message}</p></div>
      </div>}
      {loading && !merged && <p className="t3-surface-empty" role="status">Henter {noun}…</p>}
      {merged?.available && <ul className="t3-reviews-list" aria-label={title}>
        {shown.map((item) => {
          const linkedThread = mode === "prs" ? linkedUrls.get(item.url) : undefined;
          const Icon = mode === "issues" ? CircleDot : item.isDraft ? GitPullRequestDraft : GitPullRequest;
          const owner = projectById.get(item.projectId);
          return <li key={item.url} className="t3-review-row">
            <Icon size={15} aria-hidden="true" className={mode === "issues" ? "text-success" : item.isDraft ? "text-muted" : "text-success"} />
            <div className="min-w-0 flex-1">
              <button type="button" className="t3-review-title" onClick={() => {
                // «Åpne PR-er i appen» off: a PR goes to the Git host instead of the in-app detail.
                if (mode === "prs" && prClickTarget(openInApp, item.url) === "external") openExternal(item.url);
                else setOpened({ key, projectId: item.projectId, number: item.number });
              }}
                title={mode === "prs" ? openInApp ? `Åpne pull request #${item.number}` : `Åpne #${item.number} på GitHub` : `Åpne sak #${item.number}`}>
                <span className="truncate">{item.title}</span><span className="shrink-0 text-faint tabular-nums">#{item.number}</span>
              </button>
              <p className="t3-review-meta">
                {all && item.repo && <span className="t3-review-repo" title={owner?.name}><ProjectIcon project={owner} size={11} />{item.repo}</span>}
                {item.author && <span>{item.author}</span>}
                {item.branch && <span className="inline-flex min-w-0 items-center gap-1 font-mono"><GitBranch size={11} aria-hidden="true" /><span className="truncate">{item.branch}</span></span>}
                {item.isDraft && <span className="t3-pill">Utkast</span>}
                {item.labels.slice(0, 3).map((label) => <button key={label} type="button" className="t3-pill" title={`Vis bare «${label}»`}
                  onClick={() => setQuery((current) => withLabelToken(current, label))}>{label}</button>)}
                {item.updatedAt && <span className="tabular-nums">{formatAge(Date.now() - Date.parse(item.updatedAt))}</span>}
              </p>
            </div>
            {linkedThread && <button type="button" className="t3-chip-button" onClick={() => onOpenThread(linkedThread.id)}>Åpne tråd</button>}
            {mode === "issues" && <button type="button" className="t3-chip-button" onClick={() => startDraftWith(item.projectId, issuePrompt(item))}>
              <MessageSquarePlus size={13} aria-hidden="true" /> <span className="t3-reviews-btn-label">Start tråd fra sak</span>
            </button>}
            <a href={item.url} target="_blank" rel="noopener noreferrer" className="t3-tool" aria-label={`Åpne #${item.number} på GitHub`}><ExternalLink size={13} aria-hidden="true" /></a>
          </li>;
        })}
        {!shown.length && <li className="t3-surface-empty">{narrowed
          ? <>Ingen {noun} passer søket eller filtrene. <button type="button" className="underline" onClick={() => { setQuery(""); setFilters(EMPTY_REVIEW_FILTERS); setView("open"); }}>Nullstill</button></>
          : `Ingen åpne ${noun}.`}</li>}
      </ul>}
      {mode === "prs" && linked.length > 0 && view !== "linked" && !filters.linkedOnly && <>
        <h2 className="t3-reviews-subhead">Koblet til tråder</h2>
        <ul className="t3-reviews-list">
          {linked.map((entry) => {
            const review = entry.linkedReview!;
            return <li key={entry.id} className="t3-review-row">
              <GitHostBrandIcon icon={review.hostId} size={15} />
              <div className="min-w-0 flex-1">
                <button type="button" className="t3-review-title" onClick={() => onOpenThread(entry.id)}>
                  <span className="truncate">{entry.title || "Ny tråd"}</span>
                  <span className="shrink-0 text-faint tabular-nums">{review.label === "MR" ? "!" : "#"}{review.number}</span>
                </button>
                <p className="t3-review-meta"><ProjectIcon project={projectById.get(entry.projectId)} size={12} /> {review.repo}</p>
              </div>
              <a href={review.url} target="_blank" rel="noopener noreferrer" className="t3-tool" aria-label={`Åpne ${review.label} ${review.number}`}><ExternalLink size={13} aria-hidden="true" /></a>
            </li>;
          })}
        </ul>
      </>}
      </>}
    </section>
  );
}
