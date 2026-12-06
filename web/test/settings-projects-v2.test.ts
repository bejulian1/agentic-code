import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import ts from "typescript";
import type { Project } from "../../shared/protocol.ts";

const source = (path: string) => readFileSync(new URL(path, import.meta.url), "utf8");
const component = source("../src/components/settings/ProjectsSettingsV2.tsx");

/*
 * Node kan ikke laste .tsx, så testen tar ut den avhengighetsfrie regionen i komponenten, fjerner typene
 * med TypeScript og importerer resultatet. Slik kjøres den samme koden som siden bruker.
 */
const region = /\/\/ #region projects-settings-pure\n([\s\S]*?)\/\/ #endregion projects-settings-pure/.exec(component)?.[1];
assert.ok(region, "fant ikke regionen projects-settings-pure");
const js = ts.transpileModule(region, {
  compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2023, verbatimModuleSyntax: false },
}).outputText;
const pure = await import(`data:text/javascript;base64,${Buffer.from(js).toString("base64")}`) as typeof import("../src/components/settings/ProjectsSettingsV2.tsx");

function project(id: string, patch: Partial<Project> = {}): Project {
  return {
    id, name: id, path: `/home/deg/${id}`, color: null, icon: null, pinned: false, archived: false, permissionMode: "ask",
    defaultAgentId: null, defaultModelId: null, fallbackAgentId: null, defaultWorkspaceMode: "local", actions: [],
    createdAt: 1, updatedAt: 1, ...patch,
  };
}

test("den rene regionen bruker bare typer, så komponenten og testen kjører samme kode", () => {
  assert.doesNotMatch(region, /^\s*import\s/m);
  assert.doesNotMatch(js, /^\s*import[\s{*]|\bimport\(|\brequire\(/m);
});

test("prosjekter sorteres med festede først, alfabetisk på norsk, og arkiverte for seg", () => {
  const { active, archived } = pure.orderProjects([
    project("b", { name: "Øvelse" }), project("c", { name: "alfa" }), project("d", { name: "Beta", pinned: true }),
    project("e", { name: "Arkiv", archived: true }), project("f", { name: "Æble" }), project("g", { name: "Zulu" }),
  ]);
  assert.deepEqual(active.map(({ name }) => name), ["Beta", "alfa", "Zulu", "Æble", "Øvelse"]);
  assert.deepEqual(archived.map(({ name }) => name), ["Arkiv"]);
});

test("trådtelling hopper over arkiverte tråder og bøyes riktig", () => {
  const counts = pure.countActiveThreads([
    { projectId: "a", archived: false }, { projectId: "a", archived: false }, { projectId: "a", archived: true }, { projectId: "b", archived: false },
  ]);
  assert.equal(counts.get("a"), 2);
  assert.equal(counts.get("b"), 1);
  assert.equal(counts.get("c"), undefined);
  assert.equal(pure.threadCountLabel(1), "1 aktiv tråd");
  assert.equal(pure.threadCountLabel(0), "0 aktive tråder");
  assert.equal(pure.threadCountLabel(3), "3 aktive tråder");
});

test("commonValue gir felles verdi bare når alle er like", () => {
  assert.equal(pure.commonValue([], (value: number) => value), undefined);
  assert.equal(pure.commonValue([project("a"), project("b")], ({ defaultWorkspaceMode }) => defaultWorkspaceMode), "local");
  assert.equal(pure.commonValue([project("a"), project("b", { defaultWorkspaceMode: "worktree" })], ({ defaultWorkspaceMode }) => defaultWorkspaceMode), undefined);
});

test("prosjektfilteret matcher alle ord i navn eller sti, uten hensyn til store bokstaver", () => {
  const item = { name: "Agentic Code", path: "/run/media/Prosjekter/agentic-code" };
  assert.ok(pure.matchesProject(item, ""));
  assert.ok(pure.matchesProject(item, "agentic PROSJEKTER"));
  assert.ok(!pure.matchesProject(item, "agentic rust"));
});

test("prosjektstier må være fullstendige, og navneforslaget er mappenavnet", () => {
  for (const path of ["/home/deg/app", "~/app", "~", "C:\\Users\\deg\\app", "D:/kode", "\\\\server\\delt"]) {
    assert.equal(pure.validateProjectPath(path), null, path);
  }
  assert.match(pure.validateProjectPath("")!, /Oppgi en sti/);
  assert.match(pure.validateProjectPath("   ")!, /Oppgi en sti/);
  assert.match(pure.validateProjectPath("prosjekt")!, /fullstendig sti/);
  assert.match(pure.validateProjectPath("/home/\0x")!, /ugyldig tegn/);
  assert.equal(pure.projectNameFromPath("/home/deg/After Hours – FNAF/"), "After Hours – FNAF");
  assert.equal(pure.projectNameFromPath("C:\\kode\\app"), "app");
  assert.equal(pure.projectNameFromPath("~"), "");
  assert.equal(pure.projectNameFromPath(""), "");
});

test("handlingsutkast trimmes, valideres og kan ikke få samme navn to ganger", () => {
  const existing = [{ id: "1", name: "Test" }];
  assert.deepEqual(pure.validateActionDraft({ name: "  Dev ", command: " npm run dev ", shortcut: " " }, existing),
    { ok: true, value: { name: "Dev", command: "npm run dev" } });
  assert.deepEqual(pure.validateActionDraft({ name: "Dev", command: "npm run dev", shortcut: "Ctrl+Shift+D" }, existing),
    { ok: true, value: { name: "Dev", command: "npm run dev", shortcut: "Ctrl+Shift+D" } });
  assert.equal(pure.validateActionDraft({ name: "", command: "x" }, existing).ok, false);
  const missingCommand = pure.validateActionDraft({ name: "Bygg", command: "  " }, existing);
  assert.ok(!missingCommand.ok && missingCommand.field === "command");
  const duplicate = pure.validateActionDraft({ name: "test", command: "npm test" }, existing);
  assert.ok(!duplicate.ok && duplicate.field === "name" && duplicate.error.includes("«test»"));
  assert.equal(pure.validateActionDraft({ name: "Test", command: "npm test" }, existing, "1").ok, true);
  assert.equal(pure.validateActionDraft({ name: "x".repeat(81), command: "y" }, []).ok, false);
});

test("felles handlinger for «Alle prosjekter» legges til, endres og fjernes i hvert aktive prosjekt", () => {
  const dev = { id: "a1", name: "Dev", command: "npm run dev" };
  const projects = [
    project("a", { actions: [dev, { id: "a2", name: "Lint", command: "npm run lint" }] }),
    project("b", { actions: [{ id: "b1", name: "Dev", command: "npm run dev", shortcut: "Ctrl+D" }] }),
    project("c", { archived: true }),
  ];
  assert.deepEqual(pure.sharedActions(projects).map(({ name }) => name), ["Dev"]);
  assert.deepEqual(pure.sharedActions([]), []);

  let next = 0;
  const added = pure.addActionPatches(projects, { name: "Test", command: "npm test" }, () => `ny-${++next}`);
  assert.deepEqual(added.map(({ id }) => id), ["a", "b"], "arkiverte prosjekter røres ikke");
  assert.deepEqual(added[1].actions.at(-1), { id: "ny-2", name: "Test", command: "npm test" });
  assert.deepEqual(pure.addActionPatches(projects, { name: "Dev", command: "npm run dev" }, () => "x"), [], "finnes allerede overalt");

  const edited = pure.editActionPatches(projects, pure.actionKey(dev), { name: "Dev", command: "pnpm dev", shortcut: "Ctrl+Shift+D" });
  assert.deepEqual(edited.map(({ id }) => id), ["a", "b"]);
  assert.deepEqual(edited[0].actions[0], { id: "a1", name: "Dev", command: "pnpm dev", shortcut: "Ctrl+Shift+D" }, "beholder ID");
  assert.deepEqual(edited[0].actions[1], projects[0].actions[1], "andre handlinger er uendret");
  const cleared = pure.editActionPatches(projects, pure.actionKey(dev), { name: "Dev", command: "npm run dev" });
  assert.equal("shortcut" in cleared[1].actions[0], false, "tom snarvei fjernes i stedet for å sendes som tom tekst");

  const removed = pure.removeActionPatches(projects, pure.actionKey(dev));
  assert.deepEqual(removed.map(({ id, actions }) => [id, actions.map(({ name }) => name)]), [["a", ["Lint"]], ["b", []]]);

  // Serveren krever id, navn og kommando som ikke er tomme, og snarvei som tekst når den er med.
  for (const { actions } of [...added, ...edited, ...removed]) {
    for (const action of actions) {
      assert.ok(action.id.trim() && action.name.trim() && action.command.trim());
      assert.ok(action.shortcut === undefined || typeof action.shortcut === "string");
    }
  }
});

test("viste snarveier gjøres om til akkordformen i hurtigtastene", () => {
  assert.equal(pure.shortcutChord("Ctrl+Shift+R"), "Mod+Shift+R");
  assert.equal(pure.shortcutChord("⌘+K"), "Mod+K");
  assert.equal(pure.shortcutChord("Alt+1"), "Alt+1");
});

test("valgene samsvarer med det serveren godtar, og standard arbeidsområde brukes eksplisitt", () => {
  const settingsPatch = source("../../server/src/http/settings-patch.ts");
  const projectsRoutes = source("../../server/src/http/projects-git-routes.ts");
  const sortValues = pure.PROJECT_SORT_CHOICES.map(([value]) => `"${value}"`).join(", ");
  assert.ok(settingsPatch.includes(`["${pure.PROJECT_SORT_CHOICES.map(([value]) => value).join('", "')}"]`), sortValues);
  for (const field of ["labs", "sidebarProjectSortOrder", "defaultPermissionMode", "sidebarGroupByProject"]) {
    assert.ok(settingsPatch.includes(`"${field}"`), `serveren lagrer ${field}`);
  }
  for (const [mode] of pure.PROJECT_PERMISSION_CHOICES) assert.ok(projectsRoutes.includes(`"${mode}"`));
  for (const [mode] of [...pure.PROJECT_WORKSPACE_CHOICES, ...pure.DEFAULT_WORKSPACE_CHOICES]) assert.ok(projectsRoutes.includes(`"${mode}"`));
  assert.match(component, /save\(\{ defaultProjectWorkspaceMode: mode \}\)/);
  assert.match(component, /save\(\{ autoDetectProjectIcons: value \}\)/);
  assert.match(component, /onClick=\{\(\) => void run\("workspace-all", \(\) => updateMany/);
  assert.doesNotMatch(component, /projectsDefaultWorktree|projectsAutoIcons/);
  assert.match(component, /threadCount=\{threads.filter\(thread => thread.projectId === selected.id\).length\}/);
  assert.match(component, /\{threadCount\}.*kontrollpunkter og vedlegg slettes permanent/);
  for (const [, color] of pure.PROJECT_COLOR_CHOICES) assert.match(color, /^#[0-9a-f]{6}$/);
});

test("PROJECTS_SEARCH_ITEMS har unike ID-er og etiketter som faktisk står på siden", () => {
  const ids = pure.PROJECTS_SEARCH_ITEMS.map(({ id }) => id);
  assert.equal(new Set(ids).size, ids.length);
  assert.deepEqual(pure.PROJECTS_SEARCH_LABELS, pure.PROJECTS_SEARCH_ITEMS.map(({ label }) => label));
  const markup = component.slice(component.indexOf("// #endregion projects-settings-pure"));
  for (const { label, detail, keywords, scope } of pure.PROJECTS_SEARCH_ITEMS) {
    assert.ok(markup.includes(`"${label}"`), `«${label}» finnes som etikett i komponenten`);
    assert.ok(detail && keywords && ["overview", "project"].includes(scope));
  }
});

test("siden har T3-oppsettet på norsk og er aldri en blindvei", () => {
  for (const text of [
    "Legg til eller importer prosjekter", "Legg til prosjekt", "Gjelder for", "Alle prosjekter", "Standardinnstillinger for prosjekter",
    "Standard arbeidsområde", "Gjeldende mappe", "Nytt arbeidstre", "Standard tillatelser", "Bruk appstandard på alle prosjekter",
    "Sortering av prosjekter i sidepanelet", "Grupper sidepanelet etter prosjekt", "Gjenkjenn prosjektikoner automatisk",
    "Legg til handling", "Kommandoer som kjøres i prosjektets mappe eller arbeidstre, med valgfrie snarveier.",
    "Velg et prosjekt for å redigere navn, ikon, arbeidsområder og handlinger.", "Prosjektikon", "Prosjektfarge",
    "Lokal mappe", "Arbeidstre", "Spør først", "Full tilgang", "Standardagent", "Standardmodell", "Reserveagent",
    "Fest", "Arkiver", "Gjenåpne", "Åpne dialog", "Navn", "Kommando", "Snarvei (valgfritt)", "Ingen prosjekter ennå",
  ]) assert.ok(component.includes(text), `mangler «${text}»`);
  // Skjemaet åpnes av seg selv når det ikke finnes prosjekter.
  assert.match(component, /startOpen=\{projects\?\.length === 0\}/);
  // Komponenten bruker bare de delte primitivene og rører ikke protokollen eller innstillingsrammen.
  assert.match(component, /from "\.\.\/SettingsPrimitives\.tsx"/);
  assert.match(component, /from "\.\.\/ProjectIcon\.tsx"/);
  assert.match(component, /from "\.\.\/\.\.\/lib\/project-icon\.ts"/);
  assert.match(component, /from "\.\.\/\.\.\/lib\/settings-compat\.ts"/);
  assert.doesNotMatch(component, /from "\.\.\/SettingsModal\.tsx"/, "ingen sirkulær import fra innstillingsrammen");
});
