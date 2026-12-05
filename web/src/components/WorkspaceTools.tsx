import { useEffect, useRef, useState } from "react";
import { ChevronLeft, File, Folder, Play, Square, X } from "lucide-react";
import type { Project, TerminalSession, Thread, WorkspaceEntry, WorkspaceFile } from "../../../shared/protocol.ts";
import { api, openEventStream } from "../lib/api.ts";
import { actionError, buttonClass, inputClass, outlineButtonClass } from "./SettingsPrimitives.tsx";

export function FileExplorer({ project, thread, onClose }: { project: Project; thread?: Thread | null; onClose: () => void }) {
  const [path, setPath] = useState("");
  const [file, setFile] = useState<string>();
  const [document, setDocument] = useState<WorkspaceFile>();
  const [entries, setEntries] = useState<WorkspaceEntry[]>([]);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);
  const threadId = thread?.id;
  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    setError("");
    const promise = file ? api.readWorkspaceFile(project.id, file, threadId, controller.signal).then(setDocument)
      : api.listWorkspaceFiles(project.id, path, threadId, controller.signal).then(setEntries);
    void promise.catch(failure => { if (!controller.signal.aborted) setError(actionError(failure)); })
      .finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [project.id, threadId, path, file]);

  return <section data-shortcut-scope="" className="flex h-full min-h-0 flex-col border-l border-border bg-sidebar" aria-label="Filutforsker">
    <header className="flex items-center gap-2 border-b border-border p-2">
      <button className={buttonClass} aria-label="Tilbake" disabled={!file && !path} onClick={() => {
        if (file) setFile(undefined); else setPath(path.split("/").slice(0, -1).join("/"));
      }}><ChevronLeft size={16} /></button>
      <h2 className="min-w-0 flex-1 truncate text-sm font-medium" title={file ?? path}>{file ?? (path || "Filutforsker")}</h2>
      <button className={buttonClass} aria-label="Lukk filutforsker" onClick={onClose}><X size={16} /></button>
    </header>
    <div className="min-h-0 flex-1 overflow-auto p-2">
      {error ? <p role="alert" className="text-sm text-danger">{error}</p> : loading ? <p role="status" className="text-sm text-muted">Laster …</p>
        : file && document ? document.kind === "text" ? <>
          {document.truncated && <p className="text-xs text-muted">Viser starten av filen.</p>}
          <pre className="font-mono text-xs">{document.text}</pre>
        </> : <p className="text-sm text-muted">Denne filtypen kan ikke forhåndsvises som tekst.</p>
        : <ul>{entries.map(entry => <li key={entry.relativePath}>
          <button className="flex w-full items-center gap-2 rounded px-2 py-1.5 text-left text-sm hover:bg-hover"
            onClick={() => entry.kind === "dir" ? setPath(entry.relativePath) : setFile(entry.relativePath)}>
            {entry.kind === "dir" ? <Folder size={15} /> : <File size={15} />} <span className="truncate">{entry.name}</span>
          </button>
        </li>)}</ul>}
    </div>
  </section>;
}

const terminalEscapes = /\x1b(?:\[[0-?]*[ -/]*[@-~]|\][^\x07\x1b]*(?:\x07|\x1b\\)|[@-Z\\-_])/g;

export function WorkspaceTerminal({ project, thread, onClose }: { project: Project; thread?: Thread | null; onClose: () => void }) {
  const [session, setSession] = useState<TerminalSession>();
  const [output, setOutput] = useState("");
  const [command, setCommand] = useState("");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const pre = useRef<HTMLPreElement>(null);
  const threadId = thread?.id;
  useEffect(() => {
    let active = true;
    void api.listTerminals(threadId).then(sessions => {
      if (active) setSession(sessions.find(item => item.projectId === project.id && item.threadId === (threadId ?? null) && !item.exited));
    }).catch(failure => { if (active) setError(actionError(failure)); });
    return () => { active = false; };
  }, [project.id, threadId]);

  const id = session?.id;
  useEffect(() => {
    if (!id) return;
    setOutput("");
    const ws = openEventStream({ onStatus: () => {}, onEvent: event => {
      if (event.type === "terminal.output" && event.sessionId === id) {
        setOutput(value => (event.replay ? event.data : value + event.data).slice(-65_536));
      } else if (event.type === "terminal.exit" && event.sessionId === id) {
        setSession(current => current?.id === id ? { ...current, exited: true, exitCode: event.exitCode } : current);
      }
    } });
    ws.setTerminal(id);
    return () => ws.close();
  }, [id]);

  useEffect(() => { if (pre.current) pre.current.scrollTop = pre.current.scrollHeight; }, [output]);

  async function run(action: () => Promise<unknown>) {
    setPending(true);
    setError("");
    try { await action(); }
    catch (failure) { setError(actionError(failure)); }
    finally { setPending(false); }
  }

  return <section data-shortcut-scope="" className="flex h-56 min-h-40 flex-col border-t border-border bg-sidebar" aria-label="Terminal">
    <header className="flex items-center gap-2 border-b border-border px-3 py-1">
      <h2 className="mr-auto text-sm font-medium">Terminal</h2>
      {session && !session.exited ? <>
        <button className={buttonClass} disabled={pending} onClick={() => void run(() => api.interruptTerminal(session.id))}
          title="Avbryt kommando" aria-label="Avbryt kommando"><Square size={13} /></button>
        <button className={buttonClass} disabled={pending} onClick={() => void run(async () => {
          await api.removeTerminal(session.id);
          setSession(undefined);
        })}>Avslutt økt</button>
      </> : <button className={outlineButtonClass} disabled={pending} onClick={() => void run(async () => {
        setSession(await api.createTerminal({ projectId: project.id, ...(threadId && { threadId }) }));
      })}><Play size={13} /> Start økt</button>}
      <button className={buttonClass} aria-label="Skjul terminal" onClick={onClose}><X size={16} /></button>
    </header>
    {error && <p role="alert" className="px-3 text-sm text-danger">{error}</p>}
    <pre ref={pre} aria-label="Terminalutdata" tabIndex={0}
      className="min-h-0 flex-1 overflow-auto whitespace-pre-wrap px-3 py-2 font-mono text-xs">{output.replace(terminalEscapes, "").replace(/\r\n?/g, "\n")}</pre>
    {session?.exited && <p className="px-3 pb-2 text-xs text-muted">Økten er avsluttet{session.exitCode !== null ? ` med kode ${session.exitCode}` : ""}.</p>}
    {session && !session.exited && <form className="flex gap-2 px-3 pb-2" onSubmit={event => {
      event.preventDefault();
      const data = command + "\n";
      void run(async () => { await api.terminalInput(session.id, data); setCommand(""); });
    }}>
      <input className={`${inputClass} flex-1 font-mono`} aria-label="Terminalkommando" value={command} onChange={event => setCommand(event.target.value)} />
      <button className={outlineButtonClass} disabled={pending}>Send</button>
    </form>}
  </section>;
}
