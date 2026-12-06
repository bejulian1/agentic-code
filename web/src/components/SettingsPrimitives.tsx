import { createContext, useContext, useId, useLayoutEffect, useRef, useState } from "react";
import type { ReactNode } from "react";
import { Check, ChevronRight, Copy, X } from "lucide-react";
import { AGENT_CATALOG } from "../../../shared/agents.ts";
import type { AgentBrandId } from "../../../shared/agents.ts";
import { GIT_HOST_CATALOG, normalizeGitHostSshHost, normalizeGitHostWebBase } from "../../../shared/git-hosts.ts";
import type { CustomGitHostConfig } from "../../../shared/git-hosts.ts";
import type { AgentStatus } from "../../../shared/protocol.ts";
import { normalizeSearch, searchTerms, textMatches } from "../lib/settings-compat.ts";

export type ActionResult = void | Promise<unknown>;
export type RenderAgentIcon = (brand: AgentBrandId, size?: number) => ReactNode;
export type RenderGitHostIcon = (icon: string, size?: number) => ReactNode;

const buttonBase = "inline-flex min-h-8 shrink-0 items-center justify-center gap-1.5 rounded-md px-2.5 py-1.5 text-sm font-medium disabled:cursor-not-allowed disabled:opacity-50";
export const buttonClass = `${buttonBase} text-foreground hover:bg-raised`;
/** Solid blue with white text. Both states keep at least 5:1 contrast in light and dark themes. */
export const primaryButtonClass = `${buttonBase} bg-primary text-on-accent hover:bg-primary-hover disabled:hover:bg-primary`;
export const dangerButtonClass = `${buttonBase} bg-red-700 text-white hover:bg-red-800 disabled:hover:bg-red-700`;
export const outlineButtonClass = `${buttonClass} border border-border`;
export const inputClass = "min-h-9 w-full min-w-0 rounded-md border border-control-border/60 bg-background px-2.5 py-1.5 text-sm text-foreground placeholder:text-muted";
export const selectClass = `${inputClass} cursor-pointer disabled:cursor-default disabled:opacity-60`;
export const cardClass = "min-w-0 rounded-lg border border-border bg-background";
export const errorClass = "rounded-md border border-red-500/35 bg-red-500/10 px-3 py-2 text-sm text-red-800 dark:text-red-300 [color:light-dark(#991b1b,#fca5a5)]";
export const detailClass = "min-w-0 text-xs text-muted";

export function groupSetupAgents(agents: readonly AgentStatus[]) {
  const primary: AgentStatus[] = [];
  const extra: AgentStatus[] = [];
  for (const agent of agents) {
    (agent.tier === "extra" && agent.id !== "demo" ? extra : primary).push(agent);
  }
  return { primary, extra };
}

interface ModalFrameProps {
  open?: boolean;
  onClose: () => void;
  title: string;
  children: ReactNode;
  widthClass?: string;
  layoutClass?: string;
  header?: boolean;
  className?: string;
}

export function ModalFrame({
  open = true, onClose, title, children, widthClass = "max-w-3xl",
  layoutClass = "max-h-[calc(100dvh-2rem)] overflow-y-auto", header = true, className = "",
}: ModalFrameProps) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const titleRef = useRef<HTMLHeadingElement>(null);
  const id = useId();

  useLayoutEffect(() => {
    const dialog = dialogRef.current;
    if (!open || !dialog) return;
    const trigger = document.activeElement;
    dialog.showModal();
    (dialog.querySelector<HTMLElement>("[data-modal-initial]") ?? titleRef.current)?.focus();
    return () => {
      const restore = dialog.contains(document.activeElement) || document.activeElement === document.body;
      dialog.close();
      if (restore && trigger instanceof HTMLElement && trigger.isConnected) trigger.focus();
    };
  }, [open]);

  return (
    <dialog
      ref={dialogRef}
      aria-labelledby={id}
      onCancel={(event) => {
        if (event.target !== event.currentTarget) return;
        event.preventDefault();
        onClose();
      }}
      onKeyDownCapture={(event) => {
        if (event.key !== "Escape" || event.nativeEvent.isComposing || event.defaultPrevented ||
            !(event.target instanceof Element) || event.target.closest("dialog") !== event.currentTarget ||
            event.target.closest("[data-escape-scope]")) return;
        event.preventDefault();
        event.stopPropagation();
        onClose();
      }}
      className={`fixed inset-0 m-auto w-[calc(100%-2rem)] ${widthClass} ${layoutClass} ${className} rounded-2xl border border-border bg-surface p-0 text-foreground shadow-2xl backdrop:bg-black/55`}
    >
      {open && (
        <>
          {header ? (
            <div className="sticky top-0 z-10 flex shrink-0 items-start justify-between gap-3 border-b border-border bg-surface px-5 py-4 sm:px-6">
              <h2 ref={titleRef} id={id} tabIndex={-1} className="min-w-0 text-lg font-semibold tracking-tight">{title}</h2>
              <button type="button" className={buttonClass} aria-label="Lukk" onClick={onClose}><X size={17} aria-hidden="true" /></button>
            </div>
          ) : <h2 ref={titleRef} id={id} tabIndex={-1} className="sr-only">{title}</h2>}
          {children}
        </>
      )}
    </dialog>
  );
}

export function BrandBadge({ name, accent = "var(--accent)", children }: {
  name: string; accent?: string; children?: ReactNode;
}) {
  return (
    <span aria-hidden="true" className="inline-grid size-8 shrink-0 place-items-center rounded-md bg-raised text-[0.6875rem] font-semibold text-foreground"
      style={children ? undefined : { color: accent }}>
      {children ?? name.trim().slice(0, 2).toLocaleUpperCase("nb")}
    </span>
  );
}

export function AgentState({ agent }: { agent: AgentStatus }) {
  const status = agent.ready ? "Klar" : !agent.installed ? "Ikke installert" : !agent.authenticated ? "Innlogging kreves" : "Ikke klar";
  return (
    <span className={`inline-flex items-center gap-1.5 rounded-full bg-raised px-2 py-0.5 text-xs ${agent.ready ? "text-foreground" : "text-muted"}`}>
      {agent.ready && <span aria-hidden="true" className="size-1.5 rounded-full bg-emerald-500" />}
      {status}
    </span>
  );
}

export function actionError(error: unknown): string {
  return error instanceof Error && error.message ? error.message : "Handlingen kunne ikke fullføres. Prøv igjen.";
}

export interface CustomGitHostDraft {
  hostId: CustomGitHostConfig["hostId"];
  webBaseUrl: string;
  name?: string;
  sshHost?: string;
  iconVariant?: CustomGitHostConfig["iconVariant"];
}

export function validateCustomGitHostDraft(draft: CustomGitHostDraft, existing: readonly CustomGitHostConfig[] = []):
  | { ok: true; value: Omit<CustomGitHostConfig, "id"> }
  | { ok: false; field: "webBaseUrl" | "sshHost"; error: string } {
  const webBaseUrl = normalizeGitHostWebBase(draft.webBaseUrl);
  if (!webBaseUrl) return { ok: false, field: "webBaseUrl", error: "Skriv inn en gyldig HTTP- eller HTTPS-adresse uten innlogging eller parametere." };
  const web = new URL(webBaseUrl);
  const instance = web.host + web.pathname;
  const usesPublicHost = GIT_HOST_CATALOG.some(({ domains }) => domains.some((domain) =>
    !web.port && (domain.startsWith("*.") ? web.hostname.endsWith(domain.slice(1)) : web.hostname === domain)));
  if (usesPublicHost || existing.some((host) => {
    const normalized = normalizeGitHostWebBase(host.webBaseUrl);
    if (!normalized) return false;
    const registered = new URL(normalized);
    return registered.host + registered.pathname === instance;
  })) {
    return { ok: false, field: "webBaseUrl", error: "Denne nettadressen er allerede tilknyttet en Git-leverandør." };
  }
  const rawSsh = draft.sshHost?.trim();
  const sshHost = rawSsh ? normalizeGitHostSshHost(rawSsh) : undefined;
  if (sshHost === null) return { ok: false, field: "sshHost", error: "Skriv inn et vertsnavn med eventuell port, for eksempel git.example.org:2222." };
  const name = draft.name?.trim();
  return {
    ok: true,
    value: {
      hostId: draft.hostId, webBaseUrl,
      ...(sshHost && { sshHost }),
      ...(name && { name }),
      ...(draft.hostId === "gitea" && { iconVariant: draft.iconVariant ?? "gitea" }),
    },
  };
}

export function PanelSegments<T extends string>({ label, options, value, onChange, disabled }: {
  label: string;
  options: readonly (readonly [T, string])[];
  value: T;
  onChange: (value: T) => void;
  disabled?: boolean;
}) {
  return (
    <div className="t3-segments" role="group" aria-label={label}>
      {options.map(([key, text]) => (
        <button key={key} type="button" aria-pressed={value === key} disabled={disabled}
          onClick={() => onChange(key)}>{text}</button>
      ))}
    </div>
  );
}

export function PanelSwitch({ label, checked, disabled, onChange, describedBy }: {
  label: string; checked: boolean; disabled?: boolean; describedBy?: string; onChange: (value: boolean) => void;
}) {
  return (
    <input type="checkbox" role="switch" aria-label={label} aria-describedby={describedBy}
      className="t3-switch" checked={checked} disabled={disabled} onChange={(event) => onChange(event.target.checked)} />
  );
}

/** The live settings search query, so rows can highlight themselves without prop drilling. */
export const SettingsSearchContext = createContext("");

export function Highlight({ text }: { text: string }) {
  const query = useContext(SettingsSearchContext);
  const terms = searchTerms(query);
  if (!terms.length) return <>{text}</>;
  const lower = normalizeSearch(text);
  const marks = new Array<boolean>(text.length).fill(false);
  for (const term of terms) {
    for (let index = lower.indexOf(term); index >= 0; index = lower.indexOf(term, index + 1)) {
      for (let offset = 0; offset < term.length && index + offset < marks.length; offset++) marks[index + offset] = true;
    }
  }
  if (!marks.includes(true)) return <>{text}</>;
  const parts: ReactNode[] = [];
  let start = 0;
  for (let index = 1; index <= text.length; index++) {
    if (index === text.length || marks[index] !== marks[start]) {
      const chunk = text.slice(start, index);
      parts.push(marks[start] ? <mark key={start} className="t3-mark">{chunk}</mark> : chunk);
      start = index;
    }
  }
  return <>{parts}</>;
}

export const PREVIEW_BADGE_LABEL = "Forhåndsvisning";
export const PREVIEW_BADGE_TITLE = "Valget lagres nå, men brukes først når støtten er på plass i en senere versjon.";

/**
 * Marks a setting that is saved but not used yet, so no control pretends to change something today. One calm,
 * consistent badge beside the label.
 */
export function PreviewBadge() {
  return <span className="t3-preview-badge" data-preview-badge="" title={PREVIEW_BADGE_TITLE}>
    {PREVIEW_BADGE_LABEL}<span className="sr-only">: {PREVIEW_BADGE_TITLE}</span>
  </span>;
}

/** One setting: label and help text on the left, the control on the right, as in T3 Code. */
export function SettingRow({ label, detail, children, htmlFor, stacked = false, id, preview = false }: {
  label: string;
  detail?: ReactNode;
  children?: ReactNode;
  htmlFor?: string;
  stacked?: boolean;
  id?: string;
  /** Saved for future backend support: shows the «Forhåndsvisning» badge. */
  preview?: boolean;
}) {
  const query = useContext(SettingsSearchContext);
  const match = textMatches(label, query);
  const Label = htmlFor ? "label" : "strong";
  return (
    <div className="t3-setting-row" data-stacked={stacked || undefined} data-match={match || undefined} data-setting={label}
      data-preview={preview || undefined}>
      <div className="t3-setting-text">
        <span className="t3-setting-label-line">
          <Label {...(htmlFor ? { htmlFor } : {})} className="t3-setting-label"><Highlight text={label} /></Label>
          {preview && <PreviewBadge />}
        </span>
        {detail && <p id={id} className="t3-muted">{detail}</p>}
      </div>
      {children && <div className="t3-setting-control">{children}</div>}
    </div>
  );
}

export function SwitchRow({ detail, preview, ...props }: Parameters<typeof PanelSwitch>[0] & { detail: string; preview?: boolean }) {
  const id = useId();
  return (
    <SettingRow label={props.label} detail={detail} id={id} preview={preview}>
      <PanelSwitch {...props} describedBy={id} />
    </SettingRow>
  );
}

export function SettingsCard({ title, actions, children }: { title?: string; actions?: ReactNode; children: ReactNode }) {
  return (
    <section className="t3-settings-card" data-setting={title}>
      {(title || actions) && <div className="t3-section-heading">{title && <h4><Highlight text={title} /></h4>}{actions}</div>}
      {children}
    </section>
  );
}

export function Disclosure({ open, label, controls, onToggle }: {
  open: boolean; label: string; controls: string; onToggle: () => void;
}) {
  return (
    <button type="button" aria-expanded={open} aria-controls={controls} onClick={onToggle}
      className={`${buttonClass} justify-self-start text-muted`}>
      <ChevronRight size={15} aria-hidden="true" className={open ? "rotate-90" : undefined} />
      {label}
    </button>
  );
}

export function CopyCommand({ command, label }: { command: string; label: string }) {
  const [status, setStatus] = useState("");
  async function copy() {
    try {
      await navigator.clipboard.writeText(command);
      setStatus("Kopiert");
    } catch {
      setStatus("Kunne ikke kopiere. Marker teksten og kopier den manuelt.");
    }
  }

  return (
    <div>
      <div className="t3-copy-command">
        <code>{command}</code>
        <button type="button" className="t3-icon-button" aria-label={label} title={label} onClick={() => void copy()}>
          {status === "Kopiert" ? <Check size={14} aria-hidden="true" /> : <Copy size={14} aria-hidden="true" />}
        </button>
      </div>
      {status && <p role="status" className="t3-muted">{status}</p>}
    </div>
  );
}

/* Legacy, device-local provider names from earlier releases; agentConfigs on the server now wins. */
const providerProfilesKey = "agentic-code.provider-display";
export interface ProviderProfile {
  name?: string;
  badge?: string;
  modelOrder?: string[];
  hiddenModels?: string[];
}

export function readProviderProfiles(): Record<string, ProviderProfile> {
  if (typeof window === "undefined") return {};
  try {
    const profiles: unknown = JSON.parse(window.localStorage.getItem(providerProfilesKey) ?? "{}");
    if (profiles && typeof profiles === "object" && !Array.isArray(profiles)) {
      return Object.fromEntries(Object.entries(profiles).flatMap(([agentId, profile]) => {
        if (!profile || typeof profile !== "object") return [];
        const strings = (entries: unknown) =>
          Array.isArray(entries) ? entries.filter((entry): entry is string => typeof entry === "string") : undefined;
        return [[agentId, {
          name: typeof profile.name === "string" ? profile.name : undefined,
          badge: typeof profile.badge === "string" ? profile.badge : undefined,
          modelOrder: strings(profile.modelOrder),
          hiddenModels: strings(profile.hiddenModels),
        }]];
      }));
    }
  } catch { /* The browser can deny storage or a previous entry can be unreadable. */ }
  return {};
}

export function writeProviderProfile(agentId: string, patch: ProviderProfile) {
  const profiles = readProviderProfiles();
  const updated = { ...profiles, [agentId]: { ...profiles[agentId], ...patch } };
  window.localStorage.setItem(providerProfilesKey, JSON.stringify(updated));
  return updated;
}

export function providerCommand(agentId: string) {
  const agent = AGENT_CATALOG.find(({ id }) => id === agentId);
  return agent?.command ? [agent.command, ...agent.args ?? []].join(" ") : "";
}

export function orderProviderModels(models: AgentStatus["models"], order: readonly string[] = []) {
  const ranks = new Map(order.map((id, index) => [id, index]));
  return [...models].sort((a, b) => (ranks.get(a.id) ?? order.length) - (ranks.get(b.id) ?? order.length));
}
