import { useEffect, useId, useLayoutEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from "react";
import {
  ArrowUp, Check, ChevronDown, ChevronRight, ListChecks, LoaderCircle, Search, Shield, Square, Star, X,
} from "lucide-react";
import type { AgentStatus, PermissionMode } from "../../../shared/protocol.ts";
import { filterModelsGlobally, modelKey, useAppStore } from "../state/store.tsx";
import { AgentBrandIcon } from "./BrandIcons.tsx";

const pill = "inline-flex h-8 min-w-0 items-center gap-1.5 rounded-md border border-border px-2 text-xs font-medium text-muted hover:bg-raised hover:text-foreground disabled:opacity-50";
const tab = "flex w-full min-w-0 items-center gap-1.5 rounded-md px-2 py-1.5 text-left text-xs text-muted hover:bg-raised hover:text-foreground aria-pressed:bg-accent/10 aria-pressed:text-accent";

const permissions: Array<{ id: PermissionMode; label: string }> = [
  { id: "ask", label: "Spør" }, { id: "auto", label: "Auto" }, { id: "full", label: "Full" },
];

function Favorites({
  favorites, agents, agentId, modelId, disabled, onPick,
}: {
  favorites: string[];
  agents: AgentStatus[];
  agentId: string | null;
  modelId: string | null;
  disabled: boolean;
  onPick: (agentId: string, modelId: string) => void;
}) {
  const track = useRef<HTMLDivElement>(null);
  const contents = useRef<HTMLDivElement>(null);
  const [edges, setEdges] = useState({ left: false, right: false });
  const choices = new Map(filterModelsGlobally(agents, "").map((row) => [row.key, row]));

  useLayoutEffect(() => {
    const node = track.current;
    if (!node) return;
    function update() {
      if (!node) return;
      const left = node.scrollLeft > 1;
      const right = node.scrollWidth - node.clientWidth - node.scrollLeft > 1;
      setEdges((current) => current.left === left && current.right === right ? current : { left, right });
    }
    function wheel(event: WheelEvent) {
      if (!node || event.ctrlKey || event.shiftKey || Math.abs(event.deltaX) >= Math.abs(event.deltaY)) return;
      const pixels = event.deltaY * (event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? node.clientWidth : 1);
      const limit = node.scrollWidth - node.clientWidth;
      const next = Math.max(0, Math.min(limit, node.scrollLeft + pixels));
      if (next === node.scrollLeft) return;
      event.preventDefault();
      node.scrollLeft = next;
    }
    update();
    const observer = new ResizeObserver(update);
    observer.observe(node);
    if (contents.current) observer.observe(contents.current);
    node.addEventListener("scroll", update, { passive: true });
    node.addEventListener("wheel", wheel, { passive: false });
    return () => {
      observer.disconnect();
      node.removeEventListener("scroll", update);
      node.removeEventListener("wheel", wheel);
    };
  }, []);

  const mask = `linear-gradient(to right, ${edges.left ? "transparent, black 14px" : "black 0"}, ${edges.right ? "black calc(100% - 14px), transparent" : "black 100%"})`;

  return (
    <div className="min-w-0 border-b border-border">
      <div ref={track} role="group" aria-label="Favorittmodeller"
        className="overflow-x-auto overscroll-x-contain [scrollbar-width:none]" style={{ maskImage: mask }}>
        <div ref={contents} className="flex w-max gap-1.5 px-2.5 py-2">
          {favorites.map((key) => {
            const entry = choices.get(key);
            if (!entry) {
              const name = key.slice(key.indexOf("/") + 1);
              return <span key={key} title={`${name} er ikke tilgjengelig`}
                className="inline-flex h-7 items-center whitespace-nowrap rounded-full border border-border px-2 text-xs text-muted">{name}</span>;
            }
            const { agent, model } = entry;
            return (
              <button key={key} type="button"
                title={`${agent.name} · ${model.name}${agent.ready ? "" : " · Agenten er ikke klar"}`}
                aria-pressed={agent.id === agentId && model.id === modelId} disabled={disabled || !agent.ready || !agent.enabled}
                onMouseDown={(event) => event.preventDefault()} onClick={() => onPick(agent.id, model.id)}
                className="inline-flex h-7 shrink-0 items-center gap-1.5 rounded-full border border-border px-2.5 text-xs whitespace-nowrap text-muted hover:bg-raised hover:text-foreground aria-pressed:border-accent/50 aria-pressed:bg-accent/10 aria-pressed:text-foreground disabled:opacity-50">
                <AgentBrandIcon brand={agent.brand} size={13} /> {model.name}
              </button>
            );
          })}
        </div>
      </div>
    </div>
  );
}

interface ModelPickerProps {
  id: string;
  agentId: string | null;
  modelId: string | null;
  onPick: (agentId: string, modelId: string | null) => void;
  onClose: () => void;
}

function ModelPicker({ id, agentId, modelId, onPick, onClose }: ModelPickerProps) {
  const { agents: statuses, settings, toggleFavorite, reportError } = useAppStore();
  const agents = statuses.map(agent => ({ ...agent, ready: agent.ready && agent.enabled }));
  const search = useRef<HTMLInputElement>(null);
  const [query, setQuery] = useState("");
  const [agentTab, setAgentTab] = useState<string | null>(() =>
    agents.some((agent) => agent.id === agentId && agent.ready) ? agentId : null);
  const [showMore, setShowMore] = useState(false);
  const ready = agents.filter((agent) => agent.ready);
  const unavailable = agents.filter((agent) => !agent.ready);
  const searching = !!query.trim();
  const selectedAgent = agents.find((agent) => agent.id === agentTab);
  const rows = filterModelsGlobally(searching ? agents : agentTab ? agents.filter((agent) => agent.id === agentTab) : ready, query);

  useEffect(() => {
    search.current?.focus();
  }, []);

  function switchTab(id: string | null) {
    setAgentTab(id);
    setQuery("");
  }

  function agentButton(agent: AgentStatus) {
    return (
      <button key={agent.id} type="button" aria-pressed={!searching && agentTab === agent.id} title={agent.name}
        className={tab} onClick={() => switchTab(agent.id)}>
        <AgentBrandIcon brand={agent.brand} size={14} />
        <span className="truncate">{agent.name}</span>
      </button>
    );
  }

  return (
    <section id={id} role="dialog" aria-label="Velg agent og modell" data-shortcut-scope=""
      className="absolute inset-x-5 bottom-full z-20 mb-2 flex max-h-[min(25rem,calc(100dvh-12rem))] max-w-xl min-w-0 flex-col overflow-hidden rounded-xl border border-border bg-surface shadow-xl"
      onKeyDown={(event) => {
        if (event.key !== "Escape") return;
        event.preventDefault();
        event.stopPropagation();
        onClose();
      }}>
      <label className="flex shrink-0 items-center gap-2 border-b border-border px-3 py-2 text-muted focus-within:border-accent/60">
        <Search size={16} aria-hidden="true" className="shrink-0" />
        <input ref={search} value={query} type="search" spellCheck={false} autoComplete="off"
          aria-label="Søk i alle agenter og modeller…" placeholder="Søk i alle agenter og modeller…"
          onChange={(event) => setQuery(event.target.value)}
          onKeyDown={(event) => {
            if (event.key !== "Enter" || event.nativeEvent.isComposing) return;
            event.preventDefault();
            const first = rows.find(({ agent }) => agent.ready);
            if (first) onPick(first.agent.id, first.model.id);
          }}
          className="h-7 min-w-0 flex-1 bg-transparent text-sm text-foreground placeholder:text-muted focus:outline-none" />
      </label>
      <div className="grid min-h-0 flex-1 grid-cols-[minmax(0,1fr)_minmax(0,2fr)]">
        <div role="group" aria-label="Agenter" className="min-w-0 overflow-y-auto overscroll-contain border-r border-border p-1.5">
          <button type="button" aria-pressed={!searching && agentTab === null} className={tab} onClick={() => switchTab(null)}>Alle</button>
          {ready.map(agentButton)}
          {unavailable.length > 0 && <>
            <button type="button" aria-expanded={showMore} aria-controls={`${id}-more`}
              className="mt-1 flex w-full items-center gap-1 rounded-md px-1.5 py-1.5 text-left text-[11px] text-muted hover:bg-raised hover:text-foreground"
              onClick={() => setShowMore(!showMore)}>
              <ChevronRight size={12} aria-hidden="true" className={`shrink-0 ${showMore ? "rotate-90" : ""}`} />
              Flere agenter ({unavailable.length})
            </button>
            {showMore && <div id={`${id}-more`}>{unavailable.map(agentButton)}</div>}
          </>}
        </div>
        <div role="group" aria-label="Modeller" className="min-w-0 overflow-y-auto overscroll-contain p-1.5">
          {!searching && selectedAgent?.ready && (
            <button type="button" aria-pressed={agentId === agentTab && modelId === null}
              onClick={() => onPick(selectedAgent.id, null)}
              className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-sm hover:bg-raised aria-pressed:text-accent">
              <AgentBrandIcon brand={selectedAgent.brand} size={15} />
              <span className="min-w-0 flex-1 truncate">Standardmodell</span>
              {agentId === agentTab && modelId === null && <Check size={14} aria-hidden="true" />}
            </button>
          )}
          {rows.map(({ agent, model, key }) => {
            const starred = settings.favoriteModels.includes(key);
            const selected = agent.id === agentId && model.id === modelId;
            return (
              <div key={key} className="flex min-w-0 items-center gap-1 rounded-md hover:bg-raised">
                <button type="button" aria-pressed={selected} disabled={!agent.ready}
                  onClick={() => onPick(agent.id, model.id)} title={model.description ?? model.name}
                  className="flex min-w-0 flex-1 items-center gap-2 rounded-md px-2 py-1.5 text-left text-sm aria-pressed:text-accent disabled:opacity-60">
                  <AgentBrandIcon brand={agent.brand} size={15} />
                  <span className="min-w-0 flex-1 truncate">
                    <span className="block truncate">{model.name}</span>
                    <span className="block truncate text-[11px] text-muted">{agent.name}{!agent.ready && " · Ikke klar"}</span>
                  </span>
                  {selected && <Check size={14} aria-hidden="true" className="shrink-0" />}
                </button>
                <button type="button" aria-pressed={starred} aria-label={`Favoritt: ${agent.name} · ${model.name}`}
                  title={starred ? "Fjern favoritt" : "Legg til som favoritt"}
                  onClick={() => { void toggleFavorite(key).catch(reportError); }}
                  className="mr-1 grid size-8 shrink-0 place-items-center rounded-md text-muted hover:text-accent aria-pressed:text-accent">
                  <Star size={15} fill={starred ? "currentColor" : "none"} aria-hidden="true" />
                </button>
              </div>
            );
          })}
          {!rows.length && (searching || !selectedAgent?.ready) && (
            <p role="status" className="px-2 py-2 text-xs text-muted">
              {searching ? "Ingen treff." : selectedAgent ? "Ingen modeller rapportert av agenten." : "Ingen tilgjengelige modeller."}
            </p>
          )}
        </div>
      </div>
    </section>
  );
}

interface ComposerProps {
  className?: string;
  autoFocus?: boolean;
  onAddProject: () => void;
}

export function Composer({ className = "", autoFocus = false, onAddProject }: ComposerProps) {
  const {
    agentId, modelId, agents, settings, project, draftText, setDraftText,
    planMode, permissionMode, changeTurnOptions, chooseModel, send, stop,
    running, submitting, stopping, canStop, pendingApproval, respondingToApproval, respondToApproval, error, clearError, reportError,
  } = useAppStore();
  const [pickerOpen, setPickerOpen] = useState(false);
  const [needsProject, setNeedsProject] = useState(false);
  const editor = useRef<HTMLTextAreaElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const pickerId = useId();
  const projectHintId = useId();
  const agent = agents.find((entry) => entry.id === agentId);
  const model = agent?.models.find((entry) => entry.id === modelId);
  const roomy = settings.composerStyle === "roomy";
  const locked = running || submitting;
  const canSend = Boolean(draftText.trim() && project && agent?.ready && agent.enabled && !locked);
  const showProjectHint = needsProject && !project;

  useEffect(() => { if (project) setNeedsProject(false); }, [project?.id]);

  useLayoutEffect(() => {
    const node = editor.current;
    if (!node) return;
    node.style.height = "auto";
    node.style.height = `${Math.min(node.scrollHeight, 224)}px`;
  }, [draftText, roomy]);

  useEffect(() => {
    if (autoFocus) editor.current?.focus({ preventScroll: true });
  }, [autoFocus]);

  useEffect(() => {
    if (!pickerOpen) return;
    function outside(event: PointerEvent) {
      const target = event.target as Node | null;
      if (!document.getElementById(pickerId)?.contains(target) && !trigger.current?.contains(target)) setPickerOpen(false);
    }
    document.addEventListener("pointerdown", outside);
    return () => document.removeEventListener("pointerdown", outside);
  }, [pickerId, pickerOpen]);

  useEffect(() => {
    if (locked && pickerOpen) {
      setPickerOpen(false);
      editor.current?.focus({ preventScroll: true });
    }
  }, [locked, pickerOpen]);

  useEffect(() => {
    if (!canStop || stopping || pendingApproval) return;
    function escape(event: KeyboardEvent) {
      if (event.key !== "Escape" || event.defaultPrevented || event.repeat || event.isComposing) return;
      const target = event.target instanceof Element ? event.target : null;
      if (document.querySelector('dialog[open], [aria-modal="true"]:not([hidden])') || target?.closest("[data-shortcut-scope]")) return;
      event.preventDefault();
      void stop().catch(reportError);
    }
    document.addEventListener("keydown", escape);
    return () => document.removeEventListener("keydown", escape);
  }, [canStop, pendingApproval, reportError, stop, stopping]);

  function pick(nextAgent: string, nextModel: string | null) {
    setPickerOpen(false);
    editor.current?.focus({ preventScroll: true });
    void chooseModel(nextAgent, nextModel).catch(reportError);
  }

  function submit() {
    editor.current?.focus({ preventScroll: true });
    if (!project) setNeedsProject(true);
    else if (canSend) void send().catch(reportError);
  }

  function handleEditorKey(event: ReactKeyboardEvent<HTMLTextAreaElement>) {
    if (event.shiftKey || event.altKey || event.metaKey || event.ctrlKey || event.nativeEvent.isComposing) return;
    if (pendingApproval) {
      if (draftText.trim() || (event.key !== "Enter" && event.key !== "Escape")) return;
      event.preventDefault();
      if (!event.repeat && !respondingToApproval) {
        void respondToApproval(pendingApproval.approvalId, event.key === "Enter" ? "allow" : "deny").catch(reportError);
      }
      return;
    }
    if (event.key !== "Enter") return;
    event.preventDefault();
    if (!event.repeat) submit();
  }

  return (
    <div className={`relative mx-auto w-full min-w-0 max-w-3xl shrink-0 px-5 ${className}`}>
      {pickerOpen && <ModelPicker id={pickerId} agentId={agentId} modelId={modelId}
        onPick={pick} onClose={() => { setPickerOpen(false); trigger.current?.focus(); }} />}
      {error && <div role="alert" className="mb-2 flex min-w-0 items-start gap-2 rounded-lg border border-red-500/30 bg-surface px-3 py-2 text-xs">
        <p className="min-w-0 flex-1 [overflow-wrap:anywhere]">{error}</p>
        <button type="button" onClick={clearError} className="rounded text-muted hover:text-foreground" aria-label="Lukk feilmeldingen">
          <X size={14} aria-hidden="true" />
        </button>
      </div>}
      <form className="rounded-xl border border-border bg-surface shadow-xs focus-within:border-accent/45"
        onSubmit={(event) => { event.preventDefault(); submit(); }}>
        {settings.favoriteModels.length > 0 && (
          <Favorites favorites={settings.favoriteModels} agents={agents}
            agentId={agentId} modelId={modelId} onPick={pick} disabled={locked} />
        )}
        <textarea ref={editor} data-composer-input="" aria-label="Melding" value={draftText}
          aria-describedby={showProjectHint ? projectHintId : undefined}
          onChange={(event) => setDraftText(event.target.value)} onKeyDown={handleEditorKey}
          rows={roomy ? 3 : 1} placeholder="Skriv en melding …"
          className={`block max-h-56 w-full resize-none bg-transparent px-3 text-sm leading-6 placeholder:text-muted focus:outline-none sm:px-3.5 ${roomy ? "min-h-22 py-2.5" : "min-h-10 py-2"}`} />
        <div className="flex min-w-0 flex-wrap items-center gap-1.5 px-2.5 pb-2.5">
          <button ref={trigger} type="button" disabled={locked} aria-haspopup="dialog"
            aria-expanded={pickerOpen} aria-controls={pickerId}
            title={agent ? `${agent.name} · ${model?.name ?? modelId ?? "Standardmodell"}` : "Velg agent og modell"}
            onClick={() => setPickerOpen(!pickerOpen)}
            className={`${pill} max-w-full sm:max-w-60`}>
            {agent && <AgentBrandIcon brand={agent.brand} size={14} />}
            <span className="truncate">{model?.name ?? modelId ?? agent?.name ?? "Velg modell"}</span>
            <ChevronDown size={13} className="shrink-0" aria-hidden="true" />
          </button>
          <button type="button" disabled={locked} aria-pressed={planMode}
            onClick={() => { void changeTurnOptions({ planMode: !planMode }).catch(reportError); }}
            className={`${pill} aria-pressed:border-accent/50 aria-pressed:bg-accent/10 aria-pressed:text-accent`}>
            <ListChecks size={14} className="shrink-0" aria-hidden="true" /> Plan
          </button>
          <label className={`relative ${pill} gap-1`}>
            <Shield size={14} className="pointer-events-none shrink-0" aria-hidden="true" />
            <select value={permissionMode} disabled={locked} aria-label="Tillatelser"
              onChange={(event) => { void changeTurnOptions({ permissionMode: event.target.value as PermissionMode }).catch(reportError); }}
              className="h-full cursor-pointer appearance-none rounded-md bg-surface pr-3 text-xs disabled:cursor-default">
              {permissions.map(({ id, label }) => <option key={id} value={id}>{label}</option>)}
            </select>
            <ChevronDown size={11} aria-hidden="true" className="pointer-events-none absolute right-1.5" />
          </label>
          <div className="ml-auto flex shrink-0 items-center gap-2">
            {running ? (
              <button type="button" disabled={!canStop || stopping} title={pendingApproval ? "Stopp" : "Stopp (Esc)"}
                aria-keyshortcuts={pendingApproval ? undefined : "Escape"}
                onClick={() => { void stop().catch(reportError); }}
                className="inline-flex h-8 items-center gap-1.5 rounded-md border border-border bg-raised px-2.5 text-xs font-semibold hover:text-accent disabled:opacity-50">
                {stopping ? <LoaderCircle size={14} aria-hidden="true" className="motion-safe:animate-spin" /> : <Square size={12} fill="currentColor" aria-hidden="true" />}
                Stopp
              </button>
            ) : (
              <button type="submit" disabled={locked || (!!project && !canSend)} title="Send (Enter)" aria-label="Send melding"
                className="grid size-8 place-items-center rounded-lg bg-accent text-on-accent hover:opacity-90 disabled:bg-raised disabled:text-muted">
                {submitting ? <LoaderCircle size={16} aria-label="Sender" className="motion-safe:animate-spin" /> : <ArrowUp size={16} aria-hidden="true" />}
              </button>
            )}
          </div>
        </div>
      </form>
      {showProjectHint && <div className="mt-2 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted">
        <p id={projectHintId} role="status">Velg eller legg til et prosjekt først</p>
        <button type="button" className={pill} onClick={onAddProject}>Legg til prosjekt</button>
      </div>}
    </div>
  );
}
