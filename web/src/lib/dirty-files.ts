/**
 * Unsaved file edits from the right panel's editors, kept outside React so they survive everything that unmounts
 * an editor without the user asking to discard it: the Markdown preview toggle, closing the panel, switching thread
 * and coming back. Only closing the tab (after a confirm), «Tilbakestill», a reload or a save drops a draft.
 *
 * Keys are `<scope>\u0000<relative path>`, where the scope is the panel key (`thread/<id>` or `draft/<projectId>`).
 */
import { useSyncExternalStore } from "react";

export interface FileDraft {
  /** The edited text (LF line endings, as in the editor). */
  draft: string;
  /** The text the draft was based on, to tell a restored draft apart from a file that changed on disk. */
  base: string;
  /** The version the draft was based on; a save sends it so a newer file on disk is never overwritten silently. */
  mtimeMs: number;
  size: number;
}

const drafts = new Map<string, FileDraft>();
const listeners = new Set<() => void>();
let version = 0;

let scheduled = false;
function changed() {
  version += 1;
  // Notified in a microtask: a draft can move while a panel renders (adoption), and React must not be asked to
  // update another component during that render.
  if (scheduled) return;
  scheduled = true;
  queueMicrotask(() => {
    scheduled = false;
    for (const listener of listeners) listener();
  });
}

export function fileDraftKey(scope: string, path: string) {
  return `${scope}\u0000${path}`;
}

export function panelScope(projectId: string, threadId?: string | null) {
  return threadId ? `thread/${threadId}` : `draft/${projectId}`;
}

export function getFileDraft(key: string): FileDraft | undefined {
  return drafts.get(key);
}

/**
 * The editor state when a file opens. A restored draft keeps the baseline it was based on (`base`, `mtimeMs`,
 * `size`) even when the file changed on disk meanwhile: overwriting it with the fresh file would make the next
 * save (or the next remount) look clean and silently overwrite an agent's edit instead of reporting the conflict.
 */
export function restoreFileBaseline(restored: FileDraft | undefined, loaded: { text: string; mtimeMs: number; size: number }) {
  if (!restored) return { draft: loaded.text, base: loaded.text, mtimeMs: loaded.mtimeMs, size: loaded.size, restored: false };
  return { draft: restored.draft, base: restored.base, mtimeMs: restored.mtimeMs, size: restored.size, restored: true };
}

/** Stores a dirty draft, or forgets it (`null`, or a draft equal to its base). */
export function setFileDraft(key: string, entry: FileDraft | null) {
  const had = drafts.has(key);
  if (!entry || entry.draft === entry.base) {
    if (!had) return;
    drafts.delete(key);
    changed();
    return;
  }
  const previous = drafts.get(key);
  drafts.set(key, entry);
  // Typing changes only the text; listeners care about which files are dirty, not every keystroke.
  if (!previous) changed();
}

export function isFileDirty(key: string) {
  return drafts.has(key);
}

/** Relative paths with unsaved edits, optionally only within one panel scope. */
export function dirtyFilePaths(scope?: string): string[] {
  const paths: string[] = [];
  for (const key of drafts.keys()) {
    const at = key.indexOf("\u0000");
    if (scope === undefined || key.slice(0, at) === scope) paths.push(key.slice(at + 1));
  }
  return paths;
}

export function hasDirtyFiles() {
  return drafts.size > 0;
}

export function subscribeDirtyFiles(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

/** Re-renders when the set of dirty files changes; returns a version number. */
export function useDirtyFilesVersion() {
  return useSyncExternalStore(subscribeDirtyFiles, () => version, () => 0);
}

export function discardMessage(paths: readonly string[]) {
  if (!paths.length) return "";
  if (paths.length === 1) return `«${paths[0]}» har ulagrede endringer. Forkaste dem?`;
  return `${paths.length} filer har ulagrede endringer (${paths.slice(0, 3).join(", ")}${paths.length > 3 ? " …" : ""}). Forkaste dem?`;
}

/**
 * Asks before discarding unsaved edits. Returns true when nothing is dirty or the user agreed; the drafts are
 * then forgotten. `ask` is injectable for tests.
 */
export function confirmDiscard(keys: readonly string[], ask: (message: string) => boolean = (message) => window.confirm(message)) {
  const dirty = keys.filter((key) => drafts.has(key));
  if (!dirty.length) return true;
  if (!ask(discardMessage(dirty.map((key) => key.slice(key.indexOf("\u0000") + 1))))) return false;
  for (const key of dirty) drafts.delete(key);
  changed();
  return true;
}

/** `beforeunload` guard: the browser asks before closing or reloading while any editor has unsaved edits. */
export function installUnloadGuard(target: Pick<Window, "addEventListener" | "removeEventListener"> = window) {
  const guard = (event: BeforeUnloadEvent) => {
    if (!hasDirtyFiles()) return;
    event.preventDefault();
    // Older engines need a returnValue to show the prompt.
    event.returnValue = "";
  };
  target.addEventListener("beforeunload", guard);
  return () => target.removeEventListener("beforeunload", guard);
}

/** Test helper. */
export function resetFileDrafts() {
  drafts.clear();
  changed();
}

/** A draft's panel became a thread's panel: its unsaved edits move along. */
export function moveFileDrafts(fromScope: string, toScope: string) {
  if (fromScope === toScope) return;
  let moved = false;
  for (const [key, entry] of [...drafts]) {
    const at = key.indexOf("\u0000");
    if (key.slice(0, at) !== fromScope) continue;
    drafts.delete(key);
    drafts.set(fileDraftKey(toScope, key.slice(at + 1)), entry);
    moved = true;
  }
  if (moved) changed();
}

/** Drops every draft in a scope (the thread was deleted). */
export function forgetFileDrafts(scope: string) {
  let removed = false;
  for (const key of [...drafts.keys()]) {
    if (key.slice(0, key.indexOf("\u0000")) === scope) { drafts.delete(key); removed = true; }
  }
  if (removed) changed();
}
