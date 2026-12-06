import type { Terminals } from "../terminal.ts";
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { setTimeout as delay } from "node:timers/promises";
import { stripVTControlCharacters } from "node:util";
import type { AgentAuthSession, AgentStatus } from "../../../shared/protocol.ts";
import { canonicalAgentId, type AgentRegistry } from "../agents.ts";
import { AcpClient, AcpFailure } from "../acp-client.ts";
import { AppError, asRecord } from "../store-types.ts";
import { terminateProcess } from "./child-process.ts";


const lifetimeMs = 10 * 60_000;
const maxSessions = 32;
interface Session {
  antigravity: boolean;
  state: AgentAuthSession;
  close: () => Promise<void>;
  submit?: (code: string) => Promise<boolean>;
  acp?: boolean;
  closed: Promise<void>;
  stop?: Promise<void>;
  timer: ReturnType<typeof setTimeout>;
  challenge: AbortController;
  output: string;
  submittedAt?: number;
  submittedCode?: string;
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

function googleAuthorization(output: string, acp: boolean): string | undefined {
  for (const match of output.matchAll(/https:\/\/accounts\.google\.com\/[^\s<>"'\x1b]+(?=[\s<>"'\x1b])/g)) {
    const url = URL.parse(match[0]);
    if (!url || url.origin !== "https://accounts.google.com" || url.hash ||
        !/^\/o\/oauth2\/(?:v2\/)?auth$/.test(url.pathname) || url.searchParams.has("code")) continue;
    const redirect = url.searchParams.get("redirect_uri");
    const state = url.searchParams.get("state");
    if (!state || state.length > 512) continue;
    if (acp ? validLoopback(redirect) : redirect === "https://antigravity.google/oauth-callback") return url.toString();
  }
}

function validLoopback(redirect: string | null): boolean {
  const port = /^http:\/\/127\.0\.0\.1:([1-9]\d{0,4})\/$/.exec(redirect ?? "")?.[1];
  return Number(port) >= 1024 && Number(port) <= 65535;
}

function googleResponse(authUrl: string, code: string, acp: boolean): string {
  if (!acp && /^[\w./~-]{1,2048}$/.test(code)) return code;
  const challenge = new URL(authUrl);
  const url = URL.parse(code);
  if (!url || url.username || url.password || url.hash ||
      url.origin + url.pathname !== challenge.searchParams.get("redirect_uri") ||
      url.searchParams.getAll("state").length !== 1 || url.searchParams.get("state") !== challenge.searchParams.get("state") ||
      url.searchParams.getAll("code").length !== 1 || !url.searchParams.get("code")) {
    throw new AppError(400, "invalid_code", "Oppgi svaret fra Google for denne innloggingsøkten.");
  }
  return url.toString();
}

export class AuthSessions {
  private readonly terminals?: Terminals;
  private readonly signingOut = new Set<string>();
  private readonly opening = new Map<string, Promise<AgentAuthSession>>();
  private readonly sessions = new Map<string, Session>();
  private closing = false;
  private readonly registry: AgentRegistry;
  private readonly enabled: () => readonly string[];
  private readonly onAgent: (agent: AgentStatus) => void;

  constructor(
    registry: AgentRegistry,
    enabled: () => readonly string[],
    onAgent: (agent: AgentStatus) => void,
    terminals?: Terminals,
  ) {
    this.registry = registry;
    this.terminals = terminals;
    this.enabled = enabled;
    this.onAgent = onAgent;
  }

  async start(agentId: string): Promise<AgentAuthSession> {
    agentId = canonicalAgentId(agentId);
    if (this.signingOut.has(agentId)) throw new AppError(409, "auth_busy", "Utlogging pågår.");
    const pending = this.opening.get(agentId);
    if (pending) return pending;
    const start = this.open(agentId).finally(() => this.opening.delete(agentId));
    this.opening.set(agentId, start);
    return start;
  }

  private async open(agentId: string): Promise<AgentAuthSession> {
    const login = await this.registry.loginFor(agentId);
    if (this.closing) throw new AppError(503, "server_stopping", "Serveren avsluttes.");
    const existing = [...this.sessions.values()].find(({ state }) =>
      state.agentId === agentId && (state.status === "pending" || state.status === "awaiting-code"));
    if (existing) return this.response(existing);
    if (this.sessions.size >= maxSessions) {
      const finished = [...this.sessions.values()].find(({ state }) => state.status === "failed" || state.status === "completed");
      if (!finished) throw new AppError(429, "too_many_auth_sessions", "For mange aktive innlogginger.");
      await this.cancel(finished.state.agentId, finished.state.sessionId);
      // Another start may have launched this provider while the completed helper was being reaped.
      return this.open(agentId);
    }
    const sessionId = randomUUID();
    let resolveClosed!: () => void;
    const session: Session = {
      state: {
        sessionId, agentId, method: login.method, status: "pending", needsCodePaste: false,
        message: "Venter på innloggingskommandoen.",
      },
      close: async () => {}, output: "", challenge: new AbortController(),
      timer: setTimeout(() => { void this.remove(session); }, lifetimeMs),
      closed: new Promise(resolve => { resolveClosed = resolve; }),
      acp: login.antigravityAcp, antigravity: login.antigravityAcp !== undefined,
    };
    session.timer.unref();
    this.sessions.set(sessionId, session);
    if (login.interactive && this.terminals) {
      try {
        const terminal = this.terminals.login(login, code => {
          resolveClosed();
          this.finish(session, code === 0);
        });
        session.state.terminalSessionId = terminal.id;
        session.state.message = "Fullfør innloggingen i leverandørens terminal.";
        session.close = () => this.terminals!.remove(terminal.id).catch(error => {
          if (!(error instanceof AppError && error.code === "terminal_not_found")) throw error;
        });
        return this.response(session);
      } catch (error) {
        clearTimeout(session.timer);
        this.sessions.delete(sessionId);
        throw error;
      }
    } else if (login.antigravityAcp) {
      const controller = new AbortController();
      session.close = async () => { controller.abort(); await session.closed; };
      void this.authenticateAcp(session, login, controller.signal).finally(resolveClosed);
      if (login.method === "google-code") session.submit = async url => {
        const response = await fetch(url, { redirect: "manual", signal: AbortSignal.any([controller.signal, AbortSignal.timeout(5_000)]) });
        await response.body?.cancel();
        return response.status < 400;
      };
    } else {
      if (session.antigravity && login.method === "google-code" && login.env) {
        login.env.SSH_CONNECTION ||= "127.0.0.1 0 127.0.0.1 0";
        login.env.SSH_CLIENT ||= "127.0.0.1 0 0";
      }
      const child = spawn(login.command, login.args ?? [], {
        cwd: tmpdir(), env: login.env, stdio: ["pipe", "pipe", "pipe"],
        detached: process.platform !== "win32", windowsHide: true,
      });
      session.close = () => terminateProcess(child, session.closed);
      session.submit = code => child.stdin.writable
        ? new Promise<boolean>(resolve => child.stdin.write(code + "\n", error => resolve(!error))) : Promise.resolve(false);
      const receive = (chunk: string) => this.read(session, chunk);
      child.stdout.setEncoding("utf8").on("data", receive);
      child.stderr.setEncoding("utf8").on("data", receive);
      child.stdin.on("error", () => {});
      child.once("error", () => this.finish(session, false));
      child.once("exit", () => { void this.stop(session); });
      child.once("close", (code) => {
        resolveClosed();
        this.finish(session, code === 0);
      });
    }
    await delay(1200, undefined, { signal: session.challenge.signal }).catch(() => undefined);
    return this.response(session);
  }

  async submit(agentId: string, sessionId: string, code: string): Promise<AgentAuthSession> {
    const session = this.get(agentId, sessionId);
    if (!/^[\x21-\x7e]{1,4096}$/.test(code)) throw new AppError(400, "invalid_code", "Oppgi en gyldig autorisasjonskode.");
    if (session.state.status !== "awaiting-code" || !session.state.needsCodePaste || !session.submit) {
      throw new AppError(409, "auth_not_awaiting_code", "Innloggingen venter ikke på en kode.");
    }
    if (session.antigravity && session.state.authUrl) {
      code = googleResponse(session.state.authUrl, code, Boolean(session.acp));
    }
    session.output = "";
    session.state.status = "pending";
    session.state.message = "Kontrollerer autorisasjonskoden.";
    session.submittedAt = Date.now();
    session.submittedCode = code;
    const written = await session.submit(code).catch(() => false);
    if (!written) this.finish(session, false);
    await Promise.race([session.closed, delay(600, undefined, { ref: false })]);
    const result = await this.status(agentId, sessionId);
    return result.status === "awaiting-code" ? { ...result, status: "pending" } : result;
  }

  async status(agentId: string, sessionId: string): Promise<AgentAuthSession> {
    const session = this.get(agentId, sessionId);
    // Interactive Google CLIs can stay open after storing credentials.
    if (!session.acp && session.state.method === "google-code" && session.state.status === "pending" &&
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

  async cancelAgent(agentId: string): Promise<void> {
    await Promise.all([...this.sessions.values()].filter(session => session.state.agentId === canonicalAgentId(agentId))
      .map(session => this.remove(session)));
  }

  async logout(agentId: string) {
    if (this.signingOut.has(agentId)) throw new AppError(409, "auth_busy", "Utlogging pågår.");
    this.signingOut.add(agentId);
    try {
      await this.opening.get(agentId)?.catch(() => {});
      await this.cancelAgent(agentId);
      return await this.registry.logout(agentId);
    } finally { this.signingOut.delete(agentId); }
  }

  isActive(agentId: string): boolean {
    return this.signingOut.has(agentId) || this.opening.has(canonicalAgentId(agentId)) || [...this.sessions.values()].some(({ state }) => state.agentId === canonicalAgentId(agentId) &&
      (state.status === "pending" || state.status === "awaiting-code"));
  }

  private async authenticateAcp(session: Session, login: Awaited<ReturnType<AgentRegistry["loginFor"]>>, signal: AbortSignal) {
    let cwd: string | undefined;
    let client: AcpClient | undefined;
    try {
      cwd = await mkdtemp(join(tmpdir(), "agentic-code-auth-"));
      client = new AcpClient({ ...login, cwd, signal, timeoutMs: 60_000, onOutput: output => this.read(session, output) });
      const initialized = await client.initialize();
      try {
        await client.newSession(cwd);
      } catch (error) {
        if (!(error instanceof AcpFailure) || error.kind !== "auth") throw error;
        const methods = Array.isArray(initialized.authMethods) ? initialized.authMethods.map(asRecord) : [];
        const preferred = session.state.method === "google-code" ? "oauth-business" :
          login.env?.GEMINI_API_KEY ? "gemini-api-key" : "agent-platform";
        const methodId = methods.find(method => method?.id === preferred)?.id ?? preferred;
        await client.authenticate(String(methodId));
        await client.newSession(cwd);
      }
      this.finish(session, true);
    } catch {
      this.finish(session, false);
    } finally {
      await client?.close().catch(() => {});
      if (cwd) await rm(cwd, { recursive: true, force: true }).catch(() => {});
    }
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
    const antigravity = session.antigravity;
    const url = antigravity ? googleAuthorization(visible, Boolean(session.acp)) : authorizationUrl(visible);
    if (url) state.authUrl = url;
    if (state.method === "chatgpt-oauth") {
      const deviceCode = /(?:(?:device|user|one[- ]time|verification)[ -]code|enter code)(?:[^\r\n]{0,80}[:\r\n]|\s+)\s*([A-Z0-9]{3,8}-[A-Z0-9]{3,8})(?![A-Z0-9-])/i;
      state.userCode = deviceCode.exec(visible)?.[1] ?? state.userCode;
    }
    const codePrompt = !antigravity && state.method !== "chatgpt-oauth" &&
      /(?:enter|paste|input|provide)[^\n]{0,65}(?:authorization|authentication|verification|login|oauth|returned) code/i.test(visible);
    if (codePrompt || (state.method === "google-code" && state.authUrl && !session.submittedAt)) {
      state.needsCodePaste = true;
      state.status = "awaiting-code";
      state.message = session.acp
        ? "Åpne innloggingslenken. Hvis nettleseren ikke når Antigravity, lim inn returadressen."
        : "Åpne innloggingslenken og lim inn autorisasjonskoden.";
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
    if (success) session.refresh = (agent ? Promise.resolve(agent) : this.probe(session)).then(status => {
      if ((session.antigravity || state.terminalSessionId) && !status?.ready) {
        state.status = "failed";
        state.message = status?.error ?? "Kunne ikke bekrefte tilkoblingen.";
      }
      return status;
    });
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
    return session.stop ??= session.close();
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
