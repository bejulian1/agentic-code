/** Pure helpers for the file editor pane: `path:line` references, indentation, line offsets and conflicts. */
import type { Token } from "./highlight.ts";

export interface FileLineReference {
  path: string;
  /** 1-based line, when the reference names one. */
  line?: number;
  /** Last line of a range (`#L10-L20`, `:10-20`). */
  endLine?: number;
  column?: number;
}

const TRAILING_PUNCTUATION = /[.,;:!?'"`»)\]}>]+$/;
const LEADING_WRAPPERS = /^[(<[{'"`«]+/;
const MAX_REFERENCE_LENGTH = 1024;

function positive(value: string | undefined) {
  if (value === undefined) return undefined;
  const number = Number(value);
  return Number.isSafeInteger(number) && number >= 1 ? number : undefined;
}

function rangeOf(line?: string, end?: string, column?: string): Omit<FileLineReference, "path"> | null {
  const start = positive(line);
  if (line !== undefined && start === undefined) return null;
  const last = positive(end);
  const col = positive(column);
  return {
    ...(start !== undefined && { line: start }),
    ...(start !== undefined && last !== undefined && last > start && { endLine: last }),
    ...(start !== undefined && col !== undefined && { column: col }),
  };
}

/**
 * Whether a string plausibly names a file: it has a directory part or a file extension containing a letter,
 * or is a well-known extensionless file. Rejects hosts and versions such as `localhost:3000` or `127.0.0.1:80`.
 */
export function looksLikeFile(path: string) {
  if (!path || path.length > MAX_REFERENCE_LENGTH || /[\x00-\x1f\x7f<>|*?]/.test(path)) return false;
  if (/^[a-z][a-z\d+.-]*:\/\//i.test(path)) return false;
  const name = path.split(/[\\/]/).pop() ?? "";
  if (!name || /^\.+$/.test(name)) return false;
  if (/^(?:Makefile|Dockerfile|Containerfile|Justfile|Procfile|Gemfile|Rakefile|LICENSE|README|CHANGELOG|\.[\w.-]+)$/.test(name)) return true;
  const extension = /\.([A-Za-z\d_+-]{1,12})$/.exec(name)?.[1];
  if (extension && /[A-Za-z]/.test(extension)) return true;
  return /[\\/]/.test(path) && /[A-Za-z]/.test(name) && !/^\d+(?:\.\d+)*$/.test(name);
}

/**
 * Parses a file reference from chat or tool output into a path and optional line range:
 *
 * - `src/App.tsx:42`, `src/App.tsx:42:7`, `src/App.tsx:10-20`
 * - `src/App.tsx#L42`, `src/App.tsx#L10-L20`, `src/App.tsx#L10C3`
 * - `src/App.tsx(42,7)` (TypeScript / MSBuild diagnostics)
 * - `file:///abs/path.ts#L10-L20` (percent-decoded), `C:\repo\a.ts:12`
 *
 * Surrounding quotes, backticks, brackets and trailing sentence punctuation are ignored. Returns null for
 * prose (whitespace), web URLs, host:port pairs and anything that does not look like a file.
 */
export function parseFileLineReference(text: string): FileLineReference | null {
  let value = text.trim();
  if (!value || value.length > MAX_REFERENCE_LENGTH) return null;
  value = value.replace(LEADING_WRAPPERS, "");
  // A reference is a single token; prose such as «see src/a.ts:3» is not. Paths with spaces arrive as file:// URLs.
  if (/\s/.test(value)) return null;
  // Strip sentence punctuation, but keep the digits of a trailing `:42` and a closing `(42,7)` paren.
  const diagnostic = /^(.+?)\((\d+)(?:,\s*(\d+))?\)[.,;:!?'"`»\]}>]*$/.exec(value);
  if (diagnostic && !/^[a-z][a-z\d+.-]*:\/\//i.test(diagnostic[1])) {
    const range = rangeOf(diagnostic[2], undefined, diagnostic[3]);
    return range && looksLikeFile(diagnostic[1]) ? { path: diagnostic[1], ...range } : null;
  }
  value = value.replace(TRAILING_PUNCTUATION, "");
  if (!value) return null;

  if (/^file:\/\//i.test(value)) {
    if (!URL.canParse(value)) return null;
    const url = new URL(value);
    if (url.host && url.host !== "localhost") return null;
    let path: string;
    try { path = decodeURIComponent(url.pathname); } catch { return null; }
    // `file:///C:/repo/a.ts` → `C:/repo/a.ts`
    if (/^\/[A-Za-z]:\//.test(path)) path = path.slice(1);
    const hash = /^#L(\d+)(?:C\d+)?(?:-L?(\d+)(?:C\d+)?)?$/i.exec(url.hash);
    if (url.hash && !hash) return looksLikeFile(path) ? { path } : null;
    const range = rangeOf(hash?.[1], hash?.[2]);
    return range && looksLikeFile(path) ? { path, ...range } : null;
  }
  if (/^[a-z][a-z\d+.-]*:\/\//i.test(value) || /^(?:mailto|javascript|data):/i.test(value)) return null;

  const anchor = /^(.+?)#L(\d+)(?:C(\d+))?(?:-L?(\d+)(?:C\d+)?)?$/i.exec(value);
  if (anchor) {
    const range = rangeOf(anchor[2], anchor[4], anchor[3]);
    return range && looksLikeFile(anchor[1]) ? { path: anchor[1], ...range } : null;
  }
  // A Windows drive letter (`C:\…`) is part of the path, not a line separator.
  const drive = /^[A-Za-z]:[\\/]/.test(value) ? value.slice(0, 2) : "";
  const rest = value.slice(drive.length);
  const colon = /^(.+?):(\d+)(?:(?::(\d+))|(?:-(\d+)))?$/.exec(rest);
  if (colon) {
    const path = drive + colon[1];
    const range = rangeOf(colon[2], colon[4], colon[3]);
    return range && looksLikeFile(path) ? { path, ...range } : null;
  }
  if (rest.includes(":")) return null;
  return looksLikeFile(value) ? { path: value } : null;
}

/** Splits highlighter tokens into lines for the numbered preview. */
export function tokenLines(tokens: readonly Token[]): Token[][] {
  const lines: Token[][] = [[]];
  for (const token of tokens) {
    token.text.split("\n").forEach((part, index) => {
      if (index > 0) lines.push([]);
      if (part) lines[lines.length - 1].push({ text: part, ...(token.kind && { kind: token.kind }) });
    });
  }
  return lines;
}

/** Character offset of the start of a 1-based line (clamped to the text). */
export function lineStartOffset(text: string, line: number) {
  let offset = 0;
  for (let current = 1; current < line; current++) {
    const next = text.indexOf("\n", offset);
    if (next === -1) return offset;
    offset = next + 1;
  }
  return offset;
}

/** 1-based line that contains a character offset. */
export function lineAtOffset(text: string, offset: number) {
  let line = 1;
  for (let index = 0; index < Math.min(offset, text.length); index++) if (text.charCodeAt(index) === 10) line++;
  return line;
}

export function countLines(text: string) {
  let lines = 1;
  for (let index = 0; index < text.length; index++) if (text.charCodeAt(index) === 10) lines++;
  return lines;
}

export const INDENT = "  ";

export interface TextEdit { text: string; selectionStart: number; selectionEnd: number }

/**
 * Tab / Shift+Tab in the editor. A caret or single-line selection with Tab inserts two spaces; a selection
 * spanning lines (or Shift+Tab anywhere) indents or outdents every touched line by two spaces.
 */
export function applyIndent(text: string, selectionStart: number, selectionEnd: number, outdent: boolean): TextEdit {
  const start = Math.max(0, Math.min(selectionStart, selectionEnd, text.length));
  const end = Math.max(0, Math.min(Math.max(selectionStart, selectionEnd), text.length));
  const multiLine = text.slice(start, end).includes("\n");
  if (!outdent && !multiLine) {
    return { text: text.slice(0, start) + INDENT + text.slice(end), selectionStart: start + INDENT.length, selectionEnd: start + INDENT.length };
  }
  const blockStart = text.lastIndexOf("\n", start - 1) + 1;
  // A selection ending right after a newline does not touch the next line.
  const effectiveEnd = multiLine && end > start && text[end - 1] === "\n" ? end - 1 : end;
  const nextBreak = text.indexOf("\n", effectiveEnd);
  const blockEnd = nextBreak === -1 ? text.length : nextBreak;
  const lines = text.slice(blockStart, blockEnd).split("\n");
  let firstDelta = 0;
  let totalDelta = 0;
  const changed = lines.map((line, index) => {
    if (!outdent) {
      const delta = INDENT.length;
      if (index === 0) firstDelta = delta;
      totalDelta += delta;
      return INDENT + line;
    }
    const remove = line.startsWith(INDENT) ? INDENT.length : line.startsWith(" ") || line.startsWith("\t") ? 1 : 0;
    if (index === 0) firstDelta = -remove;
    totalDelta -= remove;
    return line.slice(remove);
  });
  const next = text.slice(0, blockStart) + changed.join("\n") + text.slice(blockEnd);
  const caretLine = start - blockStart;
  const newStart = Math.max(blockStart, start + (outdent ? -Math.min(-firstDelta, caretLine) : firstDelta));
  const newEnd = start === end ? newStart : Math.max(newStart, end + totalDelta);
  return { text: next, selectionStart: newStart, selectionEnd: newEnd };
}

/** Error shape from the API client (`ApiRequestError`), duck-typed. */
export function isFileConflict(error: unknown) {
  if (!error || typeof error !== "object") return false;
  const failure = error as { status?: unknown; code?: unknown };
  return failure.code === "file_conflict" || (failure.status === 409 && failure.code === undefined);
}

/** Line ending used by the file, so saving does not silently convert CRLF files. */
export function detectLineEnding(text: string): "\r\n" | "\n" {
  const crlf = text.indexOf("\r\n");
  return crlf !== -1 && crlf <= text.indexOf("\n") ? "\r\n" : "\n";
}
