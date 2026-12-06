import { randomUUID } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readdirSync, realpathSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve, sep } from "node:path";
import { AGENT_CATALOG } from "../../../shared/agents.ts";
import type { ProviderInstanceConfig } from "../../../shared/protocol.ts";
import { canonicalAgentId, checkInstanceArgs, checkProviderBinary } from "../agents.ts";
import { checkProviderIsolation, nativeProviders } from "../agents/runtime.ts";
import type { AppStore } from "../db.ts";
import { AppError } from "../store-types.ts";
import { fields, invalid, runtimeConfig, string } from "./settings-patch.ts";

const allowed = new Set(["id", "baseAgentId", "name", "binaryPath", "args", "env", "envPatch", "profileDir", "homePath", "shadowHomePath",
  "enabled", "usageAccess", "accentColor", "antigravityApiKey", "antigravityAuthMethod", "gcpProject", "gcpLocation"]);

function instanceDirectory(store: AppStore, id: string) {
  if (!/^inst:[a-z0-9-]+:[a-z0-9_-]+$/.test(id)) invalid("Ugyldig instans-ID.");
  mkdirSync(store.profilesDir, { recursive: true, mode: 0o700 });
  const root = realpathSync(store.profilesDir);
  return join(root, process.platform === "win32" ? id.replaceAll(":", "+") : id);
}

function removeTombstone(path: string) {
  try {
    rmSync(path, { recursive: true, force: true });
    return true;
  } catch (error) {
    console.warn("Kunne ikke fjerne profilmappe", path, error);
    return false;
  }
}

export function sweepTombstones(store: AppStore) {
  const removed: string[] = [];
  const kept: string[] = [];
  if (existsSync(store.profilesDir)) {
    for (const entry of readdirSync(store.profilesDir, { withFileTypes: true })) {
      if (!entry.name.startsWith(".removed-") || !entry.isDirectory()) continue;
      (removeTombstone(join(store.profilesDir, entry.name)) ? removed : kept).push(entry.name);
    }
  }
  return { removed, kept };
}

export function saveInstance(store: AppStore, body: unknown, instanceId?: string) {
  const input = fields(body, allowed);
  const settings = store.getSettings();
  const instances = settings.providerInstances ?? [];
  const old = instances.find(item => item.id === instanceId);
  if (instanceId && !old) throw new AppError(404, "instance_not_found", "Fant ikke leverandørinstansen.");
  const merged = { ...old, ...input };
  const baseAgentId = canonicalAgentId(string(merged.baseAgentId, "leverandør"));
  const agent = AGENT_CATALOG.find(item => item.id === baseAgentId && item.id !== "demo");
  if (!agent || (old && old.baseAgentId !== baseAgentId)) invalid("Velg en innebygd leverandør.");
  const id = string(merged.id ?? `inst:${agent.brand}:${randomUUID()}`, "instans-ID", 100);
  if (!/^inst:[a-z0-9-]+:[a-z0-9_-]+$/.test(id) || (instanceId && instanceId !== id)) invalid("Ugyldig instans-ID.");
  if (![agent.brand, baseAgentId.replace(/^acp:/, "")].includes(id.split(":")[1])) invalid("Instans-ID-en må tilhøre den valgte leverandøren.");
  if (!old && (instances.some(item => item.id === id) || settings.customAgents?.some(item => item.id === id))) {
    throw new AppError(409, "instance_exists", "Instans-ID-en er i bruk.");
  }
  const name = string(merged.name, "navn").trim();
  if (input.envPatch !== undefined) {
    if (!old || input.env !== undefined) invalid("Ugyldig oppdatering av miljøvariabler.");
    const env = { ...store.getRuntimeSettings().providerInstances.find(item => item.id === id)?.env };
    for (const [key, value] of Object.entries(fields(input.envPatch))) {
      if (!/^[a-z_][a-z0-9_]{0,127}$/i.test(key) || Object.hasOwn(Object.prototype, key)) invalid("Ugyldig miljøvariabel.");
      if (value === null) delete env[key];
      else if (typeof value === "string") env[key] = value;
      else invalid("Ugyldig miljøverdi.");
    }
    merged.env = env;
  }
  const config = runtimeConfig({ usageAccess: merged.usageAccess, accentColor: merged.accentColor, binaryPath: merged.binaryPath === "" || merged.binaryPath === null ? undefined : merged.binaryPath, launchArgs: merged.args, envVars: merged.env,
    authMethod: merged.antigravityAuthMethod, gcpProject: merged.gcpProject, gcpLocation: merged.gcpLocation });
  checkInstanceArgs(baseAgentId, config.launchArgs);
  const native = nativeProviders.get(baseAgentId);
  checkProviderBinary(baseAgentId, config.binaryPath, true);
  if (input.enabled !== undefined && typeof input.enabled !== "boolean") invalid("Ugyldig aktiveringsvalg.");
  if (input.antigravityApiKey !== undefined && baseAgentId !== "acp:antigravity") invalid("Velg Antigravity.");
  const apiKey = input.antigravityApiKey == null || input.antigravityApiKey === "" ? null : string(input.antigravityApiKey, "API-nøkkel", 32768);
  const profileDir = instanceDirectory(store, id);
  if (input.profileDir !== undefined && input.profileDir !== profileDir) invalid("Profilen må ligge i instansens egen mappe.");
  const homePaths = [merged.homePath, merged.shadowHomePath].map(value => {
    if (value === undefined) return undefined;
    const path = resolve(string(value, "profilsti", 4096));
    if (path !== profileDir && !path.startsWith(profileDir + sep)) invalid("Hjemmemappen må ligge under instansprofilen.");
    return path;
  });
  const [homePath, shadowHomePath] = homePaths;
  checkProviderIsolation(baseAgentId, { ...config, homePath: homePath ?? profileDir, shadowHomePath }, profileDir, instances.filter(item => item.id !== id).map(item => item.profileDir));
  const instance: ProviderInstanceConfig = { id, baseAgentId, name, profileDir, homePath, shadowHomePath,
    usageAccess: config.usageAccess, accentColor: config.accentColor,
    binaryPath: config.binaryPath, args: config.launchArgs, env: config.envVars, antigravityAuthMethod: config.authMethod,
    gcpProject: config.gcpProject, gcpLocation: config.gcpLocation };

  if (input.antigravityApiKey !== undefined || (old && instance.env !== undefined)) {
    const stored = store.getRuntimeSettings().providerInstances.find(item => item.id === id)?.env;
    instance.env = { ...(instance.env ?? stored) };
    const key = input.antigravityApiKey === undefined ? stored?.ANTIGRAVITY_API_KEY : apiKey;
    if (key) instance.env.ANTIGRAVITY_API_KEY = key;
    else if (input.antigravityApiKey !== undefined) delete instance.env.ANTIGRAVITY_API_KEY;
  }
  if (!old) {
    if (existsSync(profileDir)) throw new AppError(409, "profile_exists", "Profilmappen er i bruk.");
    mkdirSync(profileDir, { mode: 0o700 });
  }
  try {
    for (const dir of [profileDir, join(profileDir, "runtime"), ...homePaths]) {
      if (!dir) continue;
      let current = profileDir;
      for (const part of ["", ...dir.slice(profileDir.length).split(sep).filter(Boolean)]) {
        current = join(current, part);
        if (!existsSync(current)) mkdirSync(current, { mode: 0o700 });
        if (realpathSync(current) !== current) invalid("Profilmappen inneholder en symbolsk lenke.");
      }
      chmodSync(dir, 0o700);
    }
    if (native === "codex") {
      const path = join(shadowHomePath || homePath || profileDir, "config.toml");
      if (!existsSync(path)) writeFileSync(path, 'cli_auth_credentials_store = "file"\n', { mode: 0o600, flag: "wx" });
    }
    const updated = store.patchSettings({
      providerInstances: [...instances.filter(item => item.id !== id), instance],
      ...((input.enabled !== undefined || !old) && {
        enabledAgents: [...settings.enabledAgents.filter(agent => agent !== id), ...(input.enabled === false ? [] : [id])],
        autoEnabledAgents: [...new Set([...settings.autoEnabledAgents, id])],
      }),
    });
    return updated.providerInstances!.find(item => item.id === id)!;
  } catch (error) {
    if (!old) rmSync(profileDir, { recursive: true, force: true });
    throw error;
  }
}

export function deleteInstance(store: AppStore, id: string) {
  const settings = store.getSettings();
  const instances = settings.providerInstances ?? [];
  const item = instances.find(instance => instance.id === id);
  if (!item) throw new AppError(404, "instance_not_found", "Fant ikke leverandørinstansen.");
  if (store.listThreads().some(thread => thread.queuedTurns?.some(turn => (turn.agentId || thread.agentId) === id))) {
    throw new AppError(409, "instance_busy", "Instansen har meldinger i kø.");
  }
  const directory = instanceDirectory(store, id);
  const tombstone = join(store.profilesDir, ".removed-" + randomUUID());
  const exists = existsSync(directory);
  if (exists) renameSync(directory, tombstone);
  try {
    store.patchSettings({
      providerInstances: instances.filter(instance => instance.id !== id),
      enabledAgents: settings.enabledAgents.filter(agent => agent !== id),
      autoEnabledAgents: settings.autoEnabledAgents.filter(agent => agent !== id),
      favoriteModels: settings.favoriteModels.filter(model => !model.startsWith(id + "/")),
      ...(settings.defaultAgentId === id && { defaultAgentId: "demo" }),
      ...(settings.fallbackAgentId === id && { fallbackAgentId: null, fallbackModelId: null }),
      ...(settings.textGenerationAgentId === id && { textGenerationAgentId: null, textGenerationModelId: null }),
    });
  } catch (error) {
    if (exists) renameSync(tombstone, directory);
    throw error;
  }
  if (exists) removeTombstone(tombstone);
}

export function resetInstanceProfile(store: AppStore, id: string) {
  const directory = instanceDirectory(store, id);
  const tombstone = join(store.profilesDir, ".removed-" + randomUUID());
  const exists = existsSync(directory);
  if (exists) renameSync(directory, tombstone);
  try {
    saveInstance(store, {}, id);
  } catch (error) {
    if (exists) {
      rmSync(directory, { recursive: true, force: true });
      renameSync(tombstone, directory);
    }
    throw error;
  }
  if (exists) removeTombstone(tombstone);
}
