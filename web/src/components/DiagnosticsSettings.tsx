import { useEffect, useState } from "react";
import type { Diagnostics } from "../../../shared/protocol.ts";
import { api } from "../lib/api.ts";
import { formatBytes } from "../lib/settings-compat.ts";
import { actionError, outlineButtonClass, SettingsCard } from "./SettingsPrimitives.tsx";

export function DiagnosticsSettings() {
  const [report, setReport] = useState<Diagnostics>();
  const [error, setError] = useState("");
  const [copied, setCopied] = useState(false);
  const [revision, setRevision] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    async function refresh() {
      try {
        const data = await api.getDiagnostics(controller.signal);
        if (!controller.signal.aborted) { setReport(data); setError(""); }
      } catch (failure) {
        if (!controller.signal.aborted) setError(actionError(failure));
      } finally {
        if (!controller.signal.aborted) timer = setTimeout(refresh, 5000);
      }
    }
    void refresh();
    return () => { controller.abort(); clearTimeout(timer); };
  }, [revision]);

  const runtime = report?.antigravity;
  const origin = runtime && { missing: "Mangler", override: "Valgt binærfil", managed: "Administrert av Agentic Code",
    "t3-managed": "Administrert av T3 Code", path: "Funnet i PATH" }[runtime.source];
  return <div className="t3-settings-stack">
    <SettingsCard title="Systemstatus" actions={<div className="t3-panel-actions">
      <button className={outlineButtonClass} onClick={() => setRevision(value => value + 1)}>Oppdater</button>
      <button className={outlineButtonClass} disabled={!report} onClick={() => {
        void navigator.clipboard.writeText(JSON.stringify(report, null, 2)).then(() => setCopied(true)).catch(failure => setError(actionError(failure)));
      }}>{copied ? "Kopiert" : "Kopier diagnoserapport"}</button>
    </div>}>
      {error && <p role="alert" className="text-sm text-danger">{error}</p>}
      {!report && !error && <p role="status" className="t3-muted">Henter diagnostikk …</p>}
      {report && <dl className="grid grid-cols-2 gap-2 sm:grid-cols-4">
        {([["Aktive turer", report.runningTurns], ["Terminaløkter", report.terminalSessions],
          ["Tilkoblinger", report.wsClients], ["Database", formatBytes(report.storage.dbSizeBytes)]] as const).map(([label, value]) =>
          <div key={label} className="rounded-lg border border-border bg-surface p-3">
            <dt className="text-xs text-muted">{label}</dt><dd className="mt-1 font-mono text-xl">{value}</dd>
          </div>)}
      </dl>}
      {report && <p className="t3-muted">Node.js {report.nodeVersion} · SQLite {report.sqliteVersion} · {report.os} ({report.arch})</p>}
    </SettingsCard>
    {runtime && <SettingsCard title="Antigravity-kjøremiljø">
      <p>{origin}{runtime.version && ` · ${runtime.version}`}</p>
      <p className="t3-muted">Minste støttede versjon {runtime.minimumVersion}</p>
      {runtime.executablePath && <code className="break-all text-xs">{runtime.executablePath}</code>}
      {runtime.installError && <p className="text-danger" role="alert">{runtime.installError}</p>}
    </SettingsCard>}
    {report && <SettingsCard title="Agenter" >
      <div className="overflow-x-auto"><table className="t3-shortcut-table">
        <thead><tr><th>Agent</th><th>Status</th><th>Versjon</th></tr></thead>
        <tbody>{report.agents.map(agent => <tr key={agent.id}>
          <th scope="row">{agent.id}</th><td title={agent.error ?? undefined}>
            {!agent.enabled ? "Deaktivert" : agent.ready ? "Klar" : !agent.installed ? "Mangler" : "Krever oppsett"}
          </td><td>{agent.version ?? "—"}</td>
        </tr>)}</tbody>
      </table></div>
    </SettingsCard>}
  </div>;
}
