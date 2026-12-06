// Markdown for assistant and user messages: GFM tables, task lists, callouts, KaTeX maths,
// Mermaid diagrams, host-aware links and code blocks with colours, copy and a sandboxed
// HTML/SVG preview. Message text is untrusted. It is only ever rendered as React text, except
// KaTeX output (rendered with trust: false), Mermaid SVG (securityLevel "strict", sanitised by
// Mermaid) and the bundled brand and file-type marks.
import {
  createContext, memo, useContext, useEffect, useMemo, useRef, useState, useSyncExternalStore, type CSSProperties, type ReactNode, type RefObject,
} from "react";
import katex from "katex";
import {
  BookOpen, Braces, Check, CirclePlay, Code, Copy, Database, Expand, Eye, ExternalLink, FileCode, FileCode2, FileDiff, FileText, Globe,
  Image, Info, Lightbulb, Mail, MessageSquareWarning, OctagonAlert, Package, Palette, Server, Shapes, Sigma, Terminal,
  TriangleAlert, Workflow, X, type LucideIcon,
} from "lucide-react";
import { highlight, languageLabel, normalizeLanguage } from "../lib/highlight.ts";
import { buildPreviewDocument, clampPreviewHeight, previewSandbox, type ColorScheme } from "../lib/html-preview.ts";
import { classifyLink, hostMonogram, looksLikeFilePath, referenceLabel, safeUrl, shortUrl, siteMarkFor, type LinkInfo } from "../lib/links.ts";
import { cachedMermaid, isMermaidLanguage, renderMermaid, type MermaidResult } from "../lib/mermaid.ts";
import { AgentBrandIcon, GitHostBrandIcon, SiteOrStackIcon } from "./BrandIcons.tsx";
import type { AgentBrandId } from "../../../shared/agents.ts";
import { FileTypeIcon } from "./FileTypeIcon.tsx";
import { parseFileLineReference, type FileLineReference } from "../lib/file-editor.ts";

export { buildPreviewDocument, clampPreviewHeight, previewSandbox, previewThemeTokens, sanitizePreviewMarkup } from "../lib/html-preview.ts";

if (import.meta.env) void import("katex/dist/katex.min.css");

/* ------------------------------------------------------------------ settings */

export interface MarkdownOptions {
  /** Render $…$, $$…$$, \(…\) and \[…\] with KaTeX. Off: the dollar signs stay plain text. */
  math: boolean;
}

const defaultOptions: MarkdownOptions = { math: true };
const MarkdownSettingsContext = createContext<MarkdownOptions>(defaultOptions);

/** Message rendering preferences (Innstillinger › Utseende) for every Markdown below it. */
export function MarkdownSettings({ math, children }: { math: boolean; children?: ReactNode }) {
  const value = useMemo(() => ({ math }), [math]);
  return <MarkdownSettingsContext value={value}>{children}</MarkdownSettingsContext>;
}

/* ------------------------------------------------------------------ file links */

/** Opens a workspace file reference (`src/app.ts:42`) from a message; absent outside a workspace. */
export type OpenFileReference = (reference: FileLineReference) => void;
const FileLinkContext = createContext<OpenFileReference | null>(null);

/** Makes `file.ts:42` code spans and relative file links in the Markdown below it open the file at that line. */
export function FileLinks({ onOpen, children }: { onOpen: OpenFileReference | null; children?: ReactNode }) {
  return <FileLinkContext value={onOpen}>{children}</FileLinkContext>;
}

/**
 * The workspace-relative path of a reference, or null when it points outside the workspace. Absolute paths under
 * `root` become relative; other absolute paths, `..` and home paths are refused.
 */
export function workspaceRelativePath(path: string, root: string | null | undefined) {
  let value = path.replace(/\\/g, "/").replace(/^\.\//, "");
  const base = root?.replace(/\\/g, "/").replace(/\/+$/, "");
  if (base && (value === base || value.startsWith(`${base}/`))) value = value.slice(base.length + 1);
  if (!value || value.startsWith("/") || /^[A-Za-z]:\//.test(value) || value.startsWith("~")) return null;
  if (value.split("/").some((part) => !part || part === "..")) return null;
  return value;
}

/** A file reference rendered as a button that opens the file; plain content when no workspace handles it. */
function FileReference({ reference, children, code = false }: { reference: FileLineReference; children: ReactNode; code?: boolean }) {
  const open = useContext(FileLinkContext);
  if (!open) return <>{children}</>;
  const where = reference.line ? ` på linje ${reference.line}${reference.endLine ? `–${reference.endLine}` : ""}` : "";
  return <button type="button" className={code ? "md-file-ref md-file-ref-code" : "md-file-ref"} title={`Åpne ${reference.path}${where}`}
    onClick={(event) => { event.preventDefault(); open(reference); }}>{children}</button>;
}

/* ------------------------------------------------------------------ colour scheme */

export type { ColorScheme } from "../lib/html-preview.ts";

function documentScheme(): ColorScheme {
  if (typeof document === "undefined") return "dark";
  const root = document.documentElement;
  if (root.dataset.theme === "dark" || root.classList.contains("dark")) return "dark";
  if (root.dataset.theme === "light" || root.classList.contains("light")) return "light";
  return typeof matchMedia === "function" && matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";
}

function subscribeScheme(onChange: () => void) {
  if (typeof document === "undefined") return () => {};
  const observer = new MutationObserver(onChange);
  observer.observe(document.documentElement, { attributes: true, attributeFilter: ["class", "data-theme"] });
  const media = typeof matchMedia === "function" ? matchMedia("(prefers-color-scheme: dark)") : null;
  media?.addEventListener("change", onChange);
  return () => { observer.disconnect(); media?.removeEventListener("change", onChange); };
}

/** The active app theme; follows Innstillinger › Tema and the system setting live. */
export function useColorScheme(): ColorScheme {
  return useSyncExternalStore(subscribeScheme, documentScheme, () => "dark");
}

/* ------------------------------------------------------------------ maths */

const mathCache = new Map<string, string>();

/** KaTeX HTML for a formula. Malformed input renders as a marked error, never an exception. */
export function renderMath(tex: string, display: boolean): string | null {
  const key = `${display ? "D" : "I"}${tex}`;
  const cached = mathCache.get(key);
  if (cached !== undefined) return cached;
  let html: string;
  try {
    html = katex.renderToString(tex, {
      displayMode: display, throwOnError: false, trust: false, strict: "ignore",
      maxSize: 40, maxExpand: 500, output: "htmlAndMathml", errorColor: "var(--danger)",
    });
  } catch {
    return null;
  }
  if (mathCache.size >= 500) mathCache.delete(mathCache.keys().next().value as string);
  mathCache.set(key, html);
  return html;
}

function MathFormula({ tex, display }: { tex: string; display: boolean }) {
  const html = renderMath(tex, display);
  if (html === null) return <code className="md-code-inline">{display ? `$$${tex}$$` : `$${tex}$`}</code>;
  return display
    ? <span className="md-math-display" dangerouslySetInnerHTML={{ __html: html }} />
    : <span className="md-math" dangerouslySetInnerHTML={{ __html: html }} />;
}

/* ------------------------------------------------------------------ links */

const siteIcons: Record<string, LucideIcon> = { docs: BookOpen, npm: Package, local: Server, video: CirclePlay, mail: Mail };

function LinkIcon({ info, hostname }: { info: LinkInfo; hostname: string }) {
  if (info.kind === "git") return <GitHostBrandIcon icon={info.host} size={13} className="md-link-icon md-brand-mark" />;
  const mark = siteMarkFor(hostname);
  if (mark?.kind === "stack") return <SiteOrStackIcon name={mark.name} size={13} className="md-link-icon md-brand-mark" />;
  if (mark?.kind === "agent") return <AgentBrandIcon brand={mark.brand as AgentBrandId} size={13} className="md-link-icon md-brand-mark" />;
  if (info.kind === "site") {
    const Icon = siteIcons[info.site];
    return <Icon size={13} strokeWidth={2} aria-hidden="true" className="md-link-icon" />;
  }
  // Unknown hosts get a quiet letter badge instead of a fetched favicon, so no request leaves the app.
  const { letter, hue } = hostMonogram(hostname);
  return <span aria-hidden="true" className="md-link-icon md-link-monogram" style={{ "--mono-hue": hue } as CSSProperties}>{letter}</span>;
}

function SmartLink({ href, label, bare }: { href: string; label?: ReactNode; bare: boolean }) {
  const url = safeUrl(href);
  if (!url) return <>{label ?? href}</>;
  const info = classifyLink(url);
  const ref = info.kind === "git" && bare ? info.ref : undefined;
  const text = ref && info.kind === "git" ? referenceLabel(info.host, ref) : bare ? shortUrl(url) : label;
  const title = ref?.repo ? `${info.hostName} · ${ref.repo}` : url.href;
  return (
    <a href={href.trim().replace(/^<(.*)>$/, "$1")} target="_blank" rel="noopener noreferrer" referrerPolicy="no-referrer" title={title}
      data-link={info.kind === "git" ? info.host : info.kind === "site" ? info.site : "external"}
      className={ref ? "md-ref" : "md-link"}>
      <LinkIcon info={info} hostname={url.hostname} />
      <span className="md-link-text">{text}</span>
      {info.kind === "external" && <ExternalLink size={11} strokeWidth={2.25} aria-hidden="true" className="md-link-external" />}
    </a>
  );
}

/* ------------------------------------------------------------------ inline */

const inlinePattern = new RegExp([
  "(?<tick>`+)(?<code>[^\\n]*?[^`\\n])\\k<tick>(?!`)",
  "\\\\\\((?<parenMath>[^\\n]+?)\\\\\\)",
  "\\\\(?<escaped>[\\\\`*_{}\\[\\]()#+\\-.!$|~<>])",
  "\\$\\$(?<displayMath>[^$\\n]+?)\\$\\$",
  "(?<![\\\\$\\w])\\$(?<math>[^\\s$](?:[^$\\n]*?[^\\s\\\\$])?)\\$(?![\\w$])",
  "(?<image>!)?\\[(?<label>(?:[^\\[\\]\\n]|\\[[^\\[\\]\\n]*\\])+)\\]\\((?<url><[^>\\n]+>|[^\\s()]+(?:\\([^\\s()]*\\)[^\\s()]*)*)(?:\\s+\"[^\"\\n]*\")?\\)",
  "<(?<autolink>(?:https?:\\/\\/|mailto:)[^\\s<>]+)>",
  "(?<bare>\\bhttps?:\\/\\/[^\\s<>\"'`]+)",
  "\\*\\*(?<bold>(?!\\s)[^\\n]*?[^\\s\\\\])\\*\\*",
  "(?<![\\w\\\\])__(?<boldUnderscore>(?!\\s)[^\\n]*?[^\\s\\\\])__(?!\\w)",
  "~~(?<strike>(?!\\s)[^\\n]*?[^\\s\\\\])~~",
  "(?<![\\w*\\\\])\\*(?<italic>(?![\\s*])[^\\n*]*?[^\\s\\\\*])\\*(?![\\w*])",
  "(?<![\\w\\\\])_(?<italicUnderscore>(?![\\s_])[^\\n_]*?[^\\s\\\\_])_(?!\\w)",
].join("|"), "g");

/** Trailing punctuation after a bare URL belongs to the sentence, not the link. */
function trimBareUrl(url: string) {
  let end = url.length;
  while (end > 0) {
    const char = url[end - 1];
    if (/[.,;:!?'"*_~]/.test(char)) end--;
    else if (char === ")" && (url.slice(0, end).match(/\(/g)?.length ?? 0) < (url.slice(0, end).match(/\)/g)?.length ?? 0)) end--;
    else break;
  }
  return url.slice(0, end);
}

/**
 * Inline code; a file path becomes a «open file» button. Inside a link label (`linkable` false) it stays plain code,
 * so the page never nests a <button> inside an <a> (or inside another file button).
 */
function InlineCode({ value, linkable = true }: { value: string; linkable?: boolean }) {
  const path = looksLikeFilePath(value);
  const code = (
    <code className={path ? "md-code-inline md-code-path" : "md-code-inline"}>
      {path && <FileTypeIcon name={value.replace(/:\d.*$/, "")} size={12} className="md-code-path-icon md-code-path-type"
        fallback={<FileCode size={11} strokeWidth={2.25} aria-hidden="true" className="md-code-path-icon" />} />}{value}
    </code>
  );
  const reference = path ? parseFileLineReference(value) : null;
  return reference && linkable ? <FileReference reference={reference} code>{code}</FileReference> : code;
}

/** Inline Markdown: code, maths, links, emphasis. Plain text stays text; HTML is never interpreted. */
export function renderInline(text: string, depth = 0, links = true, math = true): ReactNode[] {
  if (depth > 6) return [text];
  const parts: ReactNode[] = [];
  const pattern = new RegExp(inlinePattern.source, "g");
  let previous = 0;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(text))) {
    const at = match.index;
    const groups = match.groups ?? {};
    let consumed = match[0].length;
    let node: ReactNode;
    if (groups.code !== undefined) {
      const body = groups.code;
      node = <InlineCode key={at} value={/^ .* $/.test(body) && body.trim() ? body.slice(1, -1) : body} linkable={links} />;
    } else if (groups.escaped !== undefined) node = groups.escaped;
    else if (!math && (groups.displayMath ?? groups.parenMath ?? groups.math) !== undefined) node = match[0];
    else if (groups.displayMath !== undefined) node = <MathFormula key={at} tex={groups.displayMath.trim()} display />;
    else if (groups.parenMath !== undefined) node = <MathFormula key={at} tex={groups.parenMath.trim()} display={false} />;
    else if (groups.math !== undefined) node = <MathFormula key={at} tex={groups.math} display={false} />;
    else if (groups.label !== undefined) {
      const url = groups.url.replace(/^<(.*)>$/, "$1");
      const label = renderInline(groups.label, depth + 1, false, math);
      const reference = links && !groups.image && !safeUrl(url) ? parseFileLineReference(url) : null;
      node = links && safeUrl(url)
        ? <SmartLink key={at} href={url} bare={false}
          label={groups.image ? <><Image size={12} aria-hidden="true" className="md-link-icon" />{label}</> : label} />
        : reference ? <FileReference key={at} reference={reference}>{label}</FileReference> : match[0];
    } else if (groups.autolink !== undefined) node = links ? <SmartLink key={at} href={groups.autolink} bare /> : groups.autolink;
    else if (groups.bare !== undefined) {
      const url = trimBareUrl(groups.bare);
      consumed = url.length;
      node = links && safeUrl(url) ? <SmartLink key={at} href={url} bare /> : url;
    } else if (groups.bold !== undefined || groups.boldUnderscore !== undefined)
      node = <strong key={at}>{renderInline(groups.bold ?? groups.boldUnderscore, depth + 1, links, math)}</strong>;
    else if (groups.strike !== undefined) node = <del key={at}>{renderInline(groups.strike, depth + 1, links, math)}</del>;
    else node = <em key={at}>{renderInline(groups.italic ?? groups.italicUnderscore, depth + 1, links, math)}</em>;
    if (at > previous) parts.push(text.slice(previous, at));
    parts.push(node);
    previous = at + consumed;
    pattern.lastIndex = previous;
  }
  if (previous < text.length) parts.push(text.slice(previous));
  return parts;
}

/* ------------------------------------------------------------------ blocks */

export type CalloutKind = "note" | "tip" | "important" | "warning" | "caution";

type Block =
  | { type: "code"; lang: string; code: string; complete: boolean }
  | { type: "math"; tex: string; complete: boolean }
  | { type: "heading"; level: number; text: string }
  | { type: "hr" }
  | { type: "list"; ordered: boolean; start: number; items: Array<{ task: boolean | null; text: string }> }
  | { type: "quote"; callout: CalloutKind | null; title: string; text: string }
  | { type: "table"; align: Array<"left" | "center" | "right" | null>; header: string[]; rows: string[][] }
  | { type: "paragraph"; text: string };

const fence = /^(\s{0,3})(`{3,}|~{3,})\s*([^`\s]*)[^`]*$/;
const heading = /^\s{0,3}(#{1,6})\s+(.*?)(?:\s+#+\s*)?$/;
const listItem = /^(\s*)([-+*]|\d{1,9}[.)])(\s+|$)(.*)$/;
const quote = /^\s{0,3}>\s?/;
const divider = /^\s{0,3}(?:(?:\*\s*){3,}|(?:-\s*){3,}|(?:_\s*){3,})$/;
const tableDelimiter = /^\s*\|?\s*:?-+:?\s*(?:\|\s*:?-+:?\s*)*\|?\s*$/;
const displayMathOpen = /^\s{0,3}(\$\$|\\\[)/;
const callout = /^\[!(note|tip|important|warning|caution)\][ \t]*(.*)$/i;

function splitRow(line: string): string[] {
  let row = line.trim();
  if (row.startsWith("|")) row = row.slice(1);
  if (row.endsWith("|") && !row.endsWith("\\|")) row = row.slice(0, -1);
  const cells: string[] = [];
  let cell = "";
  let ticks = 0;
  for (let i = 0; i < row.length; i++) {
    const char = row[i];
    if (char === "\\" && row[i + 1] === "|") { cell += "|"; i++; continue; }
    if (char === "`") ticks ^= 1;
    if (char === "|" && !ticks) { cells.push(cell.trim()); cell = ""; continue; }
    cell += char;
  }
  cells.push(cell.trim());
  return cells;
}

function isTableStart(lines: string[], i: number) {
  const line = lines[i];
  const next = lines[i + 1];
  if (!line?.includes("|") || next === undefined || !tableDelimiter.test(next) || !next.includes("-")) return false;
  if (!next.includes("|") && splitRow(line).length < 2) return false;
  return splitRow(line).length === splitRow(next).length;
}

function startsBlock(lines: string[], i: number, math: boolean) {
  const line = lines[i];
  return !line.trim() || fence.test(line) || heading.test(line) || listItem.test(line) && /\S/.test(listItem.exec(line)![4])
    || quote.test(line) || divider.test(line) || math && displayMathOpen.test(line) || isTableStart(lines, i);
}

const indentOf = (line: string) => line.match(/^\s*/)![0].replace(/\t/g, "    ").length;

function dedent(line: string, columns: number) {
  let removed = 0;
  let at = 0;
  while (at < line.length && removed < columns && (line[at] === " " || line[at] === "\t")) {
    removed += line[at] === "\t" ? 4 : 1;
    at++;
  }
  return line.slice(at);
}

/** A top-level block and the exact source lines it came from. */
export interface BlockSpan { block: Block; raw: string }

export function parseBlocks(text: string, options: Partial<MarkdownOptions> = {}): Block[] {
  return splitBlocks(text, options).map(({ block }) => block);
}

/**
 * Top-level blocks with their source slices. Each block's parse depends only on its own lines, so
 * an unchanged slice means an unchanged block: the renderer skips it while the last block streams.
 */
export function splitBlocks(text: string, options: Partial<MarkdownOptions> = {}): BlockSpan[] {
  const math = options.math ?? true;
  const lines = text.replace(/\r\n?/g, "\n").split("\n");
  const spans: BlockSpan[] = [];
  let i = 0;
  let start = 0;
  const blocks = { push(block: Block) { spans.push({ block, raw: lines.slice(start, i).join("\n") }); } };
  while (i < lines.length) {
    start = i;
    const line = lines[i++];
    if (!line.trim()) continue;
    const code = fence.exec(line);
    if (code) {
      const marker = code[2];
      const end = new RegExp(`^\\s{0,3}${marker[0] === "`" ? "`" : "~"}{${marker.length},}\\s*$`);
      const indent = code[1].length;
      while (i < lines.length && !end.test(lines[i])) i++;
      const complete = i < lines.length;
      const contents = lines.slice(start + 1, i).map((value) => dedent(value, indent)).join("\n");
      if (complete) i++;
      blocks.push({ type: "code", lang: code[3], code: contents, complete });
      continue;
    }
    const display = math ? displayMathOpen.exec(line) : null;
    if (display) {
      const close = display[1] === "$$" ? "$$" : "\\]";
      const rest = line.trim().slice(2);
      const closeAt = rest.indexOf(close);
      if (closeAt >= 0) {
        // «$$x$$» alone is a block; «$$x$$ is …» stays a paragraph with inline display maths.
        if (closeAt === rest.length - close.length) { blocks.push({ type: "math", tex: rest.slice(0, closeAt).trim(), complete: true }); continue; }
      } else {
        const body = [rest];
        while (i < lines.length && !lines[i].trimEnd().endsWith(close)) body.push(lines[i++]);
        const complete = i < lines.length;
        if (complete) body.push(lines[i++].trimEnd().slice(0, -close.length));
        blocks.push({ type: "math", tex: body.join("\n").trim(), complete });
        continue;
      }
    }
    const title = heading.exec(line);
    if (title) { blocks.push({ type: "heading", level: title[1].length, text: title[2] }); continue; }
    if (divider.test(line)) { blocks.push({ type: "hr" }); continue; }
    if (isTableStart(lines, start)) {
      const header = splitRow(line);
      const align = splitRow(lines[i++]).map((cell) => cell.startsWith(":") && cell.endsWith(":") ? "center"
        : cell.endsWith(":") ? "right" : cell.startsWith(":") ? "left" : null);
      const rows: string[][] = [];
      while (i < lines.length && lines[i].trim() && lines[i].includes("|") && !fence.test(lines[i]) && !quote.test(lines[i])) {
        const cells = splitRow(lines[i++]);
        rows.push(header.map((_, column) => cells[column] ?? ""));
      }
      blocks.push({ type: "table", align, header, rows });
      continue;
    }
    const bullet = listItem.exec(line);
    if (bullet && bullet[4].trim()) {
      const ordered = /^\d/.test(bullet[2]);
      const baseIndent = indentOf(line);
      const items: Array<{ task: boolean | null; text: string }> = [];
      let current = bullet;
      let lineIndex = start;
      for (;;) {
        const contentIndent = indentOf(lines[lineIndex]) + current[2].length + Math.min(Math.max(current[3].length, 1), 4);
        const body = [current[4]];
        let blankRun = false;
        while (i < lines.length) {
          const next = lines[i];
          if (!next.trim()) {
            // A blank line continues the item only when indented content follows.
            const following = lines.slice(i + 1).find((value) => value.trim());
            if (following !== undefined && indentOf(following) >= contentIndent) { body.push(""); blankRun = true; i++; continue; }
            break;
          }
          if (indentOf(next) >= contentIndent || (indentOf(next) > baseIndent && listItem.test(next))) {
            body.push(dedent(next, contentIndent));
            blankRun = false;
            i++;
            continue;
          }
          if (!blankRun && !startsBlock(lines, i, math)) { body.push(next.trim()); i++; continue; }
          break;
        }
        let itemText = body.join("\n");
        let task: boolean | null = null;
        const box = /^\[([ xX])\][ \t]+/.exec(itemText);
        if (box) { task = box[1] !== " "; itemText = itemText.slice(box[0].length); }
        items.push({ task, text: itemText });
        // The next sibling may follow after blank lines.
        let peek = i;
        while (peek < lines.length && !lines[peek].trim()) peek++;
        const sibling = listItem.exec(lines[peek] ?? "");
        if (!sibling || !sibling[4].trim() || /^\d/.test(sibling[2]) !== ordered || indentOf(lines[peek]) > baseIndent + 1
          || indentOf(lines[peek]) < baseIndent) break;
        i = peek + 1;
        lineIndex = peek;
        current = sibling;
      }
      blocks.push({ type: "list", ordered, start: ordered ? Number.parseInt(bullet[2], 10) : 1, items });
      continue;
    }
    if (quote.test(line)) {
      while (i < lines.length && quote.test(lines[i])) i++;
      const body = lines.slice(start, i).map((value) => value.replace(quote, ""));
      const kind = callout.exec(body[0].trim());
      blocks.push(kind
        ? { type: "quote", callout: kind[1].toLowerCase() as CalloutKind, title: kind[2], text: body.slice(1).join("\n") }
        : { type: "quote", callout: null, title: "", text: body.join("\n") });
      continue;
    }
    while (i < lines.length && !startsBlock(lines, i, math)) i++;
    blocks.push({ type: "paragraph", text: lines.slice(start, i).join("\n") });
  }
  return spans;
}

/* ------------------------------------------------------------------ code */

const languageIcons: Array<[RegExp, LucideIcon]> = [
  [/^(?:ts|tsx|mts|cts|typescript|js|jsx|mjs|cjs|javascript)$/, FileCode2],
  [/^(?:json|jsonc|json5|ya?ml|toml)$/, Braces],
  [/^(?:sh|bash|shell|zsh|console|shellscript|fish|powershell|ps1)$/, Terminal],
  [/^(?:css|scss|less)$/, Palette],
  [/^(?:html|htm|xhtml|xml|vue|svelte)$/, Code],
  [/^svg$/, Shapes],
  [/^(?:sql|postgres|postgresql|sqlite|mysql)$/, Database],
  [/^(?:md|markdown|mdx|txt|text)$/, FileText],
  [/^(?:diff|patch)$/, FileDiff],
  [/^(?:tex|latex|math|katex)$/, Sigma],
  [/^(?:mermaid|mmd)$/, Workflow],
];

/** The header mark for a fence: a file-type icon when there is one, otherwise a calm glyph. */
function LanguageIcon({ id }: { id: string }) {
  const Icon = languageIcons.find(([pattern]) => pattern.test(id))?.[1] ?? FileCode;
  return <FileTypeIcon name={id} size={14} className="md-codeblock-type" fallback={<Icon size={13} aria-hidden="true" />} />;
}

const previewLanguages = new Set(["html", "htm", "xhtml", "svg"]);

export function canPreview(lang: string, complete: boolean) {
  return complete && previewLanguages.has(normalizeLanguage(lang));
}

function useFrameHeight(frame: RefObject<HTMLIFrameElement | null>, initial: number) {
  const [height, setHeight] = useState(clampPreviewHeight(initial));
  useEffect(() => {
    function onMessage(event: MessageEvent) {
      if (event.source !== frame.current?.contentWindow) return;
      const value = (event.data as { agenticPreviewHeight?: unknown } | null)?.agenticPreviewHeight;
      if (typeof value === "number" && Number.isFinite(value)) setHeight(clampPreviewHeight(value));
    }
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, [frame]);
  return height;
}

/**
 * HTML from an agent's `html_render` call, an `html_preview` item or an HTML/SVG code block. Static by default
 * (`sandbox=""`, `script-src 'none'`); «Kjør skript» opts this one preview in to `allow-scripts` after a click.
 */
export function HtmlTimelinePreview({ html, title, height: initial, lang = "html", initialMode = "preview" }: {
  html: string; title?: string; height?: number; lang?: string; initialMode?: "preview" | "code";
}) {
  const scheme = useColorScheme();
  const [mode, setMode] = useState<"preview" | "code">(initialMode);
  const [expanded, setExpanded] = useState(false);
  const [scripts, setScripts] = useState(false);
  const frame = useRef<HTMLIFrameElement>(null);
  const srcDoc = useMemo(() => buildPreviewDocument(html, lang, scheme, !scripts), [html, lang, scheme, scripts]);
  const height = useFrameHeight(frame, initial ?? (lang === "svg" ? 200 : 260));
  const dialog = useRef<HTMLDialogElement>(null);
  const label = title || (lang === "svg" ? "SVG" : "HTML");
  const sandbox = previewSandbox(scripts);
  const copyLabel = lang === "svg" ? "Kopier SVG" : "Kopier HTML";
  useEffect(() => {
    const node = dialog.current;
    if (expanded && node && !node.open) node.showModal();
    if (!expanded && node?.open) node.close();
  }, [expanded]);
  return <figure className="md-codeblock md-html-card" aria-label={label} data-lang={lang}>
    <figcaption className="md-codeblock-head md-html-head">
      <span className="md-codeblock-lang">{title ? <Globe size={13} aria-hidden="true" /> : <LanguageIcon id={lang} />}<span className="truncate">{label}</span></span>
      <span className="md-codeblock-actions md-html-actions">
        <span role="group" aria-label="Visning" className="md-segmented">
          <button type="button" aria-pressed={mode === "preview"} aria-label="Forhåndsvis" title="Forhåndsvis" onClick={() => setMode("preview")}>
            <Eye size={12} aria-hidden="true" /> <span className="md-btn-label">Forhåndsvis</span>
          </button>
          <button type="button" aria-pressed={mode === "code"} aria-label="Kode" title="Kode" onClick={() => setMode("code")}>
            <Code size={12} aria-hidden="true" /> <span className="md-btn-label">Kode</span>
          </button>
        </span>
        <CopyButton code={html} label={copyLabel} compact />
        <button type="button" className="md-copy md-run-scripts" aria-pressed={scripts} data-armed={scripts || undefined}
          aria-label={scripts ? "Skript kjører – klikk for å stoppe" : "Kjør skript i forhåndsvisningen"}
          title={scripts ? "Skript er slått på for denne forhåndsvisningen. Klikk for å gå tilbake til statisk visning."
            : "Forhåndsvisningen er statisk. Klikk for å kjøre sidens skript i en isolert sandkasse uten nettverk."}
          onClick={() => { setScripts((value) => !value); setMode("preview"); }}>
          <CirclePlay size={12} aria-hidden="true" /> <span className="md-btn-label">{scripts ? "Skript på" : "Kjør skript"}</span>
        </button>
        <button type="button" className="md-copy" onClick={() => setExpanded(true)} aria-label="Vis i fullskjerm" title="Fullskjerm">
          <Expand size={12} aria-hidden="true" /> <span className="md-btn-label">Utvid</span>
        </button>
      </span>
    </figcaption>
    {mode === "preview"
      ? <iframe ref={frame} title={label} className="md-preview" sandbox={sandbox} referrerPolicy="no-referrer" loading="lazy"
        style={{ height }} srcDoc={srcDoc} />
      : <CodeLines code={html} id={lang} complete />}
    {expanded && <dialog ref={dialog} className="md-html-dialog" aria-label={label} onClose={() => setExpanded(false)}
      onClick={(event) => { if (event.target === event.currentTarget) setExpanded(false); }}>
      <div className="md-html-dialog-head">
        <span className="truncate font-medium">{label}</span>
        <button type="button" className="md-copy" onClick={() => setExpanded(false)} aria-label="Lukk fullskjerm"><X size={14} aria-hidden="true" /></button>
      </div>
      <iframe title={`${label} i fullskjerm`} className="md-preview md-html-dialog-frame" sandbox={sandbox} referrerPolicy="no-referrer" srcDoc={srcDoc} />
    </dialog>}
  </figure>;
}

async function copyText(value: string) {
  try {
    await navigator.clipboard.writeText(value);
    return true;
  } catch {
    const area = Object.assign(window.document.createElement("textarea"), { value });
    area.setAttribute("readonly", "");
    area.style.position = "fixed";
    area.style.opacity = "0";
    window.document.body.append(area);
    area.select();
    const ok = window.document.execCommand("copy");
    area.remove();
    return ok;
  }
}

function CopyButton({ code, label = "Kopier", compact = false }: { code: string; label?: string; compact?: boolean }) {
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(false), 1600);
    return () => clearTimeout(timer);
  }, [copied]);
  return (
    <button type="button" className="md-copy" aria-label={copied ? "Kopiert" : label === "Kopier" ? "Kopier kode" : label}
      onClick={() => { void copyText(code).then((ok) => setCopied(ok)); }}>
      {copied ? <><Check size={12} aria-hidden="true" /> {compact ? <span className="md-btn-label">Kopiert</span> : "Kopiert"}</>
        : <><Copy size={12} aria-hidden="true" /> {compact ? <span className="md-btn-label">{label}</span> : label}</>}
    </button>
  );
}

function CodeLines({ code, id, complete }: { code: string; id: string; complete: boolean }) {
  // Colours appear once the fence closes, so a half-streamed string never repaints the rest of the block.
  const tokens = useMemo(() => complete ? highlight(code, id) : [{ text: code }], [code, id, complete]);
  return (
    <pre className="md-pre"><code>{tokens.length === 1 && !tokens[0].kind ? tokens[0].text
      : tokens.map((token, index) => token.kind ? <span key={index} className={`tok-${token.kind}`}>{token.text}</span> : token.text)}</code></pre>
  );
}

export const CodeBlock = memo(function CodeBlock({ code, lang, complete, initialMode }: {
  code: string; lang: string; complete: boolean; initialMode?: "code" | "preview" | "diagram";
}) {
  if (complete && isMermaidLanguage(lang)) return <MermaidBlock code={code} initialMode={initialMode === "code" ? "code" : "diagram"} />;
  return <PlainCodeBlock code={code} lang={lang} complete={complete} initialMode={initialMode === "preview" ? "preview" : "code"} />;
});

function PlainCodeBlock({ code, lang, complete, initialMode }: {
  code: string; lang: string; complete: boolean; initialMode: "code" | "preview";
}) {
  const id = normalizeLanguage(lang);
  // Complete HTML and SVG fences get the static-by-default preview card; everything else is a plain code block.
  if (canPreview(lang, complete)) return <HtmlTimelinePreview html={code} lang={id} initialMode={initialMode} />;
  return (
    <figure className="md-codeblock" data-lang={id || undefined}>
      <figcaption className="md-codeblock-head">
        <span className="md-codeblock-lang"><LanguageIcon id={id} />{id ? languageLabel(id) : "Kode"}</span>
        <span className="md-codeblock-actions"><CopyButton code={code} /></span>
      </figcaption>
      <CodeLines code={code} id={id} complete={complete} />
    </figure>
  );
}

/* ------------------------------------------------------------------ mermaid */

export type MermaidState = { status: "loading" } | MermaidResult;

/** What a closed ```mermaid fence shows: the diagram, a calm note with the source, or a placeholder. */
export function MermaidView({ code, state }: { code: string; state: MermaidState }) {
  if ("ok" in state && state.ok) {
    return <div className="md-mermaid" role="img" aria-label="Mermaid-diagram" dangerouslySetInnerHTML={{ __html: state.svg }} />;
  }
  if ("ok" in state) return (
    <div className="md-mermaid-error">
      <p role="note" className="md-mermaid-note">
        <TriangleAlert size={13} aria-hidden="true" />
        <span><strong>Diagrammet kunne ikke tegnes.</strong> <span className="md-mermaid-detail">{state.error}</span></span>
      </p>
      <CodeLines code={code} id="mermaid" complete />
    </div>
  );
  return <div className="md-mermaid md-mermaid-loading" aria-busy="true"><span>Tegner diagram…</span></div>;
}

function MermaidBlock({ code, initialMode }: { code: string; initialMode: "diagram" | "code" }) {
  const [mode, setMode] = useState(initialMode);
  const scheme = useColorScheme();
  const key = `${scheme}\n${code}`;
  const [result, setResult] = useState<{ key: string; value: MermaidResult } | null>(() => {
    const cached = cachedMermaid(code, scheme);
    return cached ? { key, value: cached } : null;
  });
  useEffect(() => {
    if (mode !== "diagram" || result?.key === key) return;
    let current = true;
    void renderMermaid(code, scheme).then((value) => { if (current) setResult({ key, value }); });
    return () => { current = false; };
  }, [code, scheme, key, mode, result?.key]);
  // Keep the previous diagram on screen while a theme switch redraws it.
  const state: MermaidState = result ? result.value : { status: "loading" };
  return (
    <figure className="md-codeblock md-mermaid-block" data-lang="mermaid">
      <figcaption className="md-codeblock-head">
        <span className="md-codeblock-lang"><LanguageIcon id="mermaid" />Mermaid</span>
        <span className="md-codeblock-actions">
          <span role="group" aria-label="Visning" className="md-segmented">
            <button type="button" aria-pressed={mode === "diagram"} onClick={() => setMode("diagram")}>
              <Workflow size={12} aria-hidden="true" /> Diagram
            </button>
            <button type="button" aria-pressed={mode === "code"} onClick={() => setMode("code")}>
              <Code size={12} aria-hidden="true" /> Kode
            </button>
          </span>
          <CopyButton code={code} />
        </span>
      </figcaption>
      {mode === "diagram" ? <MermaidView code={code} state={state} /> : <CodeLines code={code} id="mermaid" complete />}
    </figure>
  );
}

/* ------------------------------------------------------------------ render */

const callouts: Record<CalloutKind, { label: string; Icon: LucideIcon }> = {
  note: { label: "Merk", Icon: Info },
  tip: { label: "Tips", Icon: Lightbulb },
  important: { label: "Viktig", Icon: MessageSquareWarning },
  warning: { label: "Advarsel", Icon: TriangleAlert },
  caution: { label: "Forsiktig", Icon: OctagonAlert },
};

function renderBlock(block: Block, key: number, depth: number, math: boolean): ReactNode {
  const inline = (text: string) => renderInline(text, 0, true, math);
  switch (block.type) {
    case "code":
      return <CodeBlock key={key} code={block.code} lang={block.lang} complete={block.complete} />;
    case "math":
      return block.complete
        ? <div key={key} className="md-math-block"><MathFormula tex={block.tex} display /></div>
        : <pre key={key} className="md-math-pending" aria-busy="true">{block.tex}</pre>;
    case "heading": {
      const Tag = block.level === 1 ? "h2" : block.level === 2 ? "h3" : "h4";
      return <Tag key={key} className={`md-h md-${Tag}`}>{inline(block.text)}</Tag>;
    }
    case "hr":
      return <hr key={key} className="md-hr" />;
    case "list": {
      const Tag = block.ordered ? "ol" : "ul";
      const tasks = block.items.some((item) => item.task !== null);
      return <Tag key={key} start={block.ordered && block.start !== 1 ? block.start : undefined}
        className={`md-list ${block.ordered ? "md-ol" : "md-ul"}${tasks ? " md-tasks" : ""}`}>
        {block.items.map((item, index) => {
          const inner = parseBlocks(item.text, { math });
          const simple = inner.length <= 1 && (!inner[0] || inner[0].type === "paragraph");
          const content = simple ? renderInline(inner[0]?.type === "paragraph" ? inner[0].text : "", depth, true, math)
            : <div className="md-list-body">{depth >= 6 ? item.text : renderBlocks(inner, depth + 1, math)}</div>;
          if (item.task === null) return <li key={index}>{content}</li>;
          return <li key={index} className="md-task" data-checked={item.task}>
            <input type="checkbox" className="md-checkbox" checked={item.task} readOnly disabled
              aria-label={item.task ? "Fullført" : "Ikke fullført"} />
            <span className="md-task-text">{content}</span>
          </li>;
        })}
      </Tag>;
    }
    case "quote": {
      const inner = depth >= 6 ? [<p key="0">{block.text}</p>] : renderBlocks(parseBlocks(block.text, { math }), depth + 1, math);
      if (!block.callout) return <blockquote key={key} className="md-quote">{inner}</blockquote>;
      const { label, Icon } = callouts[block.callout];
      return <div key={key} role="note" className="md-callout" data-kind={block.callout} aria-label={block.title || label}>
        <p className="md-callout-title"><Icon size={14} aria-hidden="true" />{block.title ? renderInline(block.title, depth, true, math) : label}</p>
        {inner}
      </div>;
    }
    case "table":
      return <div key={key} className="md-table-wrap" role="region" aria-label="Tabell" tabIndex={0}>
        <table className="md-table">
          <thead><tr>{block.header.map((cell, column) =>
            <th key={column} style={block.align[column] ? { textAlign: block.align[column]! } : undefined}>{inline(cell)}</th>)}</tr></thead>
          <tbody>{block.rows.map((row, index) => <tr key={index}>{row.map((cell, column) =>
            <td key={column} style={block.align[column] ? { textAlign: block.align[column]! } : undefined}>{inline(cell)}</td>)}</tr>)}</tbody>
        </table>
      </div>;
    case "paragraph":
      return <p key={key} className="md-p">{inline(block.text)}</p>;
  }
}

function renderBlocks(blocks: Block[], depth: number, math: boolean): ReactNode[] {
  return blocks.map((block, key) => renderBlock(block, key, depth, math));
}

/**
 * One top-level block. While an answer streams, only the last block's source changes, so every
 * earlier paragraph, table, formula, diagram and highlighted code block skips parsing and rendering.
 */
export const MarkdownBlock = memo(function MarkdownBlock({ block, math }: { raw: string; block: Block; math: boolean }) {
  return renderBlock(block, 0, 0, math);
}, sameBlock);

/** MarkdownBlock's memo test: the same source slice and the same maths setting render the same. */
export function sameBlock(previous: { raw: string; math: boolean }, next: { raw: string; math: boolean }) {
  return previous.raw === next.raw && previous.math === next.math;
}

export const Markdown = memo(function Markdown({ text, math }: { text: string; math?: boolean }) {
  const settings = useContext(MarkdownSettingsContext);
  const withMath = math ?? settings.math;
  const spans = useMemo(() => splitBlocks(text, { math: withMath }), [text, withMath]);
  return <div className="md">{spans.map(({ block, raw }, index) =>
    <MarkdownBlock key={index} raw={raw} block={block} math={withMath} />)}</div>;
});
