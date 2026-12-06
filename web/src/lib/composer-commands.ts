/**
 * What the composer does with a submitted `/command`: `/goal`, `/steer`, `/compact` and `/clear` run here, the
 * panel commands (`/diff`, `/files`, `/terminal`, `/details`, `/fork`, `/settings`, `/find`) are handed to the app.
 * Pure so the parsing and the decisions can be tested without React.
 */
import { parseSlashCommand, resolveFollowUpDelivery, type FollowUpDelivery, type SlashCommandIdV2 } from "./follow-up.ts";

/** The turn `/compact` sends: the agent condenses the conversation so far into a short working summary. */
export const COMPACT_PROMPT = [
  "Komprimer samtalen så langt: skriv et kort, presist sammendrag av målet, beslutningene som er tatt, filene som er endret,",
  "hva som gjenstår og eventuelle åpne spørsmål. Bruk punktlister. Dette sammendraget erstatter den lange historikken som kontekst",
  "for resten av tråden, så ikke utelat noe du trenger for å fortsette.",
].join(" ");

export type ComposerCommandPlan =
  /** Turn on Goal mode with this summary; `send` also starts a turn with it (nothing is running yet). */
  | { kind: "goal-set"; goal: string; send: boolean }
  /** `/goal` alone while a goal is active clears it. */
  | { kind: "goal-clear" }
  /** `/goal` alone without an active goal: explain the syntax. */
  | { kind: "goal-missing" }
  /** `/steer <text>`: into the running turn, or a normal send when nothing runs. */
  | { kind: "steer"; text: string; delivery: "steer" | "send" }
  | { kind: "steer-missing" }
  /** `/compact`: sends the compact prompt (queued behind a running turn). */
  | { kind: "compact"; text: string; delivery: "queue" | "send" }
  /** `/clear`: empties the draft and starts a fresh thread in the project. */
  | { kind: "clear" }
  /** `/plan` toggles plan mode, `/model` opens the picker. */
  | { kind: "local"; id: "plan" | "model" }
  /** Everything else is the app's (`/diff`, `/files`, `/terminal`, `/details`, `/fork`, `/settings`, `/find`). */
  | { kind: "app"; id: SlashCommandIdV2 };

export interface ComposerCommandState {
  /** Whether a thread exists (thread-only commands need one). */
  hasThread: boolean;
  running: boolean;
  goalMode: boolean;
}

/**
 * The plan for a submitted draft, or null when it is an ordinary message (no known `/command`, or a thread-only
 * command without a thread, which is then sent as text).
 */
export function planComposerCommand(text: string, state: ComposerCommandState): ComposerCommandPlan | null {
  const parsed = parseSlashCommand(text);
  if (!parsed) return null;
  const { command, argument } = parsed;
  switch (command.id) {
    case "goal":
      if (argument) return { kind: "goal-set", goal: argument, send: !state.running };
      return state.hasThread && state.goalMode ? { kind: "goal-clear" } : { kind: "goal-missing" };
    case "steer":
      if (!argument) return { kind: "steer-missing" };
      return { kind: "steer", text: argument, delivery: state.running && state.hasThread ? "steer" : "send" };
    case "compact":
      if (!state.hasThread) return null;
      return { kind: "compact", text: argument ? `${COMPACT_PROMPT}\n\nLegg særlig vekt på: ${argument}` : COMPACT_PROMPT,
        delivery: state.running ? "queue" : "send" };
    case "clear":
      return { kind: "clear" };
    case "plan":
    case "model":
      return { kind: "local", id: command.id };
    default:
      if (command.thread && !state.hasThread) return null;
      return { kind: "app", id: command.id };
  }
}

/**
 * The follow-up delivery for a message sent while a turn runs, and the send button's wording. `invert` is the
 * one-message flip (Ctrl/⌘+Enter with «Enter sender», Ctrl/⌘+Shift+Enter without it).
 */
export function followUpSend(defaultBehavior: FollowUpDelivery | undefined, invert: boolean) {
  const delivery = resolveFollowUpDelivery(defaultBehavior ?? "steer", invert);
  return { delivery, label: delivery === "steer" ? "Styr nå" : "Legg i kø" };
}

/** Whether a keydown flips steer ↔ queue for this one message. */
export function isInvertedSend(event: { ctrlKey: boolean; metaKey: boolean; shiftKey: boolean }, enterToSend: boolean, mac: boolean) {
  const modifier = mac ? event.metaKey : event.ctrlKey;
  return enterToSend ? modifier && !event.shiftKey : modifier && event.shiftKey;
}
