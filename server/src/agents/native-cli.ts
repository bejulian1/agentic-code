import { createHash } from "node:crypto";
import { mkdtempSync, readdirSync, rmdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { spawn } from "node:child_process";
import { stripVTControlCharacters } from "node:util";
import type { Thread } from "../../../shared/protocol.ts";
import { AcpFailure, classifyAgentError, scrubbedAgentEnvironment, type AcpMcpServer } from "../acp-client.ts";
import { bridgeEnvironment, bridgeTokenEnv, localBridgeName } from "../mcp-transport.ts";
import { asRecord } from "../store-types.ts";
import { terminateProcess } from "./child-process.ts";
import type { AgentCommand } from "./runtime.ts";

type Fields = Record<string, unknown>;
type TextKind = "assistant" | "thinking";
type Tool = { name?: string; status?: "running" | "done" | "error"; input?: string; output?: string };
interface Streams {
  chunk(kind: TextKind, text: string): void;
  finishText(): void;
  tool(id: string, patch: Tool): void;
}

type Usage = { inputTokens: number; outputTokens: number };
const validCount = (n: unknown) => typeof n === "number" && Number.isSafeInteger(n) && n >= 0 ? n : 0;
const text = (value: unknown) => typeof value === "string" ? value : "";
const list = (value: unknown): unknown[] => Array.isArray(value) ? value : [];
function display(value: unknown) {
  if (value === undefined) return;
  return stripVTControlCharacters(typeof value === "string" ? value : JSON.stringify(value)).slice(0, 16_000);
}

function argumentsFor(runtime: AgentCommand, thread: Thread, modelId: string | null, mcpArgs: string[], allowBridge: boolean): string[] {
  const model = modelId ? ["--model", modelId] : [];
  const extra = runtime.args ?? [];
  if (runtime.native === "codex") {
    const sandbox = thread.planMode || thread.permissionMode === "ask" ? "read-only"
      : thread.permissionMode === "full" ? "danger-full-access" : "workspace-write";
    const effort = thread.reasoningEffort === "max" ? "xhigh" : thread.reasoningEffort ?? "high";
    return ["--ask-for-approval", "never", "exec", ...extra, ...mcpArgs, "--json", "--skip-git-repo-check",
      "--sandbox", sandbox, "-c", 'shell_environment_policy.exclude=["AGENTIC_CODE_MCP_*"]', "-c", 'model_reasoning_effort="' + effort + '"', ...model, "--", "-"];
  }
  const mode = thread.planMode ? "plan" : thread.permissionMode === "full" ? "bypassPermissions"
    : thread.permissionMode === "auto" ? "acceptEdits" : "default";
  return ["-p", ...extra, ...mcpArgs, "--output-format", "stream-json", "--verbose", "--include-partial-messages",
    "--permission-mode", mode, ...model,
    ...(allowBridge && mode !== "bypassPermissions" ? ["--allowedTools", `mcp__${localBridgeName}__*`] : []),
    ...(thread.reasoningEffort && runtime.reasoningEfforts?.includes(thread.reasoningEffort) ? ["--effort", thread.reasoningEffort] : []),
    ...(thread.planMode ? ["--tools", "Read,Glob,Grep"] : [])];
}

function configName(name: string) {
  if (/^[a-z0-9_-]{1,64}$/i.test(name)) return name;
  const base = name.replace(/[^a-z0-9_-]+/gi, "_").slice(0, 44);
  const suffix = createHash("sha256").update(name).digest("hex").slice(0, 8);
  return `${base}_${suffix}`;
}

export function sweepMcpDirectories(directory = tmpdir()) {
  const removed: string[] = [];
  try {
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      const match = /^agentic-code-mcp-(?:(\d+)-)?[a-zA-Z0-9]{6}$/.exec(entry.name);
      if (!match || !entry.isDirectory()) continue;
      const path = join(directory, entry.name);
      try {
        if (match[1]) {
          try { process.kill(Number(match[1]), 0); continue; }
          catch (error) { if ((error as NodeJS.ErrnoException).code !== "ESRCH") continue; }
        } else if (Date.now() - statSync(path).mtimeMs < 86_400_000) {
          // Older versions did not record the owner's PID.
          continue;
        }
        rmSync(join(path, "servers.json"), { force: true });
        rmdirSync(path);
        removed.push(entry.name);
      } catch { /* Another process may have removed the directory. */ }
    }
  } catch { /* Temporary storage can be unavailable during startup. */ }
  return removed;
}

function mcpConfiguration(runtime: AgentCommand, servers: readonly AcpMcpServer[]) {
  const env: NodeJS.ProcessEnv = { ...(runtime.env ?? scrubbedAgentEnvironment()) };
  const args: string[] = [];
  let directory: string | undefined;
  const cleanup = () => { if (directory) rmSync(directory, { recursive: true, force: true }); };
  if (!servers.length) return { env, args, cleanup };
  if (runtime.native === "codex") {
    for (const [index, server] of servers.entries()) {
      const bridge = bridgeEnvironment(server);
      const prefix = `mcp_servers.${bridge ? "agentic_code_threads" : configName(server.name)}.`;
      const config = (name: string, value: string) => args.push("-c", prefix + name + "=" + value);
      if (!("type" in server)) {
        if (!server.env.length) {
          config("command", JSON.stringify(server.command));
          config("args", JSON.stringify(server.args));
        } else {
          // Resolve secret variables inside the stdio process instead of exposing values in argv.
          const variables = Object.fromEntries(server.env.map(({ name, value }, i) => {
            const variable = `AGENTIC_CODE_MCP_${index}_${i}`;
            env[variable] = value;
            return [name, variable];
          }));
          config("command", JSON.stringify(process.execPath));
          config("args", JSON.stringify([fileURLToPath(new URL("../mcp-stdio-command.mjs", import.meta.url)),
            JSON.stringify(variables), server.command, ...server.args]));
          config("env_vars", JSON.stringify(Object.values(variables)));
        }
      } else if (server.type === "http") {
        config("url", JSON.stringify(server.url));
        if (bridge) {
          env[bridgeTokenEnv] = bridge[bridgeTokenEnv];
          config("bearer_token_env_var", JSON.stringify(bridgeTokenEnv));
          config("tool_timeout_sec", "50");
        } else if (server.headers.length) {
          const headers = server.headers.map(({ name, value }, i) => {
            const variable = `AGENTIC_CODE_MCP_${index}_${i}`;
            env[variable] = value;
            return `${JSON.stringify(name)} = "${variable}"`;
          });
          config("env_http_headers", `{ ${headers.join(", ")} }`);
        }
      }
    }
  } else {
    directory = mkdtempSync(join(tmpdir(), `agentic-code-mcp-${process.pid}-`));
    const path = join(directory, "servers.json");
    try {
      const mcpServers = Object.fromEntries(servers.map(server => [configName(server.name), "type" in server
        ? { type: server.type, url: server.url, headers: Object.fromEntries(server.headers.map(({ name, value }) => [name, value])) }
        : { type: "stdio", command: server.command, args: server.args, env: Object.fromEntries(server.env.map(({ name, value }) => [name, value])) }]));
      writeFileSync(path, JSON.stringify({ mcpServers }), { mode: 0o600, flag: "wx" });
      args.push("--mcp-config", path);
    } catch (error) {
      cleanup();
      throw error;
    }
  }
  return { env, args, cleanup };
}

function consumeEvents(provider: AgentCommand["native"], streams: Streams) {
  let usage: Usage = { inputTokens: 0, outputTokens: 0 };
  let completed = false;
  let activeCodexText: string | undefined;
  const codexText = new Map<string, string>();
  const claudeDeltas = new Set<number>();
  let emittedClaudeAnswer = false;

  function codex(event: Fields) {
    if (event.type === "turn.completed") {
      const tokens = asRecord(event.usage);
      usage = { inputTokens: validCount(tokens?.input_tokens), outputTokens: validCount(tokens?.output_tokens) };
      completed = true;
    } else if (event.type === "turn.failed") {
      throw classifyAgentError(asRecord(event.error)?.message);
    }
    const item = asRecord(event.item);
    const id = text(item?.id);
    if (!item || !id) return;
    const done = event.type === "item.completed";
    if (item.type === "agent_message" || item.type === "reasoning") {
      const content = text(item.text);
      const previous = codexText.get(id) ?? "";
      const delta = content.startsWith(previous) ? content.slice(previous.length) : content;
      if (activeCodexText !== id) streams.finishText();
      activeCodexText = id;
      streams.chunk(item.type === "agent_message" ? "assistant" : "thinking", delta);
      if (done) {
        streams.finishText();
        codexText.delete(id);
        activeCodexText = undefined;
      } else {
        codexText.set(id, content);
      }
    } else if (item.type === "error") {
      throw classifyAgentError(item.message);
    } else {
      const name = text(item.name) || (item.type === "command_execution" ? "Kjør kommando" : text(item.tool ?? item.type));
      streams.tool(id, {
        name, status: !done ? "running" : item.status === "failed" || (typeof item.exit_code === "number" && item.exit_code !== 0) ? "error" : "done",
        input: display(item.command ?? item.arguments ?? item.query ?? item.changes),
        output: display(item.aggregated_output ?? item.result),
      });
    }
  }

  function claude(event: Fields) {
    const streamEvent = asRecord(event.event);
    if (event.type === "stream_event" && streamEvent) {
      const delta = asRecord(streamEvent.delta);
      if (streamEvent.type === "message_start") claudeDeltas.clear();
      if (streamEvent.type === "content_block_delta" && typeof streamEvent.index === "number") {
        if (delta?.type === "text_delta" || delta?.type === "thinking_delta") {
          const kind = delta.type === "text_delta" ? "assistant" : "thinking";
          streams.chunk(kind, text(delta.text ?? delta.thinking));
          claudeDeltas.add(streamEvent.index);
          if (kind === "assistant") emittedClaudeAnswer = true;
        }
      }
      const block = asRecord(streamEvent.content_block);
      if (streamEvent.type === "content_block_start" && block?.type === "tool_use" && typeof block.id === "string") {
        streams.tool(block.id, { name: text(block.name), status: "running" });
      }
      if (streamEvent.type === "content_block_stop") streams.finishText();
    }
    if (event.type === "assistant" || event.type === "user") {
      const message = asRecord(event.message);
      if (message?.error) throw classifyAgentError(message.error);
      for (const [index, value] of list(message?.content).entries()) {
        const block = asRecord(value);
        if (event.type === "assistant" && !claudeDeltas.has(index) && (block?.type === "text" || block?.type === "thinking")) {
          streams.chunk(block.type === "text" ? "assistant" : "thinking", text(block.text ?? block.thinking));
          if (block.type === "text") emittedClaudeAnswer = true;
        } else if (block?.type === "tool_use" && typeof block.id === "string") {
          streams.tool(block.id, { name: text(block.name), status: "running", input: display(block.input) });
        } else if (block?.type === "tool_result" && typeof block.tool_use_id === "string") {
          streams.tool(block.tool_use_id, { status: block.is_error ? "error" : "done", output: display(block.content) });
        }
      }
      if (event.type === "assistant") claudeDeltas.clear();
    }
    if (event.type === "result") {
      if (event.is_error || event.subtype && event.subtype !== "success") {
        throw classifyAgentError(text(event.result) || list(event.errors).join(" "));
      }
      if (!emittedClaudeAnswer) streams.chunk("assistant", text(event.result));
      const tokens = asRecord(event.usage);
      usage = {
        inputTokens: validCount(tokens?.input_tokens) + validCount(tokens?.cache_creation_input_tokens) + validCount(tokens?.cache_read_input_tokens),
        outputTokens: validCount(tokens?.output_tokens),
      };
      completed = true;
    }
  }
  return {
    consume: provider === "codex" ? codex : claude,
    result: () => ({ completed, usage }),
  };
}

const maxFrame = 2 * 1024 * 1024;
export async function runNativeTurn(
  runtime: AgentCommand, cwd: string, thread: Thread, modelId: string | null, prompt: string, signal: AbortSignal, streams: Streams,
  mcpServers: readonly AcpMcpServer[] = [],
): Promise<Usage> {
  signal.throwIfAborted();
  const mcp = mcpConfiguration(runtime, mcpServers);
  let child;
  try {
    child = spawn(runtime.command, argumentsFor(runtime, thread, modelId, mcp.args, mcpServers.some(server => !!bridgeEnvironment(server))), {
      cwd, env: mcp.env, stdio: ["pipe", "pipe", "pipe"], detached: process.platform !== "win32", windowsHide: true,
    });
  } catch (error) {
    mcp.cleanup();
    throw error;
  }
  const closed = new Promise<number | null>(resolve => child.once("close", resolve));
  let stopping: Promise<void> | undefined;
  const stop = () => { stopping ??= terminateProcess(child, closed); };
  let failure: AcpFailure | undefined;
  let stderr = "";
  let remainder = "";
  const events = consumeEvents(runtime.native, streams);
  function consumeLine(line: string) {
    if (line.length > maxFrame) throw new AcpFailure("protocol");
    let event: Fields | undefined;
    try {
      event = asRecord(JSON.parse(line));
    } catch {
      return;
    }
    if (event) events.consume(event);
  }
  child.once("error", () => { failure ??= new AcpFailure("crash"); });
  child.once("exit", stop);
  child.stdin.on("error", () => { /* The process exit supplies the public failure. */ });
  child.stderr.setEncoding("utf8").on("data", (chunk: string) => { stderr = (stderr + chunk).slice(-8192); });
  child.stdout.setEncoding("utf8").on("data", (chunk: string) => {
    if (signal.aborted || failure) return;
    try {
      const lines = (remainder + chunk).split("\n");
      remainder = lines.pop()!;
      for (const line of lines) consumeLine(line);
      if (remainder.length > maxFrame) throw new AcpFailure("protocol");
    } catch (error) {
      failure = error instanceof AcpFailure ? error : new AcpFailure("protocol");
      stop();
    }
  });
  signal.addEventListener("abort", stop, { once: true });
  try {
    child.stdin.end(prompt);
    const code = await closed;
    signal.throwIfAborted();
    if (failure) throw failure;
    if (remainder) consumeLine(remainder);
    const { completed, usage } = events.result();
    if (code !== 0 || !completed) {
      const error = classifyAgentError(stderr);
      throw error.kind === "protocol" && code !== 0 ? new AcpFailure("crash") : error;
    }
    return usage;
  } finally {
    signal.removeEventListener("abort", stop);
    stop();
    try { await stopping; } finally { mcp.cleanup(); }
  }
}
