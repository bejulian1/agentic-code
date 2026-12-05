export const COMMANDS = [
  { id: "palette", label: "Kommandopalett", group: "Navigasjon", scope: "global", keys: "Mod+K" },
  { id: "sidebar", label: "Sidepanel", group: "Navigasjon", scope: "workspace", keys: "Mod+B" },
  { id: "git-panel", label: "Høyrepanel", group: "Navigasjon", scope: "workspace", keys: "Mod+Alt+B" },
  { id: "settings", label: "Innstillinger", group: "Navigasjon", scope: "global", keys: "Mod+," },
  { id: "new-thread", label: "Ny tråd", group: "Tråder", scope: "workspace", keys: "Alt+N" },
  { id: "find-thread", label: "Finn i tråd", group: "Tråder", scope: "thread", keys: "Mod+F" },
  { id: "pin-thread", label: "Fest tråd", group: "Tråder", scope: "thread", keys: "Mod+Shift+P" },
  { id: "settle-thread", label: "Marker som ferdig", group: "Tråder", scope: "thread", keys: "Mod+Shift+S" },
  { id: "diff", label: "Diff-panel", group: "Arbeidsflater", scope: "project", keys: "Mod+D" },
  { id: "files", label: "Filutforsker", group: "Arbeidsflater", scope: "project", keys: "Mod+P" },
  { id: "terminal", label: "Terminal", group: "Arbeidsflater", scope: "project", keys: "Mod+J" },
  { id: "model-picker", label: "Modellvelger", group: "Meldingsfelt", scope: "composer", keys: "Mod+Shift+M" },
  { id: "permissions", label: "Tillatelser", group: "Meldingsfelt", scope: "composer", keys: "Mod+Shift+A" },
] as const;

export type Command = typeof COMMANDS[number];
export type CommandId = Command["id"];
export type CommandScope = Command["scope"];
export type Keybindings = Record<string, string>;
const modifiers = ["Mod", "Alt", "Shift"] as const;
const namedKeys = /^(?:Arrow(?:Up|Down|Left|Right)|F(?:[1-9]|1[0-2])|Backspace|Delete|Enter|Space|Tab|Home|End|PageUp|PageDown)$/;

export function normalizeChord(value: string): string | undefined {
  if (!value) return "";
  const parts = value.split("+");
  const key = parts.pop()!;
  const keys = modifiers.filter(modifier => parts.includes(modifier));
  if (keys.length !== parts.length || (!/^[A-Z0-9,.;/\[\]\\=-]$/.test(key) && !namedKeys.test(key))) return;
  // Unmodified letters, arrows and editing keys belong to text inputs.
  if (!keys.some(key => key !== "Shift") && !/^F\d+$/.test(key)) return;
  return [...keys, key].join("+");
}

const applePlatform = (platform = globalThis.navigator?.platform ?? "") => /Mac|iPhone|iPad/.test(platform);

export function eventChord(event: Pick<KeyboardEvent, "key" | "code" | "ctrlKey" | "metaKey" | "altKey" | "shiftKey">, platform?: string) {
  const { key, code, ctrlKey, metaKey, altKey, shiftKey } = event;
  const apple = applePlatform(platform);
  if (apple ? ctrlKey : metaKey) return;
  const mod = apple ? metaKey : ctrlKey;
  const physical = /^Key[A-Z]$/.test(code) ? code.slice(3) : undefined;
  const keyName = key.length === 1 ? /^[a-z0-9]$/i.test(key) ? key.toUpperCase()
    : (altKey && physical) || (key === " " ? "Space" : key) : key === "Dead" && altKey ? physical : key;
  if (!keyName) return;
  return normalizeChord([mod ? "Mod" : "", altKey ? "Alt" : "", shiftKey ? "Shift" : "", keyName].filter(Boolean).join("+"));
}

export function bindingFor(command: Command, overrides?: Keybindings) {
  return normalizeChord(overrides?.[command.id] ?? command.keys) ?? command.keys;
}

export function conflictFor(id: CommandId, chord: string, overrides?: Keybindings) {
  const binding = normalizeChord(chord);
  if (binding) return COMMANDS.find(command => command.id !== id && bindingFor(command, overrides) === binding);
}

export function commandFor(event: KeyboardEvent, overrides: Keybindings | undefined, scopes: ReadonlySet<CommandScope>) {
  if (event.defaultPrevented || event.repeat || event.isComposing || event.getModifierState?.("AltGraph")) return;
  const chord = eventChord(event);
  if (chord) return COMMANDS.find(command => scopes.has(command.scope) && bindingFor(command, overrides) === chord);
}

export function keyLabel(chord: string) {
  const apple = applePlatform();
  return chord.replace(/^Mod(?=\+)/, apple ? "⌘" : "Ctrl");
}

export function shortcutHint(id: CommandId, overrides?: Keybindings) {
  const command = COMMANDS.find(entry => entry.id === id)!;
  const binding = bindingFor(command, overrides);
  return {
    label: keyLabel(binding),
    aria: binding ? binding.replace(/^Mod(?=\+)/, applePlatform() ? "Meta" : "Control") : undefined,
  };
}
