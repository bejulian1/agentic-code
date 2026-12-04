import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AGENT_CATALOG, type AgentAuthMethod, type AgentCatalogEntry } from "../../shared/agents.ts";
import type { AgentModelOption, AgentRuntimeConfig, AgentStatus, AppSettings, CustomAgentDefinition } from "../../shared/protocol.ts";
import { AcpClient, AcpFailure, modelsFromPi, modelsFromSession, type AcpFailureKind } from "./acp-client.ts";
import { findCommands, nativeAccount, nativeProviders, runtimeEnvironment, versionOf, type AgentCommand } from "./agents/runtime.ts";
import { AppError } from "./store-types.ts";

const catalog = new Map(AGENT_CATALOG.map(agent => [agent.id, agent]));
const demoModels: readonly AgentModelOption[] = [
  { id: "demo-fast", name: "Rask demo", description: "Rask lokal simulering" },
  { id: "demo-pro", name: "Detaljert demo", description: "Detaljert lokal simulering" },
  { id: "demo-rate-limit", name: "Demo med bruksgrense", description: "Simulerer en bruksgrense hos leverandøren" },
];

interface Probe extends Pick<AgentStatus, "installed" | "authenticated" | "ready" | "models" | "version" | "error" | "accountLabel" | "driverMode"> {
  runtime?: AgentCommand;
  failure?: AcpFailureKind;
}

interface Entry {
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
  return id === "acp:claude" ? "acp:claude-code" : id;
}

export function isAgentId(id: string, custom?: readonly CustomAgentDefinition[]): boolean {
  return catalog.has(canonicalAgentId(id)) || custom?.some(agent => agent.id === id) === true;
}

function runtimeKey({ config, custom }: Entry): string {
  return JSON.stringify([config.binaryPath, config.homePath, config.shadowHomePath, config.launchArgs, config.envVars,
    custom?.command, custom?.args, custom?.envVars]);
}

function configuredModels(models: AgentModelOption[], { hiddenModels = [], modelOrder = [] }: AgentRuntimeConfig) {
  const order = new Map(modelOrder.map((id, index) => [id, index]));
  return models.filter(model => !hiddenModels.includes(model.id))
    .sort((a, b) => (order.get(a.id) ?? Infinity) - (order.get(b.id) ?? Infinity))
    .map(model => ({ ...model }));
}

async function checkAdapter(entry: Entry, commands: string[], env: NodeJS.ProcessEnv, secrets: string[], signal: AbortSignal): Promise<Probe> {
  const { agent, config, custom } = entry;
  const runtime: AgentCommand = { command: commands[0], args: [...agent.args ?? [], ...config.launchArgs ?? []], env };
  const installed: Probe = { ...unprobed, installed: true, runtime, driverMode: "acp" };
  if (!custom) {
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
      signal: AbortSignal.any([signal, AbortSignal.timeout(5_000)]),
    }, pi ? "pi" : "acp");
    let models: AgentModelOption[];
    if (pi) {
      models = modelsFromPi(await client.piCommand("get_available_models"));
      if (!models.length) return { ...installed, failure: "auth", error: agent.authHint };
    } else {
      await client.initialize();
      models = modelsFromSession(await client.newSession(cwd));
    }
    return { ...installed, authenticated: true, ready: true, models, error: null };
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
  const accountLabel = await nativeAccount(native, command, env, signal);
  if (!accountLabel) return { ...installed, version, failure: "auth", error: entry.agent.authHint };
  return { ...installed, version, accountLabel, authenticated: true, ready: true, error: null };
}

export class AgentRegistry {
  private readonly states = new Map<string, ProbeState>();
  private readonly pending = new Set<Promise<void>>();
  private readonly queue: Array<() => void> = [];
  private readonly shutdown = new AbortController();
  private probing = 0;

  private readonly getSettings: () => Pick<AppSettings, "agentConfigs" | "customAgents">;

  constructor(getSettings: AgentRegistry["getSettings"] = () => ({})) {
    this.getSettings = getSettings;
  }

  listAgents(enabledIds: readonly string[]): AgentStatus[] {
    return [...this.entries().values()].map(entry => this.status(entry, enabledIds));
  }

  async probeAgent(agentId: string, enabledIds: readonly string[], onInstalled?: (agent: AgentStatus) => void): Promise<AgentStatus> {
    const id = canonicalAgentId(agentId);
    const entry = this.requireEntry(id);
    if (id === "demo") return this.status(entry, enabledIds);
    const key = runtimeKey(entry);
    let state = this.states.get(id);
    if (state?.key !== key || !state.pending) {
      const current: ProbeState = { key, result: state?.key === key ? state.result : undefined };
      this.states.set(id, current);
      const { signal } = this.shutdown;
      const probe = this.schedule(async () => {
        signal.throwIfAborted();
        const { agent, config, custom } = entry;
        const env = runtimeEnvironment(id, config, custom);
        const native = nativeProviders.get(id);
        const adapterCommands = config.binaryPath && !native ? [config.binaryPath] : [agent.command, ...agent.fallbackCommands ?? []];
        const [adapters, [official]] = await Promise.all([
          findCommands(adapterCommands, env), findCommands(native ? [config.binaryPath || native] : [], env),
        ]);
        if ((adapters.length || official) && !current.result?.installed) {
          current.result = { ...unprobed, installed: true };
          onInstalled?.(this.status(entry, enabledIds));
        }
        const secrets = Object.values({ ...custom?.envVars, ...config.envVars });
        const [adapter, cli] = await Promise.all([
          adapters.length ? checkAdapter(entry, adapters, env, secrets, signal) : undefined,
          native && official ? checkNative(entry, native, official, env, secrets, signal) : undefined,
        ]);
        current.result = adapter?.ready ? { ...adapter, version: cli?.version ?? adapter.version, accountLabel: cli?.accountLabel }
          : cli?.ready ? cli : adapter ?? cli ?? { ...unprobed, failure: "crash", error: "Fant ikke " + agent.name + " i PATH." };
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
    if (runtimeKey(latest) !== key) return this.probeAgent(agentId, enabledIds, onInstalled);
    return this.status(latest, enabledIds);
  }

  async autoDetectAgents(enabledIds: readonly string[], onAgent?: (agent: AgentStatus) => void) {
    await Promise.all([...this.entries().keys()].map(async id => {
      try {
        const agent = await this.probeAgent(id, enabledIds, onAgent);
        onAgent?.(agent);
      } catch (error) {
        if (!(error instanceof AppError) || error.code !== "agent_not_found") throw error;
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
    const entry = this.entries().get(canonicalAgentId(agentId));
    if (entry) return this.cached(entry)?.runtime;
  }

  failureFor(agentId: string): AcpFailureKind | undefined {
    const entry = this.entries().get(canonicalAgentId(agentId));
    if (entry) return this.cached(entry)?.failure;
  }

  async loginFor(agentId: string): Promise<AgentCommand & { method: AgentAuthMethod }> {
    const { agent, config, custom } = this.requireEntry(canonicalAgentId(agentId));
    const [name, ...args] = agent.loginCommand;
    if (!name) throw new AppError(400, "auth_unavailable", "Denne agenten har ingen innloggingskommando.");
    const env = runtimeEnvironment(agent.id, config, custom);
    const [command] = await findCommands([config.binaryPath || name], env);
    if (!command) throw new AppError(409, "login_helper_missing", "Fant ikke agentens innloggingskommando.");
    const method = agent.authMethod ?? "cli";
    if (method === "google-code") env.NO_BROWSER = "true";
    return { command, args, env, method };
  }

  private entries(): Map<string, Entry> {
    const { agentConfigs = {}, customAgents = [] } = this.getSettings();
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
    for (const id of this.states.keys()) if (!entries.has(id)) this.states.delete(id);
    return entries;
  }

  private requireEntry(id: string): Entry {
    const entry = this.entries().get(id);
    if (!entry) throw new AppError(404, "agent_not_found", "Fant ikke agenten.");
    return entry;
  }

  private cached(entry: Entry): Probe | undefined {
    const state = this.states.get(entry.agent.id);
    if (state?.key === runtimeKey(entry)) return state.result;
  }

  private status(entry: Entry, enabledIds: readonly string[]): AgentStatus {
    const { agent, config, custom } = entry;
    const { runtime: _runtime, failure: _failure, ...probe } = agent.id === "demo" ? demo : this.cached(entry) ?? unprobed;
    return {
      id: agent.id, name: config.displayName || agent.name, tier: agent.tier,
      installCommand: agent.installCommand, canTerminalInstall: agent.canTerminalInstall,
      loginCommand: [...agent.loginCommand], accent: agent.accent, brand: agent.brand,
      authMethod: agent.authMethod ?? (agent.loginCommand.length ? "cli" : undefined), description: custom?.description,
      ...probe, models: configuredModels(probe.models, config),
      enabled: enabledIds.some(id => canonicalAgentId(id) === agent.id),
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
