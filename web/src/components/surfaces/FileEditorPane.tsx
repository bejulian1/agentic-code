import { Fragment, useEffect, useId, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from "react";
import { Check, Eye, FileWarning, LoaderCircle, Pencil, RefreshCw, RotateCcw, Save, TriangleAlert } from "lucide-react";
import type { FileWriteRequest, FileWriteResult, WorkspaceFile } from "../../../../shared/protocol.ts";
import { highlight, languageLabel, normalizeLanguage } from "../../lib/highlight.ts";
import {
  applyIndent, countLines, detectLineEnding, isFileConflict, lineStartOffset, tokenLines,
} from "../../lib/file-editor.ts";
import { getFileDraft, restoreFileBaseline, setFileDraft } from "../../lib/dirty-files.ts";
import "./file-editor-pane.css";

export {
  applyIndent, countLines, detectLineEnding, isFileConflict, lineAtOffset, lineStartOffset, looksLikeFile, parseFileLineReference,
  tokenLines, type FileLineReference, type TextEdit,
} from "../../lib/file-editor.ts";

export type FileEditorMode = "preview" | "edit";
/** What the pane asks the parent to write; the parent adds `threadId` and calls `PUT /projects/:id/files/content`. */
export type FileSaveRequest = Omit<FileWriteRequest, "threadId">;

export interface FileEditorPaneProps {
  /** The file as loaded from `GET /projects/:id/files/content`. A new object (after a reload) replaces the base text. */
  file: WorkspaceFile;
  /** 1-based line to scroll to and mark, e.g. from a `file.ts:42` link in chat. */
  highlightLine?: number;
  highlightEndLine?: number;
  initialMode?: FileEditorMode;
  readOnly?: boolean;
  /** Writes the file. Rejects with a 409 `file_conflict` error when the file changed on disk since it was read. */
  onSave: (request: FileSaveRequest) => Promise<FileWriteResult>;
  /** Re-reads the file from disk. It may resolve with the new file or let the parent pass a new `file` prop. */
  onReload: () => Promise<WorkspaceFile | void> | void;
  onLineClick?: (line: number) => void;
  onDirtyChange?: (dirty: boolean) => void;
  /** The current draft on every edit (the Markdown preview renders it instead of the saved text). */
  onDraftChange?: (text: string) => void;
  /**
   * Key in the unsaved-edits registry (`lib/dirty-files.ts`). With it, a dirty draft outlives this component (a
   * thread switch, closing the panel) and comes back when the file is opened again.
   */
  draftKey?: string;
}

const PREVIEW_LINE_LIMIT = 4000;
const SAVED_FLASH_MS = 1600;

function editability(file: WorkspaceFile, readOnly: boolean) {
  if (file.kind !== "text" || file.text === undefined) return "Binærfiler og bilder kan ikke redigeres her.";
  if (file.truncated) return "Filen er for stor til å redigeres her. Bare starten vises.";
  if (readOnly) return "Filen er skrivebeskyttet.";
  return null;
}

/**
 * Preview and edit a workspace file. Edit mode is a plain monospace editor with a synced line gutter, two-space
 * Tab indentation, Mod+S to save and a dirty marker. Saves send the mtime and size that were read, so a file
 * changed on disk in the meantime is never overwritten silently: the pane offers to reload or overwrite.
 */
export function FileEditorPane({
  file, highlightLine, highlightEndLine, initialMode = "preview", readOnly = false, onSave, onReload, onLineClick, onDirtyChange,
  onDraftChange, draftKey,
}: FileEditorPaneProps) {
  const id = useId();
  const lineEnding = useMemo(() => detectLineEnding(file.text ?? ""), [file.text]);
  const loadedText = useMemo(() => (file.text ?? "").replace(/\r\n/g, "\n"), [file.text]);
  const blocked = editability(file, readOnly);
  // An unsaved draft from an earlier mount of this file comes back. If the file changed on disk meanwhile, the
  // draft keeps the version it was based on, so saving reports the conflict instead of overwriting the new file.
  const [restored] = useState(() => !blocked && draftKey ? getFileDraft(draftKey) : undefined);
  const [mode, setMode] = useState<FileEditorMode>(blocked ? "preview" : restored ? "edit" : initialMode);
  // The restored draft's original baseline stays, on every remount, so a save after an agent edited the file still
  // reports the conflict (see `restoreFileBaseline`).
  const [initial] = useState(() => restoreFileBaseline(restored, { text: loadedText, mtimeMs: file.mtimeMs, size: file.size }));
  const [base, setBase] = useState(initial.base);
  const [draft, setDraft] = useState(initial.draft);
  const [version, setVersion] = useState({ mtimeMs: initial.mtimeMs, size: initial.size });
  const [saving, setSaving] = useState(false);
  const [reloading, setReloading] = useState(false);
  const [conflict, setConflict] = useState(false);
  const [error, setError] = useState("");
  const [saved, setSaved] = useState(false);
  const [marked, setMarked] = useState<{ start: number; end: number } | null>(
    highlightLine ? { start: highlightLine, end: Math.max(highlightLine, highlightEndLine ?? highlightLine) } : null,
  );
  const editor = useRef<HTMLTextAreaElement>(null);
  const gutter = useRef<HTMLPreElement>(null);
  const preview = useRef<HTMLDivElement>(null);
  const tabReleased = useRef(false);
  const dirty = draft !== base;

  // A new file object (reload, or the parent re-read it) replaces the base. Unsaved edits survive a background
  // refresh of the same content, but an explicit reload always discards them.
  const discardOnLoad = useRef(false);
  const previousBase = useRef(initial.base);
  const draftRef = useRef(draft);
  draftRef.current = draft;
  const loadedFile = useRef({ file, readOnly });
  useEffect(() => {
    // The initial state above already reflects this file (and a restored draft); only later loads replace it.
    if (loadedFile.current.file === file && loadedFile.current.readOnly === readOnly) return;
    loadedFile.current = { file, readOnly };
    // A background refresh that brings different content while edits are unsaved keeps the old baseline, so the
    // next save reports the conflict instead of overwriting the newer file. An explicit reload replaces it.
    if (!discardOnLoad.current && draftRef.current !== previousBase.current && loadedText !== previousBase.current
      && !editability(file, readOnly)) return;
    setVersion({ mtimeMs: file.mtimeMs, size: file.size });
    setBase(loadedText);
    // Capture the refs now: the updater runs during the next render, after they are reset below.
    const discard = discardOnLoad.current;
    const previous = previousBase.current;
    setDraft((current) => discard || current === previous ? loadedText : current);
    previousBase.current = loadedText;
    discardOnLoad.current = false;
    setConflict(false);
    if (editability(file, readOnly)) setMode("preview");
  }, [file, loadedText, readOnly]);

  useEffect(() => { onDirtyChange?.(dirty); }, [dirty, onDirtyChange]);
  useEffect(() => { onDraftChange?.(draft); }, [draft, onDraftChange]);
  // Write-through to the registry; a clean draft (saved, reverted, reloaded) is forgotten. No cleanup on unmount:
  // that is exactly when the draft must survive.
  useEffect(() => {
    if (draftKey && !blocked) setFileDraft(draftKey, dirty ? { draft, base, mtimeMs: version.mtimeMs, size: version.size } : null);
  }, [draftKey, blocked, dirty, draft, base, version]);
  useEffect(() => {
    if (!saved) return;
    const timer = setTimeout(() => setSaved(false), SAVED_FLASH_MS);
    return () => clearTimeout(timer);
  }, [saved]);
  useEffect(() => {
    if (!highlightLine) return;
    setMarked({ start: highlightLine, end: Math.max(highlightLine, highlightEndLine ?? highlightLine) });
  }, [highlightLine, highlightEndLine]);

  // Bring the marked line into view in whichever mode is showing.
  useEffect(() => {
    if (!marked) return;
    if (mode === "preview") {
      preview.current?.querySelector<HTMLElement>(`[data-line="${marked.start}"]`)?.scrollIntoView({ block: "center" });
      return;
    }
    const field = editor.current;
    if (!field) return;
    const start = lineStartOffset(field.value, marked.start);
    const endOffset = lineStartOffset(field.value, marked.end + 1);
    const end = Math.max(start, field.value[endOffset - 1] === "\n" ? endOffset - 1 : endOffset);
    field.setSelectionRange(start, end);
    const lineHeight = parseFloat(getComputedStyle(field).lineHeight) || 19;
    field.scrollTop = Math.max(0, (marked.start - 1) * lineHeight - field.clientHeight / 3);
  }, [marked, mode]);

  const lines = useMemo(() => mode === "preview"
    ? tokenLines(highlight(draft, normalizeLanguage(file.language ?? ""))) : [], [mode, draft, file.language]);
  const lineCount = useMemo(() => countLines(draft), [draft]);
  const gutterText = useMemo(() => Array.from({ length: lineCount }, (_, index) => index + 1).join("\n"), [lineCount]);

  const save = async (overwrite = false) => {
    if (blocked || saving || (!dirty && !overwrite)) return;
    setSaving(true);
    setError("");
    const content = lineEnding === "\r\n" ? draft.replace(/\n/g, "\r\n") : draft;
    try {
      const result = await onSave({
        path: file.relativePath, content, ...(!overwrite && { expectedMtimeMs: version.mtimeMs, expectedSize: version.size }),
      });
      setVersion({ mtimeMs: result.mtimeMs, size: result.size });
      setBase(draft);
      previousBase.current = draft;
      setConflict(false);
      setSaved(true);
    } catch (failure) {
      if (isFileConflict(failure)) setConflict(true);
      else setError(failure instanceof Error && failure.message ? failure.message : "Kunne ikke lagre filen.");
    } finally {
      setSaving(false);
    }
  };

  const reload = async () => {
    setReloading(true);
    setError("");
    discardOnLoad.current = true;
    try {
      const next = await onReload();
      if (next) {
        const text = (next.text ?? "").replace(/\r\n/g, "\n");
        setVersion({ mtimeMs: next.mtimeMs, size: next.size });
        setBase(text);
        setDraft(text);
        previousBase.current = text;
        discardOnLoad.current = false;
      }
      setConflict(false);
    } catch (failure) {
      discardOnLoad.current = false;
      setError(failure instanceof Error && failure.message ? failure.message : "Kunne ikke laste inn filen på nytt.");
    } finally {
      setReloading(false);
    }
  };

  const revert = () => {
    setDraft(base);
    setError("");
    editor.current?.focus();
  };

  const paneKeys = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if ((event.metaKey || event.ctrlKey) && !event.altKey && !event.shiftKey && event.key.toLowerCase() === "s") {
      event.preventDefault();
      event.stopPropagation();
      void save();
    }
  };

  const editorKeys = (event: ReactKeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key === "Escape") {
      // Escape releases Tab so keyboard users can leave the editor; it never closes the panel from here.
      tabReleased.current = true;
      event.stopPropagation();
      return;
    }
    if (event.key !== "Tab" || event.ctrlKey || event.metaKey || event.altKey) {
      tabReleased.current = false;
      return;
    }
    if (tabReleased.current) { tabReleased.current = false; return; }
    event.preventDefault();
    const field = event.currentTarget;
    const edit = applyIndent(field.value, field.selectionStart, field.selectionEnd, event.shiftKey);
    if (edit.text === field.value) return;
    // Replace only the changed span through the editing pipeline, so the browser's undo stack keeps working.
    let prefix = 0;
    while (prefix < field.value.length && field.value[prefix] === edit.text[prefix]) prefix++;
    let suffix = 0;
    while (suffix < field.value.length - prefix && field.value[field.value.length - 1 - suffix] === edit.text[edit.text.length - 1 - suffix]) suffix++;
    field.setSelectionRange(prefix, field.value.length - suffix);
    const inserted = document.execCommand?.("insertText", false, edit.text.slice(prefix, edit.text.length - suffix));
    if (!inserted) setDraft(edit.text);
    requestAnimationFrame(() => field.setSelectionRange(edit.selectionStart, edit.selectionEnd));
  };

  const markLine = (line: number) => {
    setMarked({ start: line, end: line });
    onLineClick?.(line);
  };

  const language = file.language ? languageLabel(normalizeLanguage(file.language)) : null;
  return <div className="t3-fe" data-shortcut-scope="" onKeyDown={paneKeys} aria-busy={saving || reloading || undefined}>
    <div className="t3-fe-toolbar">
      <span className="t3-fe-path" title={file.relativePath}>
        {file.relativePath}
        {dirty && <span className="t3-fe-dirty" role="img" aria-label="Ulagrede endringer" title="Ulagrede endringer" />}
      </span>
      {language && <span className="t3-fe-lang">{language}</span>}
      {saved && <span className="t3-fe-saved" role="status"><Check size={12} aria-hidden="true" />Lagret</span>}
      <div className="t3-fe-modes" role="radiogroup" aria-label="Visning">
        <button type="button" role="radio" aria-checked={mode === "preview"} onClick={() => setMode("preview")}>
          <Eye size={12} aria-hidden="true" />Forhåndsvisning
        </button>
        <button type="button" role="radio" aria-checked={mode === "edit"} onClick={() => setMode("edit")} disabled={Boolean(blocked)}
          title={blocked ?? "Rediger filen"}>
          <Pencil size={12} aria-hidden="true" />Rediger
        </button>
      </div>
      {!blocked && <>
        <button type="button" className="t3-fe-btn" onClick={revert} disabled={!dirty || saving} title="Forkast ulagrede endringer">
          <RotateCcw size={12} aria-hidden="true" />Tilbakestill
        </button>
        <button type="button" className="t3-fe-btn" data-variant="primary" onClick={() => void save()} disabled={!dirty || saving}
          title="Lagre (Ctrl+S / ⌘S)">
          {saving ? <LoaderCircle size={12} aria-hidden="true" className="t3-fe-spin" /> : <Save size={12} aria-hidden="true" />}
          {saving ? "Lagrer…" : "Lagre"}
        </button>
      </>}
    </div>
    {conflict && <div className="t3-fe-banner" role="alert" data-tone="warning">
      <TriangleAlert size={14} aria-hidden="true" />
      <p><strong>Filen ble endret på disk etter at du åpnet den.</strong> Last inn den nye versjonen, eller overskriv den med dine endringer.</p>
      <div className="t3-fe-banner-actions">
        <button type="button" className="t3-fe-btn" onClick={() => void reload()} disabled={reloading || saving}>
          <RefreshCw size={12} aria-hidden="true" className={reloading ? "t3-fe-spin" : undefined} />Last inn på nytt
        </button>
        <button type="button" className="t3-fe-btn" data-variant="danger" onClick={() => void save(true)} disabled={reloading || saving}>
          Overskriv likevel
        </button>
      </div>
    </div>}
    {error && <div className="t3-fe-banner" role="alert" data-tone="danger"><FileWarning size={14} aria-hidden="true" /><p>{error}</p></div>}
    {blocked && file.kind !== "text" ? <p className="t3-fe-empty">{blocked}</p> : mode === "preview" ? <div ref={preview} className="t3-fe-preview"
      role="region" aria-label={`Kildekode for ${file.relativePath}`} tabIndex={0}>
      {lines.slice(0, PREVIEW_LINE_LIMIT).map((tokens, index) => {
        const line = index + 1;
        const highlighted = marked && line >= marked.start && line <= marked.end;
        return <div key={index} className="t3-fe-line" data-line={line} data-highlight={highlighted ? "" : undefined}>
          <button type="button" className="t3-fe-num" tabIndex={-1} onClick={() => markLine(line)} aria-label={`Linje ${line}`}>{line}</button>
          <code>{tokens.length ? tokens.map((token, at) => token.kind
            ? <span key={at} className={`tok-${token.kind}`}>{token.text}</span> : <Fragment key={at}>{token.text}</Fragment>) : " "}</code>
        </div>;
      })}
      {lines.length > PREVIEW_LINE_LIMIT && <p className="t3-fe-empty">Viser de første {PREVIEW_LINE_LIMIT} linjene. Bytt til Rediger for hele filen.</p>}
      {file.truncated && <p className="t3-fe-empty">{blocked}</p>}
    </div> : <div className="t3-fe-editor">
      <pre ref={gutter} className="t3-fe-gutter" aria-hidden="true">{gutterText}</pre>
      <textarea ref={editor} id={`${id}-editor`} className="t3-fe-textarea" value={draft} wrap="off" spellCheck={false}
        autoCapitalize="off" autoCorrect="off" autoComplete="off" aria-label={`Rediger ${file.relativePath}`}
        aria-describedby={`${id}-hint`} readOnly={saving}
        onChange={(event) => setDraft(event.target.value)} onKeyDown={editorKeys}
        onScroll={(event) => { if (gutter.current) gutter.current.scrollTop = event.currentTarget.scrollTop; }} />
      <span id={`${id}-hint`} className="sr-only">Tab rykker inn to mellomrom. Trykk Escape og deretter Tab for å gå ut av redigeringsfeltet.</span>
    </div>}
  </div>;
}
