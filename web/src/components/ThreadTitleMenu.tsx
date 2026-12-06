import { useEffect, useId, useLayoutEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from "react";
import { ChevronDown, ChevronRight } from "lucide-react";
import type { Thread } from "../../../shared/protocol.ts";
import "./thread-title-menu.css";

export type TitleMenuAction =
  | "find" | "new-on-branch" | "pin" | "settle" | "snooze" | "unsnooze" | "snooze-settings" | "rename" | "regenerate"
  | "copy-path" | "copy-branch" | "copy-thread" | "copy-title" | "copy-id"
  | "project-settings" | "archive" | "delete";

export interface TitleMenuEntry {
  id: TitleMenuAction | "snooze-menu" | "copy-menu";
  label: string;
  hint?: string;
  disabled?: boolean;
  danger?: boolean;
  /** Snooze time for `snooze` entries. */
  at?: number;
  submenu?: TitleMenuEntry[];
}

export interface TitleMenuContext {
  /** The current branch, for «Ny tråd på <branch>» and «Kopier › Gren». */
  branch: string | null;
  /** Workspace/project path for «Kopier › Sti». */
  path?: string | null;
  running: boolean;
  /** Whether the thread has a first prompt to build a title from. */
  hasPrompt: boolean;
  canDelete: boolean;
  canOpenProjectSettings: boolean;
  canOpenSnoozeSettings?: boolean;
  /** Snooze presets resolved to real times («Om 1 time · 14:05»). */
  snoozeOptions: ReadonlyArray<{ label: string; time: string; at: number }>;
  now?: number;
}

/**
 * The T3 thread title menu, as data: find, new thread on the branch, pin, settle, snooze ▸, rename, regenerate
 * title, copy ▸ (path, branch, thread link, title, thread ID), project settings, archive and delete.
 */
export function threadTitleMenu(thread: Pick<Thread, "pinned" | "archived" | "snoozedUntil">, context: TitleMenuContext): TitleMenuEntry[][] {
  const now = context.now ?? Date.now();
  const snoozed = !!thread.snoozedUntil && thread.snoozedUntil > now;
  const snooze: TitleMenuEntry[] = [
    ...(snoozed ? [{ id: "unsnooze" as const, label: "Fjern slumring" }] : []),
    ...context.snoozeOptions.map((option) => ({ id: "snooze" as const, label: option.label, hint: option.time, at: option.at })),
    ...(context.canOpenSnoozeSettings ? [{ id: "snooze-settings" as const, label: "Rediger slumrealternativer" }] : []),
  ];
  return [
    [
      { id: "find", label: "Finn i tråd" },
      { id: "new-on-branch", label: context.branch ? `Ny tråd på ${context.branch}` : "Ny tråd i prosjektet" },
      { id: "pin", label: thread.pinned ? "Løsne tråd" : "Fest tråd" },
      { id: "settle", label: "Fullfør tråd", disabled: context.running || thread.archived },
      { id: "snooze-menu", label: "Slumre", disabled: context.running || thread.archived || !snooze.length, submenu: snooze },
    ],
    [
      { id: "rename", label: "Gi nytt navn" },
      { id: "regenerate", label: "Generer tittel på nytt", disabled: !context.hasPrompt },
    ],
    [
      {
        id: "copy-menu",
        label: "Kopier",
        submenu: [
          { id: "copy-path", label: "Sti", disabled: !context.path },
          { id: "copy-branch", label: "Gren", disabled: !context.branch },
          { id: "copy-thread", label: "Trådlenke" },
          { id: "copy-title", label: "Trådtittel" },
          { id: "copy-id", label: "Tråd-ID" },
        ],
      },
      { id: "project-settings", label: "Prosjektinnstillinger", disabled: !context.canOpenProjectSettings },
    ],
    [
      { id: "archive", label: "Arkiver tråd", disabled: thread.archived || context.running },
      { id: "delete", label: "Slett", danger: true, disabled: !context.canDelete || context.running },
    ],
  ];
}

/** Inline title editor for «Gi nytt navn»: Enter or blur saves, Escape cancels. */
export function TitleRenameField({ title, onDone }: { title: string; onDone: (title: string | null) => void }) {
  const [value, setValue] = useState(title);
  const input = useRef<HTMLInputElement>(null);
  const done = useRef(false);
  useEffect(() => { input.current?.select(); }, []);
  const finish = (next: string | null) => {
    if (done.current) return;
    done.current = true;
    onDone(next && next.trim() && next.trim() !== title ? next.trim() : null);
  };
  return <input ref={input} className="t3-title-rename" value={value} aria-label="Nytt navn på tråden" maxLength={200}
    onChange={(event) => setValue(event.target.value)} onBlur={() => finish(value)}
    onKeyDown={(event) => {
      event.stopPropagation();
      if (event.key === "Enter") { event.preventDefault(); finish(value); }
      else if (event.key === "Escape") { event.preventDefault(); finish(null); }
    }} />;
}

type Box = { left: number; top: number; right: number; bottom: number };

/**
 * Where a submenu goes, in viewport coordinates: right of its trigger row, flipped to the left when it would leave
 * the window, and clamped so it always stays fully visible (never under the edge or a scrollbar).
 */
export function submenuPosition(anchor: Box, size: { width: number; height: number }, viewport: { width: number; height: number }, gap = 4, margin = 8) {
  const clamp = (value: number, min: number, max: number) => Math.max(min, Math.min(value, Math.max(min, max)));
  let left = anchor.right + gap;
  if (left + size.width > viewport.width - margin) left = anchor.left - gap - size.width;
  return {
    left: Math.round(clamp(left, margin, viewport.width - margin - size.width)),
    top: Math.round(clamp(anchor.top - 4, margin, viewport.height - margin - size.height)),
  };
}

/**
 * The clickable thread title in the top bar with T3's dropdown: groups separated by hairlines, «Slumre ▸» and
 * «Kopier ▸» submenus (hover, → or Enter opens; ← or Escape closes), full arrow-key navigation.
 */
export function ThreadTitleMenu({ title, groups, onSelect }: {
  title: string; groups: TitleMenuEntry[][]; onSelect: (entry: TitleMenuEntry) => void;
}) {
  const [open, setOpen] = useState(false);
  const [submenu, setSubmenu] = useState<string | null>(null);
  // The submenu lives outside the scrolling list (so `overflow` never clips it) and is placed from its trigger row.
  const [subPlace, setSubPlace] = useState<{ left: number; top: number } | null>(null);
  const root = useRef<HTMLDivElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const subList = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const menuId = useId();

  useEffect(() => {
    if (!open) { setSubmenu(null); return; }
    const outside = (event: PointerEvent) => { if (!root.current?.contains(event.target as Node)) setOpen(false); };
    document.addEventListener("pointerdown", outside);
    return () => document.removeEventListener("pointerdown", outside);
  }, [open]);

  useLayoutEffect(() => {
    if (open) root.current?.querySelector<HTMLButtonElement>('.t3-title-menu-scroll > [role="group"] [role="menuitem"]:not(:disabled)')?.focus();
  }, [open]);

  function close(restore = true) {
    setOpen(false);
    if (restore) trigger.current?.focus();
  }

  function choose(entry: TitleMenuEntry) {
    if (entry.disabled) return;
    if (entry.submenu) { setSubmenu(entry.id); return; }
    close(entry.id !== "rename");
    onSelect(entry);
  }

  function keys(event: ReactKeyboardEvent<HTMLDivElement>) {
    const list = (event.target as HTMLElement).closest('[role="menu"]');
    if (!list) return;
    const items = [...list.querySelectorAll<HTMLButtonElement>(':scope > .t3-title-menu-scroll > [role="group"] > div > [role="menuitem"]:not(:disabled), :scope > [role="menuitem"]:not(:disabled)')];
    const index = items.indexOf(document.activeElement as HTMLButtonElement);
    const move = (next: number) => { event.preventDefault(); items.at(next % items.length)?.focus(); };
    const nested = list.getAttribute("data-submenu");
    if (event.key === "ArrowDown") move(index + 1);
    else if (event.key === "ArrowUp") move(index - 1);
    else if (event.key === "Home") move(0);
    else if (event.key === "End") move(items.length - 1);
    else if (event.key === "ArrowRight" && !nested) {
      const entry = groups.flat().find((item) => item.id === (document.activeElement as HTMLElement)?.dataset.id);
      if (entry?.submenu && !entry.disabled) { event.preventDefault(); setSubmenu(entry.id); }
    } else if ((event.key === "ArrowLeft" || event.key === "Escape") && nested) {
      event.preventDefault();
      event.stopPropagation();
      setSubmenu(null);
      root.current?.querySelector<HTMLButtonElement>(`[data-id="${nested}"]`)?.focus();
    } else if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); close(); }
    else if (event.key === "Tab") close(false);
  }

  useLayoutEffect(() => {
    if (!submenu) { setSubPlace(null); return; }
    const place = () => {
      const anchor = root.current?.querySelector<HTMLElement>(`[data-id="${submenu}"]`);
      const list = subList.current;
      const frame = menu.current;
      if (!anchor || !list || !frame) return;
      const at = submenuPosition(anchor.getBoundingClientRect(), { width: list.offsetWidth, height: list.offsetHeight },
        { width: window.innerWidth, height: window.innerHeight });
      // Absolute inside the menu frame (also its containing block when glass adds a backdrop filter).
      const box = frame.getBoundingClientRect();
      setSubPlace({ left: at.left - box.left - frame.clientLeft, top: at.top - box.top - frame.clientTop });
    };
    place();
    root.current?.querySelector<HTMLButtonElement>(`[data-submenu="${submenu}"] [role="menuitem"]:not(:disabled)`)?.focus();
    const scroller = menu.current?.querySelector(".t3-title-menu-scroll");
    scroller?.addEventListener("scroll", place);
    window.addEventListener("resize", place);
    return () => { scroller?.removeEventListener("scroll", place); window.removeEventListener("resize", place); };
  }, [submenu]);
  const openSub = groups.flat().find((entry) => entry.id === submenu && entry.submenu);

  const item = (entry: TitleMenuEntry, key: string, nested = false) => <button key={key} type="button" role="menuitem" data-id={entry.id}
    disabled={entry.disabled} aria-haspopup={entry.submenu ? "menu" : undefined} aria-expanded={entry.submenu ? submenu === entry.id : undefined}
    className={entry.danger ? "t3-title-item t3-title-danger" : "t3-title-item"}
    onPointerEnter={() => { if (!nested && !entry.disabled) setSubmenu(entry.submenu ? entry.id : null); }}
    onClick={() => choose(entry)}>
    <span className="min-w-0 flex-1 truncate">{entry.label}</span>
    {entry.hint && <span className="t3-title-hint">{entry.hint}</span>}
    {entry.submenu && <ChevronRight size={13} aria-hidden="true" className="shrink-0 text-faint" />}
  </button>;

  return <div ref={root} className="t3-title-menu-root" data-shortcut-scope="" onKeyDown={keys}
    onBlur={(event) => { if (open && event.relatedTarget && !event.currentTarget.contains(event.relatedTarget)) setOpen(false); }}>
    <button ref={trigger} type="button" className="t3-title-trigger" aria-haspopup="menu" aria-expanded={open} aria-controls={open ? menuId : undefined}
      title={title} onClick={() => setOpen(!open)}>
      <span aria-current="page" className="min-w-0 truncate">{title}</span>
      <ChevronDown size={12} aria-hidden="true" className="t3-title-chevron" />
    </button>
    {open && <div ref={menu} id={menuId} role="menu" aria-label="Trådvalg" className="t3-title-menu" data-overflow="">
      <div className="t3-title-menu-scroll">
        {groups.filter((group) => group.length).map((group, index) => <div key={index} role="group">
          {group.map((entry) => <div key={entry.id} className="relative">{item(entry, entry.id)}</div>)}
        </div>)}
      </div>
      {openSub?.submenu && <div ref={subList} role="menu" aria-label={openSub.label} data-submenu={openSub.id} className="t3-title-menu t3-title-submenu"
        style={subPlace ? { left: subPlace.left, top: subPlace.top } : { visibility: "hidden" }}>
        {openSub.submenu.map((child, at) => item(child, `${child.id}-${at}`, true))}
      </div>}
    </div>}
  </div>;
}
