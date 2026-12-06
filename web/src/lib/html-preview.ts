// The sandboxed HTML/SVG preview document: static by default, with navigation and embedding stripped in every mode.
// Pure module (no JSX) so it can be unit-tested in Node.
import { normalizeLanguage } from "./highlight.ts";

export type ColorScheme = "light" | "dark";

/**
 * Design tokens for previews, so inline charts and mock-ups can match the app with
 * `var(--background)`, `var(--card)`, `var(--accent)` and friends. Names follow the common
 * shadcn convention; values mirror theme.css for obsidian (dark) and paper (light).
 */
export function previewThemeTokens(scheme: ColorScheme): Record<string, string> {
  const dark = scheme === "dark";
  return {
    "--background": dark ? "#111114" : "#ffffff",
    "--foreground": dark ? "#f4f4f5" : "#09090b",
    "--card": dark ? "#18181b" : "#fbfbfc",
    "--card-foreground": dark ? "#f4f4f5" : "#09090b",
    // App aliases (theme.css names): --bg, --surface and --text, with --muted as the quiet text colour.
    "--bg": dark ? "#111114" : "#ffffff",
    "--surface": dark ? "#18181b" : "#fbfbfc",
    "--text": dark ? "#f4f4f5" : "#09090b",
    "--muted": dark ? "#a1a1aa" : "#52525b",
    "--muted-foreground": dark ? "#a1a1aa" : "#52525b",
    "--muted-background": dark ? "#1e1e22" : "#f1f1f4",
    "--border": dark ? "rgb(255 255 255 / 10%)" : "rgb(9 9 11 / 11%)",
    "--accent": dark ? "#3b82f6" : "#2563eb",
    "--accent-foreground": "#ffffff",
    "--primary": dark ? "#3b82f6" : "#2563eb",
    "--primary-foreground": "#ffffff",
    "--ring": dark ? "#60a5fa" : "#2563eb",
    "--success": dark ? "#34d399" : "#047857",
    "--warning": dark ? "#fbbf24" : "#b45309",
    "--danger": dark ? "#fca5a5" : "#b91c1c",
    "--chart-1": dark ? "#60a5fa" : "#2563eb",
    "--chart-2": dark ? "#34d399" : "#059669",
    "--chart-3": dark ? "#fbbf24" : "#d97706",
    "--chart-4": dark ? "#f472b6" : "#db2777",
    "--chart-5": dark ? "#a78bfa" : "#7c3aed",
    "--radius": "10px",
    "--font-sans": "Inter, Geist, system-ui, sans-serif",
    "--font-mono": "\"JetBrains Mono\", ui-monospace, monospace",
  };
}

/** Elements a preview must never contain: they navigate, refresh, embed other documents or retarget URLs. */
const BLOCKED_PREVIEW_ELEMENTS = "meta[http-equiv], base, iframe, frame, frameset, object, embed, portal, template, link, noscript";
/** Elements kept for their content but stripped of their navigation (links and forms). */
const UNWRAPPED_PREVIEW_ELEMENTS = "a, area, form";
const NAVIGATION_ATTRIBUTES = ["target", "action", "formaction", "formtarget", "ping", "srcdoc", "http-equiv"];
/** In-document references (`<use href="#icon">`, gradients) keep working; every other `href` is dropped. */
const LOCAL_REFERENCE = /^\s*#/;

/**
 * Removes navigation and embedding from untrusted preview markup in both the static and the script mode:
 * `<meta http-equiv>` (refresh), `<base>`, nested frames, plugins, links and forms. A prompt-injected page then
 * cannot start a zero-click request, redirect the frame or embed another document. Uses the DOM in the browser;
 * the string fallback (tests, workers) removes the same elements conservatively.
 */
export function sanitizePreviewMarkup(markup: string): string {
  if (typeof document !== "undefined" && typeof document.createElement === "function") {
    const template = document.createElement("template");
    template.innerHTML = markup;
    for (const element of template.content.querySelectorAll(BLOCKED_PREVIEW_ELEMENTS)) element.remove();
    for (const element of template.content.querySelectorAll(UNWRAPPED_PREVIEW_ELEMENTS)) {
      while (element.firstChild) element.before(element.firstChild);
      element.remove();
    }
    for (const element of template.content.querySelectorAll("*")) {
      for (const name of NAVIGATION_ATTRIBUTES) element.removeAttribute(name);
      for (const name of ["href", "xlink:href"]) {
        const value = element.getAttribute(name);
        if (value !== null && !LOCAL_REFERENCE.test(value)) element.removeAttribute(name);
      }
    }
    return template.innerHTML;
  }
  return markup
    .replace(/<(iframe|frame|frameset|object|portal|template|noscript)\b[\s\S]*?<\/\1\s*>/gi, "")
    .replace(/<(meta|base|iframe|frame|frameset|object|embed|portal|template|link|noscript)\b[^>]*>/gi, "")
    .replace(/<\/?(a|area|form)\b[^>]*>/gi, "")
    .replace(/\s(target|action|formaction|formtarget|ping|srcdoc|http-equiv)\s*=\s*("[^"]*"|'[^']*'|[^\s>]+)/gi, "")
    .replace(/\s((?:xlink:)?href)\s*=\s*("(?!\s*#)[^"]*"|'(?!\s*#)[^']*'|(?!["'#])[^\s>]+)/gi, "");
}

/**
 * The document for a sandboxed preview. Static by default: `script-src 'none'` and an empty `sandbox`, so an
 * agent's HTML renders without running code. `staticPreview = false` is only used after the user explicitly
 * clicks «Kjør skript»; the frame then runs with `allow-scripts` but still without `allow-same-origin`, so it has
 * an opaque origin, the CSP blocks every network request, and the only message it sends is its height.
 */
export function buildPreviewDocument(code: string, lang: string, scheme: ColorScheme, staticPreview = true) {
  const svg = normalizeLanguage(lang) === "svg";
  const tokens = Object.entries(previewThemeTokens(scheme)).map(([name, value]) => `${name}:${value}`).join(";");
  const head = [
    '<base target="_blank">',
    "<meta charset=\"utf-8\">",
    `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src ${staticPreview ? "'none'" : "'unsafe-inline'"}; img-src data: blob:; font-src data:; media-src data: blob:; base-uri 'none'; form-action 'none'">`,
    "<meta name=\"referrer\" content=\"no-referrer\">",
    `<style>:root{color-scheme:${scheme};${tokens}}html,body{margin:0;height:auto}body{padding:16px;font:14px/1.55 var(--font-sans);`
      + "background:var(--background);color:var(--foreground)}"
      + (svg ? "body{display:flex;justify-content:center;align-items:center;min-height:120px}svg{max-width:100%;height:auto}" : "")
      + "img,video,canvas{max-width:100%}</style>",
    staticPreview ? "" : "<script>(()=>{let last=0;const post=()=>{const b=document.body;if(!b)return;const h=Math.ceil(b.getBoundingClientRect().height);"
      + "if(h!==last){last=h;parent.postMessage({agenticPreviewHeight:h},\"*\")}};"
      + "new ResizeObserver(post).observe(document.documentElement);addEventListener(\"DOMContentLoaded\",()=>{post();"
      + "new ResizeObserver(post).observe(document.body)});addEventListener(\"load\",post)})()</script>",
  ].join("");
  const body = sanitizePreviewMarkup(code.replace(/^\s*<!doctype[^>]*>/i, ""));
  return `<!doctype html><html><head>${head}</head><body>${body}</body></html>`;
}

/** The iframe `sandbox` value: empty (no scripts, opaque origin) unless the user opted in to scripts. */
export function previewSandbox(scripts: boolean) {
  return scripts ? "allow-scripts" : "";
}

/** Frames report their own height; keep it between 120 and 680 px so a runaway page cannot take over the chat. */
export function clampPreviewHeight(value: number) {
  return Math.min(680, Math.max(120, Math.ceil(value)));
}
