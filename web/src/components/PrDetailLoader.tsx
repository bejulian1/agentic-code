import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { LoaderCircle, RefreshCw, TriangleAlert, X } from "lucide-react";
import type { GitHubIssueDetail, GitHubPullRequestDetail } from "../../../shared/protocol.ts";
import { buildMergeRequest, defaultMergeMethod, detailLoadError, issuePrompt, writeLastMergeMethod } from "../lib/pr-merge-wiring.ts";
import { useAppStore } from "../state/store.tsx";
import { IssueDetailPanel, PrDetailPanel, type MergeRequest } from "./PrDetailPanel.tsx";
import "./pr-detail-panel.css";

/**
 * Loads one detail at a time: every request has its own controller and sequence number, so a late answer for an
 * earlier PR (or before a refresh) never replaces the current one. Background refreshes keep the old detail visible.
 */
function useDetail<T>(key: string, load: (signal: AbortSignal) => Promise<T>) {
  const [state, setState] = useState<{ key: string; value: T | null; error: string }>({ key, value: null, error: "" });
  const [loading, setLoading] = useState(true);
  const [revision, setRevision] = useState(0);
  const sequence = useRef(0);
  const loader = useRef(load);
  loader.current = load;

  useEffect(() => {
    const controller = new AbortController();
    const request = ++sequence.current;
    const current = () => !controller.signal.aborted && request === sequence.current;
    setLoading(true);
    setState((previous) => previous.key === key ? { ...previous, error: "" } : { key, value: null, error: "" });
    void loader.current(controller.signal)
      .then((value) => { if (current()) setState({ key, value, error: "" }); })
      .catch((failure) => { if (current()) setState((previous) => ({ key, value: previous.key === key ? previous.value : null, error: detailLoadError(failure) })); })
      .finally(() => { if (current()) setLoading(false); });
    return () => controller.abort();
  }, [key, revision]);

  const value = state.key === key ? state.value : null;
  const error = state.key === key ? state.error : "";
  return { value, error, loading, reload: useCallback(() => setRevision((count) => count + 1), []) };
}

function Placeholder({ loading, error, onRetry, onClose, label }: {
  loading: boolean; error: string; onRetry: () => void; onClose?: () => void; label: string;
}) {
  return <div className="t3-pr-panel t3-pr-placeholder" aria-busy={loading || undefined} aria-label={label}>
    {onClose && <div className="t3-pr-head-row t3-pr-placeholder-head">
      <span className="t3-pr-number">{label}</span>
      <button type="button" className="t3-pr-icon" onClick={onClose} aria-label="Lukk" title="Lukk"><X size={14} aria-hidden="true" /></button>
    </div>}
    {error ? <div className="t3-pr-placeholder-body" role="alert">
      <TriangleAlert size={18} aria-hidden="true" />
      <p>{error}</p>
      <button type="button" className="t3-pr-btn" onClick={onRetry}><RefreshCw size={12} aria-hidden="true" />Prøv igjen</button>
    </div> : <p className="t3-pr-placeholder-body" role="status">
      <LoaderCircle size={16} aria-hidden="true" className="t3-pr-spin" />Henter {label.toLocaleLowerCase("nb")} …
    </p>}
  </div>;
}

/** Shared frame: Escape closes the detail (unless an inner confirm or field owns it). */
function DetailFrame({ onClose, children }: { onClose?: () => void; children: ReactNode }) {
  return <div className="t3-pr-frame" data-shortcut-scope="" onKeyDown={(event) => {
    if (event.key !== "Escape" || !onClose || event.defaultPrevented || event.nativeEvent.isComposing) return;
    const target = event.target instanceof Element ? event.target : null;
    if (target?.closest("input, textarea, select, .t3-pr-confirm")) return;
    event.preventDefault();
    event.stopPropagation();
    onClose();
  }}>{children}</div>;
}

export interface PrDetailLoaderProps {
  projectId: string;
  threadId?: string;
  number: number;
  /** Opens a changed file in the Files surface. */
  onOpenFile?: (path: string) => void;
  onClose?: () => void;
  /** Called after a merge GitHub accepted (merged now or queued). */
  onMerged?: (message: string) => void;
}

/**
 * The pull request pane with live data: CI checks with «Kjør feilede på nytt», changed files, comments and the real
 * in-app merge. The merge always sends the reviewed `headRefOid` as `expectedHeadOid`, so the server refuses it when
 * someone pushed after the user looked.
 */
export function PrDetailLoader({ projectId, threadId, number, onOpenFile, onClose, onMerged }: PrDetailLoaderProps) {
  const { getPullRequestDetail, rerunPullRequestChecks, mergePullRequest, settings } = useAppStore();
  const [method, setMethod] = useState(() => defaultMergeMethod(settings.mergeMethodPreference));
  const { value: detail, error, loading, reload } = useDetail<GitHubPullRequestDetail>(
    `${projectId}/${threadId ?? ""}/${number}`, (signal) => getPullRequestDetail(projectId, number, threadId, signal),
  );

  useEffect(() => { setMethod(defaultMergeMethod(settings.mergeMethodPreference)); }, [settings.mergeMethodPreference]);

  const label = `Pull request #${number}`;
  if (!detail) return <DetailFrame onClose={onClose}>
    <Placeholder loading={loading} error={error} onRetry={reload} onClose={onClose} label={label} />
  </DetailFrame>;

  async function merge(request: MergeRequest) {
    // Rebuild from the shown detail: the expected head is the commit on screen, whatever the caller passed.
    const body = buildMergeRequest(detail!, request.method, request.deleteBranch);
    const result = await mergePullRequest(projectId, number, body, threadId);
    onMerged?.(result.merged === false ? `#${number} er lagt i flettekøen` : `#${number} er flettet`);
    return result;
  }

  return <DetailFrame onClose={onClose}>
    {error && <p className="t3-pr-note t3-pr-frame-note" data-tone="danger" role="alert">{error}</p>}
    <PrDetailPanel detail={detail} refreshing={loading} defaultMergeMethod={method} onRefresh={reload}
      onMergeMethodChange={(next) => { setMethod(next); writeLastMergeMethod(next); }}
      onRerunChecks={() => rerunPullRequestChecks(projectId, number, threadId)}
      onMerge={merge} onOpenFile={onOpenFile} onClose={onClose} />
  </DetailFrame>;
}

export interface IssueDetailLoaderProps {
  projectId: string;
  threadId?: string;
  number: number;
  onClose?: () => void;
  /** After «Start tråd fra sak» put the prompt in a fresh draft (navigate to it). */
  onStartedThread?: () => void;
}

/** The GitHub issue pane with live data and «Start tråd fra sak». */
export function IssueDetailLoader({ projectId, threadId, number, onClose, onStartedThread }: IssueDetailLoaderProps) {
  const { getIssueDetail, startDraftWith } = useAppStore();
  const { value: detail, error, loading, reload } = useDetail<GitHubIssueDetail>(
    `${projectId}/${threadId ?? ""}/${number}`, (signal) => getIssueDetail(projectId, number, threadId, signal),
  );
  const label = `Sak #${number}`;
  if (!detail) return <DetailFrame onClose={onClose}>
    <Placeholder loading={loading} error={error} onRetry={reload} onClose={onClose} label={label} />
  </DetailFrame>;
  return <DetailFrame onClose={onClose}>
    {error && <p className="t3-pr-note t3-pr-frame-note" data-tone="danger" role="alert">{error}</p>}
    <IssueDetailPanel detail={detail} refreshing={loading} onRefresh={reload} onClose={onClose}
      onStartThread={(issue) => { startDraftWith(projectId, issuePrompt(issue)); onStartedThread?.(); }} />
  </DetailFrame>;
}
