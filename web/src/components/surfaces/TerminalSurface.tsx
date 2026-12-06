import { memo, useCallback, useEffect, useId, useMemo, useRef, useState, type CSSProperties } from "react";
import { Eraser, FolderClosed, Play, Plus, RotateCw, Square, SquareTerminal, X } from "lucide-react";
import type { ProjectAction, TerminalSession } from "../../../../shared/protocol.ts";
import { openEventStream } from "../../lib/api.ts";
import { afterClearMarker, nextOutputTail, parseAnsi, type AnsiSegment, type AnsiStyle } from "../../lib/ansi.ts";
import {
  claimTerminalAutoStart, claimTerminalResize, loadTerminalScope, readTerminalScope, ownsTerminalResize, releaseTerminalResize, SOCKET_STATUS_LABEL,
  terminalInputQueue, terminalScopeKey, updateTerminalSessions, useTerminalScope, type SocketStatus,
} from "../../lib/terminal-sessions.ts";
import { useAppStore } from "../../state/store.tsx";
import { actionError } from "../SettingsPrimitives.tsx";
import { XtermView, type XtermViewHandle } from "./XtermView.tsx";
import "../bottom-terminal-drawer.css";

function styleFor(style: AnsiStyle): CSSProperties | undefined {
  if (!Object.keys(style).length) return undefined;
  const fg = style.inverse ? style.bg ?? "var(--term-bg)" : style.fg;
  const bg = style.inverse ? style.fg ?? "var(--term-fg)" : style.bg;
  return {
    color: fg, backgroundColor: bg, fontWeight: style.bold ? 650 : undefined, opacity: style.dim ? 0.7 : undefined,
    fontStyle: style.italic ? "italic" : undefined, textDecoration: style.underline ? "underline" : undefined,
  };
}

/** One rendered line. Complete lines keep their array identity in the stream, so memo skips them on new output. */
const AnsiLine = memo(function AnsiLine({ line }: { line: readonly AnsiSegment[] }) {
  return <div className="t3-term-line">
    {line.length ? line.map((segment, at) => <span key={at} style={styleFor(segment.style)}>{segment.text}</span>) : "\u200b"}
  </div>;
});

/** Renders ANSI output as styled text spans. Output is never parsed as HTML. */
export function AnsiOutput({ text }: { text: string }) {
  const lines = useMemo(() => parseAnsi(text), [text]);
  return <>{lines.map((line, index) => <AnsiLine key={index} line={line} />)}</>;
}

// Where the user cleared each session («Tøm utdata»): the raw output tail at that moment. Kept per tab session
// (module + sessionStorage), so a server replay after a remount, reconnect or reload does not bring it back.
const CLEARED_KEY = "agentic.terminal.cleared";
const clearedMarkers: Map<string, string> = (() => {
  try { return new Map(Object.entries(JSON.parse(globalThis.sessionStorage?.getItem(CLEARED_KEY) ?? "{}") as Record<string, string>)); }
  catch { return new Map<string, string>(); }
})();
function saveClearedMarkers() {
  try { globalThis.sessionStorage?.setItem(CLEARED_KEY, JSON.stringify(Object.fromEntries([...clearedMarkers].slice(-32)))); } catch { /* storage unavailable */ }
}

/** Tab label for a session: the shell's name and its 1-based position, e.g. «bash 1». */
export function terminalTabLabel(session: Pick<TerminalSession, "shell">, index: number) {
  return `${session.shell.split(/[\\/]/).at(-1) || "shell"} ${index + 1}`;
}

type TerminalStream = ReturnType<typeof openEventStream>;

/**
 * Sends PTY input over the open WebSocket and falls back to REST when the socket is not ready. Resizes work the
 * same way. Exported so the transport choice can be tested without a DOM.
 */
export function terminalTransport(stream: Pick<TerminalStream, "sendTerminalInput" | "resizeTerminal"> | null,
  rest: { input: (id: string, data: string) => Promise<unknown>; resize: (id: string, cols: number, rows: number) => Promise<unknown> }) {
  return {
    input(id: string, data: string) {
      if (stream?.sendTerminalInput(id, data)) return Promise.resolve("ws" as const);
      return rest.input(id, data).then(() => "rest" as const);
    },
    resize(id: string, cols: number, rows: number) {
      if (stream?.resizeTerminal(id, cols, rows)) return Promise.resolve("ws" as const);
      return rest.resize(id, cols, rows).then(() => "rest" as const);
    },
  };
}

/**
 * Persistent, interactive shells for the thread, rendered by xterm.js: raw keystrokes stream to the PTY over the
 * WebSocket (`terminal.input`, `terminal.resize`; REST when the socket is not ready), so vim, htop, Tab completion
 * and Ctrl+R work. Sessions survive tab switches and reloads (the server replays recent output), with session tabs,
 * interrupt, restart, clear and one-click project scripts. Used by the right panel and the bottom terminal drawer.
 */
export function TerminalSurface({ projectId, threadId, actions, active, variant = "panel", onClose }: {
  projectId: string; threadId?: string; actions: readonly ProjectAction[]; active: boolean;
  /** `drawer` is the bottom terminal under the composer: a slimmer toolbar with its own close button. */
  variant?: "panel" | "drawer";
  onClose?: () => void;
}) {
  const { client } = useAppStore();
  const scope = terminalScopeKey(projectId, threadId);
  // Sessions are shared with the other view of this scope (right panel ↔ bottom drawer), see lib/terminal-sessions.
  const shared = useTerminalScope(scope);
  const sessions = shared.sessions;
  const loaded = shared.loaded;
  const [selected, setSelected] = useState<string | null>(null);
  const [error, setError] = useState("");
  const [pending, setPending] = useState(false);
  const [scripts, setScripts] = useState(false);
  const [socket, setSocket] = useState<SocketStatus>("connecting");
  const view = useRef<XtermViewHandle>(null);
  const stream = useRef<TerminalStream | null>(null);
  const queue = useRef<ReturnType<typeof terminalInputQueue> | null>(null);
  const size = useRef<{ cols: number; rows: number } | null>(null);
  const viewId = useId();
  // Raw output tails per session, for the «Tøm utdata» marker that hides cleared output from later replays.
  const tails = useRef(new Map<string, string>());
  const scopeRef = useRef(scope);
  scopeRef.current = scope;
  const session = sessions.find((entry) => entry.id === selected) ?? null;
  const sessionRef = useRef(session);
  sessionRef.current = session;
  const transport = useMemo(() => terminalTransport(null, {
    input: (id, data) => client.terminalInput(id, data),
    resize: (id, cols, rows) => client.resizeTerminal(id, cols, rows),
  }), [client]);

  useEffect(() => {
    setError("");
    void loadTerminalScope(scope, () => client.listTerminals(threadId)
      .then((list) => list.filter((entry) => entry.projectId === projectId && entry.threadId === (threadId ?? null))),
      // A failed load is retried when a view mounts again.
      !!readTerminalScope(scope).error);
  }, [client, scope, projectId, threadId]);

  // Keep a valid selection as the shared list changes (a tab closed in the other view, a new shell).
  useEffect(() => {
    setSelected((current) => current && sessions.some((entry) => entry.id === current) ? current
      : sessions.find((entry) => !entry.exited)?.id ?? sessions[0]?.id ?? null);
  }, [sessions]);

  // The view the user works in decides the PTY size; the other view of the scope stops sending resizes.
  const claimResize = useCallback(() => {
    claimTerminalResize(scopeRef.current, viewId);
    const id = sessionRef.current?.id;
    if (id && size.current && !sessionRef.current?.exited) void live().resize(id, size.current.cols, size.current.rows).catch(() => {});
  }, [viewId]);
  useEffect(() => { if (active) claimResize(); }, [active, claimResize, selected]);
  useEffect(() => () => releaseTerminalResize(scope, viewId), [scope, viewId]);

  // One event stream per selected session. Subscribing replays the server's buffered tail, which repaints the
  // freshly mounted xterm (it is keyed by session) without the part the user cleared.
  useEffect(() => {
    if (!selected) return;
    const id = selected;
    const owner = scope;
    let status: SocketStatus = "connecting";
    const events = openEventStream({
      onStatus: (next) => {
        status = next;
        setSocket(next);
        // The PTY may have missed a resize while the socket was down.
        if (next === "connected" && size.current && ownsTerminalResize(owner, viewId)) events.resizeTerminal(id, size.current.cols, size.current.rows);
        inputs.pump();
      },
      onEvent: (event) => {
        if (event.type === "terminal.output" && event.sessionId === id) {
          tails.current.set(id, nextOutputTail(tails.current.get(id) ?? "", event.data, event.replay));
          if (event.replay) {
            view.current?.reset();
            view.current?.write(afterClearMarker(event.data, clearedMarkers.get(id)));
          } else view.current?.write(event.data);
        } else if (event.type === "terminal.exit" && event.sessionId === id) {
          updateTerminalSessions(owner, (current) => current.map((entry) => entry.id === id
            ? { ...entry, exited: true, exitCode: event.exitCode, signal: event.signal } : entry));
        }
      },
    });
    // Keystrokes keep their order: buffered while the socket connects, then WS, else one REST chain.
    const inputs = terminalInputQueue({
      status: () => status,
      send: (data) => events.sendTerminalInput(id, data),
      rest: (data) => client.terminalInput(id, data),
      onError: (failure) => { if (!sessionRef.current?.exited) setError(actionError(failure)); },
    });
    events.setTerminal(id);
    stream.current = events;
    queue.current = inputs;
    return () => {
      if (stream.current === events) stream.current = null;
      if (queue.current === inputs) queue.current = null;
      events.close();
    };
  }, [selected, client, scope, viewId]);

  // Launching the Terminal surface opens a shell right away, like T3; only once per scope (shared with the other
  // view), so closing the last session leaves the «Åpne terminal» state instead of respawning.
  useEffect(() => {
    if (!loaded || !active || sessions.length || error || shared.error) return;
    if (!claimTerminalAutoStart(scope)) return;
    void run(() => create());
  }, [loaded, active, sessions.length, error, shared.error, scope]);

  async function run(action: () => Promise<unknown>) {
    setPending(true);
    setError("");
    try { await action(); }
    catch (failure) { setError(actionError(failure)); }
    finally { setPending(false); }
  }

  /** Creates a shell; a response that arrives after the user switched thread or project is dropped. */
  async function create(initial?: string) {
    const requested = scopeRef.current;
    const created = await client.createTerminal({ projectId, ...(threadId && { threadId }), ...(initial && { command: initial }) });
    updateTerminalSessions(requested, (current) => current.some((entry) => entry.id === created.id) ? current : [...current, created]);
    if (scopeRef.current !== requested) return null;
    setSelected(created.id);
    return created;
  }

  const live = () => terminalTransport(stream.current, {
    input: (id, data) => client.terminalInput(id, data),
    resize: (id, cols, rows) => client.resizeTerminal(id, cols, rows),
  });

  async function send(text: string, target = session) {
    const shell = target && !target.exited ? target : await create();
    if (!shell) return;
    if (shell.id === selected && queue.current) queue.current.push(text);
    else await transport.input(shell.id, text);
  }

  const onInput = useCallback((data: string) => {
    // An exited shell takes no input; the status line under it offers «Start på nytt» instead of an error per key.
    if (!sessionRef.current || sessionRef.current.exited) return;
    queue.current?.push(data);
  }, []);

  const onResize = useCallback((cols: number, rows: number) => {
    size.current = { cols, rows };
    const id = sessionRef.current?.id;
    if (id && !sessionRef.current?.exited && ownsTerminalResize(scopeRef.current, viewId)) {
      void live().resize(id, cols, rows).catch(() => { /* The next fit retries. */ });
    }
  }, [viewId, client]);

  function clear(id: string) {
    clearedMarkers.set(id, tails.current.get(id) ?? "");
    saveClearedMarkers();
    if (id === selected) view.current?.clear();
    view.current?.focus();
  }

  async function close(entry: TerminalSession) {
    if (!entry.exited) await client.removeTerminal(entry.id).catch(() => {});
    updateTerminalSessions(scope, (current) => current.filter((item) => item.id !== entry.id));
    tails.current.delete(entry.id);
    if (clearedMarkers.delete(entry.id)) saveClearedMarkers();
  }

  const cwdName = session?.cwd.split(/[\\/]/).filter(Boolean).at(-1) ?? "";

  return (
    <section className="t3-terminal-surface" aria-label="Terminal" data-shortcut-scope="" data-variant={variant} onFocusCapture={claimResize}>
      <header className="t3-surface-toolbar">
        <div role="tablist" aria-label="Terminaløkter" className="t3-term-tabs">
          {sessions.map((entry, index) => <span key={entry.id} className="t3-term-tab" data-active={entry.id === selected || undefined}>
            <button type="button" role="tab" aria-selected={entry.id === selected} onClick={() => setSelected(entry.id)}
              title={`${entry.shell} · ${entry.cwd}`}>
              <SquareTerminal size={12} aria-hidden="true" /> {terminalTabLabel(entry, index)}
              {entry.exited && <span className="sr-only"> (avsluttet)</span>}
              {entry.exited && <span aria-hidden="true" className="t3-term-exited" />}
            </button>
            <button type="button" aria-label="Lukk terminal" title="Lukk terminal" onClick={() => void run(() => close(entry))}><X size={11} aria-hidden="true" /></button>
          </span>)}
          <button type="button" className="t3-tool" aria-label="Ny terminal" title="Ny terminal" disabled={pending} onClick={() => void run(() => create())}>
            <Plus size={14} aria-hidden="true" />
          </button>
        </div>
        <span className="flex-1" />
        {session && !session.exited && <span className="t3-term-socket" data-status={socket} role="status"
          title={`Terminalforbindelse: ${SOCKET_STATUS_LABEL[socket]}`}>
          <span aria-hidden="true" className="t3-term-socket-dot" /><span className="sr-only">{SOCKET_STATUS_LABEL[socket]}</span>
        </span>}
        {session && <span className="t3-cwd-badge" title={session.cwd}><FolderClosed size={12} aria-hidden="true" />{cwdName}</span>}
        {actions.length > 0 && <span className="relative">
          <button type="button" className="t3-chip-button" aria-expanded={scripts} aria-haspopup="menu" onClick={() => setScripts(!scripts)}>
            <Play size={12} aria-hidden="true" /> Skript
          </button>
          {scripts && <div role="menu" aria-label="Prosjektskript" className={`t3-popover-menu t3-popover-right ${variant === "drawer" ? "t3-popover-up" : ""}`} data-overflow=""
            onKeyDown={(event) => { if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); setScripts(false); } }}>
            {actions.map((action) => <button key={action.id} type="button" role="menuitem" title={action.command}
              onClick={() => { setScripts(false); void run(() => send(`${action.command}\n`)); view.current?.focus(); }}>
              <Play size={12} aria-hidden="true" /> <span className="flex-1 truncate">{action.name}</span>
              <code className="max-w-40 truncate text-[0.6875rem] text-faint">{action.command}</code>
            </button>)}
          </div>}
        </span>}
        <button type="button" className="t3-tool" title="Avbryt (Ctrl+C)" aria-label="Avbryt kommandoen" disabled={!session || session.exited || pending}
          onClick={() => session && void run(() => client.interruptTerminal(session.id))}><Square size={12} aria-hidden="true" /></button>
        <button type="button" className="t3-tool" title="Tøm utdata" aria-label="Tøm utdata" disabled={!selected}
          onClick={() => selected && clear(selected)}><Eraser size={13} aria-hidden="true" /></button>
        <button type="button" className="t3-tool" title="Start på nytt" aria-label="Start terminalen på nytt" disabled={!session || pending}
          onClick={() => session && void run(async () => { await close(session); await create(); })}><RotateCw size={13} aria-hidden="true" /></button>
        {onClose && <button type="button" className="t3-tool" title="Skjul bunnterminalen" aria-label="Skjul bunnterminalen" onClick={onClose}>
          <X size={14} aria-hidden="true" /></button>}
      </header>
      {(error || shared.error) && <p role="alert" className="t3-surface-error">{error || shared.error}</p>}
      {!session ? <div className="t3-surface-empty">
        {loaded ? <>
          <SquareTerminal size={20} aria-hidden="true" />
          <p>Ingen terminal er åpen for denne tråden.</p>
          <button type="button" className="t3-chip-button" disabled={pending} onClick={() => void run(() => create())}><Plus size={13} aria-hidden="true" /> Åpne terminal</button>
        </> : "Laster terminaler…"}
      </div> : <div className="t3-term-body">
        <XtermView key={session.id} ref={view} onInput={onInput} onResize={onResize} active={active} autoFocus={active && variant === "panel"}
          ariaLabel={`Terminal ${terminalTabLabel(session, sessions.indexOf(session))} i ${cwdName || session.cwd}`} />
        {session.exited && <p className="t3-term-status" role="status">
          Terminalen er avsluttet{session.exitCode !== null ? ` med kode ${session.exitCode}` : ""}.
          <button type="button" className="t3-chip-button" disabled={pending} onClick={() => void run(async () => { await close(session); await create(); })}>
            <RotateCw size={12} aria-hidden="true" /> Start på nytt</button>
        </p>}
      </div>}
    </section>
  );
}
