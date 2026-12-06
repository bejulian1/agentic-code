import { useEffect, useId, useMemo, useState, type FormEvent } from "react";
import { ChevronRight, CircleAlert, CircleCheck, FileJson, Info, LoaderCircle, TriangleAlert, Upload, X } from "lucide-react";
import type { McpServerConfig, McpServerInput, McpServerPatch, McpServerTestResult, Project, Skill } from "../../../shared/protocol.ts";
import { api, ApiRequestError } from "../lib/api.ts";
import { existingMcpServer, parseMcpImport, transportLabel } from "../lib/mcp-import.ts";
import { MCP_SERVERS_CHANGED_EVENT } from "../lib/mcp-status.ts";
import { McpBrandIcon } from "./BrandIcons.tsx";
import { ModalFrame, PanelSwitch, SettingRow, SettingsCard, actionError, buttonClass, dangerButtonClass,
  inputClass, outlineButtonClass, primaryButtonClass, selectClass } from "./SettingsPrimitives.tsx";

/** Custom MCP servers only reach agents in these modes; «Spør først» and plan mode pause them for safety. */
export const MCP_ACTIVE_MODES_HINT = "Egne MCP-servere er aktive i Automatisk og Full tilgang. I Spør først og Planmodus settes de på pause av sikkerhetshensyn.";
export const MCP_TRANSPORT_HINTS: Record<McpServerInput["transport"], string> = {
  stdio: "Fungerer med Antigravity, Claude, Codex og Pi.",
  http: "Streamable HTTP fungerer med Antigravity, Claude, Codex og Pi.",
  sse: "SSE brukes bare av ACP-agenter og Claude. Codex og Pi hopper over serveren – velg Streamable HTTP om mulig.",
};

export function ToolsSettings({ projects, disabledSkills }: { projects: readonly Project[]; disabledSkills: readonly string[] }) {
  const [project, setProject] = useState("");
  const [servers, setServers] = useState<McpServerConfig[]>([]);
  const [skills, setSkills] = useState<Skill[]>([]);
  const [editor, setEditor] = useState<McpServerConfig | "new" | null>(null);
  const [importer, setImporter] = useState<{ text: string; notice?: string } | null>(null);
  const [remove, setRemove] = useState<McpServerConfig | null>(null);
  const [pending, setPending] = useState(false);
  const [loading, setLoading] = useState(true);
  const [revision, setRevision] = useState(0);
  const [feedback, setFeedback] = useState<{ message: string; error: boolean }>();
  const [results, setResults] = useState<Record<string, McpServerTestResult>>({});
  const [testing, setTesting] = useState<ReadonlySet<string>>(new Set());
  const projectId = project || undefined;
  const projectName = projects.find(({ id }) => id === projectId)?.name;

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

  // The composer's «MCP · N» pill refreshes after every change made here.
  useEffect(() => { if (!loading) window.dispatchEvent(new Event(MCP_SERVERS_CHANGED_EVENT)); }, [servers, loading]);

  async function act(action: () => Promise<unknown>) {
    setPending(true);
    setFeedback(undefined);
    try { await action(); }
    catch (error) { setFeedback({ message: actionError(error), error: true }); }
    finally { setPending(false); }
  }

  async function test(server: McpServerConfig) {
    setTesting(current => new Set(current).add(server.id));
    try {
      const result = await api.testMcpServer(server.id);
      setResults(current => ({ ...current, [server.id]: result }));
    } catch (error) {
      setResults(current => ({ ...current, [server.id]: { ok: false, message: actionError(error) } }));
    } finally {
      setTesting(current => { const next = new Set(current); next.delete(server.id); return next; });
    }
  }

  /** «Hent fra .mcp.json»: pre-fills the import dialog from the chosen project's file. */
  function loadProjectFile() {
    if (!projectId) return;
    void act(async () => {
      try {
        const file = await api.readWorkspaceFile(projectId, ".mcp.json");
        if (file.kind !== "text" || file.text === undefined) throw new Error("«.mcp.json» kunne ikke leses som tekst.");
        setImporter({ text: file.text, notice: `Hentet fra .mcp.json i ${projectName ?? "prosjektet"}. Serverne lagres for dette prosjektet.` });
      } catch (error) {
        if (error instanceof ApiRequestError && error.status === 404) {
          setFeedback({ error: false, message: `Fant ingen .mcp.json i ${projectName ?? "prosjektet"}. Lim inn JSON med «Importer JSON» i stedet.` });
        } else throw error;
      }
    });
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
    <McpModesBanner />
    {feedback && <p role={feedback.error ? "alert" : "status"} className={feedback.error ? "text-danger" : "t3-muted"}>{feedback.message}</p>}
    <SettingsCard title="MCP-servere" actions={<div className="flex flex-wrap justify-end gap-2">
      {projectId && <button className={buttonClass} disabled={pending} onClick={loadProjectFile}
        title="Les .mcp.json fra prosjektmappen og forhåndsvis serverne"><FileJson size={15} aria-hidden="true" />Hent fra .mcp.json</button>}
      <button className={buttonClass} disabled={pending} onClick={() => setImporter({ text: "" })}><Upload size={15} aria-hidden="true" />Importer JSON</button>
      <button className={outlineButtonClass} disabled={pending} onClick={() => setEditor("new")}>Legg til server</button>
    </div>}>
      {loading ? <p className="t3-muted" role="status">Laster servere …</p> : <>
        {!servers.length && <p className="t3-muted">Ingen MCP-servere i dette omfanget.</p>}
        {servers.map(server => <div key={server.id} className="t3-mcp-server" data-mcp-server={server.name}>
          <SettingRow label={server.name}
            detail={<span className="flex flex-wrap items-center gap-1.5"><McpBrandIcon />{transportLabel(server.transport)} · {server.projectId ? "Prosjekt" : "Globalt"}
              {server.transport === "sse" && <span className="t3-tag" title={MCP_TRANSPORT_HINTS.sse}>Kun ACP/Claude</span>}</span>}>
            <PanelSwitch label={`Aktiver ${server.name}`} checked={server.enabled} disabled={pending}
              onChange={enabled => void act(async () => {
                const saved = await api.updateMcpServer(server.id, { enabled });
                setServers(current => current.map(entry => entry.id === saved.id ? saved : entry));
              })} />
            <button className={buttonClass} disabled={pending || testing.has(server.id)} aria-busy={testing.has(server.id) || undefined}
              onClick={() => void test(server)}>
              {testing.has(server.id) ? <><LoaderCircle size={14} aria-hidden="true" className="motion-safe:animate-spin" />Tester …</> : "Test"}
            </button>
            <button className={buttonClass} disabled={pending} onClick={() => setEditor(server)}>Rediger</button>
            <button className={buttonClass} disabled={pending} onClick={() => setRemove(server)}>Fjern</button>
          </SettingRow>
          {results[server.id] && <McpTestResultView result={results[server.id]} onDismiss={() => setResults(current => {
            const { [server.id]: _removed, ...rest } = current;
            return rest;
          })} />}
        </div>)}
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
    {importer && <McpImportDialog initialText={importer.text} notice={importer.notice} servers={servers} projectId={projectId}
      scopeLabel={projectName ? `prosjektet ${projectName}` : "globalt omfang"} close={() => setImporter(null)}
      partial={() => setRevision(current => current + 1)}
      imported={count => {
        setImporter(null);
        setFeedback({ error: false, message: count === 1 ? "Importerte 1 MCP-server." : `Importerte ${count} MCP-servere.` });
        setRevision(current => current + 1);
      }} />}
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

/** «Når er MCP aktiv?»: which permission modes pass custom servers on to agents. */
export function McpModesBanner() {
  return <div className="t3-mcp-banner" role="note">
    <Info size={15} aria-hidden="true" className="mt-0.5 shrink-0" />
    <div className="min-w-0">
      <p><strong>Når er MCP aktiv?</strong> {MCP_ACTIVE_MODES_HINT}</p>
      <p className="t3-muted">Velg tillatelser i meldingsfeltet. stdio og Streamable HTTP fungerer med alle agenter; SSE hoppes over av Codex og Pi.</p>
    </div>
  </div>;
}

/** Per-server «Test» result: status, server name/version, tool count and the tools themselves. */
export function McpTestResultView({ result, onDismiss }: { result: McpServerTestResult; onDismiss?: () => void }) {
  const state = !result.ok ? "error" : result.warning ? "warning" : "ok";
  const label = state === "error" ? "Feilet" : state === "warning" ? "Svarte" : "Tilkoblet";
  const Icon = state === "error" ? CircleAlert : state === "warning" ? TriangleAlert : CircleCheck;
  const tools = result.tools ?? [];
  const server = [result.serverName, result.serverVersion && `v${result.serverVersion.replace(/^v/i, "")}`].filter(Boolean).join(" ");
  return <div className="t3-mcp-result" data-state={state} role={result.ok ? "status" : "alert"}>
    <div className="t3-mcp-result-head">
      <span className="t3-mcp-result-badge"><Icon size={12} aria-hidden="true" />{label}</span>
      {server && <span className="t3-mcp-result-server">{server}</span>}
      {result.tools && <span className="t3-muted">{tools.length} verktøy</span>}
      {result.status !== undefined && <span className="t3-muted">HTTP {result.status}</span>}
      {onDismiss && <button type="button" className="t3-mcp-result-close" aria-label="Skjul testresultatet" onClick={onDismiss}><X size={13} aria-hidden="true" /></button>}
    </div>
    <p className="t3-mcp-result-message">{result.message}</p>
    {result.warning && <p className="t3-mcp-result-warning">{result.warning}</p>}
    {tools.length > 0 && <details className="t3-mcp-tools">
      <summary><ChevronRight size={13} aria-hidden="true" className="t3-mcp-tools-chevron" />Vis verktøy ({tools.length})</summary>
      <ul aria-label="Verktøy fra serveren">
        {tools.map(tool => <li key={tool.name} title={tool.description ?? tool.name}>
          <code>{tool.name}</code>{tool.description && <span>{tool.description}</span>}
        </li>)}
      </ul>
    </details>}
  </div>;
}

/** «Importer JSON»: paste a config (or one read from .mcp.json), preview it and save every server in the vault. */
function McpImportDialog({ initialText, notice, servers, projectId, scopeLabel, close, imported, partial }: {
  initialText: string; notice?: string; servers: readonly McpServerConfig[]; projectId?: string; scopeLabel: string;
  close: () => void; imported: (count: number) => void;
  /** Some servers were saved: reload the list so a retry updates them instead of adding duplicates. */
  partial: () => void;
}) {
  const [text, setText] = useState(initialText);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const parsed = useMemo(() => parseMcpImport(text), [text]);
  const count = parsed.servers.length;
  const textId = useId();

  async function run() {
    setPending(true);
    setError("");
    const failures: string[] = [];
    let done = 0;
    for (const { input } of parsed.servers) {
      try {
        const existing = existingMcpServer(servers, input.name, projectId);
        if (existing) await api.updateMcpServer(existing.id, input);
        else await api.addMcpServer({ ...input, projectId: projectId ?? null });
        done++;
      } catch (failure) {
        failures.push(`${input.name}: ${actionError(failure)}`);
      }
    }
    setPending(false);
    if (!failures.length) imported(done);
    else {
      setError(`${done ? `${done} importert. ` : ""}Feilet: ${failures.join(" · ")}`);
      if (done) partial();
    }
  }

  return <ModalFrame title="Importer MCP-servere fra JSON" onClose={() => { if (!pending) close(); }} widthClass="max-w-2xl">
    <div className="t3-settings-stack max-h-[76dvh] overflow-y-auto p-5">
      {notice && <p className="t3-muted" role="status">{notice}</p>}
      <label className="t3-field" htmlFor={textId}>JSON
        <textarea id={textId} data-modal-initial="" className={`${inputClass} font-mono text-xs`} rows={9} spellCheck={false} value={text}
          placeholder={'{\n  "mcpServers": {\n    "filsystem": { "command": "npx", "args": ["-y", "@modelcontextprotocol/server-filesystem", "."] },\n    "dokumentasjon": { "type": "http", "url": "https://example.com/mcp" }\n  }\n}'}
          onChange={event => setText(event.target.value)} />
      </label>
      <p className="t3-muted text-xs">Godtar «mcpServers» fra .mcp.json og Claude Desktop, et kart med navn → server eller ett serverobjekt med «name».
        Hemmelige verdier lagres kryptert. Serverne lagres i {scopeLabel}; en server med samme navn der blir oppdatert.</p>
      {parsed.error && <p role="alert" className="text-danger">{parsed.error}</p>}
      {count > 0 && <ul className="t3-mcp-import-preview" aria-label="Forhåndsvisning">
        {parsed.servers.map(({ input, envCount, headerCount, warnings }) => <li key={input.name}>
          <div className="flex flex-wrap items-center gap-1.5">
            <McpBrandIcon /><strong className="min-w-0 [overflow-wrap:anywhere]">{input.name}</strong>
            <span className="t3-tag">{transportLabel(input.transport)}</span>
            <span className="t3-tag">{existingMcpServer(servers, input.name, projectId) ? "Oppdateres" : "Ny"}</span>
            {input.enabled === false && <span className="t3-tag">Deaktivert</span>}
          </div>
          <p className="t3-muted text-xs [overflow-wrap:anywhere]">
            {input.transport === "stdio" ? [input.command, ...(input.args ?? [])].join(" ") : input.url}
            {" · "}{input.transport === "stdio" ? `${envCount} miljøvariabler` : `${headerCount} HTTP-hoder`}
          </p>
          {warnings.map(warning => <p key={warning} className="t3-mcp-result-warning text-xs">{warning}</p>)}
        </li>)}
      </ul>}
      {parsed.warnings.length > 0 && <ul className="grid gap-1" aria-label="Advarsler">
        {parsed.warnings.map(warning => <li key={warning} className="t3-mcp-result-warning text-xs">{warning}</li>)}
      </ul>}
      {error && <p role="alert" className="text-danger">{error}</p>}
      <div className="t3-panel-actions">
        <button className={buttonClass} type="button" disabled={pending} onClick={close}>Avbryt</button>
        <button className={primaryButtonClass} type="button" disabled={pending || !count} onClick={() => void run()}>
          {pending ? "Importerer …" : count === 1 ? "Importer 1 server" : `Importer ${count} servere`}
        </button>
      </div>
    </div>
  </ModalFrame>;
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
        <option value="stdio">Kommando (stdio)</option><option value="http">Streamable HTTP</option><option value="sse">SSE (eldre)</option>
      </select>
        <span className="t3-mcp-transport-hint" data-transport={transport}>{MCP_TRANSPORT_HINTS[transport]}</span>
      </label>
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
