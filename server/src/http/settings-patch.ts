import { isAbsolute } from "node:path";
import { normalizeGitHostSshHost, normalizeGitHostWebBase } from "../../../shared/git-hosts.ts";
import { ANTIGRAVITY_AUTH_METHODS, REASONING_EFFORTS, THEME_PRESETS } from "../../../shared/protocol.ts";
import type { AgentRuntimeConfig, AppSettings, CustomAgentDefinition, CustomGitHostConfig, ReasoningEffort } from "../../../shared/protocol.ts";
import { canonicalAgentId, checkProviderBinary, isAgentId } from "../agents.ts";
import { AppError, asRecord } from "../store-types.ts";

const booleanFields = ["autoDetectProjectIcons", "sidebarGroupByProject", "sidebarSeparateWorking", "autoFoldWork", "renderMath", "enterToSend",
  "notifyOnComplete", "autoSettleOnMerge", "panelAnimations", "diffWordWrap", "diffHideTestFiles", "showTokenCounts", "worktreeAutoPrune"] as const;
const settingsFields = new Set(["defaultProjectWorkspaceMode", "theme", "composerStyle", "defaultAgentId", "fallbackAgentId", "favoriteModels", "enabledAgents", "customGitHosts",
  "density", "fontSize", "defaultReasoningEffort", "defaultPermissionMode", "defaultEditor", "worktreePrefix", "agentConfigs", "customAgents",
  "themePreset", "accentColor", "fontFamily", "monoFontFamily", "composerFontFamily", "chatWidth", "timestampFormat", "diffLayout",
  "threadTitleInstructions", "idleCompactionMinutes", "sidebarAutoSettleDays", "sidebarProjectSortOrder",
  "sidebarThreadSortOrder", "snoozePresets", "threadTagsCatalog", "mergeMethod", "branchNamingTemplate",
  "worktreeSetupScript", "keybindings", "disabledSkills", "labs", ...booleanFields]);
const hostFields = new Set(["id", "hostId", "name", "webBaseUrl", "sshHost", "iconVariant"]);
const configFields = new Set(["envSecretKeys", "displayName", "binaryPath", "homePath", "shadowHomePath", "launchArgs", "envVars", "hiddenModels", "modelOrder", "authMethod", "gcpProject", "gcpLocation"]);
const customAgentFields = new Set(["id", "name", "command", "args", "envVars", "description"]);

export function invalid(message: string): never {
  throw new AppError(400, "invalid_input", message);
}

export function fields(value: unknown, allowed?: ReadonlySet<string>): Record<string, unknown> {
  const record = asRecord(value);
  if (!record) invalid("Forventet et JSON-objekt.");
  if (allowed && Object.keys(record).some((key) => !allowed.has(key))) invalid("Ukjent felt i forespørselen.");
  return record;
}

export function string(value: unknown, name: string, max = 256): string {
  if (typeof value !== "string" || !value.trim() || value.length > max || value.includes("\0")) invalid(`Ugyldig verdi for ${name}.`);
  return value;
}

export function agentId(value: unknown, custom?: readonly { id: string }[]): string {
  const id = string(value, "agent-ID");
  if (!isAgentId(id, custom)) invalid("Ukjent agent-ID.");
  return canonicalAgentId(id);
}

export function array<T>(value: unknown, name: string, parse: (item: unknown) => T): T[] {
  if (!Array.isArray(value) || value.length > 512) invalid(`Ugyldig verdi for ${name}.`);
  return value.map(parse);
}

function hostConfig(value: unknown): CustomGitHostConfig {
  const { id, hostId, name, webBaseUrl, sshHost, iconVariant } = fields(value, hostFields);
  if (hostId !== "gitea" && hostId !== "github-enterprise" && hostId !== "gitlab-self-managed" && hostId !== "gerrit") {
    invalid("Ugyldig type for egendefinert Git-vert.");
  }
  if (iconVariant !== undefined && iconVariant !== "gitea" && iconVariant !== "forgejo") invalid("Ugyldig ikon for Git-verten.");
  const base = normalizeGitHostWebBase(string(webBaseUrl, "nettadresse for Git-verten", 2048));
  const ssh = sshHost === undefined ? undefined : normalizeGitHostSshHost(string(sshHost, "SSH-navn for Git-verten"));
  if (!base || ssh === null) invalid("Ugyldig nettadresse eller SSH-vertsnavn.");
  return {
    id: string(id, "Git-vertens ID"), hostId, webBaseUrl: base,
    ...(name !== undefined && { name: string(name, "Git-vertens navn").trim() }),
    ...(ssh !== undefined && { sshHost: ssh }), ...(iconVariant !== undefined && { iconVariant }),
  };
}

export function reasoningEffort(value: unknown): ReasoningEffort {
  if (!REASONING_EFFORTS.includes(value as ReasoningEffort)) invalid("Ugyldig tenkeinnsats.");
  return value as ReasoningEffort;
}

function choice<T extends string>(value: unknown, name: string, values: readonly T[]): T | undefined {
  if (value === undefined) return;
  if (!values.includes(value as T)) invalid("Ugyldig verdi for " + name + ".");
  return value as T;
}

function runtimePath(value: unknown, name: string, command = false): string {
  const path = string(value, name, 4_096);
  if (command && /^[a-z0-9_][a-z0-9_.+-]*$/i.test(path)) return path;
  if ((!isAbsolute(path) && (command || path !== "~") && !path.startsWith("~/")) || path !== path.trim() ||
      /[\x00-\x1f\x7f]/.test(path) || path.split(/[\\/]/).some(part => part === ".." || part === ".") ||
      (process.platform !== "win32" && path.includes("\\")) || path === "/") invalid("Ugyldig sti for " + name + ".");
  return path;
}

function literal(value: unknown, max: number): string {
  if (typeof value !== "string" || value.length > max || value.includes("\0")) invalid("Ugyldig verdi i agentoppsettet.");
  return value;
}

function environment(value: unknown): Record<string, string> {
  const entries = Object.entries(fields(value));
  if (entries.length > 256) invalid("For mange miljøvariabler.");
  return Object.fromEntries(entries.map(([key, entry]) => {
    if (!/^[a-z_][a-z0-9_]{0,127}$/i.test(key) || key === "__proto__") invalid("Ugyldig navn på miljøvariabel.");
    return [key, literal(entry, 32_768)];
  }));
}

function args(value: unknown): string[] {
  return array(value, "oppstartsargumenter", item => literal(item, 8_192));
}

export function runtimeConfig(value: unknown): AgentRuntimeConfig {
  const { displayName, binaryPath, homePath, shadowHomePath, launchArgs, envVars, envSecretKeys, hiddenModels, modelOrder, authMethod, gcpProject, gcpLocation } = fields(value, configFields);
  const models = (items: unknown) => [...new Set(array(items, "modell-ID-er", item => string(item, "modell-ID", 768)))];
  return {
    ...(authMethod !== undefined && { authMethod: choice(authMethod, "innloggingsmetode", ANTIGRAVITY_AUTH_METHODS) }),
    ...(gcpProject !== undefined && { gcpProject: literal(gcpProject, 128).trim() }),
    ...(gcpLocation !== undefined && { gcpLocation: literal(gcpLocation, 128).trim() }),
    ...(displayName !== undefined && { displayName: string(displayName, "visningsnavn").trim() }),
    ...(binaryPath !== undefined && { binaryPath: runtimePath(binaryPath, "binærfil", true) }),
    ...(homePath !== undefined && { homePath: runtimePath(homePath, "hjemmemappe") }),
    ...(shadowHomePath !== undefined && { shadowHomePath: runtimePath(shadowHomePath, "alternativ hjemmemappe") }),
    ...(launchArgs !== undefined && { launchArgs: args(launchArgs) }),
    ...(envSecretKeys !== undefined && { envSecretKeys: strings(envSecretKeys, "lagrede miljøvariabler") }),
    ...(envVars !== undefined && { envVars: environment(envVars) }),
    ...(hiddenModels !== undefined && { hiddenModels: models(hiddenModels) }),
    ...(modelOrder !== undefined && { modelOrder: models(modelOrder) }),
  };
}

function customAgent(value: unknown): CustomAgentDefinition {
  const { id: inputId, name, command, args: launchArgs, envVars, description } = fields(value, customAgentFields);
  const id = string(inputId, "agent-ID", 128);
  if (!/^[a-z0-9][a-z0-9._:-]*$/i.test(id) || id.startsWith("inst:") || isAgentId(id) || Object.hasOwn(Object.prototype, id)) {
    invalid("Ugyldig eller reservert ID for egendefinert agent.");
  }
  return {
    id, name: string(name, "agentnavn").trim(), command: runtimePath(command, "agentkommando", true),
    ...(launchArgs !== undefined && { args: args(launchArgs) }),
    ...(envVars !== undefined && { envVars: environment(envVars) }),
    ...(description !== undefined && { description: string(description, "agentbeskrivelse", 2_048).trim() }),
  };
}

function prefix(value: unknown): string {
  const input = string(value, "prefiks for arbeidstrær", 84);
  if (!/^[a-z0-9][a-z0-9_./-]*$/i.test(input) || input.includes("..") || input.includes("//") ||
      input.split("/").slice(0, -1).some(part => !/^[a-z0-9]/i.test(part) || part.endsWith(".") || part.endsWith(".lock")) ||
      /^[._-]/.test(input.split("/").at(-1) ?? "")) invalid("Ugyldig prefiks for Git-grener.");
  return input;
}

export function strings(value: unknown, name: string, length = 128): string[] {
  return [...new Set(array(value, name, entry => string(entry, name, length).trim()))];
}

function wholeNumber(value: unknown, name: string, min: number, max: number) {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < min || value > max) invalid(`Ugyldig verdi for ${name}.`);
  return value;
}

function settingsMap<T>(value: unknown, name: string, parse: (input: unknown) => T): Record<string, T> {
  const entries = Object.entries(fields(value));
  if (entries.length > 256) invalid(`For mange verdier for ${name}.`);
  return Object.fromEntries(entries.map(([key, entry]) => {
    if (!/^[a-z0-9][a-z0-9_.:-]{0,127}$/i.test(key) || Object.hasOwn(Object.prototype, key)) invalid(`Ugyldig navn for ${name}.`);
    return [key, parse(entry)];
  }));
}

export function settingsPatch(value: unknown, current: AppSettings): Partial<AppSettings> {
  const record = fields(value, settingsFields);
  const { theme, composerStyle, defaultAgentId, fallbackAgentId, enabledAgents, favoriteModels, customGitHosts } = record;
  const booleans: Partial<AppSettings> = {};
  for (const key of booleanFields) {
    const value = record[key];
    if (value === undefined) continue;
    if (typeof value !== "boolean") invalid(key + " må være true eller false.");
    booleans[key] = value;
  }
  const custom = record.customAgents === undefined ? undefined : array(record.customAgents, "egendefinerte agenter", customAgent);
  if (custom && new Set(custom.map(({ id }) => id)).size !== custom.length) invalid("Hver egendefinerte agent må ha en unik ID.");
  const knownAgent = (value: unknown) => agentId(value, [...custom ?? current.customAgents ?? [], ...current.providerInstances ?? []]);
  const rawConfigs = record.agentConfigs === undefined ? undefined : fields(record.agentConfigs);
  const configs = rawConfigs && Object.fromEntries(Object.entries(rawConfigs)
    .filter(([id]) => id !== "acp:gemini").map(([id, value]) => {
      const config = runtimeConfig(value);
      checkProviderBinary(id, config.binaryPath);
      return [knownAgent(id), config];
    }));
  // Legacy clients cannot round-trip the replacement provider's configuration.
  const primary = current.agentConfigs?.["acp:antigravity"];
  if (configs && rawConfigs && Object.hasOwn(rawConfigs, "acp:gemini") && !configs["acp:antigravity"] && primary) {
    configs["acp:antigravity"] = primary;
  }
  const removed = new Set(custom ? current.customAgents?.filter(old => !custom.some(({ id }) => id === old.id)).map(({ id }) => id) : []);
  if (theme !== undefined && theme !== "system" && theme !== "dark" && theme !== "light") invalid("Ugyldig tema.");
  if (composerStyle !== undefined && composerStyle !== "roomy" && composerStyle !== "compact") invalid("Ugyldig stil for skrivefeltet.");
  const favorite = (item: unknown) => {
    const key = string(item, "favorittmodell", 1024);
    const separator = key.indexOf("/");
    if (separator < 1 || !key.slice(separator + 1).trim()) invalid("Favorittmodeller krever en agent-ID og en modell-ID.");
    if (key.startsWith("acp:gemini/")) return undefined;
    return knownAgent(key.slice(0, separator)) + key.slice(separator);
  };
  const hosts = customGitHosts === undefined ? undefined : array(customGitHosts, "egendefinerte Git-verter", hostConfig);
  if (hosts && new Set(hosts.map(({ id }) => id)).size !== hosts.length) invalid("Hver egendefinerte Git-vert må ha en unik ID.");
  return {
    ...(theme !== undefined && { theme }),
    ...(composerStyle !== undefined && { composerStyle }),
    ...(removed.has(current.defaultAgentId) && { defaultAgentId: "demo" }),
    ...(current.fallbackAgentId && removed.has(current.fallbackAgentId) && { fallbackAgentId: null }),
    ...(removed.size && {
      enabledAgents: current.enabledAgents.filter(id => !removed.has(id)),
      autoEnabledAgents: current.autoEnabledAgents.filter(id => !removed.has(id)),
      favoriteModels: current.favoriteModels.filter(key => !removed.has(key.split("/", 1)[0])),
      agentConfigs: Object.fromEntries(Object.entries(current.agentConfigs ?? {}).filter(([id]) => !removed.has(id))),
    }),
    ...(defaultAgentId !== undefined && { defaultAgentId: knownAgent(defaultAgentId) }),
    ...(fallbackAgentId !== undefined && { fallbackAgentId: fallbackAgentId === null ? null : knownAgent(fallbackAgentId) }),
    ...(enabledAgents !== undefined && { enabledAgents: [...new Set(array(enabledAgents, "aktiverte agenter", knownAgent))] }),
    ...(favoriteModels !== undefined && { favoriteModels: [...new Set(array(favoriteModels, "favorittmodeller", favorite).filter((key): key is string => key !== undefined))] }),
    ...(hosts !== undefined && { customGitHosts: hosts }),
    ...booleans,
    ...(record.defaultProjectWorkspaceMode !== undefined && { defaultProjectWorkspaceMode: choice(record.defaultProjectWorkspaceMode, "arbeidsområde", ["local", "worktree"] as const) }),
    density: choice(record.density, "tetthet", ["compact", "comfortable"]),
    fontSize: choice(record.fontSize, "skriftstørrelse", ["sm", "md", "lg"]),
    defaultPermissionMode: choice(record.defaultPermissionMode, "standard tilgangsmodus", ["ask", "auto", "full"]),
    defaultEditor: choice(record.defaultEditor, "standard redigeringsprogram", ["vscode", "cursor", "zed", "terminal", "antigravity", "neovim"]),
    ...(record.defaultReasoningEffort !== undefined && { defaultReasoningEffort: reasoningEffort(record.defaultReasoningEffort) }),
    ...(record.worktreePrefix !== undefined && { worktreePrefix: prefix(record.worktreePrefix) }),
    ...(configs !== undefined && { agentConfigs: configs }),
    ...(custom !== undefined && { customAgents: custom }),
    themePreset: choice(record.themePreset, "temavariant", THEME_PRESETS),
    chatWidth: choice(record.chatWidth, "chatbredde", ["comfortable", "wide", "full"]),
    timestampFormat: choice(record.timestampFormat, "klokkeformat", ["locale", "12-hour", "24-hour"]),
    diffLayout: choice(record.diffLayout, "visning av endringer", ["stacked", "split"]),
    sidebarProjectSortOrder: choice(record.sidebarProjectSortOrder, "sortering av prosjekter", ["updated_at", "created_at", "manual"]),
    sidebarThreadSortOrder: choice(record.sidebarThreadSortOrder, "sortering av tråder", ["updated_at", "created_at"]),
    mergeMethod: choice(record.mergeMethod, "sammenslåingsmetode", ["merge", "squash", "rebase"]),
    ...(record.accentColor !== undefined && { accentColor: accentColor(record.accentColor) }),
    ...(record.fontFamily !== undefined && { fontFamily: literal(record.fontFamily, 128) }),
    ...(record.composerFontFamily !== undefined && { composerFontFamily: literal(record.composerFontFamily, 128) }),
    ...(record.monoFontFamily !== undefined && { monoFontFamily: literal(record.monoFontFamily, 128) }),
    ...(record.threadTitleInstructions !== undefined && { threadTitleInstructions: literal(record.threadTitleInstructions, 8_192) }),
    ...(record.branchNamingTemplate !== undefined && { branchNamingTemplate: literal(record.branchNamingTemplate, 256) }),
    ...(record.worktreeSetupScript !== undefined && { worktreeSetupScript: literal(record.worktreeSetupScript, 32_768) }),
    ...(record.idleCompactionMinutes !== undefined && { idleCompactionMinutes: wholeNumber(record.idleCompactionMinutes, "minutter før komprimering", 0, 10_080) }),
    ...(record.sidebarAutoSettleDays !== undefined && { sidebarAutoSettleDays: wholeNumber(record.sidebarAutoSettleDays, "dager før opprydding", 0, 3650) }),
    ...(record.snoozePresets !== undefined && { snoozePresets: [...new Set(array(record.snoozePresets, "utsettelser", value => wholeNumber(value, "utsettelse i minutter", 1, 525_600)))] }),
    ...(record.threadTagsCatalog !== undefined && { threadTagsCatalog: strings(record.threadTagsCatalog, "trådmerker") }),
    ...(record.disabledSkills !== undefined && { disabledSkills: strings(record.disabledSkills, "deaktiverte ferdigheter", 4_096) }),
    ...(record.keybindings !== undefined && { keybindings: settingsMap(record.keybindings, "hurtigtaster", value => literal(value, 128)) }),
    ...(record.labs !== undefined && { labs: settingsMap(record.labs, "eksperimentelle funksjoner", value => {
      if (typeof value !== "boolean") invalid("Velg om den eksperimentelle funksjonen er aktiv.");
      return value;
    }) }),
  };
}

function accentColor(value: unknown) {
  const color = literal(value, 9);
  if (color && !/^#(?:[0-9a-f]{3}|[0-9a-f]{6}|[0-9a-f]{8})$/i.test(color)) invalid("Oppgi aksentfargen som en heksadesimal fargekode.");
  return color;
}
