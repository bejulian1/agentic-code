import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type ReactNode } from "react";
import {
  ArrowUp, Bot, Check, ChevronUp, CornerDownRight, File as FileIcon, Folder, ListPlus, LoaderCircle, Lock,
  Paperclip, Pencil, Plug, Quote, Search, Shield, ShieldCheck, ShieldOff, Sparkles, Square, Star, Target, Terminal, X,
} from "lucide-react";
import { DEFAULT_REASONING_EFFORT, REASONING_EFFORTS } from "../../../shared/protocol.ts";
import type { AgentModelOption, AgentStatus, PermissionMode, ReasoningEffort, Skill, WorkspaceEntry } from "../../../shared/protocol.ts";
import {
  addCitation, applySuggestion, attachmentProblem, formatMessageWithCitations, classifyAttachmentBytes, filterFolderUploadFiles, findTrigger,
  insertPromptMention, MAX_ATTACHMENTS, mentionFor, pasteAsText, rankByQuery, slashMenuItems,
  unsupportedAttachment,
} from "../lib/composer-suggest.ts";
import { followUpLabel, SLASH_COMMANDS_V2, type SlashCommandIdV2, type SlashCommandV2 } from "../lib/follow-up.ts";
import { activeMcpServerNames, MCP_SERVERS_CHANGED_EVENT, mcpStatus } from "../lib/mcp-status.ts";
import { COMPOSER_CITE_EVENT, COMPOSER_SUBMIT_EVENT, composerEnterAction, followUpSend, planComposerCommand, planSubmittedCommand, type ComposerCommandPlan } from "../lib/composer-commands.ts";
import { AttachmentMenu } from "./AttachmentMenu.tsx";
import { QueueSteerBar } from "./QueueSteerBar.tsx";
import { useWorkspaceProbe, WorkspaceMissingCard } from "./WorkspaceMissingCard.tsx";
import { documentShortcutBlocked } from "../lib/shortcut-scope.ts";
import { filterModelsGlobally, modelKey, useAppStore } from "../state/store.tsx";
import { AgentBrandIcon } from "./BrandIcons.tsx";
import { BranchToolbar } from "./BranchToolbar.tsx";
import { FileTypeIcon } from "./FileTypeIcon.tsx";

export const EFFORT_LABELS: Record<ReasoningEffort, string> = {
  low: "Lav", medium: "Middels", high: "Høy", xhigh: "Ekstra høy", max: "Maks",
};

export const PERMISSIONS: Array<{ id: PermissionMode; label: string; hint: string; icon: typeof Shield }> = [
  { id: "ask", label: "Spør først", hint: "Agenten spør før den endrer filer eller kjører kommandoer", icon: Shield },
  { id: "auto", label: "Automatisk", hint: "Trygge handlinger godkjennes automatisk", icon: ShieldCheck },
  { id: "full", label: "Full tilgang", hint: "Agenten kan endre filer og kjøre kommandoer uten å spørre", icon: ShieldOff },
];

/** The four segments of the compact Tillatelser popover: the three permission modes plus plan mode. */
export type AccessLevel = PermissionMode | "plan";
export const ACCESS_LEVELS: Array<{ id: AccessLevel; label: string; hint: string; icon: typeof Shield }> = [
  { id: "ask", label: "Spør først", hint: "Spør før endringer og kommandoer.", icon: Lock },
  { id: "plan", label: "Planmodus", hint: "Lager en plan før noe endres.", icon: Pencil },
  { id: "auto", label: "Automatisk", hint: "Godkjenner trygge handlinger selv.", icon: ShieldCheck },
  { id: "full", label: "Full tilgang", hint: "Kommandoer og endringer uten å spørre.", icon: ShieldOff },
];

export function accessLevel(permissionMode: PermissionMode, planMode: boolean): AccessLevel {
  return planMode ? "plan" : permissionMode;
}

/** Plan mode keeps the chosen permission for later; the other segments also leave plan mode. */
export function accessPatch(level: AccessLevel): { permissionMode?: PermissionMode; planMode: boolean } {
  return level === "plan" ? { planMode: true } : { permissionMode: level, planMode: false };
}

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
  planMode?: boolean;
  initialRail?: PickerRail;
  onPick: (agentId: string, modelId: string | null) => void;
  onToggleFavorite: (key: string) => void;
  onEffort: (effort: ReasoningEffort) => void;
  onPermission: (mode: PermissionMode) => void;
  /** Receives every Tillatelser segment, including plan mode. Falls back to onPermission. */
  onAccess?: (level: AccessLevel) => void;
  onOpenSetup?: () => void;
  onClose: () => void;
}

/** T3-style picker: agent rail, searchable models with shortcuts, a reasoning column and a Tillatelser footer. */
export function ModelPickerView({
  id, agents: statuses, favorites, agentId, modelId, effort, permissionMode, planMode = false, initialRail,
  onPick, onToggleFavorite, onEffort, onPermission, onAccess, onOpenSetup, onClose,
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
        className={`relative grid size-9 shrink-0 place-items-center rounded-lg hover:bg-hover ${dim ? "opacity-45" : ""}`}>
        {icon}
        {selected && <span aria-hidden="true" className="absolute top-2 -right-1.5 bottom-2 w-0.5 rounded-full bg-accent" />}
      </button>
    );
  }

  return (
    <section id={id} role="dialog" aria-label="Velg modell og tenkeinnsats" data-shortcut-scope=""
      className="absolute right-5 bottom-full left-5 z-20 mb-2 ml-auto flex max-h-[min(27rem,calc(100dvh-10rem))] max-w-[42rem] min-w-0 flex-col overflow-hidden rounded-xl border border-border bg-surface text-sm shadow-popover"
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
      <div className="grid min-h-0 flex-1 grid-cols-[3rem_minmax(0,1fr)] grid-rows-[minmax(0,1fr)_auto] @xl:grid-cols-[3rem_minmax(0,1fr)_12rem] @xl:grid-rows-[minmax(0,1fr)]">
        <div role="group" aria-label="Agenter" className="row-span-2 flex min-h-0 flex-col items-center gap-1 overflow-y-auto border-r border-border py-2 [scrollbar-width:none] @xl:row-span-1">
          {railButton("favorites", "Favoritter", <Star size={17} aria-hidden="true" className="fill-current text-foreground" />)}
          <span aria-hidden="true" className="my-1 h-px w-6 shrink-0 bg-border" />
          {agents.map((agent) => railButton(agent.id, agent.ready ? agent.name : `${agent.name} · ikke klar`,
            <AgentBrandIcon brand={agent.brand} size={18} />, !agent.ready))}
        </div>
        <div className="flex min-h-0 min-w-0 flex-col">
          <label className="mx-3 mt-2.5 flex shrink-0 items-center gap-2 border-b border-border pb-2 text-faint transition-colors focus-within:border-accent">
            <Search size={14} aria-hidden="true" className="shrink-0" />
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
              className="h-7 min-w-0 flex-1 bg-transparent text-[0.84375rem] text-foreground placeholder:text-faint focus:outline-none [&::-webkit-search-cancel-button]:hidden" />
          </label>
          <ul aria-label="Modeller" className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-1.5 py-1.5">
            {rows.map((row, index) => {
              const { agent, model, key } = row;
              const selected = agent.id === agentId && (model?.id ?? null) === modelId;
              const starred = !!model && favorites.includes(key);
              const shortcut = index < 8 ? (digitsOnly ? `${index + 1}` : `Alt+${index + 1}`) : null;
              return (
                <li key={key} onMouseEnter={() => setActive(index)}
                  className={`group flex h-8 min-w-0 items-center gap-0.5 rounded-lg ${index === active ? "bg-hover" : ""}`}>
                  <button type="button" disabled={!agent.ready} onClick={() => choose(row)} aria-current={selected || undefined}
                    title={model?.description ?? (model ? `${agent.name} · ${model.name}` : `${agent.name} · standardmodell`)}
                    className="flex h-full min-w-0 flex-1 items-center gap-2.5 pr-1 pl-2.5 text-left disabled:opacity-50">
                    <AgentBrandIcon brand={agent.brand} size={15} />
                    <span className="min-w-0 truncate text-[0.84375rem] text-foreground">{model?.name ?? "Standardmodell"}</span>
                    {(searching || rail === "favorites") && <span className="min-w-0 truncate text-[0.71875rem] text-faint">{agent.name}</span>}
                    {!agent.ready && <span className="shrink-0 text-[0.6875rem] text-faint">Ikke klar</span>}
                    {selected && <Check size={13} aria-label="Valgt" className="shrink-0 text-muted" />}
                  </button>
                  {model && <button type="button" aria-pressed={starred}
                    aria-label={`${starred ? "Fjern favoritt" : "Legg til favoritt"}: ${agent.name} · ${model.name}`}
                    title={starred ? "Fjern favoritt" : "Legg til som favoritt"} onClick={() => onToggleFavorite(key)}
                    className={`grid size-6 shrink-0 place-items-center rounded-md text-faint hover:text-star aria-pressed:text-star ${starred ? "" : "opacity-0 group-hover:opacity-100 focus-visible:opacity-100"}`}>
                    <Star size={13} fill={starred ? "currentColor" : "none"} aria-hidden="true" />
                  </button>}
                  {shortcut && <kbd className="mr-1.5 ml-1 min-w-[2.75rem] shrink-0 rounded-md border border-border bg-raised px-1.5 py-px text-center font-sans text-[0.65625rem] leading-4 tabular-nums text-muted">{shortcut}</kbd>}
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
          className="flex min-w-0 flex-col border-t border-border px-1.5 pb-1.5 @xl:border-t-0 @xl:border-l">
          <div className="mx-1.5 mt-2.5 mb-1.5 flex flex-wrap items-baseline justify-between gap-x-2 gap-y-0.5 border-b border-border pb-2 leading-7">
            <span className="text-[0.84375rem] text-muted">Tenkeinnsats</span>
            <span className="min-w-0 text-[0.71875rem] [overflow-wrap:anywhere] text-faint">{currentModel?.name ?? current?.name ?? ""}</span>
          </div>
          <div className="flex flex-wrap gap-0.5 @xl:flex-col">
            {REASONING_EFFORTS.map((level) => (
              <button key={level} type="button" aria-pressed={effort === level} onClick={() => onEffort(level)}
                className="flex h-8 items-center gap-2 rounded-lg px-2.5 text-left text-[0.84375rem] text-foreground/85 hover:bg-hover aria-pressed:text-foreground">
                <span className="flex-1">{EFFORT_LABELS[level]}</span>
                {level === DEFAULT_REASONING_EFFORT && <span className="text-[0.6875rem] text-faint">Standard</span>}
                <Check size={14} aria-hidden="true" className={effort === level ? "text-foreground" : "invisible"} />
              </button>
            ))}
          </div>
        </div>
      </div>
      <div className="flex h-10 shrink-0 items-center gap-2 border-t border-border px-2.5">
        {onOpenSetup && <button type="button" onClick={onOpenSetup} className={stripButton}
          title="Åpne agentoppsettet">
          <Bot size={13} aria-hidden="true" /> {readyCount === 1 ? "1 agent klar" : `${readyCount} agenter klare`}
        </button>}
        <AccessControl compact className="ml-auto" permissionMode={permissionMode} planMode={planMode}
          onChange={(level) => {
            if (onAccess) onAccess(level);
            else if (level !== "plan") onPermission(level);
          }} />
      </div>
    </section>
  );
}

/** Compact Tillatelser popover: a four-icon segmented track, then the active mode and one line about it. */
export function AccessPopover({ id, level, onChange, onClose, className = "" }: {
  id?: string; level: AccessLevel; onChange: (level: AccessLevel) => void; onClose: () => void; className?: string;
}) {
  const group = useRef<HTMLDivElement>(null);
  const current = ACCESS_LEVELS.find(({ id: entry }) => entry === level) ?? ACCESS_LEVELS[0];

  useEffect(() => {
    group.current?.querySelector<HTMLButtonElement>('[aria-checked="true"]')?.focus({ preventScroll: true });
  }, []);

  function move(event: ReactKeyboardEvent<HTMLDivElement>) {
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      onClose();
      return;
    }
    const step = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[event.key] ?? 0;
    const edge = event.key === "Home" ? 0 : event.key === "End" ? ACCESS_LEVELS.length - 1 : -1;
    if (!step && edge < 0) return;
    event.preventDefault();
    event.stopPropagation();
    const index = ACCESS_LEVELS.findIndex(({ id: entry }) => entry === level);
    const next = ACCESS_LEVELS[edge >= 0 ? edge : (index + step + ACCESS_LEVELS.length) % ACCESS_LEVELS.length];
    onChange(next.id);
    group.current?.querySelector<HTMLButtonElement>(`[data-level="${next.id}"]`)?.focus();
  }

  return (
    <div id={id} role="dialog" aria-label="Tillatelser" data-shortcut-scope="" onKeyDown={move}
      className={`absolute right-0 bottom-full z-30 mb-2 w-[19rem] max-w-[calc(100vw-2rem)] rounded-xl border border-border bg-surface p-3 text-left shadow-popover ${className}`}>
      <p className="text-[0.75rem] font-medium text-faint">Tillatelser</p>
      <div ref={group} role="radiogroup" aria-label="Tillatelsesnivå"
        className="mt-2 grid grid-cols-4 gap-0.5 rounded-lg border border-border bg-raised p-0.5">
        {ACCESS_LEVELS.map(({ id: entry, label, icon: Icon }) => (
          <button key={entry} type="button" role="radio" aria-checked={entry === level} aria-label={label} title={label}
            data-level={entry} tabIndex={entry === level ? 0 : -1} onClick={() => onChange(entry)}
            className="grid h-7 place-items-center rounded-md text-faint hover:text-foreground aria-checked:bg-selected aria-checked:text-accent-fg aria-checked:shadow-[inset_0_0_0_1px_var(--border-strong)]">
            <Icon size={14} strokeWidth={1.9} aria-hidden="true" />
          </button>
        ))}
      </div>
      <p className="mt-2.5 text-[0.9375rem] leading-5 font-semibold text-foreground">{current.label}</p>
      <p className="mt-0.5 text-[0.78125rem] leading-[1.15rem] text-muted">{current.hint}</p>
    </div>
  );
}

/** Trigger plus popover. `compact` is the slim picker-footer variant with a chevron. */
export function AccessControl({ permissionMode, planMode, onChange, disabled, compact = false, className = "", command }: {
  permissionMode: PermissionMode; planMode: boolean; onChange: (level: AccessLevel) => void;
  disabled?: boolean; compact?: boolean; className?: string; command?: "permissions";
}) {
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLSpanElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const popoverId = useId();
  const level = accessLevel(permissionMode, planMode);
  const current = ACCESS_LEVELS.find(({ id }) => id === level) ?? ACCESS_LEVELS[0];
  const Icon = current.icon;

  useEffect(() => { if (disabled) setOpen(false); }, [disabled]);
  useEffect(() => {
    if (!open) return;
    function outside(event: PointerEvent) {
      if (!root.current?.contains(event.target as Node | null)) setOpen(false);
    }
    document.addEventListener("pointerdown", outside);
    return () => document.removeEventListener("pointerdown", outside);
  }, [open]);

  return (
    <span ref={root} className={`relative inline-flex min-w-0 ${className}`}>
      {open && <AccessPopover id={popoverId} level={level} onChange={onChange}
        onClose={() => { setOpen(false); button.current?.focus(); }} />}
      <button ref={button} type="button" data-command={command} disabled={disabled} aria-haspopup="dialog" aria-expanded={open}
        aria-controls={open ? popoverId : undefined} title={`Tillatelser: ${current.label}. ${current.hint}`}
        onClick={() => setOpen(!open)}
        className={compact
          ? `${stripBase} text-muted hover:text-foreground aria-expanded:bg-selected aria-expanded:text-foreground`
          : "inline-flex h-8 min-w-0 items-center gap-1.5 rounded-full px-2.5 text-[0.8125rem] font-medium whitespace-nowrap text-foreground/90 hover:bg-hover disabled:opacity-50 aria-expanded:bg-selected aria-expanded:text-foreground"}>
        <Icon size={compact ? 12.5 : 15} aria-hidden="true" className={`shrink-0 ${level === "full" ? "text-warning" : compact ? "" : "text-muted"}`} />
        <span className="truncate">{current.label}</span>
        {compact && <ChevronUp size={11} aria-hidden="true" className="shrink-0" />}
      </button>
    </span>
  );
}

interface ComposerProps {
  className?: string;
  autoFocus?: boolean;
  onAddProject: () => void;
  onOpenSetup?: () => void;
  onOpenGitPanel?: () => void;
  /** Runs a `/` command other than /plan, /model, /goal, /steer and /compact, which the composer handles itself. */
  onSlashCommand?: (id: SlashCommandIdV2) => void;
  /** «Endre prosjektmappe» on the «Arbeidsmappen mangler» card. */
  onChangeProjectFolder?: () => void;
  /** The «MCP · N» pill opens Settings › Verktøy og MCP. */
  onOpenMcpSettings?: () => void;
}

/** How many project files the `@` menu shows before anything is typed. */
const EMPTY_MENTION_LIMIT = 10;

/**
 * A queued attachment. `uploaded` caches the server ID once the file is uploaded to a thread, so a retry after a
 * failed turn start reuses it instead of uploading a duplicate.
 */
interface PendingAttachment { key: string; file: File; uploaded?: { threadId: string; id: string } }

type Suggestion =
  | { kind: "command"; key: string; command: SlashCommandV2 }
  | { kind: "file"; key: string; entry: WorkspaceEntry }
  | { kind: "skill"; key: string; skill: Skill };

async function toBase64(file: File) {
  const bytes = new Uint8Array(await file.arrayBuffer());
  let binary = "";
  for (let index = 0; index < bytes.length; index += 0x8000) binary += String.fromCharCode(...bytes.subarray(index, index + 0x8000));
  return btoa(binary);
}

function formatBytes(size: number) {
  return size < 1024 ? `${size} B` : size < 1024 * 1024 ? `${(size / 1024).toFixed(0)} kB` : `${(size / 1024 / 1024).toFixed(1)} MB`;
}

/** «Visning av tenkeinnsats: Søyler» — five bars, filled up to the chosen effort. */
function EffortBars({ effort }: { effort: ReasoningEffort }) {
  const level = REASONING_EFFORTS.indexOf(effort) + 1;
  return <span className="inline-flex h-3.5 shrink-0 items-end gap-[2px]" role="img" aria-label={`Tenkeinnsats ${EFFORT_LABELS[effort].toLocaleLowerCase("nb")}`}>
    {REASONING_EFFORTS.map((entry, index) => <span key={entry} className={`w-[3px] rounded-sm ${index < level ? "bg-muted" : "bg-border"}`}
      style={{ height: `${40 + index * 15}%`, backgroundColor: index < level ? "var(--muted)" : "var(--border)" }} />)}
  </span>;
}

const MAC = typeof navigator !== "undefined" && /mac|iphone|ipad/i.test(navigator.platform || navigator.userAgent);

export function Composer({
  className = "", autoFocus = false, onAddProject, onOpenSetup, onOpenGitPanel, onSlashCommand, onChangeProjectFolder, onOpenMcpSettings,
}: ComposerProps) {
  const {
    client, agentId, modelId, agents, settings, preferences, project, thread, draftText, setDraftText,
    planMode, permissionMode, reasoningEffort, changeTurnOptions, chooseModel, toggleFavorite, send, stop,
    running, submitting, stopping, canStop, pendingApproval, respondingToApproval, respondToApproval, error, clearError, reportError,
    queue, steerQueuedTurn, removeQueuedTurn, editQueuedTurn, setGoalMode, timeline,
  } = useAppStore();
  const [commandHint, setCommandHint] = useState<string | null>(null);
  // «Arbeidsmappen mangler»: re-probed on thread switch and whenever the timeline reports a new error.
  const errorNotices = timeline.filter((item) => item.type === "notice" && item.level === "error").length;
  const workspace = useWorkspaceProbe(client, project?.id, thread?.id, errorNotices);
  const [continuedWithout, setContinuedWithout] = useState<string | null>(null);
  const workspacePath = thread?.worktreePath || project?.path || "";
  const [caret, setCaret] = useState(0);
  const [dismissed, setDismissed] = useState<number | null>(null);
  const [activeSuggestion, setActiveSuggestion] = useState(0);
  const [fileResults, setFileResults] = useState<{ query: string; entries: WorkspaceEntry[] } | null>(null);
  const [skills, setSkills] = useState<{ projectId: string; list: Skill[] } | null>(null);
  // Queued attachments live per draft or thread (like the draft text), so switching threads or a failed send
  // that created a thread from a draft never drops them.
  const [attachmentsByKey, setAttachmentsByKey] = useState<Record<string, PendingAttachment[]>>({});
  // «Siter» citations from the timeline, per draft or thread like the attachments.
  const [citationsByKey, setCitationsByKey] = useState<Record<string, string[]>>({});
  const [mcp, setMcp] = useState<{ projectId: string; names: string[] } | null>(null);
  const [mcpRevision, setMcpRevision] = useState(0);
  const [attachmentError, setAttachmentError] = useState<string | null>(null);
  const [dragging, setDragging] = useState(false);
  const suggestId = useId();
  const [pickerOpen, setPickerOpen] = useState(false);
  const [attachMenuOpen, setAttachMenuOpen] = useState(false);
  const [needsProject, setNeedsProject] = useState(false);
  const editor = useRef<HTMLTextAreaElement>(null);
  const root = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const attach = useRef<HTMLInputElement>(null);
  const attachFolder = useRef<HTMLInputElement>(null);
  const attachTrigger = useRef<HTMLButtonElement>(null);
  const pickerId = useId();
  const attachMenuId = useId();
  const projectHintId = useId();
  const agent = agents.find((entry) => entry.id === agentId);
  const model = agent?.models.find((entry) => entry.id === modelId);
  const roomy = settings.composerStyle === "roomy";
  const enterToSend = preferences.enterToSend;
  const sendHintId = useId();
  const sendKeys = enterToSend ? "Enter" : "Ctrl/⌘+Enter";
  const locked = running || submitting;
  const attachmentKey = thread ? `thread/${thread.id}` : `draft/${project?.id ?? ""}`;
  const attachments = attachmentsByKey[attachmentKey] ?? [];
  const updateAttachments = (key: string, update: (current: PendingAttachment[]) => PendingAttachment[]) =>
    setAttachmentsByKey((all) => {
      const next = update(all[key] ?? []);
      const { [key]: _removed, ...rest } = all;
      return next.length ? { ...rest, [key]: next } : rest;
    });
  const citations = citationsByKey[attachmentKey] ?? [];
  const updateCitations = (key: string, update: (current: string[]) => string[]) =>
    setCitationsByKey((all) => {
      const next = update(all[key] ?? []);
      const { [key]: _removed, ...rest } = all;
      return next.length ? { ...rest, [key]: next } : rest;
    });
  const ready = attachments;
  const mcpPill = project && mcp?.projectId === project.id ? mcpStatus(mcp.names, permissionMode, planMode) : null;
  // While a turn runs, a message goes into the queue or steers the turn («Oppfølgingsatferd» under Chat).
  const followUp = running && !!thread && !pendingApproval;
  const followUpMode = settings.followUpBehavior ?? "steer";
  const invertKeys = enterToSend ? (MAC ? "⌘+Enter" : "Ctrl+Enter") : (MAC ? "⌘+Shift+Enter" : "Ctrl+Shift+Enter");
  const followUpButton = followUpSend(followUpMode, false);
  const canSend = Boolean((draftText.trim() || ready.length || citations.length) && project && agent?.ready && agent.enabled && !submitting && (!running || followUp));
  const showProjectHint = needsProject && !project;
  const trigger$ = findTrigger(draftText, caret);
  const triggerOpen = trigger$ && trigger$.start !== dismissed ? trigger$ : null;

  // `@` searches files in the workspace (debounced); an empty `@` lists the top project files at once.
  // `$` lists skills once per project.
  useEffect(() => {
    if (triggerOpen?.char !== "@" || !project) return;
    const controller = new AbortController();
    const query = triggerOpen.query.replace(/^"/, "");
    const timer = setTimeout(() => {
      void client.searchWorkspaceFiles(project.id, query, thread?.id, controller.signal)
        .then((entries) => setFileResults({ query: triggerOpen.query, entries })).catch(() => {});
    }, query.trim() ? 140 : 0);
    return () => { clearTimeout(timer); controller.abort(); };
  }, [client, project?.id, thread?.id, triggerOpen?.char, triggerOpen?.query]);

  // «Vis ferdigheter i /-menyen»: the `/` menu lists matching skills after the commands.
  const showSkillsInSlash = settings.showSkillsInSlashMenu !== false;
  const wantsSkills = triggerOpen?.char === "$" || (triggerOpen?.char === "/" && showSkillsInSlash);
  useEffect(() => {
    if (!wantsSkills || !project || skills?.projectId === project.id) return;
    const controller = new AbortController();
    void client.listSkills(project.id, controller.signal).then((list) => setSkills({ projectId: project.id, list: list.filter((skill) => skill.enabled) }))
      .catch(() => setSkills({ projectId: project.id, list: [] }));
    return () => controller.abort();
  }, [client, project?.id, wantsSkills, skills?.projectId]);

  const suggestions = useMemo<Suggestion[]>(() => {
    if (!triggerOpen) return [];
    if (triggerOpen.char === "/") return slashMenuItems(SLASH_COMMANDS_V2.filter((command) => (!command.thread || thread) && (!command.running || running)),
      skills?.list ?? [], triggerOpen.query, { commandText: (command) => command.id, skillText: (skill) => skill.name, showSkills: showSkillsInSlash })
      .map((entry): Suggestion => entry.kind === "command"
        ? { kind: "command", key: entry.item.id, command: entry.item }
        : { kind: "skill", key: `skill:${entry.item.id}`, skill: entry.item });
    if (triggerOpen.char === "$") return rankByQuery(skills?.list ?? [], triggerOpen.query, (skill) => skill.name)
      .map((skill) => ({ kind: "skill", key: skill.id, skill }));
    if (fileResults?.query !== triggerOpen.query) return [];
    return fileResults.entries.slice(0, triggerOpen.query.trim() ? 8 : EMPTY_MENTION_LIMIT)
      .map((entry) => ({ kind: "file", key: entry.relativePath, entry }));
  }, [triggerOpen?.char, triggerOpen?.query, thread, running, skills, fileResults, showSkillsInSlash]);
  const suggestOpen = !!triggerOpen && !pendingApproval && !!project;

  useEffect(() => { setActiveSuggestion(0); }, [triggerOpen?.char, triggerOpen?.query]);
  useEffect(() => { setAttachmentError(null); }, [attachmentKey]);

  useEffect(() => { if (project) setNeedsProject(false); }, [project?.id]);

  // «MCP · N»: enabled custom servers for this project, refreshed after changes in Verktøy og MCP.
  useEffect(() => {
    const refresh = () => setMcpRevision((value) => value + 1);
    window.addEventListener(MCP_SERVERS_CHANGED_EVENT, refresh);
    return () => window.removeEventListener(MCP_SERVERS_CHANGED_EVENT, refresh);
  }, []);
  useEffect(() => {
    if (!project) return;
    const controller = new AbortController();
    void client.listMcpServers(project.id, controller.signal)
      .then((servers) => setMcp({ projectId: project.id, names: activeMcpServerNames(servers, project.id) }))
      .catch(() => { if (!controller.signal.aborted) setMcp(null); });
    return () => controller.abort();
  }, [client, project?.id, mcpRevision]);

  // «Siter» in the timeline: add the selected text as a citation to the current draft and focus the field.
  const citeRef = useRef<(text: string) => void>(() => {});
  citeRef.current = (text) => {
    updateCitations(attachmentKey, (current) => addCitation(current, text));
    editor.current?.focus({ preventScroll: true });
  };
  useEffect(() => {
    const onCite = (event: Event) => citeRef.current((event as CustomEvent<{ text?: string }>).detail?.text ?? "");
    window.addEventListener(COMPOSER_CITE_EVENT, onCite);
    return () => window.removeEventListener(COMPOSER_CITE_EVENT, onCite);
  }, []);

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
    if (!attachMenuOpen) return;
    function outside(event: PointerEvent) {
      const target = event.target as Node | null;
      if (!document.getElementById(attachMenuId)?.contains(target) && !attachTrigger.current?.contains(target)) setAttachMenuOpen(false);
    }
    document.addEventListener("pointerdown", outside);
    return () => document.removeEventListener("pointerdown", outside);
  }, [attachMenuId, attachMenuOpen]);

  useEffect(() => {
    const node = attachFolder.current;
    if (!node) return;
    node.setAttribute("webkitdirectory", "");
    node.setAttribute("directory", "");
  }, []);

  useEffect(() => {
    if (locked && pickerOpen) {
      setPickerOpen(false);
      editor.current?.focus({ preventScroll: true });
    }
    if (locked && attachMenuOpen) setAttachMenuOpen(false);
  }, [locked, pickerOpen, attachMenuOpen]);

  useEffect(() => {
    if (!canStop || stopping || pendingApproval) return;
    function escape(event: KeyboardEvent) {
      if (event.key !== "Escape" || event.defaultPrevented || event.repeat || event.isComposing) return;
      // Never stop a turn from the right panel, the terminal, a modal or while the chat column is hidden.
      if (documentShortcutBlocked(event.target, root.current ?? undefined)) return;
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

  /** Runs a planned `/command`. Returns false when the draft should be sent as an ordinary message instead. */
  function runCommand(plan: ComposerCommandPlan) {
    setCommandHint(null);
    switch (plan.kind) {
      case "goal-set":
        if (thread) {
          void setGoalMode(thread.id, true, plan.goal).then(() => {
            if (plan.send) return send(undefined, false, undefined, plan.goal);
            setDraftText("");
          }).catch(reportError);
        } else {
          void send(undefined, false, undefined, plan.goal).then((id) => id ? setGoalMode(id, true, plan.goal) : undefined).catch(reportError);
        }
        return;
      case "goal-clear":
        if (thread) void setGoalMode(thread.id, false, null).then(() => setDraftText("")).catch(reportError);
        return;
      case "goal-missing":
        setCommandHint("Skriv målet etter /goal, for eksempel «/goal Få alle testene grønne». /goal alene fjerner et aktivt mål.");
        return;
      case "steer":
        void send(undefined, false, plan.delivery === "steer" ? "steer" : undefined, plan.text).catch(reportError);
        return;
      case "steer-missing":
        setCommandHint("Skriv meldingen etter /steer, for eksempel «/steer Hopp over testene foreløpig».");
        return;
      case "compact":
        void send(undefined, false, plan.delivery === "queue" ? "queue" : undefined, plan.text).catch(reportError);
        return;
      case "clear":
        setDraftText("");
        onSlashCommand?.("clear");
        return;
      case "local":
        setDraftText("");
        if (plan.id === "plan") void changeTurnOptions({ planMode: !planMode }).catch(reportError);
        else if (!locked) setPickerOpen(true);
        return;
      case "app":
        setDraftText("");
        onSlashCommand?.(plan.id);
        return;
    }
  }

  // «Styr/kø motsatt» rebound to a chord other than ⌘/Ctrl+Enter arrives from the app shortcut handler; it goes
  // through submit() like the keyboard path so attachments, `/commands` and the approval lock still apply.
  const submitRef = useRef<(invert: boolean) => void>(() => {});
  submitRef.current = (invert) => { if (!pendingApproval) submit(invert && followUp); };
  useEffect(() => {
    const onSubmit = (event: Event) => submitRef.current(!!(event as CustomEvent<{ invert?: boolean }>).detail?.invert);
    window.addEventListener(COMPOSER_SUBMIT_EVENT, onSubmit);
    return () => window.removeEventListener(COMPOSER_SUBMIT_EVENT, onSubmit);
  }, []);

  function submit(invert = false) {
    editor.current?.focus({ preventScroll: true });
    if (!project) { setNeedsProject(true); return; }
    // `/plan`, `/model`, `/diff` … also run with attachments queued; commands that send their own text do not.
    const plan = planSubmittedCommand(draftText, { hasThread: !!thread, running: followUp, goalMode: !!thread?.goalMode }, ready.length > 0);
    if (plan && !submitting) { runCommand(plan); return; }
    if (!canSend) return;
    // While the agent works the message steers the turn or waits in the queue («Oppfølging»; the modifier flips it).
    const delivery = followUp ? followUpSend(followUpMode, invert).delivery : undefined;
    const queued = ready;
    // Citations go first as Markdown blockquotes; the user's own text follows after an empty line.
    const quoted = citations;
    const text = quoted.length ? formatMessageWithCitations(quoted, draftText) : undefined;
    if (!queued.length && !quoted.length) { void send(undefined, false, delivery).catch(reportError); return; }
    const origin = attachmentKey;
    const keys = new Set(queued.map((entry) => entry.key));
    let target = origin;
    let started = false;
    void send(async (threadId) => {
      // A draft that just became a thread hands its attachments and citations to that thread, so a failure keeps them there.
      const destination = `thread/${threadId}`;
      if (destination !== origin) {
        const moving = queued;
        if (moving.length) setAttachmentsByKey((all) => {
          const { [origin]: left = [], ...rest } = all;
          const stay = left.filter((entry) => !keys.has(entry.key));
          return { ...rest, ...(stay.length && { [origin]: stay }), [destination]: [...(all[destination] ?? []), ...moving] };
        });
        if (quoted.length) setCitationsByKey((all) => {
          const { [origin]: left = [], ...rest } = all;
          const stay = left.filter((citation) => !quoted.includes(citation));
          return { ...rest, ...(stay.length && { [origin]: stay }), [destination]: quoted.reduce(addCitation, all[destination] ?? []) };
        });
        target = destination;
      }
      const ids: string[] = [];
      for (const entry of queued) {
        if (entry.uploaded?.threadId === threadId) { ids.push(entry.uploaded.id); continue; }
        const result = await client.uploadAttachment(threadId, {
          name: entry.file.name || "vedlegg", mimeType: entry.file.type || "application/octet-stream", data: await toBase64(entry.file),
        });
        const uploaded = { threadId, id: result.id };
        updateAttachments(target, (current) => current.map((item) => item.key === entry.key ? { ...item, uploaded } : item));
        ids.push(result.id);
      }
      started = true;
      return ids;
    }, queued.length > 0, delivery, text).then((id) => {
      if (started) updateAttachments(target, (current) => current.filter((entry) => !keys.has(entry.key)));
      // Sent: the citations are part of the message now. A failed send keeps them, like attachments.
      if (id && quoted.length) updateCitations(target, (current) => current.filter((citation) => !quoted.includes(citation)));
    }, reportError);
  }

  /**
   * Validates and queues files as attachments; they upload when the message is sent (also for a draft without a
   * thread yet). Empty, oversized and unsupported files and files beyond the limit are refused with a message that
   * names the file.
   */
  async function attachFiles(files: FileList | File[] | null, extraNotice?: string | null) {
    const list = files ? [...files] : [];
    if (!list.length) {
      if (extraNotice) setAttachmentError(extraNotice);
      return;
    }
    const key = attachmentKey;
    editor.current?.focus({ preventScroll: true });
    let count = attachments.length;
    const accepted: PendingAttachment[] = [];
    const problems: string[] = [];
    for (const file of list) {
      const problem = attachmentProblem(file, count);
      if (problem) { problems.push(problem); continue; }
      const kind = classifyAttachmentBytes(new Uint8Array(await file.arrayBuffer().catch(() => new ArrayBuffer(0))), file.type);
      if (!kind) { problems.push(unsupportedAttachment(file.name)); continue; }
      accepted.push({ key: crypto.randomUUID(), file });
      count++;
    }
    if (accepted.length) updateAttachments(key, (current) => [...current, ...accepted]);
    if (extraNotice) problems.push(extraNotice);
    setAttachmentError(problems.length ? problems.join(" ") : null);
  }

  async function attachFolderFiles(files: FileList | File[] | null) {
    if (!files?.length) return;
    const selection = filterFolderUploadFiles([...files], MAX_ATTACHMENTS - attachments.length);
    await attachFiles(selection.files, selection.notice);
  }

  function insertWorkspaceMention(relativePath: string, kind: "file" | "dir") {
    const next = insertPromptMention(draftText, caret, relativePath, kind);
    setAttachMenuOpen(false);
    setDraftText(next.text);
    setDismissed(null);
    placeCaret(next.caret);
  }

  function placeCaret(position: number) {
    setCaret(position);
    requestAnimationFrame(() => {
      const node = editor.current;
      if (!node) return;
      node.focus({ preventScroll: true });
      node.setSelectionRange(position, position);
    });
  }

  function chooseSuggestion(suggestion: Suggestion) {
    if (!triggerOpen) return;
    if (suggestion.kind === "command") {
      const command = suggestion.command;
      // `/goal` and `/steer` take text: complete the command and let the user type it.
      if (command.argument) {
        const next = applySuggestion(draftText, triggerOpen, command.label);
        setDraftText(next.text);
        placeCaret(next.caret);
        return;
      }
      const next = applySuggestion(draftText, triggerOpen, "");
      setDraftText(next.text.trimStart());
      placeCaret(0);
      const plan = planComposerCommand(command.label, { hasThread: !!thread, running: followUp, goalMode: !!thread?.goalMode });
      if (plan) runCommand(plan);
      return;
    }
    const insert = suggestion.kind === "file"
      ? mentionFor(suggestion.entry.kind === "dir" ? `${suggestion.entry.relativePath}/` : suggestion.entry.relativePath)
      : `$${suggestion.skill.name}`;
    const next = applySuggestion(draftText, triggerOpen, insert);
    setDraftText(next.text);
    placeCaret(next.caret);
  }

  function handleEditorKey(event: ReactKeyboardEvent<HTMLTextAreaElement>) {
    // A workspace shortcut already handled this key («Styr/kø motsatt» on Enter is left to this handler).
    if (event.defaultPrevented) return;
    if (suggestOpen && !event.nativeEvent.isComposing) {
      if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); setDismissed(triggerOpen.start); return; }
      if (suggestions.length && (event.key === "ArrowDown" || event.key === "ArrowUp")) {
        event.preventDefault();
        setActiveSuggestion((value) => (value + (event.key === "ArrowDown" ? 1 : suggestions.length - 1)) % suggestions.length);
        return;
      }
      if (suggestions.length && (event.key === "Tab" || (event.key === "Enter" && !event.shiftKey && !event.metaKey && !event.ctrlKey))) {
        event.preventDefault();
        chooseSuggestion(suggestions[Math.min(activeSuggestion, suggestions.length - 1)]);
        return;
      }
    }
    if (event.nativeEvent.isComposing || event.altKey) return;
    // The composer owns every send (also the inverted follow-up, ⌘/Ctrl+Enter), so attachments, `/commands`,
    // «Enter sender melding» and the approval lock apply the same way. The modifier flips «Styr nå» ↔ «Legg i kø».
    const action = composerEnterAction(event, { enterToSend, mac: MAC, followUp, pendingApproval: !!pendingApproval });
    if (action) {
      event.preventDefault();
      if (!event.repeat) submit(action.invert);
      return;
    }
    if (event.shiftKey || event.metaKey || event.ctrlKey) return;
    if (pendingApproval) {
      if (draftText.trim() || (event.key !== "Enter" && event.key !== "Escape")) return;
      event.preventDefault();
      if (!event.repeat && !respondingToApproval) {
        void respondToApproval(pendingApproval.approvalId, event.key === "Enter" ? "allow" : "deny").catch(reportError);
      }
      return;
    }
  }

  const modelLabel = model?.name ?? modelId ?? agent?.name ?? "Velg modell";

  function changeAccess(level: AccessLevel) {
    void changeTurnOptions(accessPatch(level)).catch(reportError);
  }

  return (
    <div ref={root} className={`relative mx-auto w-full min-w-0 max-w-[var(--chat-width)] shrink-0 px-6 ${className}`}>
      {pickerOpen && <ModelPickerView id={pickerId} agents={agents} favorites={settings.favoriteModels}
        agentId={agentId} modelId={modelId} effort={reasoningEffort} permissionMode={permissionMode} planMode={planMode}
        onPick={pick} onToggleFavorite={(key) => { void toggleFavorite(key).catch(reportError); }}
        onEffort={(level) => { void changeTurnOptions({ reasoningEffort: level }).catch(reportError); }}
        onPermission={(mode) => changeAccess(mode)} onAccess={changeAccess}
        onOpenSetup={onOpenSetup && (() => { setPickerOpen(false); onOpenSetup(); })}
        onClose={() => { setPickerOpen(false); trigger.current?.focus(); }} />}
      {error && <div role="alert" className="mb-2 flex min-w-0 items-start gap-2 rounded-lg border border-red-500/25 bg-surface px-3 py-2 text-xs">
        <p className="min-w-0 flex-1 [overflow-wrap:anywhere]">{error}</p>
        <button type="button" onClick={clearError} className="rounded text-muted hover:text-foreground" aria-label="Lukk feilmeldingen">
          <X size={14} aria-hidden="true" />
        </button>
      </div>}
      {attachmentError && <div role="alert" className="mb-2 flex min-w-0 items-start gap-2 rounded-lg border border-border bg-surface px-3 py-2 text-xs">
        <p className="min-w-0 flex-1 [overflow-wrap:anywhere]">{attachmentError}</p>
        <button type="button" onClick={() => setAttachmentError(null)} className="rounded text-muted hover:text-foreground" aria-label="Lukk vedleggsfeilen">
          <X size={14} aria-hidden="true" />
        </button>
      </div>}
      {suggestOpen && <div className="t3-suggest" data-overflow="" onPointerDown={(event) => event.preventDefault()}>
        <p className="t3-suggest-heading">{triggerOpen.char === "/" ? "Kommandoer" : triggerOpen.char === "@" ? "Filer" : "Ferdigheter"}</p>
        <ul id={suggestId} role="listbox" aria-label={triggerOpen.char === "/" ? "Kommandoer" : triggerOpen.char === "@" ? "Filer" : "Ferdigheter"}>
          {suggestions.map((suggestion, index) => <li key={suggestion.key} id={`${suggestId}-${index}`} role="option" aria-selected={index === activeSuggestion}
            className="t3-suggest-item" onPointerMove={() => setActiveSuggestion(index)} onClick={() => chooseSuggestion(suggestion)}>
            {suggestion.kind === "command" ? <><Terminal size={14} aria-hidden="true" /><span className="t3-suggest-label">{suggestion.command.label}</span>
              <span className="t3-suggest-hint">{suggestion.command.hint}</span></>
              : suggestion.kind === "file" ? <>{suggestion.entry.kind === "dir" ? <Folder size={14} aria-hidden="true" />
                : <FileTypeIcon name={suggestion.entry.name} size={14} fallback={<FileIcon size={14} aria-hidden="true" />} />}
                <span className="t3-suggest-label">{suggestion.entry.name}</span>
                <span className="t3-suggest-hint">{suggestion.entry.relativePath.split("/").slice(0, -1).join("/")}</span></>
              : <><Sparkles size={14} aria-hidden="true" /><span className="t3-suggest-label">${suggestion.skill.name}</span>
                <span className="t3-suggest-hint">{suggestion.skill.description}</span></>}
          </li>)}
        </ul>
        {!suggestions.length && <p className="t3-suggest-empty" role="status">
          {triggerOpen.char === "@" ? fileResults?.query === triggerOpen.query ? triggerOpen.query.trim() ? "Ingen filer passer." : "Ingen filer i arbeidsområdet." : "Søker …"
            : triggerOpen.char === "$" ? skills ? "Ingen ferdigheter passer." : "Henter ferdigheter …" : "Ingen kommandoer passer."}
        </p>}
      </div>}
      {project && workspace.missing && continuedWithout !== workspacePath && <WorkspaceMissingCard path={workspacePath} checking={workspace.checking}
        onChangeFolder={onChangeProjectFolder} onRecheck={workspace.recheck} onContinue={() => setContinuedWithout(workspacePath)} />}
      {commandHint && <div role="status" className="t3-command-hint">
        <p className="min-w-0 flex-1">{commandHint}</p>
        <button type="button" onClick={() => setCommandHint(null)} className="rounded text-muted hover:text-foreground" aria-label="Lukk hintet">
          <X size={14} aria-hidden="true" /></button>
      </div>}
      {thread?.goalMode && <div className="t3-goal-bar" role="status">
        <Target size={14} aria-hidden="true" />
        <span className="t3-goal-label">Jobber mot mål</span>
        <span className="t3-goal-text" title={thread.goalSummary ?? undefined}>{thread.goalSummary || "Målet er satt"}</span>
        <button type="button" className="t3-goal-remove" onClick={() => { void setGoalMode(thread.id, false, null).catch(reportError); }}>Fjern</button>
      </div>}
      {thread && <QueueSteerBar items={queue} running={running} invertHint={invertKeys}
        onSteer={(id) => steerQueuedTurn(thread.id, id)} onRemove={(id) => removeQueuedTurn(thread.id, id)}
        onEdit={(id, text) => editQueuedTurn(thread.id, id, text)}
        onEditOrphaned={(text) => {
          // The message went out before the edit was saved: keep the edited text in the composer instead of losing it.
          setDraftText(draftText.trim() ? `${draftText.replace(/\s+$/, "")}\n\n${text}` : text);
          setCommandHint("Meldingen ble sendt før endringen ble lagret. Den redigerte teksten ligger nå i utkastet.");
        }} />}
      <form className={`flex min-h-[6.5rem] flex-col rounded-2xl border border-border bg-surface shadow-float transition-[border-color,box-shadow] focus-within:border-border-strong focus-within:shadow-[var(--elev-float),0_0_0_3px_var(--hover)] ${dragging ? "t3-drop-target" : ""}`}
        onSubmit={(event) => { event.preventDefault(); submit(); }}
        onDragOver={(event) => { if (event.dataTransfer.types.includes("Files") && !locked) { event.preventDefault(); setDragging(true); } }}
        onDragLeave={(event) => { if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setDragging(false); }}
        onDrop={(event) => {
          setDragging(false);
          if (!event.dataTransfer.files.length || locked) return;
          event.preventDefault();
          void attachFiles(event.dataTransfer.files);
        }}>
        {citations.length > 0 && <ul className="t3-citations px-3 pt-2.5" aria-label="Sitater">
          {citations.map((citation) => <li key={citation} className="t3-citation" title={citation}>
            <Quote size={13} aria-hidden="true" className="t3-citation-icon" />
            <p className="t3-citation-text">{citation}</p>
            <button type="button" aria-label="Fjern sitat"
              onClick={() => updateCitations(attachmentKey, (current) => current.filter((item) => item !== citation))}>
              <X size={12} aria-hidden="true" /></button>
          </li>)}
        </ul>}
        {attachments.length > 0 && <ul className={`t3-attachments px-3 ${citations.length ? "pt-1" : "pt-2.5"}`} aria-label="Vedlegg">
          {attachments.map((entry) => <li key={entry.key} className="t3-attachment-chip"
            title={`${entry.file.name} · ${formatBytes(entry.file.size)}`}>
            <Paperclip size={12} aria-hidden="true" className="shrink-0" />
            <span>{entry.file.name || "Innlimt fil"}</span>
            <span className="shrink-0 text-[0.6875rem] text-faint">{formatBytes(entry.file.size)}</span>
            <button type="button" aria-label={`Fjern vedlegget ${entry.file.name}`}
              onClick={() => updateAttachments(attachmentKey, (current) => current.filter((item) => item.key !== entry.key))}>
              <X size={12} aria-hidden="true" /></button>
          </li>)}
        </ul>}
        <textarea ref={editor} data-composer-input="" aria-label="Melding" value={draftText}
          aria-describedby={[showProjectHint && projectHintId, !enterToSend && sendHintId].filter(Boolean).join(" ") || undefined}
          aria-keyshortcuts={enterToSend ? "Enter Control+Enter Meta+Enter" : "Control+Enter Meta+Enter"}
          role="combobox" aria-autocomplete="list" aria-expanded={suggestOpen && suggestions.length > 0} aria-controls={suggestOpen ? suggestId : undefined}
          aria-activedescendant={suggestOpen && suggestions.length ? `${suggestId}-${Math.min(activeSuggestion, suggestions.length - 1)}` : undefined}
          onChange={(event) => { setDraftText(event.target.value); setCaret(event.target.selectionStart ?? event.target.value.length); setDismissed(null); }}
          onSelect={(event) => setCaret(event.currentTarget.selectionStart ?? 0)}
          onBlur={() => setDismissed(trigger$?.start ?? null)} onFocus={() => setDismissed(null)}
          onPaste={(event) => {
            const files = [...event.clipboardData.files];
            if (!files.length || locked) return;
            // Office and browsers put an image of the selection next to its text: paste the text then.
            if (pasteAsText([...event.clipboardData.types], event.clipboardData.getData("text/plain"))) return;
            event.preventDefault();
            void attachFiles(files);
          }}
          onKeyDown={handleEditorKey}
          rows={roomy ? 3 : 2} placeholder="Spør om hva som helst. @ filer, $ ferdigheter, / kommandoer"
          className={`block max-h-56 w-full flex-1 resize-none bg-transparent px-4 pt-3.5 pb-1 text-[0.875rem] leading-6 placeholder:text-faint focus:outline-none ${roomy ? "min-h-20" : "min-h-14"}`} />
        <div className="flex min-w-0 items-center gap-1 px-2.5 pb-2.5">
          <input ref={attach} type="file" multiple hidden tabIndex={-1}
            onChange={(event) => { const picked = event.target.files ? [...event.target.files] : []; event.target.value = ""; void attachFiles(picked); }} />
          <input ref={attachFolder} type="file" multiple hidden tabIndex={-1}
            onChange={(event) => { const picked = event.target.files ? [...event.target.files] : []; event.target.value = ""; void attachFolderFiles(picked); }} />
          <span className="relative inline-flex">
            {attachMenuOpen && <AttachmentMenu
              id={attachMenuId}
              client={client}
              project={project}
              threadId={thread?.id}
              onPickDiskFiles={() => { setAttachMenuOpen(false); attach.current?.click(); }}
              onPickDiskFolder={() => { setAttachMenuOpen(false); attachFolder.current?.click(); }}
              onSelectWorkspaceEntry={insertWorkspaceMention}
              onAddProject={() => { setAttachMenuOpen(false); onAddProject(); }}
              onClose={() => { setAttachMenuOpen(false); attachTrigger.current?.focus(); }}
            />}
            <button ref={attachTrigger} type="button" className={toolButton}
              aria-haspopup="dialog" aria-expanded={attachMenuOpen} aria-controls={attachMenuOpen ? attachMenuId : undefined}
              title="Legg ved filer eller mapper (eller lim inn / slipp dem her)" aria-label="Legg ved filer eller mapper"
              disabled={locked} onClick={() => { setPickerOpen(false); setAttachMenuOpen((open) => !open); }}>
              <Paperclip size={16} aria-hidden="true" />
            </button>
          </span>
          {mcpPill && <button type="button" className={`${stripButton} t3-mcp-pill`} data-paused={mcpPill.paused || undefined}
            title={mcpPill.title} aria-label={mcpPill.title} onClick={onOpenMcpSettings}>
            <Plug size={12} aria-hidden="true" />{mcpPill.label}
          </button>}
          <div className="ml-auto flex min-w-0 items-center gap-1">
            {!enterToSend && <span id={sendHintId} className="hidden shrink-0 text-[0.6875rem] text-faint @md:inline" title="Endres under Innstillinger › Chat">
              <kbd className="font-sans">Ctrl/⌘+Enter</kbd> sender
            </span>}
            <button ref={trigger} type="button" data-command="model-picker" disabled={locked} aria-haspopup="dialog"
              aria-expanded={pickerOpen} aria-controls={pickerId}
              title={agent ? `${agent.name} · ${modelLabel} · Tenkeinnsats ${EFFORT_LABELS[reasoningEffort].toLocaleLowerCase("nb")}` : "Velg agent og modell"}
              onClick={() => setPickerOpen(!pickerOpen)}
              className="inline-flex h-8 min-w-0 items-center gap-1.5 rounded-full px-2.5 text-[0.8125rem] hover:bg-hover disabled:opacity-50 aria-expanded:bg-selected">
              {agent && <AgentBrandIcon brand={agent.brand} size={15} />}
              <span className="min-w-0 truncate font-medium text-foreground">{modelLabel}</span>
              {settings.effortDisplay === "bars" ? <EffortBars effort={reasoningEffort} />
                : <span className="shrink-0 text-muted">{EFFORT_LABELS[reasoningEffort]}</span>}
            </button>
            <AccessControl command="permissions" permissionMode={permissionMode} planMode={planMode} disabled={locked} onChange={changeAccess} />
            {running && followUp && canSend && (
              <button type="submit" data-delivery={followUpButton.delivery}
                title={`${followUpLabel(followUpButton.delivery).long} (${sendKeys}). ${invertKeys}: ${followUpSend(followUpMode, true).label.toLocaleLowerCase("nb")} i stedet.`}
                aria-label={followUpButton.delivery === "steer" ? "Styr nå – send inn i turen som pågår" : "Legg meldingen i kø"}
                className="ml-1 inline-flex h-8 shrink-0 items-center gap-1 rounded-full border border-border px-2.5 text-[0.75rem] font-medium hover:bg-hover data-[delivery=steer]:border-accent/40 data-[delivery=steer]:text-accent-fg">
                {followUpButton.delivery === "steer" ? <CornerDownRight size={13} aria-hidden="true" /> : <ListPlus size={13} aria-hidden="true" />}
                {followUpButton.label}
              </button>
            )}
            {running ? (
              <button type="button" disabled={!canStop || stopping} title={pendingApproval ? "Stopp" : "Stopp (Esc)"}
                aria-label="Stopp" aria-keyshortcuts={pendingApproval ? undefined : "Escape"}
                onClick={() => { void stop().catch(reportError); }}
                className="ml-1 grid size-8 shrink-0 place-items-center rounded-full bg-foreground text-background hover:opacity-85 disabled:opacity-50">
                {stopping ? <LoaderCircle size={15} aria-hidden="true" className="motion-safe:animate-spin" /> : <Square size={11} fill="currentColor" aria-hidden="true" />}
              </button>
            ) : (
              <button type="submit" disabled={locked || (!!project && !canSend)} title={`Send (${sendKeys})`} aria-label="Send melding"
                className="ml-1 grid size-8 shrink-0 place-items-center rounded-full bg-primary text-on-accent hover:bg-primary-hover disabled:bg-raised disabled:text-faint">
                {submitting ? <LoaderCircle size={15} aria-label="Sender" className="motion-safe:animate-spin" /> : <ArrowUp size={16} strokeWidth={2.25} aria-hidden="true" />}
              </button>
            )}
          </div>
        </div>
      </form>
      {project && <BranchToolbar onOpenDiff={onOpenGitPanel} />}
      {showProjectHint && <div className="mt-2 flex flex-wrap items-center gap-x-2 gap-y-1 px-2 text-xs text-muted">
        <p id={projectHintId} role="status">Velg eller legg til et prosjekt først</p>
        <button type="button" className={`${stripButton} border border-border`} onClick={onAddProject}>Legg til prosjekt</button>
      </div>}
    </div>
  );
}
