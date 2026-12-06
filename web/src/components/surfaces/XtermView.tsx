import { useEffect, useImperativeHandle, useRef, type Ref } from "react";
import type { ITheme, Terminal } from "@xterm/xterm";
import type { FitAddon } from "@xterm/addon-fit";
import "@xterm/xterm/css/xterm.css";
import "./xterm-view.css";
import {
  buildXtermTheme, clipboardChord, isDarkColor, safeTerminalLink, terminalFontFamily, terminalFontSize, toHexColor, XTERM_TOKENS,
  type ThemeVars,
} from "../../lib/xterm-theme.ts";

export {
  buildXtermTheme, clipboardChord, safeTerminalLink, terminalFontFamily, terminalFontSize, type ThemeVars, type XtermThemeColors,
} from "../../lib/xterm-theme.ts";

/** Imperative handle: output goes straight into xterm's buffer, never through React state. */
export interface XtermViewHandle {
  /** Writes raw PTY output (ANSI included). Chunks written before xterm has loaded are buffered. */
  write(chunk: string): void;
  /** Clears the scrollback and the viewport, keeping the prompt line. */
  clear(): void;
  /** Full terminal reset (modes, colours, buffer). */
  reset(): void;
  focus(): void;
  /** Re-measures the container and reports the new size through `onResize`. */
  fit(): void;
}

export interface XtermViewProps {
  ref?: Ref<XtermViewHandle>;
  /** Raw keystrokes and pastes for the PTY: arrows, Tab, Ctrl+C (`\x03`), Ctrl+R, bracketed paste… */
  onInput: (data: string) => void;
  /** Called after every fit with the new grid size; wire it to the session's `terminal.resize` (PTY TIOCSWINSZ). */
  onResize?: (cols: number, rows: number) => void;
  /** Output to replay on mount (the server's buffered tail after a reload or reconnect). */
  initialOutput?: string;
  /** False while the surface is hidden: fitting is skipped and resumes when it becomes visible. */
  active?: boolean;
  /** Focus the terminal on mount and whenever it becomes active. */
  autoFocus?: boolean;
  scrollback?: number;
  ariaLabel?: string;
  className?: string;
}

const RESIZE_DEBOUNCE_MS = 60;
const OBSERVED_ATTRIBUTES = ["data-theme", "data-theme-preset", "data-preset", "data-font-size", "style", "class"];

/** Resolves a colour token through a probe element and normalizes it to hex via a 1×1 canvas (handles oklch, light-dark()). */
function createColorResolver(host: HTMLElement) {
  const probe = document.createElement("span");
  probe.setAttribute("aria-hidden", "true");
  probe.style.cssText = "position:absolute;width:0;height:0;overflow:hidden;visibility:hidden;pointer-events:none";
  host.appendChild(probe);
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = 1;
  const context = canvas.getContext("2d", { willReadFrequently: true });
  const resolveColor = (token: string) => {
    probe.style.color = "";
    probe.style.color = `var(--${token})`;
    // An undefined property leaves the colour inherited; compare against an impossible sentinel to detect it.
    const value = getComputedStyle(probe).color;
    probe.style.color = `var(--${token}, rgb(1, 2, 3))`;
    if (getComputedStyle(probe).color === "rgb(1, 2, 3)") return undefined;
    const hex = toHexColor(value);
    if (hex.startsWith("#") || !context) return hex;
    context.clearRect(0, 0, 1, 1);
    context.fillStyle = "#000";
    context.fillStyle = value;
    context.fillRect(0, 0, 1, 1);
    const [r, g, b, a] = context.getImageData(0, 0, 1, 1).data;
    return toHexColor(`rgba(${r}, ${g}, ${b}, ${a / 255})`);
  };
  const readFont = () => {
    probe.style.fontFamily = "var(--font-mono, var(--app-mono-font, monospace))";
    probe.style.fontSize = "var(--mono-font-size, 0.78125rem)";
    const style = getComputedStyle(probe);
    return { family: terminalFontFamily(style.fontFamily), size: terminalFontSize(style.fontSize) };
  };
  return { resolveColor, readFont, dispose: () => probe.remove() };
}

function readTheme(resolver: ReturnType<typeof createColorResolver>): { theme: ITheme; font: { family: string; size: number } } {
  const vars: ThemeVars = {};
  for (const token of XTERM_TOKENS) {
    const value = resolver.resolveColor(token);
    if (value) vars[token] = value;
  }
  const background = vars["term-bg"] ?? vars.bg ?? vars.surface;
  const dark = background ? isDarkColor(background) : matchMedia("(prefers-color-scheme: dark)").matches;
  return { theme: buildXtermTheme(vars, dark), font: resolver.readFont() };
}

/**
 * A real, interactive terminal backed by xterm.js: keystrokes stream raw to the PTY, so full-screen programs
 * (vim, htop, less, `git add -p`) and readline features (Tab, Ctrl+R, arrows) work natively. Colours and fonts
 * follow the active theme tokens and update live when the theme, preset, accent or font size changes.
 */
export function XtermView({
  ref, onInput, onResize, initialOutput, active = true, autoFocus = false, scrollback = 5000, ariaLabel = "Terminal", className,
}: XtermViewProps) {
  const host = useRef<HTMLDivElement>(null);
  const terminal = useRef<Terminal | null>(null);
  const fitAddon = useRef<FitAddon | null>(null);
  const pending = useRef<string[]>(initialOutput ? [initialOutput] : []);
  const callbacks = useRef({ onInput, onResize });
  callbacks.current = { onInput, onResize };
  const activeRef = useRef(active);
  activeRef.current = active;
  const lastSize = useRef("");

  const fit = () => {
    const term = terminal.current;
    const element = host.current;
    if (!term || !fitAddon.current || !element || !activeRef.current || !element.offsetWidth || !element.offsetHeight) return;
    try { fitAddon.current.fit(); } catch { return; /* Not measurable yet (renderer still initialising). */ }
    const size = `${term.cols}x${term.rows}`;
    if (size !== lastSize.current) {
      lastSize.current = size;
      callbacks.current.onResize?.(term.cols, term.rows);
    }
  };

  useImperativeHandle(ref, () => ({
    write(chunk: string) {
      if (!chunk) return;
      if (terminal.current) terminal.current.write(chunk);
      else pending.current.push(chunk);
    },
    clear() {
      if (terminal.current) terminal.current.clear();
      else pending.current = [];
    },
    reset() {
      if (terminal.current) terminal.current.reset();
      else pending.current = [];
    },
    focus() { terminal.current?.focus(); },
    fit,
  }), []);

  useEffect(() => {
    const element = host.current;
    if (!element) return;
    let disposed = false;
    let cleanup = () => {};
    // xterm touches `window` at import time and is large: load it on mount so SSR and the main bundle stay lean.
    void Promise.all([import("@xterm/xterm"), import("@xterm/addon-fit"), import("@xterm/addon-web-links")])
      .then(([{ Terminal: XTerm }, { FitAddon: Fit }, { WebLinksAddon }]) => {
        if (disposed) return;
        const resolver = createColorResolver(element);
        const initial = readTheme(resolver);
        const term = new XTerm({
          allowProposedApi: false,
          cursorBlink: true,
          convertEol: false,
          fontFamily: initial.font.family,
          fontSize: initial.font.size,
          lineHeight: 1.25,
          scrollback,
          theme: initial.theme,
          macOptionIsMeta: true,
          rightClickSelectsWord: false,
        });
        const fitter = new Fit();
        term.loadAddon(fitter);
        term.loadAddon(new WebLinksAddon((event, uri) => {
          const href = safeTerminalLink(uri);
          if (!href) return;
          event.preventDefault();
          window.open(href, "_blank", "noopener,noreferrer");
        }));
        const mac = /mac|iphone|ipad/i.test(navigator.platform || navigator.userAgent);
        term.attachCustomKeyEventHandler((event) => {
          const chord = clipboardChord(event, mac);
          if (chord === "copy") {
            // Ctrl+Shift+C would otherwise open the inspector; with no selection it is a no-op, never SIGINT.
            event.preventDefault();
            if (term.hasSelection()) void navigator.clipboard?.writeText(term.getSelection()).catch(() => {});
            return false;
          }
          // Let the browser fire its native paste event, which xterm turns into (bracketed) input.
          if (chord === "paste") return false;
          return true;
        });
        term.open(element);
        terminal.current = term;
        fitAddon.current = fitter;
        const input = term.onData((data) => callbacks.current.onInput(data));
        for (const chunk of pending.current.splice(0)) term.write(chunk);
        fit();
        if (autoFocus && activeRef.current) term.focus();

        let timer: ReturnType<typeof setTimeout> | undefined;
        const resize = new ResizeObserver(() => {
          clearTimeout(timer);
          timer = setTimeout(fit, RESIZE_DEBOUNCE_MS);
        });
        resize.observe(element);

        let frame = 0;
        const retheme = () => {
          cancelAnimationFrame(frame);
          frame = requestAnimationFrame(() => {
            const next = readTheme(resolver);
            term.options.theme = next.theme;
            if (term.options.fontFamily !== next.font.family) term.options.fontFamily = next.font.family;
            if (term.options.fontSize !== next.font.size) term.options.fontSize = next.font.size;
            fit();
          });
        };
        const mutations = new MutationObserver(retheme);
        mutations.observe(document.documentElement, { attributes: true, attributeFilter: OBSERVED_ATTRIBUTES });
        const scheme = matchMedia("(prefers-color-scheme: dark)");
        scheme.addEventListener("change", retheme);
        void document.fonts?.ready.then(() => { if (!disposed) retheme(); });

        cleanup = () => {
          clearTimeout(timer);
          cancelAnimationFrame(frame);
          resize.disconnect();
          mutations.disconnect();
          scheme.removeEventListener("change", retheme);
          input.dispose();
          resolver.dispose();
          term.dispose();
          terminal.current = null;
          fitAddon.current = null;
        };
      })
      .catch((error) => console.error("Kunne ikke laste terminalen", error));
    return () => {
      disposed = true;
      cleanup();
    };
  }, [scrollback]);

  // A hidden surface measures as 0×0; refit and refocus once it is shown again.
  useEffect(() => {
    if (!active) return;
    const frame = requestAnimationFrame(() => {
      fit();
      if (autoFocus) terminal.current?.focus();
    });
    return () => cancelAnimationFrame(frame);
  }, [active, autoFocus]);

  return <div
    className={["t3-xterm", className].filter(Boolean).join(" ")}
    data-shortcut-scope=""
    role="group"
    aria-label={ariaLabel}
    // Keys typed into the terminal belong to the shell: Escape, Enter and app shortcuts must not reach the
    // composer, timeline or panel handlers listening further up.
    onKeyDown={(event) => event.stopPropagation()}
    onKeyUp={(event) => event.stopPropagation()}
  >
    <div ref={host} className="t3-xterm-host" />
  </div>;
}
