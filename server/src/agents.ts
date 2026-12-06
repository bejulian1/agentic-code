import { createHash } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { AGENT_CATALOG, providerExecutables, type AgentAuthMethod, type AgentCatalogEntry } from "../../shared/agents.ts";
import { REASONING_EFFORTS } from "../../shared/protocol.ts";
import type { AgentModelOption, AgentRuntimeConfig, AgentStatus, AppSettings, CustomAgentDefinition, ProviderInstanceConfig } from "../../shared/protocol.ts";
import { AcpClient, AcpFailure, modelsFromPi, modelsFromSession, sessionReasoningOptions, type AcpFailureKind } from "./acp-client.ts";
import { checkProviderIsolation, findCommands, nativeAccount, nativeProviders, runtimeEnvironment, runProbe, versionOf, type AgentCommand } from "./agents/runtime.ts";
import { AntigravityRuntime, antigravityAuthIssue, antigravityEnvironment, antigravityProfile, clearAntigravityLogin,
  compareVersions, minVersion, prepareAntigravityProfile } from "./agents/antigravity.ts";
import { AppError } from "./store-types.ts";

const catalog = new Map(AGENT_CATALOG.map(agent => [agent.id, agent]));
const demoModels: readonly AgentModelOption[] = [
  { id: "demo-fast", name: "Rask demo", description: "Rask lokal simulering" },
  { id: "demo-pro", name: "Detaljert demo", description: "Detaljert lokal simulering" },
  { id: "demo-rate-limit", name: "Demo med bruksgrense", description: "Simulerer en bruksgrense hos leverandøren" },
];

interface Probe extends Pick<AgentStatus, "installed" | "authenticated" | "ready" | "models" | "reasoningEfforts" | "version" | "error" | "accountLabel" | "driverMode"> {
  runtime?: AgentCommand;
  failure?: AcpFailureKind;
}

interface Entry {
  instance?: ProviderInstanceConfig;
  agent: AgentCatalogEntry;
  config: AgentRuntimeConfig;
  custom?: CustomAgentDefinition;
}

interface ProbeState {
  key: string;
  result?: Probe;
  pending?: Promise<void>;
}

const unprobed: Probe = { installed: false, authenticated: false, ready: false, models: [] };
const demo: Probe = { installed: true, authenticated: true, ready: true, models: [...demoModels], driverMode: "demo" };

export function canonicalAgentId(id: string): string {
  if (id === "acp:claude") return "acp:claude-code";
  if (id === "acp:gemini") return "acp:antigravity";
  return id;
}

export function checkProviderBinary(id: string, path?: string, nativeOnly = false) {
  const agent = catalog.get(canonicalAgentId(id));
  if (!path || !agent) return;
  const name = basename(path).replace(/\.(?:exe|cmd)$/i, "");
  const knownHarness = AGENT_CATALOG.some(entry => providerExecutables(entry).includes(name));
  if ((nativeOnly || knownHarness) && !providerExecutables(agent, nativeOnly).includes(name)) {
    throw new AppError(400, "invalid_provider_binary", "Binærfilen må tilhøre den valgte leverandøren.");
  }
}

export function checkInstanceArgs(baseId: string, args?: readonly string[]) {
  if (baseId === "acp:antigravity" && args?.some(arg => /^-{1,2}(?:gemini-dir|app-data-dir)(?:=|$)/.test(arg))) {
    throw new AppError(400, "invalid_input", "Profilstien styres av instansen.");
  }
}

export function isAgentId(id: string, custom?: readonly { id: string }[]): boolean {
  return catalog.has(canonicalAgentId(id)) || custom?.some(agent => agent.id === id) === true;
}

function configuredModels(models: AgentModelOption[], { hiddenModels = [], modelOrder = [] }: AgentRuntimeConfig) {
  const order = new Map(modelOrder.map((id, index) => [id, index]));
  return models.filter(model => !hiddenModels.includes(model.id))
    .sort((a, b) => (order.get(a.id) ?? Infinity) - (order.get(b.id) ?? Infinity))
    .map(model => ({ ...model }));
}

const antigravityClientOptions = {
  timeoutMs: 30_000,
  onOutput(output: string) {
    if (/https:\/\/accounts\.google\.com\/o\/oauth2\//.test(output)) throw new AcpFailure("auth");
  },
};

async function checkAdapter(entry: Entry, commands: string[], env: NodeJS.ProcessEnv, secrets: string[], signal: AbortSignal,
  antigravity?: { version: string | null; args: string[]; issue?: string },
): Promise<Probe> {
  const { agent, config, custom } = entry;
  const runtime: AgentCommand = { protocol: agent.id === "pi" ? "pi" : "acp", command: commands[0], args: [...antigravity?.args ?? agent.args ?? [], ...config.launchArgs ?? []], env,
    ...(antigravity && antigravityClientOptions) };
  const installed: Probe = { ...unprobed, installed: true, runtime, driverMode: "acp" };
  if (antigravity) {
    installed.version = antigravity.version;
    if (!antigravity.version || compareVersions(antigravity.version, minVersion) < 0) {
      return { ...installed, failure: "crash", error: `Antigravity krever versjon ${minVersion} eller nyere.` };
    }
    if (antigravity.issue) return { ...installed, failure: "auth", error: antigravity.issue };
  } else if (!custom) {
    const versionSignal = AbortSignal.any([signal, AbortSignal.timeout(3_000)]);
    for (const command of commands) {
      const version = await versionOf(command, env, versionSignal, secrets).catch(() => undefined);
      if (version === undefined) continue;
      runtime.command = command;
      installed.version = version;
      break;
    }
    signal.throwIfAborted();
    if (installed.version === undefined) return { ...installed, failure: "crash", error: agent.name + " oppga ingen versjon." };
  }

  const cwd = await mkdtemp(join(tmpdir(), "agentic-code-probe-"));
  let client: AcpClient | undefined;
  try {
    const pi = agent.id === "pi";
    client = new AcpClient({
      ...runtime, args: pi ? [...runtime.args ?? [], "--no-session"] : runtime.args, cwd,
      signal: AbortSignal.any([signal, AbortSignal.timeout(antigravity ? 35_000 : 5_000)]),
    }, pi ? "pi" : "acp");
    let models: AgentModelOption[];
    let reasoningEfforts: AgentStatus["reasoningEfforts"];
    if (pi) {
      models = modelsFromPi(await client.piCommand("get_available_models"));
      reasoningEfforts = [...REASONING_EFFORTS];
      if (!models.length) return { ...installed, failure: "auth", error: agent.authHint };
    } else {
      await client.initialize();
      const session = await client.newSession(cwd);
      models = modelsFromSession(session);
      reasoningEfforts = sessionReasoningOptions(session)?.efforts;
    }
    return { ...installed, authenticated: true, ready: true, models, reasoningEfforts, error: null };
  } catch (error) {
    signal.throwIfAborted();
    const failure = error instanceof AcpFailure ? error.kind
      : error instanceof Error && error.name === "TimeoutError" ? "timeout" : "protocol";
    return { ...installed, failure, error: failure === "auth" ? agent.authHint : agent.name + " åpnet ingen lokal agentøkt." };
  } finally {
    await client?.close();
    await rm(cwd, { force: true, recursive: true });
  }
}

async function checkNative(
  entry: Entry, native: NonNullable<AgentCommand["native"]>, command: string, env: NodeJS.ProcessEnv,
  secrets: string[], signal: AbortSignal,
): Promise<Probe> {
  const version = await versionOf(command, env, signal, secrets);
  const runtime: AgentCommand = { command, args: entry.config.launchArgs, env, native };
  const installed: Probe = { ...unprobed, installed: true, runtime, driverMode: "native-cli" };
  if (version === undefined) return { ...installed, failure: "crash", error: entry.agent.name + " oppga ingen versjon." };
  const [accountLabel, help] = await Promise.all([
    nativeAccount(native, command, env, signal),
    native === "claude" ? runProbe(command, ["--help"], env, signal).then(({ stdout }) => stdout).catch(() => "") : "",
  ]);
  const reasoningEfforts = native === "codex" ? REASONING_EFFORTS.filter(effort => effort !== "max") :
    /--effort(?:[ 	]|=)/.test(help) ? REASONING_EFFORTS.filter(effort => effort !== "xhigh" || /\bxhigh\b/.test(help)) : [];
  runtime.reasoningEfforts = reasoningEfforts;
  if (!accountLabel) return { ...installed, version, failure: "auth", error: entry.agent.authHint };
  return { ...installed, version, accountLabel, reasoningEfforts, authenticated: true, ready: true, error: null };
}

export class AgentRegistry {
  private readonly states = new Map<string, ProbeState>();
  private readonly pending = new Set<Promise<void>>();
  private readonly queue: Array<() => void> = [];
  private readonly shutdown = new AbortController();
  private probing = 0;

  private readonly getSettings: () => Partial<Pick<AppSettings, "agentConfigs" | "customAgents" | "providerInstances">>;

  readonly antigravity: AntigravityRuntime;
  private readonly antigravityKey: () => string | undefined;

  constructor(getSettings: AgentRegistry["getSettings"] = () => ({}), antigravity = new AntigravityRuntime(), key = () => undefined as string | undefined) {
    this.getSettings = getSettings;
    this.antigravity = antigravity;
    this.antigravityKey = key;
  }

  private runtimeKey({ agent, config, custom, instance }: Entry): string {
    const key = !instance && agent.id === "acp:antigravity" && this.antigravityKey();
    const digest = key ? createHash("sha256").update(key).digest("hex") : null;
    return JSON.stringify([digest, config.binaryPath, config.homePath, config.shadowHomePath, config.launchArgs,
      config.envVars, config.authMethod, config.gcpProject, config.gcpLocation,
      custom?.command, custom?.args, custom?.envVars]);
  }

  antigravityStatus(checkUpdate = true) {
    const { config } = this.requireEntry("acp:antigravity");
    return this.antigravity.status(config, runtimeEnvironment("acp:antigravity", config), checkUpdate);
  }

  installAntigravity() {
    const { config } = this.requireEntry("acp:antigravity");
    this.antigravity.install(config, runtimeEnvironment("acp:antigravity", config));
  }

  isProbing(id: string) { return Boolean(this.states.get(id)?.pending); }

  invalidate(agentId: string) { this.states.delete(canonicalAgentId(agentId)); }

  private antigravityContext(config: AgentRuntimeConfig, instance?: ProviderInstanceConfig) {
    const profile = antigravityProfile(this.antigravity.profileRoot, config);
    const key = instance ? instance.env?.ANTIGRAVITY_API_KEY || instance.env?.GEMINI_API_KEY || instance.env?.GOOGLE_API_KEY : this.antigravityKey();
    const env = antigravityEnvironment(runtimeEnvironment("acp:antigravity", config, undefined, instance), profile, config, key, Boolean(instance));
    return { profile, key, env };
  }

  async logout(agentId: string) {
    const id = canonicalAgentId(agentId);
    const { config, custom, agent, instance } = this.requireEntry(id);
    if (agent.id === "acp:antigravity") {
      const { profile, env } = this.antigravityContext(config, instance);
      if (!config.authMethod || config.authMethod === "google-account" || config.authMethod === "gemini-enterprise") {
        const runtime = await this.antigravity.locate(config, env);
        let loggedOut = false;
        let client: AcpClient | undefined;
        const cwd = await mkdtemp(join(tmpdir(), "agentic-code-logout-"));
        try {
          if (runtime.executablePath) {
            const args = await prepareAntigravityProfile(profile, config);
            client = new AcpClient({ command: runtime.executablePath, args, env, cwd,
              signal: AbortSignal.any([this.shutdown.signal, AbortSignal.timeout(15_000)]) });
            await client.initialize();
            await client.logout();
            loggedOut = true;
          }
        } catch {
          // Older runtimes can still log out by deleting the local token.
        } finally {
          await client?.close();
          await rm(cwd, { recursive: true, force: true });
        }
        if (!await clearAntigravityLogin(profile) && !loggedOut && !instance) {
          throw new AppError(409, "logout_failed", "Kunne ikke bekrefte utloggingen. Fant ingen lagret pålogging i Antigravity-profilen.");
        }
      }
    } else {
      const native = nativeProviders.get(agent.id);
      const env = runtimeEnvironment(agent.id, config, custom, instance);
      if (instance && agent.id === "pi") {
        await rm(join(env.PI_CODING_AGENT_DIR!, "auth.json"), { force: true });
        this.invalidate(id);
        return false;
      }
      const login = agent.loginCommand[0];
      const name = native || login;
      const binary = config.binaryPath && basename(config.binaryPath).replace(/\.exe$/i, "") === name ? config.binaryPath : name;
      const [path] = await findCommands(native || (instance && login) ? [binary] : [], env);
      try {
        if (!path) throw new AppError(409, "logout_unavailable", "Fant ingen utloggingskommando for agenten.");
        await runProbe(path, native === "codex" ? ["logout"] : agent.loginCommand.includes("auth") || native === "claude" ? ["auth", "logout"] : ["logout"], env, this.shutdown.signal);
      } catch (error) {
        if (instance && native) {
          const token = native === "codex" ? join(env.CODEX_HOME!, "auth.json") : join(env.CLAUDE_CONFIG_DIR!, ".credentials.json");
          await rm(token, { force: true });
        } else {
          if (error instanceof AppError) throw error;
          throw new AppError(409, "logout_failed", "Agenten kunne ikke fullføre utloggingen.");
        }
      }
    }
    this.invalidate(id);
    return agent.id === "acp:antigravity" && (config.authMethod === "gemini-api-key" || config.authMethod === "vertex-ai");
  }

  listAgents(enabledIds: readonly string[]): AgentStatus[] {
    return [...this.entries().values()].map(entry => this.status(entry, enabledIds));
  }

  async probeAgent(agentId: string, enabledIds: readonly string[], onInstalled?: (agent: AgentStatus) => void): Promise<AgentStatus> {
    const id = canonicalAgentId(agentId);
    const entry = this.requireEntry(id);
    if (id === "demo") return this.status(entry, enabledIds);
    const key = this.runtimeKey(entry);
    let state = this.states.get(id);
    if (state?.key !== key || !state.pending) {
      const current: ProbeState = { key, result: state?.key === key ? state.result : undefined };
      this.states.set(id, current);
      const { signal } = this.shutdown;
      const probe = this.schedule(async () => {
        signal.throwIfAborted();
        const { agent, config, custom, instance } = entry;
        if (agent.id === "acp:antigravity") {
          const { env, profile, key: apiKey } = this.antigravityContext(config, instance);
          const located = await this.antigravity.locate(config, env);
          if (!located.executablePath) {
            current.result = { ...unprobed, failure: "crash", error: "Fant ikke Antigravity. Installer kjøremiljøet eller oppgi en binærfil." };
          } else {
            const args = await prepareAntigravityProfile(profile, config);
            current.result = { ...unprobed, installed: true, version: located.version };
            onInstalled?.(this.status(entry, enabledIds));
            current.result = await checkAdapter(entry, [located.executablePath], env, [apiKey ?? ""], signal,
              { version: located.version, args, issue: antigravityAuthIssue(config, apiKey) });
          }
          return;
        }
        const env = runtimeEnvironment(agent.id, config, custom, instance);
        const native = nativeProviders.get(agent.id);
        const configuredName = config.binaryPath && basename(config.binaryPath).replace(/\.exe$/i, "");
        const tryAdapterFirst = !!configuredName && configuredName !== native;
        const adapterCommands = instance && native ? [] : config.binaryPath ? (tryAdapterFirst ? [config.binaryPath] : []) : [agent.command, ...agent.fallbackCommands ?? []];
        const [adapters, [official]] = await Promise.all([
          findCommands(adapterCommands, env), findCommands(native ? [config.binaryPath || native] : [], env),
        ]);
        if ((adapters.length || official) && !current.result?.installed) {
          current.result = { ...unprobed, installed: true };
          onInstalled?.(this.status(entry, enabledIds));
        }
        const secrets = Object.values({ ...custom?.envVars, ...config.envVars });
        let adapter: Probe | undefined;
        if (tryAdapterFirst && adapters.length) {
          adapter = await checkAdapter(entry, adapters, env, secrets, signal);
          if (adapter.ready || [agent.command, ...agent.fallbackCommands ?? []].includes(configuredName!)) {
            current.result = adapter;
            return;
          }
        }
        const cli = native && official ? await checkNative(entry, native, official, env, secrets, signal) : undefined;
        if (!cli?.ready && !adapter && adapters.length) adapter = await checkAdapter(entry, adapters, env, secrets, signal);
        current.result = adapter?.ready ? adapter : cli ?? adapter ?? { ...unprobed, failure: "crash", error: "Fant ikke " + agent.name + " i PATH." };
      }).finally(() => {
        current.pending = undefined;
        this.pending.delete(probe);
      });
      this.pending.add(probe);
      current.pending = probe;
      state = current;
    }
    await state.pending;
    const latest = this.requireEntry(id);
    if (this.runtimeKey(latest) !== key || this.states.get(id) !== state) return this.probeAgent(agentId, enabledIds, onInstalled);
    return this.status(latest, enabledIds);
  }

  async autoDetectAgents(enabledIds: readonly string[], onAgent?: (agent: AgentStatus) => void) {
    await Promise.all([...this.entries().keys()].map(async id => {
      try {
        const agent = await this.probeAgent(id, enabledIds, onAgent);
        onAgent?.(agent);
      } catch (error) {
        if (!(error instanceof AppError) || !["agent_not_found", "invalid_provider_binary", "invalid_profile"].includes(error.code)) throw error;
      }
    }));
    const agents = this.listAgents(enabledIds);
    return {
      agents,
      detectedIds: agents.filter(({ installed }) => installed).map(({ id }) => id),
      readyIds: agents.filter(({ ready }) => ready).map(({ id }) => id),
    };
  }

  async close(): Promise<void> {
    this.shutdown.abort();
    await Promise.allSettled(this.pending);
  }

  commandFor(agentId: string): AgentCommand | undefined {
    const entry = this.validatedEntry(canonicalAgentId(agentId));
    if (entry) return this.cached(entry)?.runtime;
  }

  failureFor(agentId: string): AcpFailureKind | undefined {
    const entry = this.entries().get(canonicalAgentId(agentId));
    if (entry) return this.cached(entry)?.failure;
  }

  async loginFor(agentId: string): Promise<AgentCommand & { method: AgentAuthMethod; antigravityAcp?: boolean; interactive?: boolean }> {
    const { agent, config, custom, instance } = this.requireEntry(canonicalAgentId(agentId));
    if (agent.id === "acp:antigravity") {
      const { profile, key, env } = this.antigravityContext(config, instance);
      const issue = antigravityAuthIssue(config, key);
      if (issue) throw new AppError(400, "auth_config_missing", issue);
      const located = await this.antigravity.locate(config, env);
      if (!located.executablePath || !located.version || compareVersions(located.version, minVersion) < 0) {
        throw new AppError(409, "login_helper_missing", `Installer Antigravity ${minVersion} eller nyere før du logger inn.`);
      }
      const args = await prepareAntigravityProfile(profile, config);
      const personal = !config.authMethod || config.authMethod === "google-account";
      const browser = personal || config.authMethod === "gemini-enterprise";
      if (browser) {
        delete env.DISPLAY;
        delete env.WAYLAND_DISPLAY;
      }
      return { command: located.executablePath, args: personal ? [...args, "--login"] : args, env,
        method: browser ? "google-code" : "cli", antigravityAcp: !personal };
    }
    const [name, ...args] = agent.loginCommand;
    if (!name) throw new AppError(400, "auth_unavailable", "Denne agenten har ingen innloggingskommando.");
    const env = runtimeEnvironment(agent.id, config, custom, instance);
    const binary = config.binaryPath && basename(config.binaryPath).replace(/\.exe$/i, "") === name ? config.binaryPath : name;
    const [command] = await findCommands([binary], env);
    if (!command) throw new AppError(409, "login_helper_missing", "Fant ikke agentens innloggingskommando.");
    const method = agent.authMethod ?? "cli";
    if (method === "google-code") env.NO_BROWSER = "true";
    return { command, args, env, method, interactive: Boolean(instance && method === "cli") };
  }

  private entries(): Map<string, Entry> {
    const { agentConfigs = {}, customAgents = [], providerInstances = [] } = this.getSettings();
    const entries = new Map(AGENT_CATALOG.map(agent => [agent.id, {
      agent, config: agentConfigs[agent.id] ?? (agent.id === "acp:claude-code" ? agentConfigs["acp:claude"] : undefined) ?? {},
    }] as const)) as Map<string, Entry>;
    for (const custom of customAgents) {
      if (isAgentId(custom.id)) continue;
      entries.set(custom.id, {
        custom, config: agentConfigs[custom.id] ?? {},
        agent: { id: custom.id, name: custom.name, command: custom.command, args: custom.args, tier: "extra",
          installCommand: "", canTerminalInstall: false, loginCommand: [], brand: "opencode", accent: "#9aa3b2",
          authHint: "Kontroller innloggingen for den lokale ACP-agenten." },
      });
    }
    for (const instance of providerInstances) {
      const agent = catalog.get(canonicalAgentId(instance.baseAgentId));
      if (!agent || agent.id === "demo") continue;
      const home = instance.shadowHomePath || instance.homePath || instance.profileDir;
      const dedicated = nativeProviders.has(agent.id) || agent.id === "pi";
      entries.set(instance.id, { agent, instance, config: {
        binaryPath: instance.binaryPath, launchArgs: instance.args, homePath: home, displayName: instance.name,
        authMethod: instance.antigravityAuthMethod, gcpProject: instance.gcpProject, gcpLocation: instance.gcpLocation,
        accentColor: instance.accentColor, usageAccess: instance.usageAccess,
        envVars: { ...instance.env, XDG_RUNTIME_DIR: join(instance.profileDir, "runtime"),
          ...(!dedicated && {
            HOME: home, USERPROFILE: home, XDG_CONFIG_HOME: join(home, ".config"),
            XDG_DATA_HOME: join(home, ".local", "share"), XDG_STATE_HOME: join(home, ".local", "state"),
            XDG_CACHE_HOME: join(home, ".cache"), APPDATA: join(home, "AppData", "Roaming"), LOCALAPPDATA: join(home, "AppData", "Local"),
          }) },
      } });
    }
    for (const id of this.states.keys()) if (!entries.has(id)) this.states.delete(id);
    return entries;
  }

  private validatedEntry(id: string) {
    const entries = this.entries();
    const entry = entries.get(id);
    if (!entry) return;
    const { agent, config, instance, custom } = entry;
    const others = [...entries].filter(([otherId]) => otherId !== id)
      .flatMap(([, other]) => [other.instance?.profileDir, other.config.homePath, other.config.shadowHomePath])
      .filter((path): path is string => !!path);
    checkProviderIsolation(agent.id, {
      ...config, binaryPath: config.binaryPath || custom?.command,
      envVars: instance ? instance.env : { ...custom?.envVars, ...config.envVars },
    }, instance?.profileDir, others);
    if (entry.instance) checkInstanceArgs(entry.agent.id, entry.config.launchArgs);
    checkProviderBinary(entry.agent.id, entry.config.binaryPath, Boolean(entry.instance));
    return entry;
  }

  private requireEntry(id: string): Entry {
    const entry = this.validatedEntry(id);
    if (!entry) throw new AppError(404, "agent_not_found", "Fant ikke agenten.");
    return entry;
  }

  private cached(entry: Entry): Probe | undefined {
    const state = this.states.get(entry.instance?.id ?? entry.agent.id);
    if (state?.key === this.runtimeKey(entry)) return state.result;
  }

  private status(entry: Entry, enabledIds: readonly string[]): AgentStatus {
    const { agent, config, custom } = entry;
    const { runtime: _runtime, failure: _failure, ...probe } = agent.id === "demo" ? demo : this.cached(entry) ?? unprobed;
    return {
      id: entry.instance?.id ?? agent.id, name: config.displayName || agent.name, tier: agent.tier,
      installCommand: agent.installCommand, canTerminalInstall: agent.canTerminalInstall,
      loginCommand: agent.id === "acp:antigravity" && config.authMethod &&
        config.authMethod !== "google-account" ? [] : [...agent.loginCommand], accent: config.accentColor || agent.accent, brand: agent.brand,
      authMethod: agent.id === "acp:antigravity" && (config.authMethod === "gemini-api-key" || config.authMethod === "vertex-ai")
        ? "cli" : agent.authMethod ?? (agent.loginCommand.length ? "cli" : undefined), description: custom?.description,
      ...probe, models: configuredModels(probe.models, config),
      enabled: enabledIds.some(id => canonicalAgentId(id) === (entry.instance?.id ?? agent.id)),
    };
  }

  private schedule(work: () => Promise<void>): Promise<void> {
    return new Promise((resolve, reject) => {
      const start = () => {
        this.probing++;
        void Promise.resolve().then(work).then(resolve, reject).finally(() => {
          this.probing--;
          this.queue.shift()?.();
        });
      };
      if (this.probing < 4) start();
      else this.queue.push(start);
    });
  }
}

const registry = new AgentRegistry();
export const listAgents = registry.listAgents.bind(registry);
export const probeAgent = registry.probeAgent.bind(registry);
export const autoDetectAgents = registry.autoDetectAgents.bind(registry);
export const defaultAgentRegistry = registry;
