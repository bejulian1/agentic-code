import { useEffect, useId, useState, type FormEvent } from "react";
import type { McpServerConfig, McpServerInput, McpServerPatch, Project, Skill } from "../../../shared/protocol.ts";
import { api } from "../lib/api.ts";
import { McpBrandIcon } from "./BrandIcons.tsx";
import { ModalFrame, PanelSwitch, SettingRow, SettingsCard, actionError, buttonClass, dangerButtonClass,
  inputClass, outlineButtonClass, primaryButtonClass, selectClass } from "./SettingsPrimitives.tsx";

export function ToolsSettings({ projects, disabledSkills }: { projects: readonly Project[]; disabledSkills: readonly string[] }) {
  const [project, setProject] = useState("");
  const [servers, setServers] = useState<McpServerConfig[]>([]);
  const [skills, setSkills] = useState<Skill[]>([]);
  const [editor, setEditor] = useState<McpServerConfig | "new" | null>(null);
  const [remove, setRemove] = useState<McpServerConfig | null>(null);
  const [pending, setPending] = useState(false);
  const [loading, setLoading] = useState(true);
  const [revision, setRevision] = useState(0);
  const [feedback, setFeedback] = useState<{ message: string; error: boolean }>();
  const projectId = project || undefined;

  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    void Promise.all([api.listMcpServers(projectId, controller.signal), api.listSkills(projectId, controller.signal)]).then(([servers, skills]) => {
      if (controller.signal.aborted) return;
      setServers(servers.filter(server => !server.projectId || server.projectId === projectId));
      setSkills(skills);
    }).catch(error => {
      if (!controller.signal.aborted) setFeedback({ message: actionError(error), error: true });
    }).finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [projectId, revision]);

  async function act(action: () => Promise<unknown>) {
    setPending(true);
    setFeedback(undefined);
    try { await action(); }
    catch (error) { setFeedback({ message: actionError(error), error: true }); }
    finally { setPending(false); }
  }

  return <div className="t3-settings-stack">
    <label className="t3-field">Omfang
      <select className={selectClass} value={project} disabled={pending} onChange={event => {
        setFeedback(undefined);
        setProject(event.target.value);
      }}>
        <option value="">Globalt</option>
        {projects.map(({ id, name }) => <option key={id} value={id}>{name}</option>)}
      </select>
    </label>
    {feedback && <p role={feedback.error ? "alert" : "status"} className={feedback.error ? "text-danger" : "text-success"}>{feedback.message}</p>}
    <SettingsCard title="MCP-servere" actions={<button className={outlineButtonClass} disabled={pending} onClick={() => setEditor("new")}>Legg til server</button>}>
      {loading ? <p className="t3-muted" role="status">Laster servere …</p> : <>
        {!servers.length && <p className="t3-muted">Ingen MCP-servere i dette omfanget.</p>}
        {servers.map(server => <SettingRow key={server.id} label={server.name}
          detail={<span className="flex items-center gap-1.5"><McpBrandIcon />{server.transport.toUpperCase()} · {server.projectId ? "Prosjekt" : "Globalt"}</span>}>
          <PanelSwitch label={`Aktiver ${server.name}`} checked={server.enabled} disabled={pending}
            onChange={enabled => void act(async () => {
              const saved = await api.updateMcpServer(server.id, { enabled });
              setServers(current => current.map(entry => entry.id === saved.id ? saved : entry));
            })} />
          <button className={buttonClass} disabled={pending} onClick={() => void act(async () => {
            const result = await api.testMcpServer(server.id);
            setFeedback({ error: !result.ok, message: result.message });
          })}>Test</button>
          <button className={buttonClass} disabled={pending} onClick={() => setEditor(server)}>Rediger</button>
          <button className={buttonClass} disabled={pending} onClick={() => setRemove(server)}>Fjern</button>
        </SettingRow>)}
      </>}
    </SettingsCard>
    <SettingsCard title="Ferdigheter">
      {loading ? <p className="t3-muted">Laster ferdigheter …</p> : !skills.length ? <p className="t3-muted">Fant ingen ferdigheter.</p> :
        skills.map(skill => <SettingRow key={skill.id} label={skill.name} detail={skill.description || (skill.scope === "project" ? "Prosjekt" : "Globalt")}>
          <PanelSwitch label={`Aktiver ${skill.name}`} checked={skill.enabled} disabled={pending} onChange={enabled => void act(async () => {
            const next = new Set(disabledSkills);
            if (enabled) next.delete(skill.id); else next.add(skill.id);
            await api.updateDisabledSkills([...next]);
            setSkills(current => current.map(entry => entry.id === skill.id ? { ...entry, enabled } : entry));
          })} />
        </SettingRow>)}
    </SettingsCard>
    {editor && <McpServerEditor server={editor === "new" ? undefined : editor} projectId={projectId} close={() => setEditor(null)}
      saved={() => { setEditor(null); setRevision(current => current + 1); }} />}
    {remove && <ModalFrame title="Fjern MCP-server?" onClose={() => { if (!pending) setRemove(null); }} widthClass="max-w-md">
      <div className="grid gap-4 p-5">
        <p>Fjern «{remove.name}» og de tilhørende lagrede hemmelighetene.</p>
        {feedback?.error && <p role="alert" className="text-danger">{feedback.message}</p>}
        <div className="t3-panel-actions">
          <button className={outlineButtonClass} disabled={pending} onClick={() => setRemove(null)}>Avbryt</button>
          <button className={dangerButtonClass} disabled={pending} onClick={() => void act(async () => {
            await api.removeMcpServer(remove.id);
            setRemove(null);
            setRevision(current => current + 1);
          })}>Fjern server</button>
        </div>
      </div>
    </ModalFrame>}
  </div>;
}

interface SecretRow { id: number; name: string; value: string; savedName?: string }

function McpServerEditor({ server, projectId, close, saved }: {
  server?: McpServerConfig; projectId?: string; close: () => void; saved: () => void;
}) {
  const [name, setName] = useState(server?.name ?? "");
  const [transport, setTransport] = useState<McpServerInput["transport"]>(server?.transport ?? "stdio");
  const [command, setCommand] = useState(server?.command ?? "");
  const [url, setUrl] = useState(server?.url ?? "");
  const [args, setArgs] = useState(server?.args?.join("\n") ?? "");
  const [env, setEnv] = useState(() => rows(server?.env));
  const [headers, setHeaders] = useState(() => rows(server?.headers));
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const id = useId();
  const local = transport === "stdio";
  const values = local ? env : headers;
  const setValues = local ? setEnv : setHeaders;

  function rows(values?: McpServerConfig["env"]): SecretRow[] {
    return Object.keys(values ?? {}).map((name, id) => ({ id, name, value: "", savedName: name }));
  }

  async function submit(event: FormEvent) {
    event.preventDefault();
    setError("");
    const keep: string[] = [];
    const updates: Array<[string, string]> = [];
    const seen = new Set<string>();
    for (const row of values) {
      const key = row.name.trim();
      if (!key && !row.value) continue;
      const normalizedKey = local ? key : key.toLowerCase();
      if (!key || seen.has(normalizedKey) || (!row.value && key !== row.savedName)) {
        setError("Oppgi unike navn og verdier for alle nye eller endrede rader.");
        return;
      }
      seen.add(normalizedKey);
      if (row.value) updates.push([key, row.value]);
      else keep.push(key);
    }
    const input: McpServerInput = { name, transport, ...(local
      ? { command, args: args.split(/\r?\n/).filter(Boolean), env: Object.fromEntries(updates) }
      : { url, headers: Object.fromEntries(updates) }) };
    const patch: McpServerPatch = { ...input, ...(local ? { keepEnv: keep } : { keepHeaders: keep }) };
    setPending(true);
    try {
      if (server) await api.updateMcpServer(server.id, patch);
      else await api.addMcpServer({ ...input, projectId: projectId ?? null });
      saved();
    } catch (failure) { setError(actionError(failure)); }
    finally { setPending(false); }
  }

  return <ModalFrame title={server ? "Rediger MCP-server" : "Legg til MCP-server"} onClose={() => { if (!pending) close(); }} widthClass="max-w-xl">
    <form className="t3-settings-stack max-h-[72dvh] overflow-y-auto p-5" onSubmit={event => void submit(event)}>
      <label className="t3-field">Navn<input autoFocus className={inputClass} value={name} required onChange={event => setName(event.target.value)} /></label>
      <label className="t3-field">Transport<select className={selectClass} value={transport} onChange={event => setTransport(event.target.value as typeof transport)}>
        <option value="stdio">Kommando (stdio)</option><option value="http">HTTP</option><option value="sse">SSE</option>
      </select></label>
      {local ? <>
        <label className="t3-field">Kommando<input className={inputClass} value={command} required onChange={event => setCommand(event.target.value)} /></label>
        <label className="t3-field">Argumenter, ett per linje<textarea className={inputClass} rows={3} value={args} onChange={event => setArgs(event.target.value)} /></label>
      </> : <label className="t3-field">Nettadresse<input className={inputClass} value={url} type="url" required onChange={event => setUrl(event.target.value)} /></label>}
      <fieldset className="grid gap-2">
        <legend className="mb-2 text-sm font-medium">{local ? "Miljøvariabler" : "HTTP-hoder"}</legend>
        {values.map(row => <div key={row.id} className="flex flex-wrap items-end gap-2">
          <label className="t3-field min-w-24 flex-1" htmlFor={`${id}-name-${row.id}`}>Navn
            <input id={`${id}-name-${row.id}`} className={inputClass} value={row.name} onChange={event => {
              const name = event.target.value;
              setValues(current => current.map(entry => entry.id === row.id ? { ...entry, name } : entry));
            }} />
          </label>
          <label className="t3-field min-w-32 flex-1">Hemmelig verdi
            <input type="password" autoComplete="new-password" className={inputClass} value={row.value}
              placeholder={row.savedName === row.name ? "Lagret. Skriv for å erstatte." : undefined} onChange={event => {
                const value = event.target.value;
                setValues(current => current.map(entry => entry.id === row.id ? { ...entry, value } : entry));
              }} />
          </label>
          <button className={buttonClass} type="button" onClick={() => setValues(current => current.filter(entry => entry.id !== row.id))}>Fjern</button>
        </div>)}
        <button className={outlineButtonClass} type="button" onClick={() => setValues(current =>
          [...current, { id: (current.at(-1)?.id ?? -1) + 1, name: "", value: "" }])}>{local ? "Legg til variabel" : "Legg til hode"}</button>
      </fieldset>
      {error && <p role="alert" className="text-danger">{error}</p>}
      <div className="t3-panel-actions">
        <button className={buttonClass} type="button" disabled={pending} onClick={close}>Avbryt</button>
        <button className={primaryButtonClass} disabled={pending}>Lagre server</button>
      </div>
    </form>
  </ModalFrame>;
}
