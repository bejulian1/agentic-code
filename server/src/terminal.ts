import { execFile, spawn, spawnSync, type ChildProcessWithoutNullStreams } from "node:child_process";
import { randomUUID } from "node:crypto";
import { accessSync, constants } from "node:fs";
import type { AgentCommand } from "./agents/runtime.ts";
import { fileURLToPath } from "node:url";
import type { Duplex } from "node:stream";
import { delimiter, isAbsolute, join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import type { TerminalSession, WsServerEvent } from "../../shared/protocol.ts";
import { terminateProcess } from "./agents/child-process.ts";
import { AppError } from "./store-types.ts";

const replayLimit = 64 * 1024;
const quoteShell = (arg: string) => "'" + arg.replaceAll("'", "'\"'\"'") + "'";
type TerminalEvent = Extract<WsServerEvent, { type: "terminal.output" | "terminal.exit" }>;
interface Session {
  state: TerminalSession;
  child: ChildProcessWithoutNullStreams;
  closed: Promise<void>;
  stopping?: Promise<void>;
  pty: boolean;
  control?: Duplex;
  resizeAcks: Array<(applied: boolean) => void>;
  buffer: Buffer;
}

function available(path: string) {
  try {
    accessSync(path, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

let pythonPath: string | null | undefined;
function ptyPython() {
  if (pythonPath !== undefined) return pythonPath;
  const directories = [...(process.env.PATH ?? "").split(delimiter).filter(isAbsolute), "/usr/bin", "/usr/local/bin", "/opt/homebrew/bin"];
  const candidates = [...new Set(directories.map(dir => join(dir, "python3")))];
  pythonPath = candidates.find(path => available(path) && spawnSync(path, ["-I", "-c", "import pty, fcntl, termios"],
    { stdio: "ignore", timeout: 1500 }).status === 0) ?? null;
  return pythonPath;
}

function terminalCommand(program: string, args: readonly string[], shell: string) {
  if (process.platform === "win32") return { file: program, args, pty: false };
  const python = ["linux", "darwin"].includes(process.platform) && ptyPython();
  if (python) {
    return { file: python, args: ["-I", fileURLToPath(new URL("./pty-host.py", import.meta.url)), program, ...args], pty: true, control: true };
  }
  const script = ["/usr/bin/script", "/bin/script"].find(available);
  if (!script) return { file: program, args, pty: false };
  if (process.platform === "linux") {
    // script uses sh to parse the wrapper. Restore SHELL before entering the user’s shell.
    const launch = "exec " + ["env", "SHELL=" + shell, program, ...args].map(quoteShell).join(" ");
    return { file: script, args: ["-qef", "-c", launch, "/dev/null"], pty: true };
  }
  if (process.platform === "darwin") return { file: script, args: ["-q", "/dev/null", program, ...args], pty: true };
  return { file: program, args, pty: false };
}

export class Terminals {
  private readonly sessions = new Map<string, Session>();
  private readonly onEvent: (event: TerminalEvent, threadId: string | null) => void;
  private closing = false;

  constructor(onEvent: (event: TerminalEvent, threadId: string | null) => void) {
    this.onEvent = onEvent;
  }

  get activeCount() { return [...this.sessions.values()].filter(({ state }) => !state.exited).length; }

  list(threadId?: string) {
    return [...this.sessions.values()].filter(({ state }) => state.projectId !== null && (threadId === undefined || state.threadId === threadId)).map(({ state }) => ({ ...state }));
  }

  /**
   * A draft's shell joins the thread the draft just became (same project, not yet owned by a thread), so the
   * terminal the user opened before the first send stays with the conversation. Returns the updated session.
   */
  adopt(id: string, projectId: string, threadId: string): TerminalSession {
    const session = this.sessions.get(id);
    if (!session || session.state.projectId === null) throw new AppError(404, "terminal_not_found", "Fant ikke terminalen.");
    if (session.state.projectId !== projectId) throw new AppError(409, "terminal_project_mismatch", "Terminalen hører til et annet prosjekt.");
    if (session.state.threadId !== null && session.state.threadId !== threadId) {
      throw new AppError(409, "terminal_owned", "Terminalen hører allerede til en annen tråd.");
    }
    session.state.threadId = threadId;
    return { ...session.state };
  }

  create(projectId: string, threadId: string | null, cwd: string, command?: string): TerminalSession {
    const configured = process.env.SHELL;
    const shell = process.platform === "win32" ? process.env.ComSpec || "cmd.exe"
      : configured && isAbsolute(configured) && available(configured) ? configured
      : available("/bin/bash") ? "/bin/bash" : "/bin/sh";
    const args = process.platform === "win32"
      ? (command ? ["/d", "/s", "/c", command] : ["/d", "/q"])
      : (command ? ["-c", command] : ["-i"]);
    return this.launch(projectId, threadId, cwd, shell, args, { ...process.env, SHELL: shell });
  }

  login(command: AgentCommand, done: (code: number | null) => void) {
    if (!command.env?.HOME) throw new AppError(400, "profile_missing", "Innloggingen krever en isolert profil.");
    return this.launch(null, null, command.env.HOME, command.command, command.args ?? [], command.env, done);
  }

  private launch(projectId: string | null, threadId: string | null, cwd: string, program: string,
    args: readonly string[], env: NodeJS.ProcessEnv, done?: (code: number | null) => void): TerminalSession {
    if (this.closing) throw new AppError(503, "server_stopping", "Serveren avsluttes.");
    if (this.activeCount >= 32) throw new AppError(429, "too_many_terminals", "For mange åpne terminaløkter.");
    if (this.sessions.size >= 128) {
      const finished = [...this.sessions.values()].find(entry => entry.state.exited);
      if (finished) this.sessions.delete(finished.state.id);
    }
    const launch = terminalCommand(program, args, env.SHELL || "/bin/sh");
    const child = spawn(launch.file, launch.args, {
      cwd, env: { ...env, TERM: "xterm-256color", COLORTERM: "truecolor",
        ...(process.platform === "linux" && launch.pty && !launch.control && { SHELL: "/bin/sh" }) },
      detached: process.platform !== "win32", windowsHide: true, stdio: ["pipe", "pipe", "pipe", launch.control ? "pipe" : "ignore"],
    });
    const state: TerminalSession = { id: randomUUID(), projectId, threadId, cwd, shell: program, createdAt: Date.now(),
      exitCode: null, signal: null, exited: false };
    const session: Session = {
      state, child: child as ChildProcessWithoutNullStreams, control: child.stdio[3] as Duplex | undefined,
      resizeAcks: [], pty: launch.pty, closed: new Promise(resolve => child.once("close", () => resolve())), buffer: Buffer.alloc(0),
    };
    session.control?.on("data", (acks: Buffer) => {
      for (const ack of acks) session.resizeAcks.shift()?.(ack === 49);
    }).on("error", () => {}).once("close", () => {
      for (const done of session.resizeAcks.splice(0)) done(false);
    });
    this.sessions.set(state.id, session);
    session.child.stdin.on("error", () => {});
    const capture = (data: string) => {
      const bytes = Buffer.concat([session.buffer, Buffer.from(data)]);
      session.buffer = Buffer.from(bytes.subarray(Math.max(0, bytes.length - replayLimit)));
      this.onEvent({ type: "terminal.output", sessionId: state.id, data }, state.threadId);
    };
    session.child.stdout.setEncoding("utf8").on("data", capture);
    session.child.stderr.setEncoding("utf8").on("data", capture);
    child.once("error", () => capture("Kunne ikke starte terminalen.\n"));
    child.once("exit", () => { void this.stop(session); });
    child.once("close", (code, signal) => {
      Object.assign(state, { exited: true, exitCode: code, signal });
      this.onEvent({ type: "terminal.exit", sessionId: state.id, exitCode: code, signal }, state.threadId);
      if (done) {
        this.sessions.delete(state.id);
        done(code);
      }
    });
    return { ...state };
  }

  replay(id: string): TerminalEvent[] {
    const { state, buffer } = this.require(id);
    let start = 0;
    while ((buffer[start] & 0xc0) === 0x80) start++;
    const events: TerminalEvent[] = [{ type: "terminal.output", sessionId: id, data: buffer.subarray(start).toString("utf8"), replay: true }];
    if (state.exited) events.push({ type: "terminal.exit", sessionId: id, exitCode: state.exitCode, signal: state.signal });
    return events;
  }

  input(id: string, data: string) { return this.write(id, data); }

  async write(id: string, data: string): Promise<void> {
    const session = this.require(id);
    if (session.state.exited || !session.child.stdin.writable) {
      throw new AppError(409, "terminal_exited", "Terminaløkten er avsluttet.");
    }
    if (Buffer.byteLength(data) > replayLimit || session.child.stdin.writableLength > replayLimit) {
      throw new AppError(400, "terminal_input_too_large", "Terminalen mottok for mye tekst på én gang.");
    }
    await new Promise<void>((resolve, reject) => {
      session.child.stdin.write(data, error => error
        ? reject(new AppError(409, "terminal_exited", "Kunne ikke skrive til terminaløkten.")) : resolve());
    });
  }

  async resize(id: string, cols: number, rows: number) {
    const session = this.require(id);
    if (session.state.exited) throw new AppError(409, "terminal_exited", "Terminaløkten er avsluttet.");
    if (![cols, rows].every(value => Number.isInteger(value) && value >= 1 && value <= 65535)) {
      throw new AppError(400, "invalid_dimensions", "Ugyldig terminalstørrelse.");
    }
    const control = session.control;
    let applied = false;
    if (control?.writable && session.resizeAcks.length < 256) {
      const request = Buffer.alloc(4);
      request.writeUInt16BE(rows);
      request.writeUInt16BE(cols, 2);
      applied = await new Promise<boolean>(resolve => {
        session.resizeAcks.push(resolve);
        control.write(request);
      });
    }
    return { applied, cols, rows };
  }

  async interrupt(id: string) {
    const session = this.require(id);
    if (session.state.exited) throw new AppError(409, "terminal_exited", "Terminaløkten er avsluttet.");
    if (session.pty) await this.input(id, "\x03");
    else if (process.platform !== "win32" && session.child.pid) {
      try { process.kill(-session.child.pid, "SIGINT"); }
      catch (error) { if ((error as NodeJS.ErrnoException).code !== "ESRCH") throw error; }
    } else {
      await this.stop(session);
    }
  }

  async remove(id: string) {
    const session = this.require(id);
    await this.stop(session);
    this.sessions.delete(id);
  }

  async removeWhere(predicate: (session: TerminalSession) => boolean) {
    await Promise.all([...this.sessions.values()].filter(({ state }) => predicate(state)).map(({ state }) => this.remove(state.id)));
  }

  async close() {
    this.closing = true;
    await this.removeWhere(() => true);
  }

  private require(id: string) {
    const session = this.sessions.get(id);
    if (!session) throw new AppError(404, "terminal_not_found", "Fant ikke terminaløkten.");
    return session;
  }

  private stop(session: Session) {
    return session.stopping ??= (async () => {
      if (session.state.exited) return;
      const { child, closed, pty } = session;
      if (process.platform === "win32" && child.pid && child.exitCode === null) {
        await new Promise<void>(resolve => execFile("taskkill", ["/PID", String(child.pid), "/T", "/F"], { timeout: 3_000 }, () => resolve()));
      }
      if (pty && child.exitCode === null && child.signalCode === null) {
        // A PTY supervisor can close its slave and signal the foreground job before it exits.
        child.kill("SIGHUP");
        await Promise.race([closed, delay(session.control ? 1500 : 300, undefined, { ref: false })]);
      }
      await terminateProcess(child, closed);
    })();
  }
}
