import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { commandFor, COMMANDS, type CommandScope } from "../src/lib/keybindings.ts";
import {
  allConflicts, chordParts, chordText, conflictsFor, KEYBINDING_COMMANDS_V2, KEYBINDING_GROUPS_V2, KEYBINDINGS_SEARCH_ITEMS,
  legacyOverridesV2, NEW_COMMAND_IDS_V2, normalizeWhen, parseKeybindingsJson, resolveRowsV2, rowMatches, toKeybindingsJson,
  WHEN_ALWAYS, WHEN_OPTIONS, whenOverlaps, withAlias, withRowChange, withRowReset,
} from "../src/components/settings/keybindings-v2-model.ts";

const source = readFileSync(new URL("../src/components/settings/KeybindingsSettingsV2.tsx", import.meta.url), "utf8");
const serverKey = /^[a-z0-9][a-z0-9_.:-]{0,127}$/i;
const row = (key: string, overrides = {}) => resolveRowsV2(overrides).find(entry => entry.key === key)!;

test("catalog matches the T3 groups, defaults and When contexts", () => {
  assert.deepEqual(KEYBINDING_GROUPS_V2, ["Navigasjon", "Tråder", "Flater og komponist"]);
  const expected: Record<string, [string, string]> = {
    palette: ["Mod+K", "!terminalFocus"], "editor-open-favorite": ["Mod+O", "!terminalFocus"], "file-picker": ["Mod+P", "!terminalFocus"],
    "nav-back": ["Mod+[", "!terminalFocus"], "nav-forward": ["Mod+]", "!terminalFocus"], "project-search": ["Mod+Shift+F", "!terminalFocus"],
    "right-panel-close": ["Mod+W", "!terminalFocus"], "right-panel-new": ["Mod+T", "rightPanelOpen && !terminalFocus"],
    sidebar: ["Mod+B", "!terminalFocus"], settings: ["Mod+,", "!terminalFocus"],
    "find-thread": ["Mod+F", "!terminalFocus && !previewFocus"], "new-thread": ["Mod+N", "!terminalFocus"],
    "new-local-thread": ["Mod+Shift+N", "!terminalFocus"], "pr-copy-number": ["Mod+Shift+K", "!terminalFocus"],
    "pr-copy-link": ["Mod+Shift+C", "!terminalFocus"], "queue-edit-last": ["Alt+ArrowUp", "composerFocus"],
    "thread-jump-1": ["Mod+1", "!modelPickerOpen && isDesktop && !terminalFocus"], "thread-jump-9": ["Mod+9", "!modelPickerOpen && isDesktop && !terminalFocus"],
    "pin-thread": ["Mod+Shift+P", "!terminalFocus"], "archive-thread": ["", "!terminalFocus"],
    diff: ["Mod+Shift+D", "!terminalFocus"], files: ["Mod+Shift+E", "!terminalFocus"], terminal: ["Mod+Shift+J", WHEN_ALWAYS],
    "composer-steer-inverse": ["Mod+Enter", "composerFocus"],
  };
  for (const [id, [keys, when]] of Object.entries(expected)) {
    const command = KEYBINDING_COMMANDS_V2.find(entry => entry.id === id);
    assert.ok(command, id);
    assert.equal(command.keys, keys, id);
    assert.equal(command.when, when, id);
    assert.ok(WHEN_OPTIONS.includes(command.when), id);
  }
  // Every legacy command stays editable, and the IDs are unique and storable on the server.
  for (const legacy of COMMANDS) assert.ok(KEYBINDING_COMMANDS_V2.some(command => command.id === legacy.id), legacy.id);
  const ids = KEYBINDING_COMMANDS_V2.map(command => command.id);
  assert.equal(new Set(ids).size, ids.length);
  for (const id of ids) for (const key of [id, `when:${id}`, `alias:${id}:12`, `when:alias:${id}:12`]) assert.match(key, serverKey);
  assert.ok(NEW_COMMAND_IDS_V2.includes("editor-open-favorite"));
  assert.ok(!NEW_COMMAND_IDS_V2.includes("palette"));
  assert.equal(allConflicts(resolveRowsV2()).length, 0, "defaults must not clash");
});

test("When contexts normalize and overlap like T3 Code", () => {
  assert.equal(normalizeWhen(""), WHEN_ALWAYS);
  assert.equal(normalizeWhen("always"), WHEN_ALWAYS);
  assert.equal(normalizeWhen(" !terminalFocus&&!previewFocus "), "!terminalFocus && !previewFocus");
  assert.equal(normalizeWhen("a || b"), undefined);
  assert.equal(normalizeWhen("!"), undefined);
  assert.ok(whenOverlaps(WHEN_ALWAYS, "composerFocus"));
  assert.ok(whenOverlaps("!terminalFocus", "!terminalFocus && !previewFocus"));
  assert.ok(!whenOverlaps("terminalFocus", "!terminalFocus"));
  assert.ok(!whenOverlaps("composerFocus", "terminalFocus"), "only one element has focus");
  assert.ok(whenOverlaps("composerFocus", "!terminalFocus"));
});

test("rows apply overrides, When changes, aliases and resets", () => {
  let overrides = withRowChange({}, row("palette"), { chord: "Mod+G" });
  assert.deepEqual(overrides, { palette: "Mod+G" });
  assert.equal(row("palette", overrides).chord, "Mod+G");
  assert.ok(row("palette", overrides).overridden);
  overrides = withRowChange(overrides, row("palette", overrides), { when: WHEN_ALWAYS });
  assert.equal(overrides["when:palette"], WHEN_ALWAYS);
  assert.equal(row("palette", overrides).when, WHEN_ALWAYS);
  overrides = withRowChange(overrides, row("palette", overrides), { chord: "Mod+K", when: "!terminalFocus" });
  assert.deepEqual(overrides, {}, "choosing the default again removes the override");

  overrides = withRowChange({}, row("new-thread"), { chord: "" });
  assert.equal(row("new-thread", overrides).chord, "");
  assert.deepEqual(withRowReset(overrides, "new-thread"), {});
  assert.equal(row("palette", { palette: "nonsense" }).chord, "Mod+K");

  overrides = withAlias({}, "palette", "Mod+Shift+L", "composerFocus");
  overrides = withAlias(overrides, "palette", "F2");
  assert.deepEqual(overrides, { "alias:palette:1": "Mod+Shift+L", "when:alias:palette:1": "composerFocus", "alias:palette:2": "F2" });
  const aliases = resolveRowsV2(overrides).filter(entry => entry.custom);
  assert.deepEqual(aliases.map(entry => [entry.key, entry.chord, entry.when]),
    [["alias:palette:1", "Mod+Shift+L", "composerFocus"], ["alias:palette:2", "F2", "!terminalFocus"]]);
  const removed = withRowChange(overrides, aliases[0], { chord: "" });
  assert.deepEqual(removed, { "alias:palette:2": "F2" });
});

test("conflicts only count overlapping When scopes", () => {
  const rows = resolveRowsV2({ "file-picker": "Mod+K" });
  const clash = conflictsFor(row("file-picker", { "file-picker": "Mod+K" }), rows);
  assert.deepEqual(clash.map(entry => entry.key), ["palette"]);
  const conflicts = allConflicts(rows);
  assert.equal(conflicts.length, 1);
  assert.deepEqual(conflicts[0].rows.map(entry => entry.key).sort(), ["file-picker", "palette"]);
  // Same chord, but composer and terminal focus never overlap.
  const separate = { "file-picker": "Mod+K", "when:file-picker": "composerFocus", "when:palette": "terminalFocus" };
  assert.equal(allConflicts(resolveRowsV2(separate)).length, 0);
  assert.equal(conflictsFor({ key: "x", chord: "", when: WHEN_ALWAYS }, rows).length, 0);
});

test("key caps, search and the legacy dispatcher bridge", () => {
  assert.deepEqual(chordParts("Mod+Shift+F", false), ["Ctrl", "Shift", "F"]);
  assert.deepEqual(chordParts("Mod+Shift+F", true), ["⌘", "⇧", "F"]);
  assert.deepEqual(chordParts("Alt+ArrowUp", false), ["Alt", "Up"]);
  assert.equal(chordText("Mod+K", false), "Ctrl+K");
  assert.equal(chordText("Mod+K", true), "⌘K");
  assert.deepEqual(chordParts(""), []);
  assert.ok(rowMatches(row("project-search"), "prosjekt"));
  assert.ok(rowMatches(row("project-search"), "ctrl+shift+f"));
  assert.ok(rowMatches(row("right-panel-new"), "rightPanelOpen"));
  assert.ok(!rowMatches(row("palette"), "terminal surface"));

  const bridged = legacyOverridesV2({});
  assert.equal(bridged["new-thread"], "Mod+N");
  assert.equal(bridged.files, "Mod+Shift+E");
  assert.equal(bridged.palette, undefined);
  assert.equal(legacyOverridesV2({ "new-thread": "" })["new-thread"], "");
  const scopes = new Set<CommandScope>(["global", "workspace", "project", "thread", "composer"]);
  const mod = /Mac|iPhone|iPad/.test(navigator.platform) ? { metaKey: true } : { ctrlKey: true };
  const event = { key: "n", code: "KeyN", ctrlKey: false, metaKey: false, altKey: false, shiftKey: false, ...mod } as KeyboardEvent;
  assert.equal(commandFor(event, bridged, scopes)?.id, "new-thread");
});

test("JSON view round-trips and reports validation errors", () => {
  const overrides = { palette: "Mod+G", "when:sidebar": WHEN_ALWAYS, "alias:palette:1": "F3", "future-key": "x" };
  const json = toKeybindingsJson(overrides);
  const entries = JSON.parse(json) as { command: string; key: string; when: string }[];
  assert.ok(entries.some(entry => entry.command === "palette" && entry.key === "F3"));
  const parsed = parseKeybindingsJson(json, overrides);
  assert.ok(parsed.ok);
  assert.deepEqual(parsed.overrides, overrides, "unknown stored keys survive");
  assert.deepEqual(parseKeybindingsJson(toKeybindingsJson({}), {}), { ok: true, overrides: {} });

  const t3Style = parseKeybindingsJson(JSON.stringify([{ command: "diff", key: "mod+shift+x" }, { command: "queue-edit-last", key: "alt+down" }]));
  assert.deepEqual(t3Style, { ok: true, overrides: { diff: "Mod+Shift+X", "queue-edit-last": "Alt+ArrowDown" } });
  const lean = parseKeybindingsJson(JSON.stringify([{ command: "diff", key: "Shift+Mod+X" }, { command: "diff", key: "" }]));
  assert.deepEqual(lean, { ok: true, overrides: { diff: "Mod+Shift+X" } });

  const bad = parseKeybindingsJson(JSON.stringify([{ command: "nope", key: "Mod+K" }, { command: "palette", key: "K" },
    { command: "palette", key: "Mod+K", when: "a || b" }, 4]));
  assert.ok(!bad.ok);
  assert.equal(bad.errors.length, 4);
  assert.match(bad.errors[0], /ukjent kommando/);
  assert.match(bad.errors[1], /ugyldig tastekombinasjon/);
  assert.match(bad.errors[2], /ugyldig Når-uttrykk/);
  assert.ok(!parseKeybindingsJson("{").ok);
  assert.ok(!parseKeybindingsJson("{}").ok);
});

test("search metadata covers every command and the toolbar", () => {
  const ids = KEYBINDINGS_SEARCH_ITEMS.map(item => item.id);
  assert.equal(new Set(ids).size, ids.length);
  for (const label of ["Søk i tastatursnarveier", "Legg til snarvei", "Vis JSON", "Gjelder for"]) {
    assert.ok(KEYBINDINGS_SEARCH_ITEMS.some(item => item.label === label), label);
  }
  for (const command of KEYBINDING_COMMANDS_V2) {
    assert.ok(KEYBINDINGS_SEARCH_ITEMS.some(item => item.id === `keybinding-${command.id}` && item.label === command.label));
  }
  assert.ok(KEYBINDINGS_SEARCH_ITEMS.every(item => item.section === "shortcuts"));
});

test("component wires the T3 layout, recording and conflict UI", () => {
  for (const text of ["Gjelder for", "Alle prosjekter", "Søk i tastatursnarveier", "Legg til snarvei", "Vis JSON",
    "Trykk tastekombinasjon…", "Når", "Bruk likevel", "Tilbakestill snarvei for", "Egendefinert"]) {
    assert.ok(source.includes(text), text);
  }
  assert.match(source, /export function KeybindingsSettingsV2\(/);
  assert.match(source, /export \{[^}]*KEYBINDINGS_SEARCH_ITEMS/);
  assert.match(source, /data-escape-scope/, "Esc in the recorder must not close the settings dialog");
  assert.match(source, /event\.key === "Escape" && plain\) return onCancel\(\)/);
  assert.match(source, /event\.key === "Backspace"/);
  assert.match(source, /<kbd key=\{index\}/);
  assert.doesNotMatch(source, /dangerouslySetInnerHTML|localStorage/);
});
