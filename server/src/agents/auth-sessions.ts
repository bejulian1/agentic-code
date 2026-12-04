import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { randomUUID } from "node:crypto";
import { tmpdir } from "node:os";
import { setTimeout as delay } from "node:timers/promises";
import { stripVTControlCharacters } from "node:util";
import type { AgentAuthSession, AgentStatus } from "../../../shared/protocol.ts";
import { canonicalAgentId, type AgentRegistry } from "../agents.ts";
import { AppError } from "../store-types.ts";
import { terminateProcess } from "./child-process.ts";
import { findCommands, type AgentCommand } from "./runtime.ts";

const lifetimeMs = 10 * 60_000;
const maxSessions = 32;
type Login = AgentCommand & { method: AgentAuthSession["method"] };
interface Session {
  state: AgentAuthSession;
  child: ChildProcessWithoutNullStreams;
  closed: Promise<void>;
  stop?: Promise<void>;
  timer: ReturnType<typeof setTimeout>;
  challenge: AbortController;
  output: string;
  submittedAt?: number;
  submittedCode?: string;
  selectedGoogle?: boolean;
  refresh?: Promise<AgentStatus | undefined>;
}

function authorizationUrl(output: string): string | undefined {
  let candidate: string | undefined;
  for (const match of output.matchAll(/https:\/\/[^\s<>"'\x1b]+(?=[\s<>"'\x1b])/g)) {
    const value = match[0].replace(/[).,;]+$/, "");
    try {
      const url = new URL(value);
      if (!url.username && !url.password && !url.hash &&
          ![...url.searchParams.keys()].some(key => /^(?:code|access_token|refresh_token|id_token|token|api_key)$/i.test(key))) {
        if (/(oauth|authorize|auth|login|signin|device)/i.test(url.host + url.pathname + url.search)) return value;
        candidate ??= value;
      }
    } catch {
      // A chunk can end in the middle of a URL. Wait for the rest of the output.
    }
  }
  return candidate;
}

async function withGoogleTerminal(agentId: string, login: Login): Promise<Login> {
  const env = { ...login.env, TERM: "dumb" };
  if (agentId === "acp:gemini") {
    Object.assign(env, { GEMINI_CLI_AUTH_OVERRIDE: "oauth-personal", GEMINI_DEFAULT_AUTH_TYPE: "oauth-personal" });
  } else {
    // Antigravity's remote terminal flow uses a browser on the user's local machine.
    Object.assign(env, {
      SSH_CONNECTION: "127.0.0.1 1 127.0.0.1 22", SSH_CLIENT: "127.0.0.1 1 22",
    });
  }
  if (process.platform !== "linux") return { ...login, env };
  const [terminal] = await findCommands(["/usr/bin/script", "/bin/script"], env);
  if (!terminal) return { ...login, env };
  const quote = (arg: string) => "'" + arg.replaceAll("'", "'\"'\"'") + "'";
  const command = "exec " + [login.command, ...login.args ?? []].map(quote).join(" ");
  return { ...login, command: terminal, args: ["-qef", "-E", "never", "-c", command, "/dev/null"], env: { ...env, SHELL: "/bin/sh" } };
}

export class AuthSessions {
  private readonly sessions = new Map<string, Session>();
  private closing = false;
  private readonly registry: AgentRegistry;
  private readonly enabled: () => readonly string[];
  private readonly onAgent: (agent: AgentStatus) => void;

  constructor(
    registry: AgentRegistry,
    enabled: () => readonly string[],
    onAgent: (agent: AgentStatus) => void,
  ) {
    this.registry = registry;
    this.enabled = enabled;
    this.onAgent = onAgent;
  }

  async start(agentId: string): Promise<AgentAuthSession> {
    agentId = canonicalAgentId(agentId);
    let login = await this.registry.loginFor(agentId);
    if (login.method === "google-code") login = await withGoogleTerminal(agentId, login);
    if (this.closing) throw new AppError(503, "server_stopping", "Serveren avsluttes.");
    const existing = [...this.sessions.values()].find(({ state }) =>
      state.agentId === agentId && (state.status === "pending" || state.status === "awaiting-code"));
    if (existing) return this.response(existing);
    if (this.sessions.size >= maxSessions) {
      const finished = [...this.sessions.values()].find(({ state }) => state.status === "failed" || state.status === "completed");
      if (!finished) throw new AppError(429, "too_many_auth_sessions", "For mange aktive innlogginger.");
      await this.cancel(finished.state.agentId, finished.state.sessionId);
      // Another start may have launched this provider while the completed helper was being reaped.
      return this.start(agentId);
    }
    const sessionId = randomUUID();
    const child = spawn(login.command, login.args ?? [], {
      cwd: tmpdir(), env: login.env, stdio: ["pipe", "pipe", "pipe"],
      detached: process.platform !== "win32", windowsHide: true,
    });
    const session: Session = {
      state: {
        sessionId, agentId, method: login.method, status: "pending", needsCodePaste: login.method === "google-code",
        message: "Venter på innloggingskommandoen.",
      },
      child, output: "", challenge: new AbortController(),
      timer: setTimeout(() => { void this.remove(session); }, lifetimeMs),
      closed: new Promise(resolve => child.once("close", () => resolve())),
    };
    session.timer.unref();
    this.sessions.set(sessionId, session);
    const receive = (chunk: string) => this.read(session, chunk);
    child.stdout.setEncoding("utf8").on("data", receive);
    child.stderr.setEncoding("utf8").on("data", receive);
    child.stdin.on("error", () => { /* The exit status determines the session outcome. */ });
    child.once("error", () => this.finish(session, false));
    child.once("exit", () => { void this.stop(session); });
    child.once("close", (code) => this.finish(session, code === 0));
    await delay(1200, undefined, { signal: session.challenge.signal }).catch(() => undefined);
    return this.response(session);
  }

  async submit(agentId: string, sessionId: string, code: string): Promise<AgentAuthSession> {
    const session = this.get(agentId, sessionId);
    if (!/^[\x21-\x7e]{1,4096}$/.test(code)) throw new AppError(400, "invalid_code", "Oppgi en gyldig autorisasjonskode.");
    if (session.state.status !== "awaiting-code" || !session.state.needsCodePaste || !session.child.stdin.writable) {
      throw new AppError(409, "auth_not_awaiting_code", "Innloggingen venter ikke på en kode.");
    }
    session.output = "";
    session.state.status = "pending";
    session.state.message = "Kontrollerer autorisasjonskoden.";
    session.submittedAt = Date.now();
    session.submittedCode = code;
    const written = await new Promise<boolean>(resolve => session.child.stdin.write(code + "\n", error => resolve(!error)));
    if (!written) this.finish(session, false);
    await Promise.race([session.closed, delay(600, undefined, { ref: false })]);
    const result = await this.status(agentId, sessionId);
    return result.status === "awaiting-code" ? { ...result, status: "pending" } : result;
  }

  async status(agentId: string, sessionId: string): Promise<AgentAuthSession> {
    const session = this.get(agentId, sessionId);
    // Interactive Google CLIs can stay open after storing credentials.
    if (session.state.method === "google-code" && session.state.status === "pending" &&
        session.submittedAt && Date.now() - session.submittedAt >= 500) {
      const agent = await this.probe(session);
      if (agent?.authenticated && session.state.status === "pending") {
        this.finish(session, true, agent);
        void this.stop(session);
      }
    }
    return this.response(session);
  }

  async cancel(agentId: string, sessionId: string): Promise<void> {
    await this.remove(this.get(agentId, sessionId));
  }

  async close(): Promise<void> {
    this.closing = true;
    await Promise.all([...this.sessions.values()].map(session => this.remove(session)));
  }

  private get(agentId: string, id: string): Session {
    const session = this.sessions.get(id);
    if (!session || session.state.agentId !== canonicalAgentId(agentId)) {
      throw new AppError(404, "auth_session_not_found", "Fant ikke innloggingsøkten.");
    }
    return session;
  }

  private read(session: Session, chunk: string): void {
    const { state } = session;
    if (state.status === "completed" || state.status === "failed" || !this.sessions.has(state.sessionId)) return;
    session.output = (session.output + chunk).slice(-16_384);
    const plain = stripVTControlCharacters(session.output).replace(/\r/g, "\n");
    const visible = session.submittedCode ? plain.replaceAll(session.submittedCode, "") : plain;
    const url = authorizationUrl(visible);
    if (url) state.authUrl = url;
    if (state.agentId === "acp:antigravity" && !state.authUrl && !session.selectedGoogle &&
        /google oauth|sign in with google/i.test(visible) && /select|choose|enter/i.test(visible)) {
      session.selectedGoogle = true;
      session.child.stdin.write("\r");
    }
    if (state.method === "chatgpt-oauth") {
      const deviceCode = /(?:(?:device|user|one[- ]time|verification)[ -]code|enter code)(?:[^\r\n]{0,80}[:\r\n]|\s+)\s*([A-Z0-9]{3,8}-[A-Z0-9]{3,8})(?![A-Z0-9-])/i;
      state.userCode = deviceCode.exec(visible)?.[1] ?? state.userCode;
    }
    const codePrompt = state.method !== "chatgpt-oauth" &&
      /(?:enter|paste|input|provide)[^\n]{0,65}(?:authorization|authentication|verification|login|oauth|returned) code/i.test(visible);
    if (codePrompt || (state.method === "google-code" && state.authUrl && !session.submittedAt)) {
      state.needsCodePaste = true;
      state.status = "awaiting-code";
      state.message = "Åpne innloggingslenken og lim inn autorisasjonskoden.";
    } else if (state.authUrl && !session.submittedAt) {
      state.message = "Fortsett med innlogging i nettleseren.";
    }
    const browserCallback = state.authUrl && new URL(state.authUrl).searchParams.has("redirect_uri");
    if (state.method === "chatgpt-oauth" ? state.authUrl && (state.userCode || browserCallback) : state.authUrl || codePrompt) {
      session.challenge.abort();
    }
  }

  private finish(session: Session, success: boolean, agent?: AgentStatus): void {
    const { state } = session;
    if (!this.sessions.has(state.sessionId) || state.status === "completed" || state.status === "failed") return;
    state.status = success ? "completed" : "failed";
    state.message = success ? "Innloggingen er fullført." : "Innloggingskommandoen fullførte ikke.";
    state.needsCodePaste = false;
    delete state.authUrl;
    delete state.userCode;
    delete session.submittedCode;
    session.output = "";
    if (success) session.refresh = agent ? Promise.resolve(agent) : this.probe(session);
    session.challenge.abort();
  }

  private probe(session: Session): Promise<AgentStatus | undefined> {
    return this.registry.probeAgent(session.state.agentId, this.enabled()).then(agent => {
      if (this.sessions.has(session.state.sessionId) && !this.closing) this.onAgent(agent);
      return agent;
    }).catch(() => undefined);
  }

  private async response(session: Session): Promise<AgentAuthSession> {
    const agent = await session.refresh ?? this.registry.listAgents(this.enabled()).find(agent => agent.id === session.state.agentId);
    this.get(session.state.agentId, session.state.sessionId);
    return { ...session.state, ...(agent && { agent }) };
  }

  private stop(session: Session): Promise<void> {
    return session.stop ??= terminateProcess(session.child, session.closed);
  }

  private async remove(session: Session): Promise<void> {
    this.sessions.delete(session.state.sessionId);
    clearTimeout(session.timer);
    session.output = "";
    delete session.submittedCode;
    session.challenge.abort();
    await this.stop(session);
  }
}
