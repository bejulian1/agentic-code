import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import ts from "typescript";
import { AGENT_CATALOG } from "../../shared/agents.ts";

type WizardLogic = typeof import("../src/components/settings/AddProviderWizardV2.tsx");
type ProvidersLogic = typeof import("../src/components/settings/ProvidersSettingsV2.tsx");

const WIZARD = "../src/components/settings/AddProviderWizardV2.tsx";
const PROVIDERS = "../src/components/settings/ProvidersSettingsV2.tsx";
const source = (path: string) => readFileSync(new URL(path, import.meta.url), "utf8");

/**
 * Node cannot load .tsx, so each component keeps its pure logic in a marked region with no
 * runtime imports. The test transpiles exactly that region and imports it as a module.
 */
async function loadRegion<T>(path: string, region: string): Promise<T> {
  const text = source(path);
  const start = text.indexOf(`// #region ${region}`);
  const end = text.indexOf(`// #endregion ${region}`);
  assert.ok(start >= 0 && end > start, `${path} must contain the ${region} region`);
  const block = text.slice(start, end);
  assert.doesNotMatch(block, /^\s*import\s/m, "the pure region must not import anything at runtime");
  const { outputText } = ts.transpileModule(block, {
    compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022, verbatimModuleSyntax: false },
  });
  return import(`data:text/javascript;base64,${Buffer.from(outputText).toString("base64")}`) as Promise<T>;
}

const wizard = await loadRegion<WizardLogic>(WIZARD, "provider-wizard-logic");
const providers = await loadRegion<ProvidersLogic>(PROVIDERS, "providers-settings-logic");
const GEMINI_CLI = /gemini[\s_-]*cli/i;

test("Gemini CLI is never offered; Antigravity is the Google coding provider", () => {
  for (const path of [WIZARD, PROVIDERS]) assert.doesNotMatch(source(path), GEMINI_CLI, path);
  for (const entry of wizard.PROVIDER_KINDS) {
    assert.doesNotMatch(`${entry.kind} ${entry.label} ${entry.agentId ?? ""} ${entry.idBase}`, /gemini/i);
  }
  assert.ok(AGENT_CATALOG.every(({ id, name, command }) => !/gemini/i.test(`${id} ${name} ${command}`)));
  for (const item of providers.PROVIDERS_SEARCH_ITEMS) {
    assert.doesNotMatch(`${item.label} ${item.detail} ${item.keywords.join(" ")}`, GEMINI_CLI);
  }
  const antigravity = wizard.providerKindMeta("antigravity");
  assert.equal(antigravity.agentId, "acp:antigravity");
  assert.equal(antigravity.tier, "primary");
  assert.equal(wizard.primaryCtaFor("antigravity"), "Fortsett med Google");
});

test("wizard providers map to official catalog harnesses in T3 order", () => {
  const primary = wizard.PROVIDER_KINDS.filter(({ tier }) => tier === "primary");
  assert.deepEqual(primary.map(({ label }) => label), ["Codex", "Claude", "Antigravity", "OpenCode", "Cursor", "GitHub Copilot", "Pi"]);
  for (const entry of wizard.PROVIDER_KINDS) {
    if (entry.tier === "custom") assert.equal(entry.agentId, null);
    else assert.ok(AGENT_CATALOG.some(({ id }) => id === entry.agentId), `${entry.kind} must use a catalog harness`);
  }
  const offered = new Set(wizard.PROVIDER_KINDS.map(({ agentId }) => agentId));
  for (const agent of AGENT_CATALOG) if (agent.id !== "demo") assert.ok(offered.has(agent.id), `${agent.id} is offered`);
  assert.equal(wizard.providerKindForAgentId("acp:claude-code"), "claude");
  assert.equal(wizard.providerKindForAgentId("demo"), null);
  assert.equal(wizard.primaryCtaFor("codex"), "Fortsett med ChatGPT");
  assert.equal(wizard.primaryCtaFor("claude"), "Fortsett med Claude");
  assert.equal(wizard.primaryCtaFor("opencode"), "Neste");
  assert.equal(wizard.primaryCtaFor(null), "Neste");
});

test("instance IDs are validated and auto-suggested", () => {
  const { validateInstanceId, suggestInstanceId, instanceIdBase, INSTANCE_ID_PATTERN } = wizard;
  assert.equal(INSTANCE_ID_PATTERN.source, "^[a-zA-Z0-9][a-zA-Z0-9_-]*$");
  for (const valid of ["codex_2", "antigravity_2", "Work-Account", "a"]) assert.equal(validateInstanceId(valid, ["codex"]), null, valid);
  for (const invalid of ["", "  ", "codex 2", "codex.2", "æøå", "codex/2", "x".repeat(65)]) {
    assert.equal(typeof validateInstanceId(invalid), "string", JSON.stringify(invalid));
  }
  assert.match(validateInstanceId("CODEX_2", ["codex_2"]) ?? "", /i bruk/);
  assert.equal(suggestInstanceId("codex", ["codex"]), "codex_2");
  assert.equal(suggestInstanceId("codex", ["codex", "codex_2", "CODEX_3"]), "codex_4");
  const accounts = ["codex", "inst:codex:codex_2", "inst:codex:codex_3"];
  assert.equal(suggestInstanceId("codex", accounts), "codex_4");
  assert.match(validateInstanceId("CODEX_3", accounts) ?? "", /i bruk/);
  assert.match(validateInstanceId("codex_3_", accounts) ?? "", /i bruk/);
  assert.ok(validateInstanceId("_invalid"));
  assert.ok(wizard.validateAcpCommand("/bin/gemini"));
  assert.equal(suggestInstanceId("antigravity", ["antigravity"]), "antigravity_2");
  assert.equal(suggestInstanceId("opencode", []), "opencode");
  assert.equal(instanceIdBase("Min Ågent!"), "min_agent");
  assert.equal(instanceIdBase("!!!"), "agent");
  assert.equal(validateInstanceId(suggestInstanceId(instanceIdBase("Amp ACP"), ["amp_acp"])), null);
});

test("cloned instances default to their own credential directory and official harness", () => {
  const { isolationDefaults, buildInstanceDraft, isolationViolations } = wizard;
  assert.deepEqual(isolationDefaults("codex", "codex_2"), { homePath: "~/.codex", shadowHomePath: "~/.codex-t3/codex_2" });
  assert.deepEqual(isolationDefaults("claude", "claude_2"), { homePath: "~/.claude-t3/claude_2" });
  assert.deepEqual(isolationDefaults("antigravity", "antigravity_2"), { shadowHomePath: "~/.antigravity-t3/antigravity_2" });
  assert.deepEqual(isolationDefaults("pi", "pi_2"), { homePath: "~/.pi-t3/pi_2" });
  assert.deepEqual(isolationDefaults("opencode", "opencode_2"), {});

  const kinds = ["codex", "claude", "antigravity", "pi", "opencode", "cursor", "copilot"] as const;
  const drafts = kinds.map((kind) => buildInstanceDraft({ kind, instanceId: `${kind}_2` }));
  for (const draft of drafts) {
    assert.deepEqual(draft.isolation, { harness: "official", credentials: "instance", sharedWith: null });
    assert.equal(draft.driverAgentId, wizard.providerKindMeta(draft.kind).agentId);
    assert.equal(draft.enabled, true);
    assert.equal(draft.usageAccess, false);
    assert.deepEqual(isolationViolations(draft, drafts), [], draft.kind);
  }
  const antigravity = drafts[2];
  assert.equal(antigravity.config.authMethod, "google-account");
  assert.equal(antigravity.config.managedRuntime, true);
  const codex = buildInstanceDraft({ kind: "codex", instanceId: "codex_2", accentColor: "not-a-color",
    config: { authMethod: "vertex-ai", gcpProject: "p", shadowHomePath: "  " } });
  assert.equal(codex.config.authMethod, undefined);
  assert.equal(codex.config.gcpProject, undefined);
  assert.equal(codex.accentColor, undefined);
  assert.equal(codex.config.shadowHomePath, "~/.codex-t3/codex_2", "a blank shadow home keeps the private default");
  assert.equal(buildInstanceDraft({ kind: "claude", instanceId: "c", accentColor: "#5ec8d8" }).accentColor, "#5ec8d8");
  assert.equal(buildInstanceDraft({ kind: "claude", instanceId: "c", config: { shadowHomePath: "~/x" } }).config.shadowHomePath, undefined);
});

test("isolation guard rejects cross-provider logins and shared credential directories", () => {
  const { isolationViolations } = wizard;
  const one = (draft: Parameters<WizardLogic["isolationViolations"]>[0], others: Parameters<WizardLogic["isolationViolations"]>[1] = []) =>
    isolationViolations(draft, others);
  // Pi never fronts Codex, Claude or Antigravity accounts.
  assert.ok(one({ instanceId: "pi_2", kind: "pi", config: { homePath: "~/.codex" } }).length > 0);
  assert.ok(one({ instanceId: "pi_2", kind: "pi", config: { homePath: "~/.pi-t3/pi_2", envVars: { CODEX_HOME: "~/.codex" } } }).length > 0);
  assert.ok(one({ instanceId: "pi_2", kind: "pi", config: { homePath: "/home/u/.claude/" } }).length > 0);
  assert.ok(one({ instanceId: "pi_2", kind: "pi", config: { homePath: "~/.antigravity-t3/x" } }).length > 0);
  assert.ok(one({ instanceId: "oc", kind: "opencode", config: { envVars: { CLAUDE_CONFIG_DIR: "~/.claude" } } }).length > 0);
  assert.ok(one({ instanceId: "claude_2", kind: "claude", config: { homePath: "~/.codex-t3/claude" } }).length > 0);
  // A clone without its own directory, or sharing one, would reuse a login.
  assert.ok(one({ instanceId: "codex_2", kind: "codex", config: { homePath: "~/.codex" } }).length > 0);
  assert.ok(one({ instanceId: "codex_2", kind: "codex", config: { homePath: "~/.codex", shadowHomePath: "~/.codex/" } }).length > 0);
  assert.ok(one({ instanceId: "claude_2", kind: "claude", config: {} }).length > 0);
  const work = { instanceId: "codex_2", kind: "codex" as const, config: { homePath: "~/.codex", shadowHomePath: "~/.codex-t3/work" } };
  assert.ok(one({ ...work, instanceId: "codex_3" }, [work]).some((problem) => problem.includes("codex_2")));
  for (const name of ["Pi", "OpenCode", "Cursor", "Copilot", "t3"]) {
    assert.ok(one({ ...work, config: { shadowHomePath: "C:\\Users\\me\\." + name + "\\profile" } }).length);
  }
  for (const key of ["HOME", "XDG_RUNTIME_DIR", "XDG_CONFIG_HOME", "XDG_DATA_HOME", "DBUS_SESSION_BUS_ADDRESS", "PI_CODING_AGENT_DIR"]) {
    assert.ok(isolationViolations({ ...work, config: { envVars: { [key]: "/elsewhere" } } }, [], true).length);
  }
  assert.deepEqual(isolationViolations({ ...work, config: {} }, [], true), []);
  // Each provider may use its own variables.
  assert.deepEqual(one({ ...work, config: { ...work.config, envVars: { CODEX_HOME: "~/.codex" } } }, [work]), []);
  assert.deepEqual(one({ instanceId: "claude_2", kind: "claude", config: { homePath: "~/.claude-t3/claude_2" } }), []);
});

test("multi-Codex notice, registry search and local ACP commands", () => {
  assert.equal(wizard.shouldWarnMultipleCodex("codex", ["claude", "codex"]), true);
  assert.equal(wizard.shouldWarnMultipleCodex("codex", ["claude", null]), false);
  assert.equal(wizard.shouldWarnMultipleCodex("claude", ["codex"]), false);
  const registry = [
    { id: "amp", name: "Amp", description: "ACP wrapper for Amp", command: "amp-acp" },
    { id: "auggie", name: "Auggie CLI", description: "Augment Code", command: "auggie", args: ["--acp"] },
  ];
  assert.deepEqual(wizard.filterRegistryAgents(registry, "augment").map(({ id }) => id), ["auggie"]);
  assert.equal(wizard.filterRegistryAgents(registry, " ").length, 2);
  assert.equal(wizard.validateAcpCommand("my-agent"), null);
  assert.equal(typeof wizard.validateAcpCommand("my agent --acp"), "string");
  assert.equal(typeof wizard.validateAcpCommand(""), "string");
  const local = wizard.buildInstanceDraft({ kind: "acp-local", instanceId: "my_agent", label: " Min agent ",
    command: { command: " my-agent ", args: ["--acp"] } });
  assert.equal(local.driverAgentId, null);
  assert.equal(local.label, "Min agent");
  assert.deepEqual(local.command, { command: "my-agent", args: ["--acp"] });
  assert.equal(wizard.buildInstanceDraft({ kind: "opencode", instanceId: "oc", config: { envVars: {} } }).config.envVars, undefined);
  assert.ok(wizard.ACCENT_SWATCHES.every((color) => wizard.isHexColor(color)));
});

test("providers rail: relative check time, versions and status lines in nb-NO", () => {
  const now = Date.UTC(2026, 11, 6, 12);
  assert.equal(providers.formatCheckedAgo(null, now), "Ikke sjekket");
  assert.equal(providers.formatCheckedAgo(now - 10_000, now), "Sjekket nå nettopp");
  assert.equal(providers.formatCheckedAgo(now - 3 * 60_000, now), "Sjekket for 3m siden");
  assert.equal(providers.formatCheckedAgo(now - 2 * 3_600_000, now), "Sjekket for 2t siden");
  assert.equal(providers.formatCheckedAgo(now - 49 * 3_600_000, now), "Sjekket for 2d siden");
  assert.equal(providers.formatCheckedAgo(now + 60_000, now), "Sjekket nå nettopp");
  assert.equal(providers.formatVersion("0.166.0"), "v0.166.0");
  assert.equal(providers.formatVersion("v1.5.25"), "v1.5.25");
  assert.equal(providers.formatVersion("2.1.337 (Claude Code)"), "v2.1.337 (Claude Code)");
  assert.equal(providers.formatVersion(null), "");
  const ready = { enabled: true, installed: true, ready: true, authenticated: true };
  assert.equal(providers.railStatusLine(ready, "ChatGPT"), "Autentisert · ChatGPT");
  assert.equal(providers.railStatusLine(ready), "Autentisert");
  assert.equal(providers.railStatusLine({ ...ready, enabled: false }, "ChatGPT"), "Deaktivert");
  assert.equal(providers.railStatusLine({ enabled: true, installed: true, ready: false, authenticated: false }), "Innlogging kreves");
  assert.equal(providers.railStatusLine({ enabled: true, installed: false, ready: false }), "Ikke installert");
  assert.equal(providers.railStatusLine({ enabled: true, known: false }), "Venter på serveren");
  assert.equal(providers.defaultAccountLabel("codex"), "ChatGPT");
  assert.equal(providers.defaultAccountLabel("antigravity"), "Google-konto");
  assert.equal(providers.defaultAccountLabel("antigravity", "Vertex AI"), "Vertex AI");
  assert.equal(providers.defaultAccountLabel("claude"), undefined);
});

test("providers rail lists built-ins without the demo, extras or instance duplicates", () => {
  const agents = AGENT_CATALOG.map(({ id, tier, brand }) => ({ id, tier, brand, installed: id === "acp:kiro", ready: false }));
  const visible = providers.visibleBuiltinAgents(agents, []).map(({ id }) => id);
  assert.deepEqual(visible, ["acp:claude-code", "acp:codex", "acp:antigravity", "acp:opencode", "acp:cursor", "acp:copilot", "acp:kiro", "pi"]);
  assert.ok(!visible.some((id) => /gemini/i.test(id)));
  assert.ok(providers.visibleBuiltinAgents(agents, ["demo"]).some(({ id }) => id === "demo"));
  assert.ok(providers.visibleBuiltinAgents(agents, ["acp:goose"]).some(({ id }) => id === "acp:goose"));
  assert.ok(!providers.visibleBuiltinAgents(agents, [], ["acp:codex"]).some(({ id }) => id === "acp:codex"));
  const withCustom = [...agents, { id: "custom:mine", tier: "extra", brand: "demo", installed: true, ready: true }];
  assert.ok(!providers.visibleBuiltinAgents(withCustom, ["custom:mine"]).some(({ id }) => id === "custom:mine"));
});

test("PROVIDERS_SEARCH_ITEMS covers every visible setting with unique IDs", () => {
  const items = providers.PROVIDERS_SEARCH_ITEMS;
  assert.equal(new Set(items.map(({ id }) => id)).size, items.length);
  assert.ok(items.every(({ section, label, detail }) => section === "providers" && label && detail));
  const labels = new Set(items.map(({ label }) => label));
  for (const label of ["Leverandører", "Legg til leverandør", "Finn installerte", "Status", "Visningsnavn", "Aksentfarge",
    "Brukstilgang", "Kjøretid", "Binærsti", "CODEX_HOME-sti", "Skyggemappe", "CLAUDE_CONFIG_DIR", "Startargumenter",
    "Miljøvariabler", "Instans-ID", "Lokal ACP-kommando"]) {
    assert.ok(labels.has(label), label);
  }
});

test("components keep T3 wording and reuse the existing login and Antigravity flows", () => {
  const wizardSource = source(WIZARD);
  for (const text of ["Leverandør", "Identitet", "Konfigurasjon", "Avbryt", "Konfigurer manuelt", "Vis flere",
    "Eller velg fra ACP-registeret", "Lokal ACP-kommando", "Legg til", "Etikett", "Instans-ID", "Aksentfarge",
    "Tilbake", "Neste", "Legg til instans", "Vi anbefaler ikke å administrere flere Codex-kontoer samtidig."]) {
    assert.ok(wizardSource.includes(text), text);
  }
  const providersSource = source(PROVIDERS);
  for (const text of ["<AntigravitySetup", "<AgentLoginPanel", "<EnvVarEditor", "Logg ut", "Test tilkobling", "Brukstilgang",
    "Visningsnavn", "Kjøretid", "Finn installerte", "Legg til leverandør", "CLAUDE_CONFIG_DIR", "Skyggemappe"]) {
    assert.ok(providersSource.includes(text), text);
  }
  // Clones never inherit the shared Antigravity API key; only the built-in uses the global secret.
  assert.match(providersSource, /target\.source === "builtin" && isAntigravity && \(\s*<AntigravitySetup/);
});
