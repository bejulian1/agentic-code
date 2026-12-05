import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { setTimeout as delay } from "node:timers/promises";
import { terminateProcess } from "./agents/child-process.ts";
import { asRecord } from "./store-types.ts";
import { REASONING_EFFORTS, type AgentModelOption, type ReasoningEffort } from "../../shared/protocol.ts";

type Fields = Record<string, unknown>;
export type AcpMcpServer =
  | { type: "http" | "sse"; name: string; url: string; headers: Array<{ name: string; value: string }> }
  | { name: string; command: string; args: string[]; env: Array<{ name: string; value: string }> };

export type AcpFailureKind = "auth" | "usage-limit" | "timeout" | "crash" | "retryable" | "protocol" | "aborted";
const failureMessages: Record<AcpFailureKind, string> = {
  auth: "Logg inn via agentens kommandolinje og prøv igjen.",
  "usage-limit": "Agenten nådde bruksgrensen.",
  timeout: "Agenten svarte ikke innen fristen.",
  crash: "Agentprosessen stoppet uventet.",
  retryable: "Agenttjenesten er midlertidig utilgjengelig.",
  protocol: "Agenten kunne ikke fullføre handlingen.",
  aborted: "Turen ble stoppet.",
};

export class AcpFailure extends Error {
  readonly kind: AcpFailureKind;
  mcpServerNames?: string[];

  constructor(kind: AcpFailureKind, message = failureMessages[kind]) {
    super(message);
    this.kind = kind;
  }
}

export function classifyAgentError(value: unknown, code?: unknown): AcpFailure {
  const message = typeof value === "string" ? value : "";
  if (code === -32000 || code === 401 || code === 403 ||
      /auth(?:entication)? required|unauthori[sz]ed|log\s?in required|sign in|credentials|invalid api key/i.test(message)) {
    return new AcpFailure("auth");
  }
  if (code === 429 || /rate[ _-]?limit|usage[ _-]?limit|quota|too many requests|insufficient credits|capacity limit/i.test(message)) {
    return new AcpFailure("usage-limit");
  }
  if (code === 408 || /timed?\s*out|deadline exceeded|timeout/i.test(message)) return new AcpFailure("timeout");
  if ([500, 502, 503, 504].includes(Number(code)) || /temporar|overloaded|connection reset|service unavailable|transport closed/i.test(message)) {
    return new AcpFailure("retryable");
  }
  return new AcpFailure("protocol");
}

const inheritedEnvironment = [
  "PATH", "PATHEXT", "HOME", "USERPROFILE", "APPDATA", "LOCALAPPDATA", "SYSTEMROOT", "WINDIR",
  "SHELL", "LANG", "LC_ALL", "LC_CTYPE", "TZ", "TMP", "TEMP", "TMPDIR",
  "XDG_CONFIG_HOME", "XDG_DATA_HOME", "XDG_CACHE_HOME", "XDG_STATE_HOME", "XDG_RUNTIME_DIR",
];

export function scrubbedAgentEnvironment(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { NO_COLOR: "1" };
  for (const key of inheritedEnvironment) {
    if (process.env[key] !== undefined) env[key] = process.env[key];
  }
  return env;
}

export interface AcpClientOptions {
  command: string;
  args?: readonly string[];
  cwd: string;
  env?: NodeJS.ProcessEnv;
  signal?: AbortSignal;
  timeoutMs?: number;
  promptTimeoutMs?: number;
  onOutput?: (line: string) => void;
  onUpdate?: (update: Fields, sessionId?: string) => void;
  onPermission?: (request: Fields) => Promise<string | null>;
}

const maxFrame = 2 * 1024 * 1024;
const maxStderr = 8 * 1024;
const isId = (id: unknown): id is string | number => typeof id === "string" || typeof id === "number";

/** Owns a single adapter process. Pi uses the same bounded transport with its own message format. */
class AgentProcess {
  readonly signal: AbortSignal;
  private readonly stopped = new AbortController();
  private readonly child: ChildProcessWithoutNullStreams;
  private readonly exited: Promise<void>;
  private closing?: Promise<void>;
  private remainder = "";
  private stderr = "";

  constructor(options: AcpClientOptions, receive: (message: Fields) => void) {
    options.signal?.throwIfAborted();
    this.signal = this.stopped.signal;
    this.child = spawn(options.command, options.args ?? [], {
      cwd: options.cwd, env: options.env ?? scrubbedAgentEnvironment(), stdio: ["pipe", "pipe", "pipe"],
      detached: process.platform !== "win32", windowsHide: true,
    });
    const child = this.child;
    this.exited = new Promise<void>((resolve) => child.once("close", () => resolve()));
    child.once("error", () => this.stop(new AcpFailure("crash")));
    child.once("exit", () => {
      // Drain replies already in stdout before treating a clean exit as a failed pending RPC.
      child.stdout.once("end", () => this.stop(this.exitFailure()));
      if (child.stdout.readableEnded) this.stop(this.exitFailure());
      // A descendant can inherit stdout and keep it open after the adapter exits.
      void this.terminate();
    });
    child.once("close", () => this.stop(this.exitFailure()));
    child.stdin.on("error", () => this.stop(new AcpFailure("crash")));
    child.stderr.setEncoding("utf8").on("data", (chunk: string) => {
      this.stderr = (this.stderr + chunk).slice(-maxStderr);
      this.reportOutput(this.stderr, options);
    });
    child.stdout.setEncoding("utf8").on("data", (chunk: string) => {
      if (this.signal.aborted) return;
      this.remainder += chunk;
      let newline: number;
      while ((newline = this.remainder.indexOf("\n")) !== -1) {
        if (newline > maxFrame) return this.stop(new AcpFailure("protocol"));
        const line = this.remainder.slice(0, newline);
        this.remainder = this.remainder.slice(newline + 1);
        let message: Fields | undefined;
        try {
          message = asRecord(JSON.parse(line));
        } catch {
          this.reportOutput(line + "\n", options);
          continue;
        }
        try {
          if (message) receive(message);
        } catch (error) {
          return this.stop(error instanceof AcpFailure ? error : new AcpFailure("protocol"));
        }
      }
      if (this.remainder.length > maxFrame) this.stop(new AcpFailure("protocol"));
    });
  }

  private reportOutput(output: string, options: AcpClientOptions) {
    try {
      options.onOutput?.(output);
    } catch (error) {
      this.stop(error instanceof AcpFailure ? error : new AcpFailure("protocol"));
    }
  }

  stderrTail(): string { return this.stderr; }

  async send(message: Fields): Promise<void> {
    this.signal.throwIfAborted();
    return new Promise((resolve, reject) => {
      this.child.stdin.write(JSON.stringify(message) + "\n", (error) => {
        if (error) reject(new AcpFailure("crash"));
        else resolve();
      });
    });
  }

  close(): Promise<void> {
    this.stop(new AcpFailure("aborted"));
    return this.terminate();
  }

  private stop(error: AcpFailure): void {
    this.stopped.abort(error);
    void this.terminate();
  }

  private exitFailure(): AcpFailure {
    const failure = classifyAgentError(this.stderr);
    return failure.kind === "protocol" ? new AcpFailure("crash") : failure;
  }

  private terminate(): Promise<void> {
    this.closing ??= terminateProcess(this.child, this.exited);
    return this.closing;
  }
}

interface Pending {
  method: string;
  mcpServerNames?: string[];
  settle: (error?: unknown, result?: unknown) => void;
  resetTimer?: () => void;
  pauseTimer?: () => void;
}

export class AcpClient {
  private readonly process: AgentProcess;
  private readonly options: AcpClientOptions;
  private readonly pending = new Map<string, Pending>();
  private readonly pi: boolean;
  private readonly abort: () => void;
  private nextId = 1;
  private activePermissions = 0;
  private sessionId?: string;
  private closing?: Promise<void>;
  private onPiEvent?: (event: Fields) => void;

  constructor(options: AcpClientOptions, protocol: "acp" | "pi" = "acp") {
    this.options = options;
    this.pi = protocol === "pi";
    this.process = new AgentProcess(options, (message) => this.receive(message));
    this.process.signal.addEventListener("abort", () => {
      options.signal?.removeEventListener("abort", this.abort);
      for (const pending of this.pending.values()) pending.settle(this.process.signal.reason);
    }, { once: true });
    this.abort = () => {
      void this.close();
    };
    options.signal?.addEventListener("abort", this.abort, { once: true });
  }

  get signal(): AbortSignal { return this.process.signal; }
  stderrTail(): string { return this.process.stderrTail(); }

  initialize(): Promise<Fields> {
    return this.call("initialize", {
      protocolVersion: 1, clientCapabilities: {}, clientInfo: { name: "agentic-code", version: "0.1.0" },
    }).then((value) => {
      if (value.protocolVersion !== 1) throw new AcpFailure("protocol", "Agenten returnerte en ACP-versjon som ikke støttes.");
      return value;
    });
  }

  authenticate(methodId: string): Promise<Fields> {
    return this.call("authenticate", { methodId }, 10 * 60_000);
  }

  logout(): Promise<Fields> {
    return this.call("logout", {}, 15_000);
  }

  async newSession(cwd: string, mcpServers: readonly AcpMcpServer[] = []): Promise<Fields & { sessionId: string }> {
    const value = await this.call("session/new", { cwd, mcpServers });
    const sessionId = value.sessionId;
    if (typeof sessionId !== "string" || !sessionId || sessionId.length > 4096 || sessionId.includes("\0")) {
      throw new AcpFailure("protocol", "Agenten returnerte en ugyldig sesjons-ID.");
    }
    this.sessionId = sessionId;
    return { ...value, sessionId };
  }

  async setModel(modelId: string, configurationId?: string): Promise<void> {
    if (configurationId) await this.setConfigOption(configurationId, modelId);
    else await this.call("session/set_model", { sessionId: this.sessionId, modelId });
  }

  async setMode(modeId: string, configurationId?: string): Promise<void> {
    if (configurationId) await this.setConfigOption(configurationId, modeId);
    else await this.call("session/set_mode", { sessionId: this.sessionId, modeId });
  }

  async setConfigOption(configId: string, value: string): Promise<void> {
    await this.call("session/set_config_option", { sessionId: this.sessionId, configId, value });
  }

  prompt(input: string | Fields[]): Promise<Fields> {
    const prompt = typeof input === "string" ? [{ type: "text", text: input }] : input;
    return this.call("session/prompt", { sessionId: this.sessionId, prompt },
      this.options.promptTimeoutMs ?? 10 * 60_000, true);
  }

  async cancel(): Promise<void> {
    if (this.signal.aborted) return;
    if (this.pi) await this.process.send({ type: "abort" });
    else if (this.sessionId) await this.process.send({ jsonrpc: "2.0", method: "session/cancel", params: { sessionId: this.sessionId } });
  }

  close(): Promise<void> {
    this.options.signal?.removeEventListener("abort", this.abort);
    this.closing ??= this.shutdown();
    return this.closing;
  }

  private async shutdown(): Promise<void> {
    if (this.options.signal?.aborted && !this.signal.aborted && (this.pi || this.sessionId)) {
      // Give the adapter a bounded window to handle its cancel message before terminating the group.
      await Promise.race([this.cancel().catch(() => undefined), delay(75)]);
      if (!this.signal.aborted) await delay(75);
    }
    await this.process.close();
  }

  piCommand(type: string, fields: Fields = {}): Promise<Fields> {
    return this.call(type, fields);
  }

  async piPrompt(text: string, onEvent: (event: Fields) => void): Promise<void> {
    const idleMs = this.options.promptTimeoutMs ?? 10 * 60_000;
    const timedOut = new AbortController();
    const finished = new AbortController();
    const end = AbortSignal.any([finished.signal, timedOut.signal, this.signal, ...(this.options.signal ? [this.options.signal] : [])]);
    let idleTimer: ReturnType<typeof setTimeout> | undefined;
    const armIdleTimer = () => {
      if (idleTimer !== undefined) clearTimeout(idleTimer);
      idleTimer = setTimeout(() => timedOut.abort(new AcpFailure("timeout")), idleMs);
    };
    armIdleTimer();
    this.onPiEvent = (event) => {
      armIdleTimer();
      onEvent(event);
      if (event.type === "agent_settled" || (event.type === "agent_end" && typeof event.willRetry !== "boolean")) finished.abort();
    };
    try {
      const response = await this.piCommand("prompt", { message: text });
      if (response.disposition === "handled") return;
      if (!end.aborted) await new Promise<void>((resolve) => end.addEventListener("abort", () => resolve(), { once: true }));
      this.options.signal?.throwIfAborted();
      if (finished.signal.aborted) return;
      this.signal.throwIfAborted();
      if (timedOut.signal.aborted) throw new AcpFailure("timeout");
    } finally {
      if (idleTimer !== undefined) clearTimeout(idleTimer);
      this.onPiEvent = undefined;
    }
  }

  private touchPromptActivity(): void {
    if (this.activePermissions > 0) return;
    for (const entry of this.pending.values()) entry.resetTimer?.();
  }

  private pausePromptTimers(): void {
    for (const entry of this.pending.values()) entry.pauseTimer?.();
  }

  private async call(method: string, params: Fields, timeout = this.options.timeoutMs ?? 10_000, resetOnActivity = false): Promise<Fields> {
    this.options.signal?.throwIfAborted();
    this.signal.throwIfAborted();
    const id = String(this.nextId++);
    const packet = this.pi ? { ...params, type: method, id } : { jsonrpc: "2.0", id, method, params };
    return new Promise((resolve, reject) => {
      let timer: ReturnType<typeof setTimeout> | undefined;
      const clear = () => {
        if (timer !== undefined) {
          clearTimeout(timer);
          timer = undefined;
        }
      };
      const arm = () => {
        clear();
        timer = setTimeout(() => settle(new AcpFailure("timeout")), timeout);
      };
      const settle = (error?: unknown, result?: unknown) => {
        if (!this.pending.delete(id)) return;
        clear();
        this.options.signal?.removeEventListener("abort", onAbort);
        if (error !== undefined) reject(error);
        else resolve(asRecord(result) ?? {});
      };
      arm();
      const onAbort = () => settle(this.options.signal!.reason);
      this.pending.set(id, {
        method,
        mcpServerNames: method === "session/new" ? (params.mcpServers as AcpMcpServer[]).map(server => server.name) : undefined,
        settle,
        ...(resetOnActivity ? { resetTimer: arm, pauseTimer: clear } : {}),
      });
      this.options.signal?.addEventListener("abort", onAbort, { once: true });
      void this.process.send(packet).catch(settle);
    });
  }

  private receive(message: Fields): void {
    if (this.pi) {
      if (message.type !== "response") {
        this.onPiEvent?.(message);
        return;
      }
      const pending = isId(message.id) ? this.pending.get(String(message.id)) : undefined;
      if (!pending || (message.command !== undefined && pending.method !== message.command)) return;
      if (message.success === true) pending.settle(undefined, message.data);
      else pending.settle(classifyAgentError(message.error));
      return;
    }
    if (message.jsonrpc !== "2.0") return;
    const params = asRecord(message.params) ?? {};
    if (typeof message.method === "string") {
      if (isId(message.id)) void this.handleRequest(message.id, message.method, params).catch(() => undefined);
      else if (message.method === "session/update") {
        const update = asRecord(params.update);
        if (update && (!this.sessionId || params.sessionId === this.sessionId)) {
          this.touchPromptActivity();
          this.options.onUpdate?.(update, typeof params.sessionId === "string" ? params.sessionId : undefined);
        }
      }
      return;
    }
    if (!isId(message.id)) return;
    const pending = this.pending.get(String(message.id));
    const error = asRecord(message.error);
    if (error && pending) {
      const failure = classifyAgentError(error.message, error.code);
      if (pending.mcpServerNames && typeof error.message === "string") {
        const message = error.message;
        failure.mcpServerNames = pending.mcpServerNames.filter(name => message.includes(name));
      }
      pending.settle(failure);
    } else if ("result" in message) pending?.settle(undefined, message.result);
  }

  private async handleRequest(id: string | number, method: string, params: Fields): Promise<void> {
    const reply = { jsonrpc: "2.0", id };
    if (method !== "session/request_permission") {
      await this.process.send({ ...reply, error: { code: -32601, message: "Metoden støttes ikke." } });
      return;
    }
    let optionId: string | null = null;
    this.activePermissions += 1;
    this.pausePromptTimers();
    try {
      if (!this.options.signal?.aborted && this.sessionId && params.sessionId === this.sessionId) {
        optionId = await this.options.onPermission?.(params) ?? null;
      }
    } catch {
      // A failed or interrupted approval is cancelled at the protocol boundary.
    } finally {
      this.activePermissions = Math.max(0, this.activePermissions - 1);
      this.touchPromptActivity();
    }
    const outcome = optionId && !this.options.signal?.aborted
      ? { outcome: "selected", optionId } : { outcome: "cancelled" };
    await this.process.send({ ...reply, result: { outcome } });
  }
}

export function modelsFromSession(session: Fields): AgentModelOption[] {
  const configuration = findSessionConfig(session, "model");
  const available = configuration?.options ?? asRecord(session.models)?.availableModels;
  if (!Array.isArray(available)) return [];
  return available.flatMap((value: unknown) => {
    const model = asRecord(value);
    const id = model?.modelId ?? model?.value;
    if (!model || typeof id !== "string" || !id) return [];
    return [{ id, name: typeof model.name === "string" ? model.name : id,
      ...(typeof model.description === "string" && { description: model.description }) }];
  });
}

export function findSessionConfig(session: Fields, category: string): Fields | undefined {
  const options = session.configOptions;
  if (Array.isArray(options)) return options.map(asRecord).find((option) => option?.category === category && option.type === "select");
}

export function sessionReasoningOptions(session: Fields) {
  const config = findSessionConfig(session, "thought_level") ?? findSessionConfig(session, "reasoning_effort");
  if (typeof config?.id !== "string" || !Array.isArray(config.options)) return;
  const values = config.options.flatMap(entry => {
    const option = asRecord(entry);
    return Array.isArray(option?.options) ? option.options.map(asRecord) : [option];
  }).map(option => option?.value);
  return { id: config.id, value: config.currentValue,
    efforts: REASONING_EFFORTS.filter((effort: ReasoningEffort) => values.includes(effort)) };
}

export function modelsFromPi(response: Fields): AgentModelOption[] {
  if (!Array.isArray(response.models)) return [];
  return response.models.flatMap((value: unknown) => {
    const model = asRecord(value);
    if (typeof model?.id !== "string" || typeof model.provider !== "string") return [];
    return [{ id: `${model.provider}/${model.id}`, name: typeof model.name === "string" ? model.name : model.id }];
  });
}
