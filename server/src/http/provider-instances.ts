import { randomUUID } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, realpathSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve, sep } from "node:path";
import { AGENT_CATALOG } from "../../../shared/agents.ts";
import type { ProviderInstanceConfig } from "../../../shared/protocol.ts";
import { canonicalAgentId, checkProviderBinary } from "../agents.ts";
import { nativeProviders } from "../agents/runtime.ts";
import type { AppStore } from "../db.ts";
import { AppError } from "../store-types.ts";
import { fields, invalid, runtimeConfig, string } from "./settings-patch.ts";

const allowed = new Set(["id", "baseAgentId", "name", "binaryPath", "args", "env", "profileDir", "homePath", "shadowHomePath",
  "antigravityAuthMethod", "gcpProject", "gcpLocation"]);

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
  const config = runtimeConfig({ binaryPath: merged.binaryPath, launchArgs: merged.args, envVars: merged.env,
    authMethod: merged.antigravityAuthMethod, gcpProject: merged.gcpProject, gcpLocation: merged.gcpLocation });
  if (baseAgentId === "acp:antigravity" && config.launchArgs?.some(arg => /^--(?:gemini-dir|app-data-dir)(?:=|$)/.test(arg))) {
    invalid("Profilstien styres av instansen.");
  }
  const native = nativeProviders.get(baseAgentId);
  checkProviderBinary(baseAgentId, config.binaryPath, true);
  const root = resolve(store.profilesDir);
  const profileDir = join(root, process.platform === "win32" ? id.replaceAll(":", "+") : id);
  if (merged.profileDir !== undefined && merged.profileDir !== profileDir) invalid("Profilen må ligge i instansens egen mappe.");
  const homePaths = [merged.homePath, merged.shadowHomePath].map(value => {
    if (value === undefined) return undefined;
    const path = resolve(string(value, "profilsti", 4096));
    if (path !== profileDir && !path.startsWith(profileDir + sep)) invalid("Hjemmemappen må ligge under instansprofilen.");
    return path;
  });
  const [homePath, shadowHomePath] = homePaths;
  const instance: ProviderInstanceConfig = { id, baseAgentId, name, profileDir, homePath, shadowHomePath,
    binaryPath: config.binaryPath, args: config.launchArgs, env: config.envVars, antigravityAuthMethod: config.authMethod,
    gcpProject: config.gcpProject, gcpLocation: config.gcpLocation };

  mkdirSync(root, { recursive: true, mode: 0o700 });
  if (realpathSync(root) !== root) invalid("Ugyldig profilmappe.");
  if (!old) {
    if (existsSync(profileDir)) throw new AppError(409, "profile_exists", "Profilmappen er i bruk.");
    mkdirSync(profileDir, { mode: 0o700 });
  }
  try {
    for (const dir of [profileDir, ...homePaths]) {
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
      ...(!old && { enabledAgents: [...settings.enabledAgents, id] }),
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
  const directory = item.profileDir;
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
      ...(settings.fallbackAgentId === id && { fallbackAgentId: null }),
    });
  } catch (error) {
    if (exists) renameSync(tombstone, directory);
    throw error;
  }
  if (exists) rmSync(tombstone, { recursive: true, force: true });
}
