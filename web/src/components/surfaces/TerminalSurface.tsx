import { useEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import { Eraser, FolderClosed, Play, Plus, RotateCw, Square, SquareTerminal, X } from "lucide-react";
import type { ProjectAction, TerminalSession } from "../../../../shared/protocol.ts";
import { openEventStream } from "../../lib/api.ts";
import { parseAnsi, type AnsiStyle } from "../../lib/ansi.ts";
import { useAppStore } from "../../state/store.tsx";
import { actionError } from "../SettingsPrimitives.tsx";

const BUFFER_LIMIT = 200_000;

function styleFor(style: AnsiStyle): CSSProperties | undefined {
  if (!Object.keys(style).length) return undefined;
  const fg = style.inverse ? style.bg ?? "var(--term-bg)" : style.fg;
  const bg = style.inverse ? style.fg ?? "var(--term-fg)" : style.bg;
  return {
    color: fg, backgroundColor: bg, fontWeight: style.bold ? 650 : undefined, opacity: style.dim ? 0.7 : undefined,
    fontStyle: style.italic ? "italic" : undefined, textDecoration: style.underline ? "underline" : undefined,
  };
}

/** Renders ANSI output as styled text spans. Output is never parsed as HTML. */
export function AnsiOutput({ text }: { text: string }) {
  const lines = useMemo(() => parseAnsi(text), [text]);
  return <>{lines.map((line, index) => <div key={index} className="t3-term-line">
    {line.length ? line.map((segment, at) => <span key={at} style={styleFor(segment.style)}>{segment.text}</span>) : "​"}
  </div>)}</>;
}

/**
 * Persistent shells for the thread: sessions survive tab switches and reloads (the server keeps them and
 * replays recent output), with session tabs, Ctrl+C, restart, clear and one-click project scripts.
 */
export function TerminalSurface({ projectId, threadId, actions, active }: {
  projectId: string; threadId?: string; actions: readonly ProjectAction[]; active: boolean;
}) {
  const { client } = useAppStore();
  const [sessions, setSessions] = useState<TerminalSession[]>([]);
  const [selected, setSelected] = useState<string | null>(null);
  const [buffers, setBuffers] = useState<Record<string, string>>({});
  const [command, setCommand] = useState("");
  const [history, setHistory] = useState<string[]>([]);
  const [historyAt, setHistoryAt] = useState(-1);
  const [error, setError] = useState("");
  const [pending, setPending] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const [scripts, setScripts] = useState(false);
  const output = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const stick = useRef(true);
  const session = sessions.find((entry) => entry.id === selected) ?? null;

  useEffect(() => {
    let alive = true;
    setLoaded(false);
    void client.listTerminals(threadId).then((list) => {
      if (!alive) return;
      const mine = list.filter((entry) => entry.projectId === projectId && entry.threadId === (threadId ?? null));
      setSessions(mine);
      setSelected((current) => current && mine.some((entry) => entry.id === current) ? current : mine.find((entry) => !entry.exited)?.id ?? mine[0]?.id ?? null);
    }).catch((failure) => { if (alive) setError(actionError(failure)); })
      .finally(() => { if (alive) setLoaded(true); });
    return () => { alive = false; };
  }, [client, projectId, threadId]);

  useEffect(() => {
    if (!selected) return;
    const id = selected;
    const stream = openEventStream({ onStatus: () => {}, onEvent: (event) => {
      if (event.type === "terminal.output" && event.sessionId === id) {
        setBuffers((current) => ({ ...current, [id]: (event.replay ? event.data : (current[id] ?? "") + event.data).slice(-BUFFER_LIMIT) }));
      } else if (event.type === "terminal.exit" && event.sessionId === id) {
        setSessions((current) => current.map((entry) => entry.id === id ? { ...entry, exited: true, exitCode: event.exitCode, signal: event.signal } : entry));
      }
    } });
    stream.setTerminal(id);
    return () => stream.close();
  }, [selected]);

  useEffect(() => {
    const node = output.current;
    if (node && stick.current) node.scrollTop = node.scrollHeight;
  }, [buffers, selected]);

  useEffect(() => { if (active && session && !session.exited) input.current?.focus({ preventScroll: true }); }, [active, session?.id]);

  // Launching the Terminal surface opens a shell right away, like T3; only once per mount so closing the last
  // session leaves the «Åpne terminal» state instead of respawning.
  const autoStarted = useRef(false);
  useEffect(() => {
    if (!loaded || !active || autoStarted.current || sessions.length || error) return;
    autoStarted.current = true;
    void run(() => create());
  }, [loaded, active, sessions.length, error]);

  async function run(action: () => Promise<unknown>) {
    setPending(true);
    setError("");
    try { await action(); }
    catch (failure) { setError(actionError(failure)); }
    finally { setPending(false); }
  }

  async function create(initial?: string) {
    const created = await client.createTerminal({ projectId, ...(threadId && { threadId }), ...(initial && { command: initial }) });
    setSessions((current) => [...current, created]);
    setSelected(created.id);
    return created;
  }

  async function send(text: string, target = session) {
    const live = target && !target.exited ? target : await create();
    await client.terminalInput(live.id, text);
  }

  async function close(entry: TerminalSession) {
    if (!entry.exited) await client.removeTerminal(entry.id).catch(() => {});
    setSessions((current) => {
      const rest = current.filter((item) => item.id !== entry.id);
      if (selected === entry.id) setSelected(rest.at(-1)?.id ?? null);
      return rest;
    });
    setBuffers(({ [entry.id]: _removed, ...rest }) => rest);
  }

  const text = selected ? buffers[selected] ?? "" : "";
  const cwdName = session?.cwd.split(/[\\/]/).filter(Boolean).at(-1) ?? "";

  return (
    <section className="t3-terminal-surface" aria-label="Terminal">
      <header className="t3-surface-toolbar">
        <div role="tablist" aria-label="Terminaløkter" className="t3-term-tabs">
          {sessions.map((entry, index) => <span key={entry.id} className="t3-term-tab" data-active={entry.id === selected || undefined}>
            <button type="button" role="tab" aria-selected={entry.id === selected} onClick={() => setSelected(entry.id)}
              title={`${entry.shell} · ${entry.cwd}`}>
              <SquareTerminal size={12} aria-hidden="true" /> {entry.shell.split("/").at(-1) || "shell"} {index + 1}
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
        {session && <span className="t3-cwd-badge" title={session.cwd}><FolderClosed size={12} aria-hidden="true" />{cwdName}</span>}
        {actions.length > 0 && <span className="relative">
          <button type="button" className="t3-chip-button" aria-expanded={scripts} aria-haspopup="menu" onClick={() => setScripts(!scripts)}>
            <Play size={12} aria-hidden="true" /> Skript
          </button>
          {scripts && <div role="menu" aria-label="Prosjektskript" className="t3-popover-menu t3-popover-right" data-overflow=""
            onKeyDown={(event) => { if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); setScripts(false); } }}>
            {actions.map((action) => <button key={action.id} type="button" role="menuitem" title={action.command}
              onClick={() => { setScripts(false); void run(() => send(`${action.command}\n`)); }}>
              <Play size={12} aria-hidden="true" /> <span className="flex-1 truncate">{action.name}</span>
              <code className="max-w-40 truncate text-[0.6875rem] text-faint">{action.command}</code>
            </button>)}
          </div>}
        </span>}
        <button type="button" className="t3-tool" title="Avbryt (Ctrl+C)" aria-label="Avbryt kommandoen" disabled={!session || session.exited || pending}
          onClick={() => session && void run(() => client.interruptTerminal(session.id))}><Square size={12} aria-hidden="true" /></button>
        <button type="button" className="t3-tool" title="Tøm utdata" aria-label="Tøm utdata" disabled={!selected}
          onClick={() => selected && setBuffers((current) => ({ ...current, [selected]: "" }))}><Eraser size={13} aria-hidden="true" /></button>
        <button type="button" className="t3-tool" title="Start på nytt" aria-label="Start terminalen på nytt" disabled={!session || pending}
          onClick={() => session && void run(async () => { await close(session); await create(); })}><RotateCw size={13} aria-hidden="true" /></button>
      </header>
      {error && <p role="alert" className="t3-surface-error">{error}</p>}
      {!session ? <div className="t3-surface-empty">
        {loaded ? <>
          <SquareTerminal size={20} aria-hidden="true" />
          <p>Ingen terminal er åpen for denne tråden.</p>
          <button type="button" className="t3-chip-button" disabled={pending} onClick={() => void run(() => create())}><Plus size={13} aria-hidden="true" /> Åpne terminal</button>
        </> : "Laster terminaler…"}
      </div> : <>
        <div ref={output} className="t3-term-output" role="log" aria-label="Terminalutdata" aria-live="off" tabIndex={0}
          onScroll={(event) => { const node = event.currentTarget; stick.current = node.scrollHeight - node.scrollTop - node.clientHeight < 40; }}
          onClick={() => { if (!window.getSelection()?.toString()) input.current?.focus({ preventScroll: true }); }}>
          <AnsiOutput text={text} />
          {session.exited && <p className="t3-term-status">Terminalen er avsluttet{session.exitCode !== null ? ` med kode ${session.exitCode}` : ""}.</p>}
        </div>
        {!session.exited && <form className="t3-term-input" onSubmit={(event) => {
          event.preventDefault();
          const value = command;
          if (value.trim()) setHistory((current) => [...current.filter((entry) => entry !== value), value].slice(-50));
          setHistoryAt(-1);
          setCommand("");
          stick.current = true;
          void run(() => send(`${value}\n`));
        }}>
          <span aria-hidden="true" className="t3-term-prompt">❯</span>
          <input ref={input} value={command} aria-label="Terminalkommando" spellCheck={false} autoComplete="off" autoCapitalize="off"
            placeholder="Skriv en kommando og trykk Enter" onChange={(event) => setCommand(event.target.value)}
            onKeyDown={(event) => {
              if (event.ctrlKey && event.key.toLowerCase() === "c" && !window.getSelection()?.toString()) {
                event.preventDefault();
                void run(() => client.interruptTerminal(session.id));
              } else if (event.ctrlKey && event.key.toLowerCase() === "l") {
                event.preventDefault();
                setBuffers((current) => ({ ...current, [session.id]: "" }));
              } else if (event.key === "ArrowUp" && history.length) {
                event.preventDefault();
                const next = historyAt < 0 ? history.length - 1 : Math.max(0, historyAt - 1);
                setHistoryAt(next);
                setCommand(history[next]);
              } else if (event.key === "ArrowDown" && historyAt >= 0) {
                event.preventDefault();
                const next = historyAt + 1;
                setHistoryAt(next >= history.length ? -1 : next);
                setCommand(next >= history.length ? "" : history[next]);
              }
            }} />
        </form>}
      </>}
    </section>
  );
}
