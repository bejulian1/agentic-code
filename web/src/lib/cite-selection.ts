/**
 * «Siter»: which text selections in the timeline can be cited, and where the floating button goes.
 * DOM access is limited to `closest`, so the rules are testable with plain objects.
 */
import { cleanCitation } from "./composer-suggest.ts";

/** Selections that start or end inside these are never citable (form controls, buttons, editors, opt-outs). */
export const NON_CITABLE_SELECTOR = "input, textarea, select, button, [contenteditable=\"true\"], [contenteditable=\"\"], [data-no-cite]";
/** A chat message: user bubble, assistant answer, thinking/notice text. */
export const MESSAGE_SELECTOR = "[data-message-id]";

interface ClosestLike { closest(selector: string): unknown }
interface NodeLike { nodeType: number; parentElement?: unknown }

function elementOf(node: unknown): ClosestLike | null {
  if (!node || typeof node !== "object") return null;
  if (typeof (node as ClosestLike).closest === "function") return node as ClosestLike;
  const parent = (node as NodeLike).parentElement;
  return parent && typeof (parent as ClosestLike).closest === "function" ? parent as ClosestLike : null;
}

/** Both ends must sit in a chat message inside `container`, outside any form control or button. */
export function citableEnds(anchor: unknown, focus: unknown, container: { contains(node: unknown): boolean } | null): boolean {
  if (!container) return false;
  for (const node of [anchor, focus]) {
    const element = elementOf(node);
    if (!element || !container.contains(element)) return false;
    if (element.closest(NON_CITABLE_SELECTOR)) return false;
    if (!element.closest(MESSAGE_SELECTOR)) return false;
  }
  return true;
}

/** The cleaned text of a selection, or `null` when it is not citable. */
export function citableText(selection: Pick<Selection, "isCollapsed" | "rangeCount" | "anchorNode" | "focusNode" | "toString"> | null,
  container: { contains(node: unknown): boolean } | null): string | null {
  if (!selection || selection.isCollapsed || !selection.rangeCount) return null;
  if (!citableEnds(selection.anchorNode, selection.focusNode, container)) return null;
  const text = cleanCitation(selection.toString());
  return text || null;
}

export interface Box { top: number; bottom: number; left: number; right: number }
export interface CitePosition { top: number; left: number; placement: "above" | "below" }

/**
 * Centers the button over the selection, inside `bounds` (the visible timeline) with an 8 px margin. It goes
 * above the selection, or below when there is no room; `null` when the selection has scrolled out of view.
 */
export function citeButtonPosition(rect: Box, bounds: Box, button: { width: number; height: number }, gap = 8): CitePosition | null {
  if (rect.bottom < bounds.top || rect.top > bounds.bottom || rect.right < bounds.left || rect.left > bounds.right) return null;
  const center = (Math.max(rect.left, bounds.left) + Math.min(rect.right, bounds.right)) / 2;
  const left = Math.min(Math.max(center - button.width / 2, bounds.left + gap), Math.max(bounds.left + gap, bounds.right - button.width - gap));
  const above = rect.top - button.height - gap;
  if (above >= bounds.top + gap) return { top: above, left, placement: "above" };
  const below = rect.bottom + gap;
  if (below + button.height <= bounds.bottom - gap) return { top: below, left, placement: "below" };
  // A selection taller than the view: pin the button just inside the top edge.
  return { top: bounds.top + gap, left, placement: "below" };
}
