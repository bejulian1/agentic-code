import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import {
  ArrowRight, Bot, Brain, Check, ChevronDown, ChevronRight, Circle, CircleAlert, Copy, ExternalLink, FileDiff, GitBranch, GitFork, ListChecks, LoaderCircle,
  PanelRight, Paperclip, RotateCcw, ShieldAlert, Terminal, X,
} from "lucide-react";
import type { AgentStatus, ApprovalResponse, Thread, ThreadUsage, TimelineItem } from "../../../shared/protocol.ts";
import { findHits, formatElapsed } from "../lib/navigation.ts";
import { paintFindHighlights, ThreadFindBar } from "./ThreadFindBar.tsx";
import { documentShortcutBlocked } from "../lib/shortcut-scope.ts";
import { actionError, ModalFrame, outlineButtonClass, primaryButtonClass } from "./SettingsPrimitives.tsx";
import { getPendingApproval, useAppStore } from "../state/store.tsx";
import { AgentBrandIcon } from "./BrandIcons.tsx";
import { api } from "../lib/api.ts";
import { formatTimestamp } from "../lib/themes.ts";
import { HtmlTimelinePreview, Markdown, MarkdownSettings, renderInline } from "./RichMarkdown.tsx";
import { showScrollToEnd, summarizeSteps } from "../lib/timeline-steps.ts";
import {
  clusterSubagents, filterToolCalls, minimapEntries, sameMinimapEntries, subagentOpenTarget, type MinimapEntry, type SubagentItem,
} from "../lib/timeline-minimap.ts";
import { SubagentCluster, SubagentWaitingLine } from "./SubagentCluster.tsx";
import { TimelineMinimap } from "./TimelineMinimap.tsx";
import { CiteSelectionButton } from "./CiteSelectionButton.tsx";

export {
  clusterSubagents, filterToolCalls, fisheyeFactor, fisheyeWidths, minimapEntries, subagentClusterSummary, subagentOpenTarget,
} from "../lib/timeline-minimap.ts";

type Approval = Extract<TimelineItem, { type: "approval" }>;
type Step = Extract<TimelineItem, { type: "thinking" | "tool" }>;
type Row = { item: Exclude<TimelineItem, Step> } | { steps: Step[] };
type DisplayRow = Row | { cluster: SubagentItem[] };

const codeStyle = "overflow-x-auto rounded-lg border border-border bg-surface px-3 py-2.5 font-mono text-xs leading-relaxed";

// Kept here so existing imports of «Markdown» from the timeline keep working.
export { Markdown };

const approvalLabels: Record<Approval["status"], string> = {
  pending: "Venter på godkjenning", allowed: "Tillatt", denied: "Avslått", cancelled: "Avbrutt",
};

export function ApprovalCard({
  item, busy = false, onDecision,
}: { item: Approval; busy?: boolean; onDecision: (decision: ApprovalResponse["decision"]) => void }) {
  const pending = item.status === "pending";
  return (
    <section aria-label={approvalLabels[item.status]}
      className={`rounded-xl border px-3.5 py-3 sm:px-4 ${pending ? "border-amber-500/45 bg-amber-500/8" : "border-border bg-surface"}`}>
      <div className="flex items-start gap-2.5">
        <ShieldAlert size={17} className={`mt-0.5 shrink-0 ${pending ? "text-[light-dark(#92400e,#fbbf24)]" : "text-muted"}`} aria-hidden="true" />
        <div className="min-w-0 flex-1">
          <p className="text-xs font-medium text-muted" role="status">{approvalLabels[item.status]}</p>
          <h3 className="mt-0.5 text-sm font-semibold [overflow-wrap:anywhere]">{item.title}</h3>
          {item.detail && <pre className={`${codeStyle} mt-2 whitespace-pre-wrap [overflow-wrap:anywhere]`}>{item.detail}</pre>}
        </div>
      </div>
      {pending && (
        <div className="mt-3 flex flex-wrap justify-end gap-2">
          <button type="button" disabled={busy} aria-keyshortcuts="Escape" onClick={() => onDecision("deny")}
            className="inline-flex items-center gap-1.5 rounded-lg border border-border bg-surface px-3 py-1.5 text-xs font-medium hover:bg-raised disabled:opacity-50">
            <X size={14} aria-hidden="true" /> Avslå <kbd className="font-sans opacity-70">Esc</kbd>
          </button>
          <button type="button" disabled={busy} aria-keyshortcuts="Enter" onClick={() => onDecision("allow")}
            className="inline-flex items-center gap-1.5 rounded-lg bg-primary px-3 py-1.5 text-xs font-semibold text-on-accent hover:bg-primary-hover disabled:opacity-50">
            <Check size={14} aria-hidden="true" /> Tillat <kbd className="font-sans opacity-75">Enter</kbd>
          </button>
        </div>
      )}
    </section>
  );
}

function StepGroup({ steps, reveal }: { steps: Step[]; reveal?: string | null }) {
  const thinking = steps[0].type === "thinking";
  const active = steps.some((step) => step.type === "thinking" ? step.streaming : step.status === "running");
  const failed = steps.some((step) => step.type === "tool" && step.status === "error");
  const revealed = !!reveal && steps.some((step) => step.id === reveal);
  const Icon = thinking ? Brain : Terminal;
  // T3's compact line: brain + «Tenkte», or «Kjørte 1 kommando, leste 2 filer», «Oppgaver 2/6 …», then ›.
  const summary = summarizeSteps(steps);
  return (
    <details open={active || revealed || undefined} className="group t3-step-group">
      <summary className="t3-step-summary flex w-fit max-w-full cursor-pointer list-none items-center gap-2 rounded-md py-1 pr-2 text-[0.78125rem] text-muted hover:text-foreground [&::-webkit-details-marker]:hidden"
        title={thinking ? "Tankegang" : steps.map((step) => step.type === "tool" ? step.name : "").filter(Boolean).join(", ")}>
        <Icon size={13} className="shrink-0" aria-hidden="true" />
        <span className="min-w-0 truncate whitespace-nowrap">{summary}</span>
        {active && <LoaderCircle size={12} aria-label="Pågår" className="shrink-0 motion-safe:animate-spin" />}
        {failed && <CircleAlert size={12} aria-label="Et trinn feilet" className="shrink-0 text-danger" />}
        <ChevronRight size={12} className="shrink-0 opacity-70 group-open:rotate-90" aria-hidden="true" />
      </summary>
      <div className="mt-1 mb-1 ml-1.5 space-y-2.5 border-l border-border pl-3.5 text-xs leading-relaxed text-muted">
        {steps.map((step) => step.type === "thinking" ? <div key={step.id} data-message-id={step.id}><Markdown text={step.text} /></div> : (
          <div key={step.id} data-message-id={step.id} className="min-w-0 space-y-1.5">
            <div className="flex justify-between gap-2">
              {steps.length > 1 && <strong className="min-w-0 truncate font-medium text-foreground">{step.name}</strong>}
              <span className="ml-auto">{step.status === "error" ? "Feilet" : step.status === "running" ? "Kjører" : "Ferdig"}</span>
            </div>
            {step.input && <pre aria-label="Inndata" className={codeStyle}>{step.input}</pre>}
            {step.output && <pre aria-label="Utdata" className={codeStyle}>{step.output}</pre>}
          </div>
        ))}
      </div>
    </details>
  );
}

function rowsFor(items: readonly TimelineItem[]): Row[] {
  const rows: Row[] = [];
  for (const item of items) {
    if (item.type !== "thinking" && item.type !== "tool") {
      rows.push({ item });
      continue;
    }
    const previous = rows.at(-1);
    if (previous && "steps" in previous && previous.steps[0].type === item.type && previous.steps[0].turnId === item.turnId) {
      previous.steps.push(item);
    } else {
      rows.push({ steps: [item] });
    }
  }
  return rows;
}

type DiffItem = Extract<TimelineItem, { type: "diff" }>;

/** Consecutive items that share a turn. Items outside a turn form their own segments. */
export function splitTurns(items: readonly TimelineItem[]): Array<{ turnId: string | null; items: TimelineItem[] }> {
  const turns: Array<{ turnId: string | null; items: TimelineItem[] }> = [];
  for (const item of items) {
    const last = turns.at(-1);
    if (last && item.turnId !== null && last.turnId === item.turnId) last.items.push(item);
    else turns.push({ turnId: item.turnId, items: [item] });
  }
  return turns;
}

/**
 * Splits a finished turn into what stays visible and what folds under «Jobbet i …»:
 * thoughts, tools and every assistant message except the last one. Diffs move to the summary strip.
 */
export function foldTurn(items: readonly TimelineItem[], live: boolean) {
  const diffs = items.filter((item): item is DiffItem => item.type === "diff");
  const final = items.findLast((item) => item.type === "assistant");
  const folded = live ? [] : items.filter((item) =>
    item.type === "thinking" || item.type === "tool" || (item.type === "assistant" && item !== final));
  const hidden = new Set<TimelineItem>([...folded, ...diffs]);
  const first = items[0]?.createdAt ?? 0;
  const last = items.reduce((latest, item) => Math.max(latest, item.createdAt), first);
  return { visible: items.filter((item) => !hidden.has(item)), folded, diffs, durationMs: last - first };
}

/** «Jobbet i 20 s», «Jobbet i 3 min 43 s», «Jobbet i 1 t 5 min». */
export function formatWorkedFor(ms: number): string {
  const total = Math.max(1, Math.round(ms / 1000));
  if (total < 60) return `Jobbet i ${total} s`;
  const minutes = Math.floor(total / 60);
  if (minutes < 60) return `Jobbet i ${minutes} min${total % 60 ? ` ${total % 60} s` : ""}`;
  return `Jobbet i ${Math.floor(minutes / 60)} t${minutes % 60 ? ` ${minutes % 60} min` : ""}`;
}

/** The latest patch per path, with added and removed line counts. */
export function summarizeDiffs(diffs: readonly Pick<DiffItem, "path" | "patch">[]) {
  const latest = new Map<string, string>();
  for (const { path, patch } of diffs) latest.set(path, patch);
  let added = 0;
  let removed = 0;
  for (const patch of latest.values()) {
    for (const line of patch.split("\n")) {
      if (line.startsWith("+") && !line.startsWith("+++ ")) added++;
      else if (line.startsWith("-") && !line.startsWith("--- ")) removed++;
    }
  }
  return { files: [...latest].map(([path, patch]) => ({ path, patch })), added, removed };
}

function Diff({ path, patch }: { path: string; patch: string }) {
  return (
    <figure className="min-w-0 overflow-hidden rounded-lg border border-border bg-surface">
      <figcaption className="flex items-center gap-2 border-b border-border px-3 py-2 font-mono text-xs text-muted">
        <FileDiff size={14} aria-hidden="true" className="shrink-0" /><span className="truncate" title={path}>{path}</span>
      </figcaption>
      <pre className="overflow-x-auto py-1.5 font-mono text-xs leading-relaxed">
        <code className="inline-block min-w-full">
          {patch.split("\n").map((line, index) => {
            const added = line.startsWith("+") && !line.startsWith("+++ ");
            const removed = line.startsWith("-") && !line.startsWith("--- ");
            const tint = added ? "bg-green-500/12 text-[light-dark(#166534,#86efac)]"
              : removed ? "bg-red-500/12 text-[light-dark(#991b1b,#fca5a5)]" : "";
            return <span key={index} className={`block min-h-[1lh] px-3 ${tint}`}>{line}</span>;
          })}
        </code>
      </pre>
    </figure>
  );
}

export function DiffSummary({ diffs, onOpenDiff }: { diffs: readonly DiffItem[]; onOpenDiff?: () => void }) {
  const [open, setOpen] = useState(false);
  const listId = useId();
  const { files, added, removed } = summarizeDiffs(diffs);
  return (
    <section aria-label="Endrede filer" className="rounded-xl border border-border bg-surface">
      <div className="flex min-w-0 items-center gap-2 py-1.5 pr-1.5 pl-2">
        <button type="button" aria-expanded={open} aria-controls={listId} onClick={() => setOpen(!open)}
          className="flex min-w-0 flex-1 items-center gap-2 rounded-md px-1 py-1 text-left text-[0.8125rem]">
          <ChevronRight size={14} aria-hidden="true" className={`shrink-0 text-muted transition-transform ${open ? "rotate-90" : ""}`} />
          <span className="shrink-0 font-medium">{files.length === 1 ? "1 endret fil" : `${files.length} endrede filer`}</span>
          <span className="shrink-0 font-mono text-[0.75rem] tabular-nums text-success" aria-label={`${added} linjer lagt til`}>+{added}</span>
          <span className="shrink-0 font-mono text-[0.75rem] tabular-nums text-danger" aria-label={`${removed} linjer fjernet`}>−{removed}</span>
          <span className="truncate text-[0.78125rem] text-muted">{open ? "Skjul filer" : "Vis filer"}</span>
        </button>
        {onOpenDiff && <button type="button" onClick={onOpenDiff}
          className="inline-flex h-7 shrink-0 items-center gap-1.5 rounded-md border border-border px-2 text-[0.78125rem] hover:bg-hover">
          <FileDiff size={13} aria-hidden="true" /> Åpne diff
        </button>}
      </div>
      <div id={listId} hidden={!open} className="space-y-2 border-t border-border p-2">
        {open && files.map(({ path, patch }) => <Diff key={path} path={path} patch={patch} />)}
      </div>
    </section>
  );
}

interface TurnAgent { brand: AgentStatus["brand"]; label: string }

/** A calm 14 px mark for the agent that answered a finished turn. */
function TurnMark({ agent }: { agent: TurnAgent }) {
  return <AgentBrandIcon brand={agent.brand} size={14} label={agent.label} className="shrink-0 opacity-85" />;
}

function FoldedWork({ items, durationMs, agent, defaultOpen = false, reveal, children }: {
  items: readonly TimelineItem[]; durationMs: number; agent?: TurnAgent | null; defaultOpen?: boolean; reveal?: string | null; children: ReactNode;
}) {
  const [open, setOpen] = useState(defaultOpen);
  const [dismissed, setDismissed] = useState<string | null>(null);
  const contains = !!reveal && items.some((item) => item.id === reveal);
  // Find opens the fold that holds the active match during render, so the first frame already contains the hit
  // to highlight and scroll to. The effect only keeps it open after find moves on; a click can still fold it.
  const expanded = open || (contains && dismissed !== reveal);
  useEffect(() => { if (contains) setOpen(true); }, [contains, reveal]);
  const listId = useId();
  const tools = items.filter((item) => item.type === "tool").length;
  return (
    <div>
      <button type="button" aria-expanded={expanded} aria-controls={listId} onClick={() => {
        if (expanded && contains) setDismissed(reveal ?? null);
        setOpen(!expanded);
      }}
        title={[agent?.label, tools ? `${tools} verktøytrinn` : ""].filter(Boolean).join(" · ") || undefined}
        className="flex w-full items-center gap-1.5 border-b border-border pb-2 text-left text-[0.8125rem] text-muted hover:text-foreground">
        {agent && <TurnMark agent={agent} />}
        <span>{formatWorkedFor(durationMs)}</span>
        <ChevronRight size={13} aria-hidden="true" className={`shrink-0 transition-transform ${expanded ? "rotate-90" : ""}`} />
      </button>
      <div id={listId} hidden={!expanded} className="mt-2 space-y-2 opacity-90">{expanded && children}</div>
    </div>
  );
}

function modelName(agents: AgentStatus[], agentId: string, modelId: string | null) {
  const agent = agents.find(({ id }) => id === agentId);
  const model = agent?.models.find(({ id }) => id === modelId);
  return modelId ? `${agent?.name ?? agentId} · ${model?.name ?? modelId}` : agent?.name ?? agentId;
}

/**
 * Which agent and model answered each turn. A turn starts with the thread's agent (or the agent
 * a later fallback switched away from) and ends with the agent of the last switch inside it.
 */
export function turnAgents(items: readonly TimelineItem[], agentId: string | null, modelId: string | null) {
  const switches = items.filter((item): item is Extract<TimelineItem, { type: "model_switch" }> => item.type === "model_switch");
  let current = switches[0] ? { agentId: switches[0].previousAgentId, modelId: switches[0].previousModelId } : agentId ? { agentId, modelId } : null;
  const byTurn = new Map<string, { agentId: string; modelId: string | null }>();
  for (const item of items) {
    if (item.type === "model_switch") current = { agentId: item.agentId, modelId: item.modelId };
    if (item.turnId !== null && current) byTurn.set(item.turnId, current);
  }
  return byTurn;
}


/** What a timeline shows. The main pane uses the store; the subagent side panel passes its own child thread. */
export interface TimelineSource {
  threadId: string;
  thread: Thread | null;
  timeline: TimelineItem[];
  running: boolean;
  respondingToApproval: string | null;
  respondToApproval: (approvalId: string, decision: ApprovalResponse["decision"]) => Promise<void>;
}

interface TimelineProps {
  className?: string;
  /** Opens the diff surface. */
  onOpenDiff?: () => void;
  onOpenThread?: (id: string) => void;
  /** Opens a child thread in the right panel. */
  onOpenSubagent?: (id: string, title: string) => void;
  /** Restores a prompt into the composer after a rewind. */
  onRewound?: (text: string) => void;
  onForked?: (thread: Thread) => void;
  findRequest?: number;
  source?: TimelineSource;
  /** Compact padding for the side panel. */
  compact?: boolean;
}

/** Text that find searches for each row, keyed by the same item ID the DOM carries in data-message-id. */
export function searchableItems(items: readonly TimelineItem[]) {
  return items.flatMap((item) => {
    switch (item.type) {
      case "user": case "assistant": case "thinking": case "notice": return [{ id: item.id, text: item.text }];
      case "tool": return [{ id: item.id, text: [item.name, item.input, item.output].filter(Boolean).join("\n") }];
      case "subagent": return [{ id: item.id, text: [item.title, item.summary].filter(Boolean).join("\n") }];
      default: return [];
    }
  });
}

function ActionButton({ label, onClick, disabled, children }: { label: string; onClick: () => void; disabled?: boolean; children: ReactNode }) {
  return <button type="button" aria-label={label} title={label} disabled={disabled} onClick={onClick}
    className="inline-grid size-7 place-items-center rounded-md text-faint hover:bg-hover hover:text-foreground disabled:opacity-40">{children}</button>;
}

function CopyAction({ text }: { text: string }) {
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(false), 1500);
    return () => clearTimeout(timer);
  }, [copied]);
  return <ActionButton label={copied ? "Kopiert" : "Kopier"} onClick={() => { void navigator.clipboard?.writeText(text).then(() => setCopied(true), () => {}); }}>
    {copied ? <Check size={14} aria-hidden="true" /> : <Copy size={14} aria-hidden="true" />}
  </ActionButton>;
}

const subagentStatus = { running: "Kjører", done: "Ferdig", error: "Feilet", stopped: "Stoppet" } as const;

/** A click on a subagent: «Åpne underagent i» decides plain clicks; Ctrl/⌘- and middle-click open the main view. */
type OpenSubagent = (item: SubagentItem, event: { ctrlKey?: boolean; metaKey?: boolean; button?: number }) => void;

function SubagentCard({ item, child, agents, now, onOpenSubagent, onOpenThread, onOpen }: {
  item: Extract<TimelineItem, { type: "subagent" }>; child?: Thread; agents: AgentStatus[]; now: number;
  onOpenSubagent?: (id: string, title: string) => void; onOpenThread?: (id: string) => void; onOpen?: OpenSubagent;
}) {
  const provider = agents.find((agent) => agent.id === item.agentId);
  const model = provider?.models.find((entry) => entry.id === item.modelId);
  const live = item.status === "running" && (child?.running ?? true);
  const waiting = !!child?.awaitingApproval && item.status === "running";
  const status = waiting ? "Venter på godkjenning" : subagentStatus[item.status];
  const started = child?.createdAt ?? item.createdAt;
  return (
    <section data-message-id={item.id} aria-label={`Underagent: ${item.title}`} className="t3-subagent-card" data-status={item.status}>
      <div className="flex min-w-0 items-center gap-2.5">
        <span className="t3-subagent-mark">
          {provider ? <AgentBrandIcon brand={provider.brand} size={16} /> : <Bot size={16} aria-hidden="true" />}
          {live && <span aria-hidden="true" className="t3-live-dot" />}
        </span>
        <div className="min-w-0 flex-1">
          {onOpen && child ? <button type="button" className="t3-subagent-open" title={`${item.title} · Ctrl/⌘-klikk åpner hele tråden`}
            onClick={(event) => onOpen(item, event)}
            onMouseDown={(event) => { if (event.button === 1) event.preventDefault(); }}
            onAuxClick={(event) => { if (event.button === 1) { event.preventDefault(); onOpen(item, event); } }}>{item.title}</button>
            : <p className="truncate text-[0.8125rem] font-medium text-foreground" title={item.title}>{item.title}</p>}
          <p className="flex min-w-0 items-center gap-1.5 text-[0.71875rem] text-muted">
            <span role="status" className={waiting ? "text-warning" : item.status === "error" ? "text-danger" : live ? "text-accent-fg" : ""}>{status}</span>
            {item.role && <span className="t3-pill">{item.role}</span>}
            <span className="truncate">{[provider?.name, model?.name].filter(Boolean).join(" · ")}</span>
          </p>
        </div>
        <span className="shrink-0 text-[0.75rem] tabular-nums text-muted">{live ? formatElapsed(now - started) : ""}</span>
      </div>
      {(item.branch || item.isolation === "worktree") && <p className="mt-1.5 flex items-center gap-1 text-[0.71875rem] text-faint">
        <GitBranch size={11} aria-hidden="true" /><span className="truncate font-mono">{item.branch ?? "Eget arbeidstre"}</span>
      </p>}
      {item.summary && <div className="t3-subagent-summary"><Markdown text={item.summary} /></div>}
      <div className="mt-2 flex flex-wrap gap-1.5">
        {onOpenSubagent && <button type="button" className="t3-chip-button" disabled={!child} onClick={() => onOpenSubagent(item.childThreadId, item.title)}>
          <PanelRight size={13} aria-hidden="true" /> Åpne i sidepanel
        </button>}
        {onOpenThread && <button type="button" className="t3-chip-button" disabled={!child} onClick={() => onOpenThread(item.childThreadId)}>
          <ExternalLink size={13} aria-hidden="true" /> Åpne tråd
        </button>}
      </div>
    </section>
  );
}

function RewindDialog({ item, hasCheckpoint, onClose, onConfirm }: {
  item: Extract<TimelineItem, { type: "user" }>; hasCheckpoint: boolean; onClose: () => void;
  onConfirm: (restoreFiles: boolean) => Promise<void>;
}) {
  const [restore, setRestore] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  return (
    <ModalFrame title="Rediger fra denne meldingen?" widthClass="max-w-md" onClose={onClose}>
      <div className="grid gap-4 p-5 text-sm">
        <p>Meldingen og alt etter den fjernes fra tråden. Teksten legges tilbake i meldingsfeltet så du kan endre den og sende på nytt.</p>
        <blockquote className="max-h-28 overflow-auto rounded-lg border border-border bg-surface px-3 py-2 text-[0.8125rem] text-muted [overflow-wrap:anywhere]">{item.text}</blockquote>
        {hasCheckpoint ? <label className="flex items-start gap-2.5">
          <input type="checkbox" className="mt-0.5" checked={restore} onChange={(event) => setRestore(event.target.checked)} />
          <span>Gjenopprett også filer fra sjekkpunkt<span className="block text-xs text-muted">Filene settes tilbake til slik de var før denne turen.</span></span>
        </label> : <p className="text-xs text-muted">Det finnes ikke et filsjekkpunkt for denne turen, så bare samtalen spoles tilbake.</p>}
        {error && <p role="alert" className="text-danger">{error}</p>}
        <div className="flex justify-end gap-2">
          <button type="button" data-modal-initial className={outlineButtonClass} onClick={onClose}>Avbryt</button>
          <button type="button" className={primaryButtonClass} disabled={pending} onClick={async () => {
            setPending(true);
            setError("");
            try { await onConfirm(restore); onClose(); }
            catch (failure) { setError(actionError(failure)); }
            finally { setPending(false); }
          }}><RotateCcw size={14} aria-hidden="true" /> {pending ? "Spoler tilbake…" : "Spol tilbake"}</button>
        </div>
      </div>
    </ModalFrame>
  );
}

export function Timeline({ className = "", onOpenDiff, onOpenThread, onOpenSubagent, onRewound, onForked, findRequest = 0, source, compact = false }: TimelineProps) {
  const store = useAppStore();
  const { draftText, agents, reportError, preferences, settings, threads } = store;
  const threadId = source ? source.threadId : store.threadId;
  const thread = source ? source.thread : store.thread;
  const timeline = source ? source.timeline : store.timeline;
  const running = source ? source.running : store.running;
  const respondingToApproval = source ? source.respondingToApproval : store.respondingToApproval;
  const respondToApproval = source ? source.respondToApproval : store.respondToApproval;
  const answeredBy = useMemo(() => turnAgents(timeline, thread?.agentId ?? null, thread?.modelId ?? null),
    [timeline, thread?.agentId, thread?.modelId]);
  function agentFor(turnId: string | null): TurnAgent | null {
    const entry = turnId === null ? undefined : answeredBy.get(turnId);
    const agent = entry && agents.find(({ id }) => id === entry.agentId);
    return agent && agent.brand !== "demo" ? { brand: agent.brand, label: modelName(agents, entry.agentId, entry.modelId) } : null;
  }
  const latestTurn = timeline.findLast(({ turnId }) => turnId !== null)?.turnId ?? null;
  const approval = getPendingApproval(timeline);
  const scroller = useRef<HTMLDivElement>(null);
  const root = useRef<HTMLDivElement>(null);
  const follow = useRef(true);
  // «⌄ Rull til bunnen»: shown once the reader is more than 160 px above the end (also when new output arrives).
  const [awayFromEnd, setAwayFromEnd] = useState(false);
  const measureEnd = () => { const box = scroller.current; if (box) setAwayFromEnd(showScrollToEnd(box)); };
  function scrollToEnd() {
    const box = scroller.current;
    if (!box) return;
    follow.current = true;
    const smooth = typeof matchMedia !== "function" || !matchMedia("(prefers-reduced-motion: reduce)").matches;
    box.scrollTo({ top: box.scrollHeight, behavior: smooth ? "smooth" : "auto" });
    setAwayFromEnd(false);
  }
  const previousThread = useRef<string | null>(null);
  const [now, setNow] = useState(() => Date.now());
  const liveSubagents = timeline.some((item) => item.type === "subagent" && item.status === "running");
  // Previews are cached per answer and an unchanged list keeps its identity, so streaming ticks stay cheap.
  const minimapRef = useRef<MinimapEntry[]>([]);
  const minimap = useMemo(() => {
    const next = source ? [] : minimapEntries(timeline);
    if (sameMinimapEntries(minimapRef.current, next)) return minimapRef.current;
    minimapRef.current = next;
    return next;
  }, [source, timeline]);
  const toolVisibility = settings.toolCallVisibility ?? "all";

  const [find, setFind] = useState<{ open: boolean; query: string; index: number; focus: number }>({ open: false, query: "", index: 0, focus: 0 });
  const restoreFocus = useRef<HTMLElement | null>(null);
  const [usage, setUsage] = useState<{ threadId: string; value: ThreadUsage }>();
  const [checkpoints, setCheckpoints] = useState<{ threadId: string; turns: Set<string> }>();
  const [rewinding, setRewinding] = useState<Extract<TimelineItem, { type: "user" }> | null>(null);
  const seenFind = useRef(0);
  const hits = useMemo(() => find.open ? findHits(searchableItems(timeline), find.query) : [], [find.open, find.query, timeline]);
  const activeHit = hits.length ? hits[Math.min(find.index, hits.length - 1)] : null;

  useLayoutEffect(() => {
    if (source || findRequest <= seenFind.current) return;
    seenFind.current = findRequest;
    if (!find.open) restoreFocus.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    setFind((current) => ({ ...current, open: true, focus: current.focus + 1 }));
  }, [findRequest, source]);

  useEffect(() => {
    // Highlights live in one global registry: a side-panel subagent timeline must never clear the main thread's.
    if (source) return;
    if (!find.open) { paintFindHighlights(null, "", null, 0); return; }
    const frame = requestAnimationFrame(() => {
      const active = paintFindHighlights(scroller.current, find.query, activeHit?.itemId ?? null, activeHit?.occurrence ?? 0);
      const box = scroller.current;
      if (!box || !activeHit) return;
      const rect = active?.getBoundingClientRect() ?? box.querySelector(`[data-message-id="${CSS.escape(activeHit.itemId)}"]`)?.getBoundingClientRect();
      if (!rect) return;
      const outer = box.getBoundingClientRect();
      if (rect.top < outer.top + 48 || rect.bottom > outer.bottom - 24) box.scrollTop += rect.top - outer.top - outer.height / 2;
    });
    return () => cancelAnimationFrame(frame);
  }, [source, find.open, find.query, activeHit?.itemId, activeHit?.occurrence, timeline]);

  useEffect(() => () => { if (!source) paintFindHighlights(null, "", null, 0); }, [source]);
  useEffect(() => { setFind((current) => current.open ? { ...current, open: false, query: "", index: 0 } : current); }, [threadId]);

  useEffect(() => {
    if (!liveSubagents) return;
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [liveSubagents]);

  useEffect(() => {
    if (!threadId || !settings.showTokenCounts || running || source) return;
    let active = true;
    void api.getThreadDetails(threadId).then(details => {
      if (active) setUsage({ threadId, value: details.usage });
    }).catch(() => {});
    return () => { active = false; };
  }, [threadId, settings.showTokenCounts, running, source]);

  useEffect(() => {
    if (!threadId || running || source) return;
    let active = true;
    void api.listCheckpoints(threadId).then((list) => {
      if (active) setCheckpoints({ threadId, turns: new Set(list.map((entry) => entry.turnId)) });
    }).catch(() => {});
    return () => { active = false; };
  }, [threadId, running, source, timeline.length]);

  useLayoutEffect(() => {
    if (previousThread.current !== threadId) {
      previousThread.current = threadId;
      follow.current = true;
    }
    // While find is open the view stays where the user is reading.
    if (follow.current && !find.open && scroller.current) scroller.current.scrollTop = scroller.current.scrollHeight;
    measureEnd();
  }, [threadId, timeline, find.open]);

  useEffect(() => {
    if (source || !approval || draftText.trim() || respondingToApproval) return;
    function shortcuts(event: KeyboardEvent) {
      if (!approval || event.defaultPrevented || event.repeat || event.isComposing || event.shiftKey
        || event.altKey || event.metaKey || event.ctrlKey || !["Enter", "Escape"].includes(event.key)) return;
      const target = event.target instanceof Element ? event.target : null;
      // Never approve or deny from the right panel, the terminal, a modal, or while the timeline itself is hidden
      // (for example behind a maximized right panel).
      if (documentShortcutBlocked(target, root.current)) return;
      if (target?.closest('input, textarea, select, [contenteditable="true"]') && !target.matches("[data-composer-input]")) return;
      if (event.key === "Enter" && target?.closest("button, a[href], summary, [role=button]")) return;
      event.preventDefault();
      void respondToApproval(approval.approvalId, event.key === "Enter" ? "allow" : "deny").catch(reportError);
    }
    document.addEventListener("keydown", shortcuts);
    return () => document.removeEventListener("keydown", shortcuts);
  }, [source, approval, draftText, reportError, respondToApproval, respondingToApproval]);

  function closeFind() {
    setFind((current) => ({ ...current, open: false, query: "", index: 0 }));
    const target = restoreFocus.current;
    requestAnimationFrame(() => (target?.isConnected ? target : document.querySelector<HTMLElement>("[data-composer-input]"))?.focus({ preventScroll: true }));
  }

  async function fork(item: TimelineItem) {
    if (!threadId) return;
    try {
      const created = await api.forkThread(threadId, { upToItemId: item.id });
      onForked?.(created);
    } catch (failure) { reportError(failure); }
  }

  const reveal = activeHit?.itemId ?? null;
  const canEdit = !source && !running && !!threadId;

  /** A subagent still works while its item says so and its child thread (when loaded) has not finished. */
  function subagentLive(item: SubagentItem) {
    return item.status === "running" && (threads.find((entry) => entry.id === item.childThreadId)?.running ?? true);
  }

  const openSubagent: OpenSubagent = (item, event) => {
    const mainView = subagentOpenTarget(settings.subagentOpenTarget, event) === "main-view";
    if ((mainView || !onOpenSubagent) && onOpenThread) onOpenThread(item.childThreadId);
    else onOpenSubagent?.(item.childThreadId, item.title);
  };

  function subagentCard(item: SubagentItem) {
    return <SubagentCard key={item.id} item={item} child={threads.find((entry) => entry.id === item.childThreadId)} agents={agents} now={now}
      onOpenSubagent={onOpenSubagent} onOpenThread={onOpenThread} onOpen={onOpenSubagent || onOpenThread ? openSubagent : undefined} />;
  }

  /** «Stopp» on the waiting line stops the running subagents themselves (their child threads), not the parent turn. */
  async function stopSubagents(items: readonly SubagentItem[]) {
    const running = items.filter(subagentLive).map((item) => item.childThreadId);
    const results = await Promise.allSettled(running.map((id) => store.client.stopThread(id)));
    const failed = results.find((result) => result.status === "rejected");
    if (failed) reportError((failed as PromiseRejectedResult).reason);
  }

  function renderRow(row: DisplayRow, muted = false, finalAnswer: string | null = null): ReactNode {
    if ("steps" in row) return <StepGroup key={row.steps[0].id} steps={row.steps} reveal={reveal} />;
    if ("cluster" in row) return <SubagentCluster key={`cluster-${row.cluster[0].id}`} items={row.cluster} agents={agents} now={now}
      isRunning={subagentLive} reveal={reveal} renderCard={subagentCard} />;
    const { item } = row;
    switch (item.type) {
      case "user":
        return <div key={item.id} className="group/turn ml-auto flex w-fit max-w-[88%] flex-col items-end">
          <div data-message-id={item.id} title={formatTimestamp(item.createdAt, settings.timestampFormat, true)}
            className="t3-user-bubble" aria-label="Du">
            <Markdown text={item.text} />
            {!!item.attachmentIds?.length && <ul aria-label="Vedlegg" className="mt-2 flex flex-wrap gap-1.5">
              {item.attachmentIds.map((id) => <li key={id}><a href={api.attachmentUrl(id)} className="t3-attachment-link" download>
                <Paperclip size={12} aria-hidden="true" /> Vedlegg</a></li>)}
            </ul>}
          </div>
          {!source && <div className="t3-turn-actions" role="toolbar" aria-label="Handlinger for meldingen">
            <CopyAction text={item.text} />
            <ActionButton label="Rediger herfra / spol tilbake" disabled={!canEdit} onClick={() => setRewinding(item)}><RotateCcw size={14} aria-hidden="true" /></ActionButton>
            <ActionButton label="Forgren tråd herfra" disabled={!threadId || running} onClick={() => void fork(item)}><GitFork size={14} aria-hidden="true" /></ActionButton>
          </div>}
        </div>;
      case "assistant":
        return <div key={item.id} className="group/turn">
          <article data-message-id={item.id}
            title={formatTimestamp(item.createdAt, settings.timestampFormat, true)} aria-label="Agent" aria-busy={item.streaming} className={muted ? "text-[0.8125rem] text-muted" : ""}>
            <Markdown text={item.text} />
            {item.streaming && <span role="status" className="mt-1 inline-block size-2 rounded-full bg-accent motion-safe:animate-pulse"
              aria-label="Agenten skriver" />}
          </article>
          {!source && !muted && item.id === finalAnswer && !item.streaming && <div className="t3-turn-actions t3-turn-actions-start" role="toolbar" aria-label="Handlinger for svaret">
            <CopyAction text={item.text} />
            <ActionButton label="Forgren tråd herfra" disabled={!threadId || running} onClick={() => void fork(item)}><GitFork size={14} aria-hidden="true" /></ActionButton>
          </div>}
        </div>;
      case "html_preview":
        return <HtmlTimelinePreview key={item.id} html={item.html} title={item.title} height={item.height} />;
      case "subagent":
        return subagentCard(item);
      case "diff":
        return <Diff key={item.id} path={item.path} patch={item.patch} />;
      case "approval":
        return <ApprovalCard key={item.id} item={item} busy={respondingToApproval !== null}
          onDecision={(decision) => { void respondToApproval(item.approvalId, decision).catch(reportError); }} />;
      case "plan": {
        const live = running && item.turnId === latestTurn;
        return <section key={item.id} aria-label="Plan" className="rounded-xl border border-border bg-surface px-3.5 py-2.5">
          <div className="mb-1.5 flex items-center gap-2 text-xs font-medium text-muted">
            <ListChecks size={14} aria-hidden="true" /> Plan
          </div>
          <ul className="space-y-1">
            {item.steps.map((step, index) => {
              const inProgress = step.status === "in_progress" && live;
              const Icon = step.status === "completed" ? Check : inProgress ? LoaderCircle : Circle;
              const label = step.status === "completed" ? "Ferdig" : inProgress ? "Pågår" : step.status === "in_progress" ? "Avbrutt" : "Venter";
              return <li key={index} className="flex items-start gap-2 text-sm [overflow-wrap:anywhere]">
                <Icon size={14} aria-hidden="true" className={`mt-1 shrink-0 ${step.status === "completed" ? "text-success" : step.status === "pending" ? "text-faint" : "text-accent-fg"} ${inProgress ? "motion-safe:animate-spin" : ""}`} />
                <span className={step.status === "completed" ? "text-muted" : ""}><span className="sr-only">{label}. </span>{renderInline(step.text, 0, true, preferences.renderMath)}</span>
              </li>;
            })}
          </ul>
        </section>;
      }
      case "model_switch":
        return <div key={item.id} role="status" className="flex items-center gap-2 text-xs text-muted">
          <span className="h-px flex-1 bg-border" />
          <span className="flex min-w-0 items-center gap-1.5" aria-label="Byttet til reservemodell">
            <span className="truncate">{modelName(agents, item.previousAgentId, item.previousModelId)}</span>
            <ArrowRight size={13} aria-hidden="true" className="shrink-0" />
            <span className="truncate">{modelName(agents, item.agentId, item.modelId)}</span>
          </span>
          <span className="h-px flex-1 bg-border" />
        </div>;
      case "notice":
        return <div key={item.id} data-message-id={item.id} role={item.level === "error" ? "alert" : "status"}
          className={`flex items-start gap-2 rounded-lg px-3 py-2 text-xs ${item.level === "error" ? "bg-red-500/8 text-danger" : item.level === "warning" ? "bg-amber-500/8 text-warning" : "bg-hover text-muted"}`}>
          <CircleAlert size={14} aria-hidden="true" className="mt-0.5 shrink-0" />
          <Markdown text={item.text} />
        </div>;
    }
  }

  return (
    <div ref={root} className={`relative flex min-h-0 flex-1 flex-col ${className}`}>
    {find.open && <ThreadFindBar query={find.query} count={hits.length} index={Math.min(find.index, Math.max(0, hits.length - 1))} focusRequest={find.focus}
      onQuery={(query) => setFind((current) => ({ ...current, query, index: 0 }))}
      onStep={(delta) => setFind((current) => ({ ...current, index: (Math.min(current.index, hits.length - 1) + delta + hits.length) % hits.length }))}
      onClose={closeFind} />}
    {!source && <TimelineMinimap entries={minimap} scroller={scroller} />}
    <div ref={scroller} aria-label="Tidslinje" className="min-h-0 flex-1 overflow-x-hidden overflow-y-auto overscroll-contain"
      onScroll={(event) => {
        const { scrollHeight, scrollTop, clientHeight } = event.currentTarget;
        follow.current = scrollHeight - scrollTop - clientHeight <= 80;
        const away = showScrollToEnd({ scrollHeight, scrollTop, clientHeight });
        if (away !== awayFromEnd) setAwayFromEnd(away);
      }}>
      <MarkdownSettings math={preferences.renderMath}>
      <div className="w-[100cqw] max-w-full">
        <div className={`mx-auto max-w-[var(--chat-width)] space-y-5 text-[0.875rem] leading-relaxed ${compact ? "px-4 pt-4 pb-6" : "px-6 pt-10 pb-8"}`}>
          {settings.showTokenCounts && usage && usage.threadId === threadId && <p className="text-right text-xs text-muted">
            {usage.value.inputTokens.toLocaleString("nb-NO")} inn · {usage.value.outputTokens.toLocaleString("nb-NO")} ut
          </p>}
          {!timeline.length && source && <p className="text-[0.8125rem] text-muted" role="status">Ingen meldinger ennå.</p>}
          {splitTurns(timeline).map(({ turnId, items }, index) => {
            const live = running && turnId !== null && turnId === latestTurn;
            const turn = foldTurn(items, live || turnId === null);
            const { diffs, durationMs } = turn;
            // «Synlighet for verktøykall» hides steps after folding, so «Jobbet i …» still spans the whole turn.
            const visible = filterToolCalls(turn.visible, toolVisibility);
            const folded = filterToolCalls(turn.folded, toolVisibility);
            const rows: DisplayRow[] = clusterSubagents(rowsFor(visible),
              (row) => "item" in row && row.item.type === "subagent" ? row.item : undefined);
            const cluster = rows.find((row): row is { cluster: SubagentItem[] } => "cluster" in row)?.cluster;
            const agent = live || turnId === null ? null : agentFor(turnId);
            const finalAnswer = live ? null : visible.findLast((item) => item.type === "assistant")?.id ?? null;
            const foldAt = Math.max(0, rows.findIndex((row) => !("item" in row && row.item.type === "user")));
            const fold = folded.length > 0 && (
              <FoldedWork key={`folded-${preferences.autoFoldWork}`} items={folded} durationMs={durationMs} agent={agent}
                defaultOpen={!preferences.autoFoldWork} reveal={reveal}>
                {rowsFor(folded).map((row) => renderRow(row, true))}
              </FoldedWork>
            );
            const nodes = rows.map((row) => renderRow(row, false, finalAnswer));
            if (fold) nodes.splice(rows.some((row) => !("item" in row && row.item.type === "user")) ? foldAt : rows.length, 0, fold);
            // Without a fold, a finished answer gets a quiet attribution line instead.
            else if (agent && visible.some((item) => item.type === "assistant")) nodes.push(
              <p key="answered-by" className="flex items-center gap-1.5 text-[0.75rem] text-faint">
                <TurnMark agent={{ ...agent, label: "" }} /><span className="truncate">{agent.label}</span>
              </p>,
            );
            return <div key={turnId ?? `loose-${items[0].id}-${index}`} className="space-y-4">
              {nodes}
              {cluster && <SubagentWaitingLine items={cluster} now={now} isRunning={subagentLive}
                onStop={threadId ? () => stopSubagents(cluster) : undefined} />}
              {diffs.length > 0 && <DiffSummary diffs={diffs} onOpenDiff={onOpenDiff} />}
            </div>;
          })}
        </div>
      </div>
      </MarkdownSettings>
    </div>
    {!source && <CiteSelectionButton container={scroller} />}
    {awayFromEnd && timeline.length > 0 && <button type="button" className="t3-scroll-end" onClick={scrollToEnd}
      aria-label="Rull til bunnen av tidslinjen" title="Rull til bunnen">
      <ChevronDown size={14} aria-hidden="true" />Rull til bunnen
    </button>}
    {rewinding && threadId && <RewindDialog item={rewinding} onClose={() => setRewinding(null)}
      hasCheckpoint={!!rewinding.turnId && checkpoints?.threadId === threadId && checkpoints.turns.has(rewinding.turnId)}
      onConfirm={async (restoreCheckpoint) => {
        await api.rewindThread(threadId, { itemId: rewinding.id, restoreCheckpoint });
        onRewound?.(rewinding.text);
      }} />}
    </div>
  );
}
