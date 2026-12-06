/**
 * Pure model for the T3-style Keybindings settings (KeybindingsSettingsV2).
 *
 * Storage stays inside `AppSettings.keybindings` (Record<string, string>), whose keys the server accepts
 * when they match /^[a-z0-9][a-z0-9_.:-]{0,127}$/i:
 * - `<commandId>`               → chord override for the default binding ("" unbinds it), as before.
 * - `when:<commandId>`          → When-context override for the default binding.
 * - `alias:<commandId>:<n>`     → an extra binding the user added with «Legg til snarvei».
 * - `when:alias:<commandId>:<n>`→ When-context for that extra binding.
 *
 * Legacy command IDs from `lib/keybindings.ts` keep their IDs, so existing overrides still apply.
 */
import { COMMANDS, keyLabel, normalizeChord, type Keybindings } from "../../lib/keybindings.ts";
import { normalizeSearch, textMatches } from "../../lib/settings-compat.ts";

export type KeybindingGroupV2 = "Navigasjon" | "Tråder" | "Flater og komponist";
export const KEYBINDING_GROUPS_V2: readonly KeybindingGroupV2[] = ["Navigasjon", "Tråder", "Flater og komponist"];

export interface KeybindingCommandV2 {
  id: string;
  label: string;
  group: KeybindingGroupV2;
  /** Default chord in `normalizeChord` form; "" means unbound by default. */
  keys: string;
  /** Default When context. */
  when: string;
  keywords?: string;
}

export const WHEN_ALWAYS = "Always";
export const WHEN_OPTIONS: readonly string[] = [
  WHEN_ALWAYS,
  "!terminalFocus",
  "!terminalFocus && !previewFocus",
  "composerFocus",
  "rightPanelOpen && !terminalFocus",
  "!modelPickerOpen && isDesktop",
  "!modelPickerOpen && isDesktop && !terminalFocus",
];

const NOT_TERMINAL = "!terminalFocus";
const threadJumps: KeybindingCommandV2[] = Array.from({ length: 9 }, (_, index) => ({
  id: `thread-jump-${index + 1}`, label: `Hopp til tråd ${index + 1}`, group: "Tråder",
  keys: `Mod+${index + 1}`, when: "!modelPickerOpen && isDesktop && !terminalFocus", keywords: "thread jump",
}));

export const KEYBINDING_COMMANDS_V2: readonly KeybindingCommandV2[] = [
  { id: "palette", label: "Kommandopalett", group: "Navigasjon", keys: "Mod+K", when: NOT_TERMINAL, keywords: "command palette" },
  { id: "editor-open-favorite", label: "Åpne i favoritteditor", group: "Navigasjon", keys: "Mod+O", when: NOT_TERMINAL, keywords: "editor open favorite" },
  { id: "file-picker", label: "Filvelger", group: "Navigasjon", keys: "Mod+P", when: NOT_TERMINAL, keywords: "file picker" },
  { id: "nav-back", label: "Naviger tilbake", group: "Navigasjon", keys: "Mod+[", when: NOT_TERMINAL, keywords: "navigation back" },
  { id: "nav-forward", label: "Naviger fram", group: "Navigasjon", keys: "Mod+]", when: NOT_TERMINAL, keywords: "navigation forward" },
  { id: "project-search", label: "Prosjektsøk", group: "Navigasjon", keys: "Mod+Shift+F", when: NOT_TERMINAL, keywords: "project search" },
  { id: "right-panel-close", label: "Lukk høyrepanel", group: "Navigasjon", keys: "Mod+W", when: NOT_TERMINAL, keywords: "right panel close" },
  { id: "right-panel-new", label: "Ny flate i høyrepanel", group: "Navigasjon", keys: "Mod+T", when: "rightPanelOpen && !terminalFocus", keywords: "right panel new surface" },
  { id: "sidebar", label: "Sidepanel av/på", group: "Navigasjon", keys: "Mod+B", when: NOT_TERMINAL, keywords: "sidebar toggle" },
  { id: "settings", label: "Innstillinger", group: "Navigasjon", keys: "Mod+,", when: NOT_TERMINAL, keywords: "settings" },

  { id: "find-thread", label: "Finn i tråd", group: "Tråder", keys: "Mod+F", when: "!terminalFocus && !previewFocus", keywords: "chat find" },
  { id: "new-thread", label: "Ny tråd", group: "Tråder", keys: "Mod+N", when: NOT_TERMINAL, keywords: "chat new" },
  { id: "new-local-thread", label: "Ny lokal tråd", group: "Tråder", keys: "Mod+Shift+N", when: NOT_TERMINAL, keywords: "chat new local" },
  { id: "pr-copy-number", label: "Kopier PR-nummer", group: "Tråder", keys: "Mod+Shift+K", when: NOT_TERMINAL, keywords: "pull request copy number" },
  { id: "pr-copy-link", label: "Kopier PR-lenke eller tråd", group: "Tråder", keys: "Mod+Shift+C", when: NOT_TERMINAL, keywords: "pull request copy link thread" },
  { id: "queue-edit-last", label: "Rediger siste melding i kø", group: "Tråder", keys: "Alt+ArrowUp", when: "composerFocus", keywords: "queue edit last queued message" },
  ...threadJumps,
  { id: "pin-thread", label: "Fest tråd", group: "Tråder", keys: "Mod+Shift+P", when: NOT_TERMINAL, keywords: "pin thread" },
  { id: "archive-thread", label: "Arkiver tråd", group: "Tråder", keys: "", when: NOT_TERMINAL, keywords: "archive thread" },
  { id: "settle-thread", label: "Marker som ferdig", group: "Tråder", keys: "Mod+Shift+S", when: NOT_TERMINAL, keywords: "settle thread done" },

  { id: "diff", label: "Diff", group: "Flater og komponist", keys: "Mod+Shift+D", when: NOT_TERMINAL, keywords: "diff panel surface" },
  { id: "files", label: "Filer", group: "Flater og komponist", keys: "Mod+Shift+E", when: NOT_TERMINAL, keywords: "files explorer surface" },
  { id: "terminal", label: "Terminal", group: "Flater og komponist", keys: "Mod+Shift+J", when: WHEN_ALWAYS, keywords: "terminal surface" },
  { id: "git-panel", label: "Høyrepanel av/på", group: "Flater og komponist", keys: "Mod+Alt+B", when: NOT_TERMINAL, keywords: "right panel toggle" },
  { id: "composer-steer-inverse", label: "Styr/kø motsatt", group: "Flater og komponist", keys: "Mod+Enter", when: "composerFocus", keywords: "steer queue inverse composer send" },
  { id: "model-picker", label: "Modellvelger", group: "Flater og komponist", keys: "Mod+Shift+M", when: "composerFocus", keywords: "model picker" },
  { id: "permissions", label: "Tillatelser", group: "Flater og komponist", keys: "Mod+Shift+A", when: "composerFocus", keywords: "permissions" },
];

/** Command IDs that are new in V2 (not in `lib/keybindings.ts` COMMANDS). */
export const NEW_COMMAND_IDS_V2: readonly string[] = KEYBINDING_COMMANDS_V2
  .map(command => command.id).filter(id => !COMMANDS.some(legacy => legacy.id === id));

const commandById = new Map(KEYBINDING_COMMANDS_V2.map(command => [command.id, command]));
export const commandV2 = (id: string) => commandById.get(id);

/* ------------------------------------------------------------------------------------------------
 * When expressions: «Always» or a conjunction of (optionally negated) context flags.
 * ---------------------------------------------------------------------------------------------- */

const flag = /^!?[a-z][a-z0-9]*$/i;

export function normalizeWhen(value: string | undefined): string | undefined {
  const text = (value ?? "").trim();
  if (!text || text.toLowerCase() === "always") return WHEN_ALWAYS;
  const parts = text.split("&&").map(part => part.trim().replace(/^!\s+/, "!"));
  if (!parts.every(part => flag.test(part))) return;
  return [...new Set(parts)].join(" && ");
}

/** A stored or passed When value; a missing value means «use the command's default», not «Always». */
const storedContext = (value: string | undefined) => value === undefined ? undefined : normalizeWhen(value);

function literals(when: string) {
  const normalized = normalizeWhen(when);
  if (!normalized || normalized === WHEN_ALWAYS) return [];
  return normalized.split(" && ").map(part => ({ name: part.replace(/^!/, ""), value: !part.startsWith("!") }));
}

/**
 * True when some UI state satisfies both contexts. Only one element can have focus at a time, so two
 * different `*Focus` flags that must both be true never overlap.
 */
export function whenOverlaps(a: string, b: string): boolean {
  const state = new Map<string, boolean>();
  for (const { name, value } of [...literals(a), ...literals(b)]) {
    if (state.has(name) && state.get(name) !== value) return false;
    state.set(name, value);
  }
  const focused = [...state].filter(([name, value]) => value && /Focus$/.test(name));
  return focused.length <= 1;
}

/* ------------------------------------------------------------------------------------------------
 * Rows: one per default binding, plus one per user-added alias.
 * ---------------------------------------------------------------------------------------------- */

export interface KeybindingRowV2 {
  /** Storage key for the chord: the command ID or `alias:<id>:<n>`. */
  key: string;
  command: KeybindingCommandV2;
  chord: string;
  when: string;
  custom: boolean;
  overridden: boolean;
}

const aliasPattern = /^alias:([a-z0-9-]+):(\d{1,3})$/;
export const whenKey = (rowKey: string) => `when:${rowKey}`;

export function resolveRowsV2(overrides: Keybindings = {}): KeybindingRowV2[] {
  const rows: KeybindingRowV2[] = [];
  for (const command of KEYBINDING_COMMANDS_V2) {
    const raw = overrides[command.id];
    const chord = raw === undefined ? command.keys : raw === "" ? "" : normalizeChord(raw) ?? command.keys;
    const storedWhen = overrides[whenKey(command.id)];
    const when = storedContext(storedWhen) ?? command.when;
    rows.push({
      key: command.id, command, chord, when, custom: false,
      overridden: Object.hasOwn(overrides, command.id) || Object.hasOwn(overrides, whenKey(command.id)),
    });
    const aliases = Object.keys(overrides).flatMap(key => {
      const match = aliasPattern.exec(key);
      return match && match[1] === command.id ? [[key, Number(match[2])] as const] : [];
    }).sort((a, b) => a[1] - b[1]);
    for (const [key] of aliases) {
      const chordValue = normalizeChord(overrides[key]);
      if (chordValue === undefined) continue;
      rows.push({
        key, command, chord: chordValue, when: storedContext(overrides[whenKey(key)]) ?? command.when,
        custom: true, overridden: true,
      });
    }
  }
  return rows;
}

export function nextAliasKey(commandId: string, overrides: Keybindings = {}) {
  let index = 1;
  while (Object.hasOwn(overrides, `alias:${commandId}:${index}`)) index++;
  return `alias:${commandId}:${index}`;
}

/** Overrides after `row` gets `chord` (undefined keeps it) and `when` (undefined keeps it). */
export function withRowChange(overrides: Keybindings, row: Pick<KeybindingRowV2, "key" | "command" | "custom">,
  change: { chord?: string; when?: string }): Keybindings {
  const next = { ...overrides };
  if (change.chord !== undefined) {
    if (row.custom && change.chord === "") {
      delete next[row.key];
      delete next[whenKey(row.key)];
      return next;
    }
    if (!row.custom && change.chord === row.command.keys) delete next[row.key];
    else next[row.key] = change.chord;
  }
  if (change.when !== undefined) {
    if (!row.custom && change.when === row.command.when) delete next[whenKey(row.key)];
    else next[whenKey(row.key)] = change.when;
  }
  return next;
}

export function withRowReset(overrides: Keybindings, rowKey: string): Keybindings {
  const next = { ...overrides };
  delete next[rowKey];
  delete next[whenKey(rowKey)];
  return next;
}

export function withAlias(overrides: Keybindings, commandId: string, chord: string, when?: string): Keybindings {
  const key = nextAliasKey(commandId, overrides);
  const command = commandV2(commandId);
  const next = { ...overrides, [key]: chord };
  const normalized = storedContext(when);
  if (normalized && normalized !== command?.when) next[whenKey(key)] = normalized;
  return next;
}

/* ------------------------------------------------------------------------------------------------
 * Conflicts: same chord in overlapping When contexts.
 * ---------------------------------------------------------------------------------------------- */

export function conflictsFor(row: Pick<KeybindingRowV2, "key" | "chord" | "when">, rows: readonly KeybindingRowV2[]) {
  if (!row.chord) return [];
  return rows.filter(other => other.key !== row.key && other.chord === row.chord && whenOverlaps(other.when, row.when));
}

export interface KeybindingConflictV2 { chord: string; rows: KeybindingRowV2[] }

export function allConflicts(rows: readonly KeybindingRowV2[]): KeybindingConflictV2[] {
  const seen = new Set<string>();
  const result: KeybindingConflictV2[] = [];
  for (const row of rows) {
    if (seen.has(row.key)) continue;
    const clashes = conflictsFor(row, rows);
    if (!clashes.length) continue;
    const members = [row, ...clashes.filter(other => !seen.has(other.key))];
    members.forEach(member => seen.add(member.key));
    result.push({ chord: row.chord, rows: members });
  }
  return result;
}

/* ------------------------------------------------------------------------------------------------
 * Display, search and dispatcher bridge.
 * ---------------------------------------------------------------------------------------------- */

const arrowNames: Record<string, string> = { ArrowUp: "Up", ArrowDown: "Down", ArrowLeft: "Left", ArrowRight: "Right" };
const appleGlyphs: Record<string, string> = { Alt: "⌥", Shift: "⇧", Enter: "↩", Backspace: "⌫" };

/** Individual key caps for a chord: `["Ctrl", "K"]`, or `["⌘", "K"]` on Apple devices. */
export function chordParts(chord: string, apple = keyLabel("Mod+K").startsWith("⌘")): string[] {
  if (!chord) return [];
  return chord.split("+").map(part => {
    if (part === "Mod") return apple ? "⌘" : "Ctrl";
    if (apple && appleGlyphs[part]) return appleGlyphs[part];
    return arrowNames[part] ?? part;
  });
}

export function chordText(chord: string, apple?: boolean) {
  const glyphs = apple ?? keyLabel("Mod+K").startsWith("⌘");
  return chordParts(chord, glyphs).join(glyphs ? "" : "+");
}

export function rowMatches(row: KeybindingRowV2, query: string) {
  if (!query.trim()) return true;
  const chord = row.chord;
  return textMatches([
    row.command.label, row.command.group, row.command.id, row.command.keywords ?? "", row.when,
    chord, chordParts(chord).join("+"), chordParts(chord, false).join("+"),
  ].join(" "), query);
}

/**
 * Overrides for the legacy dispatcher (`commandFor` in lib/keybindings.ts): legacy commands whose V2
 * default differs get it as an override, so the shortcuts the panel shows are the ones that fire.
 */
export function legacyOverridesV2(overrides: Keybindings = {}): Keybindings {
  const result: Keybindings = {};
  for (const legacy of COMMANDS) {
    const command = commandV2(legacy.id);
    if (Object.hasOwn(overrides, legacy.id)) result[legacy.id] = overrides[legacy.id];
    else if (command && command.keys !== legacy.keys) result[legacy.id] = command.keys;
  }
  return result;
}

/* ------------------------------------------------------------------------------------------------
 * JSON view: `[{ "command", "key", "when" }]`, like T3 Code's keybindings.json.
 * ---------------------------------------------------------------------------------------------- */

const keyAliases: Record<string, string> = {
  mod: "Mod", cmdorctrl: "Mod", alt: "Alt", option: "Alt", shift: "Shift", up: "ArrowUp", down: "ArrowDown",
  left: "ArrowLeft", right: "ArrowRight", enter: "Enter", return: "Enter", space: "Space", tab: "Tab",
  backspace: "Backspace", delete: "Delete", home: "Home", end: "End", pageup: "PageUp", pagedown: "PageDown",
};

/** Accepts T3 Code spellings such as `mod+shift+k` or `alt+up` and returns the stored chord form. */
export function parseChordInput(input: string): string | undefined {
  const parts = input.trim().split("+").map(part => part.trim());
  if (parts.some(part => !part)) return;
  return normalizeChord(parts.map(part => keyAliases[part.toLowerCase()]
    ?? (/^f\d{1,2}$/i.test(part) ? part.toUpperCase() : /^arrow(?:up|down|left|right)$/i.test(part) ? keyAliases[part.slice(5).toLowerCase()]
    : part.length === 1 ? part.toUpperCase() : part)).join("+"));
}

export interface KeybindingJsonEntry { command: string; key: string; when: string }

export function toKeybindingsJson(overrides: Keybindings = {}): string {
  const entries: KeybindingJsonEntry[] = resolveRowsV2(overrides)
    .map(row => ({ command: row.command.id, key: row.chord, when: row.when }));
  return JSON.stringify(entries, null, 2);
}

export type KeybindingsImport = { ok: true; overrides: Keybindings } | { ok: false; errors: string[] };

/**
 * Parses the JSON view back into overrides. The first entry for a command replaces its default
 * binding; further entries become extra bindings. Commands that are left out keep their defaults.
 */
export function parseKeybindingsJson(text: string, base: Keybindings = {}): KeybindingsImport {
  let data: unknown;
  try { data = JSON.parse(text); } catch (error) {
    return { ok: false, errors: [`Ugyldig JSON: ${error instanceof Error ? error.message : String(error)}`] };
  }
  if (!Array.isArray(data)) return { ok: false, errors: ["JSON-en må være en liste med snarveier."] };
  const errors: string[] = [];
  const next: Keybindings = {};
  // Keep stored keys this module does not own (for example from newer versions).
  for (const [key, value] of Object.entries(base)) {
    const owned = commandById.has(key) || aliasPattern.test(key) || key.startsWith("when:");
    if (!owned) next[key] = value;
  }
  const seen = new Set<string>();
  data.forEach((entry, index) => {
    const at = `Oppføring ${index + 1}`;
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) { errors.push(`${at}: må være et objekt.`); return; }
    const { command: id, key, when } = entry as Record<string, unknown>;
    const command = typeof id === "string" ? commandV2(id) : undefined;
    if (!command) { errors.push(`${at}: ukjent kommando ${JSON.stringify(id)}.`); return; }
    if (typeof key !== "string") { errors.push(`${at}: «key» må være tekst.`); return; }
    const chord = key.trim() === "" ? "" : parseChordInput(key);
    if (chord === undefined) { errors.push(`${at}: ugyldig tastekombinasjon «${key}». Bruk en valgtast, for eksempel Mod+K.`); return; }
    if (when !== undefined && typeof when !== "string") { errors.push(`${at}: «when» må være tekst.`); return; }
    const context = when === undefined ? command.when : normalizeWhen(when);
    if (!context) { errors.push(`${at}: ugyldig Når-uttrykk «${String(when)}».`); return; }
    if (!seen.has(command.id)) {
      seen.add(command.id);
      if (chord !== command.keys) next[command.id] = chord;
      if (context !== command.when) next[whenKey(command.id)] = context;
    } else if (chord) {
      const aliasKey = nextAliasKey(command.id, next);
      next[aliasKey] = chord;
      if (context !== command.when) next[whenKey(aliasKey)] = context;
    }
  });
  if (Object.keys(next).length > 256) errors.push("For mange snarveier (maks 256 lagrede verdier).");
  return errors.length ? { ok: false, errors } : { ok: true, overrides: next };
}

/* ------------------------------------------------------------------------------------------------
 * Settings search metadata.
 * ---------------------------------------------------------------------------------------------- */

export interface KeybindingsSearchItem {
  id: string;
  section: "shortcuts";
  group: string;
  label: string;
  keys: string;
  keywords: string;
}

export const KEYBINDINGS_SEARCH_ITEMS: readonly KeybindingsSearchItem[] = [
  { id: "keybindings-scope", section: "shortcuts", group: "Tastatursnarveier", label: "Gjelder for", keys: "",
    keywords: "omfang prosjekter miljøer scope" },
  { id: "keybindings-search", section: "shortcuts", group: "Tastatursnarveier", label: "Søk i tastatursnarveier", keys: "",
    keywords: "søk hurtigtast keybindings" },
  { id: "keybindings-add", section: "shortcuts", group: "Tastatursnarveier", label: "Legg til snarvei", keys: "",
    keywords: "ny egendefinert alias add keybinding" },
  { id: "keybindings-json", section: "shortcuts", group: "Tastatursnarveier", label: "Vis JSON", keys: "",
    keywords: "json import eksport kopier keybindings.json" },
  ...KEYBINDING_COMMANDS_V2.map(command => ({
    id: `keybinding-${command.id}`, section: "shortcuts" as const, group: command.group, label: command.label,
    keys: command.keys, keywords: normalizeSearch([command.keywords ?? "", command.when, chordParts(command.keys, false).join("+")].join(" ")),
  })),
];
