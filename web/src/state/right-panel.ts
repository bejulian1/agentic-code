/**
 * The per-thread right panel: an ordered set of surface tabs, the active tab, width and maximize state.
 * Pure functions so the transitions can be tested without React. One panel exists per workspace key:
 * `thread/<id>` for saved threads and `draft/<projectId>` for drafts.
 */
import { useCallback, useState } from "react";
import { moveFileDrafts } from "../lib/dirty-files.ts";

export type SurfaceKind = "workspace" | "diff" | "files" | "file" | "terminal" | "thread" | "reviews";

export interface Surface {
  /** Stable identity: `diff`, `files`, `workspace`, `reviews`, `terminal`, `file:<path>`, `thread:<id>`. */
  id: string;
  kind: SurfaceKind;
  /** File path, child thread ID or terminal scope. */
  resource?: string;
  title?: string;
  /** File tabs: the 1-based line to reveal and mark (from a `file.ts:42` link), and the end of a range. */
  line?: number;
  endLine?: number;
  /** Bumped on every request to reveal a line, so clicking the same link twice scrolls again. */
  reveal?: number;
}

/** A positive whole line number, or undefined. */
function lineNumber(value: unknown) {
  return typeof value === "number" && Number.isInteger(value) && value > 0 && value < 10_000_000 ? value : undefined;
}

/** The line fields of an open request, normalised (`endLine` only with a `line` and never before it). */
function lineTarget(input: { line?: unknown; endLine?: unknown }): { line?: number; endLine?: number } {
  const line = lineNumber(input.line);
  const end = line ? lineNumber(input.endLine) : undefined;
  return line ? { line, ...(end && end > line && { endLine: end }) } : {};
}

export interface PanelState {
  open: boolean;
  surfaces: Surface[];
  activeId: string | null;
  maximized: boolean;
}

export const SURFACE_KINDS: readonly SurfaceKind[] = ["workspace", "diff", "files", "file", "terminal", "thread", "reviews"];
// The terminal is one persistent session per thread, so it is a singleton too: without a resource it must survive
// `sanitizePanel` on reload and thread switches instead of being dropped as an incomplete tab.
const SINGLETONS = new Set<SurfaceKind>(["workspace", "diff", "files", "reviews", "terminal"]);
export const PANEL_WIDTH = { min: 320, max: 1100, default: 460 } as const;
export const MAX_SURFACES = 12;

export const emptyPanel: PanelState = { open: false, surfaces: [], activeId: null, maximized: false };

export function surfaceId(kind: SurfaceKind, resource?: string) {
  return SINGLETONS.has(kind) || !resource ? kind : `${kind}:${resource}`;
}

/** Space the chat column keeps next to the right panel. */
export const CHAT_MIN_WIDTH = 360;

/**
 * Clamps the panel width. `available` is the width of the row the panel shares with the chat column (the window
 * minus the sidebar), so at least {@link CHAT_MIN_WIDTH} px stay for the conversation. When the row is too narrow
 * for both, the chat column wins and the panel may go below its usual minimum.
 */
export function clampPanelWidth(width: number, available = Number.POSITIVE_INFINITY) {
  const room = Number.isFinite(available) ? Math.max(0, available - CHAT_MIN_WIDTH) : Number.POSITIVE_INFINITY;
  const max = Math.min(PANEL_WIDTH.max, room);
  const wanted = Math.max(PANEL_WIDTH.min, Number.isFinite(width) ? width : PANEL_WIDTH.default);
  return Math.round(Math.max(0, Math.min(max, wanted)));
}

/** Opens a surface, or focuses the tab that already shows the same resource. New tabs land after the active one. */
export function openSurface(state: PanelState, input: { kind: SurfaceKind; resource?: string; title?: string; line?: number; endLine?: number }): PanelState {
  const id = surfaceId(input.kind, input.resource);
  const existing = state.surfaces.find((surface) => surface.id === id);
  const target: { line?: number; endLine?: number } = input.kind === "file" ? lineTarget(input) : {};
  if (existing) {
    const retitle = !!input.title && input.title !== existing.title;
    const relocate = "line" in target;
    const surfaces = retitle || relocate ? state.surfaces.map((surface) => surface.id !== id ? surface : {
      ...surface, ...(retitle && { title: input.title }),
      ...(relocate && { line: target.line, endLine: target.endLine, reveal: (surface.reveal ?? 0) + 1 }),
    }) : state.surfaces;
    return { ...state, open: true, surfaces, activeId: id };
  }
  const surface: Surface = { id, kind: input.kind, ...(input.resource && !SINGLETONS.has(input.kind) && { resource: input.resource }),
    ...(input.title && { title: input.title }), ...target, ...("line" in target && { reveal: 1 }) };
  const at = state.surfaces.findIndex(({ id: entry }) => entry === state.activeId);
  const surfaces = [...state.surfaces];
  surfaces.splice(at < 0 ? surfaces.length : at + 1, 0, surface);
  // Drop the oldest inactive tab instead of growing without bound.
  while (surfaces.length > MAX_SURFACES) surfaces.splice(surfaces.findIndex((entry) => entry.id !== id), 1);
  return { ...state, open: true, surfaces, activeId: id };
}

/** Closes a tab. Closing the active tab selects the tab to its right, or the previous one at the end. */
export function closeSurface(state: PanelState, id: string): PanelState {
  const index = state.surfaces.findIndex((surface) => surface.id === id);
  if (index < 0) return state;
  const surfaces = state.surfaces.filter((surface) => surface.id !== id);
  const activeId = state.activeId !== id ? state.activeId : (surfaces[index] ?? surfaces[index - 1])?.id ?? null;
  return { ...state, surfaces, activeId, maximized: surfaces.length ? state.maximized : false };
}

export function activateSurface(state: PanelState, id: string): PanelState {
  return state.surfaces.some((surface) => surface.id === id) ? { ...state, open: true, activeId: id } : state;
}

/** Moves the selection by `delta` tabs, wrapping around, for arrow-key navigation in the tab strip. */
export function stepSurface(state: PanelState, delta: number): PanelState {
  if (!state.surfaces.length) return state;
  const index = Math.max(0, state.surfaces.findIndex((surface) => surface.id === state.activeId));
  const next = state.surfaces[(index + delta + state.surfaces.length * 4) % state.surfaces.length];
  return { ...state, activeId: next.id };
}

export function renameSurface(state: PanelState, id: string, title: string): PanelState {
  return state.surfaces.some((surface) => surface.id === id && surface.title !== title)
    ? { ...state, surfaces: state.surfaces.map((surface) => surface.id === id ? { ...surface, title } : surface) } : state;
}

/** Validates persisted panel state: unknown kinds, duplicates and a dangling active ID are dropped. */
export function sanitizePanel(value: unknown): PanelState {
  if (!value || typeof value !== "object") return emptyPanel;
  const raw = value as Partial<Record<keyof PanelState, unknown>>;
  const seen = new Set<string>();
  const surfaces: Surface[] = [];
  for (const entry of Array.isArray(raw.surfaces) ? raw.surfaces : []) {
    if (!entry || typeof entry !== "object") continue;
    const { kind, resource, title, line, endLine } = entry as Record<string, unknown>;
    if (typeof kind !== "string" || !SURFACE_KINDS.includes(kind as SurfaceKind)) continue;
    const typed = kind as SurfaceKind;
    const res = typeof resource === "string" && resource.length <= 4096 ? resource : undefined;
    if (!SINGLETONS.has(typed) && !res) continue;
    const id = surfaceId(typed, res);
    if (seen.has(id)) continue;
    seen.add(id);
    surfaces.push({ id, kind: typed, ...(res && !SINGLETONS.has(typed) && { resource: res }),
      ...(typeof title === "string" && title.length <= 200 && { title }),
      ...(typed === "file" && lineTarget({ line, endLine })) });
    if (surfaces.length >= MAX_SURFACES) break;
  }
  const activeId = typeof raw.activeId === "string" && seen.has(raw.activeId) ? raw.activeId : surfaces[0]?.id ?? null;
  return { open: raw.open === true, surfaces, activeId, maximized: raw.maximized === true && surfaces.length > 0 };
}

const STORAGE_KEY = "agentic.rightPanel.v1";
const WIDTH_KEY = "agentic.rightPanel.width";
const MAX_SCOPES = 60;

function readAll(): Record<string, unknown> {
  try {
    const parsed = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? "{}");
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : {};
  } catch { return {}; }
}

export function readPanel(key: string): PanelState {
  return sanitizePanel(readAll()[key]);
}

export function writePanel(key: string, state: PanelState) {
  try {
    const all = readAll();
    delete all[key];
    if (state.surfaces.length || state.open) all[key] = state;
    const keys = Object.keys(all);
    for (const old of keys.slice(0, Math.max(0, keys.length - MAX_SCOPES))) delete all[old];
    localStorage.setItem(STORAGE_KEY, JSON.stringify(all));
  } catch { /* Storage can be unavailable in private windows. */ }
}

export function hasPanel(key: string) {
  return Object.hasOwn(readAll(), key);
}

export function readPanelWidth() {
  try { return clampPanelWidth(Number(localStorage.getItem(WIDTH_KEY) ?? PANEL_WIDTH.default)); }
  catch { return PANEL_WIDTH.default; }
}

function writePanelWidth(width: number) {
  try { localStorage.setItem(WIDTH_KEY, String(width)); } catch { /* ignore */ }
}

export type PanelController = ReturnType<typeof useRightPanel>;

/** Stored state for `key`; a fresh thread inherits its draft's tabs (`adopt`) when it has none of its own yet. */
export function loadPanel(key: string, adopt?: string | null): PanelState {
  if (adopt && adopt !== key && !hasPanel(key)) {
    const inherited = readPanel(adopt);
    moveFileDrafts(adopt, key);
    writePanel(key, inherited);
    return inherited;
  }
  return readPanel(key);
}

/**
 * Panel state for the given workspace key. A draft's tabs move to the thread it becomes when `adopt`
 * names that draft key, so the panel does not jump closed on the first send.
 *
 * The state is derived synchronously when the key changes (during render, not in an effect), so the first frame
 * after a thread switch never shows the previous thread's tabs. The panel component is also keyed by the same
 * key, so per-surface state (commit messages, PR forms, armed confirms, terminal sessions) never crosses threads.
 */
export function useRightPanel(key: string, adopt?: string | null) {
  const [entry, setEntry] = useState<{ key: string; state: PanelState }>(() => ({ key, state: loadPanel(key, adopt) }));
  const [width, setWidthState] = useState(readPanelWidth);
  let current = entry;
  if (entry.key !== key) {
    current = { key, state: loadPanel(key, adopt) };
    setEntry(current);
  }

  const update = useCallback((change: (state: PanelState) => PanelState) => {
    setEntry((previous) => {
      const next = change(previous.state);
      if (next === previous.state) return previous;
      writePanel(previous.key, next);
      return { key: previous.key, state: next };
    });
  }, []);

  const setWidth = useCallback((value: number, available?: number) => {
    const next = clampPanelWidth(value, available ?? (typeof window === "undefined" ? undefined : window.innerWidth));
    setWidthState(next);
    writePanelWidth(next);
  }, []);
  const state = current.state;

  return {
    state, width, setWidth,
    open: useCallback((input: Parameters<typeof openSurface>[1]) => update((value) => openSurface(value, input)), [update]),
    close: useCallback((id: string) => update((value) => closeSurface(value, id)), [update]),
    activate: useCallback((id: string) => update((value) => activateSurface(value, id)), [update]),
    step: useCallback((delta: number) => update((value) => stepSurface(value, delta)), [update]),
    rename: useCallback((id: string, title: string) => update((value) => renameSurface(value, id, title)), [update]),
    setOpen: useCallback((open: boolean) => update((value) => value.open === open ? value : { ...value, open }), [update]),
    toggle: useCallback(() => update((value) => ({ ...value, open: !value.open })), [update]),
    toggleMaximize: useCallback(() => update((value) => ({ ...value, maximized: !value.maximized })), [update]),
  };
}
