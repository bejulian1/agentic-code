import { useEffect, useId, useMemo, useRef, useState } from "react";
import type { FormEvent, KeyboardEvent as ReactKeyboardEvent, ReactNode } from "react";
import { ArrowDown, ArrowUp, Check, ChevronRight, Copy, ExternalLink, FileCode, FileDiff as FileDiffIcon, FolderGit2, FolderOpen, GitBranch, GitCommitHorizontal, GitPullRequest, LayoutGrid, LayoutPanelTop, Link2, Minus, Monitor, Play, Plus, RefreshCw, SquarePen, SquareTerminal, Unlink, type LucideIcon } from "lucide-react";
import type { CustomGitHostConfig, GitHostCatalogEntry } from "../../../shared/git-hosts.ts";
import type { GitDiff, GitStatusSummary, GitWorktree, ProjectAction, Thread } from "../../../shared/protocol.ts";
import { EDITOR_OPTIONS, editorLink, editorShellCommand, openInEditorLabel, type EditorId } from "../lib/settings-compat.ts";
import { useAppStore } from "../state/store.tsx";
import { EditorBrandIcon } from "./BrandIcons.tsx";
import { FileTypeIcon } from "./FileTypeIcon.tsx";
import { describeReview } from "./LinkReviewModal.tsx";
import {
  BrandBadge, actionError, buttonClass, cardClass, detailClass, errorClass, inputClass,
  outlineButtonClass, primaryButtonClass,
} from "./SettingsPrimitives.tsx";
import type { ActionResult, RenderGitHostIcon } from "./SettingsPrimitives.tsx";

if (import.meta.env) void import("../styles/t3-panels.css");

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

function indexDiff(patch: string) {
  const indexed = new Map<string, string>();
  for (const part of patch.split(/(?=^diff --git )/m)) {
    const header = part.split(/^@@+ /m, 1)[0];
    const paths = new Set<string>();
    const fileHeaders = header.matchAll(/^(?:--- a\/|\+\+\+ b\/)(.+)$|^(?:--- |\+\+\+ )("(?:a|b)\/.*")$|^(?:rename (?:from|to)|copy (?:from|to)) (.+)$/gm);
    for (const [, plain, quoted, renamed] of fileHeaders) {
      paths.add(renamed ? unquoteGitPath(renamed) : quoted ? unquoteGitPath(quoted).slice(2) : plain.replace(/\t?\r?$/, ""));
    }
    const first = header.split(/\r?\n/, 1)[0];
    const samePath = /^diff --git a\/(.*) b\/\1$/.exec(first);
    if (samePath) paths.add(samePath[1]);
    const quoted = first.match(/^diff --git ("(?:[^"\\]|\\.)*") ("(?:[^"\\]|\\.)*")$/);
    if (quoted) for (const name of quoted.slice(1)) paths.add(unquoteGitPath(name).slice(2));
    for (const path of paths) indexed.set(path, (indexed.get(path) ?? "") + part);
  }
  return indexed;
}

export function diffForPath(patch: string, path: string): string {
  return indexDiff(patch).get(path) ?? "";
}

/** Raw Git bookkeeping (diff --git, index, mode and file header lines) that the file row already shows. */
const gitMetadataLine = /^(?:diff --|index |(?:old|new|deleted file|new file) mode |similarity index |dissimilarity index |rename (?:from|to) |copy (?:from|to) |--- |\+\+\+ )/;

/** Diff lines for display: hunks and code only, without the raw Git headers. */
export function visibleDiffLines(patch: string) {
  return numberedDiff(patch).filter((line) => line.kind !== "metadata" || !gitMetadataLine.test(line.text));
}

export function diffStats(patch: string) {
  let additions = 0;
  let deletions = 0;
  for (const { kind } of parseUnifiedDiffLines(patch)) {
    if (kind === "addition") additions++;
    if (kind === "deletion") deletions++;
  }
  return { additions, deletions };
}

export function numberedDiff(patch: string) {
  let oldLine = 0;
  let newLine = 0;
  return parseUnifiedDiffLines(patch).map((line) => {
    if (line.kind === "hunk") {
      const hunk = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(line.text);
      oldLine = Number(hunk?.[1] ?? 0);
      newLine = Number(hunk?.[2] ?? 0);
    }
    return {
      ...line,
      old: line.kind === "deletion" || line.kind === "context" ? oldLine++ || undefined : undefined,
      next: line.kind === "addition" || line.kind === "context" ? newLine++ || undefined : undefined,
    };
  });
}

const gitViews = [
  ["surfaces", "Åpne en flate", LayoutGrid], ["workspace", "Arbeidsområde", LayoutPanelTop], ["diff", "Diff", FileDiffIcon],
] as const;

export type GitPanelView = typeof gitViews[number][0];
export type GitSurfaceId = "workspace" | "diff" | "commit" | "worktrees" | "scripts" | "review";

export interface GitSurface {
  id: GitSurfaceId;
  label: string;
  /** Single-letter shortcut while the launcher is shown. */
  shortcut: string;
  Icon: LucideIcon;
  disabled: boolean;
  /** Why the surface is unavailable, or what it opens. */
  hint: string;
}

/** The surfaces the panel can open, muted when the active project or thread cannot use them. */
export function gitSurfaces({ isRepo, hasThread, actionCount, linkedReview }: {
  isRepo: boolean; hasThread: boolean; actionCount: number; linkedReview: boolean;
}): GitSurface[] {
  const noRepo = "Arbeidsområdet har ikke et Git-repo.";
  return [
    { id: "workspace", label: "Arbeidsområde", shortcut: "W", Icon: LayoutPanelTop, disabled: false, hint: "Mappe, editor og prosjekthandlinger" },
    { id: "diff", label: "Diff", shortcut: "D", Icon: FileDiffIcon, disabled: !isRepo, hint: isRepo ? "Endrede filer linje for linje" : noRepo },
    { id: "commit", label: "Endringer & commit", shortcut: "C", Icon: GitCommitHorizontal, disabled: !isRepo,
      hint: isRepo ? "Skriv commit-melding og push" : noRepo },
    { id: "worktrees", label: "Arbeidstrær", shortcut: "T", Icon: FolderGit2, disabled: !isRepo, hint: isRepo ? "Grener i egne mapper" : noRepo },
    { id: "scripts", label: "Prosjektskript", shortcut: "S", Icon: SquareTerminal, disabled: actionCount === 0,
      hint: actionCount ? `${actionCount} ${actionCount === 1 ? "handling" : "handlinger"}` : "Ingen prosjekthandlinger er satt opp." },
    { id: "review", label: "Knytt til PR/MR", shortcut: "P", Icon: GitPullRequest, disabled: !isRepo || !hasThread,
      hint: !isRepo ? noRepo : !hasThread ? "Åpne en tråd først." : linkedReview ? "Vis den tilknyttede gjennomgangen" : "Lim inn en lenke til en PR eller MR" },
  ];
}

/** «Åpne en flate»: a calm, centred list of surfaces with single-letter keycaps. */
export function SurfaceLauncher({ surfaces, onOpen }: { surfaces: readonly GitSurface[]; onOpen: (id: GitSurfaceId) => void }) {
  const titleId = useId();
  return (
    <section className="t3-surface-launcher" aria-labelledby={titleId}>
      <h3 id={titleId} className="t3-surface-title">Åpne en flate</h3>
      <ul className="t3-surface-list">
        {surfaces.map(({ id, label, shortcut, Icon, disabled, hint }) => (
          <li key={id}>
            <button type="button" className="t3-surface-item" data-surface={id} disabled={disabled} title={hint}
              aria-keyshortcuts={shortcut} aria-describedby={disabled ? `${titleId}-${id}` : undefined} onClick={() => onOpen(id)}>
              <Icon size={16} strokeWidth={1.75} aria-hidden="true" />
              <span className="t3-surface-label">{label}</span>
              <kbd aria-hidden="true">{shortcut}</kbd>
            </button>
            {disabled && <span id={`${titleId}-${id}`} className="sr-only">{hint}</span>}
          </li>
        ))}
      </ul>
    </section>
  );
}

type ChangeScope = "staged" | "unstaged" | "untracked";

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
  /** The view to show; a new `at` switches an open panel to it. */
  viewRequest?: { view: GitPanelView; at: number };
}

const sections = [
  ["staged", "Klar til commit"], ["unstaged", "Ikke klargjort"], ["untracked", "Usporede filer"],
] as const;

export function GitPanel({
  gitStatus, thread, diff, loading, gitHosts, customGitHosts, onRefresh, onStage, onUnstage, onCommit,
  onCreateWorktree, onOpenWorktreeThread, onRunProjectAction, actions, runningActionId,
  onOpenLinkReview, onUnlinkReview, onLoadFileDiff, renderGitHostIcon, viewRequest,
}: GitPanelProps) {
  const { project, preferences, settings } = useAppStore();
  const editor = preferences.defaultEditor;
  const editorName = EDITOR_OPTIONS.find(([id]) => id === editor)?.[1] ?? "VS Code";
  const [expandedFiles, setExpandedFiles] = useState<Set<string>>(() => new Set());
  const [view, setView] = useState<GitPanelView>(viewRequest?.view ?? (gitStatus?.isRepo === false ? "workspace" : "diff"));
  const [commitOpen, setCommitOpen] = useState(false);
  const [focusTarget, setFocusTarget] = useState<string | null>(null);
  const panel = useRef<HTMLElement>(null);
  const [copyStatus, setCopyStatus] = useState("");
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
  const visibleChanges = gitStatus && sections.map(([scope, label]) => ({
    scope, label, paths: settings.diffHideTestFiles ? gitStatus[scope].filter(path => !isTestFile(path)) : gitStatus[scope],
  }));
  const changedFiles = new Set(visibleChanges?.flatMap(({ paths }) => paths)).size;
  const testFilesHidden = changedFiles === 0 && !!gitStatus && sections.some(([scope]) => gitStatus[scope].length);
  const activePath = thread?.worktreePath || project?.path;
  const staged = diff?.staged ?? "";
  const unstaged = diff?.unstaged ?? "";
  const diffs = useMemo(() => ({
    staged: indexDiff(staged),
    unstaged: indexDiff(unstaged),
    totals: diffStats(`${staged}\n${unstaged}`),
  }), [staged, unstaged]);
  const configuredPush = actions.find(({ command }) => command.trim() === "git push");
  const surfaces = gitSurfaces({ isRepo: !!gitStatus?.isRepo, hasThread: !!thread, actionCount: actions.length, linkedReview: !!review });

  useEffect(() => {
    if (viewRequest) setView(viewRequest.view);
  }, [viewRequest?.at]);

  useEffect(() => {
    if (!focusTarget) return;
    const target = panel.current?.querySelector<HTMLElement>(`[data-surface-target="${focusTarget}"]`);
    target?.scrollIntoView({ block: "nearest" });
    (target?.matches("button, summary, a") ? target : target?.querySelector<HTMLElement>("button:not(:disabled), summary, a") ?? target)?.focus();
    setFocusTarget(null);
  }, [focusTarget, view]);

  function openSurface(id: GitSurfaceId) {
    const surface = surfaces.find((item) => item.id === id);
    if (!surface || surface.disabled) return;
    if (id === "diff") { setView("diff"); return; }
    if (id === "review" && !review) { onOpenLinkReview(); return; }
    setView("workspace");
    if (id === "commit") setCommitOpen(true);
    setFocusTarget(id);
  }

  // While the launcher shows, W/D/C/T/S/P open a surface unless the user is typing somewhere.
  useEffect(() => {
    if (view !== "surfaces") return;
    function onKey(event: KeyboardEvent) {
      if (event.defaultPrevented || event.repeat || event.altKey || event.ctrlKey || event.metaKey || event.isComposing) return;
      const target = event.target instanceof HTMLElement ? event.target : null;
      if (target && target !== document.body && !panel.current?.contains(target)) return;
      if (target?.closest("input, textarea, select, [contenteditable='true']") || document.querySelector("dialog[open], [aria-modal='true']")) return;
      const surface = surfaces.find(({ shortcut }) => shortcut.toLowerCase() === event.key.toLowerCase());
      if (!surface || surface.disabled) return;
      event.preventDefault();
      openSurface(surface.id);
    }
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  });

  function onLauncherArrows(event: ReactKeyboardEvent<HTMLElement>) {
    if (view !== "surfaces" || (event.key !== "ArrowDown" && event.key !== "ArrowUp")) return;
    const items = [...event.currentTarget.querySelectorAll<HTMLButtonElement>(".t3-surface-item:not(:disabled)")];
    if (!items.length) return;
    event.preventDefault();
    const at = items.indexOf(document.activeElement as HTMLButtonElement);
    items[(at + (event.key === "ArrowDown" ? 1 : -1) + items.length) % items.length]?.focus();
  }

  function toggleFile(key: string) {
    setExpandedFiles((previous) => {
      const next = new Set(previous);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  }

  async function copy(value: string, message: string) {
    try {
      await navigator.clipboard.writeText(value);
      setCopyStatus(message);
    } catch { setError("Kunne ikke kopiere til utklippstavlen."); }
  }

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
    <aside ref={panel} aria-label="Git-panel" className="t3-git-panel" data-view={view} onKeyDown={onLauncherArrows}>
      <header className="t3-git-header">
        <div className="t3-panel-actions">
          {diff && view === "diff" && <DiffStats {...diffs.totals} />}
          <button type="button" className="t3-icon-button" disabled={busy} aria-label="Oppdater Git-status" title="Oppdater Git-status"
            onClick={() => void run("refresh", onRefresh)}><RefreshCw size={15} aria-hidden="true" /></button>
        </div>
        <div className="t3-view-toggles" role="group" aria-label="Git-visning">
          {gitViews.map(([key, label, Icon]) => (
            <button key={key} type="button" className="t3-icon-button" aria-pressed={view === key} aria-label={label} title={label}
              onClick={() => setView(key)}><Icon size={15} aria-hidden="true" /></button>
          ))}
        </div>
      </header>
      <div className="t3-git-body">
        {error && <p role="alert" className={errorClass}>{error}</p>}
        {copyStatus && <p className="t3-muted" role="status">{copyStatus}</p>}
        {view === "surfaces" && <SurfaceLauncher surfaces={surfaces} onOpen={openSurface} />}
        {view === "diff" && (
          <>
            {!gitStatus && <p className="t3-empty" role="status">{loading ? "Laster Git-status…" : "Git-status er ikke tilgjengelig."}</p>}
            {gitStatus && !gitStatus.isRepo && <p className="t3-empty">Arbeidsområdet har ikke et Git-repo.</p>}
            {gitStatus?.isRepo && changedFiles === 0 && <p className="t3-empty t3-panel-actions">
              <Check size={15} aria-hidden="true" /> {testFilesHidden ? "Bare skjulte testfiler er endret" : "Arbeidsmappen er ren"}
            </p>}
            {gitStatus?.isRepo && changedFiles > 0 && (
              <section className="t3-settings-stack" aria-labelledby={`${id}-changes`}>
                <h3 id={`${id}-changes`}>{changedFiles} {changedFiles === 1 ? "endret fil" : "endrede filer"}</h3>
                {visibleChanges?.filter(({ paths }) => paths.length > 0).map(({ scope, label, paths }) => (
                  <div key={scope} className="t3-diff-group">
                    <h4>{label} <span>{paths.length}</span></h4>
                    <ul>
                      {paths.map((path, index) => {
                        const key = `${scope}/${path}`;
                        const expanded = expandedFiles.has(key);
                        const diffId = `${id}-${scope}-${index}`;
                        const patch = scope === "untracked" ? "" : diffs[scope].get(path) ?? "";
                        return (
                          <li key={path}>
                            <div className="t3-diff-file">
                              <button type="button" aria-expanded={expanded} aria-controls={expanded ? diffId : undefined}
                                className="t3-diff-toggle" onClick={() => toggleFile(key)}>
                                <ChevronRight size={14} aria-hidden="true" />
                                <FileTypeIcon name={path} size={15} fallback={<FileCode size={15} aria-hidden="true" />} />
                                <span title={path}>{path}</span>
                                {patch && <DiffStats {...diffStats(patch)} />}
                              </button>
                              <button type="button" className="t3-icon-button" disabled={busy}
                                aria-label={scope === "staged" ? `Ta ${path} ut av commit` : `Klargjør ${path} til commit`}
                                title={scope === "staged" ? "Ta ut av commit" : "Klargjør til commit"}
                                onClick={() => void run("index", () => scope === "staged" ? onUnstage(path) : onStage(path))}>
                                {scope === "staged" ? <Minus size={14} aria-hidden="true" /> : <Plus size={14} aria-hidden="true" />}
                              </button>
                            </div>
                            {expanded && <FileDiff key={`${thread?.id}-${scope}-${path}`} id={diffId} path={path} scope={scope}
                              patch={patch} onLoad={onLoadFileDiff} split={settings.diffLayout === "split"} wrap={settings.diffWordWrap} />}
                          </li>
                        );
                      })}
                    </ul>
                  </div>
                ))}
              </section>
            )}
          </>
        )}

        {view === "workspace" && <div className="t3-workspace-card">
          <section aria-label="Miljø" data-surface-target="workspace">
            <div className="t3-workspace-row">
              <Monitor size={15} aria-hidden="true" />
              <span className="t3-workspace-row-label t3-muted" title={activePath}>{project?.name ?? "Prosjektmappe"}</span>
              {activePath && <button type="button" className="t3-icon-button" aria-label="Kopier mappesti" title="Kopier mappesti"
                onClick={() => void copy(activePath, "Mappestien er kopiert.")}><Copy size={14} aria-hidden="true" /></button>}
            </div>
            {activePath && <details className="t3-workspace-disclosure">
              <summary><EditorBrandIcon editor={editor} size={15} /> {openInEditorLabel(editor)}</summary>
              <div className="t3-panel-actions">
                {!(typeof window !== "undefined" && window.agenticDesktopBridge) && editorUrl(activePath, editor) &&
                  <a href={editorUrl(activePath, editor)} className={outlineButtonClass}>{openInEditorLabel(editor)}</a>}
                <button type="button" className={outlineButtonClass}
                  onClick={() => void copy(editorCommand(activePath, editor), editor === "terminal"
                    ? "Kommandoen for å åpne mappen er kopiert." : "Editorkommandoen er kopiert.")}>
                  {editor === "terminal" ? "Kopier cd-kommando" : `Kopier ${editorName}-kommando`}
                </button>
              </div>
              <p className="t3-muted t3-workspace-path" title={activePath}>{activePath}</p>
            </details>}
            {actions.length > 0 && (
              <ul className="t3-workspace-action-list" aria-label="Prosjekthandlinger" data-surface-target="scripts">
                {actions.map((action) => (
                  <li key={action.id}>
                    <button type="button" className="t3-workspace-files" disabled={busy || runningActionId !== null}
                      title={action.command} onClick={() => void run(`action/${action.id}`, () => onRunProjectAction(action.id))}>
                      <Play size={14} aria-hidden="true" />
                      <span>{runningActionId === action.id ? `${action.name} kjører…` : action.name}</span>
                      {action.shortcut && <kbd>{action.shortcut}</kbd>}
                    </button>
                  </li>
                ))}
              </ul>
            )}
            {detected && <ExternalGitLink url={detected.remoteWebUrl} className="t3-remote-link">
              <BrandBadge name={detected.hostName}>{renderGitHostIcon?.(detected.icon, 16)}</BrandBadge>
              <span>{detected.hostName} · {detected.repo}</span><ExternalLink size={13} aria-hidden="true" />
            </ExternalGitLink>}
          </section>

          {gitStatus?.isRepo && (
            <section aria-label="Gren og endringer">
              <div className="t3-workspace-row">
                <GitBranch size={15} aria-hidden="true" />
                <span className="t3-workspace-row-label t3-number" title={gitStatus.branch ?? undefined}>{gitStatus.branch ?? "Frakoblet HEAD"}</span>
                {(gitStatus.ahead > 0 || gitStatus.behind > 0) && <span className="t3-panel-actions t3-muted t3-number"
                  aria-label={`${gitStatus.ahead} foran, ${gitStatus.behind} bak`}>
                  <ArrowUp size={12} aria-hidden="true" />{gitStatus.ahead}<ArrowDown size={12} aria-hidden="true" />{gitStatus.behind}
                </span>}
              </div>
              {review && reviewHost ? (
                <div className="t3-workspace-review" data-surface-target="review">
                  <div className="t3-workspace-row">
                    <GitPullRequest size={15} aria-hidden="true" className="t3-review-icon" />
                    <ExternalGitLink url={review.url} className="t3-workspace-row-label t3-remote-link">
                      <span>{reviewHost.reviewShortLabel} {reviewHost.reviewShortLabel === "MR" ? "!" : "#"}{review.number} · Åpne på {reviewHost.hostName}</span>
                      <ExternalLink size={13} aria-hidden="true" />
                    </ExternalGitLink>
                  </div>
                  <button type="button" className={`${buttonClass} t3-workspace-inline-action`} disabled={busy}
                    onClick={() => void run("unlink", onUnlinkReview)}>
                    <Unlink size={13} aria-hidden="true" /> Fjern tilknytning
                  </button>
                </div>
              ) : thread && (
                <button type="button" className="t3-workspace-files" onClick={onOpenLinkReview}>
                  <Link2 size={15} aria-hidden="true" /> <span>Knytt til PR/MR…</span>
                </button>
              )}
              {gitStatus.compareUrl && <ExternalGitLink url={gitStatus.compareUrl} className="t3-remote-link">
                <GitPullRequest size={15} aria-hidden="true" /><span>Åpne sammenligning</span><ExternalLink size={13} aria-hidden="true" />
              </ExternalGitLink>}
              <button type="button" className="t3-workspace-files" onClick={() => setView("diff")}>
                <FileCode size={15} aria-hidden="true" />
                <span><strong>Endringer</strong> <span className="t3-muted">{changedFiles} {changedFiles === 1 ? "fil" : "filer"}</span></span>
                {diff && <DiffStats {...diffs.totals} />}
                <ChevronRight size={14} aria-hidden="true" />
              </button>
              <details className="t3-workspace-disclosure" data-surface-target="commit" open={commitOpen}
                onToggle={(event) => setCommitOpen(event.currentTarget.open)}>
                <summary><GitCommitHorizontal size={15} aria-hidden="true" /> Commit og push</summary>
                <form onSubmit={commit} className="t3-workspace-commit">
                  <label className="t3-field">Commit-melding
                    <textarea className={inputClass} value={message} rows={2} disabled={busy || !gitStatus.staged.length}
                      placeholder="Beskriv endringen" onChange={(event) => setMessage(event.target.value)} />
                  </label>
                  {gitStatus.staged.length === 0 && <p className="t3-muted">Klargjør minst én fil i Diff.</p>}
                  <div className="t3-panel-actions">
                    <button className={primaryButtonClass} type="submit" disabled={busy || !message.trim() || !gitStatus.staged.length}>
                      {pending === "commit" ? "Committer…" : "Commit"}
                    </button>
                    {configuredPush ? (
                      <button type="button" className={outlineButtonClass} disabled={busy || runningActionId !== null}
                        onClick={() => void run("push", () => onRunProjectAction(configuredPush.id))}>Push</button>
                    ) : <button type="button" className={outlineButtonClass}
                      onClick={() => void copy("git push", "Push-kommandoen er kopiert.")}>Kopier push-kommando</button>}
                  </div>
                </form>
              </details>
            </section>
          )}

          {gitStatus?.isRepo && (
            <section aria-labelledby={`${id}-worktrees`} data-surface-target="worktrees">
              <div className="t3-section-heading">
                <h3 id={`${id}-worktrees`} className="t3-workspace-caption">Arbeidstrær · {gitStatus.worktrees.length}</h3>
                <button type="button" className="t3-icon-button" aria-expanded={showWorktreeForm}
                  aria-controls={showWorktreeForm ? `${id}-worktree-form` : undefined} aria-label="Nytt arbeidstre" title="Nytt arbeidstre"
                  onClick={() => setShowWorktreeForm(!showWorktreeForm)}><Plus size={14} aria-hidden="true" /></button>
              </div>
              <ul className="t3-workspace-action-list">
                {gitStatus.worktrees.map((worktree) => {
                  const name = worktree.branch ?? worktree.head?.slice(0, 8) ?? "Frakoblet HEAD";
                  return (
                    <li key={worktree.path} className="t3-workspace-row" data-current={worktree.path === activePath || undefined}>
                      <FolderGit2 size={15} aria-hidden="true" />
                      <span className="t3-workspace-row-label t3-number" title={worktree.path}>{name}</span>
                      <button type="button" className="t3-icon-button" disabled={busy} aria-label={`Ny tråd i arbeidstreet ${name}`}
                        title="Ny tråd i arbeidstreet" onClick={() => void run("worktree-thread", () => onOpenWorktreeThread(worktree))}>
                        <SquarePen size={14} aria-hidden="true" />
                      </button>
                    </li>
                  );
                })}
              </ul>
              {showWorktreeForm && (
                <form id={`${id}-worktree-form`} onSubmit={createWorktree} className={`${cardClass} grid gap-2 p-2.5`}>
                  <label className="t3-field">Ny gren
                    <input required className={inputClass} value={branch} disabled={busy} placeholder="f.eks. feat/min-oppgave"
                      onChange={(event) => setBranch(event.target.value)} />
                  </label>
                  <button type="submit" className={primaryButtonClass} disabled={busy || !branch.trim()}>
                    {pending === "worktree" ? "Oppretter…" : "Opprett"}
                  </button>
                </form>
              )}
            </section>
          )}
        </div>}
      </div>
    </aside>
  );
}

/** Deep link for the chosen editor (VS Code by default). The terminal has no link. */
export function editorUrl(path: string, editor: EditorId = "vscode") {
  return editorLink(path, editor);
}

function editorCommand(path: string, editor: EditorId) {
  return editorShellCommand(path, editor);
}

function DiffStats({ additions, deletions }: ReturnType<typeof diffStats>) {
  return (
    <span className="t3-diff-stats" aria-label={`${additions} lagt til, ${deletions} fjernet`}>
      <span>+{additions}</span> <span>−{deletions}</span>
    </span>
  );
}

function ExternalGitLink({ url, className, children }: { url: string; className: string; children: ReactNode }) {
  const destination = URL.canParse(url) ? new URL(url) : null;
  if (!destination || !["https:", "http:"].includes(destination.protocol) || destination.username || destination.password) return null;
  return <a href={destination.href} target="_blank" rel="noopener noreferrer" className={className}>{children}</a>;
}

export function isTestFile(path: string) {
  return /(?:^|\/)(?:__tests__|tests?|specs?)(?:\/|$)|\.(?:test|spec)\.[^/]+$|(?:^|\/)test_[^/]+\.py$|_test\.(?:go|py)$/.test(path);
}

function splitLines(lines: ReturnType<typeof visibleDiffLines>) {
  const result: Array<{ before?: typeof lines[number]; after?: typeof lines[number]; full?: typeof lines[number] }> = [];
  for (let index = 0; index < lines.length;) {
    const line = lines[index];
    if (line.kind !== "deletion" && line.kind !== "addition") {
      result.push(line.kind === "context" ? { before: line, after: line } : { full: line });
      index++;
      continue;
    }
    const before: typeof lines = [];
    const after: typeof lines = [];
    while (lines[index]?.kind === "deletion" || lines[index]?.kind === "addition") {
      const edit = lines[index++];
      (edit.kind === "deletion" ? before : after).push(edit);
    }
    for (let row = 0; row < Math.max(before.length, after.length); row++) result.push({ before: before[row], after: after[row] });
  }
  return result;
}

function FileDiff({ id, patch, path, scope, onLoad, split, wrap }: {
  id: string; patch: string; path: string; scope: ChangeScope; onLoad: GitPanelProps["onLoadFileDiff"];
  split: boolean; wrap?: boolean;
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

  const lines = visibleDiffLines(patch || loaded || "");
  return (
    <div id={id} className="t3-diff-content" data-wrap={wrap || undefined}>
      {error && !patch ? <p role="alert" className={errorClass}>{error}</p> : lines.length > 0 ? (
        split ? <pre aria-label={`Diff side om side for ${path}`}><code className="t3-diff-split">
          {splitLines(lines).map(({ before, after, full }, index) => full
            ? <span className="t3-diff-split-hunk" key={index}>{full.text}</span>
            : <span className="t3-diff-split-pair" key={index}>
              <span className="t3-diff-split-cell" data-kind={before?.kind || "empty"}>
                <span aria-hidden="true">{before?.old}</span><span>{before?.text ?? " "}</span>
              </span>
              <span className="t3-diff-split-cell" data-kind={after?.kind || "empty"}>
                <span aria-hidden="true">{after?.next}</span><span>{after?.text ?? " "}</span>
              </span>
            </span>)}
        </code></pre> : <pre aria-label={`Diff for ${path}`}><code>{lines.map((line, index) => (
          <span key={index} className="t3-diff-line" data-kind={line.kind}>
            <span aria-hidden="true">{line.old}</span><span aria-hidden="true">{line.next}</span>
            <span>{line.text || " "}</span>
          </span>
        ))}</code></pre>
      ) : <p className={`${detailClass} px-2.5 py-2`}>{onLoad && loaded === null ? "Laster diff…" : "Ingen tekstdiff tilgjengelig."}</p>}
    </div>
  );
}

export default GitPanel;
