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
