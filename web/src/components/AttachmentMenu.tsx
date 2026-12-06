import { useEffect, useMemo, useRef, useState } from "react";
import {
  ChevronLeft, ChevronRight, File as FileIcon, FileUp, Folder, FolderOpen, FolderPlus, FolderUp, Plus, Search,
} from "lucide-react";
import type { Project, WorkspaceEntry } from "../../../shared/protocol.ts";
import type { createApi } from "../lib/api.ts";
import { FileTypeIcon } from "./FileTypeIcon.tsx";

export type AttachmentBrowseFilter = "all" | "dir" | "file";

export interface AttachmentMenuProps {
  id: string;
  client: Pick<ReturnType<typeof createApi>, "listWorkspaceFiles" | "searchWorkspaceFiles">;
  project: Project | null;
  threadId?: string | null;
  onPickDiskFiles: () => void;
  onPickDiskFolder: () => void;
  onSelectWorkspaceEntry: (relativePath: string, kind: "file" | "dir") => void;
  onAddProject: () => void;
  onClose: () => void;
}

/**
 * Paperclip popover: lets the user either attach files/folders from disk or pick files & folders from the active
 * project (browsing subfolders or searching across the workspace) to insert `@sti` / `@mappe/` into the prompt.
 */
export function AttachmentMenu({
  id, client, project, threadId, onPickDiskFiles, onPickDiskFolder, onSelectWorkspaceEntry, onAddProject, onClose,
}: AttachmentMenuProps) {
  const [filter, setFilter] = useState<AttachmentBrowseFilter>("all");
  const [query, setQuery] = useState("");
  const [currentDir, setCurrentDir] = useState("");
  const [entries, setEntries] = useState<WorkspaceEntry[]>([]);
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const searchInput = useRef<HTMLInputElement>(null);

  useEffect(() => {
    setCurrentDir("");
    setQuery("");
  }, [project?.id, threadId]);

  useEffect(() => {
    if (!project) {
      setEntries([]);
      setLoadError(null);
      setLoading(false);
      return;
    }
    const controller = new AbortController();
    const trimmed = query.trim();
    setLoading(true);
    setLoadError(null);
    const timer = setTimeout(() => {
      const request = trimmed
        ? client.searchWorkspaceFiles(project.id, trimmed, threadId ?? undefined, controller.signal)
        : client.listWorkspaceFiles(project.id, currentDir, threadId ?? undefined, controller.signal);
      void request.then((list) => {
        if (controller.signal.aborted) return;
        setEntries(list);
        setLoading(false);
      }).catch((cause) => {
        if (controller.signal.aborted) return;
        setEntries([]);
        setLoadError(cause instanceof Error ? cause.message : "Kunne ikke lese prosjektmappen.");
        setLoading(false);
      });
    }, trimmed ? 120 : 0);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [client, project?.id, threadId, currentDir, query]);

  const visibleEntries = useMemo(() => {
    if (filter === "all") return entries;
    return entries.filter((entry) => entry.kind === filter);
  }, [entries, filter]);

  const segments = currentDir ? currentDir.split("/") : [];
  const parentDir = segments.length > 1 ? segments.slice(0, -1).join("/") : "";

  return (
    <section
      id={id}
      role="dialog"
      aria-label="Legg ved filer eller mapper"
      data-shortcut-scope=""
      onKeyDown={(event) => {
        if (event.key === "Escape") {
          event.preventDefault();
          event.stopPropagation();
          onClose();
        }
      }}
      className="absolute bottom-full left-0 z-30 mb-2 flex w-[23rem] max-w-[calc(100vw-2.5rem)] flex-col overflow-hidden rounded-xl border border-border bg-surface text-sm shadow-popover"
    >
      {/* Top quick actions: upload from disk */}
      <div className="border-b border-border p-2">
        <p className="px-1.5 pb-1.5 text-[0.6875rem] font-medium tracking-wide text-faint uppercase">Fra datamaskinen</p>
        <div className="grid grid-cols-2 gap-1.5">
          <button
            type="button"
            data-attach-action="disk-files"
            onClick={onPickDiskFiles}
            className="flex h-8 items-center gap-2 rounded-lg border border-border bg-raised px-2.5 text-left text-[0.8125rem] font-medium text-foreground transition-colors hover:bg-hover"
          >
            <FileUp size={14} aria-hidden="true" className="shrink-0 text-muted" />
            <span className="truncate">Velg filer…</span>
          </button>
          <button
            type="button"
            data-attach-action="disk-folder"
            onClick={onPickDiskFolder}
            className="flex h-8 items-center gap-2 rounded-lg border border-border bg-raised px-2.5 text-left text-[0.8125rem] font-medium text-foreground transition-colors hover:bg-hover"
          >
            <FolderUp size={14} aria-hidden="true" className="shrink-0 text-muted" />
            <span className="truncate">Velg mappe…</span>
          </button>
        </div>
      </div>

      {/* Project files & folders browser */}
      {project ? (
        <div className="flex min-h-0 flex-col">
          <div className="flex items-center gap-2 border-b border-border px-3 py-2">
            <FolderOpen size={14} aria-hidden="true" className="shrink-0 text-accent-fg" />
            <div className="min-w-0 flex-1">
              <p className="truncate text-[0.75rem] font-semibold text-foreground" title={project.path}>
                I prosjektet · {project.name}
              </p>
            </div>
            <div role="tablist" aria-label="Filtrer prosjektoppføringer" className="inline-flex shrink-0 rounded-md border border-border bg-raised p-0.5 text-[0.6875rem]">
              {([
                { id: "all", label: "Alle" },
                { id: "dir", label: "Mapper" },
                { id: "file", label: "Filer" },
              ] as const).map((tab) => (
                <button
                  key={tab.id}
                  type="button"
                  role="tab"
                  aria-selected={filter === tab.id}
                  onClick={() => setFilter(tab.id)}
                  className={`rounded px-1.5 py-0.5 font-medium transition-colors ${filter === tab.id ? "bg-selected text-foreground" : "text-muted hover:text-foreground"}`}
                >
                  {tab.label}
                </button>
              ))}
            </div>
          </div>

          <label className="mx-2.5 mt-2 flex items-center gap-2 rounded-lg border border-border bg-raised px-2.5 py-1 text-faint transition-colors focus-within:border-accent">
            <Search size={13} aria-hidden="true" className="shrink-0" />
            <input
              ref={searchInput}
              type="search"
              value={query}
              spellCheck={false}
              autoComplete="off"
              aria-label="Søk i filer og mapper i prosjektet"
              placeholder="Søk i filer og mapper i prosjektet…"
              onChange={(event) => setQuery(event.target.value)}
              className="h-6 min-w-0 flex-1 bg-transparent text-[0.8125rem] text-foreground placeholder:text-faint focus:outline-none [&::-webkit-search-cancel-button]:hidden"
            />
          </label>

          {/* Breadcrumb + select current folder bar (when browsing, not searching) */}
          {!query.trim() && (
            <div className="mx-2.5 mt-1.5 flex items-center gap-1 text-[0.71875rem]">
              {currentDir ? (
                <button
                  type="button"
                  onClick={() => setCurrentDir(parentDir)}
                  className="inline-flex h-6 shrink-0 items-center gap-0.5 rounded-md px-1.5 text-muted hover:bg-hover hover:text-foreground"
                  title="Gå opp ett nivå"
                >
                  <ChevronLeft size={13} aria-hidden="true" />
                  <span>Opp</span>
                </button>
              ) : null}
              <div className="flex min-w-0 flex-1 items-center gap-0.5 overflow-x-auto whitespace-nowrap [scrollbar-width:none]">
                <button
                  type="button"
                  onClick={() => setCurrentDir("")}
                  className={`rounded px-1 py-0.5 hover:bg-hover ${!currentDir ? "font-medium text-foreground" : "text-muted"}`}
                >
                  {project.name}
                </button>
                {segments.map((segment, index) => {
                  const targetPath = segments.slice(0, index + 1).join("/");
                  const last = index === segments.length - 1;
                  return (
                    <span key={targetPath} className="inline-flex items-center gap-0.5">
                      <ChevronRight size={11} aria-hidden="true" className="shrink-0 text-faint" />
                      <button
                        type="button"
                        onClick={() => setCurrentDir(targetPath)}
                        className={`rounded px-1 py-0.5 hover:bg-hover ${last ? "font-medium text-foreground" : "text-muted"}`}
                      >
                        {segment}
                      </button>
                    </span>
                  );
                })}
              </div>
              <button
                type="button"
                data-attach-current-dir=""
                onClick={() => onSelectWorkspaceEntry(currentDir || ".", "dir")}
                title={currentDir ? `Legg ved mappen @${currentDir}/ i meldingen` : "Legg ved prosjektroten @./ i meldingen"}
                className="inline-flex h-6 shrink-0 items-center gap-1 rounded-md border border-border bg-raised px-2 font-medium text-foreground hover:bg-hover"
              >
                <Plus size={11} aria-hidden="true" />
                <span>Velg mappe</span>
              </button>
            </div>
          )}

          {/* Scrollable directory / search list */}
          <ul
            aria-label="Filer og mapper i prosjektet"
            className="mt-1.5 max-h-60 min-h-[5.5rem] overflow-y-auto overscroll-contain px-1.5 pb-2"
          >
            {loading && (
              <li role="status" className="px-2.5 py-4 text-center text-xs text-muted">
                Henter filer og mapper…
              </li>
            )}
            {!loading && loadError && (
              <li role="alert" className="px-2.5 py-3 text-xs text-muted">
                {loadError}
              </li>
            )}
            {!loading && !loadError && visibleEntries.length === 0 && (
              <li role="status" className="px-2.5 py-4 text-center text-xs text-muted">
                {query.trim()
                  ? filter === "dir" ? "Ingen mapper passer søket."
                    : filter === "file" ? "Ingen filer passer søket."
                      : "Ingen filer eller mapper passer søket."
                  : filter === "dir" ? "Ingen undermapper her."
                    : filter === "file" ? "Ingen filer her."
                      : "Mappen er tom."}
              </li>
            )}
            {!loading && !loadError && visibleEntries.map((entry) => {
              const parent = entry.relativePath.includes("/") ? entry.relativePath.split("/").slice(0, -1).join("/") : "";
              if (entry.kind === "dir") {
                return (
                  <li key={`dir:${entry.relativePath}`} className="group flex h-8 min-w-0 items-center gap-1 rounded-lg hover:bg-hover">
                    <button
                      type="button"
                      onClick={() => { setQuery(""); setCurrentDir(entry.relativePath); }}
                      title={`Åpne mappen ${entry.relativePath}`}
                      className="flex h-full min-w-0 flex-1 items-center gap-2 pl-2 text-left"
                    >
                      <Folder size={14} aria-hidden="true" className="shrink-0 text-accent-fg" />
                      <span className="truncate text-[0.8125rem] font-medium text-foreground">{entry.name}</span>
                      {query.trim() && parent && <span className="truncate text-[0.6875rem] text-faint">{parent}</span>}
                      <ChevronRight size={12} aria-hidden="true" className="ml-auto shrink-0 text-faint opacity-70" />
                    </button>
                    <button
                      type="button"
                      data-select-folder={entry.relativePath}
                      aria-label={`Legg til mappen ${entry.relativePath}`}
                      title={`Legg til @${entry.relativePath}/ i meldingen`}
                      onClick={() => onSelectWorkspaceEntry(entry.relativePath, "dir")}
                      className="mr-1 inline-flex h-6 shrink-0 items-center gap-0.5 rounded-md border border-transparent px-1.5 text-[0.6875rem] font-medium text-muted hover:border-border hover:bg-raised hover:text-foreground"
                    >
                      <Plus size={11} aria-hidden="true" />
                      <span>Legg til</span>
                    </button>
                  </li>
                );
              }
              return (
                <li key={`file:${entry.relativePath}`} className="flex h-8 min-w-0 items-center rounded-lg hover:bg-hover">
                  <button
                    type="button"
                    data-select-file={entry.relativePath}
                    onClick={() => onSelectWorkspaceEntry(entry.relativePath, "file")}
                    title={`Legg til @${entry.relativePath} i meldingen`}
                    className="flex h-full min-w-0 flex-1 items-center gap-2 px-2 text-left"
                  >
                    <FileTypeIcon name={entry.name} size={14} fallback={<FileIcon size={14} aria-hidden="true" className="shrink-0 text-muted" />} />
                    <span className="truncate text-[0.8125rem] text-foreground">{entry.name}</span>
                    {query.trim() && parent && <span className="ml-auto truncate text-[0.6875rem] text-faint">{parent}</span>}
                  </button>
                </li>
              );
            })}
          </ul>
        </div>
      ) : (
        <div className="flex items-center justify-between gap-2 px-3 py-2.5 text-xs text-muted">
          <span>Velg et prosjekt for å bla i prosjektets filer og mapper.</span>
          <button
            type="button"
            onClick={() => { onClose(); onAddProject(); }}
            className="inline-flex shrink-0 items-center gap-1 rounded-md border border-border bg-raised px-2 py-1 font-medium text-foreground hover:bg-hover"
          >
            <FolderPlus size={12} aria-hidden="true" />
            <span>Legg til</span>
          </button>
        </div>
      )}
    </section>
  );
}
