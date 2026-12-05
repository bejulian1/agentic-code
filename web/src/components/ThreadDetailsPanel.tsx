import { useEffect, useState, type FormEvent } from "react";
import type { AgentStatus, DelegateTaskRequest, ThreadDetails } from "../../../shared/protocol.ts";
import { api } from "../lib/api.ts";
import { actionError, buttonClass, inputClass, ModalFrame, outlineButtonClass, primaryButtonClass, selectClass } from "./SettingsPrimitives.tsx";

const statusLabels = { running: "Pågår", done: "Ferdig", error: "Feilet", stopped: "Stoppet" } as const;

export function ThreadDetailsPanel({ threadId, agents, onClose, onSelect }: {
  threadId: string; agents: readonly AgentStatus[]; onClose: () => void; onSelect: (id: string) => void;
}) {
  const [details, setDetails] = useState<ThreadDetails>();
  const [task, setTask] = useState("");
  const [agentId, setAgentId] = useState("");
  const [modelId, setModelId] = useState("");
  const [isolation, setIsolation] = useState<DelegateTaskRequest["isolation"]>("shared");
  const [error, setError] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const enabled = agents.filter(agent => agent.enabled && agent.ready && agent.installed);
  const agent = enabled.find(agent => agent.id === agentId);

  useEffect(() => {
    let active = true;
    let timer: ReturnType<typeof setTimeout>;
    async function refresh() {
      try {
        const data = await api.getThreadDetails(threadId);
        if (active) setDetails(data);
      } catch (failure) { if (active) setError(actionError(failure)); }
      finally { if (active) timer = setTimeout(refresh, 3000); }
    }
    void refresh();
    return () => { active = false; clearTimeout(timer); };
  }, [threadId]);

  async function delegate(event: FormEvent) {
    event.preventDefault();
    if (!task.trim() || submitting) return;
    setSubmitting(true);
    setError("");
    try {
      await api.delegateTask(threadId, { task, isolation, clientRequestId: crypto.randomUUID(),
        ...(agentId && { target: { agentId, modelId: modelId || null } }) });
      setTask("");
      setDetails(await api.getThreadDetails(threadId));
    } catch (failure) { setError(actionError(failure)); }
    finally { setSubmitting(false); }
  }

  return <ModalFrame title="Tråddetaljer" widthClass="max-w-xl" onClose={onClose}>
    <div className="t3-settings-stack max-h-[75dvh] overflow-auto p-5">
      {error && <p role="alert" className="text-sm text-danger">{error}</p>}
      {!details && !error && <p role="status" className="text-sm text-muted">Henter tråddetaljer …</p>}
      {details && <>
        {details.parentThreadId && <button className={outlineButtonClass} onClick={() => onSelect(details.parentThreadId!)}>Åpne den overordnede tråden</button>}
        <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-sm">
          <dt>Leverandør</dt><dd>{agents.find(agent => agent.id === details.agentId)?.name ?? details.agentId}</dd>
          {details.modelId && <><dt>Modell</dt><dd>{details.modelId}</dd></>}
          {details.branch && <><dt>Gren</dt><dd className="break-all font-mono">{details.branch}</dd></>}
          {details.worktreePath && <><dt>Arbeidstre</dt><dd className="break-all font-mono">{details.worktreePath}</dd></>}
          <dt>Sjekkpunkter</dt><dd>{details.checkpoints.length}</dd>
          <dt>Token inn / ut</dt><dd>{details.usage.inputTokens.toLocaleString("nb-NO")} / {details.usage.outputTokens.toLocaleString("nb-NO")}</dd>
        </dl>
        {!!details.children.length && <ul className="divide-y divide-border rounded-lg border border-border">
          {details.children.map(child => <li key={child.taskId} className="flex items-center gap-2 p-2 text-sm">
            <button className={buttonClass} onClick={() => onSelect(child.childThreadId)}>{child.title}</button>
            <span className="ml-auto text-xs text-muted">{child.awaitingApproval ? "Venter på godkjenning" : statusLabels[child.status]}</span>
          </li>)}
        </ul>}
        <form className="grid gap-3 border-t border-border pt-4" onSubmit={event => void delegate(event)}>
          <label className="t3-field">Oppgave til underagent
            <textarea className={inputClass} required rows={3} maxLength={256_000} value={task} onChange={event => setTask(event.target.value)} />
          </label>
          <div className="grid gap-2 sm:grid-cols-2">
            <label className="t3-field">Leverandør<select className={selectClass} value={agentId} onChange={event => { setAgentId(event.target.value); setModelId(""); }}>
              <option value="">Bruk trådens leverandør</option>
              {enabled.map(agent => <option key={agent.id} value={agent.id}>{agent.name}</option>)}
            </select></label>
            <label className="t3-field">Arbeidsområde<select className={selectClass} value={isolation} onChange={event => setIsolation(event.target.value === "worktree" ? "worktree" : "shared")}>
              <option value="shared">Del arbeidsområdet</option><option value="worktree">Eget arbeidstre</option>
            </select></label>
          </div>
          {agent && !!agent.models.length && <label className="t3-field">Modell<select className={selectClass} value={modelId} onChange={event => setModelId(event.target.value)}>
            <option value="">Standardmodell</option>{agent.models.map(model => <option key={model.id} value={model.id}>{model.name}</option>)}
          </select></label>}
          <button className={primaryButtonClass} disabled={submitting || !task.trim()}>Start underagent</button>
        </form>
      </>}
    </div>
  </ModalFrame>;
}
