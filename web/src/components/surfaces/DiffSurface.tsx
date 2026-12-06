import { memo, useEffect, useId, useMemo, useRef, useState, type ReactNode } from "react";
import {
  Check, ChevronRight, ChevronsDownUp, ChevronsUpDown, Columns2, FileCode, FlaskConical, Info, ListTree, Minus, Plus, RefreshCw,
  Rows3, TriangleAlert, Undo2, WrapText,
} from "lucide-react";
import type { GitDiff, TurnCheckpoint } from "../../../../shared/protocol.ts";
import { parsePatch, splitRows, STATUS_LABELS, totals, untrackedFile, isTestPath, type DiffFile, type DiffRow } from "../../lib/diff.ts";
import { highlight, normalizeLanguage } from "../../lib/highlight.ts";
import { useAppStore } from "../../state/store.tsx";
import { FileTypeIcon } from "../FileTypeIcon.tsx";
import { actionError } from "../SettingsPrimitives.tsx";
import { isDiffFileOpen, resolveDiffSettings } from "../settings/diffs-settings-model.ts";

type Scope = "working" | "staged" | `checkpoint:${string}`;
type Entry = DiffFile & { untracked?: boolean };

const ROW_LIMIT = 1500;
/** Clicks on a destructive confirm that arrive sooner than this after it appeared are ignored (double-click guard). */
export const CONFIRM_ARM_MS = 400;

/** Whether a confirm armed at `armedAt` may act at `now`. */
export function confirmArmed(armedAt: number, now: number) {
  return now - armedAt >= CONFIRM_ARM_MS;
}

/**
 * A separate inline confirm strip for destructive actions. It is rendered away from the trigger (never in its place),
 * focuses «Avbryt» when it opens and ignores confirm clicks for CONFIRM_ARM_MS, so a double-click on the trigger can
 * never confirm. Escape cancels.
 */
export function ConfirmStrip({ label, children, confirmLabel = "Bekreft", busy = false, onConfirm, onCancel }: {
  label: string; children: ReactNode; confirmLabel?: string; busy?: boolean; onConfirm: () => void; onCancel: () => void;
}) {
  const cancel = useRef<HTMLButtonElement>(null);
  const armedAt = useRef(Number.POSITIVE_INFINITY);
  const messageId = useId();
  useEffect(() => {
    armedAt.current = performance.now();
    cancel.current?.focus({ preventScroll: true });
  }, []);
  return <div className="t3-confirm my-2" role="group" aria-label={label} aria-describedby={messageId}
    onKeyDown={(event) => { if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); onCancel(); } }}>
    <div id={messageId} className="flex items-start gap-2 text-[0.78125rem]">
      <TriangleAlert size={14} aria-hidden="true" className="mt-0.5 shrink-0 text-danger" />
      <div className="grid gap-1">{children}</div>
    </div>
    <div className="flex flex-wrap justify-end gap-2">
      <button ref={cancel} type="button" className="t3-chip-button" onClick={onCancel}>Avbryt</button>
      <button type="button" className="t3-chip-button t3-danger" disabled={busy}
        onClick={() => { if (confirmArmed(armedAt.current, performance.now())) onConfirm(); }}>{confirmLabel}</button>
    </div>
  </div>;
}

/** What a discard of `file` loses, phrased for the confirm strip. */
export function discardConsequences(file: { path: string; status: string; untracked?: boolean }, staged: boolean): string[] {
  if (file.untracked) return [`Den usporede filen «${file.path}» slettes permanent fra disken.`];
  const lines = [file.status === "added"
    ? `Den nye filen «${file.path}» fjernes fra arbeidskopien.`
    : `Endringene i «${file.path}» tilbakestilles til siste commit.`];
  if (staged) lines.push("Klargjorte endringer i filen forkastes også.");
  lines.push("Dette kan ikke angres.");
  return lines;
}

export function DiffStatPill({ additions, deletions }: { additions: number; deletions: number }) {
  return <span className="t3-stat-pill" aria-label={`${additions} lagt til, ${deletions} fjernet`}>
    <span className="text-success">+{additions}</span><span className="text-danger">−{deletions}</span>
  </span>;
}

function languageFor(path: string) {
  const extension = /\.([A-Za-z0-9]+)$/.exec(path)?.[1] ?? "";
  return normalizeLanguage(extension);
}

const Code = memo(function Code({ text, lang }: { text: string; lang: string }) {
  if (!text) return <>{" "}</>;
  const tokens = lang && text.length < 2000 ? highlight(text, lang) : [{ text }];
  return <>{tokens.map((token, index) => token.kind ? <span key={index} className={`tok-${token.kind}`}>{token.text}</span> : token.text)}</>;
});

function UnifiedRows({ rows, lang }: { rows: readonly DiffRow[]; lang: string }) {
  return <div className="t3-diff-grid" role="table">
    {rows.map((row, index) => row.kind === "hunk" || row.kind === "note"
      ? <div key={index} className="t3-diff-row" data-kind={row.kind} role="row"><span className="t3-diff-hunk" role="cell">{row.text}</span></div>
      : <div key={index} className="t3-diff-row" data-kind={row.kind} role="row">
        <span className="t3-diff-num" aria-hidden="true">{row.old ?? ""}</span>
        <span className="t3-diff-num" aria-hidden="true">{row.next ?? ""}</span>
        <span className="t3-diff-sign" aria-hidden="true">{row.kind === "addition" ? "+" : row.kind === "deletion" ? "−" : ""}</span>
        <code className="t3-diff-code" role="cell"><Code text={row.text} lang={lang} /></code>
      </div>)}
  </div>;
}

function SplitRows({ rows, lang }: { rows: readonly DiffRow[]; lang: string }) {
  const pairs = useMemo(() => splitRows(rows), [rows]);
  return <div className="t3-diff-grid t3-diff-sbs" role="table">
    {pairs.map((pair, index) => pair.hunk
      ? <div key={index} className="t3-diff-row" data-kind={pair.hunk.kind} role="row"><span className="t3-diff-hunk" role="cell">{pair.hunk.text}</span></div>
      : <div key={index} className="t3-diff-row t3-diff-pair" role="row">
        <span className="t3-diff-num" aria-hidden="true" data-kind={pair.left?.kind ?? "empty"}>{pair.left?.old ?? ""}</span>
        <code className="t3-diff-code" data-kind={pair.left?.kind ?? "empty"} role="cell">{pair.left ? <Code text={pair.left.text} lang={lang} /> : " "}</code>
        <span className="t3-diff-num" aria-hidden="true" data-kind={pair.right?.kind ?? "empty"}>{pair.right?.next ?? ""}</span>
        <code className="t3-diff-code" data-kind={pair.right?.kind ?? "empty"} role="cell">{pair.right ? <Code text={pair.right.text} lang={lang} /> : " "}</code>
      </div>)}
  </div>;
}

function FileBody({ file, split, projectId, threadId }: { file: Entry; split: boolean; projectId: string; threadId?: string }) {
  const { client } = useAppStore();
  const [loaded, setLoaded] = useState<Entry | null>(null);
  const [showAll, setShowAll] = useState(false);
  const [error, setError] = useState("");
  const { path, untracked } = file;
  useEffect(() => {
    if (!untracked) return;
    const controller = new AbortController();
    void client.readWorkspaceFile(projectId, path, threadId, controller.signal).then((document) => {
      if (controller.signal.aborted) return;
      if (document.kind !== "text" || document.text === undefined) {
        setLoaded({ path, status: "binary", additions: 0, deletions: 0, rows: [{ kind: "note", text: "Binærfil – kan ikke vises som tekst." }], untracked: true });
      } else setLoaded({ ...untrackedFile(path, document.text), untracked: true });
    }).catch((failure) => { if (!controller.signal.aborted) setError(actionError(failure)); });
    return () => controller.abort();
  }, [client, path, untracked, projectId, threadId]);
  const shown = loaded ?? file;
  const conflict = file.unmerged ? <p className="t3-diff-empty flex items-center gap-1.5" role="note" style={{ color: "var(--warning)" }}>
    <TriangleAlert size={13} aria-hidden="true" /> Uløste flettekonflikter. Løs dem i editoren og klargjør filen.
  </p> : null;
  if (error) return <p role="alert" className="t3-diff-empty text-danger">{error}</p>;
  if (file.untracked && !loaded) return <p className="t3-diff-empty" role="status">Laster filen…</p>;
  if (!shown.rows.length) return conflict ?? <p className="t3-diff-empty">{shown.status === "renamed" ? "Filen er omdøpt uten innholdsendringer." : "Ingen tekstendringer."}</p>;
  const rows = showAll ? shown.rows : shown.rows.slice(0, ROW_LIMIT);
  const lang = languageFor(file.path);
  return <>
    {conflict}
    {split ? <SplitRows rows={rows} lang={lang} /> : <UnifiedRows rows={rows} lang={lang} />}
    {rows.length < shown.rows.length && <button type="button" className="t3-diff-more" onClick={() => setShowAll(true)}>
      Vis {shown.rows.length - rows.length} linjer til
    </button>}
  </>;
}

/** The T3 diff surface: scope switcher, layout toggles, an optional file list and collapsible per-file diffs. */
export function DiffSurface({ projectId, threadId, notify }: { projectId: string; threadId?: string; notify: (message: string) => void }) {
  const { client, gitStatus, settings, updateSettings, refreshGit, reportError } = useAppStore();
  const [scope, setScope] = useState<Scope>("working");
  const [diff, setDiff] = useState<GitDiff | null>(null);
  const [checkpoints, setCheckpoints] = useState<TurnCheckpoint[]>([]);
  const [historical, setHistorical] = useState<{ id: string; patch: string } | null>(null);
  // «Standard filtilstand i diff»: collapsed starts every file folded; files the user opens stay open.
  const diffSettings = resolveDiffSettings(settings);
  const ignoreWhitespace = diffSettings.diffIgnoreWhitespace;
  const [fileOverrides, setFileOverrides] = useState<ReadonlyMap<string, boolean>>(() => new Map());
  const isOpen = (path: string) => isDiffFileOpen(path, diffSettings.diffDefaultFileState, fileOverrides);
  const [showTree, setShowTree] = useState(false);
  const [pending, setPending] = useState<string | null>(null);
  const [confirmDiscard, setConfirmDiscard] = useState<string | null>(null);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  const list = useRef<HTMLDivElement>(null);
  const id = useId();
  const split = settings.diffLayout === "split";
  const wrap = !!settings.diffWordWrap;
  const hideTests = !!settings.diffHideTestFiles;
  const live = scope === "working" || scope === "staged";
  const checkpointId = scope.startsWith("checkpoint:") ? scope.slice("checkpoint:".length) : null;

  useEffect(() => {
    if (!live) return;
    const controller = new AbortController();
    setLoading(true);
    void client.getGitDiff(projectId, threadId, controller.signal, { ignoreWhitespace }).then((value) => { if (!controller.signal.aborted) setDiff(value); })
      .catch((failure) => { if (!controller.signal.aborted) setError(actionError(failure)); })
      .finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [client, projectId, threadId, gitStatus, live, ignoreWhitespace]);

  useEffect(() => {
    if (!threadId) { setCheckpoints([]); return; }
    let active = true;
    void client.listCheckpoints(threadId).then((value) => { if (active) setCheckpoints(value.filter((entry) => entry.completedAt)); }).catch(() => {});
    return () => { active = false; };
  }, [client, threadId, gitStatus]);

  useEffect(() => {
    if (!checkpointId || !threadId) return;
    let active = true;
    setLoading(true);
    void client.getCheckpointDiff(threadId, checkpointId).then((value) => { if (active) setHistorical({ id: checkpointId, patch: value.diff }); })
      .catch((failure) => { if (active) setError(actionError(failure)); })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [client, threadId, checkpointId]);

  const files = useMemo<Entry[]>(() => {
    let entries: Entry[];
    if (scope === "staged") entries = parsePatch(diff?.staged ?? "");
    else if (scope === "working") {
      const parsed: Entry[] = parsePatch(diff?.unstaged ?? "");
      const known = new Set(parsed.map((file) => file.path));
      entries = [...parsed, ...(gitStatus?.untracked ?? []).filter((path) => !known.has(path))
        .map((path): Entry => ({ path, status: "added", additions: 0, deletions: 0, rows: [], untracked: true }))];
    } else entries = historical?.id === checkpointId ? parsePatch(historical.patch) : [];
    return hideTests ? entries.filter((file) => !isTestPath(file.path)) : entries;
  }, [scope, diff, gitStatus?.untracked, historical, checkpointId, hideTests]);
  const allCount = useMemo(() => {
    if (scope === "staged") return parsePatch(diff?.staged ?? "").length;
    if (scope === "working") {
      const parsed = parsePatch(diff?.unstaged ?? "");
      const known = new Set(parsed.map((file) => file.path));
      return parsed.length + (gitStatus?.untracked ?? []).filter((path) => !known.has(path)).length;
    }
    return files.length;
  }, [scope, diff, gitStatus?.untracked, files.length]);
  const hiddenTests = hideTests ? Math.max(0, allCount - files.length) : 0;
  const truncated = live && !!diff?.truncated?.[scope === "staged" ? "staged" : "unstaged"];
  const stagedPaths = useMemo(() => new Set(gitStatus?.staged ?? []), [gitStatus?.staged]);
  const fileCount = (count: number) => `${count} ${count === 1 ? "fil" : "filer"}`;
  // With test files hidden, bulk actions name exactly how many visible files they touch.
  const bulkTarget = hiddenTests ? files.length === 1 ? "1 synlig fil" : `${files.length} synlige filer` : null;
  const sum = totals(files);
  const anyCollapsed = files.some((file) => !isOpen(file.path));
  const stagedCount = gitStatus?.staged.length ?? 0;
  const workingCount = new Set([...(gitStatus?.unstaged ?? []), ...(gitStatus?.untracked ?? [])]).size;

  async function run(key: string, action: () => Promise<unknown>, message?: string) {
    setPending(key);
    setError("");
    try {
      await action();
      refreshGit();
      if (message) notify(message);
    } catch (failure) { setError(actionError(failure)); }
    finally { setPending(null); }
  }

  function focusDiscardTrigger(path: string) {
    requestAnimationFrame(() => {
      const trigger = list.current?.querySelector<HTMLButtonElement>(`[data-discard-trigger="${CSS.escape(path)}"]`);
      (trigger?.isConnected ? trigger : list.current?.closest("section")?.querySelector<HTMLElement>("select"))?.focus({ preventScroll: true });
    });
  }

  function toggle(path: string) {
    setFileOverrides((current) => new Map(current).set(path, !isOpen(path)));
  }

  function reveal(path: string) {
    setFileOverrides((current) => new Map(current).set(path, true));
    requestAnimationFrame(() => list.current?.querySelector(`[data-diff-path="${CSS.escape(path)}"]`)?.scrollIntoView({ block: "start", behavior: "smooth" }));
  }

  if (gitStatus && !gitStatus.isRepo) return <div className="t3-surface-empty">Arbeidsområdet har ikke et Git-repo.</div>;

  return (
    <section className="t3-diff-surface" aria-label="Endringer" data-wrap={wrap || undefined}>
      <header className="t3-surface-toolbar">
        <label className="t3-scope-select">
          <span className="sr-only">Diff-kilde</span>
          <select value={scope} onChange={(event) => { setScope(event.target.value as Scope); setError(""); }}>
            <option value="working">Arbeidskopi · {workingCount}</option>
            <option value="staged">Klargjorte endringer · {stagedCount}</option>
            {checkpoints.length > 0 && <optgroup label="Tur-sjekkpunkter">
              {checkpoints.slice().reverse().map((checkpoint, index) => <option key={checkpoint.id} value={`checkpoint:${checkpoint.id}`}>
                Tur {checkpoints.length - index} · {new Date(checkpoint.completedAt ?? checkpoint.createdAt).toLocaleTimeString("nb-NO", { hour: "2-digit", minute: "2-digit" })} · {checkpoint.changedFiles.length} filer
              </option>)}
            </optgroup>}
          </select>
          <ChevronRight size={12} aria-hidden="true" className="rotate-90" />
        </label>
        <DiffStatPill {...sum} />
        <span className="flex-1" />
        <div role="group" aria-label="Diff-visning" className="t3-segmented">
          <button type="button" aria-pressed={!split} title="Samlet" aria-label="Samlet" onClick={() => void updateSettings({ diffLayout: "stacked" }).catch(reportError)}>
            <Rows3 size={14} aria-hidden="true" /><span className="t3-seg-label">Samlet</span>
          </button>
          <button type="button" aria-pressed={split} title="Side om side" aria-label="Side om side" onClick={() => void updateSettings({ diffLayout: "split" }).catch(reportError)}>
            <Columns2 size={14} aria-hidden="true" /><span className="t3-seg-label">Side om side</span>
          </button>
        </div>
        <button type="button" className="t3-tool" aria-pressed={wrap} title="Linjebryting" aria-label="Linjebryting"
          onClick={() => void updateSettings({ diffWordWrap: !wrap }).catch(reportError)}><WrapText size={14} aria-hidden="true" /></button>
        <button type="button" className="t3-tool" aria-pressed={hideTests} title={hideTests ? "Vis testfiler" : "Skjul testfiler"} aria-label="Skjul testfiler"
          onClick={() => void updateSettings({ diffHideTestFiles: !hideTests }).catch(reportError)}><FlaskConical size={14} aria-hidden="true" /></button>
        <button type="button" className="t3-tool" aria-pressed={showTree} title={showTree ? "Skjul filtre" : "Vis filtre"} aria-label="Vis filtre"
          onClick={() => setShowTree(!showTree)}><ListTree size={14} aria-hidden="true" /></button>
        <button type="button" className="t3-tool" title={anyCollapsed ? "Utvid alle filer" : "Skjul alle filer"} aria-label={anyCollapsed ? "Utvid alle filer" : "Skjul alle filer"}
          onClick={() => setFileOverrides(new Map(files.map((file) => [file.path, anyCollapsed])))}>
          {anyCollapsed ? <ChevronsUpDown size={14} aria-hidden="true" /> : <ChevronsDownUp size={14} aria-hidden="true" />}
        </button>
        <button type="button" className="t3-tool" title="Oppdater" aria-label="Oppdater" disabled={loading} onClick={refreshGit}>
          <RefreshCw size={14} aria-hidden="true" className={loading ? "motion-safe:animate-spin" : ""} />
        </button>
      </header>
      {live && files.length > 0 && <div className="t3-diff-bulk">
        {scope === "working" ? <button type="button" className="t3-chip-button" disabled={!!pending}
          onClick={() => void run("stage-all", () => client.stageFiles(projectId, files.map((file) => file.path), "stage", threadId),
            bulkTarget ? `Klargjorde ${bulkTarget} · ${hiddenTests} skjulte testfiler er ikke med` : "Alle endringer er klargjort")}>
          <Plus size={13} aria-hidden="true" /> {bulkTarget ? `Klargjør ${bulkTarget}` : "Klargjør alle"}
        </button> : <button type="button" className="t3-chip-button" disabled={!!pending}
          onClick={() => void run("unstage-all", () => client.stageFiles(projectId, files.map((file) => file.path), "unstage", threadId),
            bulkTarget ? `Tok ${bulkTarget} ut av commit · ${hiddenTests} skjulte testfiler er uendret` : "Alle filer er tatt ut av commit")}>
          <Minus size={13} aria-hidden="true" /> {bulkTarget ? `Ta ut ${bulkTarget}` : "Ta ut alle"}
        </button>}
        <span className="text-[0.75rem] text-muted">{fileCount(files.length)}{hiddenTests ? ` · ${hiddenTests} testfiler skjult` : ""}</span>
      </div>}
      {truncated && <p role="status" className="mx-3 mt-2 flex items-center gap-1.5 text-[0.75rem] text-muted">
        <Info size={13} aria-hidden="true" className="shrink-0" /> Diffen er stor, så bare den første delen vises. Åpne filene i editoren for å se resten.
      </p>}
      {error && <p role="alert" className="t3-surface-error">{error}</p>}
      <div className="t3-diff-layout" data-tree={showTree || undefined}>
        {showTree && files.length > 0 && <nav aria-label="Endrede filer" className="t3-diff-tree">
          <ul>{files.map((file) => <li key={file.path}>
            <button type="button" title={file.path} onClick={() => reveal(file.path)}>
              <FileTypeIcon name={file.path} size={13} fallback={<FileCode size={13} aria-hidden="true" />} />
              <span className="truncate">{file.path.split("/").at(-1)}</span>
              {!file.untracked && <span className="ml-auto shrink-0 text-[0.6875rem] tabular-nums"><span className="text-success">+{file.additions}</span> <span className="text-danger">−{file.deletions}</span></span>}
            </button>
          </li>)}</ul>
        </nav>}
        <div ref={list} className="t3-diff-files">
          {!files.length && <div className="t3-surface-empty">
            {loading ? "Laster endringer…" : <><Check size={16} aria-hidden="true" /> {scope === "staged" ? "Ingen klargjorte endringer." : live ? "Arbeidskopien er ren." : "Ingen endringer i denne turen."}</>}
          </div>}
          {files.map((file, index) => {
            const open = isOpen(file.path);
            const bodyId = `${id}-${index}`;
            const busy = pending !== null;
            return <article key={file.path} className="t3-diff-file-card" data-diff-path={file.path}>
              <header className="t3-diff-file-head">
                <button type="button" className="t3-diff-file-toggle" aria-expanded={open} aria-controls={bodyId} onClick={() => toggle(file.path)}>
                  <ChevronRight size={13} aria-hidden="true" className={open ? "rotate-90" : ""} />
                  <FileTypeIcon name={file.path} size={14} fallback={<FileCode size={14} aria-hidden="true" />} />
                  <span className="t3-diff-path" title={file.oldPath ? `${file.oldPath} → ${file.path}` : file.path}>
                    {file.path.includes("/") && <span className="t3-diff-dir">{file.path.slice(0, file.path.lastIndexOf("/") + 1)}</span>}
                    {file.path.split("/").at(-1)}
                  </span>
                </button>
                <span className="t3-status-pill" data-status={file.untracked ? "untracked" : file.status}>{file.untracked ? "Usporet" : STATUS_LABELS[file.status]}</span>
                {file.unmerged && <span className="t3-status-pill" data-status="unmerged" title="Uløst flettekonflikt"
                  style={{ color: "var(--warning)", background: "color-mix(in srgb, var(--warning) 12%, transparent)" }}>Konflikt</span>}
                {!file.untracked && <DiffStatPill additions={file.additions} deletions={file.deletions} />}
                {live && <span className="t3-diff-file-actions">
                  {scope === "working" ? <>
                    <button type="button" className="t3-tool" disabled={busy} title="Klargjør til commit" aria-label={`Klargjør ${file.path}`}
                      onClick={() => void run(`stage/${file.path}`, () => client.stageFiles(projectId, [file.path], "stage", threadId))}><Plus size={14} aria-hidden="true" /></button>
                    <button type="button" className="t3-tool" disabled={busy} title="Forkast endringer" aria-label={`Forkast endringene i ${file.path}`}
                      data-discard-trigger={file.path} aria-expanded={confirmDiscard === file.path}
                      onClick={() => setConfirmDiscard(confirmDiscard === file.path ? null : file.path)}><Undo2 size={14} aria-hidden="true" /></button>
                  </> : <button type="button" className="t3-tool" disabled={busy} title="Ta ut av commit" aria-label={`Ta ${file.path} ut av commit`}
                    onClick={() => void run(`unstage/${file.path}`, () => client.stageFiles(projectId, [file.path], "unstage", threadId))}><Minus size={14} aria-hidden="true" /></button>}
                </span>}
              </header>
              {confirmDiscard === file.path && scope === "working" && <div className="px-3">
                <ConfirmStrip label={`Forkast endringene i ${file.path}`} confirmLabel="Forkast" busy={busy}
                  onCancel={() => { setConfirmDiscard(null); focusDiscardTrigger(file.path); }}
                  onConfirm={() => {
                    setConfirmDiscard(null);
                    focusDiscardTrigger(file.path);
                    void run(`discard/${file.path}`, () => client.discardGitChanges(projectId, { paths: [file.path], untracked: !!file.untracked }, threadId), `Forkastet endringene i ${file.path}`);
                  }}>
                  {discardConsequences(file, stagedPaths.has(file.path)).map((line) => <p key={line}>{line}</p>)}
                </ConfirmStrip>
              </div>}
              {open && <div id={bodyId} className="t3-diff-file-body"><FileBody file={file} split={split} projectId={projectId} threadId={threadId} /></div>}
            </article>;
          })}
        </div>
      </div>
    </section>
  );
}
