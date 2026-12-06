import { execFile } from "node:child_process";
import { constants, chmodSync, mkdirSync, realpathSync } from "node:fs";
import { access, open, stat } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { delimiter, isAbsolute, join } from "node:path";
import { promisify } from "node:util";
import type { AgentRuntimeConfig, CustomAgentDefinition, ReasoningEffort } from "../../../shared/protocol.ts";
import { scrubbedAgentEnvironment } from "../acp-client.ts";
import { asRecord } from "../store-types.ts";

const exec = promisify(execFile);
export const nativeProviders = new Map<string, NonNullable<AgentCommand["native"]>>([["acp:codex", "codex"], ["acp:claude-code", "claude"]]);

export interface AgentCommand {
  command: string;
  args?: readonly string[];
  env?: NodeJS.ProcessEnv;
  timeoutMs?: number;
  onOutput?: (line: string) => void;
  protocol?: "acp" | "pi";
  native?: "codex" | "claude";
  reasoningEfforts?: ReasoningEffort[];
}

export function expandHome(path: string, home: string): string {
  if (path === "~") return home;
  return path.startsWith("~/") ? join(home, path.slice(2)) : path;
}

export function runtimeEnvironment(id: string, config: AgentRuntimeConfig, custom?: CustomAgentDefinition, isolated = false): NodeJS.ProcessEnv {
  const env = { ...scrubbedAgentEnvironment(), ...custom?.envVars, ...config.envVars };
  const home = env.HOME || env.USERPROFILE || homedir();
  if (isolated) {
    if (nativeProviders.has(id) || id === "pi") {
      env.HOME = process.env.HOME || homedir();
      env.USERPROFILE = process.env.USERPROFILE;
    }
    delete env.DBUS_SESSION_BUS_ADDRESS;
    const runtime = env.XDG_RUNTIME_DIR!;
    mkdirSync(runtime, { recursive: true, mode: 0o700 });
    if (realpathSync(runtime) !== runtime) throw new Error("Ugyldig isolert kjøremappe.");
    chmodSync(runtime, 0o700);
  }
  const configuredHome = config.shadowHomePath || config.homePath;
  if (id === "acp:codex") {
    env.CODEX_HOME = expandHome(configuredHome || env.CODEX_HOME || join(home, ".codex"), home);
  } else if (id === "acp:claude-code") {
    if (configuredHome) env.CLAUDE_CONFIG_DIR = expandHome(configuredHome, home);
    if (!isolated) env.ANTHROPIC_API_KEY ??= process.env.ANTHROPIC_API_KEY;
  } else if (id === "pi") {
    env.PI_CODING_AGENT_DIR = expandHome(configuredHome || env.PI_CODING_AGENT_DIR || join(home, ".pi", "agent"), home);
  }
  return env;
}

export async function findCommands(commands: readonly string[], env: NodeJS.ProcessEnv): Promise<string[]> {
  const home = env.HOME || env.USERPROFILE || homedir();
  const directories = (env.PATH ?? "").split(delimiter).filter(isAbsolute);
  const found = await Promise.all(commands.map(async name => {
    const expanded = expandHome(name, home);
    const names = process.platform === "win32" && !expanded.endsWith(".exe") ? [expanded, expanded + ".exe"] : [expanded];
    const paths = isAbsolute(expanded) ? names : directories.flatMap(directory => names.map(file => join(directory, file)));
    for (const path of paths) {
      try {
        await access(path, constants.X_OK);
        if ((await stat(path)).isFile()) return path;
      } catch {
        // Search the remaining PATH entries.
      }
    }
  }));
  return [...new Set(found.filter((path): path is string => !!path))];
}

export function runProbe(command: string, args: string[], env: NodeJS.ProcessEnv, signal: AbortSignal) {
  return exec(command, args, { env, cwd: tmpdir(), signal, killSignal: "SIGKILL", maxBuffer: 32 * 1024, timeout: 3_000 });
}

export async function versionOf(command: string, env: NodeJS.ProcessEnv, signal: AbortSignal, secrets: string[]): Promise<string | null | undefined> {
  try {
    const { stdout, stderr } = await runProbe(command, ["--version"], env, signal);
    const line = (stdout.trim() || stderr.trim()).split(/\r?\n/, 1)[0];
    return /^[\w .()+/-]{1,160}$/.test(line) && /\d+\.\d+/.test(line) &&
      !secrets.some(value => value && line.includes(value)) ? line : null;
  } catch {
    signal.throwIfAborted();
  }
}

async function credentialJson(path: string) {
  try {
    const file = await open(path, constants.O_RDONLY | constants.O_NONBLOCK);
    try {
      const { size, isFile } = await file.stat().then(stat => ({ size: stat.size, isFile: stat.isFile() }));
      if (!isFile || size > 128 * 1024) return;
      const buffer = Buffer.alloc(size);
      const { bytesRead } = await file.read(buffer);
      return asRecord(JSON.parse(buffer.subarray(0, bytesRead).toString("utf8")));
    } finally {
      await file.close();
    }
  } catch {
    // Missing and unreadable credential files have the same public status.
  }
}

const present = (value: unknown): value is string => typeof value === "string" && !!value.trim();

function tokenClaims(value: unknown) {
  if (!present(value)) return;
  try {
    return asRecord(JSON.parse(Buffer.from(value.split(".")[1] ?? "", "base64url").toString()));
  } catch {
    // The token is only used for display claims when it has a readable payload.
  }
}

function displayAccount(sources: Array<Record<string, unknown> | undefined>, secrets: unknown[] = []): string {
  const safe = (value: unknown): value is string => present(value) && value.length <= 100 &&
    !/[\x00-\x1f\x7f]/.test(value) && !secrets.some(secret => present(secret) && value.includes(secret));
  const email = sources.map(value => value?.email ?? value?.accountEmail).find(value => safe(value) && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value));
  const plan = sources.map(value => value?.plan ?? value?.plan_type ?? value?.chatgpt_plan_type ?? value?.subscriptionType)
    .find(value => safe(value) && /^(free|plus|pro|team|business|enterprise|edu|max)(?:[-_ ]\w{1,20})?$/i.test(value));
  const label = sources.map(value => value?.label ?? value?.accountLabel)
    .find(value => safe(value) && /^[\p{L}\p{N}][\p{L}\p{N} ._-]{0,49}$/u.test(value));
  return [email || label, plan].filter(Boolean).join(" · ") || "Innlogget";
}

export async function nativeAccount(provider: NonNullable<AgentCommand["native"]>, command: string, env: NodeJS.ProcessEnv, signal: AbortSignal) {
  const home = env.HOME || env.USERPROFILE || homedir();
  if (provider === "codex") {
    const json = await credentialJson(join(env.CODEX_HOME || join(home, ".codex"), "auth.json"));
    const tokens = asRecord(json?.tokens);
    const secrets = [json?.OPENAI_API_KEY, env.CODEX_API_KEY, env.OPENAI_API_KEY,
      tokens?.access_token, tokens?.refresh_token, tokens?.id_token, json?.access_token];
    if (secrets.some(present)) {
      const claims = tokenClaims(tokens?.id_token ?? tokens?.access_token);
      return displayAccount([asRecord(json?.account), json, tokens, claims, asRecord(claims?.["https://api.openai.com/auth"])], secrets);
    }
    try {
      const { stdout, stderr } = await runProbe(command, ["login", "status"], env, signal);
      if (/^(?:logged in|api key configured)\b/im.test(stdout + "\n" + stderr)) return "Innlogget";
    } catch {
      signal.throwIfAborted();
    }
  } else {
    const claudeHome = env.CLAUDE_CONFIG_DIR || join(home, ".claude");
    const credentials = await credentialJson(join(claudeHome, ".credentials.json"));
    const oauth = asRecord(credentials?.claudeAiOauth);
    if ([env.ANTHROPIC_API_KEY, oauth?.accessToken, oauth?.refreshToken, credentials?.accessToken].some(present)) {
      const config = await credentialJson(env.CLAUDE_CONFIG_DIR ? join(claudeHome, ".claude.json") : join(home, ".claude.json"));
      return displayAccount([asRecord(config?.oauthAccount), oauth, credentials],
        [env.ANTHROPIC_API_KEY, oauth?.accessToken, oauth?.refreshToken, credentials?.accessToken]);
    }
    try {
      const { stdout } = await runProbe(command, ["auth", "status"], env, signal);
      const status = asRecord(JSON.parse(stdout));
      if (status?.loggedIn === true) return displayAccount([status]);
    } catch {
      signal.throwIfAborted();
    }
  }
}
