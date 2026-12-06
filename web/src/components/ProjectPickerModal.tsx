import { useId, useState, type KeyboardEvent } from "react";
import { ArrowLeft, FolderPlus, Pin } from "lucide-react";
import type { Project } from "../../../shared/protocol.ts";
import { moveCursor, projectPickerRows, projectShortcutIndex, type ProjectSortOrder } from "../lib/project-picker.ts";
import { ProjectIcon } from "./ProjectIcon.tsx";
import { ModalFrame } from "./SettingsPrimitives.tsx";

export interface ProjectPickerModalProps {
  open: boolean;
  projects: readonly Project[];
  currentProjectId?: string | null;
  sortOrder?: ProjectSortOrder;
  onClose: () => void;
  /** «Tilbake» (the arrow, or Backspace in an empty search): back to where the picker was opened from. */
  onBack?: () => void;
  onSelect: (projectId: string) => void;
  onAddProject: () => void;
}

/**
 * A keyboard-driven project picker: «← Søk…», a «Prosjekter» list with icon, name, «Gjeldende · Lokal · /sti»,
 * pin and Alt+1…9 hints, «Legg til nytt prosjekt», and a legend footer (↑ ↓ Naviger · Enter Velg · Backspace
 * Tilbake · Esc Lukk). Opened from the Draft Hero's project link and the command palette.
 */
export function ProjectPickerModal({ open, onClose, ...props }: ProjectPickerModalProps) {
  return (
    <ModalFrame open={open} onClose={onClose} title="Velg prosjekt" widthClass="max-w-xl" header={false}
      layoutClass="max-h-[calc(100dvh-2rem)] overflow-hidden">
      <ProjectPicker {...props} onClose={onClose} />
    </ModalFrame>
  );
}

const kbd = "inline-grid min-w-5 place-items-center rounded border border-border bg-raised px-1 py-px font-sans text-[0.6875rem] leading-4 text-muted";

export function ProjectPicker({ projects, currentProjectId, sortOrder, onClose, onBack, onSelect, onAddProject }: Omit<ProjectPickerModalProps, "open">) {
  const [query, setQuery] = useState("");
  const [cursor, setCursor] = useState(0);
  const listId = useId();
  const rows = projectPickerRows(projects, currentProjectId, query, sortOrder);
  // The last row is «Legg til nytt prosjekt».
  const count = rows.length + 1;
  const active = Math.min(cursor, count - 1);
  const optionId = (index: number) => `${listId}-${index}`;

  function pick(index: number) {
    const row = rows[index];
    onClose();
    if (row) requestAnimationFrame(() => onSelect(row.project.id));
    else requestAnimationFrame(onAddProject);
  }

  function back() {
    if (onBack) onBack(); else onClose();
  }

  function onKeyDown(event: KeyboardEvent<HTMLInputElement>) {
    if (event.nativeEvent.isComposing) return;
    const shortcut = projectShortcutIndex(event, !query);
    if (shortcut !== null && rows[shortcut]) {
      event.preventDefault();
      pick(shortcut);
    } else if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      const next = moveCursor(active, count, event.key === "ArrowDown" ? 1 : -1);
      setCursor(next);
      document.getElementById(optionId(next))?.scrollIntoView({ block: "nearest" });
    } else if (event.key === "Enter") {
      event.preventDefault();
      pick(active);
    } else if (event.key === "Backspace" && !query) {
      event.preventDefault();
      back();
    }
  }

  return (
    <div className="flex max-h-[min(34rem,calc(100dvh-2rem))] min-h-0 flex-col">
      <div className="flex items-center gap-1.5 px-3 pt-3 pb-1">
        <button type="button" className="grid size-8 shrink-0 place-items-center rounded-md text-muted hover:bg-hover hover:text-foreground"
          aria-label="Tilbake" title="Tilbake (Backspace)" onClick={back}><ArrowLeft size={16} aria-hidden="true" /></button>
        <input data-modal-initial type="search" role="combobox" aria-label="Søk etter prosjekter" aria-autocomplete="list" aria-expanded="true"
          aria-controls={listId} aria-activedescendant={optionId(active)} autoComplete="off" spellCheck={false} placeholder="Søk…"
          value={query} onChange={(event) => { setQuery(event.target.value); setCursor(0); }} onKeyDown={onKeyDown}
          className="min-w-0 flex-1 bg-transparent px-1 py-2 text-[0.9375rem] placeholder:text-muted focus:outline-none [&::-webkit-search-cancel-button]:hidden" />
      </div>
      <div role="listbox" id={listId} aria-label="Prosjekter" className="min-h-0 flex-1 overflow-y-auto px-2 pb-2">
        <p aria-hidden="true" className="px-2.5 pt-2 pb-1.5 text-xs font-medium text-muted">Prosjekter</p>
        {rows.map((row, index) => (
          <div key={row.project.id} role="option" id={optionId(index)} aria-selected={index === active}
            data-current={row.current || undefined} title={row.project.path}
            className={`flex min-w-0 cursor-pointer items-center gap-3 rounded-lg px-2.5 py-1.5 ${index === active ? "bg-raised" : ""}`}
            onPointerMove={() => setCursor(index)} onMouseDown={(event) => event.preventDefault()} onClick={() => pick(index)}>
            <ProjectIcon project={row.project} size={18} />
            <span className="min-w-0 flex-1">
              <span className="block truncate text-sm text-foreground">{row.project.name}</span>
              <span className="block truncate text-xs text-muted">{row.subtitle}</span>
            </span>
            {row.project.pinned && <Pin size={13} aria-label="Festet" className="shrink-0 text-muted" />}
            {row.digit && <kbd className={kbd} aria-label={`Alt+${row.digit}`}>Alt+{row.digit}</kbd>}
          </div>
        ))}
        {!rows.length && <p role="status" className="px-2.5 py-2 text-sm text-muted">Ingen prosjekter passer søket.</p>}
        <div role="option" id={optionId(rows.length)} aria-selected={active === rows.length}
          className={`mt-1 flex cursor-pointer items-center gap-3 rounded-lg px-2.5 py-2 text-sm text-muted hover:text-foreground ${active === rows.length ? "bg-raised text-foreground" : ""}`}
          onPointerMove={() => setCursor(rows.length)} onMouseDown={(event) => event.preventDefault()} onClick={() => pick(rows.length)}>
          <FolderPlus size={17} aria-hidden="true" className="shrink-0" /> Legg til nytt prosjekt
        </div>
      </div>
      <footer aria-label="Hurtigtaster" className="flex flex-wrap items-center gap-x-3.5 gap-y-1 border-t border-border px-4 py-2.5 text-xs text-muted">
        <span className="inline-flex items-center gap-1"><kbd className={kbd}>↑</kbd><kbd className={kbd}>↓</kbd> Naviger</span>
        <span className="inline-flex items-center gap-1"><kbd className={kbd}>Enter</kbd> Velg</span>
        <span className="inline-flex items-center gap-1"><kbd className={kbd}>Backspace</kbd> Tilbake</span>
        <span className="inline-flex items-center gap-1"><kbd className={kbd}>Esc</kbd> Lukk</span>
      </footer>
    </div>
  );
}
