/**
 * Dispatches keyboard events to Keybindings V2 commands: the defaults from `KEYBINDING_COMMANDS_V2`, the user's
 * overrides, extra aliases (`alias:<id>:<n>`) and When contexts (`when:<row>`) as stored in `settings.keybindings`.
 */
import { normalizeWhen, resolveRowsV2, WHEN_ALWAYS } from "../components/settings/keybindings-v2-model.ts";
import { eventChord, type Keybindings } from "./keybindings.ts";

/** UI state that When expressions read. Unknown flags count as false. */
export type ShortcutContext = Partial<Record<
  "terminalFocus" | "previewFocus" | "composerFocus" | "rightPanelOpen" | "modelPickerOpen" | "isDesktop", boolean
>>;

export function whenMatches(when: string, context: ShortcutContext): boolean {
  const normalized = normalizeWhen(when);
  if (!normalized) return false;
  if (normalized === WHEN_ALWAYS) return true;
  return normalized.split(" && ").every((part) => {
    const negated = part.startsWith("!");
    const value = !!context[part.replace(/^!/, "") as keyof ShortcutContext];
    return negated ? !value : value;
  });
}

type ShortcutEvent = Pick<KeyboardEvent, "key" | "code" | "ctrlKey" | "metaKey" | "altKey" | "shiftKey"> &
  Partial<Pick<KeyboardEvent, "defaultPrevented" | "repeat" | "isComposing" | "getModifierState">>;

/** The V2 command ID bound to this event in this context, or undefined. */
export function commandForV2(event: ShortcutEvent, overrides: Keybindings | undefined, context: ShortcutContext, platform?: string) {
  if (event.defaultPrevented || event.repeat || event.isComposing || event.getModifierState?.("AltGraph")) return;
  const chord = eventChord(event, platform);
  if (!chord) return;
  return resolveRowsV2(overrides ?? {}).find((row) => row.chord === chord && whenMatches(row.when, context))?.command.id;
}

/** `thread-jump-3` → 3. */
export function threadJumpIndex(commandId: string) {
  const match = /^thread-jump-([1-9])$/.exec(commandId);
  return match ? Number(match[1]) : undefined;
}
