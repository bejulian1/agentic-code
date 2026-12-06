import { useEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type PointerEvent as ReactPointerEvent } from "react";
import type { ProjectAction } from "../../../shared/protocol.ts";
import { TerminalSurface } from "./surfaces/TerminalSurface.tsx";
import "./bottom-terminal-drawer.css";

/** Smallest drawer height in px, and the largest share of the viewport it may take. */
export const DRAWER_HEIGHT = { min: 180, maxRatio: 0.55, default: 280, step: 24 } as const;
const HEIGHT_KEY = "agentic.bottomTerminal.height";
const OPEN_KEY = "agentic.bottomTerminal.open";

/** Clamps a drawer height to 180 px … 55 % of the viewport (the minimum wins on very short windows). */
export function clampDrawerHeight(height: number, viewport: number) {
  const max = Math.max(DRAWER_HEIGHT.min, Math.floor(viewport * DRAWER_HEIGHT.maxRatio));
  const wanted = Number.isNaN(height) ? DRAWER_HEIGHT.default : height;
  return Math.round(Math.min(max, Math.max(DRAWER_HEIGHT.min, wanted)));
}

/** Keyboard resizing for the separator: arrows step, Shift steps ×4, Home/End jump to the limits. */
export function drawerHeightForKey(key: string, shift: boolean, height: number, viewport: number): number | null {
  const step = DRAWER_HEIGHT.step * (shift ? 4 : 1);
  switch (key) {
    case "ArrowUp": return clampDrawerHeight(height + step, viewport);
    case "ArrowDown": return clampDrawerHeight(height - step, viewport);
    case "Home": return clampDrawerHeight(Number.POSITIVE_INFINITY, viewport);
    case "End": return DRAWER_HEIGHT.min;
    default: return null;
  }
}

function viewportHeight() {
  return typeof window === "undefined" ? 900 : window.innerHeight;
}

function readStored(key: string) {
  try { return globalThis.localStorage?.getItem(key) ?? null; } catch { return null; }
}

function writeStored(key: string, value: string) {
  try { globalThis.localStorage?.setItem(key, value); } catch { /* private mode */ }
}

export function readDrawerHeight() {
  const stored = Number(readStored(HEIGHT_KEY));
  return clampDrawerHeight(stored > 0 ? stored : DRAWER_HEIGHT.default, viewportHeight());
}

/** Whether the bottom terminal was open when the app was last used (per device). */
export function readDrawerOpen() {
  return readStored(OPEN_KEY) === "1";
}

export function writeDrawerOpen(open: boolean) {
  writeStored(OPEN_KEY, open ? "1" : "0");
}

/**
 * T3's «Bunnterminal»: an interactive shell docked under the composer. The top edge drags (or arrow keys) to
 * resize between 180 px and 55 % of the window, and the height is remembered. It is its own shortcut scope, so
 * Escape, Enter and app shortcuts typed into the shell never reach the composer or the timeline.
 */
export function BottomTerminalDrawer({ projectId, threadId, actions, onClose }: {
  projectId: string; threadId?: string; actions: readonly ProjectAction[]; onClose: () => void;
}) {
  const [height, setHeight] = useState(readDrawerHeight);
  const drag = useRef<{ y: number; height: number } | null>(null);
  const root = useRef<HTMLElement>(null);

  const apply = (value: number) => {
    const next = clampDrawerHeight(value, viewportHeight());
    setHeight(next);
    writeStored(HEIGHT_KEY, String(next));
  };

  useEffect(() => {
    const refit = () => setHeight((current) => clampDrawerHeight(current, viewportHeight()));
    window.addEventListener("resize", refit);
    return () => window.removeEventListener("resize", refit);
  }, []);

  useEffect(() => () => { delete document.documentElement.dataset.resizing; }, []);

  function startDrag(event: ReactPointerEvent<HTMLDivElement>) {
    event.preventDefault();
    event.currentTarget.setPointerCapture(event.pointerId);
    drag.current = { y: event.clientY, height };
    document.documentElement.dataset.resizing = "row";
  }

  function endDrag() {
    drag.current = null;
    delete document.documentElement.dataset.resizing;
  }

  function onKey(event: ReactKeyboardEvent<HTMLDivElement>) {
    const next = drawerHeightForKey(event.key, event.shiftKey, height, viewportHeight());
    if (next === null) return;
    event.preventDefault();
    apply(next);
  }

  return <section ref={root} className="t3-bottom-terminal" aria-label="Bunnterminal" data-shortcut-scope="" style={{ height }}
    onKeyDown={(event) => {
      // Keys belong to the shell or the drawer's own controls; Escape never stops a turn or closes a card from here.
      event.stopPropagation();
    }}>
    <div role="separator" aria-orientation="horizontal" aria-label="Endre høyden på bunnterminalen" tabIndex={0}
      aria-valuemin={DRAWER_HEIGHT.min} aria-valuemax={clampDrawerHeight(Number.POSITIVE_INFINITY, viewportHeight())} aria-valuenow={height}
      className="t3-bottom-terminal-handle"
      onPointerDown={startDrag}
      onPointerMove={(event) => { if (drag.current) apply(drag.current.height + drag.current.y - event.clientY); }}
      onPointerUp={endDrag} onPointerCancel={endDrag} onLostPointerCapture={endDrag}
      onDoubleClick={() => apply(DRAWER_HEIGHT.default)} onKeyDown={onKey} />
    <TerminalSurface projectId={projectId} threadId={threadId} actions={actions} active variant="drawer" onClose={onClose} />
  </section>;
}
