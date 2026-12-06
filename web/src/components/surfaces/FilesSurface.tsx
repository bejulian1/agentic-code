import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type ReactNode } from "react";
import {
  ChevronRight, Code, Copy, Eye, File as FileIcon, FileWarning, Folder, FolderOpen, LoaderCircle, Paperclip, RefreshCw, Search, X,
} from "lucide-react";
import type { WorkspaceEntry, WorkspaceFile } from "../../../../shared/protocol.ts";
import type { Token } from "../../lib/highlight.ts";
import { editorLink, editorShellCommand, EDITOR_OPTIONS, type EditorId } from "../../lib/settings-compat.ts";
import { externalLinkClick } from "../../lib/external-link.ts";
import { useAppStore } from "../../state/store.tsx";
import { EditorBrandIcon } from "../BrandIcons.tsx";
import { FileTypeIcon } from "../FileTypeIcon.tsx";
import { Markdown } from "../RichMarkdown.tsx";
import { actionError } from "../SettingsPrimitives.tsx";
import { isUnsupportedEndpoint } from "../../lib/api.ts";
import { FileEditorPane, type FileSaveRequest } from "./FileEditorPane.tsx";

type Node = { entry: WorkspaceEntry; depth: number };

function sortEntries(entries: readonly WorkspaceEntry[]) {
  return [...entries].sort((a, b) => (a.kind === b.kind ? 0 : a.kind === "dir" ? -1 : 1) || a.name.localeCompare(b.name, "nb"));
}

/** Lazy, keyboard-navigable workspace tree with fuzzy file search. Opening a file adds or focuses its preview tab. */
export function FilesSurface({ projectId, threadId, onOpenFile }: { projectId: string; threadId?: string; onOpenFile: (path: string) => void }) {
  const { client } = useAppStore();
  const [children, setChildren] = useState<Record<string, WorkspaceEntry[] | "loading" | { error: string }>>({});
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set());
  const [focused, setFocused] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<WorkspaceEntry[] | null>(null);
  const [searching, setSearching] = useState(false);
  const tree = useRef<HTMLUListElement>(null);

  // Directory listings race when the user switches thread or refreshes: every request has its own controller
  // and a generation, so a late response from an earlier tree never lands in the current one.
  const generation = useRef(0);
  const requests = useRef(new Map<string, AbortController>());
  const cancelLoads = useCallback(() => {
    generation.current += 1;
    for (const controller of requests.current.values()) controller.abort();
    requests.current.clear();
  }, []);

  const load = useCallback((path: string) => {
    const started = generation.current;
    requests.current.get(path)?.abort();
    const controller = new AbortController();
    requests.current.set(path, controller);
    const current = () => !controller.signal.aborted && started === generation.current;
    setChildren((value) => ({ ...value, [path]: "loading" }));
    void client.listWorkspaceFiles(projectId, path, threadId, controller.signal).then((entries) => {
      if (current()) setChildren((value) => ({ ...value, [path]: sortEntries(entries) }));
    }).catch((failure) => { if (current()) setChildren((value) => ({ ...value, [path]: { error: actionError(failure) } })); })
      .finally(() => { if (requests.current.get(path) === controller) requests.current.delete(path); });
  }, [client, projectId, threadId]);

  useEffect(() => {
    cancelLoads();
    setChildren({});
    setExpanded(new Set());
    setQuery("");
    setResults(null);
    load("");
    return cancelLoads;
  }, [load, cancelLoads]);

  useEffect(() => {
    const term = query.trim();
    if (!term) { setResults(null); return; }
    const controller = new AbortController();
    setSearching(true);
    const timer = setTimeout(() => {
      void client.searchWorkspaceFiles(projectId, term, threadId, controller.signal).then((found) => {
        if (!controller.signal.aborted) setResults(found);
      }).catch(() => { if (!controller.signal.aborted) setResults([]); })
        .finally(() => { if (!controller.signal.aborted) setSearching(false); });
    }, 160);
    return () => { clearTimeout(timer); controller.abort(); };
  }, [client, projectId, threadId, query]);

  const visible = useMemo(() => {
    const nodes: Node[] = [];
    const walk = (path: string, depth: number) => {
      const list = children[path];
      if (!Array.isArray(list)) return;
      for (const entry of list) {
        nodes.push({ entry, depth });
        if (entry.kind === "dir" && expanded.has(entry.relativePath)) walk(entry.relativePath, depth + 1);
      }
    };
    walk("", 0);
    return nodes;
  }, [children, expanded]);

  function toggle(entry: WorkspaceEntry, open?: boolean) {
    const path = entry.relativePath;
    const next = open ?? !expanded.has(path);
    setExpanded((current) => {
      const copy = new Set(current);
      if (next) copy.add(path); else copy.delete(path);
      return copy;
    });
    if (next && children[path] === undefined) load(path);
  }

  function activate(entry: WorkspaceEntry) {
    if (entry.kind === "dir") toggle(entry);
    else onOpenFile(entry.relativePath);
  }

  function focusRow(path: string) {
    setFocused(path);
    requestAnimationFrame(() => tree.current?.querySelector<HTMLElement>(`[data-path="${CSS.escape(path)}"]`)?.focus());
  }

  function onTreeKey(event: ReactKeyboardEvent<HTMLUListElement>) {
    const index = visible.findIndex((node) => node.entry.relativePath === focused);
    const node = visible[index];
    const move = (to: number) => { event.preventDefault(); const target = visible[Math.max(0, Math.min(visible.length - 1, to))]; if (target) focusRow(target.entry.relativePath); };
    if (event.key === "ArrowDown") move(index + 1);
    else if (event.key === "ArrowUp") move(index - 1);
    else if (event.key === "Home") move(0);
    else if (event.key === "End") move(visible.length - 1);
    else if (event.key === "ArrowRight" && node?.entry.kind === "dir") {
      event.preventDefault();
      if (!expanded.has(node.entry.relativePath)) toggle(node.entry, true); else move(index + 1);
    } else if (event.key === "ArrowLeft" && node) {
      event.preventDefault();
      if (node.entry.kind === "dir" && expanded.has(node.entry.relativePath)) toggle(node.entry, false);
      else {
        const parent = node.entry.relativePath.split("/").slice(0, -1).join("/");
        if (parent) focusRow(parent);
      }
    } else if ((event.key === "Enter" || event.key === " ") && node) { event.preventDefault(); activate(node.entry); }
  }

  const root = children[""];
  return (
    <section className="t3-files-surface" aria-label="Filutforsker">
      <header className="t3-surface-toolbar">
        <label className="t3-search-field">
          <Search size={13} aria-hidden="true" />
          <input type="search" value={query} placeholder="Søk etter filer" aria-label="Søk etter filer" spellCheck={false}
            onChange={(event) => setQuery(event.target.value)}
            onKeyDown={(event) => {
              // Escape clears the search first; only an empty field lets Escape through to close the panel.
              if (event.key === "Escape" && query && !event.nativeEvent.isComposing) { event.preventDefault(); event.stopPropagation(); setQuery(""); }
            }} />
          {searching && <LoaderCircle size={13} aria-label="Søker" className="motion-safe:animate-spin" />}
          {query && !searching && <button type="button" aria-label="Tøm søket" onClick={() => setQuery("")}><X size={13} aria-hidden="true" /></button>}
        </label>
        <button type="button" className="t3-tool" title="Oppdater" aria-label="Oppdater filtreet" onClick={() => { cancelLoads(); setChildren({}); load(""); [...expanded].forEach(load); }}>
          <RefreshCw size={14} aria-hidden="true" />
        </button>
      </header>
      {results ? <ul className="t3-file-results" aria-label="Søkeresultater">
        {results.map((entry) => <li key={entry.relativePath}>
          <button type="button" onClick={() => activate(entry)} title={entry.relativePath}>
            {entry.kind === "dir" ? <Folder size={14} aria-hidden="true" /> : <FileTypeIcon name={entry.name} size={14} fallback={<FileIcon size={14} aria-hidden="true" />} />}
            <span className="truncate">{entry.name}</span>
            <span className="t3-file-dir">{entry.relativePath.split("/").slice(0, -1).join("/")}</span>
          </button>
        </li>)}
        {!results.length && !searching && <li className="t3-surface-empty">Ingen filer passer søket.</li>}
      </ul> : root === "loading" || root === undefined ? <p className="t3-surface-empty" role="status">Laster filer…</p>
        : !Array.isArray(root) ? <p className="t3-surface-error" role="alert">{root.error}</p>
          : <ul ref={tree} role="tree" aria-label="Filer" className="t3-file-tree" onKeyDown={onTreeKey}>
            {visible.map(({ entry, depth }, index) => {
              const open = expanded.has(entry.relativePath);
              const state = children[entry.relativePath];
              const tabbable = focused ? focused === entry.relativePath : index === 0;
              return <li key={entry.relativePath} role="treeitem" aria-level={depth + 1} aria-expanded={entry.kind === "dir" ? open : undefined}
                aria-selected={focused === entry.relativePath} data-path={entry.relativePath} tabIndex={tabbable ? 0 : -1}
                onFocus={(event) => { if (event.target === event.currentTarget) setFocused(entry.relativePath); }}
                onClick={(event) => { event.stopPropagation(); setFocused(entry.relativePath); activate(entry); }}
                style={{ paddingLeft: 8 + depth * 14 }} className="t3-file-row" title={entry.relativePath}>
                {entry.kind === "dir"
                  ? <><ChevronRight size={12} aria-hidden="true" className={`shrink-0 text-faint transition-transform ${open ? "rotate-90" : ""}`} />
                    {open ? <FolderOpen size={14} aria-hidden="true" className="shrink-0 text-accent-fg" /> : <Folder size={14} aria-hidden="true" className="shrink-0 text-muted" />}</>
                  : <><span className="w-3 shrink-0" /><FileTypeIcon name={entry.name} size={14} fallback={<FileIcon size={14} aria-hidden="true" className="text-muted" />} /></>}
                <span className="truncate">{entry.name}</span>
                {state === "loading" && <LoaderCircle size={11} aria-label="Laster" className="ml-auto shrink-0 motion-safe:animate-spin" />}
              </li>;
            })}
            {!visible.length && <li className="t3-surface-empty">Mappen er tom.</li>}
          </ul>}
    </section>
  );
}

/** Splits highlighter tokens into lines so the preview can show line numbers. */
export function tokenLines(tokens: readonly Token[]): Token[][] {
  const lines: Token[][] = [[]];
  for (const token of tokens) {
    const parts = token.text.split("\n");
    parts.forEach((part, index) => {
      if (index > 0) lines.push([]);
      if (part) lines[lines.length - 1].push({ text: part, ...(token.kind && { kind: token.kind }) });
    });
  }
  return lines;
}

function joinPath(root: string, relative: string) {
  return `${root.replace(/[\\/]+$/, "")}/${relative}`;
}

/** Reads a file for the editor (`/files/content`, larger limit); servers without it fall back to the preview endpoint. */
async function readForEditor(client: ReturnType<typeof useAppStore>["client"], projectId: string, path: string, threadId?: string, signal?: AbortSignal) {
  try { return await client.readProjectFile(projectId, path, threadId, signal); }
  catch (failure) {
    if (!isUnsupportedEndpoint(failure)) throw failure;
    return client.readWorkspaceFile(projectId, path, threadId, signal);
  }
}

/**
 * A workspace file tab: breadcrumbs, copy path, open in editor and attach, over the editable `FileEditorPane`
 * (syntax colours, line numbers, Mod+S, dirty marker, conflict reload/overwrite). Markdown files can switch to a
 * rendered preview. `line` (from a `file.ts:42` link) scrolls to and marks that line.
 */
export function FilePreviewSurface({ projectId, threadId, path, root, onAttach, notify, line, endLine, draftKey }: {
  projectId: string; threadId?: string; path: string; root: string; onAttach?: (path: string) => void; notify: (message: string) => void;
  line?: number; endLine?: number;
  /** Unsaved-edits registry key (`lib/dirty-files.ts`), so a draft survives thread switches and the panel closing. */
  draftKey?: string;
}) {
  const { client, preferences, updateSettings, reportError, writeProjectFile } = useAppStore();
  const [document, setDocument] = useState<WorkspaceFile | null>(null);
  const [error, setError] = useState<{ code: string; message: string } | null>(null);
  const [revision, setRevision] = useState(0);
  const markdown = /\.(?:md|mdx|markdown)$/i.test(path);
  const [mode, setMode] = useState<"preview" | "source">(markdown && !line ? "preview" : "source");
  const [editorMenu, setEditorMenu] = useState(false);
  const [dirty, setDirty] = useState(false);
  // The editor's live draft, read when the Markdown preview is shown (a ref: typing must not re-render the preview).
  const draftText = useRef<string | null>(null);
  const trackDraft = useCallback((text: string) => { draftText.current = text; }, []);
  const editor = preferences.defaultEditor;
  const absolute = joinPath(root, path);
  const link = editorLink(absolute, editor);

  useEffect(() => { if (line) setMode("source"); }, [line]);

  useEffect(() => {
    const controller = new AbortController();
    setError(null);
    void readForEditor(client, projectId, path, threadId, controller.signal).then((value) => {
      if (!controller.signal.aborted) setDocument(value);
    }).catch((failure: unknown) => {
      if (controller.signal.aborted) return;
      const code = (failure as { code?: string }).code ?? "";
      setError({ code, message: actionError(failure) });
    });
    return () => controller.abort();
  }, [client, projectId, threadId, path, revision]);

  const save = useCallback((request: FileSaveRequest) =>
    writeProjectFile(projectId, { ...request, ...(threadId && { threadId }) }), [writeProjectFile, projectId, threadId]);
  const reload = useCallback(async () => {
    const next = await readForEditor(client, projectId, path, threadId);
    setDocument(next);
    return next;
  }, [client, projectId, path, threadId]);

  async function copy(value: string, message: string) {
    try { await navigator.clipboard.writeText(value); notify(message); }
    catch { notify("Kunne ikke kopiere til utklippstavlen."); }
  }

  const segments = path.split("/");
  let body: ReactNode;
  if (error) {
    body = <div className="t3-surface-empty"><FileWarning size={18} aria-hidden="true" />
      {error.code === "file_not_found" || /finnes ikke|fant ikke/i.test(error.message) ? "Filen finnes ikke." : error.message}</div>;
  } else if (!document) body = <p className="t3-surface-empty" role="status">Laster filen…</p>;
  else if (document.kind === "binary") body = <div className="t3-surface-empty"><FileWarning size={18} aria-hidden="true" /> Binærfil – kan ikke forhåndsvises.</div>;
  else if (document.kind === "image") body = <div className="t3-surface-empty"><FileWarning size={18} aria-hidden="true" /> Bildefil · {(document.size / 1024).toFixed(1)} kB</div>;
  else {
    // The editor stays mounted (only hidden) under the Markdown preview, so switching views never drops a draft;
    // the preview renders the draft, not the saved file.
    const previewing = markdown && mode === "preview";
    body = <>
      {previewing && <div className="t3-file-markdown"><Markdown text={draftText.current ?? document.text ?? ""} /></div>}
      <div className="t3-file-editor-host" hidden={previewing}>
        <FileEditorPane file={document} highlightLine={line} highlightEndLine={endLine} onSave={save} onReload={reload}
          onDirtyChange={setDirty} onDraftChange={trackDraft} draftKey={draftKey} />
      </div>
    </>;
  }

  return (
    <section className="t3-file-preview" aria-label={`Fil ${path}`}>
      <header className="t3-surface-toolbar">
        <nav aria-label="Sti" className="t3-breadcrumbs flex items-center gap-1 whitespace-nowrap truncate" title={path}>
          {segments.map((segment, index) => {
            const last = index === segments.length - 1;
            return <span key={index} className={`inline-flex items-center gap-1 whitespace-nowrap ${last ? "min-w-0 truncate text-foreground" : "shrink-0"}`}>
              {index > 0 && <ChevronRight size={11} aria-hidden="true" className="shrink-0" />}
              <span className={last ? "truncate" : undefined}>{segment}</span>
            </span>;
          })}
          {dirty && <span className="t3-fe-dirty" role="img" aria-label="Ulagrede endringer" title="Ulagrede endringer" />}
        </nav>
        {markdown && <div role="group" aria-label="Visning" className="t3-segmented">
          <button type="button" aria-pressed={mode === "preview"} onClick={() => setMode("preview")}><Eye size={13} aria-hidden="true" /><span className="t3-seg-label">Forhåndsvisning</span></button>
          <button type="button" aria-pressed={mode === "source"} onClick={() => setMode("source")}><Code size={13} aria-hidden="true" /><span className="t3-seg-label">Kildekode</span></button>
        </div>}
        <button type="button" className="t3-tool" title={dirty ? "Lagre eller forkast endringene først" : "Last inn på nytt"} aria-label="Last inn filen på nytt"
          disabled={dirty} onClick={() => setRevision((value) => value + 1)}>
          <RefreshCw size={13} aria-hidden="true" />
        </button>
      </header>
      <div className="t3-file-actions">
        <button type="button" className="t3-chip-button" onClick={() => void copy(line ? `${path}:${line}` : path, "Relativ sti er kopiert")}><Copy size={13} aria-hidden="true" /> Kopier relativ sti</button>
        <span className="t3-split-button">
          {link ? <a className="t3-chip-button" href={link} onClick={externalLinkClick}><EditorBrandIcon editor={editor} size={13} /> Åpne i editor</a>
            : <button type="button" className="t3-chip-button" onClick={() => void copy(editorShellCommand(absolute, editor), "Editorkommandoen er kopiert")}>
              <EditorBrandIcon editor={editor} size={13} /> Kopier editorkommando</button>}
          <button type="button" className="t3-chip-button" aria-label="Velg editor" aria-expanded={editorMenu} onClick={() => setEditorMenu(!editorMenu)}>
            <ChevronRight size={12} aria-hidden="true" className="rotate-90" />
          </button>
          {editorMenu && <EditorMenu current={editor} onPick={(id) => { setEditorMenu(false); void updateSettings({ defaultEditor: id }).catch(reportError); }} onClose={() => setEditorMenu(false)} />}
        </span>
        {onAttach && document?.kind === "text" && <button type="button" className="t3-chip-button" onClick={() => onAttach(path)}>
          <Paperclip size={13} aria-hidden="true" /> Legg ved i melding
        </button>}
      </div>
      {body}
    </section>
  );
}

export function EditorMenu({ current, onPick, onClose }: { current: EditorId; onPick: (id: EditorId) => void; onClose: () => void }) {
  const menu = useRef<HTMLDivElement>(null);
  useEffect(() => {
    menu.current?.querySelector<HTMLButtonElement>("[aria-checked=true]")?.focus();
    function outside(event: PointerEvent) { if (!menu.current?.parentElement?.contains(event.target as globalThis.Node)) onClose(); }
    document.addEventListener("pointerdown", outside);
    return () => document.removeEventListener("pointerdown", outside);
  }, [onClose]);
  return <div ref={menu} role="menu" aria-label="Velg editor" className="t3-popover-menu" data-overflow=""
    onKeyDown={(event) => { if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); onClose(); } }}>
    {EDITOR_OPTIONS.map(([id, label]) => <button key={id} type="button" role="menuitemradio" aria-checked={id === current} onClick={() => onPick(id)}>
      <EditorBrandIcon editor={id} size={14} /> <span className="flex-1">{label}</span>
    </button>)}
  </div>;
}
