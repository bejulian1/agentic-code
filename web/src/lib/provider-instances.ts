/**
 * Translates between the Providers V2 UI (wizard drafts keyed by a short instance ID such as `codex_2`) and the
 * PR #4 wire contract for `/api/agents/instances` (`inst:<brand>:<slug>` IDs, server-managed profile directories).
 * Pure and type-only on its imports so Node can load it in tests.
 */
import { AGENT_CATALOG } from "../../../shared/agents.ts";
import type {
  AgentRuntimeConfig, AgentStatus, CreateProviderInstance, ProviderInstanceConfig as WireInstance, UpdateProviderInstance,
} from "../../../shared/protocol.ts";
import type { CustomAgent, SettingsPatch } from "./settings-compat.ts";
import type { ProviderInstanceDraft, ProviderKind } from "../components/settings/AddProviderWizardV2.tsx";
import type { ProviderInstanceMeta, ProviderInstancePatch } from "../components/settings/ProvidersSettingsV2.tsx";

export const INSTANCE_ID_PREFIX = "inst:";
const WIRE_ID = /^inst:[a-z0-9-]+:[a-z0-9_-]+$/;

export function isInstanceId(id: string) {
  return WIRE_ID.test(id);
}

/** The wire ID the server accepts for a draft: `inst:<brand>:<short id>`, lower case. */
export function instanceWireId(brand: string, shortId: string) {
  const slug = shortId.trim().toLowerCase().replace(/[^a-z0-9_-]+/g, "_").replace(/^_+|_+$/g, "") || "instance";
  return `${INSTANCE_ID_PREFIX}${brand.toLowerCase()}:${slug.slice(0, 64)}`;
}

/** The short instance ID shown in the UI for a wire ID. */
export function shortInstanceId(wireId: string) {
  return isInstanceId(wireId) ? wireId.slice(wireId.lastIndexOf(":") + 1) : wireId;
}

function inside(path: string | undefined, root: string) {
  if (!path?.trim() || !root) return false;
  const value = path.trim();
  return value === root || value.startsWith(root.endsWith("/") ? root : `${root}/`);
}

/**
 * Body for `POST /api/agents/instances`. The server owns the private profile directory, so the wizard's suggested
 * credential paths (for example `~/.codex-t3/codex_2`) are left out and the server isolates the login itself.
 */
export function draftToCreateInstance(draft: ProviderInstanceDraft, brand: string): CreateProviderInstance {
  if (!draft.driverAgentId) throw new Error("Velg en innebygd leverandør.");
  const config = draft.config;
  const antigravity = draft.kind === "antigravity";
  return {
    id: instanceWireId(brand, draft.instanceId),
    baseAgentId: draft.driverAgentId,
    name: draft.label.trim() || draft.instanceId,
    enabled: draft.enabled,
    usageAccess: draft.usageAccess,
    ...(draft.accentColor && { accentColor: draft.accentColor }),
    ...(config.binaryPath?.trim() && !(antigravity && config.managedRuntime) && { binaryPath: config.binaryPath.trim() }),
    ...(config.launchArgs?.length && { args: [...config.launchArgs] }),
    ...(config.envVars && Object.keys(config.envVars).length && { env: { ...config.envVars } }),
    ...(antigravity && config.antigravityApiKey && { antigravityApiKey: config.antigravityApiKey }),
    ...(antigravity && config.authMethod && { antigravityAuthMethod: config.authMethod }),
    ...(antigravity && config.gcpProject?.trim() && { gcpProject: config.gcpProject.trim() }),
    ...(antigravity && config.gcpLocation?.trim() && { gcpLocation: config.gcpLocation.trim() }),
  };
}

/** Body for `PATCH /api/agents/instances/:id`. Paths outside the instance profile are dropped; the server refuses them. */
export function patchToUpdateInstance(patch: ProviderInstancePatch, current?: Pick<WireInstance, "profileDir">): UpdateProviderInstance {
  const config = patch.config;
  const profile = current?.profileDir ?? "";
  const update: UpdateProviderInstance = {
    ...(patch.label !== undefined && { name: patch.label.trim() }),
    ...(patch.accentColor !== undefined && { accentColor: patch.accentColor }),
    ...(patch.enabled !== undefined && { enabled: patch.enabled }),
    ...(patch.usageAccess !== undefined && { usageAccess: patch.usageAccess }),
  };
  if (config) {
    // Public settings never carry an instance's env (the server keeps it as secrets), so env is only sent when the
    // user edited it; sending it otherwise would replace the stored credentials.
    Object.assign(update, {
      ...(config.binaryPath !== undefined && { binaryPath: config.binaryPath.trim() }),
      ...(config.launchArgs !== undefined && { args: config.launchArgs }),
      ...(config.antigravityApiKey !== undefined && { antigravityApiKey: config.antigravityApiKey }),
      ...(config.envPatch && { envPatch: config.envPatch }),
      ...(config.envVars !== undefined && { env: config.envVars }),
      ...(config.authMethod && { antigravityAuthMethod: config.authMethod }),
      ...(config.gcpProject !== undefined && { gcpProject: config.gcpProject.trim() }),
      ...(config.gcpLocation !== undefined && { gcpLocation: config.gcpLocation.trim() }),
      ...(inside(config.homePath, profile) && { homePath: config.homePath!.trim() }),
      ...(inside(config.shadowHomePath, profile) && { shadowHomePath: config.shadowHomePath!.trim() }),
    });
  }
  return update;
}

/** An instance from `settings.providerInstances` as the Providers V2 page lists it. */
export function wireInstanceToDraft(
  instance: WireInstance, enabledAgents: readonly string[], kindFor: (agentId: string) => ProviderKind | null,
): ProviderInstanceDraft {
  const kind = kindFor(instance.baseAgentId) ?? "acp-local";
  const antigravity = kind === "antigravity";
  // The private profile is the isolation root; codex keeps CODEX_HOME there and the others their home directory.
  const homePath = instance.homePath ?? (kind === "codex" ? undefined : instance.profileDir);
  const shadowHomePath = instance.shadowHomePath ?? (kind === "codex" || antigravity ? instance.profileDir : undefined);
  return {
    instanceId: instance.id,
    kind,
    driverAgentId: instance.baseAgentId,
    label: instance.name,
    ...(instance.accentColor && { accentColor: instance.accentColor }),
    enabled: enabledAgents.includes(instance.id),
    usageAccess: instance.usageAccess ?? false,
    config: {
      profileDir: instance.profileDir,
      ...(instance.binaryPath && { binaryPath: instance.binaryPath }),
      ...(homePath && { homePath }),
      ...(shadowHomePath && { shadowHomePath }),
      ...(instance.args?.length && { launchArgs: instance.args }),
      ...(antigravity && {
        authMethod: instance.antigravityAuthMethod ?? "google-account",
        managedRuntime: !instance.binaryPath,
        ...(instance.gcpProject && { gcpProject: instance.gcpProject }),
        ...(instance.gcpLocation && { gcpLocation: instance.gcpLocation }),
      }),
    },
    isolation: { harness: "official", credentials: "instance", sharedWith: null },
  };
}

const MASKED = "••••••••";

export function maskedInstanceEnv(id: string, metadata: object | undefined, antigravity: boolean) {
  const prefix = `env.instance.${id}.`;
  return Object.fromEntries(Object.keys(metadata ?? {}).filter(key => key.startsWith(prefix))
    .map(key => key.slice(prefix.length)).filter(key => !antigravity || key !== "ANTIGRAVITY_API_KEY").map(key => [key, MASKED]));
}

export function instanceEnvChanges(original: Record<string, string>, edited: Record<string, string>): Record<string, string | null> {
  for (const [key, value] of Object.entries(edited)) {
    if (!Object.hasOwn(original, key) && value === MASKED) throw new Error("Oppgi verdien for den nye miljøvariabelen.");
  }
  return Object.fromEntries([...new Set([...Object.keys(original), ...Object.keys(edited)])]
    .filter(key => original[key] !== edited[key]).map(key => [key, edited[key] ?? null]));
}

/** Accent colour and usage access for built-in providers, which PR #4 keeps in `agentConfigs`. */
export function builtinProviderMeta(
  agents: readonly Pick<AgentStatus, "id">[], agentConfigs: Readonly<Record<string, AgentRuntimeConfig>> | undefined,
): Record<string, ProviderInstanceMeta> {
  const meta: Record<string, ProviderInstanceMeta> = {};
  for (const { id } of agents) {
    const config = agentConfigs?.[id];
    if (!config) continue;
    meta[id] = {
      ...(config.accentColor && { accentColor: config.accentColor }),
      ...(config.usageAccess !== undefined && { usageAccess: config.usageAccess }),
    };
  }
  return meta;
}

export interface CreateProviderDeps {
  settings: { customAgents?: readonly CustomAgent[]; enabledAgents: readonly string[] };
  /** Resolves false (or throws) when the settings were not saved. */
  saveSettings: (patch: SettingsPatch) => Promise<unknown>;
  createInstance?: (input: CreateProviderInstance) => Promise<WireInstance>;
}

/**
 * Creates what the Add provider wizard describes: a built-in provider instance through `/api/agents/instances`, or a
 * local / registry ACP command as a custom agent in settings. Returns the ID the new provider row uses.
 */
export async function createProviderFromDraft(draft: ProviderInstanceDraft, deps: CreateProviderDeps): Promise<{ id: string }> {
  if (!draft.driverAgentId) {
    const created: CustomAgent = {
      id: draft.instanceId, name: draft.label, command: draft.command?.command ?? "",
      ...(draft.command?.args.length && { args: draft.command.args }),
      ...(draft.config.envVars && Object.keys(draft.config.envVars).length && { envVars: draft.config.envVars }),
    };
    const ok = await deps.saveSettings({
      customAgents: [...deps.settings.customAgents ?? [], created],
      enabledAgents: [...new Set([...deps.settings.enabledAgents, created.id])],
    });
    if (ok === false) throw new Error("Leverandøren ble ikke lagret.");
    return { id: created.id };
  }
  if (!deps.createInstance) throw new Error("Serveren støtter ikke flere instanser ennå. Oppdater Agentic Code-serveren.");
  const brand = AGENT_CATALOG.find(({ id }) => id === draft.driverAgentId)?.brand ?? draft.kind;
  const instance = await deps.createInstance(draftToCreateInstance(draft, brand));
  return { id: instance.id };
}
