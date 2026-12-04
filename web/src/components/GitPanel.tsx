import { Fragment, useEffect, useId, useState } from "react";
import type { FormEvent, ReactNode } from "react";
import { ArrowDown, ArrowUp, Check, ChevronRight, ExternalLink, GitBranch, GitCommitHorizontal, Link2, Minus, Play, Plus, RefreshCw, Unlink } from "lucide-react";
import type { CustomGitHostConfig, GitHostCatalogEntry } from "../../../shared/git-hosts.ts";
import type { GitDiff, GitStatusSummary, GitWorktree, ProjectAction, Thread } from "../../../shared/protocol.ts";
import { describeReview } from "./LinkReviewModal.tsx";
import {
  BrandBadge, actionError, buttonClass, cardClass, detailClass, errorClass, inputClass,
  outlineButtonClass, primaryButtonClass,
} from "./SettingsModal.tsx";
import type { ActionResult, RenderGitHostIcon } from "./SettingsModal.tsx";

export type DiffLineKind = "addition" | "deletion" | "hunk" | "context" | "metadata";
export interface DiffLine { kind: DiffLineKind; text: string }

export function parseUnifiedDiffLines(patch: string): DiffLine[] {
  if (!patch) return [];
  const lines = patch.replace(/\r?\n$/, "").split(/\r?\n/);
  let inHunk = false;
  return lines.map((text) => {
    if (text.startsWith("diff --")) inHunk = false;
    let kind: DiffLineKind = "metadata";
    if (/^@@+ /.test(text)) {
      inHunk = true;
      kind = "hunk";
    } else if (inHunk && text.startsWith("+")) kind = "addition";
    else if (inHunk && text.startsWith("-")) kind = "deletion";
    else if (inHunk && (text.startsWith(" ") || !text)) kind = "context";
    return { kind, text };
  });
}

function unquoteGitPath(value: string): string {
  const path = value.replace(/\r$/, "");
  if (!path.startsWith('"') || !path.endsWith('"')) return path;
  const escapes: Record<string, string> = { t: "\t", n: "\n", r: "\r", b: "\b", a: "\x07", f: "\f", v: "\v" };
  return path.slice(1, -1).replace(/(?:\\[0-7]{3})+|\\(.)/g, (match, escaped: string | undefined) => {
    if (escaped !== undefined) return escapes[escaped] ?? escaped;
    const bytes = match.slice(1).split("\\").map((octal) => Number.parseInt(octal, 8));
    return new TextDecoder().decode(Uint8Array.from(bytes));
  });
}

export function diffForPath(patch: string, path: string): string {
  return patch.split(/(?=^diff --git )/m).filter((part) => {
    const header = part.split(/^@@+ /m, 1)[0];
    const fileHeaders = [...header.matchAll(/^(?:--- a\/|\+\+\+ b\/)(.+)$|^(?:--- |\+\+\+ )("(?:a|b)\/.*")$|^(?:rename (?:from|to)|copy (?:from|to)) (.+)$/gm)];
    if (fileHeaders.some(([, plain, quoted, renamed]) =>
      (renamed ? unquoteGitPath(renamed) : quoted ? unquoteGitPath(quoted).slice(2) : plain.replace(/\t?\r?$/, "")) === path)) return true;
    const first = header.split(/\r?\n/, 1)[0];
    if (first === `diff --git a/${path} b/${path}`) return true;
    const quoted = first.match(/^diff --git ("(?:[^"\\]|\\.)*") ("(?:[^"\\]|\\.)*")$/);
    return !!quoted?.slice(1).some((name) => unquoteGitPath(name).slice(2) === path);
  }).join("");
}

type ChangeScope = "staged" | "unstaged" | "untracked";
interface SelectedFile { scope: ChangeScope; path: string }

export interface GitPanelProps {
  gitStatus: GitStatusSummary | null;
  thread?: Thread | null;
  diff?: GitDiff | null;
  gitHosts?: readonly GitHostCatalogEntry[];
  customGitHosts?: readonly CustomGitHostConfig[];
  loading?: boolean;
  actions: readonly ProjectAction[];
  runningActionId: string | null;
  onRefresh: () => ActionResult;
  onStage: (path: string) => ActionResult;
  onUnstage: (path: string) => ActionResult;
  onCommit: (message: string) => ActionResult;
  onCreateWorktree: (branch: string) => ActionResult;
  onOpenWorktreeThread: (worktree: GitWorktree) => ActionResult;
  onRunProjectAction: (id: string) => ActionResult;
  onOpenLinkReview: () => void;
  onUnlinkReview: () => ActionResult;
  onLoadFileDiff?: (path: string, scope: ChangeScope) => string | Promise<string>;
  renderGitHostIcon?: RenderGitHostIcon;
}

const sections = [
  ["staged", "Klar til commit"], ["unstaged", "Ikke klargjort"], ["untracked", "Usporede filer"],
] as const;

export function GitPanel({
  gitStatus, thread, diff, loading, gitHosts, customGitHosts, onRefresh, onStage, onUnstage, onCommit,
  onCreateWorktree, onOpenWorktreeThread, onRunProjectAction, actions, runningActionId,
  onOpenLinkReview, onUnlinkReview, onLoadFileDiff, renderGitHostIcon,
}: GitPanelProps) {
  const [selected, setSelected] = useState<SelectedFile | null>(null);
  const [message, setMessage] = useState("");
  const [branch, setBranch] = useState("");
  const [showWorktreeForm, setShowWorktreeForm] = useState(false);
  const [pending, setPending] = useState<string | null>(null);
  const [error, setError] = useState("");
  const id = useId();
  const detected = gitStatus?.gitHost;
  const review = thread?.linkedReview;
  const reviewHost = review ? describeReview(review, gitHosts, customGitHosts) : null;
  const busy = pending !== null || !!loading;
  const hasChanges = gitStatus && sections.some(([scope]) => gitStatus[scope].length > 0);

  async function run(key: string, action: () => ActionResult, onSuccess?: () => void) {
    setPending(key);
    setError("");
    try { await action(); onSuccess?.(); }
    catch (failure) { setError(actionError(failure)); }
    finally { setPending(null); }
  }

  function commit(event: FormEvent) {
    event.preventDefault();
    const text = message.trim();
    if (text && gitStatus?.staged.length) void run("commit", () => onCommit(text), () => setMessage(""));
  }

  function createWorktree(event: FormEvent) {
    event.preventDefault();
    const name = branch.trim();
    if (!name) return;
    void run("worktree", () => onCreateWorktree(name), () => { setBranch(""); setShowWorktreeForm(false); });
  }

  return (
    <aside aria-label="Git-panel" className="flex h-full min-w-0 flex-col overflow-y-auto border-l border-border bg-surface">
      <header className="sticky top-0 z-10 grid gap-2 border-b border-border bg-surface px-3 py-3">
        <div className="flex flex-wrap items-center gap-2">
          <GitBranch size={16} aria-hidden="true" className="shrink-0 text-muted" />
          <h2 className="min-w-0 flex-1 break-words text-sm font-semibold">{gitStatus?.branch ?? (gitStatus?.isRepo ? "Frakoblet HEAD" : "Git")}</h2>
          {gitStatus?.isRepo && (gitStatus.ahead > 0 || gitStatus.behind > 0) && (
            <span className="inline-flex items-center gap-1.5 rounded-full bg-raised px-2 py-0.5 text-xs text-muted"
              aria-label={`${gitStatus.ahead} foran, ${gitStatus.behind} bak`}>
              <ArrowUp size={12} aria-hidden="true" />{gitStatus.ahead}
              <ArrowDown size={12} aria-hidden="true" />{gitStatus.behind}
            </span>
          )}
          <button type="button" className={buttonClass} disabled={busy} aria-label="Oppdater Git-status" title="Oppdater Git-status"
            onClick={() => void run("refresh", onRefresh)}><RefreshCw size={15} aria-hidden="true" /></button>
        </div>
        {detected && (
          <ExternalGitLink url={detected.remoteWebUrl} className={`${buttonClass} justify-self-start max-w-full shrink px-1 py-0 text-xs`}>
            <BrandBadge name={detected.hostName}>{renderGitHostIcon?.(detected.icon, 16)}</BrandBadge>
            <span className="min-w-0 break-words">{detected.hostName} · {detected.repo}</span><ExternalLink size={12} aria-hidden="true" className="shrink-0" />
          </ExternalGitLink>
        )}
      </header>
      <div className="grid gap-4 p-3">
        {error && <p role="alert" className={errorClass}>{error}</p>}
        {actions.length > 0 && (
          <section aria-labelledby={`${id}-actions`} className="grid gap-2">
            <h3 id={`${id}-actions`} className="text-sm font-semibold">Prosjekthandlinger</h3>
            <ul className={`${cardClass} divide-y divide-border`}>
              {actions.map((action) => (
                <li key={action.id}>
                  <button type="button" className="flex w-full min-w-0 items-center gap-2 rounded-md px-2.5 py-2 text-left hover:bg-raised disabled:opacity-60"
                    disabled={busy || runningActionId !== null} title={action.command}
                    onClick={() => void run(`action/${action.id}`, () => onRunProjectAction(action.id))}>
                    <Play size={14} aria-hidden="true" className="shrink-0 text-accent" />
                    <span className="min-w-0">
                      <span className="block truncate text-sm font-medium">{runningActionId === action.id ? `${action.name} kjører…` : action.name}</span>
                      <code className="block truncate text-xs text-muted">{action.command}</code>
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          </section>
        )}
        {thread && (
          <section aria-label="Tilknyttet gjennomgang" className={`${cardClass} grid gap-2 p-2.5`}>
            {review && reviewHost ? (
              <>
                <div className="flex min-w-0 items-center gap-2">
                  <BrandBadge name={reviewHost.hostName}>{renderGitHostIcon?.(reviewHost.icon, 17)}</BrandBadge>
                  <div className="min-w-0">
                    <h3 className="break-words text-sm font-semibold">{reviewHost.reviewLabel} #{review.number}</h3>
                    <p className={`${detailClass} break-words`}>{review.repo}</p>
                  </div>
                </div>
                <div className="flex flex-wrap gap-1">
                  <ExternalGitLink url={review.url} className={outlineButtonClass}>
                    Åpne på {reviewHost.hostName} <ExternalLink size={13} aria-hidden="true" />
                  </ExternalGitLink>
                  <button type="button" className={buttonClass} disabled={busy}
                    onClick={() => void run("unlink", onUnlinkReview)}>
                    <Unlink size={13} aria-hidden="true" /> Fjern {reviewHost.reviewShortLabel}-tilknytning
                  </button>
                </div>
              </>
            ) : (
              <button type="button" className={`${buttonClass} justify-self-start`} onClick={onOpenLinkReview}>
                <Link2 size={14} aria-hidden="true" /> Knytt til PR/MR…
              </button>
            )}
          </section>
        )}
        {gitStatus?.compareUrl && (
          <ExternalGitLink url={gitStatus.compareUrl} className={`${outlineButtonClass} justify-self-start`}>
            Åpne sammenligning <ExternalLink size={13} aria-hidden="true" />
          </ExternalGitLink>
        )}
        {!gitStatus && <p className="text-sm text-muted" role="status">{loading ? "Laster Git-status…" : "Git-status er ikke tilgjengelig."}</p>}
        {gitStatus && !gitStatus.isRepo && <p className="text-sm text-muted">Arbeidsområdet har ikke et Git-repo.</p>}
        {gitStatus?.isRepo && (
          <>
            {hasChanges ? <section aria-labelledby={`${id}-changes`} className="grid gap-2">
              <h3 id={`${id}-changes`} className="text-sm font-semibold">Endringer</h3>
              {sections.filter(([scope]) => gitStatus[scope].length > 0).map(([scope, label]) => (
                <div key={scope} className={`${cardClass} overflow-hidden`}>
                  <h4 className="flex items-center justify-between bg-raised px-2.5 py-1.5 text-xs font-medium">
                    {label} <span className="text-muted">{gitStatus[scope].length}</span>
                  </h4>
                  <ul className="divide-y divide-border">
                    {gitStatus[scope].map((path, index) => {
                      const expanded = selected?.scope === scope && selected.path === path;
                      const diffId = `${id}-${scope}-${index}`;
                      return (
                        <li key={path}>
                          <div className="flex min-w-0 items-center gap-1 px-1">
                            <button type="button" aria-expanded={expanded} aria-controls={expanded ? diffId : undefined}
                              className={`${buttonClass} min-w-0 shrink flex-1 justify-start px-1 text-left font-mono text-xs`}
                              onClick={() => setSelected(expanded ? null : { scope, path })}>
                              <ChevronRight size={13} aria-hidden="true" className={`shrink-0 ${expanded ? "rotate-90" : ""}`} />
                              <span className="min-w-0 break-all">{path}</span>
                            </button>
                            <button type="button" className={`${buttonClass} px-1.5`} disabled={busy}
                              aria-label={scope === "staged" ? `Ta ${path} ut av commit` : `Klargjør ${path} til commit`}
                              title={scope === "staged" ? "Ta ut av commit" : "Klargjør til commit"}
                              onClick={() => void run("index", () => scope === "staged" ? onUnstage(path) : onStage(path))}>
                              {scope === "staged" ? <Minus size={14} aria-hidden="true" /> : <Plus size={14} aria-hidden="true" />}
                            </button>
                          </div>
                          {expanded && <FileDiff key={`${thread?.id}-${scope}-${path}`} id={diffId} path={path} scope={scope}
                            patch={scope === "untracked" ? "" : diffForPath(diff?.[scope] ?? "", path)}
                            onLoad={onLoadFileDiff} />}
                        </li>
                      );
                    })}
                  </ul>
                </div>
              ))}
            </section> : <p className={`${cardClass} flex items-center gap-2 px-2.5 py-3 text-sm text-muted`}>
              <Check size={15} className="shrink-0 text-accent" aria-hidden="true" /> Arbeidsmappen er ren
            </p>}
            {hasChanges && <form onSubmit={commit} className="grid gap-2 border-t border-border pt-3">
              <label className="grid gap-1.5 text-sm font-medium">Commit-melding
                <textarea className={`${inputClass} resize-y`} value={message} rows={2} disabled={busy}
                  placeholder="Beskriv endringen" onChange={(event) => setMessage(event.target.value)} />
              </label>
              <button className={`${primaryButtonClass} justify-self-end`} type="submit"
                disabled={busy || !message.trim() || !gitStatus.staged.length}>
                <GitCommitHorizontal size={15} aria-hidden="true" /> {pending === "commit" ? "Committer…" : "Commit"}
              </button>
            </form>}
            <section aria-labelledby={`${id}-worktrees`} className="grid gap-2 border-t border-border pt-3">
              <div className="flex flex-wrap items-center justify-between gap-1">
                <h3 id={`${id}-worktrees`} className="text-sm font-semibold">Arbeidstrær</h3>
                <button type="button" className={outlineButtonClass} aria-expanded={showWorktreeForm}
                  aria-controls={showWorktreeForm ? `${id}-worktree-form` : undefined}
                  onClick={() => setShowWorktreeForm(!showWorktreeForm)}>
                  <Plus size={14} aria-hidden="true" /> Nytt arbeidstre
                </button>
              </div>
              {showWorktreeForm && (
                <form id={`${id}-worktree-form`} onSubmit={createWorktree} className={`${cardClass} grid gap-2 p-2.5`}>
                  <label className="grid gap-1 text-xs font-medium">Gren
                    <input required className={inputClass} value={branch} disabled={busy} placeholder="f.eks. feat/min-oppgave"
                      onChange={(event) => setBranch(event.target.value)} />
                  </label>
                  <button type="submit" className={`${primaryButtonClass} justify-self-end`} disabled={busy || !branch.trim()}>
                    {pending === "worktree" ? "Oppretter…" : "Opprett"}
                  </button>
                </form>
              )}
              {gitStatus.worktrees.length > 0 ? (
                <ul className={`${cardClass} divide-y divide-border`}>
                  {gitStatus.worktrees.map((worktree) => (
                    <li key={worktree.path} className="flex items-center gap-2 px-2.5 py-2">
                      <div className="min-w-0 flex-1">
                        <p className="truncate text-sm font-medium" title={worktree.branch ?? undefined}>{worktree.branch ?? worktree.head?.slice(0, 8) ?? "Frakoblet HEAD"}</p>
                        <p className="truncate font-mono text-xs text-muted" title={worktree.path}>{worktree.path}</p>
                      </div>
                      <button type="button" className={buttonClass} disabled={busy}
                        aria-label={`Ny tråd i ${worktree.branch ?? worktree.path}`}
                        onClick={() => void run("worktree-thread", () => onOpenWorktreeThread(worktree))}>
                        <Plus size={14} aria-hidden="true" /> Ny tråd
                      </button>
                    </li>
                  ))}
                </ul>
              ) : <p className={detailClass}>Ingen aktive arbeidstrær.</p>}
            </section>
          </>
        )}
      </div>
    </aside>
  );
}

function ExternalGitLink({ url, className, children }: { url: string; className: string; children: ReactNode }) {
  const destination = URL.canParse(url) ? new URL(url) : null;
  if (!destination || !["https:", "http:"].includes(destination.protocol) || destination.username || destination.password) return null;
  return <a href={destination.href} target="_blank" rel="noopener noreferrer" className={className}>{children}</a>;
}

function FileDiff({ id, patch, path, scope, onLoad }: {
  id: string; patch: string; path: string; scope: ChangeScope; onLoad: GitPanelProps["onLoadFileDiff"];
}) {
  const [loaded, setLoaded] = useState<string | null>(null);
  const [error, setError] = useState("");
  useEffect(() => {
    if (patch || !onLoad) return;
    let current = true;
    setLoaded(null);
    setError("");
    Promise.resolve().then(() => onLoad(path, scope)).then((result) => {
      if (current) setLoaded(result);
    }, (failure: unknown) => {
      if (current) setError(actionError(failure));
    });
    return () => { current = false; };
  }, [patch, path, scope, onLoad]);

  const lines = parseUnifiedDiffLines(patch || loaded || "");
  const tones: Partial<Record<DiffLineKind, string>> = {
    addition: "bg-emerald-500/15 [color:light-dark(#166534,#86efac)]",
    deletion: "bg-red-500/15 [color:light-dark(#991b1b,#fca5a5)]",
    hunk: "bg-raised text-accent",
    metadata: "text-muted",
  };
  return (
    <div id={id} className="border-t border-border">
      {error && !patch ? <p role="alert" className={errorClass}>{error}</p> : lines.length > 0 ? (
        <pre className="max-h-72 overflow-auto bg-background py-1 font-mono text-xs" aria-label={`Diff for ${path}`}>
          <code>{lines.map((line, index) => (
            <Fragment key={index}><span className={`inline-block min-w-full px-2 ${tones[line.kind] ?? ""}`}>{line.text || " "}</span>{"\n"}</Fragment>
          ))}</code>
        </pre>
      ) : <p className="px-2.5 py-2 text-xs text-muted">{onLoad && loaded === null ? "Laster diff…" : "Ingen tekstdiff tilgjengelig."}</p>}
    </div>
  );
}

export default GitPanel;
