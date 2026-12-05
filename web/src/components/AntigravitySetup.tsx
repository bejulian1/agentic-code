import { useEffect, useId, useState } from "react";
import { ANTIGRAVITY_API_KEY, ANTIGRAVITY_AUTH_METHODS } from "../../../shared/protocol.ts";
import type { AgentRuntimeConfig, AgentStatus, AntigravityAuthMethod, AntigravityRuntimeStatus, SecretMetadata } from "../../../shared/protocol.ts";
import { api } from "../lib/api.ts";
import { actionError, buttonClass, inputClass, outlineButtonClass, selectClass } from "./SettingsPrimitives.tsx";
import type { ActionResult } from "./SettingsPrimitives.tsx";

const sourceLabels = {
  managed: "Agentic Code", "t3-managed": "T3 Code", override: "Valgt binærfil", path: "PATH", missing: "Ikke installert",
};
export const authLabels: Record<AntigravityAuthMethod, string> = {
  "google-account": "Google-konto", "gemini-enterprise": "Gemini Enterprise",
  "gemini-api-key": "Gemini API-nøkkel", "vertex-ai": "Vertex AI",
};
const phaseLabels = {
  idle: "", checking: "Ser etter en utgave…", downloading: "Laster ned…",
  extracting: "Pakker ut…", verifying: "Kontrollerer kjøremiljøet…",
};

export function AntigravitySetup({ agent, config, secret, onSave, onProbe }: {
  agent: AgentStatus;
  config: AgentRuntimeConfig;
  secret?: SecretMetadata;
  onSave: (config: AgentRuntimeConfig) => ActionResult;
  onProbe: (id: string) => ActionResult;
}) {
  const [runtime, setRuntime] = useState<AntigravityRuntimeStatus>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [metadata, setMetadata] = useState(secret);
  const [key, setKey] = useState("");
  const [project, setProject] = useState(config.gcpProject ?? "");
  const [location, setLocation] = useState(config.gcpLocation ?? "");
  const keyId = useId();
  const method = config.authMethod ?? "google-account";
  const installing = runtime?.installing ?? false;
  const configureGcp = method === "gemini-enterprise" || method === "vertex-ai";
  const configureKey = method === "gemini-api-key" || method === "vertex-ai";

  useEffect(() => setMetadata(secret), [secret]);
  useEffect(() => setProject(config.gcpProject ?? ""), [config.gcpProject]);
  useEffect(() => setLocation(config.gcpLocation ?? ""), [config.gcpLocation]);

  useEffect(() => {
    const controller = new AbortController();
    void api.getAntigravityRuntime(controller.signal).then(setRuntime, failure => {
      if (!controller.signal.aborted) setError(actionError(failure));
    });
    return () => controller.abort();
  }, [config.binaryPath]);

  useEffect(() => {
    if (!installing) return;
    const controller = new AbortController();
    let timeout: ReturnType<typeof setTimeout>;
    async function poll() {
      try {
        const status = await api.getAntigravityRuntime(controller.signal);
        if (controller.signal.aborted) return;
        setRuntime(status);
        if (status.installing) timeout = setTimeout(poll, 600);
        else if (!status.installError) await onProbe(agent.id);
      } catch (failure) {
        if (!controller.signal.aborted) setError(actionError(failure));
      }
    }
    timeout = setTimeout(poll, 600);
    return () => { controller.abort(); clearTimeout(timeout); };
  }, [installing, agent.id, onProbe]);

  async function run(action: () => ActionResult) {
    setBusy(true);
    setError("");
    try {
      await action();
    } catch (failure) {
      setError(actionError(failure));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="t3-settings-stack">
      {runtime && (
        <>
          <p className="t3-muted" role="status">
            {installing ? phaseLabels[runtime.phase] : [sourceLabels[runtime.source], runtime.version].filter(Boolean).join(" · ")}
            {runtime.phase === "downloading" && runtime.bytesDownloaded > 0 && ` ${Math.round(runtime.bytesDownloaded / 1024 / 1024)} MiB`}
          </p>
          {runtime.version && !runtime.supportedVersion && <p className="t3-muted">Krever versjon {runtime.minimumVersion} eller nyere.</p>}
          <div className="t3-panel-actions">
            {(runtime.source === "missing" || runtime.updateAvailable || runtime.source === "t3-managed" || runtime.source === "managed" || installing) &&
              <button type="button" className={outlineButtonClass} disabled={busy || installing}
                onClick={() => void run(async () => setRuntime(await api.installAntigravity()))}>
                {runtime.updateAvailable ? "Oppdater Antigravity" : runtime.source === "managed" ? "Installer på nytt" : "Installer Antigravity"}
              </button>}
            {runtime.canRemove && <button type="button" className={buttonClass} disabled={busy || installing}
              onClick={() => void run(async () => {
                setRuntime(await api.removeAntigravity());
                await onProbe(agent.id);
              })}>Fjern nedlastet kjøremiljø</button>}
          </div>
          {runtime.installError && <p role="alert" className="t3-panel-error">{runtime.installError}</p>}
        </>
      )}
      <label className="t3-field">Innloggingsmetode
        <select className={selectClass} value={method} disabled={busy}
          onChange={event => void run(() => onSave({ authMethod: event.target.value as AntigravityAuthMethod }))}>
          {ANTIGRAVITY_AUTH_METHODS.map(value => <option key={value} value={value}>{authLabels[value]}</option>)}
        </select>
      </label>
      {configureGcp && (
        <form className="t3-form-grid" onSubmit={event => {
          event.preventDefault();
          void run(() => onSave({ gcpProject: project.trim(), gcpLocation: location.trim() }));
        }}>
          <label className="t3-field">GCP-prosjekt
            <input className={inputClass} value={project} onChange={event => setProject(event.target.value)} autoComplete="off" />
          </label>
          <label className="t3-field">GCP-region
            <input className={inputClass} value={location} onChange={event => setLocation(event.target.value)} autoComplete="off" />
          </label>
          <button type="submit" className={outlineButtonClass} disabled={busy}>Lagre GCP-oppsett</button>
        </form>
      )}
      {configureKey && (
        <form className="t3-inline-field" onSubmit={event => {
          event.preventDefault();
          void run(async () => {
            setMetadata(await api.putSecret(ANTIGRAVITY_API_KEY, key.trim()));
            setKey("");
          });
        }}>
          <label className="t3-field" htmlFor={keyId}>API-nøkkel
            <input className={inputClass} id={keyId} type="password" value={key} placeholder={metadata?.hint}
              onChange={event => setKey(event.target.value)} autoComplete="new-password" />
          </label>
          <button type="submit" className={outlineButtonClass} disabled={busy || !key.trim()}>Lagre nøkkel</button>
          {metadata && <button type="button" className={buttonClass} disabled={busy}
            onClick={() => void run(async () => {
              await api.deleteSecret(ANTIGRAVITY_API_KEY);
              setMetadata(undefined);
            })}>Fjern nøkkel</button>}
        </form>
      )}
      {(agent.authenticated || agent.ready) && <button type="button" className={buttonClass} disabled={busy}
        onClick={() => void run(async () => {
          await api.logoutAgent(agent.id);
          setMetadata(undefined);
        })}>Logg ut av Antigravity</button>}
      {error && <p role="alert" className="t3-panel-error">{error}</p>}
    </div>
  );
}
