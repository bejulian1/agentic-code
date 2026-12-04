import { useEffect, useId, useLayoutEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type ReactNode } from "react";
import {
  ArrowUp, Bot, Check, ChevronDown, ChevronUp, FolderGit2, GitBranch, Laptop, ListChecks, LoaderCircle,
  Paperclip, Search, Shield, ShieldCheck, ShieldOff, Square, Star, X,
} from "lucide-react";
import { DEFAULT_REASONING_EFFORT, REASONING_EFFORTS } from "../../../shared/protocol.ts";
import type { AgentModelOption, AgentStatus, PermissionMode, ReasoningEffort } from "../../../shared/protocol.ts";
import { filterModelsGlobally, modelKey, useAppStore } from "../state/store.tsx";
import { AgentBrandIcon } from "./BrandIcons.tsx";

export const EFFORT_LABELS: Record<ReasoningEffort, string> = {
  low: "Lav", medium: "Middels", high: "Høy", xhigh: "Ekstra høy", max: "Maks",
};

export const PERMISSIONS: Array<{ id: PermissionMode; label: string; hint: string; icon: typeof Shield }> = [
  { id: "ask", label: "Spør først", hint: "Agenten spør før den endrer filer eller kjører kommandoer", icon: Shield },
  { id: "auto", label: "Automatisk", hint: "Trygge handlinger godkjennes automatisk", icon: ShieldCheck },
  { id: "full", label: "Full tilgang", hint: "Agenten kan endre filer og kjøre kommandoer uten å spørre", icon: ShieldOff },
];

const MAX_ATTACHMENT_BYTES = 200_000;
const stripBase = "inline-flex h-6 min-w-0 items-center gap-1.5 whitespace-nowrap rounded-md px-1.5 text-[0.71875rem] hover:bg-hover disabled:pointer-events-none disabled:opacity-60";
const stripButton = `${stripBase} text-muted hover:text-foreground`;
const toolButton = "inline-grid size-8 shrink-0 place-items-center rounded-full text-muted hover:bg-hover hover:text-foreground disabled:opacity-40 aria-pressed:bg-accent/12 aria-pressed:text-accent-fg";

export type PickerRail = "favorites" | string;
export interface PickerRow { agent: AgentStatus; model: AgentModelOption | null; key: string }

/**
 * Rows for the middle column. Search spans every listed agent. Favorites keep their saved order
 * and skip models that are no longer reported. An agent tab starts with its default model.
 */
export function pickerRows(agents: readonly AgentStatus[], rail: PickerRail, favorites: readonly string[], query: string): PickerRow[] {
  if (query.trim()) return filterModelsGlobally(agents, query);
  if (rail === "favorites") {
    const known = new Map(filterModelsGlobally(agents, "").map((row) => [row.key, row]));
    return favorites.flatMap((key) => known.get(key) ?? []);
  }
  const agent = agents.find(({ id }) => id === rail);
  if (!agent) return [];
  return [
    { agent, model: null, key: `${agent.id}/` },
    ...agent.models.map((model) => ({ agent, model, key: modelKey(agent.id, model.id) })),
  ];
}

export interface ModelPickerViewProps {
  id: string;
  agents: AgentStatus[];
  favorites: string[];
  agentId: string | null;
  modelId: string | null;
  effort: ReasoningEffort;
  permissionMode: PermissionMode;
  initialRail?: PickerRail;
  onPick: (agentId: string, modelId: string | null) => void;
  onToggleFavorite: (key: string) => void;
  onEffort: (effort: ReasoningEffort) => void;
  onPermission: (mode: PermissionMode) => void;
  onOpenSetup?: () => void;
  onClose: () => void;
}

/** T3-style picker: agent rail, searchable models with shortcuts, and a reasoning column. */
export function ModelPickerView({
  id, agents: statuses, favorites, agentId, modelId, effort, permissionMode, initialRail,
  onPick, onToggleFavorite, onEffort, onPermission, onOpenSetup, onClose,
}: ModelPickerViewProps) {
  const agents = statuses.filter((agent) => agent.enabled || agent.installed)
    .map((agent) => ({ ...agent, ready: agent.ready && agent.enabled }));
  const search = useRef<HTMLInputElement>(null);
  const [query, setQuery] = useState("");
  const [rail, setRail] = useState<PickerRail>(() => initialRail ?? (favorites.length ? "favorites"
    : agents.find((agent) => agent.id === agentId && agent.ready)?.id ?? agents.find((agent) => agent.ready)?.id ?? "favorites"));
  const [active, setActive] = useState(0);
  const rows = pickerRows(agents, rail, favorites, query);
  const searching = !!query.trim();
  const digitsOnly = rail === "favorites" && !searching;
  const current = statuses.find((agent) => agent.id === agentId);
  const currentModel = current?.models.find((model) => model.id === modelId);
  const readyCount = statuses.filter((agent) => agent.ready && agent.enabled).length;

  useEffect(() => { search.current?.focus(); }, []);
  useEffect(() => { setActive(0); }, [rail, query]);

  function choose(row: PickerRow | undefined) {
    if (row?.agent.ready) onPick(row.agent.id, row.model?.id ?? null);
  }

  function railButton(key: PickerRail, label: string, icon: ReactNode, dim = false) {
    const selected = !searching && rail === key;
    return (
      <button key={key} type="button" aria-pressed={selected} title={label} aria-label={label}
        onClick={() => { setRail(key); setQuery(""); search.current?.focus(); }}
        className={`relative grid size-9 place-items-center rounded-lg hover:bg-hover ${selected ? "bg-hover" : ""} ${dim ? "opacity-45" : ""}`}>
        {icon}
        {selected && <span aria-hidden="true" className="absolute top-1.5 -right-[5px] bottom-1.5 w-[2px] rounded-full bg-accent" />}
      </button>
    );
  }

  return (
    <section id={id} role="dialog" aria-label="Velg modell og tenkeinnsats" data-shortcut-scope=""
      className="absolute right-5 bottom-full left-5 z-20 mb-2 ml-auto flex max-h-[min(27rem,calc(100dvh-10rem))] max-w-[44rem] min-w-0 flex-col overflow-hidden rounded-xl border border-border bg-surface text-sm shadow-popover"
      onKeyDown={(event) => {
        if (event.key === "Escape") {
          event.preventDefault();
          event.stopPropagation();
          onClose();
          return;
        }
        const digit = /^[1-8]$/.test(event.key) ? Number(event.key) : 0;
        if (digit && !event.ctrlKey && !event.metaKey && !event.shiftKey && (event.altKey || (digitsOnly && !query))) {
          event.preventDefault();
          choose(rows[digit - 1]);
        }
      }}>
      <div className="grid min-h-0 flex-1 grid-cols-[3.25rem_minmax(0,1fr)] @xl:grid-cols-[3.25rem_minmax(0,1fr)_12.5rem]">
        <div role="group" aria-label="Agenter" className="flex min-h-0 flex-col items-center gap-1 overflow-y-auto border-r border-border py-2 [scrollbar-width:none]">
          {railButton("favorites", "Favoritter", <Star size={16} aria-hidden="true" className="fill-current text-foreground" />)}
          <span aria-hidden="true" className="my-1 h-px w-6 shrink-0 bg-border" />
          {agents.map((agent) => railButton(agent.id, agent.ready ? agent.name : `${agent.name} · ikke klar`,
            <AgentBrandIcon brand={agent.brand} size={18} />, !agent.ready))}
        </div>
        <div className="flex min-h-0 min-w-0 flex-col">
          <label className="mx-3 mt-2 flex shrink-0 items-center gap-2 border-b border-border pb-2 text-muted focus-within:border-accent">
            <Search size={15} aria-hidden="true" className="shrink-0" />
            <input ref={search} value={query} type="search" spellCheck={false} autoComplete="off"
              aria-label="Søk etter modeller" placeholder="Søk etter modeller…"
              onChange={(event) => setQuery(event.target.value)}
              onKeyDown={(event) => {
                if (event.nativeEvent.isComposing) return;
                if (event.key === "ArrowDown" || event.key === "ArrowUp") {
                  event.preventDefault();
                  if (rows.length) setActive((index) => (index + (event.key === "ArrowDown" ? 1 : rows.length - 1)) % rows.length);
                } else if (event.key === "Enter") {
                  event.preventDefault();
                  choose(rows[active]?.agent.ready ? rows[active] : rows.find((row) => row.agent.ready));
                }
              }}
              className="h-7 min-w-0 flex-1 bg-transparent text-[0.84375rem] text-foreground placeholder:text-muted focus:outline-none [&::-webkit-search-cancel-button]:hidden" />
          </label>
          <ul aria-label="Modeller" className="min-h-0 flex-1 overflow-y-auto overscroll-contain p-1.5">
            {rows.map((row, index) => {
              const { agent, model, key } = row;
              const selected = agent.id === agentId && (model?.id ?? null) === modelId;
              const starred = !!model && favorites.includes(key);
              const shortcut = index < 8 ? (digitsOnly ? `${index + 1}` : `Alt+${index + 1}`) : null;
              return (
                <li key={key} onMouseEnter={() => setActive(index)}
                  className={`group flex min-w-0 items-center gap-1 rounded-lg ${index === active ? "bg-hover" : ""}`}>
                  <button type="button" disabled={!agent.ready} onClick={() => choose(row)} aria-current={selected || undefined}
                    title={model?.description ?? (model ? `${agent.name} · ${model.name}` : `${agent.name} · standardmodell`)}
                    className="flex min-w-0 flex-1 items-center gap-2.5 px-2.5 py-1.5 text-left disabled:opacity-50">
                    <AgentBrandIcon brand={agent.brand} size={16} />
                    <span className="min-w-0 truncate text-[0.84375rem]">{model?.name ?? "Standardmodell"}</span>
                    {(searching || rail === "favorites") && <span className="min-w-0 truncate text-[0.71875rem] text-faint">{agent.name}</span>}
                    {!agent.ready && <span className="shrink-0 text-[0.6875rem] text-faint">Ikke klar</span>}
                    {selected && <Check size={14} aria-label="Valgt" className="shrink-0 text-muted" />}
                  </button>
                  {model && <button type="button" aria-pressed={starred}
                    aria-label={`${starred ? "Fjern favoritt" : "Legg til favoritt"}: ${agent.name} · ${model.name}`}
                    title={starred ? "Fjern favoritt" : "Legg til som favoritt"} onClick={() => onToggleFavorite(key)}
                    className={`grid size-7 shrink-0 place-items-center rounded-md text-faint hover:text-warning aria-pressed:text-warning ${starred ? "" : "opacity-0 group-hover:opacity-100 focus-visible:opacity-100"}`}>
                    <Star size={13} fill={starred ? "currentColor" : "none"} aria-hidden="true" />
                  </button>}
                  {shortcut && <kbd className="mr-1.5 shrink-0 rounded-md bg-raised px-1.5 py-0.5 font-sans text-[0.65625rem] tabular-nums text-muted">{shortcut}</kbd>}
                </li>
              );
            })}
            {!rows.length && (
              <li role="status" className="px-2.5 py-3 text-xs text-muted">
                {searching ? "Ingen treff."
                  : rail === "favorites" ? "Ingen favoritter ennå. Hold over en modell og trykk på stjernen."
                    : "Agenten har ikke rapportert noen modeller."}
              </li>
            )}
          </ul>
        </div>
        <div role="group" aria-label="Tenkeinnsats"
          className="col-span-2 flex min-w-0 flex-col border-t border-border p-1.5 @xl:col-span-1 @xl:border-t-0 @xl:border-l">
          <div className="flex flex-wrap items-baseline justify-between gap-x-2 gap-y-0.5 px-2.5 pt-1.5 pb-2">
            <span className="text-[0.78125rem] font-medium text-muted">Tenkeinnsats</span>
            <span className="min-w-0 text-[0.71875rem] [overflow-wrap:anywhere] text-faint">{currentModel?.name ?? current?.name ?? ""}</span>
          </div>
          <div className="flex flex-wrap gap-0.5 @xl:flex-col">
            {REASONING_EFFORTS.map((level) => (
              <button key={level} type="button" aria-pressed={effort === level} onClick={() => onEffort(level)}
                className="flex items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-[0.84375rem] hover:bg-hover aria-pressed:text-foreground">
                <span className="flex-1">{EFFORT_LABELS[level]}</span>
                {level === DEFAULT_REASONING_EFFORT && <span className="text-[0.6875rem] text-faint">Standard</span>}
                <Check size={14} aria-hidden="true" className={effort === level ? "text-foreground" : "invisible"} />
              </button>
            ))}
          </div>
        </div>
      </div>
      <div className="flex shrink-0 items-center gap-2 border-t border-border px-2.5 py-1.5">
        {onOpenSetup && <button type="button" onClick={onOpenSetup} className={stripButton}
          title="Åpne agentoppsettet">
          <Bot size={13} aria-hidden="true" /> {readyCount === 1 ? "1 agent klar" : `${readyCount} agenter klare`}
        </button>}
        <PermissionSelect value={permissionMode} onChange={onPermission} className="ml-auto" up />
      </div>
    </section>
  );
}

export function PermissionSelect({ value, onChange, disabled, className = "", up = false }: {
  value: PermissionMode; onChange: (mode: PermissionMode) => void; disabled?: boolean; className?: string; up?: boolean;
}) {
  const current = PERMISSIONS.find(({ id }) => id === value) ?? PERMISSIONS[0];
  const Icon = current.icon;
  const Chevron = up ? ChevronUp : ChevronDown;
  return (
    <label title={current.hint} className={`${stripBase} relative cursor-pointer has-disabled:cursor-default ${value === "full" ? "text-warning" : "text-muted hover:text-foreground"} ${className}`}>
      <Icon size={12.5} aria-hidden="true" className="pointer-events-none shrink-0" />
      <span className="pointer-events-none">{current.label}</span>
      <Chevron size={11} aria-hidden="true" className="pointer-events-none shrink-0" />
      <select value={value} disabled={disabled} aria-label="Tilgang"
        onChange={(event) => onChange(event.target.value as PermissionMode)}
        className="absolute inset-0 cursor-pointer appearance-none opacity-0 disabled:cursor-default">
        {PERMISSIONS.map(({ id, label }) => <option key={id} value={id}>{label}</option>)}
      </select>
    </label>
  );
}

interface ComposerProps {
  className?: string;
  autoFocus?: boolean;
  onAddProject: () => void;
  onOpenSetup?: () => void;
  onOpenGitPanel?: () => void;
}

export function Composer({ className = "", autoFocus = false, onAddProject, onOpenSetup, onOpenGitPanel }: ComposerProps) {
  const {
    agentId, modelId, agents, settings, preferences, project, thread, gitStatus, draftText, setDraftText, draftOptions, patchDraft,
    planMode, permissionMode, reasoningEffort, workspaceMode, changeTurnOptions, chooseModel, toggleFavorite, send, stop,
    running, submitting, stopping, canStop, pendingApproval, respondingToApproval, respondToApproval, error, clearError, reportError,
  } = useAppStore();
  const [pickerOpen, setPickerOpen] = useState(false);
  const [needsProject, setNeedsProject] = useState(false);
  const editor = useRef<HTMLTextAreaElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const attach = useRef<HTMLInputElement>(null);
  const pickerId = useId();
  const projectHintId = useId();
  const agent = agents.find((entry) => entry.id === agentId);
  const model = agent?.models.find((entry) => entry.id === modelId);
  const roomy = settings.composerStyle === "roomy";
  const enterToSend = preferences.enterToSend;
  const sendHintId = useId();
  const sendKeys = enterToSend ? "Enter" : "Ctrl/⌘+Enter";
  const locked = running || submitting;
  const canSend = Boolean(draftText.trim() && project && agent?.ready && agent.enabled && !locked);
  const showProjectHint = needsProject && !project;
  const review = thread?.linkedReview;
  const branch = thread?.branch ?? gitStatus?.branch ?? null;
  const inWorktree = thread ? !!thread.worktreePath : workspaceMode === "worktree";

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

  async function attachFiles(files: FileList | null) {
    if (!files?.length) return;
    const blocks: string[] = [];
    for (const file of files) {
      if (file.size > MAX_ATTACHMENT_BYTES) {
        reportError(new Error(`${file.name} er større enn 200 kB og ble ikke lagt ved.`));
        continue;
      }
      const text = await file.text();
      if (text.includes("\0")) {
        reportError(new Error(`${file.name} ser ut til å være en binærfil og ble ikke lagt ved.`));
        continue;
      }
      const fence = "`".repeat(Math.max(3, ...[...text.matchAll(/`{3,}/g)].map(([run]) => run.length + 1)));
      blocks.push(`${file.name}:\n${fence}\n${text.replace(/\n$/, "")}\n${fence}`);
    }
    if (blocks.length) setDraftText([draftText.trimEnd(), ...blocks].filter(Boolean).join("\n\n") + "\n");
    editor.current?.focus({ preventScroll: true });
  }

  function handleEditorKey(event: ReactKeyboardEvent<HTMLTextAreaElement>) {
    if (event.nativeEvent.isComposing || event.shiftKey || event.altKey) return;
    const modifier = event.metaKey || event.ctrlKey;
    // Ctrl/⌘+Enter always sends. Plain Enter sends only when «Enter sender melding» is on.
    if (event.key === "Enter" && modifier && !pendingApproval) {
      event.preventDefault();
      if (!event.repeat) submit();
      return;
    }
    if (modifier) return;
    if (pendingApproval) {
      if (draftText.trim() || (event.key !== "Enter" && event.key !== "Escape")) return;
      event.preventDefault();
      if (!event.repeat && !respondingToApproval) {
        void respondToApproval(pendingApproval.approvalId, event.key === "Enter" ? "allow" : "deny").catch(reportError);
      }
      return;
    }
    if (event.key !== "Enter" || !enterToSend) return;
    event.preventDefault();
    if (!event.repeat) submit();
  }

  const modelLabel = model?.name ?? modelId ?? agent?.name ?? "Velg modell";

  return (
    <div className={`relative mx-auto w-full min-w-0 max-w-[808px] shrink-0 px-6 ${className}`}>
      {pickerOpen && <ModelPickerView id={pickerId} agents={agents} favorites={settings.favoriteModels}
        agentId={agentId} modelId={modelId} effort={reasoningEffort} permissionMode={permissionMode}
        onPick={pick} onToggleFavorite={(key) => { void toggleFavorite(key).catch(reportError); }}
        onEffort={(level) => { void changeTurnOptions({ reasoningEffort: level }).catch(reportError); }}
        onPermission={(mode) => { void changeTurnOptions({ permissionMode: mode }).catch(reportError); }}
        onOpenSetup={onOpenSetup && (() => { setPickerOpen(false); onOpenSetup(); })}
        onClose={() => { setPickerOpen(false); trigger.current?.focus(); }} />}
      {error && <div role="alert" className="mb-2 flex min-w-0 items-start gap-2 rounded-lg border border-red-500/25 bg-surface px-3 py-2 text-xs">
        <p className="min-w-0 flex-1 [overflow-wrap:anywhere]">{error}</p>
        <button type="button" onClick={clearError} className="rounded text-muted hover:text-foreground" aria-label="Lukk feilmeldingen">
          <X size={14} aria-hidden="true" />
        </button>
      </div>}
      <form className="rounded-2xl border border-border bg-surface shadow-float transition-colors focus-within:border-border-strong"
        onSubmit={(event) => { event.preventDefault(); submit(); }}>
        <textarea ref={editor} data-composer-input="" aria-label="Melding" value={draftText}
          aria-describedby={[showProjectHint && projectHintId, !enterToSend && sendHintId].filter(Boolean).join(" ") || undefined}
          aria-keyshortcuts={enterToSend ? "Enter Control+Enter Meta+Enter" : "Control+Enter Meta+Enter"}
          onChange={(event) => setDraftText(event.target.value)} onKeyDown={handleEditorKey}
          rows={roomy ? 2 : 1} placeholder={thread ? "Be om endringer eller still et oppfølgingsspørsmål…" : "Spør om hva som helst…"}
          className={`block max-h-56 w-full resize-none bg-transparent px-4 text-[0.875rem] leading-6 placeholder:text-faint focus:outline-none ${roomy ? "min-h-18 pt-3.5 pb-1" : "min-h-10 pt-2.5 pb-1"}`} />
        <div className="flex min-w-0 items-center gap-1 px-2 pb-2">
          <input ref={attach} type="file" multiple hidden tabIndex={-1}
            onChange={(event) => { void attachFiles(event.target.files).catch(reportError); event.target.value = ""; }} />
          <button type="button" className={toolButton} title="Legg ved tekstfil" aria-label="Legg ved tekstfil"
            disabled={locked} onClick={() => attach.current?.click()}>
            <Paperclip size={16} aria-hidden="true" />
          </button>
          <button type="button" disabled={locked} aria-pressed={planMode} title="Planmodus: agenten lager en plan før den endrer noe"
            onClick={() => { void changeTurnOptions({ planMode: !planMode }).catch(reportError); }}
            className="inline-flex h-8 items-center gap-1.5 rounded-full px-2.5 text-[0.78125rem] text-muted hover:bg-hover hover:text-foreground disabled:opacity-40 aria-pressed:bg-accent/12 aria-pressed:text-accent-fg">
            <ListChecks size={15} aria-hidden="true" /> Plan
          </button>
          <div className="ml-auto flex min-w-0 items-center gap-1">
            {!enterToSend && <span id={sendHintId} className="hidden shrink-0 text-[0.6875rem] text-faint @md:inline" title="Endres under Innstillinger › Chat og tidslinje">
              <kbd className="font-sans">Ctrl/⌘+Enter</kbd> sender
            </span>}
            <button ref={trigger} type="button" disabled={locked} aria-haspopup="dialog"
              aria-expanded={pickerOpen} aria-controls={pickerId}
              title={agent ? `${agent.name} · ${modelLabel} · Tenkeinnsats ${EFFORT_LABELS[reasoningEffort].toLocaleLowerCase("nb")}` : "Velg agent og modell"}
              onClick={() => setPickerOpen(!pickerOpen)}
              className="inline-flex h-8 min-w-0 items-center gap-1.5 rounded-full px-2.5 text-[0.8125rem] text-foreground/90 hover:bg-hover disabled:opacity-50 aria-expanded:bg-hover">
              {agent && <AgentBrandIcon brand={agent.brand} size={15} />}
              <span className="min-w-0 truncate">{modelLabel}</span>
              <span className="shrink-0 text-muted">{EFFORT_LABELS[reasoningEffort]}</span>
              <ChevronDown size={13} className="shrink-0 text-muted" aria-hidden="true" />
            </button>
            {running ? (
              <button type="button" disabled={!canStop || stopping} title={pendingApproval ? "Stopp" : "Stopp (Esc)"}
                aria-label="Stopp" aria-keyshortcuts={pendingApproval ? undefined : "Escape"}
                onClick={() => { void stop().catch(reportError); }}
                className="grid size-8 shrink-0 place-items-center rounded-full bg-foreground text-background hover:opacity-85 disabled:opacity-50">
                {stopping ? <LoaderCircle size={15} aria-hidden="true" className="motion-safe:animate-spin" /> : <Square size={11} fill="currentColor" aria-hidden="true" />}
              </button>
            ) : (
              <button type="submit" disabled={locked || (!!project && !canSend)} title={`Send (${sendKeys})`} aria-label="Send melding"
                className="grid size-8 shrink-0 place-items-center rounded-full bg-accent text-on-accent hover:opacity-90 disabled:bg-raised disabled:text-faint">
                {submitting ? <LoaderCircle size={15} aria-label="Sender" className="motion-safe:animate-spin" /> : <ArrowUp size={16} aria-hidden="true" />}
              </button>
            )}
          </div>
        </div>
      </form>
      {project && (
        <div className="mx-2 mt-1.5 flex min-w-0 flex-wrap items-center gap-x-1 gap-y-0.5">
          {thread ? (
            <span className={`${stripButton} pointer-events-none`} title={thread.worktreePath ?? project.path}>
              {inWorktree ? <FolderGit2 size={12.5} aria-hidden="true" /> : <Laptop size={12.5} aria-hidden="true" />}
              {inWorktree ? "Arbeidstre" : "Gjeldende mappe"}
            </span>
          ) : (
            <div role="group" aria-label="Arbeidsområde" className="flex min-w-0 items-center gap-0.5">
              <button type="button" className={`${stripButton} aria-pressed:text-foreground`} aria-pressed={!inWorktree}
                title="Arbeid direkte i prosjektmappen" onClick={() => patchDraft({ workspaceMode: "local" })}>
                <Laptop size={12.5} aria-hidden="true" /> Gjeldende mappe
              </button>
              <button type="button" className={`${stripButton} aria-pressed:text-foreground`} aria-pressed={inWorktree}
                title="Lag et eget Git-arbeidstre for tråden" onClick={() => patchDraft({ workspaceMode: "worktree" })}>
                <FolderGit2 size={12.5} aria-hidden="true" /> Arbeidstre
              </button>
              {inWorktree && <input value={draftOptions.branch} onChange={(event) => patchDraft({ branch: event.target.value })}
                aria-label="Navn på ny gren (valgfritt)" placeholder="ny gren (valgfritt)" spellCheck={false}
                className="h-6 w-36 min-w-0 rounded-md border border-border bg-transparent px-1.5 font-mono text-[0.6875rem] placeholder:text-faint focus:border-accent focus:outline-none" />}
            </div>
          )}
          <div className="ml-auto flex min-w-0 max-w-full items-center gap-0.5">
            {review && <a href={review.url} target="_blank" rel="noreferrer" className="inline-flex h-6 items-center rounded-md px-1.5 text-[0.71875rem] tabular-nums text-accent-fg hover:bg-hover"
              title={`Åpne ${review.label} #${review.number}`}>
              {review.label === "MR" ? "!" : "#"}{review.number}
            </a>}
            {branch && <button type="button" className={`${stripButton} max-w-48`} title={`Gren: ${branch}`} disabled={!onOpenGitPanel}
              onClick={onOpenGitPanel}>
              <GitBranch size={12.5} aria-hidden="true" className="shrink-0" />
              <span className="truncate font-mono text-[0.6875rem]">{branch}</span>
            </button>}
            <PermissionSelect value={permissionMode} disabled={locked}
              onChange={(mode) => { void changeTurnOptions({ permissionMode: mode }).catch(reportError); }} />
          </div>
        </div>
      )}
      {showProjectHint && <div className="mt-2 flex flex-wrap items-center gap-x-2 gap-y-1 px-2 text-xs text-muted">
        <p id={projectHintId} role="status">Velg eller legg til et prosjekt først</p>
        <button type="button" className={`${stripButton} border border-border`} onClick={onAddProject}>Legg til prosjekt</button>
      </div>}
    </div>
  );
}
