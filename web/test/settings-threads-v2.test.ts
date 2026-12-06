import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import {
  addCatalogTag, buildSnoozeMenu, DEFAULT_SNOOZE_RULES, formatSnoozeMenuSummary, nextSnoozeRule, normalizeSnoozeRules,
  permissionChoice, permissionChoicePatch, resolveSnoozeAt, resolveSnoozePreview, resolveSnoozePreviews, resolveThreadsSettings,
  SNOOZE_DUPLICATE_TEXT, SNOOZE_KIND_CHOICES, SNOOZE_MAX_RULES, SNOOZE_PAST_TEXT, snoozePresetsToRules, snoozeRulesToPresets,
  THREADS_SEARCH_ITEMS, THREADS_SETTINGS_KEYS, withSnoozeAmount, withSnoozeKind, withSnoozeUnit,
  type SnoozeOptionRule,
} from "../src/components/settings/threads-settings-model.ts";

/** Sunday 6 December 2026, 08:35 local time — the moment in T3's reference screenshot. */
const sunday = new Date(2026, 11, 6, 8, 35, 0, 0).getTime();
const at = (day: number, hours: number, minutes = 0) => new Date(2026, 11, day, hours, minutes, 0, 0).getTime();

const screenshotRules: SnoozeOptionRule[] = [
  { id: "a", kind: "relative", amount: 1, unit: "hours" },
  { id: "b", kind: "relative", amount: 3, unit: "hours" },
  { id: "c", kind: "today", time: "18:00" },
  { id: "d", kind: "tomorrow", time: "09:00" },
  { id: "e", kind: "weekday", weekday: 1, time: "09:00" },
];

test("each rule kind resolves to the wake time T3 shows", () => {
  assert.equal(new Date(sunday).getDay(), 0);
  assert.equal(resolveSnoozeAt(screenshotRules[0], sunday), sunday + 3_600_000);
  assert.equal(resolveSnoozeAt(screenshotRules[2], sunday), at(6, 18));
  assert.equal(resolveSnoozeAt(screenshotRules[3], sunday), at(7, 9));
  // Weekdays mean the next one after today: Monday is tomorrow, Sunday is a week away.
  assert.equal(resolveSnoozeAt(screenshotRules[4], sunday), at(7, 9));
  assert.equal(resolveSnoozeAt({ id: "s", kind: "weekday", weekday: 7, time: "10:00" }, sunday), at(13, 10));
  assert.equal(resolveSnoozeAt({ id: "f", kind: "weekday", weekday: 5, time: "16:30" }, sunday), at(11, 16, 30));
  assert.equal(resolveSnoozeAt({ id: "m", kind: "relative", amount: 45, unit: "minutes" }, sunday), sunday + 45 * 60_000);
  assert.equal(resolveSnoozeAt({ id: "x", kind: "today", time: "08:00" }, sunday), null);
});

test("previews match the reference labels and flag a duplicate time", () => {
  const previews = resolveSnoozePreviews(screenshotRules, sunday);
  assert.deepEqual(previews.map(({ text }) => text), [
    "Om 1 time 09:35", "Om 3 timer 11:35", "I kveld 18:00", "I morgen 09:00", SNOOZE_DUPLICATE_TEXT,
  ]);
  assert.deepEqual(previews.map(({ status }) => status), ["ok", "ok", "ok", "ok", "duplicate"]);
  // The single-rule form compares only against the rules passed as earlier ones.
  assert.equal(resolveSnoozePreview(screenshotRules[4], sunday).text, "Mandag 09:00");
  assert.equal(resolveSnoozePreview(screenshotRules[4], sunday, screenshotRules.slice(0, 4)).status, "duplicate");
  // A daytime «today» is «I dag»; a passed one is reported and left out of the menu.
  assert.equal(resolveSnoozePreview({ id: "n", kind: "today", time: "12:00" }, sunday).text, "I dag 12:00");
  assert.equal(resolveSnoozePreview({ id: "p", kind: "today", time: "07:00" }, sunday).text, SNOOZE_PAST_TEXT);
  // Relative times compare at minute precision, so «Om 60 minutter» duplicates «Om 1 time».
  const sixty = resolveSnoozePreviews([screenshotRules[0], { id: "z", kind: "relative", amount: 60, unit: "minutes" }], sunday);
  assert.equal(sixty[1].status, "duplicate");
  // Days ahead show the weekday with the time.
  assert.equal(resolveSnoozePreview({ id: "d2", kind: "relative", amount: 2, unit: "days" }, sunday).text, "Om 2 dager tir. 08:35");
});

test("the summary lists distinct usable options soonest first and ends with «På ubestemt tid»", () => {
  assert.equal(formatSnoozeMenuSummary(screenshotRules, sunday),
    "Meny nå: Om 1 time · Om 3 timer · I kveld · I morgen · På ubestemt tid");
  const shuffled = [screenshotRules[3], { id: "p", kind: "today", time: "07:00" } as SnoozeOptionRule, screenshotRules[1], screenshotRules[0]];
  assert.deepEqual(buildSnoozeMenu(shuffled, sunday).map(({ label }) => label), ["Om 1 time", "Om 3 timer", "I morgen"]);
  assert.equal(formatSnoozeMenuSummary([], sunday), "Meny nå: På ubestemt tid");
  // In the evening, «I kveld 18:00» has passed and drops out.
  assert.equal(formatSnoozeMenuSummary(screenshotRules, at(6, 19)), "Meny nå: Om 1 time · Om 3 timer · I morgen · På ubestemt tid");
});

test("rules normalize from saved settings, legacy presets or the defaults", () => {
  assert.deepEqual(normalizeSnoozeRules(undefined).map(({ kind }) => kind), DEFAULT_SNOOZE_RULES.map(({ kind }) => kind));
  assert.deepEqual(normalizeSnoozeRules(undefined, [1440, 60, 240, 60, 90]).map(({ amount, unit }) => `${amount} ${unit}`),
    ["1 hours", "90 minutes", "4 hours", "1 days"]);
  const messy = normalizeSnoozeRules([
    { id: "a", kind: "relative", amount: 9999, unit: "hours" },
    { id: "a", kind: "today", time: "25:00" },
    { kind: "weekday", weekday: 9, time: "07:15" },
    { id: "bad", kind: "yesterday" },
    null,
  ]);
  assert.deepEqual(messy, [
    { id: "a", kind: "relative", amount: 168, unit: "hours" },
    { id: "a-2", kind: "today", time: "18:00" },
    { id: "snooze-3", kind: "weekday", weekday: 1, time: "07:15" },
  ]);
  assert.equal(normalizeSnoozeRules(Array.from({ length: 20 }, (_, index) => ({ id: `r${index}`, kind: "tomorrow" }))).length, SNOOZE_MAX_RULES);
  assert.deepEqual(normalizeSnoozeRules([]), []);
  assert.deepEqual(snoozeRulesToPresets(screenshotRules), [60, 180]);
  assert.deepEqual(snoozePresetsToRules([120]).map(({ amount, unit }) => [amount, unit]), [[2, "hours"]]);
});

test("row edits keep what still applies and clamp amounts per unit", () => {
  const evening = screenshotRules[2];
  assert.deepEqual(withSnoozeKind(evening, "weekday-3"), { id: "c", kind: "weekday", weekday: 3, time: "18:00" });
  assert.deepEqual(withSnoozeKind(evening, "relative"), { id: "c", kind: "relative", amount: 1, unit: "hours" });
  assert.deepEqual(withSnoozeKind(screenshotRules[0], "tomorrow"), { id: "a", kind: "tomorrow", time: "09:00" });
  assert.equal(withSnoozeAmount(screenshotRules[0], 0).amount, 1);
  assert.equal(withSnoozeUnit({ ...screenshotRules[0], amount: 500 }, "hours").amount, 168);
  assert.equal(withSnoozeUnit({ ...screenshotRules[0], amount: 500 }, "minutes").amount, 500);
  assert.equal(SNOOZE_KIND_CHOICES.length, 10);
  assert.deepEqual(SNOOZE_KIND_CHOICES.slice(0, 4).map(([, label]) => label), ["Om", "I dag", "I morgen", "Mandag"]);
  const added = nextSnoozeRule(screenshotRules);
  assert.equal(added.kind, "relative");
  assert.equal(added.amount, 2);
  assert.ok(!screenshotRules.some(({ id }) => id === added.id));
});

test("settings resolve with safe defaults, and plan mode maps to the device preference", () => {
  const empty = resolveThreadsSettings({});
  assert.equal(empty.addProjectBaseDirectory, "");
  assert.equal(empty.defaultWorkspaceMode, "local");
  assert.equal(empty.fallbackReasoningEffort, "medium");
  assert.equal(empty.textGenerationAgentId, null);
  assert.equal(empty.snoozeOptions.length, DEFAULT_SNOOZE_RULES.length);
  const odd = resolveThreadsSettings({ defaultWorkspaceMode: "elsewhere" as never, fallbackReasoningEffort: "huge" as never,
    defaultModelId: "  ", snoozePresets: [30], resumeAfterUsageLimits: true });
  assert.equal(odd.defaultWorkspaceMode, "local");
  assert.equal(odd.fallbackReasoningEffort, "medium");
  assert.equal(odd.defaultModelId, null);
  assert.equal(odd.resumeAfterUsageLimits, true);
  assert.deepEqual(odd.snoozeOptions.map(({ amount, unit }) => [amount, unit]), [[30, "minutes"]]);
  assert.equal(permissionChoice("full", false), "full");
  assert.equal(permissionChoice("full", true), "plan");
  assert.deepEqual(permissionChoicePatch("plan", "auto"), { mode: "auto", planMode: true });
  assert.deepEqual(permissionChoicePatch("ask", "auto"), { mode: "ask", planMode: false });
  assert.deepEqual(addCatalogTag(["Bug"], " feature "), ["Bug", "feature"]);
  assert.equal(addCatalogTag(["Bug"], "bug"), null);
  assert.equal(addCatalogTag(["Bug"], "   "), null);
});

test("search metadata covers every visible setting and the component uses each label", () => {
  const source = readFileSync(new URL("../src/components/settings/ThreadsSettingsV2.tsx", import.meta.url), "utf8");
  assert.equal(new Set(THREADS_SEARCH_ITEMS.map(({ id }) => id)).size, THREADS_SEARCH_ITEMS.length);
  for (const item of THREADS_SEARCH_ITEMS) {
    assert.equal(item.section, "threads");
    assert.ok(source.includes(`"${item.label}"`), `ThreadsSettingsV2 renders «${item.label}»`);
  }
  for (const key of THREADS_SETTINGS_KEYS) assert.ok(source.includes(key), `ThreadsSettingsV2 writes ${key}`);
  for (const text of ["Alle prosjekter", "Gjeldende mappe", "Nytt arbeidstre", "Legg til valg", "Avansert"]) {
    assert.ok(source.includes(text) || readFileSync(new URL("../src/components/settings/threads-settings-model.ts", import.meta.url), "utf8").includes(text), text);
  }
});
