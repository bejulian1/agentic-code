/**
 * Pure helpers for the chat timeline's workspace details: the left-margin message minimap (fisheye wave), the
 * stacked subagent cluster, «Åpne underagent i» and «Synlighet for verktøykall». Free of React so the
 * `node --test` suite can import it directly.
 */
import type { TimelineItem } from "../../../shared/protocol.ts";

export type SubagentItem = Extract<TimelineItem, { type: "subagent" }>;
type Step = Extract<TimelineItem, { type: "thinking" | "tool" }>;

/* ------------------------------------------------------------------ minimap */

/** The minimap appears once a thread has this many user turns. */
export const MINIMAP_MIN_TURNS = 4;
/** …and only on viewports at least this wide. */
export const MINIMAP_MIN_VIEWPORT = 768;

export interface MinimapEntry {
  /** The user message's item ID (also its `data-message-id`). */
  id: string;
  /** The prompt on one line. */
  prompt: string;
  /** Plain-text start of the turn's final assistant answer ("" while none exists). */
  preview: string;
}

const PREVIEW_MAX = 280;

/** Collapses Markdown into readable plain text for a short preview. */
export function plainPreview(markdown: string, max = PREVIEW_MAX) {
  const text = markdown
    .replace(/```[^\n]*\n[\s\S]*?(?:```|$)/g, " ")
    .replace(/!?\[([^\]\n]*)\]\([^)\n]*\)/g, "$1")
    .replace(/`([^`\n]*)`/g, "$1")
    .replace(/^\s{0,3}(?:#{1,6}\s+|>\s?|[-+*]\s+(?:\[[ xX]\]\s+)?|\d+[.)]\s+)/gm, "")
    .replace(/(\*\*|__|~~)(.+?)\1/g, "$2")
    .replace(/(^|[^\w*])[*_]([^*_\n]+)[*_](?=[^\w*]|$)/g, "$1$2")
    .replace(/\s+/g, " ")
    .trim();
  if (text.length <= max) return text;
  const cut = text.slice(0, max - 1);
  const space = cut.lastIndexOf(" ");
  return `${(space > max * 0.6 ? cut.slice(0, space) : cut).trimEnd()}…`;
}

/**
 * Preview text per assistant item, so a streaming tick re-runs the Markdown regexes only for the answer that
 * changed, not for every earlier turn. Bounded; the oldest entries fall out first.
 */
export class PreviewCache {
  private readonly items = new Map<string, { text: string; preview: string }>();
  private readonly limit: number;
  constructor(limit = 400) { this.limit = limit; }
  get(id: string, text: string) {
    const hit = this.items.get(id);
    if (hit && hit.text === text) return hit.preview;
    const preview = plainPreview(text);
    this.items.delete(id);
    this.items.set(id, { text, preview });
    if (this.items.size > this.limit) this.items.delete(this.items.keys().next().value as string);
    return preview;
  }
  get size() { return this.items.size; }
}

const sharedPreviews = new PreviewCache();

/** One entry per user message, oldest first, with the last assistant answer that followed it before the next prompt. */
export function minimapEntries(timeline: readonly TimelineItem[], previews: PreviewCache = sharedPreviews): MinimapEntry[] {
  const entries: MinimapEntry[] = [];
  let answer: { id: string; text: string } | null = null;
  const flush = () => {
    const last = entries.at(-1);
    if (last && answer) last.preview = previews.get(answer.id, answer.text);
  };
  for (const item of timeline) {
    if (item.type === "user") {
      flush();
      answer = null;
      entries.push({ id: item.id, prompt: item.text.replace(/\s+/g, " ").trim() || "Vedlegg", preview: "" });
    } else if (item.type === "assistant" && entries.length && item.text.trim()) {
      answer = { id: item.id, text: item.text };
    }
  }
  flush();
  return entries;
}

/** Whether two entry lists render the same (so a streaming tick that changed nothing keeps the old array). */
export function sameMinimapEntries(a: readonly MinimapEntry[], b: readonly MinimapEntry[]) {
  return a.length === b.length && a.every((entry, index) => entry.id === b[index].id && entry.prompt === b[index].prompt
    && entry.preview === b[index].preview);
}

/** Dash row height bounds in px. */
export const MINIMAP_ROW = { max: 7, min: 3 } as const;

/**
 * Fits the rail into the height it has: rows shrink from 7 px towards 3 px as prompts pile up, and when even that
 * does not fit, the oldest prompts drop off the top so the newest ones are never clipped. `start` is the index of
 * the first entry shown.
 */
export function minimapLayout(count: number, available: number) {
  const room = Number.isFinite(available) && available > 0 ? available : count * MINIMAP_ROW.max;
  const row = Math.max(MINIMAP_ROW.min, Math.min(MINIMAP_ROW.max, Math.floor(room / Math.max(1, count))));
  const fits = Math.max(1, Math.floor(room / row));
  return { row, start: Math.max(0, count - fits) };
}

export interface FisheyeOptions {
  /** Resting dash width in px. */
  base?: number;
  /** Extra width at the hovered dash in px. */
  boost?: number;
  /** Spread of the wave, in dashes. */
  sigma?: number;
}

/** Gaussian falloff: 1 at the hovered dash, approaching 0 a few dashes away. */
export function fisheyeFactor(distance: number, sigma = 1.6) {
  return Math.exp(-(distance * distance) / (2 * sigma * sigma));
}

/** Width of every dash for the current hover. Without a hover all dashes rest at `base`. */
export function fisheyeWidths(count: number, hovered: number | null, { base = 8, boost = 12, sigma = 1.6 }: FisheyeOptions = {}) {
  return Array.from({ length: Math.max(0, count) }, (_, index) => hovered === null || hovered < 0
    ? base : Math.round((base + boost * fisheyeFactor(index - hovered, sigma)) * 10) / 10);
}

/**
 * The turn being read: the last user message whose top has passed a reading line a third of the way down the
 * viewport. `tops` are message tops relative to the scroller's top edge (negative = scrolled past).
 */
export function activeMinimapIndex(tops: readonly (number | null)[], viewportHeight: number) {
  const line = Math.max(48, viewportHeight / 3);
  let active = -1;
  tops.forEach((top, index) => { if (top !== null && top <= line) active = index; });
  return active < 0 ? (tops.some((top) => top !== null) ? 0 : -1) : active;
}

/* ------------------------------------------------------------------ subagent cluster */

/**
 * Gathers a turn's subagents into one cluster at the place of the first one, when there are two or more. Other
 * entries keep their order. With fewer than two subagents the list comes back unchanged.
 */
export function clusterSubagents<T>(entries: readonly T[], pick: (entry: T) => SubagentItem | undefined): Array<T | { cluster: SubagentItem[] }> {
  const items = entries.flatMap((entry) => pick(entry) ?? []);
  if (items.length < 2) return [...entries];
  const result: Array<T | { cluster: SubagentItem[] }> = [];
  let placed = false;
  for (const entry of entries) {
    if (!pick(entry)) result.push(entry);
    else if (!placed) { result.push({ cluster: items }); placed = true; }
  }
  return result;
}

export interface SubagentClusterSummary {
  total: number;
  running: number;
  /** «4 subagenter». */
  label: string;
  /** «4 jobber», or the finished state when none run. */
  status: string;
  titles: string[];
  /** Time since the earliest subagent started while any still runs, otherwise the span the group took. */
  elapsedMs: number;
  /** «Venter på 4 subagenter» while any run, otherwise "". */
  waiting: string;
}

export function subagentClusterSummary(
  items: readonly SubagentItem[], now: number, isRunning: (item: SubagentItem) => boolean = (item) => item.status === "running",
): SubagentClusterSummary {
  const running = items.filter(isRunning);
  const failed = items.filter((item) => item.status === "error").length;
  const start = items.reduce((earliest, item) => Math.min(earliest, item.createdAt), Number.POSITIVE_INFINITY);
  const end = items.reduce((latest, item) => Math.max(latest, item.createdAt), 0);
  const total = items.length;
  const plural = (count: number) => count === 1 ? "1 subagent" : `${count} subagenter`;
  return {
    total,
    running: running.length,
    label: plural(total),
    status: running.length ? `${running.length} jobber` : failed ? `${failed} feilet` : "Ferdig",
    titles: (running.length ? running : items).map((item) => item.title),
    elapsedMs: Number.isFinite(start) ? Math.max(0, (running.length ? now : end) - start) : 0,
    waiting: running.length ? `Venter på ${plural(running.length)}` : "",
  };
}

/* ------------------------------------------------------------------ settings */

export type SubagentOpenTarget = "side-panel" | "main-view";

/**
 * Where a click on a subagent opens it. The setting decides plain clicks; Ctrl/⌘-click and middle-click always
 * open the full thread in the main view.
 */
export function subagentOpenTarget(
  setting: string | null | undefined, event?: { ctrlKey?: boolean; metaKey?: boolean; button?: number } | null,
): SubagentOpenTarget {
  if (event && (event.ctrlKey || event.metaKey || event.button === 1)) return "main-view";
  return setting === "main-view" ? "main-view" : "side-panel";
}

export type ToolCallVisibility = "all" | "hide-successful" | "zen";

function isStep(item: TimelineItem): item is Step {
  return item.type === "tool" || item.type === "thinking";
}

function stepRunning(step: Step) {
  return step.type === "tool" ? step.status === "running" : step.streaming;
}

/**
 * «Synlighet for verktøykall»: `all` keeps every step, `hide-successful` drops finished tool calls (running and
 * failed ones and thinking stay), `zen` drops every tool call and thought except those still running.
 */
export function filterToolCalls<T extends TimelineItem>(items: readonly T[], visibility: string | null | undefined): T[] {
  if (visibility === "hide-successful") return items.filter((item) => item.type !== "tool" || item.status !== "done");
  if (visibility === "zen") return items.filter((item) => !isStep(item) || stepRunning(item));
  return [...items];
}
