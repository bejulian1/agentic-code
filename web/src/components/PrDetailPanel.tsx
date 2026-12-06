import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import {
  CircleCheck, CircleDashed, CircleMinus, CircleX, ExternalLink, FileDiff, GitBranch, GitMerge, GitPullRequest, LoaderCircle,
  MessageSquare, MessageSquarePlus, RefreshCw, RotateCw, Tag, TriangleAlert, X,
} from "lucide-react";
import type { GitHubComment, GitHubIssueDetail, GitHubPullRequestDetail } from "../../../shared/protocol.ts";
import {
  describeMergeError, issueStateLabel, MERGE_METHODS, mergeAvailability, prStateLabel, reviewDecisionLabel, shortSha, sortChecks,
  summarizeChecks, type CheckOutcome, type MergeMethod, type Tone,
} from "../lib/pr-detail.ts";
import { Markdown } from "./RichMarkdown.tsx";
import "./pr-detail-panel.css";

export {
  classifyCheck, describeMergeError, isFullSha, issueStateLabel, MERGE_METHODS, mergeAvailability, prStateLabel, resolveDefaultMergeMethod,
  reviewDecisionLabel, shortSha, sortChecks, summarizeChecks, type CheckOutcome, type CheckSummary, type MergeMethod,
} from "../lib/pr-detail.ts";

/** Body of `POST /projects/:projectId/git/prs/:number/merge`. */
export interface MergeRequest { method: MergeMethod; deleteBranch: boolean; expectedHeadOid: string }
/** The server answers `{ merged, number, method }`; `merged: false` (202) means a merge queue accepted it. */
export interface MergeResult { merged?: boolean }

export interface PrDetailPanelProps {
  detail: GitHubPullRequestDetail;
  /** Initial merge method (setting `mergeMethod`, or the last one used). */
  defaultMergeMethod?: MergeMethod;
  /** Flettes `detail.headRefOid` – the commit the user reviewed – so new pushes are never merged unseen. */
  onMerge?: (request: MergeRequest) => Promise<MergeResult | void> | void;
  /** Reruns failed workflow runs for the head commit (`POST …/checks/rerun`). */
  onRerunChecks?: () => Promise<unknown> | void;
  /** Re-fetches the detail (after a stale head, a rerun or a merge). */
  onRefresh?: () => void;
  /** Lets the parent remember the last selected method. */
  onMergeMethodChange?: (method: MergeMethod) => void;
  onOpenFile?: (path: string) => void;
  onClose?: () => void;
  refreshing?: boolean;
}

/** How long the confirm button stays disarmed, so a double-click on «Flett» can never merge. */
export const MERGE_ARM_DELAY_MS = 400;

const dateFormat = new Intl.DateTimeFormat("nb-NO", { dateStyle: "medium", timeStyle: "short" });
function formatDate(value: string) {
  const time = Date.parse(value);
  return Number.isFinite(time) ? dateFormat.format(time) : "";
}

function Pill({ tone, children, title }: { tone: Tone; children: ReactNode; title?: string }) {
  return <span className="t3-pr-pill" data-tone={tone} title={title}>{children}</span>;
}

function CheckIcon({ outcome }: { outcome: CheckOutcome }) {
  const common = { size: 14, "aria-hidden": true } as const;
  if (outcome === "pass") return <CircleCheck {...common} className="t3-pr-check-icon" data-tone="success" />;
  if (outcome === "fail") return <CircleX {...common} className="t3-pr-check-icon" data-tone="danger" />;
  if (outcome === "pending") return <LoaderCircle {...common} className="t3-pr-check-icon t3-pr-spin" data-tone="warning" />;
  if (outcome === "skipped") return <CircleMinus {...common} className="t3-pr-check-icon" data-tone="muted" />;
  return <CircleDashed {...common} className="t3-pr-check-icon" data-tone="muted" />;
}

const OUTCOME_LABEL: Record<CheckOutcome, string> = {
  pass: "Bestått", fail: "Feilet", pending: "Pågår", skipped: "Hoppet over", neutral: "Nøytral",
};

function safeHref(link: string) {
  return /^https:\/\//i.test(link) && URL.canParse(link) ? link : undefined;
}

function Comments({ comments }: { comments: readonly GitHubComment[] }) {
  if (!comments.length) return <p className="t3-pr-empty">Ingen kommentarer ennå.</p>;
  return <ol className="t3-pr-comments">
    {comments.map((comment, index) => <li key={index} className="t3-pr-comment">
      <div className="t3-pr-comment-head">
        <span className="t3-pr-avatar" aria-hidden="true">{(comment.author ?? "?").slice(0, 1).toUpperCase()}</span>
        <strong>{comment.author ?? "Ukjent"}</strong>
        {comment.createdAt && <time dateTime={comment.createdAt}>{formatDate(comment.createdAt)}</time>}
      </div>
      <div className="t3-pr-comment-body">{comment.body.trim() ? <Markdown text={comment.body} /> : <em>Tom kommentar</em>}</div>
    </li>)}
  </ol>;
}

function Section({ title, icon, count, actions, children, collapsible = false, defaultOpen = true }: {
  title: string; icon: ReactNode; count?: ReactNode; actions?: ReactNode; children: ReactNode; collapsible?: boolean; defaultOpen?: boolean;
}) {
  const head = <>
    <span className="t3-pr-section-title">{icon}{title}</span>
    {count !== undefined && <span className="t3-pr-section-count">{count}</span>}
  </>;
  if (collapsible) {
    return <details className="t3-pr-section" open={defaultOpen}>
      <summary className="t3-pr-section-head">{head}</summary>
      {children}
    </details>;
  }
  return <section className="t3-pr-section">
    <div className="t3-pr-section-head">{head}{actions && <span className="t3-pr-section-actions">{actions}</span>}</div>
    {children}
  </section>;
}

function ChecksSection({ detail, onRerunChecks, onRefresh }: Pick<PrDetailPanelProps, "detail" | "onRerunChecks" | "onRefresh">) {
  const summary = summarizeChecks(detail.checks);
  const [rerun, setRerun] = useState<{ state: "idle" | "running" | "done" | "error"; message?: string }>({ state: "idle" });
  useEffect(() => { setRerun({ state: "idle" }); }, [detail.headRefOid]);

  const start = async () => {
    if (!onRerunChecks) return;
    setRerun({ state: "running" });
    try {
      const result = await onRerunChecks() as { rerunIds?: unknown[] } | undefined;
      const count = Array.isArray(result?.rerunIds) ? result.rerunIds.length : undefined;
      setRerun({ state: "done", message: count === 0 ? "Fant ingen feilede kjøringer å starte på nytt." : "Feilede jobber er startet på nytt." });
      onRefresh?.();
    } catch (failure) {
      setRerun({ state: "error", message: failure instanceof Error && failure.message ? failure.message : "Kunne ikke starte sjekkene på nytt." });
    }
  };

  return <Section title="Sjekker" icon={<CircleCheck size={13} aria-hidden="true" />}
    count={<span data-tone={summary.tone} className="t3-pr-check-summary">{summary.label}</span>}
    actions={summary.failed > 0 && onRerunChecks ? <button type="button" className="t3-pr-btn" onClick={() => void start()}
      disabled={rerun.state === "running"}>
      <RotateCw size={12} aria-hidden="true" className={rerun.state === "running" ? "t3-pr-spin" : undefined} />Kjør feilede på nytt
    </button> : undefined}>
    {detail.checks.length ? <ul className="t3-pr-checks">
      {sortChecks(detail.checks).map(({ check, index, outcome }) => {
        const href = safeHref(check.link);
        return <li key={`${check.workflow}:${check.name}:${index}`} className="t3-pr-check" data-outcome={outcome}>
          <CheckIcon outcome={outcome} />
          <span className="sr-only">{OUTCOME_LABEL[outcome]}: </span>
          <span className="t3-pr-check-name">
            {check.workflow && <span className="t3-pr-check-workflow">{check.workflow} / </span>}{check.name || "Uten navn"}
          </span>
          {href && <a className="t3-pr-icon-link" href={href} target="_blank" rel="noopener noreferrer"
            aria-label={`Åpne ${check.name || "sjekken"} på GitHub`}><ExternalLink size={12} aria-hidden="true" /></a>}
        </li>;
      })}
    </ul> : <p className="t3-pr-empty">Ingen sjekker er rapportert for denne commiten.</p>}
    {rerun.message && <p className="t3-pr-note" data-tone={rerun.state === "error" ? "danger" : "muted"} role="status">{rerun.message}</p>}
  </Section>;
}

function MergeBar({ detail, defaultMergeMethod = "merge", onMerge, onRefresh, onMergeMethodChange }:
  Pick<PrDetailPanelProps, "detail" | "defaultMergeMethod" | "onMerge" | "onRefresh" | "onMergeMethodChange">) {
  const id = useId();
  const [method, setMethod] = useState<MergeMethod>(defaultMergeMethod);
  const [deleteBranch, setDeleteBranch] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [armed, setArmed] = useState(false);
  const [pending, setPending] = useState(false);
  const [result, setResult] = useState<{ tone: Tone; message: string; stale?: boolean } | null>(null);
  const cancel = useRef<HTMLButtonElement>(null);
  const reviewedOid = useRef(detail.headRefOid);

  // New commits on the head cancel a pending confirmation: the user confirms what they reviewed.
  useEffect(() => {
    if (reviewedOid.current === detail.headRefOid) return;
    reviewedOid.current = detail.headRefOid;
    setConfirming(false);
    setResult(null);
  }, [detail.headRefOid]);
  useEffect(() => { setMethod(defaultMergeMethod); }, [defaultMergeMethod]);
  useEffect(() => {
    if (!confirming) { setArmed(false); return; }
    cancel.current?.focus();
    const timer = setTimeout(() => setArmed(true), MERGE_ARM_DELAY_MS);
    return () => clearTimeout(timer);
  }, [confirming]);

  const availability = mergeAvailability(detail);
  if (!onMerge) return null;
  if (!availability.ok) return <div className="t3-pr-mergebar" data-disabled="">
    <p className="t3-pr-note" data-tone="muted"><GitMerge size={13} aria-hidden="true" />{availability.reason}</p>
  </div>;

  const confirm = async () => {
    if (!armed || pending) return;
    setPending(true);
    setResult(null);
    try {
      const outcome = await onMerge({ method, deleteBranch, expectedHeadOid: detail.headRefOid });
      setConfirming(false);
      setResult(outcome && outcome.merged === false
        ? { tone: "warning", message: "Lagt i flettekøen. GitHub fletter når kravene er oppfylt." }
        : { tone: "success", message: `#${detail.number} er flettet inn i ${detail.baseRefName}.` });
      onRefresh?.();
    } catch (failure) {
      const described = describeMergeError(failure);
      setConfirming(false);
      setResult({ tone: described.stale ? "warning" : "danger", message: described.message, stale: described.stale });
    } finally {
      setPending(false);
    }
  };

  const methodLabel = MERGE_METHODS.find((entry) => entry.id === method)?.label ?? method;
  return <div className="t3-pr-mergebar">
    {availability.warning && <p className="t3-pr-note" data-tone="warning"><TriangleAlert size={13} aria-hidden="true" />{availability.warning}</p>}
    {result && <div className="t3-pr-note" data-tone={result.tone} role={result.tone === "success" ? "status" : "alert"}>
      <span>{result.message}</span>
      {result.stale && onRefresh && <button type="button" className="t3-pr-btn" onClick={onRefresh}>
        <RefreshCw size={12} aria-hidden="true" />Oppdater
      </button>}
    </div>}
    {confirming ? <div className="t3-pr-confirm" role="group" aria-labelledby={`${id}-confirm`} data-shortcut-scope="" data-escape-scope=""
      onKeyDown={(event) => { if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); setConfirming(false); } }}>
      <p id={`${id}-confirm`}>
        Flette <strong>#{detail.number}</strong> inn i <code>{detail.baseRefName}</code> med <strong>{methodLabel}</strong>
        {deleteBranch && <> og slette <code>{detail.headRefName}</code></>}? Commit <code>{shortSha(detail.headRefOid)}</code>.
      </p>
      <div className="t3-pr-confirm-actions">
        <button ref={cancel} type="button" className="t3-pr-btn" onClick={() => setConfirming(false)} disabled={pending}>Avbryt</button>
        <button type="button" className="t3-pr-btn" data-variant="primary" onClick={() => void confirm()} disabled={!armed || pending}
          aria-describedby={`${id}-confirm`}>
          {pending ? <LoaderCircle size={12} aria-hidden="true" className="t3-pr-spin" /> : <GitMerge size={12} aria-hidden="true" />}
          {pending ? "Fletter…" : "Bekreft fletting"}
        </button>
      </div>
    </div> : <div className="t3-pr-merge-controls">
      <label className="t3-pr-select">
        <span className="sr-only">Flettemetode</span>
        <select value={method} onChange={(event) => {
          const next = event.target.value as MergeMethod;
          setMethod(next);
          onMergeMethodChange?.(next);
        }}>
          {MERGE_METHODS.map((entry) => <option key={entry.id} value={entry.id} title={entry.hint}>{entry.label}</option>)}
        </select>
      </label>
      <label className="t3-pr-checkbox">
        <input type="checkbox" checked={deleteBranch} onChange={(event) => setDeleteBranch(event.target.checked)} />
        Slett gren etter fletting
      </label>
      <button type="button" className="t3-pr-btn" data-variant="primary" onClick={() => { setResult(null); setConfirming(true); }}>
        <GitMerge size={12} aria-hidden="true" />Flett pull request
      </button>
    </div>}
  </div>;
}

/**
 * Full pull request view for the right panel: header and branch flow, description, CI checks with rerun,
 * changed files, the comment timeline and an in-app merge bar with a two-step confirmation.
 */
export function PrDetailPanel(props: PrDetailPanelProps) {
  const { detail, onOpenFile, onClose, onRefresh, refreshing = false } = props;
  const state = prStateLabel(detail);
  const review = reviewDecisionLabel(detail.reviewDecision);
  const href = safeHref(detail.url);

  return <article className="t3-pr-panel" aria-label={`Pull request #${detail.number}`}>
    <header className="t3-pr-head">
      <div className="t3-pr-head-row">
        <Pill tone={state.tone}><GitPullRequest size={12} aria-hidden="true" />{state.label}</Pill>
        <span className="t3-pr-number">#{detail.number}</span>
        <span className="t3-pr-head-actions">
          {onRefresh && <button type="button" className="t3-pr-icon" onClick={onRefresh} aria-label="Oppdater" title="Oppdater" disabled={refreshing}>
            <RefreshCw size={13} aria-hidden="true" className={refreshing ? "t3-pr-spin" : undefined} />
          </button>}
          {href && <a className="t3-pr-icon" href={href} target="_blank" rel="noopener noreferrer" aria-label="Åpne på GitHub" title="Åpne på GitHub">
            <ExternalLink size={13} aria-hidden="true" />
          </a>}
          {onClose && <button type="button" className="t3-pr-icon" onClick={onClose} aria-label="Lukk" title="Lukk"><X size={14} aria-hidden="true" /></button>}
        </span>
      </div>
      <h2 className="t3-pr-title">{detail.title}</h2>
      <div className="t3-pr-meta">
        <span className="t3-pr-flow" title={`${detail.headRefName} → ${detail.baseRefName}`}>
          <GitBranch size={12} aria-hidden="true" /><code>{detail.headRefName}</code><span aria-hidden="true">→</span>
          <span className="sr-only"> inn i </span><code>{detail.baseRefName}</code>
        </span>
        {detail.author && <span>av <strong>{detail.author}</strong></span>}
        <span className="t3-pr-stat">
          <span data-tone="success">+{detail.additions}</span> <span data-tone="danger">−{detail.deletions}</span>
          <span className="t3-pr-dot" aria-hidden="true">·</span>{detail.changedFiles} {detail.changedFiles === 1 ? "fil" : "filer"}
        </span>
        {review && <Pill tone={review.tone}>{review.label}</Pill>}
      </div>
    </header>
    <div className="t3-pr-scroll">
      <section className="t3-pr-body" aria-label="Beskrivelse">
        {detail.body.trim() ? <Markdown text={detail.body} /> : <p className="t3-pr-empty">Ingen beskrivelse.</p>}
      </section>
      <ChecksSection detail={detail} onRerunChecks={props.onRerunChecks} onRefresh={onRefresh} />
      <Section title="Endrede filer" icon={<FileDiff size={13} aria-hidden="true" />} count={detail.files.length} collapsible
        defaultOpen={detail.files.length <= 12}>
        {detail.files.length ? <ul className="t3-pr-files">
          {detail.files.map((file) => <li key={file.path}>
            {onOpenFile ? <button type="button" className="t3-pr-file" onClick={() => onOpenFile(file.path)} title={`Åpne ${file.path}`}>
              <span className="t3-pr-file-path">{file.path}</span>
              <span data-tone="success">+{file.additions}</span><span data-tone="danger">−{file.deletions}</span>
            </button> : <span className="t3-pr-file">
              <span className="t3-pr-file-path">{file.path}</span>
              <span data-tone="success">+{file.additions}</span><span data-tone="danger">−{file.deletions}</span>
            </span>}
          </li>)}
        </ul> : <p className="t3-pr-empty">Ingen filer rapportert.</p>}
      </Section>
      <Section title="Kommentarer" icon={<MessageSquare size={13} aria-hidden="true" />} count={detail.comments.length}>
        <Comments comments={detail.comments} />
      </Section>
    </div>
    <MergeBar detail={detail} defaultMergeMethod={props.defaultMergeMethod} onMerge={props.onMerge} onRefresh={onRefresh}
      onMergeMethodChange={props.onMergeMethodChange} />
  </article>;
}

export interface IssueDetailPanelProps {
  detail: GitHubIssueDetail;
  /** Starts a new thread seeded from the issue («Start tråd fra sak»). */
  onStartThread?: (detail: GitHubIssueDetail) => void;
  onRefresh?: () => void;
  onClose?: () => void;
  refreshing?: boolean;
}

/** Read view for a GitHub issue: state, labels, body, comments and a button to start a thread from it. */
export function IssueDetailPanel({ detail, onStartThread, onRefresh, onClose, refreshing = false }: IssueDetailPanelProps) {
  const state = issueStateLabel(detail.state);
  const href = safeHref(detail.url);
  return <article className="t3-pr-panel" aria-label={`Sak #${detail.number}`}>
    <header className="t3-pr-head">
      <div className="t3-pr-head-row">
        <Pill tone={state.tone}>{state.label}</Pill>
        <span className="t3-pr-number">#{detail.number}</span>
        <span className="t3-pr-head-actions">
          {onRefresh && <button type="button" className="t3-pr-icon" onClick={onRefresh} aria-label="Oppdater" title="Oppdater" disabled={refreshing}>
            <RefreshCw size={13} aria-hidden="true" className={refreshing ? "t3-pr-spin" : undefined} />
          </button>}
          {href && <a className="t3-pr-icon" href={href} target="_blank" rel="noopener noreferrer" aria-label="Åpne på GitHub" title="Åpne på GitHub">
            <ExternalLink size={13} aria-hidden="true" />
          </a>}
          {onClose && <button type="button" className="t3-pr-icon" onClick={onClose} aria-label="Lukk" title="Lukk"><X size={14} aria-hidden="true" /></button>}
        </span>
      </div>
      <h2 className="t3-pr-title">{detail.title}</h2>
      <div className="t3-pr-meta">
        {detail.author && <span>av <strong>{detail.author}</strong></span>}
        {detail.labels.length > 0 && <ul className="t3-pr-labels" aria-label="Etiketter">
          {detail.labels.map((label) => <li key={label}><Tag size={11} aria-hidden="true" />{label}</li>)}
        </ul>}
      </div>
      {onStartThread && <button type="button" className="t3-pr-btn t3-pr-start" data-variant="primary" onClick={() => onStartThread(detail)}>
        <MessageSquarePlus size={13} aria-hidden="true" />Start tråd fra sak
      </button>}
    </header>
    <div className="t3-pr-scroll">
      <section className="t3-pr-body" aria-label="Beskrivelse">
        {detail.body.trim() ? <Markdown text={detail.body} /> : <p className="t3-pr-empty">Ingen beskrivelse.</p>}
      </section>
      <Section title="Kommentarer" icon={<MessageSquare size={13} aria-hidden="true" />} count={detail.comments.length}>
        <Comments comments={detail.comments} />
      </Section>
    </div>
  </article>;
}
