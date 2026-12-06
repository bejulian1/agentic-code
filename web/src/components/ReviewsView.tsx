import { lazy, Suspense, useEffect, useRef, useState } from "react";
import { ArrowLeft, ChevronDown, CircleDot, ExternalLink, FolderPlus, GitBranch, GitPullRequest, GitPullRequestDraft, MessageSquarePlus, Plus, RefreshCw } from "lucide-react";
import type { GitHubList, Project } from "../../../shared/protocol.ts";
import { useAppStore } from "../state/store.tsx";
import { GitHostBrandIcon } from "./BrandIcons.tsx";
import { ProjectIcon } from "./ProjectIcon.tsx";
import { actionError } from "./SettingsPrimitives.tsx";
import { formatAge } from "./Sidebar.tsx";
import { issuePrompt } from "../lib/pr-merge-wiring.ts";
import { openExternal } from "../lib/external-link.ts";
import { prClickTarget } from "../lib/pr-detail.ts";

export { issuePrompt };

// The detail panes (and their stylesheet) load the first time a PR or issue is opened.
const PrDetailLoader = lazy(() => import("./PrDetailLoader.tsx").then((module) => ({ default: module.PrDetailLoader })));
const IssueDetailLoader = lazy(() => import("./PrDetailLoader.tsx").then((module) => ({ default: module.IssueDetailLoader })));

export type ReviewsMode = "prs" | "issues";

/**
 * The project the view shows: the one the user picked here, else the active project, else the first active one.
 * Archived projects only count when nothing else exists.
 */
export function reviewsProject(projects: readonly Project[], chosenId: string | null, activeId: string | null | undefined) {
  return projects.find(({ id }) => id === chosenId) ?? projects.find(({ id }) => id === activeId)
    ?? projects.find(({ archived }) => !archived) ?? projects[0] ?? null;
}

/**
 * Pull requests or GitHub issues for a project, fetched through GitHub CLI on the server. When gh is missing or the
 * repo is not on GitHub the view says so and still lists PRs linked to threads. Without projects it offers to add one;
 * with several, a switcher in the header picks which repository to show.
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
  const [chosenId, setChosenId] = useState<string | null>(null);
  const project = reviewsProject(projects, chosenId, activeProject?.id);
  const choices = projects.filter((entry) => !entry.archived || entry.id === project?.id);
  const threadId = thread?.projectId === project?.id ? thread?.id : undefined;
  // The list and error belong to one project + mode; a response or row from another never renders, not even for
  // the first frame after a switch (PR rows must never offer the issue-only «Start tråd fra sak»).
  const key = `${project?.id ?? ""}/${threadId ?? ""}/${mode}`;
  const [result, setResult] = useState<{ key: string; list: GitHubList | null; error: string } | null>(null);
  const [loading, setLoading] = useState(false);
  const [revision, setRevision] = useState(0);
  const list = result?.key === key ? result.list : null;
  const error = result?.key === key ? result.error : "";
  const sequence = useRef(0);
  // The open PR or issue, shown in place of the list. It belongs to one project + mode, like the list.
  const [opened, setOpened] = useState<{ key: string; number: number } | null>(null);
  const openedNumber = opened?.key === key ? opened.number : null;

  useEffect(() => {
    if (!project) return;
    const controller = new AbortController();
    const request = ++sequence.current;
    const current = () => !controller.signal.aborted && request === sequence.current;
    setLoading(true);
    setResult((previous) => previous?.key === key ? { ...previous, error: "" } : null);
    const load = mode === "prs" ? client.listPullRequests : client.listIssues;
    void load(project.id, threadId, controller.signal).then((value) => { if (current()) setResult({ key, list: value, error: "" }); })
      .catch((failure) => { if (current()) setResult({ key, list: null, error: actionError(failure) }); })
      .finally(() => { if (current()) setLoading(false); });
    return () => controller.abort();
  }, [client, project?.id, threadId, mode, revision, key]);

  const linked = threads.filter((entry) => entry.linkedReview && !entry.archived);
  const projectById = new Map(projects.map((entry) => [entry.id, entry]));
  const title = mode === "prs" ? "Pull requests" : "Saker";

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
        {project && choices.length > 1 ? <label className="t3-reviews-project t3-reviews-switcher" title={project.path}>
          <ProjectIcon project={project} size={14} />
          <span className="sr-only">Prosjekt</span>
          <select value={project.id} aria-label="Velg prosjekt" onChange={(event) => setChosenId(event.target.value)}>
            {choices.map((entry) => <option key={entry.id} value={entry.id}>{entry.name}</option>)}
          </select>
          <ChevronDown size={12} aria-hidden="true" />
        </label> : project && <span className="t3-reviews-project" title={project.path}><ProjectIcon project={project} size={14} /> {list?.repo ?? project.name}</span>}
        <button type="button" className="t3-tool" aria-label="Oppdater" title="Oppdater" disabled={loading || !project} onClick={() => setRevision((value) => value + 1)}>
          <RefreshCw size={14} aria-hidden="true" className={loading ? "motion-safe:animate-spin" : ""} />
        </button>
      </header>
      {project && openedNumber !== null && <div className="t3-reviews-detail">
        <button type="button" className="t3-reviews-back" onClick={() => setOpened(null)}>
          <ArrowLeft size={13} aria-hidden="true" /> Tilbake til listen
        </button>
        <Suspense fallback={<p className="t3-surface-empty" role="status">Laster …</p>}>
        {mode === "prs"
          ? <PrDetailLoader key={key + openedNumber} projectId={project.id} threadId={threadId} number={openedNumber}
            // Changed files open in the Files surface only for the workspace that is open; another project's PR
            // lists its files without a link that would show the wrong project's file.
            onOpenFile={project.id === activeProject?.id ? onOpenFile : undefined}
            onClose={() => setOpened(null)} onMerged={(message) => { onNotify?.(message); setRevision((value) => value + 1); }} />
          : <IssueDetailLoader key={key + openedNumber} projectId={project.id} threadId={threadId} number={openedNumber}
            onClose={() => setOpened(null)} onStartedThread={() => onNotify?.("Saken er lagt i en ny tråd. Send når du vil.")} />}
        </Suspense>
      </div>}
      {openedNumber === null && <>
      {!project && <div className="t3-reviews-empty" role="status">
        <FolderPlus size={22} aria-hidden="true" />
        <p className="font-medium">Ingen prosjekter ennå</p>
        <p className="text-muted">Legg til et Git-prosjekt for å se {mode === "prs" ? "pull requests" : "GitHub-saker"} her.</p>
        {onAddProject && <button type="button" className="t3-reviews-cta" onClick={onAddProject}>
          <Plus size={14} aria-hidden="true" /> Legg til prosjekt
        </button>}
      </div>}
      {error && <p role="alert" className="t3-surface-error">{error}</p>}
      {list && !list.available && <div className="t3-reviews-note" role="status">
        <GitHostBrandIcon icon="github" size={16} />
        <div><p className="font-medium">{list.reason === "gh_missing" ? "GitHub CLI er ikke installert" : list.reason === "not_github" ? "Ikke et GitHub-repo"
          : list.reason === "not_repo" ? "Ikke et Git-repo" : list.reason === "gh_auth" ? "GitHub CLI er ikke logget inn" : "Kunne ikke hente fra GitHub"}</p>
        <p className="text-muted">{list.message}</p></div>
      </div>}
      {loading && !list && <p className="t3-surface-empty" role="status">Henter {mode === "prs" ? "pull requests" : "saker"}…</p>}
      {list?.available && <ul className="t3-reviews-list" aria-label={title}>
        {list.items.map((item) => {
          const linkedThread = mode === "prs" ? threads.find((entry) => entry.linkedReview?.url === item.url) : undefined;
          const Icon = mode === "issues" ? CircleDot : item.isDraft ? GitPullRequestDraft : GitPullRequest;
          return <li key={item.url} className="t3-review-row">
            <Icon size={15} aria-hidden="true" className={mode === "issues" ? "text-success" : item.isDraft ? "text-muted" : "text-success"} />
            <div className="min-w-0 flex-1">
              <button type="button" className="t3-review-title" onClick={() => {
                // «Åpne PR-er i appen» off: a PR goes to the Git host instead of the in-app detail.
                if (mode === "prs" && prClickTarget(openInApp, item.url) === "external") openExternal(item.url);
                else setOpened({ key, number: item.number });
              }}
                title={mode === "prs" ? openInApp ? `Åpne pull request #${item.number}` : `Åpne #${item.number} på GitHub` : `Åpne sak #${item.number}`}>
                <span className="truncate">{item.title}</span><span className="shrink-0 text-faint tabular-nums">#{item.number}</span>
              </button>
              <p className="t3-review-meta">
                {item.author && <span>{item.author}</span>}
                {item.branch && <span className="inline-flex items-center gap-1 font-mono"><GitBranch size={11} aria-hidden="true" />{item.branch}</span>}
                {item.isDraft && <span className="t3-pill">Utkast</span>}
                {item.labels.slice(0, 3).map((label) => <span key={label} className="t3-pill">{label}</span>)}
                {item.updatedAt && <span className="tabular-nums">{formatAge(Date.now() - Date.parse(item.updatedAt))}</span>}
              </p>
            </div>
            {linkedThread && <button type="button" className="t3-chip-button" onClick={() => onOpenThread(linkedThread.id)}>Åpne tråd</button>}
            {mode === "issues" && project && <button type="button" className="t3-chip-button" onClick={() => startDraftWith(project.id, issuePrompt(item))}>
              <MessageSquarePlus size={13} aria-hidden="true" /> Start tråd fra sak
            </button>}
            <a href={item.url} target="_blank" rel="noopener noreferrer" className="t3-tool" aria-label={`Åpne #${item.number} på GitHub`}><ExternalLink size={13} aria-hidden="true" /></a>
          </li>;
        })}
        {!list.items.length && <li className="t3-surface-empty">Ingen åpne {mode === "prs" ? "pull requests" : "saker"}.</li>}
      </ul>}
      {mode === "prs" && linked.length > 0 && <>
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
