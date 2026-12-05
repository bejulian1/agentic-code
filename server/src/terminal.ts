import { execFile, spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { randomUUID } from "node:crypto";
import { accessSync, constants } from "node:fs";
import { open, readFile, readdir } from "node:fs/promises";
import { isAbsolute } from "node:path";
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

function terminalCommand(shell: string, command?: string) {
  if (process.platform === "win32") return { file: shell, args: command ? ["/d", "/s", "/c", command] : ["/d", "/q"], pty: false };
  const args = command ? ["-c", command] : ["-i"];
  const script = ["/usr/bin/script", "/bin/script"].find(available);
  if (!script) return { file: shell, args, pty: false };
  if (process.platform === "linux") {
    // script uses sh to parse the wrapper. Restore SHELL before entering the user’s shell.
    const launch = "exec " + ["env", "SHELL=" + shell, shell, ...args].map(quoteShell).join(" ");
    return { file: script, args: ["-qef", "-c", launch, "/dev/null"], pty: true };
  }
  if (process.platform === "darwin") return { file: script, args: ["-q", "/dev/null", shell, ...args], pty: true };
  return { file: shell, args, pty: false };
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
    return [...this.sessions.values()].map(({ state }) => ({ ...state })).filter(state => threadId === undefined || state.threadId === threadId);
  }

  create(projectId: string, threadId: string | null, cwd: string, command?: string): TerminalSession {
    if (this.closing) throw new AppError(503, "server_stopping", "Serveren avsluttes.");
    if (this.activeCount >= 32) throw new AppError(429, "too_many_terminals", "For mange åpne terminaløkter.");
    if (this.sessions.size >= 128) {
      const finished = [...this.sessions.values()].find(entry => entry.state.exited);
      if (finished) this.sessions.delete(finished.state.id);
    }
    const configured = process.env.SHELL;
    const shell = process.platform === "win32" ? process.env.ComSpec || "cmd.exe"
      : configured && isAbsolute(configured) && available(configured) ? configured
      : available("/bin/bash") ? "/bin/bash" : "/bin/sh";
    const launch = terminalCommand(shell, command);
    const child = spawn(launch.file, launch.args, {
      cwd, env: { ...process.env, TERM: process.env.TERM || "xterm-256color",
        ...(process.platform === "linux" && launch.pty && { SHELL: "/bin/sh" }) },
      detached: process.platform !== "win32", windowsHide: true, stdio: ["pipe", "pipe", "pipe"],
    });
    const state: TerminalSession = { id: randomUUID(), projectId, threadId, cwd, shell, createdAt: Date.now(),
      exitCode: null, signal: null, exited: false };
    const session: Session = {
      state, child, pty: launch.pty, closed: new Promise(resolve => child.once("close", () => resolve())), buffer: Buffer.alloc(0),
    };
    this.sessions.set(state.id, session);
    child.stdin.on("error", () => {});
    const capture = (data: string) => {
      const bytes = Buffer.concat([session.buffer, Buffer.from(data)]);
      session.buffer = Buffer.from(bytes.subarray(Math.max(0, bytes.length - replayLimit)));
      this.onEvent({ type: "terminal.output", sessionId: state.id, data }, state.threadId);
    };
    child.stdout.setEncoding("utf8").on("data", capture);
    child.stderr.setEncoding("utf8").on("data", capture);
    child.once("error", () => capture("Kunne ikke starte terminalen.\n"));
    child.once("exit", () => { void this.stop(session); });
    child.once("close", (code, signal) => {
      Object.assign(state, { exited: true, exitCode: code, signal });
      this.onEvent({ type: "terminal.exit", sessionId: state.id, exitCode: code, signal }, state.threadId);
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

  async input(id: string, data: string): Promise<void> {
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

  async resize(id: string, cols: number, rows: number): Promise<boolean> {
    const session = this.require(id);
    if (session.state.exited) throw new AppError(409, "terminal_exited", "Terminaløkten er avsluttet.");
    if (!session.pty || process.platform !== "linux" || !session.child.pid) return false;
    // util-linux script owns the master PTY. Its fdinfo identifies the corresponding slave.
    const fdinfo = `/proc/${session.child.pid}/fdinfo`;
    for (const fd of await readdir(fdinfo).catch(() => [])) {
      const details = await readFile(`${fdinfo}/${fd}`, "utf8").catch(() => "");
      const index = /^tty-index:\s*(\d+)$/m.exec(details)?.[1];
      if (!index) continue;
      const tty = await open("/dev/pts/" + index, constants.O_RDWR | constants.O_NOCTTY | constants.O_NOFOLLOW).catch(() => undefined);
      if (!tty) return false;
      try {
        if (session.state.exited || details !== await readFile(`${fdinfo}/${fd}`, "utf8").catch(() => "")) return false;
        const resize = spawn("stty", ["cols", String(cols), "rows", String(rows)], { stdio: [tty.fd, "ignore", "ignore"] });
        return await new Promise<boolean>(resolve => {
          resize.once("error", () => resolve(false));
          resize.once("close", code => resolve(code === 0));
        });
      } finally {
        await tty.close();
      }
    }
    return false;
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
        await Promise.race([closed, delay(300, undefined, { ref: false })]);
      }
      await terminateProcess(child, closed);
    })();
  }
}
