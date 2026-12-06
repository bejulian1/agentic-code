/**
 * What the composer does with a submitted `/command`: `/goal`, `/steer`, `/compact` and `/clear` run here, the
 * panel commands (`/diff`, `/files`, `/terminal`, `/details`, `/fork`, `/settings`, `/find`) are handed to the app.
 * Pure so the parsing and the decisions can be tested without React.
 */
import { parseSlashCommand, resolveFollowUpDelivery, type FollowUpDelivery, type SlashCommandIdV2 } from "./follow-up.ts";

/**
 * The turn `/compact` sends: an ordinary message asking the agent to write a compact summary of the thread so
 * far. The earlier messages stay in the thread and in the agent's context; nothing is deleted or replaced.
 */
export const COMPACT_PROMPT = [
  "Skriv et kompakt sammendrag av tråden så langt: målet, beslutningene som er tatt, filene som er endret,",
  "hva som gjenstår og eventuelle åpne spørsmål. Bruk punktlister, og ta med alt du trenger for å fortsette arbeidet",
  "ut fra dette sammendraget.",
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

/** Plans that send a turn with text the command builds; with attachments the draft is sent as a message instead. */
const SENDING_PLANS = new Set<ComposerCommandPlan["kind"]>(["goal-set", "steer", "compact"]);

/**
 * The command plan for a submitted draft when attachments are queued too: commands that only act locally
 * (`/plan`, `/model`, `/diff`, `/clear`, hints …) still run and keep the attachments, while commands that send
 * their own text fall back to an ordinary message so the attachments are never dropped.
 */
export function planSubmittedCommand(text: string, state: ComposerCommandState, hasAttachments: boolean): ComposerCommandPlan | null {
  const plan = planComposerCommand(text, state);
  if (!plan) return null;
  if (hasAttachments && SENDING_PLANS.has(plan.kind)) return null;
  return plan;
}

export interface ComposerKeyState {
  enterToSend: boolean;
  mac: boolean;
  /** A turn runs in this thread, so a message is a follow-up (steer or queue). */
  followUp: boolean;
  pendingApproval: boolean;
}

/**
 * What an Enter keydown in the composer does. The composer owns every send — plain Enter, Ctrl/⌘+Enter and the
 * inverted follow-up — so attachments, `/commands`, «Enter sender melding» and the approval lock all apply the
 * same way. `null` leaves the key alone (a newline, or the approval keys handled separately).
 */
export function composerEnterAction(
  event: { key: string; ctrlKey: boolean; metaKey: boolean; shiftKey: boolean; altKey: boolean },
  state: ComposerKeyState,
): { invert: boolean } | null {
  if (event.key !== "Enter" || event.altKey || state.pendingApproval) return null;
  const modifier = event.metaKey || event.ctrlKey;
  const invert = state.followUp && isInvertedSend(event, state.enterToSend, state.mac);
  if (modifier) return event.shiftKey && !invert ? null : { invert };
  if (event.shiftKey || !state.enterToSend) return null;
  return { invert: false };
}

/** Window event the app dispatches for «Styr/kø motsatt» on a non-Enter chord; the composer submits inverted. */
export const COMPOSER_SUBMIT_EVENT = "agentic:composer-submit";

/** Window event the timeline's «Siter» button dispatches; the composer adds `detail.text` as a pending citation. */
export const COMPOSER_CITE_EVENT = "agentic:composer-cite";

export function requestCitation(text: string, target: Pick<EventTarget, "dispatchEvent"> = window) {
  target.dispatchEvent(new CustomEvent<{ text: string }>(COMPOSER_CITE_EVENT, { detail: { text } }));
}
