import { useEffect, useRef } from "react";
import { ChevronDown, ChevronUp, Search, X } from "lucide-react";

/** T3-style floating find bar: query, «2/7», previous/next and close. Enter and Shift+Enter step, Escape closes. */
export function ThreadFindBar({ query, count, index, focusRequest, onQuery, onStep, onClose }: {
  query: string; count: number; index: number; focusRequest: number;
  onQuery: (query: string) => void; onStep: (delta: 1 | -1) => void; onClose: () => void;
}) {
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => {
    input.current?.focus();
    input.current?.select();
  }, [focusRequest]);
  const status = !query.trim() ? "" : count ? `${index + 1}/${count}` : "Ingen treff";
  return (
    <div role="search" aria-label="Finn i tråden" data-shortcut-scope="" className="t3-find-bar">
      <Search size={13} aria-hidden="true" className="shrink-0 text-faint" />
      <input ref={input} value={query} aria-label="Finn i tråden" placeholder="Finn i tråden" spellCheck={false}
        onChange={(event) => onQuery(event.target.value)}
        onKeyDown={(event) => {
          if (event.nativeEvent.isComposing) return;
          if (event.key === "Enter") { event.preventDefault(); if (count) onStep(event.shiftKey ? -1 : 1); }
          else if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); onClose(); }
        }} />
      <span className="t3-find-count" aria-live="polite">{status}</span>
      <button type="button" aria-label="Forrige treff" title="Forrige treff (Shift+Enter)" disabled={!count} onClick={() => onStep(-1)}>
        <ChevronUp size={14} aria-hidden="true" />
      </button>
      <button type="button" aria-label="Neste treff" title="Neste treff (Enter)" disabled={!count} onClick={() => onStep(1)}>
        <ChevronDown size={14} aria-hidden="true" />
      </button>
      <button type="button" aria-label="Lukk søk" title="Lukk søk (Esc)" onClick={onClose}><X size={14} aria-hidden="true" /></button>
    </div>
  );
}

type HighlightRegistry = { set: (name: string, value: unknown) => void; delete: (name: string) => void };
declare const Highlight: { new (...ranges: Range[]): unknown } | undefined;

function registry(): HighlightRegistry | null {
  const css = globalThis.CSS as unknown as { highlights?: HighlightRegistry } | undefined;
  return css?.highlights && typeof Highlight !== "undefined" ? css.highlights : null;
}

/**
 * Marks matches with the CSS Custom Highlight API, so the rendered Markdown is never rewritten.
 * Returns the active range so the caller can scroll to it.
 */
export function paintFindHighlights(root: HTMLElement | null, query: string, activeItem: string | null, activeOccurrence: number) {
  const highlights = registry();
  const term = query.trim().toLocaleLowerCase("nb-NO");
  if (!highlights) return null;
  if (!root || !term) {
    highlights.delete("thread-find");
    highlights.delete("thread-find-active");
    return null;
  }
  const ranges: Range[] = [];
  const perItem = new Map<string, Range[]>();
  for (const element of root.querySelectorAll<HTMLElement>("[data-message-id]")) {
    const id = element.dataset.messageId!;
    const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      if (node.parentElement?.closest("[data-message-id]") !== element) continue;
      const text = (node.nodeValue ?? "").toLocaleLowerCase("nb-NO");
      for (let at = text.indexOf(term); at >= 0; at = text.indexOf(term, at + term.length)) {
        const range = document.createRange();
        range.setStart(node, at);
        range.setEnd(node, Math.min(at + term.length, node.nodeValue!.length));
        ranges.push(range);
        perItem.set(id, [...perItem.get(id) ?? [], range]);
      }
    }
  }
  const itemRanges = activeItem ? perItem.get(activeItem) ?? [] : [];
  const active = itemRanges[Math.min(activeOccurrence, itemRanges.length - 1)] ?? null;
  highlights.set("thread-find", new Highlight!(...ranges.filter((range) => range !== active)));
  if (active) highlights.set("thread-find-active", new Highlight!(active));
  else highlights.delete("thread-find-active");
  return active;
}
