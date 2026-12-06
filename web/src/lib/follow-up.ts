/** Follow-up delivery while a turn runs (steer now or queue for later) and the v2 slash command list. */
import type { QueuedTurnItem } from "../../../shared/protocol.ts";
import { SLASH_COMMANDS, type SlashCommand } from "./composer-suggest.ts";

export type FollowUpDelivery = "steer" | "queue";

/**
 * The delivery for one follow-up sent while the agent is working. The setting (`followUpBehavior`) picks the
 * default; holding Ctrl/Cmd while pressing Enter flips it for that single message.
 */
export function resolveFollowUpDelivery(defaultBehavior: FollowUpDelivery, invertModifier: boolean): FollowUpDelivery {
  const base: FollowUpDelivery = defaultBehavior === "queue" ? "queue" : "steer";
  if (!invertModifier) return base;
  return base === "steer" ? "queue" : "steer";
}

/** Whether a keydown carries the one-message flip modifier (Cmd on macOS, Ctrl elsewhere). */
export function isFollowUpInvert(event: Pick<KeyboardEvent, "ctrlKey" | "metaKey">, mac: boolean) {
  return mac ? event.metaKey : event.ctrlKey;
}

/** Human labels for the send button and its tooltip. */
export function followUpLabel(delivery: FollowUpDelivery) {
  return delivery === "steer"
    ? { short: "Styr", long: "Styr nå – meldingen sendes inn i turen som pågår" }
    : { short: "Kø", long: "Legg i kø – sendes når agenten er ferdig" };
}

/** One-line preview of a queued message: whitespace collapsed, cut on a word boundary when possible. */
export function queuePreview(text: string, max = 120) {
  const line = text.replace(/\s+/g, " ").trim();
  if (line.length <= max) return line;
  const cut = line.slice(0, max - 1);
  const space = cut.lastIndexOf(" ");
  return `${(space > max * 0.6 ? cut.slice(0, space) : cut).trimEnd()}…`;
}

/** Queue items in delivery order (oldest first), with their 1-based position. */
export function orderedQueue(items: readonly QueuedTurnItem[]) {
  return [...items].sort((a, b) => a.createdAt - b.createdAt).map((item, index) => ({ item, position: index + 1 }));
}

export type SlashCommandIdV2 = SlashCommand["id"] | "goal" | "compact" | "steer" | "find";

export interface SlashCommandV2 extends Omit<SlashCommand, "id"> {
  id: SlashCommandIdV2;
  /** Takes text after the command (`/goal Ship the release`). */
  argument?: string;
  /** Only meaningful while a turn is running. */
  running?: boolean;
}

const V2_ADDITIONS: readonly SlashCommandV2[] = [
  { id: "goal", label: "/goal", hint: "Sett et mål agenten jobber mot til det er nådd", argument: "mål", thread: true },
  { id: "compact", label: "/compact", hint: "Be agenten skrive et kompakt sammendrag av tråden (historikken beholdes)", thread: true },
  { id: "steer", label: "/steer", hint: "Styr turen som pågår uten å vente", argument: "melding", thread: true, running: true },
  { id: "find", label: "/find", hint: "Søk i tråden" },
];

/** The composer's commands: the existing list (`/plan`, `/model`, `/diff`, `/files`, `/terminal`, `/fork`, `/clear` …) plus the v2 additions. */
export const SLASH_COMMANDS_V2: readonly SlashCommandV2[] = (() => {
  const seen = new Set<string>();
  const list: SlashCommandV2[] = [];
  for (const command of [...SLASH_COMMANDS, ...V2_ADDITIONS]) {
    if (seen.has(command.id)) continue;
    seen.add(command.id);
    list.push(command);
  }
  return list;
})();

/** Splits `/goal Ship it` into the command and its argument; null when the text is not a known command. */
export function parseSlashCommand(text: string): { command: SlashCommandV2; argument: string } | null {
  const match = /^\/([a-z]+)(?:\s+([\s\S]*))?$/i.exec(text.trim());
  if (!match) return null;
  const command = SLASH_COMMANDS_V2.find((entry) => entry.id === match[1].toLowerCase());
  return command ? { command, argument: (match[2] ?? "").trim() } : null;
}
