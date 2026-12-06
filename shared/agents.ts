export const PRIMARY_AGENT_IDS = [
  "acp:claude-code", "acp:codex", "acp:antigravity", "acp:opencode", "acp:cursor", "acp:copilot",
] as const;

export type AgentBrandId =
  | "claude" | "codex" | "opencode" | "cursor" | "copilot"
  | "antigravity" | "goose" | "qwen" | "mistral" | "auggie" | "cline"
  | "kilo" | "junie" | "kimi" | "kiro" | "pi" | "demo";

export type AgentTier = "primary" | "extra";
export type AgentAuthMethod = "chatgpt-oauth" | "claude-oauth" | "google-code" | "cli";

export interface AgentCatalogEntry {
  id: string;
  name: string;
  tier: AgentTier;
  /** Executable for an external adapter. The in-process demo has an empty command. */
  command: string;
  args?: string[];
  fallbackCommands?: string[];
  installCommand: string;
  canTerminalInstall: boolean;
  /** Executable followed by arguments. An empty list means no login is required. */
  loginCommand: string[];
  authMethod?: AgentAuthMethod;
  authHint: string;
  accent: string;
  brand: AgentBrandId;
}

export const AGENT_CATALOG: readonly AgentCatalogEntry[] = [
  {
    id: "acp:claude-code", name: "Claude Code", tier: "primary",
    command: "claude-agent-acp", fallbackCommands: ["claude-code-acp"],
    installCommand: "npm install -g @anthropic-ai/claude-code @agentclientprotocol/claude-agent-acp",
    canTerminalInstall: true, loginCommand: ["claude", "auth", "login"], authMethod: "claude-oauth",
    authHint: "Logg inn med Claude Code på denne maskinen.",
    accent: "#d58e73", brand: "claude",
  },
  {
    id: "acp:codex", name: "Codex", tier: "primary",
    command: "codex-acp",
    installCommand: "npm install -g @openai/codex @agentclientprotocol/codex-acp",
    canTerminalInstall: true, loginCommand: ["codex", "login"], authMethod: "chatgpt-oauth",
    authHint: "Logg inn med Codex på denne maskinen.",
    accent: "#799bbb", brand: "codex",
  },
  {
    id: "acp:antigravity", name: "Antigravity", tier: "primary",
    command: "agy", args: ["acp"],
    installCommand: "curl -fsSL https://antigravity.google/cli/install.sh | bash",
    canTerminalInstall: false, loginCommand: ["agy", "acp", "--login"], authMethod: "google-code",
    authHint: "Logg inn med Antigravity CLI på denne maskinen.",
    accent: "#75aaff", brand: "antigravity",
  },
  {
    id: "acp:opencode", name: "OpenCode", tier: "primary",
    command: "opencode", args: ["acp"],
    installCommand: "npm install -g opencode-ai",
    canTerminalInstall: true, loginCommand: ["opencode", "auth", "login"],
    authHint: "Sett opp en leverandør i OpenCode på denne maskinen.",
    accent: "#9aa3b2", brand: "opencode",
  },
  {
    id: "acp:cursor", name: "Cursor", tier: "primary",
    command: "cursor-agent", args: ["acp"], fallbackCommands: ["agent"],
    installCommand: "curl https://cursor.com/install -fsS | bash",
    canTerminalInstall: false, loginCommand: ["cursor-agent", "login"],
    authHint: "Logg inn med Cursor CLI på denne maskinen.",
    accent: "#a1a8bc", brand: "cursor",
  },
  {
    id: "acp:copilot", name: "GitHub Copilot", tier: "primary",
    command: "copilot", args: ["--acp"],
    installCommand: "npm install -g @github/copilot",
    canTerminalInstall: true, loginCommand: ["copilot", "login"],
    authHint: "Logg inn med GitHub Copilot CLI på denne maskinen.",
    accent: "#7ba1cc", brand: "copilot",
  },
  {
    id: "acp:goose", name: "Goose", tier: "extra",
    command: "goose", args: ["acp"],
    installCommand: "curl -fsSL https://github.com/block/goose/releases/download/stable/download_cli.sh | bash",
    canTerminalInstall: false, loginCommand: ["goose", "configure"],
    authHint: "Sett opp en leverandør i Goose på denne maskinen.",
    accent: "#dc9f58", brand: "goose",
  },
  {
    id: "acp:qwen-code", name: "Qwen Code", tier: "extra",
    command: "qwen", args: ["--acp"],
    installCommand: "npm install -g @qwen-code/qwen-code",
    canTerminalInstall: true, loginCommand: ["qwen"],
    authHint: "Logg inn med Qwen Code på denne maskinen.",
    accent: "#ab95fa", brand: "qwen",
  },
  {
    id: "acp:mistral-vibe", name: "Mistral Vibe", tier: "extra",
    command: "vibe-acp",
    installCommand: "pip install mistral-vibe",
    canTerminalInstall: true, loginCommand: ["vibe"],
    authHint: "Logg inn med Mistral Vibe på denne maskinen.",
    accent: "#f6a05f", brand: "mistral",
  },
  {
    id: "acp:auggie", name: "Auggie", tier: "extra",
    command: "auggie", args: ["--acp"],
    installCommand: "npm install -g @augmentcode/auggie",
    canTerminalInstall: true, loginCommand: ["auggie", "login"],
    authHint: "Logg inn med Augment (Auggie) på denne maskinen.",
    accent: "#60c1ac", brand: "auggie",
  },
  {
    id: "acp:cline", name: "Cline", tier: "extra",
    command: "cline", args: ["--acp"],
    installCommand: "npm install -g cline",
    canTerminalInstall: true, loginCommand: ["cline", "auth"],
    authHint: "Logg inn med Cline CLI på denne maskinen.",
    accent: "#79b2ca", brand: "cline",
  },
  {
    id: "acp:kilo", name: "Kilo", tier: "extra",
    command: "kilo", args: ["acp"], fallbackCommands: ["kilocode"],
    installCommand: "npm install -g @kilocode/cli",
    canTerminalInstall: true, loginCommand: ["kilo", "auth"],
    authHint: "Logg inn med Kilo CLI på denne maskinen.",
    accent: "#dfb75e", brand: "kilo",
  },
  {
    id: "acp:junie", name: "Junie", tier: "extra",
    command: "junie", args: ["--acp=true"],
    installCommand: "curl -fsSL https://junie.jetbrains.com/install.sh | bash",
    canTerminalInstall: false, loginCommand: ["junie", "login"],
    authHint: "Logg inn med JetBrains Junie på denne maskinen.",
    accent: "#8ccdae", brand: "junie",
  },
  {
    id: "acp:kimi-code", name: "Kimi Code", tier: "extra",
    command: "kimi", args: ["acp"],
    installCommand: "npm install -g @moonshot-ai/kimi-code",
    canTerminalInstall: true, loginCommand: ["kimi"],
    authHint: "Logg inn med Kimi Code på denne maskinen.",
    accent: "#91aafb", brand: "kimi",
  },
  {
    id: "acp:kiro", name: "Kiro", tier: "extra",
    command: "kiro-cli", args: ["acp"],
    installCommand: "curl -fsSL https://cli.kiro.dev/install | bash",
    canTerminalInstall: false, loginCommand: ["kiro-cli", "login"],
    authHint: "Logg inn med Kiro CLI på denne maskinen.",
    accent: "#ad9cff", brand: "kiro",
  },
  {
    id: "pi", name: "Pi", tier: "extra",
    command: "pi", args: ["--mode", "rpc"],
    installCommand: "npm install -g --ignore-scripts @earendil-works/pi-coding-agent",
    canTerminalInstall: true, loginCommand: ["pi"],
    authHint: "Bruk en Pi-API-nøkkel eller Pis egne leverandører (/login i Pi). Ikke logg inn med Antigravity-, Codex- eller Claude-kontoer gjennom Pi – de har sine egne, isolerte leverandører her.",
    accent: "#9cc3a3", brand: "pi",
  },
  {
    id: "demo", name: "Lokal demo", tier: "extra",
    command: "",
    installCommand: "",
    canTerminalInstall: false, loginCommand: [],
    authHint: "Kjører lokalt uten konto.",
    accent: "#8299ec", brand: "demo",
  },
];

interface TierCandidate {
  id: string;
  tier: AgentTier;
  ready?: boolean;
  installed?: boolean;
  enabled?: boolean;
  active?: boolean;
  focused?: boolean;
}

/** Keeps catalog order within each group. Pass selected agent IDs from threads or the UI. */
export function splitAgentsByTier<T extends TierCandidate>(
  agents: readonly T[], promotedIds: Iterable<string> = [],
): { primary: T[]; extra: T[] } {
  const promoted = new Set(promotedIds);
  const primary: T[] = [];
  const extra: T[] = [];
  for (const agent of agents) {
    if (agent.tier === "primary" || agent.ready || agent.installed || agent.enabled ||
        agent.active || agent.focused || promoted.has(agent.id)) {
      primary.push(agent);
    } else {
      extra.push(agent);
    }
  }
  return { primary, extra };
}

/** Accepted executable names for a built-in provider. Account actions for native
 * providers always use their vendor CLI, including when an ACP adapter runs turns. */
export function providerExecutables(agent: AgentCatalogEntry, nativeOnly = false) {
  const native = agent.id === "acp:codex" ? "codex" : agent.id === "acp:claude-code" ? "claude" : undefined;
  if (native && nativeOnly) return [native];
  return [agent.command, ...agent.fallbackCommands ?? [], ...(native ? [native] : []),
    ...(agent.id === "acp:antigravity" ? ["antigravity"] : [])];
}

/**
 * True for the deprecated Gemini CLI (`gemini`, `gemini.cmd`, or `npx @google/gemini-cli …`). It is replaced by
 * Antigravity and must never run as a custom ACP agent, where it would read the shared Google login in ~/.gemini.
 */
export function isLegacyGoogleAgentCommand(command: string, args: readonly string[] = []) {
  const parts = [command, ...args].map((part) => part.trim().replaceAll("\\", "/"));
  if (/(?:^|\/)gemini(?:-cli)?(?:\.(?:cmd|exe|ps1))?$/i.test(parts[0] ?? "")) return true;
  return parts.some((part) => /(?:^|[\s/])@google\/gemini-cli(?:@[\w.-]+)?(?:\s|$)/i.test(part));
}
