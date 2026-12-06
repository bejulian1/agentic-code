import { useEffect, useRef, useState, type RefObject } from "react";
import { createPortal } from "react-dom";
import { Quote } from "lucide-react";
import { citableText, citeButtonPosition, type CitePosition } from "../lib/cite-selection.ts";
import { requestCitation } from "../lib/composer-commands.ts";

const BUTTON = { width: 76, height: 28 };

/**
 * The floating «❝ Siter» pill over text selected in a chat message. Clicking it hands the text to the composer
 * as a citation (see COMPOSER_CITE_EVENT), clears the selection and focuses the message field.
 */
export function CiteSelectionButton({ container, enabled = true }: { container: RefObject<HTMLElement | null>; enabled?: boolean }) {
  const [state, setState] = useState<{ text: string; position: CitePosition } | null>(null);
  const pointerDown = useRef(false);
  const frame = useRef(0);

  useEffect(() => {
    if (!enabled) { setState(null); return; }
    const box = container.current;
    function measure() {
      cancelAnimationFrame(frame.current);
      frame.current = requestAnimationFrame(() => {
        const root = container.current;
        const selection = document.getSelection();
        const text = pointerDown.current ? null : citableText(selection, root);
        if (!text || !root || !selection?.rangeCount) { setState(null); return; }
        const range = selection.getRangeAt(0);
        let rect: DOMRect | undefined = range.getBoundingClientRect();
        if (!rect.width && !rect.height) rect = range.getClientRects()[0];
        if (!rect) { setState(null); return; }
        const bounds = root.getBoundingClientRect();
        const position = citeButtonPosition(rect, {
          top: Math.max(bounds.top, 0), bottom: Math.min(bounds.bottom, window.innerHeight),
          left: Math.max(bounds.left, 0), right: Math.min(bounds.right, window.innerWidth),
        }, BUTTON);
        setState(position ? { text, position } : null);
      });
    }
    const down = (event: PointerEvent) => {
      if ((event.target as Element | null)?.closest?.("[data-cite-button]")) return;
      pointerDown.current = true;
      setState(null);
    };
    const up = () => { if (pointerDown.current) { pointerDown.current = false; measure(); } };
    const escape = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || !document.querySelector("[data-cite-button]")) return;
      // Captured first, so Escape only hides the pill and does not also stop the running turn.
      event.preventDefault();
      setState(null);
    };
    document.addEventListener("selectionchange", measure);
    document.addEventListener("pointerdown", down, true);
    document.addEventListener("pointerup", up, true);
    document.addEventListener("keydown", escape, true);
    box?.addEventListener("scroll", measure, { passive: true });
    window.addEventListener("resize", measure);
    return () => {
      cancelAnimationFrame(frame.current);
      document.removeEventListener("selectionchange", measure);
      document.removeEventListener("pointerdown", down, true);
      document.removeEventListener("pointerup", up, true);
      document.removeEventListener("keydown", escape, true);
      box?.removeEventListener("scroll", measure);
      window.removeEventListener("resize", measure);
    };
  }, [container, enabled]);

  if (!state || typeof document === "undefined") return null;
  return createPortal(
    <button type="button" data-cite-button="" data-shortcut-scope="" data-placement={state.position.placement}
      className="t3-cite-button" style={{ top: state.position.top, left: state.position.left }}
      title="Siter det markerte i meldingsfeltet" aria-label="Siter markert tekst"
      onMouseDown={(event) => event.preventDefault()} onPointerDown={(event) => event.preventDefault()}
      onClick={() => {
        requestCitation(state.text);
        document.getSelection()?.removeAllRanges();
        setState(null);
      }}>
      <Quote size={13} aria-hidden="true" />Siter
    </button>,
    document.body,
  );
}
