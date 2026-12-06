import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import test from "node:test";
import { fileURLToPath } from "node:url";
import ts from "typescript";

// Node strips types from .ts but cannot load .tsx; compile JSX in-process so the real component is tested.
registerHooks({
  load(url, context, nextLoad) {
    if (!url.startsWith("file:") || !url.endsWith(".tsx")) return nextLoad(url, context);
    const source = readFileSync(fileURLToPath(url), "utf8");
    const { outputText } = ts.transpileModule(source, {
      fileName: fileURLToPath(url),
      compilerOptions: {
        jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022,
        verbatimModuleSyntax: true, rewriteRelativeImportExtensions: false,
      },
    });
    return { format: "module", source: outputText, shortCircuit: true };
  },
});

const { createElement } = await import("react");
const { renderToStaticMarkup } = await import("react-dom/server");
const mod = await import("../src/components/settings/SourceControlSettingsV2.tsx");
const { SettingsSearchContext } = await import("../src/components/SettingsPrimitives.tsx");
const {
  SourceControlSettingsV2, SOURCE_CONTROL_SEARCH_ITEMS, SOURCE_CONTROL_DEFAULTS, SOURCE_CONTROL_SECRET_KEYS, SOURCE_CONTROL_SETTING_KEYS,
  SOURCE_CONTROL_PROVIDERS, GH_MIN_AUTH_STATUS_VERSION, compareVersions, mergeMethodPatch, providerStatus,
  resolveSourceControlSettings, versionLabel,
} = mod;

const baseSettings = {
  theme: "system", composerStyle: "t3", defaultAgentId: "claude", fallbackAgentId: null, favoriteModels: [], enabledAgents: [],
  autoEnabledAgents: [], customGitHosts: [], sidebarGroupByProject: false, sidebarSeparateWorking: true,
} as const;

type Props = Parameters<typeof SourceControlSettingsV2>[0];
const render = (props: Partial<Props> = {}) => renderToStaticMarkup(createElement(SourceControlSettingsV2, {
  settings: baseSettings as unknown as Props["settings"], onSave: () => true, ...props,
}));
const provider = (id: string) => SOURCE_CONTROL_PROVIDERS.find((entry) => entry.id === id)!;

test("defaults match T3: everything off except GitHub, Git and pull request templates", () => {
  const resolved = resolveSourceControlSettings({});
  assert.deepEqual(resolved, SOURCE_CONTROL_DEFAULTS);
  assert.equal(resolved.mergeMethodPreference, "last-selected");
  assert.equal(resolved.commitWritingStyle, "repository");
  assert.equal(resolved.followPrTemplates, true);
  assert.equal(resolved.reviewGuides, false);
  assert.equal(resolved.sourceControlProviders.github, true);
  assert.equal(resolved.sourceControlProviders.bitbucket, false);
  assert.deepEqual([...SOURCE_CONTROL_SETTING_KEYS].sort(), Object.keys(SOURCE_CONTROL_DEFAULTS).sort());
});

test("unknown wire values fall back, legacy mergeMethod is honoured and partial maps are filled", () => {
  const resolved = resolveSourceControlSettings({
    autoPull: "yes" as never, commitWritingStyle: "shouty" as never, mergeMethod: "squash",
    sourceControlProviders: { gitlab: true } as never, issueTrackers: { linear: 1 } as never,
    sourceControlWriterModel: "no-slash",
  });
  assert.equal(resolved.autoPull, false);
  assert.equal(resolved.commitWritingStyle, "repository");
  assert.equal(resolved.mergeMethodPreference, "squash");
  assert.deepEqual(resolved.sourceControlProviders, { ...SOURCE_CONTROL_DEFAULTS.sourceControlProviders, gitlab: true });
  assert.equal(resolved.issueTrackers.linear, false);
  assert.equal(resolved.sourceControlWriterModel, null);
  assert.equal(resolveSourceControlSettings({ mergeMethod: "rebase", mergeMethodPreference: "last-selected" }).mergeMethodPreference, "last-selected");
  assert.equal(resolveSourceControlSettings({ sourceControlProviders: { __proto__: { gitlab: true } } as never }).sourceControlProviders.gitlab, false);
  assert.deepEqual(mergeMethodPatch("last-selected"), { mergeMethodPreference: "last-selected" });
  assert.deepEqual(mergeMethodPatch("rebase"), { mergeMethodPreference: "rebase", mergeMethod: "rebase" });
});

test("versions parse from CLI output and gate the GitHub sign-in check", () => {
  assert.ok(compareVersions("gh version 2.46.0 (2025-12-13 Ubuntu 2.46.0-4)", GH_MIN_AUTH_STATUS_VERSION) < 0);
  assert.equal(compareVersions("2.81.0", "gh version 2.81.0"), 0);
  assert.ok(compareVersions("2.100.1", "2.81.0") > 0);
  assert.ok(compareVersions(null, "1.0") < 0);
  assert.equal(versionLabel("git", "2.53.0"), "git version 2.53.0");
  assert.equal(versionLabel("git", "git version 2.53.0"), "git version 2.53.0");
  assert.equal(versionLabel("gh", "  "), null);
});

test("provider status covers unchecked, missing, outdated, signed-out, ready and token-only states", () => {
  const github = provider("github");
  assert.equal(providerStatus(github, null, null).tone, "unknown");
  const missing = providerStatus(github, { gh: { available: false, version: null } }, null);
  assert.equal(missing.tone, "missing");
  assert.match(missing.text, /^Ikke tilgjengelig på denne serveren: .*`gh`/);
  const old = providerStatus(github, { gh: { available: true, version: "2.46.0" } }, null);
  assert.equal(old.tone, "warning");
  assert.equal(old.version, "gh version 2.46.0");
  assert.match(old.text, /for gammel .*2\.81\.0 eller nyere/);
  assert.equal(old.configured, false);
  assert.equal(providerStatus(github, { gh: { available: true, version: "2.82.0", authenticated: false } }, null).badge, "Ikke autentisert");
  const ready = providerStatus(github, { gh: { available: true, version: "2.82.0", authenticated: true } }, null);
  assert.equal(ready.tone, "ready");
  assert.equal(ready.configured, true);
  assert.equal(providerStatus(github, { gh: { available: false, version: null } }, { configured: true, hint: "•••abcd" }).configured, true);

  const bitbucket = providerStatus(provider("bitbucket"), null, null);
  assert.equal(bitbucket.badge, "Ikke autentisert");
  assert.match(bitbucket.text, /^Tilgjengelig\./);
  assert.equal(providerStatus(provider("bitbucket"), null, { configured: true, hint: "•••wxyz" }).tone, "ready");

  const forgejo = providerStatus(provider("forgejo"), { gt: { available: true, version: "2.1.0" } }, null);
  assert.equal(forgejo.version, "gt version 2.1.0");
  assert.match(provider("forgejo").install, /`fj` 0\.6.*`gt` 2\.0/);
  assert.match(provider("azure-devops").install, /az extension add --name azure-devops/);
});

test("search items are unique, Norwegian and each one renders a matching data-setting row", () => {
  const html = render({ initialAdvancedOpen: true, diagnostics: { gitVersion: "2.53.0", gh: { available: true, version: "2.46.0" } } });
  const ids = SOURCE_CONTROL_SEARCH_ITEMS.map((item) => item.id);
  assert.equal(new Set(ids).size, ids.length);
  for (const item of SOURCE_CONTROL_SEARCH_ITEMS) assert.ok(html.includes(`data-setting="${item.label}"`), item.label);
  for (const group of ["Repositorier", "Versjonskontroll", "Kildekontroll-leverandører", "Saksystemer", "Commits og pull requests"]) {
    assert.ok(html.includes(`data-setting="${group}"`), group);
  }
});

test("renders the T3 layout: scope bar, version control, providers, issue trackers and writing", () => {
  const html = render({
    diagnostics: { gitVersion: "2.53.0", gh: { available: true, version: "gh version 2.46.0 (2025-12-13 Ubuntu 2.46.0-4)" } },
    projects: [{ id: "p1", name: "agentic-code" }],
  });
  assert.match(html, /Gjelder for/);
  assert.match(html, /<option value="all" selected="">Alle prosjekter<\/option>/);
  assert.match(html, /<option value="p1">agentic-code<\/option>/);
  for (const text of ["Pull automatisk", "Fjern agent-kreditering ved fletting", "Standard flettemetode", "Standard editor",
    "Sist valgte", "Flett (Merge)", "Slå sammen (Squash)", "Rebase", "git version 2.53.0", "Kommer snart",
    "GitHub", "GitLab", "Forgejo / Gitea", "Bitbucket", "Azure DevOps", "Egne selvhostede Git-verter", "GitHub-saker", "Linear",
    "Repositoriets konvensjoner", "Conventional Commits", "Kortfattet", "Detaljert", "Gjennomgangsguider (beta)", "Avansert"]) {
    assert.ok(html.includes(text), text);
  }
  assert.match(html, /gh version 2\.46\.0 \(2025-12-13 Ubuntu 2\.46\.0-4\)/);
  assert.match(html, /<code[^>]*>gh<\/code> til 2\.81\.0/);
  assert.match(html, /data-host="github"/);
  assert.match(html, /data-host="forgejo"/);
  assert.match(html, /Ikke autentisert/);
  // GitHub is on by default; the Git toggle reflects gitEnabled.
  assert.match(html, /aria-label="Bruk GitHub"[^>]*checked=""/);
  assert.match(html, /aria-label="Git"[^>]*checked=""/);
  assert.doesNotMatch(html, /aria-label="Bruk Bitbucket"[^>]*checked=""/);
  // The rescan button is disabled until a handler is passed.
  assert.match(html, /aria-label="Søk etter verktøy på nytt"[^>]*disabled=""/);
  assert.doesNotMatch(render({ onRescan: () => undefined }), /aria-label="Søk etter verktøy på nytt"[^>]*disabled=""/);
});

test("issue trackers stay off until GitHub or Linear is configured, and secrets never render in plain text", () => {
  const unconfigured = render({ diagnostics: { gitVersion: null, gh: { available: false, version: null } } });
  assert.match(unconfigured, /aria-label="Bruk GitHub-saker"[^>]*disabled=""/);
  assert.match(unconfigured, /aria-label="Bruk Linear"[^>]*disabled=""/);
  assert.match(unconfigured, /Ikke tilkoblet\. Legg til din personlige API-nøkkel/);
  assert.match(unconfigured, /Ikke funnet\. Installer Git/);

  const configured = render({
    diagnostics: { gitVersion: "2.53.0", gh: { available: true, version: "2.82.0", authenticated: true } },
    secrets: { [SOURCE_CONTROL_SECRET_KEYS.linear]: { configured: true, hint: "•••9f3a" } },
    settings: { ...baseSettings, issueTrackers: { "github-issues": true, linear: true } } as unknown as Props["settings"],
  });
  assert.doesNotMatch(configured, /aria-label="Bruk GitHub-saker"[^>]*disabled=""/);
  assert.match(configured, /aria-label="Bruk Linear"[^>]*checked=""/);
  assert.match(configured, /Tilkoblet\. API-nøkkel lagret \(•••9f3a\)/);
  assert.doesNotMatch(configured, /lin_api_[A-Za-z0-9]/);
  // Secret keys are valid for the server's secret store.
  for (const key of Object.values(SOURCE_CONTROL_SECRET_KEYS)) assert.match(key, /^[a-z0-9][a-z0-9_.:-]{0,255}$/i);
});

test("custom hosts list existing instances and the add form reuses validateCustomGitHostDraft", () => {
  const html = render({
    settings: { ...baseSettings, customGitHosts: [{ id: "h1", hostId: "gitea", webBaseUrl: "https://git.example.org", iconVariant: "forgejo", name: "Intern" }] } as unknown as Props["settings"],
  });
  assert.match(html, /1 vert registrert/);
  const source = readFileSync(new URL("../src/components/settings/SourceControlSettingsV2.tsx", import.meta.url), "utf8");
  assert.match(source, /validateCustomGitHostDraft\(draft, existing\)/);
  assert.match(source, /from "\.\.\/SettingsPrimitives\.tsx"/);
  assert.match(source, /type="password"/);
  assert.doesNotMatch(source, /localStorage/);
});

test("Avansert opens for search hits and the writer model selector stays disabled until enabled", () => {
  const agents = [{ id: "claude", name: "Claude", models: [{ id: "opus", name: "Opus 5.5" }] }];
  assert.doesNotMatch(render({ agents }), /Skribentmodell for kildekontroll/);
  const searched = renderToStaticMarkup(createElement(SettingsSearchContext.Provider, { value: "skribentmodell" },
    createElement(SourceControlSettingsV2, { settings: baseSettings as unknown as Props["settings"], onSave: () => true, agents })));
  assert.match(searched, /aria-expanded="true"/);
  assert.match(searched, /<mark class="t3-mark">Skribentmodell<\/mark>/);
  assert.match(searched, /<select id="[^"]*-writer"[^>]*disabled=""/);
  assert.match(searched, /<option value="claude\/opus">Claude · Opus 5\.5<\/option>/);
  assert.match(searched, /aria-label="Følg pull request-maler"[^>]*checked=""/);

  const enabled = render({ agents, initialAdvancedOpen: true, settings: { ...baseSettings, sourceControlWriterModelEnabled: true,
    sourceControlWriterModel: "claude/opus" } as unknown as Props["settings"] });
  assert.doesNotMatch(enabled, /<select id="[^"]*-writer"[^>]*disabled=""/);
  assert.match(enabled, /<option value="claude\/opus" selected="">/);
  assert.match(enabled, /aria-label="Bruk egen skribentmodell"[^>]*checked=""/);
  assert.match(render({ initialAdvancedOpen: true }), /Ingen modeller funnet/);
});
