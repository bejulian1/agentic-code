/** Trigger detection and token replacement for the composer's `/`, `@` and `$` suggestion menu. */

export type TriggerChar = "/" | "@" | "$";

export interface Trigger {
  char: TriggerChar;
  query: string;
  /** Index of the trigger character. */
  start: number;
  /** Index after the typed query (the caret). */
  end: number;
}

/**
 * The trigger token that ends at the caret. `/` only counts at the start of the message, so paths and
 * fractions stay plain text. `@` and `$` count at the start or after whitespace or an opening bracket.
 */
export function findTrigger(text: string, caret: number): Trigger | null {
  if (caret < 1 || caret > text.length) return null;
  let at = caret;
  while (at > 0 && !/\s/.test(text[at - 1])) at--;
  // An opening bracket may precede a mention: «(@src/app.ts)».
  if (/[([{]/.test(text[at] ?? "") && /[@$]/.test(text[at + 1] ?? "")) at++;
  const token = text.slice(at, caret);
  const char = token[0];
  const query = token.slice(1);
  if (!token || query.length > 160) return null;
  if (char === "@") return { char, query, start: at, end: caret };
  if (char === "$") return /^[\p{L}\p{N}_.:-]*$/u.test(query) ? { char, query, start: at, end: caret } : null;
  if (char === "/") return !text.slice(0, at).trim() && !query.includes("/") ? { char, query, start: at, end: caret } : null;
  return null;
}

/** Replaces the trigger token with `insert` and a trailing space. Returns the new text and caret. */
export function applySuggestion(text: string, trigger: Trigger, insert: string) {
  const after = text.slice(trigger.end);
  const spacer = after.startsWith(" ") || insert.endsWith("\n") ? "" : " ";
  const next = text.slice(0, trigger.start) + insert + spacer + after;
  return { text: next, caret: trigger.start + insert.length + spacer.length };
}

/** `@path` with spaces quoted, so the agent and the adapters see one token. */
export function mentionFor(path: string) {
  return /\s/.test(path) ? `@"${path.replace(/"/g, '\\"')}"` : `@${path}`;
}

/** Inserts a workspace file or folder reference at the caret with clean surrounding whitespace. */
export function insertPromptMention(text: string, caret: number, relativePath: string, kind: "file" | "dir") {
  const safeCaret = Math.max(0, Math.min(caret, text.length));
  const cleaned = relativePath.replace(/^\/+|\/+$/g, "");
  const formatted = kind === "dir" ? (cleaned ? `${cleaned}/` : "./") : cleaned;
  const token = mentionFor(formatted);
  const before = text.slice(0, safeCaret);
  const after = text.slice(safeCaret);
  const leading = before.length > 0 && !/[\s([{]$/.test(before) ? " " : "";
  const trailing = after.startsWith(" ") ? "" : " ";
  const next = `${before}${leading}${token}${trailing}${after}`;
  return { text: next, caret: before.length + leading.length + token.length + trailing.length };
}

const EXCLUDED_FOLDER_SEGMENTS = new Set([".git", "node_modules", ".hg", ".svn", ".ds_store"]);

export interface FolderUploadSelection<T extends { name: string; webkitRelativePath?: string }> {
  files: T[];
  excludedCount: number;
  truncatedCount: number;
  notice: string | null;
}

/**
 * Filters files selected via a folder picker (`webkitdirectory`): drops ignored VCS/dependency trees and caps at
 * the remaining attachment budget so selecting a large folder never floods the composer with dozens of errors.
 */
export function filterFolderUploadFiles<T extends { name: string; webkitRelativePath?: string }>(
  files: readonly T[],
  remainingSlots: number,
): FolderUploadSelection<T> {
  const kept: T[] = [];
  let excludedCount = 0;
  for (const file of files) {
    const raw = (file.webkitRelativePath || file.name || "").replace(/\\/g, "/");
    const segments = raw.split("/").filter(Boolean);
    if (segments.some((segment) => EXCLUDED_FOLDER_SEGMENTS.has(segment.toLowerCase()))) {
      excludedCount++;
      continue;
    }
    kept.push(file);
  }
  const budget = Math.max(0, remainingSlots);
  const accepted = kept.slice(0, budget);
  const truncatedCount = Math.max(0, kept.length - accepted.length);
  const parts: string[] = [];
  if (truncatedCount > 0) {
    parts.push(budget === 0
      ? `En melding kan ha opptil ${MAX_ATTACHMENTS} vedlegg.`
      : `${truncatedCount} ekstra ${truncatedCount === 1 ? "fil" : "filer"} i mappen ble hoppet over (maks ${MAX_ATTACHMENTS} vedlegg per melding).`);
  }
  if (!accepted.length && excludedCount > 0) {
    parts.push("Mappen inneholdt bare utelatte filer (.git, node_modules o.l.).");
  }
  return { files: accepted, excludedCount, truncatedCount, notice: parts.length ? parts.join(" ") : null };
}

export interface SlashCommand {
  id: "plan" | "clear" | "model" | "diff" | "files" | "terminal" | "settings" | "fork" | "details";
  label: string;
  hint: string;
  /** Only available inside a saved thread. */
  thread?: boolean;
}

export const SLASH_COMMANDS: readonly SlashCommand[] = [
  { id: "plan", label: "/plan", hint: "Slå planmodus av eller på" },
  { id: "model", label: "/model", hint: "Velg modell og tenkeinnsats" },
  { id: "diff", label: "/diff", hint: "Åpne endringene i høyrepanelet" },
  { id: "files", label: "/files", hint: "Åpne filutforskeren" },
  { id: "terminal", label: "/terminal", hint: "Åpne en terminal i arbeidsområdet" },
  { id: "details", label: "/details", hint: "Vis tråddetaljer og underagenter", thread: true },
  { id: "fork", label: "/fork", hint: "Forgren tråden til en ny tråd", thread: true },
  { id: "clear", label: "/clear", hint: "Start en ny tråd i samme prosjekt" },
  { id: "settings", label: "/settings", hint: "Åpne innstillinger" },
];

function normalize(value: string) {
  return value.toLocaleLowerCase("nb").normalize("NFKD").replace(/\p{M}/gu, "");
}

/** Prefix matches first, then substring matches, in list order. */
export function rankByQuery<T>(items: readonly T[], query: string, text: (item: T) => string, limit = 8): T[] {
  const term = normalize(query.trim());
  if (!term) return items.slice(0, limit);
  const scored = items.map((item, index) => {
    const value = normalize(text(item));
    const at = value.indexOf(term);
    return { item, index, score: at < 0 ? -1 : at === 0 ? 0 : value[at - 1] === "/" || value[at - 1] === "-" ? 1 : 2 };
  }).filter((entry) => entry.score >= 0);
  return scored.sort((a, b) => a.score - b.score || a.index - b.index).slice(0, limit).map((entry) => entry.item);
}

/* ---------------------------------------------------------------------------------------------------------------
 * Attachment validation. Mirrors the server's content sniffing (server/src/attachments.ts) so a file the server
 * would refuse is rejected when it is queued, with a message that names the file.
 * ------------------------------------------------------------------------------------------------------------- */

/** Largest file the composer uploads as an attachment (the server accepts 10 MiB). */
export const MAX_ATTACHMENT_BYTES = 10 * 1024 * 1024;
/** Most attachments one message can carry. */
export const MAX_ATTACHMENTS = 12;

export type AttachmentKind = "image" | "pdf" | "text";

const IMAGE_TYPES = new Set(["image/png", "image/jpeg", "image/gif", "image/webp", "image/bmp"]);

/** Classifies file bytes the same way the server does, or `null` when the server would refuse them. */
export function classifyAttachmentBytes(bytes: Uint8Array, declaredType = ""): AttachmentKind | null {
  if (!bytes.length) return null;
  const ascii = (start: number, end: number) => String.fromCharCode(...bytes.subarray(start, end));
  const png = [137, 80, 78, 71, 13, 10, 26, 10];
  if (png.every((value, index) => bytes[index] === value)) return "image";
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return "image";
  if (/^GIF8[79]a/.test(ascii(0, 6))) return "image";
  if (ascii(0, 4) === "RIFF" && ascii(8, 12) === "WEBP") return "image";
  if (ascii(0, 2) === "BM" && declaredType === "image/bmp") return "image";
  if (ascii(0, 5) === "%PDF-") return "pdf";
  if (IMAGE_TYPES.has(declaredType) || declaredType === "application/pdf" || bytes.includes(0)) return null;
  try {
    new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    return "text";
  } catch {
    return null;
  }
}

export interface AttachmentCandidate { name: string; size: number; type: string }

/**
 * Checks what can be known without reading the file: emptiness, size and the per-message limit.
 * Returns a Norwegian reason that names the file, or `undefined` when the file may be queued.
 * `queued` is how many attachments are already waiting.
 */
export function attachmentProblem(file: AttachmentCandidate, queued: number): string | undefined {
  const name = file.name || "Innlimt fil";
  if (queued >= MAX_ATTACHMENTS) return `«${name}» ble ikke lagt ved: en melding kan ha opptil ${MAX_ATTACHMENTS} vedlegg.`;
  if (file.size === 0) return `«${name}» er tom og ble ikke lagt ved.`;
  if (file.size > MAX_ATTACHMENT_BYTES) return `«${name}» er større enn 10 MB og ble ikke lagt ved.`;
  return undefined;
}

/** The reason shown when the bytes are not an image, a PDF or UTF-8 text. */
export function unsupportedAttachment(name: string) {
  return `«${name || "Innlimt fil"}» ble ikke lagt ved: velg et bilde, en PDF eller en UTF-8-tekstfil.`;
}

/**
 * Whether a paste should insert text rather than attach files. Office apps and browsers often put a rendered
 * image of the selection next to its text; the text wins unless the clipboard holds only files.
 */
export function pasteAsText(types: readonly string[], text: string) {
  return types.includes("text/plain") && text.trim().length > 0;
}

/**
 * The `/` menu: matching slash commands first, then — with «Vis ferdigheter i /-menyen» on — matching skills, so
 * `/review` also finds a «review» skill. Choosing a skill inserts `$name`, exactly as the `$` menu does.
 */
export function slashMenuItems<C, S>(commands: readonly C[], skills: readonly S[], query: string, options: {
  commandText: (command: C) => string; skillText: (skill: S) => string; showSkills: boolean;
}): ({ kind: "command"; item: C } | { kind: "skill"; item: S })[] {
  const ranked = rankByQuery(commands, query, options.commandText, 14).map((item) => ({ kind: "command" as const, item }));
  if (!options.showSkills) return ranked;
  return [...ranked, ...rankByQuery(skills, query, options.skillText, 6).map((item) => ({ kind: "skill" as const, item }))];
}

/** Longest citation kept from a selection; longer selections are cut with «…». */
export const MAX_CITATION_LENGTH = 4_000;

/**
 * Tidies selected chat text for a citation: unified line endings, no trailing spaces, at most one empty line
 * between paragraphs, trimmed and capped. Paragraph breaks are kept.
 */
export function cleanCitation(text: string): string {
  const cleaned = text.replace(/\r\n?/g, "\n").replace(/\u00a0/g, " ").replace(/[ \t]+$/gm, "")
    .replace(/\n{3,}/g, "\n\n");
  const trimmed = cleaned.trim();
  return trimmed.length > MAX_CITATION_LENGTH ? `${trimmed.slice(0, MAX_CITATION_LENGTH - 1).trimEnd()}…` : trimmed;
}

/** Adds a citation unless it is empty or already pending (clicking «Siter» twice adds it once). */
export function addCitation(citations: readonly string[], text: string): string[] {
  const cleaned = cleanCitation(text);
  if (!cleaned || citations.includes(cleaned)) return [...citations];
  return [...citations, cleaned];
}

/**
 * The message sent with citations: each one as a Markdown blockquote (`> line`, `>` for empty lines), then the
 * user's own text after an empty line. Without citations the body is returned as it is.
 */
export function formatMessageWithCitations(citations: readonly string[], body: string): string {
  const quotes = citations.map(cleanCitation).filter(Boolean)
    .map((citation) => citation.split("\n").map((line) => line ? `> ${line}` : ">").join("\n"));
  const text = body.trim();
  if (!quotes.length) return text;
  return text ? `${quotes.join("\n\n")}\n\n${text}` : quotes.join("\n\n");
}
