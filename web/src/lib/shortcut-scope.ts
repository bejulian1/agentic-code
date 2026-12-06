/**
 * Shared guards for document-level keyboard handlers (Enter approves, Escape denies or stops a turn).
 *
 * A document-level shortcut must never fire when:
 * - a modal dialog or `aria-modal` sheet is open,
 * - the key event comes from inside an isolated scope (`[data-shortcut-scope]`, e.g. the right panel,
 *   the terminal or the thread details card) or a modal,
 * - the component that owns the shortcut is hidden (for example `<main hidden>` while the right panel
 *   is maximized), because the user cannot see what the key would act on.
 */

type ElementLike = {
  closest(selector: string): unknown;
};

type DocumentLike = {
  querySelector(selector: string): unknown;
};

export const SHORTCUT_SCOPE_SELECTOR = "[data-shortcut-scope], [aria-modal=\"true\"], dialog[open]";
export const OPEN_MODAL_SELECTOR = "dialog[open], [aria-modal=\"true\"]:not([hidden])";

function isElementLike(value: unknown): value is ElementLike {
  return !!value && typeof (value as ElementLike).closest === "function";
}

/** True when the event target sits inside an isolated shortcut scope or a modal. */
export function insideShortcutScope(target: unknown): boolean {
  return isElementLike(target) && !!target.closest(SHORTCUT_SCOPE_SELECTOR);
}

/** True when `owner` (or one of its ancestors) is hidden, e.g. `<main hidden>` behind a maximized panel. */
export function ownerHidden(owner: unknown): boolean {
  if (owner === undefined) return false;
  if (!isElementLike(owner)) return true;
  return !!owner.closest("[hidden]");
}

/**
 * Whether a document-level shortcut owned by `owner` must ignore this key event.
 * `owner` is the element of the component that registered the handler (Composer form, Timeline root).
 */
export function documentShortcutBlocked(target: unknown, owner?: unknown, root: DocumentLike | undefined = globalThis.document): boolean {
  if (root?.querySelector(OPEN_MODAL_SELECTOR)) return true;
  if (insideShortcutScope(target)) return true;
  return ownerHidden(owner);
}
