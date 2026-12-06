import { useEffect, useRef, useState, useSyncExternalStore, type CSSProperties, type KeyboardEvent as ReactKeyboardEvent, type RefObject } from "react";
import {
  activeMinimapIndex, fisheyeWidths, MINIMAP_MIN_TURNS, MINIMAP_MIN_VIEWPORT, MINIMAP_ROW, minimapLayout, type MinimapEntry,
} from "../lib/timeline-minimap.ts";
import "./timeline-minimap.css";

export {
  activeMinimapIndex, fisheyeFactor, fisheyeWidths, minimapEntries, MINIMAP_MIN_TURNS, plainPreview, type MinimapEntry,
} from "../lib/timeline-minimap.ts";

const WIDE_QUERY = `(min-width: ${MINIMAP_MIN_VIEWPORT}px)`;

function subscribeWide(onChange: () => void) {
  if (typeof matchMedia !== "function") return () => {};
  const query = matchMedia(WIDE_QUERY);
  query.addEventListener("change", onChange);
  return () => query.removeEventListener("change", onChange);
}

/** True on desktop-width viewports; false during SSR and on phones. */
export function useWideViewport() {
  return useSyncExternalStore(subscribeWide, () => typeof matchMedia === "function" && matchMedia(WIDE_QUERY).matches, () => false);
}

function reducedMotion() {
  return typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches;
}

export interface TimelineMinimapProps {
  entries: readonly MinimapEntry[];
  /** The scrolling timeline that holds the user messages (`[data-message-id]`). */
  scroller: RefObject<HTMLElement | null>;
  /** Forces the minimap on regardless of the viewport (tests and previews). */
  force?: boolean;
}

/**
 * The T3 message minimap in the chat's left margin: a dash per prompt with the turn being read lit up. Hovering
 * swells the nearby dashes in a fisheye wave and shows the prompt (bold) with the start of the answer; a click
 * scrolls smoothly to that message. Hidden below four prompts and on narrow viewports.
 */
export function TimelineMinimap({ entries: all, scroller, force = false }: TimelineMinimapProps) {
  const wide = useWideViewport();
  const [active, setActive] = useState(-1);
  const [hovered, setHovered] = useState<number | null>(null);
  const [available, setAvailable] = useState(0);
  const nav = useRef<HTMLElement>(null);
  const shown = (force || wide) && all.length >= MINIMAP_MIN_TURNS;
  // Rows shrink as prompts pile up; past what fits, the oldest drop off so the newest are never clipped.
  const layout = minimapLayout(all.length, available);
  const entries = layout.start ? all.slice(layout.start) : all;
  const ids = entries.map((entry) => entry.id).join("\n");

  useEffect(() => {
    const box = scroller.current;
    if (!shown || !box) return;
    let frame = 0;
    const measure = () => {
      frame = 0;
      // The container query hides the rail in a narrow chat column: no layout reads for an invisible rail.
      if (!nav.current || !nav.current.getClientRects().length) return;
      const outer = box.getBoundingClientRect();
      setAvailable(Math.max(0, outer.height - 48));
      // One query for all messages instead of one per prompt.
      const nodes = new Map<string, Element>();
      for (const node of box.querySelectorAll("[data-message-id]")) nodes.set(node.getAttribute("data-message-id") ?? "", node);
      const tops = ids.split("\n").map((id) => {
        const node = nodes.get(id);
        return node ? node.getBoundingClientRect().top - outer.top : null;
      });
      setActive(activeMinimapIndex(tops, outer.height));
    };
    const schedule = () => { if (!frame) frame = requestAnimationFrame(measure); };
    measure();
    box.addEventListener("scroll", schedule, { passive: true });
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(schedule);
    observer?.observe(box);
    if (nav.current) observer?.observe(nav.current);
    return () => { cancelAnimationFrame(frame); box.removeEventListener("scroll", schedule); observer?.disconnect(); };
  }, [shown, ids, scroller]);

  useEffect(() => { if (hovered !== null && hovered >= entries.length) setHovered(null); }, [entries.length, hovered]);

  if (!shown) return null;

  const widths = fisheyeWidths(entries.length, hovered);
  const card = hovered !== null ? entries[hovered] : undefined;
  const row = layout.row;

  function go(index: number) {
    const box = scroller.current;
    const entry = entries[index];
    const node = entry && box?.querySelector<HTMLElement>(`[data-message-id="${CSS.escape(entry.id)}"]`);
    if (!box || !node) return;
    const top = box.scrollTop + node.getBoundingClientRect().top - box.getBoundingClientRect().top - 24;
    box.scrollTo({ top: Math.max(0, top), behavior: reducedMotion() ? "auto" : "smooth" });
    setActive(index);
  }

  function keys(event: ReactKeyboardEvent<HTMLElement>) {
    const step = event.key === "ArrowDown" ? 1 : event.key === "ArrowUp" ? -1 : 0;
    const edge = event.key === "Home" ? 0 : event.key === "End" ? entries.length - 1 : -1;
    if (!step && edge < 0) {
      if (event.key === "Escape" && hovered !== null) { event.stopPropagation(); setHovered(null); (event.target as HTMLElement).blur(); }
      return;
    }
    event.preventDefault();
    const buttons = [...(nav.current?.querySelectorAll<HTMLButtonElement>("button") ?? [])];
    const current = buttons.indexOf(document.activeElement as HTMLButtonElement);
    const next = edge >= 0 ? edge : Math.min(entries.length - 1, Math.max(0, (current < 0 ? Math.max(0, active) : current) + step));
    buttons[next]?.focus();
  }

  return <nav ref={nav} className="t3-minimap" aria-label="Meldingsoversikt" data-hovered={hovered !== null || undefined}
    style={{ "--minimap-row": `${row}px` } as CSSProperties} data-compact={row < MINIMAP_ROW.max || undefined}
    onMouseLeave={() => setHovered(null)} onKeyDown={keys}
    onBlur={(event) => { if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setHovered(null); }}>
    <ol className="t3-minimap-list">
      {entries.map((entry, index) => <li key={entry.id}>
        <button type="button" className="t3-minimap-row" aria-current={index === active ? "location" : undefined}
          aria-label={`Gå til melding ${index + 1 + layout.start}: ${entry.prompt}`} tabIndex={index === Math.max(0, active) ? 0 : -1}
          onMouseEnter={() => setHovered(index)} onFocus={() => setHovered(index)} onClick={() => go(index)}>
          <span aria-hidden="true" className="t3-minimap-dash" style={{ width: widths[index] } as CSSProperties} />
        </button>
      </li>)}
    </ol>
    {card && <div className="t3-minimap-card" role="tooltip" aria-hidden="true" style={{ top: (hovered ?? 0) * row + row / 2 }}>
      <p className="t3-minimap-prompt">{card.prompt}</p>
      {card.preview && <p className="t3-minimap-preview">{card.preview}</p>}
    </div>}
  </nav>;
}
