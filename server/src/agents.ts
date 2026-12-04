import { execFile } from "node:child_process";
import { constants } from "node:fs";
import { access, mkdtemp, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, isAbsolute, join } from "node:path";
import { promisify } from "node:util";
import { AGENT_CATALOG, type AgentCatalogEntry } from "../../shared/agents.ts";
import type { AgentModelOption, AgentStatus } from "../../shared/protocol.ts";
import { AcpClient, AcpFailure, modelsFromPi, modelsFromSession, scrubbedAgentEnvironment, type AcpFailureKind } from "./acp-client.ts";
import { AppError } from "./store-types.ts";

const catalog = new Map(AGENT_CATALOG.map((agent) => [agent.id, agent]));
const runFile = promisify(execFile);
const demoModels: readonly AgentModelOption[] = [
  { id: "demo-fast", name: "Rask demo", description: "Rask lokal simulering" },
  { id: "demo-pro", name: "Detaljert demo", description: "Detaljert lokal simulering" },
  { id: "demo-rate-limit", name: "Demo med bruksgrense", description: "Simulerer en bruksgrense hos leverandøren" },
];

interface Probe {
  command?: string;
  installed: boolean;
  authenticated: boolean;
  ready: boolean;
  models: AgentModelOption[];
  version?: string | null;
  error?: string | null;
  failure?: AcpFailureKind;
}

const unprobed: Probe = { installed: false, authenticated: false, ready: false, models: [] };
const demo: Probe = { installed: true, authenticated: true, ready: true, models: [...demoModels] };

export function isAgentId(id: string): boolean {
  return catalog.has(id);
}

async function availableCommands(agent: AgentCatalogEntry): Promise<string[]> {
  const directories = (process.env.PATH ?? "").split(delimiter).filter(isAbsolute);
  const commands = [agent.command, ...agent.fallbackCommands ?? []];
  const found: string[] = [];
  for (const command of commands) {
    const names = process.platform === "win32" ? [command, command + ".exe"] : [command];
    for (const directory of directories) {
      for (const name of names) {
        const path = join(directory, name);
        try {
          await access(path, constants.X_OK);
          if ((await stat(path)).isFile()) found.push(path);
        } catch {
          // Continue through PATH, then through the catalog's fallback command names.
        }
      }
      if (found.some((path) => names.some((name) => path === join(directory, name)))) break;
    }
  }
  return found;
}

async function checkAgent(agent: AgentCatalogEntry, commands: string[], signal: AbortSignal): Promise<Probe> {
  let installed = { ...unprobed, installed: true, command: commands[0] };
  const versionSignal = AbortSignal.any([signal, AbortSignal.timeout(3_000)]);
  for (const command of commands) {
    if (versionSignal.aborted) break;
    try {
      const { stdout, stderr } = await runFile(command, ["--version"], {
        env: scrubbedAgentEnvironment(), cwd: tmpdir(), signal: versionSignal, killSignal: "SIGKILL", maxBuffer: 32 * 1024,
      });
      const version = (stdout.trim() || stderr.trim()).split(/\r?\n/, 1)[0].slice(0, 160);
      installed = { ...installed, command, version: version || null };
      break;
    } catch {
      // An installed command may be broken while an older adapter name still works.
    }
  }
  signal.throwIfAborted();
  if (installed.version === undefined) return { ...installed, failure: "crash", error: `${agent.name} oppga ingen versjon.` };

  const cwd = await mkdtemp(join(tmpdir(), "agentic-code-probe-"));
  let client: AcpClient | undefined;
  try {
    const pi = agent.id === "pi";
    client = new AcpClient({
      command: installed.command, args: pi ? [...agent.args ?? [], "--no-session"] : agent.args, cwd,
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
    return { ...installed, failure, error: failure === "auth" ? agent.authHint
      : `${agent.name} åpnet ingen lokal agentøkt.` };
  } finally {
    await client?.close();
    await rm(cwd, { force: true, recursive: true });
  }
}

export class AgentRegistry {
  private readonly cache = new Map<string, Probe>();
  private readonly pending = new Map<string, Promise<Probe>>();
  private readonly queue: Array<() => void> = [];
  private readonly shutdown = new AbortController();
  private probing = 0;

  listAgents(enabledIds: readonly string[]): AgentStatus[] {
    return AGENT_CATALOG.map((agent) => this.status(agent, enabledIds));
  }

  async probeAgent(agentId: string, enabledIds: readonly string[], onInstalled?: (agent: AgentStatus) => void): Promise<AgentStatus> {
    const agent = catalog.get(agentId);
    if (!agent) throw new AppError(404, "agent_not_found", "Fant ikke agenten.");
    if (agentId !== "demo") {
      let probe = this.pending.get(agentId);
      if (!probe) {
        const { signal } = this.shutdown;
        probe = (async () => {
          try {
            const commands = await availableCommands(agent);
            signal.throwIfAborted();
            if (commands.length && !this.cache.get(agentId)?.installed) {
              this.cache.set(agentId, { ...unprobed, installed: true, command: commands[0] });
              onInstalled?.(this.status(agent, enabledIds));
            }
            const result: Probe = commands.length
              ? await this.schedule(() => {
                signal.throwIfAborted();
                return checkAgent(agent, commands, signal);
              })
              : { ...unprobed, failure: "crash", error: `Fant ikke ${agent.name} i PATH.` };
            this.cache.set(agentId, result);
            return result;
          } finally {
            this.pending.delete(agentId);
          }
        })();
        this.pending.set(agentId, probe);
      }
      await probe;
    }
    return this.status(agent, enabledIds);
  }

  async autoDetectAgents(enabledIds: readonly string[], onAgent?: (agent: AgentStatus) => void) {
    const agents = await Promise.all(AGENT_CATALOG.map(async ({ id }) => {
      const agent = await this.probeAgent(id, enabledIds, onAgent);
      onAgent?.(agent);
      return agent;
    }));
    return {
      agents,
      detectedIds: agents.filter(({ installed }) => installed).map(({ id }) => id),
      readyIds: agents.filter(({ ready }) => ready).map(({ id }) => id),
    };
  }

  async close(): Promise<void> {
    this.shutdown.abort();
    await Promise.allSettled(this.pending.values());
  }

  commandFor(agentId: string): { command: string; args?: readonly string[] } | undefined {
    const agent = catalog.get(agentId);
    const command = this.cache.get(agentId)?.command;
    if (!agent || !command) return;
    return { command, args: agent.args };
  }

  failureFor(agentId: string): AcpFailureKind | undefined { return this.cache.get(agentId)?.failure; }

  private status(agent: AgentCatalogEntry, enabledIds: readonly string[]): AgentStatus {
    const { command: _command, failure: _failure, ...probe } = agent.id === "demo" ? demo : this.cache.get(agent.id) ?? unprobed;
    return {
      id: agent.id, name: agent.name, tier: agent.tier,
      installCommand: agent.installCommand, canTerminalInstall: agent.canTerminalInstall,
      loginCommand: [...agent.loginCommand], accent: agent.accent, brand: agent.brand,
      ...probe, models: probe.models.map((model) => ({ ...model })),
      enabled: enabledIds.includes(agent.id),
    };
  }

  private schedule(work: () => Promise<Probe>): Promise<Probe> {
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
