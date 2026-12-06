import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import {
  DIFF_FILE_STATE_OPTIONS, DIFF_LAYOUT_OPTIONS, DIFF_PALETTES, DIFF_SETTINGS_DEFAULTS, DIFFS_SEARCH_ITEMS, DIFFS_SECTION_META,
  NEW_DIFF_SETTING_KEYS, diffPalette, diffPaletteTokens, resolveDiffSettings,
} from "../src/components/settings/diffs-settings-model.ts";
import { textMatches } from "../src/lib/settings-compat.ts";

const source = readFileSync(new URL("../src/components/settings/DiffsSettingsV2.tsx", import.meta.url), "utf8");
const protocol = readFileSync(new URL("../../shared/protocol.ts", import.meta.url), "utf8");

test("defaults match the T3 Code reference and unknown wire values fall back", () => {
  assert.deepEqual(resolveDiffSettings(undefined), DIFF_SETTINGS_DEFAULTS);
  assert.deepEqual(DIFF_SETTINGS_DEFAULTS, {
    diffLayout: "stacked", diffIgnoreWhitespace: true, diffDefaultFileState: "collapsed", diffColorScheme: "red-green",
    diffWordWrap: false, diffHideTestFiles: false, prAutoOpenPanels: false, prOpenInApp: true,
  });
  const garbage = resolveDiffSettings({ diffLayout: "grid", diffIgnoreWhitespace: "yes", diffDefaultFileState: 1,
    diffColorScheme: "purple", prOpenInApp: null });
  assert.deepEqual(garbage, DIFF_SETTINGS_DEFAULTS);
  const saved = resolveDiffSettings({ diffLayout: "split", diffIgnoreWhitespace: false, diffDefaultFileState: "expanded",
    diffColorScheme: "blue-orange", diffWordWrap: true, diffHideTestFiles: true, prAutoOpenPanels: true, prOpenInApp: false });
  assert.deepEqual(saved, { diffLayout: "split", diffIgnoreWhitespace: false, diffDefaultFileState: "expanded",
    diffColorScheme: "blue-orange", diffWordWrap: true, diffHideTestFiles: true, prAutoOpenPanels: true, prOpenInApp: false });
});

test("Norwegian dropdown options cover every layout and file state", () => {
  assert.deepEqual(DIFF_LAYOUT_OPTIONS, [["stacked", "Samlet"], ["split", "Side om side"]]);
  assert.deepEqual(DIFF_FILE_STATE_OPTIONS, [["collapsed", "Sammenklappet"], ["expanded", "Utvidet"]]);
  assert.deepEqual(DIFF_PALETTES.map(({ id, label }) => [id, label]),
    [["red-green", "Rød og grønn"], ["blue-orange", "Blå og oransje"], ["high-contrast", "Høy kontrast"]]);
});

test("diffPaletteTokens produces distinct addition and deletion tokens per scheme", () => {
  const keys = ["--diff-add", "--diff-add-strong", "--diff-del", "--diff-del-strong", "--diff-add-fg", "--diff-del-fg"];
  const seen = new Set<string>();
  for (const palette of DIFF_PALETTES) {
    const tokens = diffPaletteTokens(palette.id);
    assert.deepEqual(Object.keys(tokens), keys);
    assert.equal(tokens["--diff-add-fg"], palette.addition);
    assert.equal(tokens["--diff-del-fg"], palette.deletion);
    assert.notEqual(tokens["--diff-add"], tokens["--diff-del"]);
    assert.match(tokens["--diff-add"], new RegExp(`^color-mix\\(in srgb, .+ ${palette.tint}%, transparent\\)$`));
    assert.match(tokens["--diff-del-strong"], new RegExp(` ${palette.strongTint}%, transparent\\)$`));
    assert.ok(palette.strongTint > palette.tint);
    for (const color of [palette.addition, palette.deletion, ...palette.swatches]) assert.match(color, /^light-dark\(#[0-9a-f]{6}, #[0-9a-f]{6}\)$/);
    seen.add(tokens["--diff-add-fg"]);
  }
  assert.equal(seen.size, DIFF_PALETTES.length);
  assert.ok(DIFF_PALETTES[1].addition.includes("#1d4ed8"), "blue-orange uses blue for additions");
  assert.ok(DIFF_PALETTES[1].deletion.includes("#c2410c"), "blue-orange uses orange for deletions");
  assert.deepEqual(diffPaletteTokens("unknown"), diffPaletteTokens("red-green"));
  assert.equal(diffPalette(undefined).id, "red-green");
});

test("search metadata lists every row in page order with the reference help text", () => {
  assert.deepEqual(DIFFS_SEARCH_ITEMS.map(({ key }) => key), Object.keys(DIFF_SETTINGS_DEFAULTS));
  assert.deepEqual(DIFFS_SEARCH_ITEMS.map(({ label }) => label), [
    "Diff-oppsett", "Skjul blanktegnsendringer", "Standard filtilstand i diff", "Diff-farger", "Linjebryting i diff",
    "Skjul testfiler i diff", "Åpne pull requests og endringspaneler automatisk", "Åpne pull requests i Agentic Code",
  ]);
  const detail = (key: string) => DIFFS_SEARCH_ITEMS.find((entry) => entry.key === key)?.detail;
  assert.equal(detail("diffLayout"), "Vis diff samlet eller side om side. Knappen i diff-verktøylinjen endrer også dette.");
  assert.equal(detail("diffIgnoreWhitespace"), "Velg om diff-panelet skal ignorere endringer som kun gjelder mellomrom/innrykk som standard.");
  assert.equal(detail("diffDefaultFileState"), "Start med filer utvidet eller sammenklappet når du åpner diff eller kodefanen i en pull request.");
  assert.equal(detail("diffColorScheme"), "Velg farger for tillegg og slettinger, inkludert endringstellere.");
  assert.equal(detail("prAutoOpenPanels"), "Åpne koblede pull requests først. Ellers åpnes Endringer ved redigeringer på minst 3 filer eller 50 linjer.");
  assert.equal(detail("prOpenInApp"), "Klikk på en pull request-lenke åpner den i Agentic Code. Slå av for å åpne PR-lenker på Git-verten i nettleseren.");
  assert.deepEqual([...new Set(DIFFS_SEARCH_ITEMS.map(({ group }) => group))], ["Diff", "Pull requests"]);
  assert.equal(DIFFS_SECTION_META.label, "Diff og pull requests");
  assert.ok(textMatches(DIFFS_SECTION_META.keywords, "whitespace"));
  assert.ok(textMatches(DIFFS_SECTION_META.keywords, "fargeblind oransje"));
});

test("every diff and PR key is declared on AppSettings now that PR #4 persists them", () => {
  for (const key of ["diffLayout", "diffWordWrap", "diffHideTestFiles"]) assert.match(protocol, new RegExp(`\\b${key}\\?:`));
  for (const key of NEW_DIFF_SETTING_KEYS) assert.match(protocol, new RegExp(`\\b${key}\\?:`));
});

test("component renders every row from shared metadata and an accessible colour picker", () => {
  for (const key of ["diffIgnoreWhitespace", "diffWordWrap", "diffHideTestFiles", "prAutoOpenPanels", "prOpenInApp"]) {
    assert.ok(source.includes(`switchRow("${key}")`), `${key} switch is rendered`);
  }
  assert.ok(source.includes("DIFF_LAYOUT_OPTIONS.map") && source.includes("DIFF_FILE_STATE_OPTIONS.map"));
  assert.ok(source.includes('<DiffsGroup title="Diff">') && source.includes('<DiffsGroup title="Pull requests">'));
  for (const attribute of ['role="combobox"', 'aria-haspopup="listbox"', 'role="listbox"', 'role="option"', "aria-activedescendant", "data-escape-scope"]) {
    assert.ok(source.includes(attribute), `colour picker has ${attribute}`);
  }
  assert.doesNotMatch(source, /\b(Stacked|Collapsed|Red & green|Hide whitespace)\b/, "no English UI strings");
  assert.ok(source.includes('export * from "./diffs-settings-model.ts"'));
});
