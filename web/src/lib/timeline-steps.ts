/**
 * One calm line for a collapsed group of tool calls or thoughts, as in T3: «Kjørte 1 kommando», «Leste 3 filer,
 * redigerte 1 fil», «Oppgaver 2/6», «Tenkte». Pure so the wording can be tested without React.
 */
import type { TimelineItem } from "../../../shared/protocol.ts";

type Tool = Extract<TimelineItem, { type: "tool" }>;
type Thinking = Extract<TimelineItem, { type: "thinking" }>;
export type TimelineStep = Tool | Thinking;

type Kind = "command" | "read" | "edit" | "search" | "web" | "todo" | "other";

const KINDS: ReadonlyArray<readonly [Kind, RegExp]> = [
  ["todo", /todo|update_?plan|task_?list|\bplan\b/i],
  ["command", /bash|shell|terminal|command|exec|run_?(?:cmd|command)|\bsh\b|powershell/i],
  ["edit", /edit|write|patch|replace|create_?file|apply|multiedit|str_replace|notebook/i],
  ["read", /(?:^|[^a-z])(?:read|view|cat\b|open_?file|get_?file)/i],
  ["search", /grep|glob|search|find|ls\b|list_?(?:dir|files)/i],
  ["web", /fetch|web|browse|http|url/i],
];

export function toolKind(name: string): Kind {
  return KINDS.find(([, pattern]) => pattern.test(name))?.[0] ?? "other";
}

const plural = (count: number, one: string, many: string) => `${count} ${count === 1 ? one : many}`;

/** «Oppgaver 2/6» from a todo/plan tool's input (`{ todos: [{ status }] }` or `{ plan: [{ status }] }`), if it parses. */
export function todoProgress(input: string | undefined): { done: number; total: number } | null {
  if (!input) return null;
  let parsed: unknown;
  try { parsed = JSON.parse(input); } catch { return null; }
  const record = parsed && typeof parsed === "object" ? parsed as Record<string, unknown> : null;
  const list = Array.isArray(parsed) ? parsed : Array.isArray(record?.todos) ? record.todos : Array.isArray(record?.plan) ? record.plan
    : Array.isArray(record?.items) ? record.items : null;
  if (!list?.length) return null;
  const done = list.filter((entry) => entry && typeof entry === "object"
    && /^(?:completed|done|complete)$/i.test(String((entry as Record<string, unknown>).status ?? ""))).length;
  return { done, total: list.length };
}

/** The collapsed line for a group of steps of one type. `active` adds an ellipsis while anything still runs. */
export function summarizeSteps(steps: readonly TimelineStep[]): string {
  if (!steps.length) return "";
  const active = steps.some((step) => step.type === "thinking" ? step.streaming : step.status === "running");
  if (steps[0].type === "thinking") return active ? "Tenker…" : "Tenkte";
  const tools = steps.filter((step): step is Tool => step.type === "tool");
  const counts = new Map<Kind, number>();
  let todo: { done: number; total: number } | null = null;
  for (const tool of tools) {
    const kind = toolKind(tool.name);
    if (kind === "todo") todo = todoProgress(tool.input) ?? todo;
    counts.set(kind, (counts.get(kind) ?? 0) + 1);
  }
  const parts: string[] = [];
  const add = (kind: Kind, label: (count: number) => string) => { const count = counts.get(kind); if (count) parts.push(label(count)); };
  add("command", (n) => `${active ? "Kjører" : "Kjørte"} ${plural(n, "kommando", "kommandoer")}`);
  add("read", (n) => `leste ${plural(n, "fil", "filer")}`);
  add("edit", (n) => `redigerte ${plural(n, "fil", "filer")}`);
  add("search", (n) => `søkte ${n === 1 ? "én gang" : `${n} ganger`}`);
  add("web", (n) => `hentet ${plural(n, "side", "sider")}`);
  if (counts.get("todo")) parts.push(todo ? `oppgaver ${todo.done}/${todo.total}` : "oppdaterte oppgaver");
  if (counts.get("other")) parts.push(tools.length === 1 ? tools[0].name : `${plural(counts.get("other")!, "annet verktøy", "andre verktøy")}`);
  const line = parts.join(", ");
  const text = line.charAt(0).toLocaleUpperCase("nb") + line.slice(1);
  return active && !text.endsWith("…") ? `${text} …` : text;
}

/** Scrolled further than this from the end, the timeline offers «Rull til bunnen». */
export const SCROLL_TO_END_THRESHOLD = 160;

/** Whether the floating «⌄ Rull til bunnen» pill shows for this scroll position. */
export function showScrollToEnd(metrics: { scrollHeight: number; scrollTop: number; clientHeight: number }, threshold = SCROLL_TO_END_THRESHOLD) {
  return metrics.scrollHeight - metrics.scrollTop - metrics.clientHeight > threshold;
}
