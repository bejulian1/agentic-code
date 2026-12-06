import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import test from "node:test";
import { fileURLToPath } from "node:url";
import ts from "typescript";

/* Node strips types from .ts but cannot read JSX, so .tsx is transpiled in-process before import. */
registerHooks({
  load(url, context, nextLoad) {
    if (!url.startsWith("file:") || !url.endsWith(".tsx")) return nextLoad(url, context);
    const fileName = fileURLToPath(url);
    const { outputText } = ts.transpileModule(readFileSync(fileName, "utf8"), {
      fileName,
      compilerOptions: {
        jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2023,
        verbatimModuleSyntax: true, allowImportingTsExtensions: true,
      },
    });
    return { format: "module", source: outputText, shortCircuit: true };
  },
});

const { createElement } = await import("react");
const { renderToStaticMarkup } = await import("react-dom/server");
const worktrees = await import("../src/components/settings/WorktreesSettingsV2.tsx");
const maintenance = await import("../src/components/settings/MaintenanceLabsSettingsV2.tsx");
const {
  WorktreesSettingsV2, WORKTREES_SEARCH_ITEMS, WORKTREE_SETTINGS_DEFAULTS, resolveWorktreeSettings, hasWorktreeCleanupRule,
  normalizeDays, validateWorktreeLocation, validateBranchTemplate, previewWorktreeBranch,
} = worktrees;
const {
  MaintenanceSettingsV2, LabsSettingsV2, ScheduledTasksSettingsV2, MAINTENANCE_SEARCH_ITEMS, LABS_SEARCH_ITEMS, SCHEDULED_SEARCH_ITEMS,
  resolveMaintenanceSettings, hasActiveCleanupRule, cleanupRunLabel, resolveLabs, labPatch, parseSchedule, describeSchedule,
  validateTaskDraft, upsertScheduledTask, resolveScheduledTasks, filterScheduledTasks,
} = maintenance;

const save = async () => true;
const render = (element: Parameters<typeof renderToStaticMarkup>[0]) => renderToStaticMarkup(element);
const source = (path: string) => readFileSync(new URL(path, import.meta.url), "utf8");

test("worktree settings resolve defaults, legacy templates and clamp day values", () => {
  assert.deepEqual(resolveWorktreeSettings(undefined), WORKTREE_SETTINGS_DEFAULTS);
  assert.equal(resolveWorktreeSettings({}).worktreeStartFromRemote, true);
  assert.equal(resolveWorktreeSettings({ branchNamingTemplate: "{prefix}{id}" }).worktreeBranchNaming, "template");
  assert.equal(resolveWorktreeSettings({ branchNamingTemplate: "{prefix}{id}", worktreeBranchNaming: "agent" }).worktreeBranchNaming, "agent");
  assert.equal(resolveWorktreeSettings({ worktreeBranchNaming: "bogus" as never }).worktreeBranchNaming, "static-prefix");
  assert.equal(resolveWorktreeSettings({ worktreeKeepLocalChanges: "nope" as never }).worktreeKeepLocalChanges, "uncommitted");
  assert.equal(normalizeDays(null), null);
  assert.equal(normalizeDays("abc"), null);
  assert.equal(normalizeDays(9999), 365);
  assert.equal(normalizeDays(-4, 0), 0);
  assert.equal(normalizeDays(0, 1), 1);
  assert.equal(resolveWorktreeSettings({ worktreeCleanupSettledDays: 0 }).worktreeCleanupSettledDays, 0, "0 days means next cleanup");
  assert.equal(resolveWorktreeSettings({ worktreeCleanupInactiveDays: 0 }).worktreeCleanupInactiveDays, 1);
  assert.equal(hasWorktreeCleanupRule(WORKTREE_SETTINGS_DEFAULTS), false);
  assert.equal(hasWorktreeCleanupRule(resolveWorktreeSettings({ worktreeCleanupSettledDays: 0 })), true);
  assert.equal(hasWorktreeCleanupRule(resolveWorktreeSettings({ worktreeCleanupMerged: true })), true);
});

test("worktree location, branch template and preview validate like the server", () => {
  for (const ok of ["", "~/worktrees", "/srv/wt", "D:\\worktrees", "C:/wt", "\\\\nas\\wt"]) assert.equal(validateWorktreeLocation(ok), null, ok);
  for (const bad of ["worktrees", "./wt", "../wt"]) assert.match(validateWorktreeLocation(bad) ?? "", /full sti/);
  assert.equal(validateBranchTemplate(""), null);
  assert.equal(validateBranchTemplate("{prefix}{title}-{id}"), null);
  assert.match(validateBranchTemplate("{prefix}{title}") ?? "", /\{id\}/);
  assert.match(validateBranchTemplate("{prefix}{user}-{id}") ?? "", /Ukjent felt: \{user\}/);
  const base = { worktreeBranchNaming: "static-prefix", worktreePrefix: "ac/", branchNamingTemplate: "" } as const;
  assert.equal(previewWorktreeBranch(base), "ac/legg-til-sok-i-innstillinger-3f9a");
  assert.equal(previewWorktreeBranch({ ...base, worktreeBranchNaming: "template", branchNamingTemplate: "{id}/{prefix}{title}" }),
    "3f9a/ac/legg-til-sok-i-innstillinger");
  assert.equal(previewWorktreeBranch({ ...base, worktreeBranchNaming: "template", branchNamingTemplate: "{title}" }),
    "ac/legg-til-sok-i-innstillinger-3f9a", "an invalid template falls back to the prefix");
  assert.equal(previewWorktreeBranch({ ...base, worktreePrefix: "bad prefix!" }), "ac/legg-til-sok-i-innstillinger-3f9a");
  assert.match(previewWorktreeBranch({ ...base, worktreeBranchNaming: "agent" }), /^ac\/sok-i-innstillinger$/);
});

test("worktrees page renders every T3 row in Norwegian with Av for off day rules", () => {
  const html = render(createElement(WorktreesSettingsV2, { settings: {}, save }));
  for (const text of ["Opprettelse", "Plassering for arbeidstrær", "placeholder=\"Standard\"", "Start fra ekstern gren", "Avansert",
    "Grener", "Navngivning av arbeidstre-grener", "Statisk prefiks", "Egendefinert mal", "Agent-generert", "Grenprefiks",
    "Opprydding", "Slett arbeidstrær ved slettede tråder", "Slett flettede arbeidstrær", "Slett inaktive arbeidstrær", ">Av<"]) {
    assert.ok(html.includes(text), `missing ${text}`);
  }
  assert.ok(!html.includes("Mal for grennavn"), "template field only shows in template mode");
  assert.ok(!html.includes("Slett avsluttede arbeidstrær"), "advanced cleanup starts collapsed");

  const advanced = render(createElement(WorktreesSettingsV2, {
    settings: { worktreeBranchNaming: "template", branchNamingTemplate: "{prefix}{title}-{id}", worktreeCleanupSettledDays: 0,
      worktreeCleanupInactiveDays: 21, worktreeSetupScript: "npm ci" }, save,
  }));
  for (const text of ["Mal for grennavn", "value=\"{prefix}{title}-{id}\"", "Slett avsluttede arbeidstrær", "neste opprydding",
    "Slett uendrede arbeidstrær", "Behold arbeidstrær med lokale endringer", "Ulagrede endringer", "Inkludert uovervåkede", ">Ingen<",
    "value=\"21\"", "Oppsettsskript", "npm ci"]) {
    assert.ok(advanced.includes(text), `missing ${text}`);
  }
});

test("maintenance resolves defaults, gates Slett nå on a cleanup rule and summarises the last run", () => {
  const d = resolveMaintenanceSettings({});
  assert.deepEqual([d.providerUpdateChecks, d.resumeThreadsAfterRestart, d.backgroundActivity, d.keepAwakeWhileWorking],
    [true, true, "balanced", true]);
  assert.equal(resolveMaintenanceSettings({ backgroundActivity: "turbo" as never }).backgroundActivity, "balanced");
  assert.equal(resolveMaintenanceSettings({ maintenanceLastRun: { at: "not a date", removed: 1, kept: 1 } as never }).maintenanceLastRun, null);
  // PR #4 wire shape: epoch milliseconds and plain string items.
  assert.deepEqual(resolveMaintenanceSettings({ maintenanceLastRun: { at: 1_765_000_000_000, removed: 2, kept: 1, items: ["a", "b"] } }).maintenanceLastRun,
    { at: 1_765_000_000_000, removed: 2, kept: 1, items: ["a", "b"] });
  // Older ISO timestamps and object items from the first UI still resolve.
  assert.deepEqual(resolveMaintenanceSettings({ maintenanceLastRun: { at: "2026-12-06T09:00:00Z", removed: 1, kept: 0, items: [{ label: "x" }, 3] } as never }).maintenanceLastRun,
    { at: Date.parse("2026-12-06T09:00:00Z"), removed: 1, kept: 0, items: ["x"] });
  assert.equal(hasActiveCleanupRule({}), false);
  assert.equal(hasActiveCleanupRule({ rotatedLogRetentionDays: 14 }), true);
  assert.equal(hasActiveCleanupRule({ worktreeCleanupDeletedThreads: true }), true);
  assert.equal(cleanupRunLabel(null), "0 fjernet, 0 beholdt");
  assert.equal(cleanupRunLabel({ removed: 1200, kept: 3 }), `${(1200).toLocaleString("nb-NO")} fjernet, 3 beholdt`);

  const off = render(createElement(MaintenanceSettingsV2, { settings: {}, save, showStorage: false, showDiagnostics: false }));
  for (const text of ["Oppdateringer og gjenopptakelse", "Se etter leverandøroppdateringer", "Fortsett tråder etter omstart",
    "Bakgrunnsaktivitet", "Balansert", ">Lav<", "Hold maskinen våken mens agenter jobber", "Artifakter og logger",
    "Slett gamle artifakter", "Slett roterte logger", "Slett nå", "Slå på en oppryddingsregel", "Siste kjøring", "0 fjernet, 0 beholdt"]) {
    assert.ok(off.includes(text), `missing ${text}`);
  }
  assert.match(off, /<button[^>]*disabled=""[^>]*>Slett nå<\/button>/);
  const on = render(createElement(MaintenanceSettingsV2, {
    settings: { worktreeCleanupMerged: true }, save, showStorage: false, showDiagnostics: false,
    onRunCleanup: async () => ({ at: Date.now(), removed: 0, kept: 0 }),
  }));
  assert.doesNotMatch(on, /<button[^>]*disabled=""[^>]*>Slett nå<\/button>/);
  const embedded = source("../src/components/settings/MaintenanceLabsSettingsV2.tsx");
  assert.match(embedded, /Lagring og eksport[\s\S]*<StorageSection/);
  assert.match(embedded, /Diagnostikk[\s\S]*<DiagnosticsSettings \/>/);
});

test("labs keep unknown flags, nest two-line rows under the grouped sidebar and skip cloud items", () => {
  assert.equal(resolveLabs({}).workflows, false);
  assert.deepEqual(labPatch({ labs: { threadDetails: true, futureFlag: true } }, "mcpGateway", true),
    { labs: { threadDetails: true, futureFlag: true, mcpGateway: true } });
  const grouped = render(createElement(LabsSettingsV2, { settings: { sidebarGroupByProject: true, labs: { twoLineFolderRows: true } }, save }));
  for (const text of ["Beta", "Gruppert sidepanel (etter prosjekt)", "Tolinjers mapperader", "Arbeidsflyter", "Foreslå neste melding",
    "MCP-gateway", "Proaktive gjennomgangs- og diff-paneler", "Eksperimentell mål-modus (/goal)", "Tråddetaljer"]) {
    assert.ok(grouped.includes(text), `missing ${text}`);
  }
  assert.ok(grouped.indexOf("Tolinjers mapperader") < grouped.indexOf("Arbeidsflyter"), "child row sits directly under its parent");
  assert.match(grouped, /border-l-2[^>]*>[\s\S]*Tolinjers mapperader/);
  for (const cloud of ["Gjestelenker", "Guest links", "Simlock", "Tilknyttede miljøer"]) assert.ok(!grouped.includes(cloud));
  const flat = render(createElement(LabsSettingsV2, { settings: { sidebarGroupByProject: false }, save }));
  assert.ok(!flat.includes("Tolinjers mapperader"));
});

test("scheduled tasks parse schedules, validate drafts and persist an immutable list", () => {
  assert.deepEqual(parseSchedule("30m"), { ok: true, kind: "interval", minutes: 30 });
  assert.deepEqual(parseSchedule("hver 2 t"), { ok: true, kind: "interval", minutes: 120 });
  assert.deepEqual(parseSchedule("@daily"), { ok: true, kind: "cron", expression: "0 0 * * *" });
  assert.equal(parseSchedule("0 9 * * 1-5").ok, true);
  assert.equal(parseSchedule("*/15 * * * *").ok, true);
  assert.equal(parseSchedule("0m").ok, false);
  assert.equal(parseSchedule("400d").ok, false);
  assert.equal(parseSchedule("61 * * * *").ok, false);
  assert.equal(parseSchedule("0 9 * *").ok, false);
  assert.equal(parseSchedule("5-1 * * * *").ok, false);
  assert.equal(describeSchedule("1d"), "Hver dag");
  assert.equal(describeSchedule("30m"), "Hvert 30. minutt");
  assert.equal(describeSchedule("2t"), "Hver 2. time");
  assert.equal(describeSchedule("0 9 * * 1-5"), "Hverdager kl. 09:00");
  assert.equal(describeSchedule("30 7 * * 1"), "Hver mandag kl. 07:30");
  assert.equal(describeSchedule("0 0 1 * *"), "Cron: 0 0 1 * *");

  const projects = [{ id: "p1", name: "Agentic" }];
  const draft = { name: " Morgen ", schedule: "0 9 * * 1-5", projectId: "p1", prompt: " Oppsummer PR-er ", enabled: true };
  assert.deepEqual(validateTaskDraft(draft, projects), {});
  assert.deepEqual(Object.keys(validateTaskDraft({ ...draft, name: "", schedule: "x", projectId: "gone", prompt: " " }, projects)).sort(),
    ["name", "projectId", "prompt", "schedule"]);
  const now = new Date("2026-12-06T09:00:00Z");
  const added = upsertScheduledTask([], draft, undefined, now);
  assert.equal(added.length, 1);
  assert.equal(added[0].name, "Morgen");
  assert.equal(added[0].prompt, "Oppsummer PR-er");
  assert.equal(added[0].createdAt, now.getTime());
  const edited = upsertScheduledTask(added, { ...draft, enabled: false }, added[0].id, now);
  assert.equal(edited[0].enabled, false);
  assert.equal(edited[0].id, added[0].id);
  assert.equal(added[0].enabled, true, "the previous list is not mutated");
  assert.deepEqual(resolveScheduledTasks({ scheduledTasks: [null, { id: 1 }, ...edited] as never }).map(({ id }) => id), [added[0].id]);
  assert.equal(filterScheduledTasks(edited, "other").length, 0);
  assert.equal(filterScheduledTasks(edited, null).length, 1);

  const empty = render(createElement(ScheduledTasksSettingsV2, { settings: {}, save, projects }));
  for (const text of ["Bruker innstillinger for", "Alle prosjekter", "på tvers av", "Alle miljøer", "Planlagte oppgaver", "Ny oppgave",
    "Ingen planlagte oppgaver"]) assert.ok(empty.includes(text), `missing ${text}`);
  const listed = render(createElement(ScheduledTasksSettingsV2, { settings: { scheduledTasks: edited }, save, projects, onRunTask: () => {} }));
  for (const text of ["Morgen", "Hverdager kl. 09:00 · Agentic · Pauset", "Oppsummer PR-er", "Klargjør «Morgen» i utkast", "Slett «Morgen»"]) {
    assert.ok(listed.includes(text), `missing ${text}`);
  }
});

test("search metadata lists every visible row label exactly once per page", () => {
  const files = source("../src/components/settings/WorktreesSettingsV2.tsx") + source("../src/components/settings/MaintenanceLabsSettingsV2.tsx");
  const all = [WORKTREES_SEARCH_ITEMS, MAINTENANCE_SEARCH_ITEMS, LABS_SEARCH_ITEMS, SCHEDULED_SEARCH_ITEMS];
  const sections = ["worktrees", "maintenance", "labs", "scheduled-tasks"];
  all.forEach((items, index) => {
    assert.ok(items.length > 0);
    assert.equal(new Set(items.map(({ label }) => label)).size, items.length, `duplicate label in ${sections[index]}`);
    for (const item of items) assert.equal(item.section, sections[index]);
  });
  const storageLabels = new Set(["Databasestørrelse", "Eksporter tråder", "Rydd arkiverte tråder", "Systemstatus", "Kopier diagnoserapport"]);
  for (const { label } of all.flat()) {
    if (!storageLabels.has(label)) assert.ok(files.includes(label) || label === "Tolinjers mapperader", `label not rendered: ${label}`);
  }
});
