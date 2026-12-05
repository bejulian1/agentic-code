import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import {
  ArrowRight, Bot, Brain, Check, ChevronRight, Circle, CircleAlert, FileDiff, ListChecks, LoaderCircle,
  ShieldAlert, Terminal, X,
} from "lucide-react";
import type { AgentStatus, ApprovalResponse, ThreadUsage, TimelineItem } from "../../../shared/protocol.ts";
import { getPendingApproval, useAppStore } from "../state/store.tsx";
import { AgentBrandIcon } from "./BrandIcons.tsx";
import { api } from "../lib/api.ts";
import { formatTimestamp } from "../lib/themes.ts";
import { HtmlTimelinePreview, Markdown, MarkdownSettings, renderInline } from "./RichMarkdown.tsx";

type Approval = Extract<TimelineItem, { type: "approval" }>;
type Step = Extract<TimelineItem, { type: "thinking" | "tool" }>;
type Row = { item: Exclude<TimelineItem, Step> } | { steps: Step[] };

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

function StepGroup({ steps }: { steps: Step[] }) {
  const thinking = steps[0].type === "thinking";
  const active = steps.some((step) => step.type === "thinking" ? step.streaming : step.status === "running");
  const failed = steps.some((step) => step.type === "tool" && step.status === "error");
  const Icon = thinking ? Brain : Terminal;
  return (
    <details open={active} className="group">
      <summary className="flex w-fit max-w-full cursor-pointer list-none items-center gap-2 rounded-md py-1 pr-2 text-[0.78125rem] text-muted hover:text-foreground [&::-webkit-details-marker]:hidden">
        <Icon size={13} className="shrink-0" aria-hidden="true" />
        <span className="min-w-0 truncate">
          {thinking ? "Tankegang" : steps.length === 1 && steps[0].type === "tool" ? steps[0].name : `${steps.length} verktøytrinn`}
        </span>
        {active && <LoaderCircle size={12} aria-label="Pågår" className="shrink-0 motion-safe:animate-spin" />}
        {failed && <CircleAlert size={12} aria-label="Et trinn feilet" className="shrink-0 text-danger" />}
        <ChevronRight size={12} className="shrink-0 opacity-70 group-open:rotate-90" aria-hidden="true" />
      </summary>
      <div className="mt-1 mb-1 ml-1.5 space-y-2.5 border-l border-border pl-3.5 text-xs leading-relaxed text-muted">
        {steps.map((step) => step.type === "thinking" ? <Markdown key={step.id} text={step.text} /> : (
          <div key={step.id} className="min-w-0 space-y-1.5">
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

function FoldedWork({ items, durationMs, agent, defaultOpen = false, children }: {
  items: readonly TimelineItem[]; durationMs: number; agent?: TurnAgent | null; defaultOpen?: boolean; children: ReactNode;
}) {
  const [open, setOpen] = useState(defaultOpen);
  const listId = useId();
  const tools = items.filter((item) => item.type === "tool").length;
  return (
    <div>
      <button type="button" aria-expanded={open} aria-controls={listId} onClick={() => setOpen(!open)}
        title={[agent?.label, tools ? `${tools} verktøytrinn` : ""].filter(Boolean).join(" · ") || undefined}
        className="flex w-full items-center gap-1.5 border-b border-border pb-2 text-left text-[0.8125rem] text-muted hover:text-foreground">
        {agent && <TurnMark agent={agent} />}
        <span>{formatWorkedFor(durationMs)}</span>
        <ChevronRight size={13} aria-hidden="true" className={`shrink-0 transition-transform ${open ? "rotate-90" : ""}`} />
      </button>
      <div id={listId} hidden={!open} className="mt-2 space-y-2 opacity-90">{open && children}</div>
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

interface TimelineProps {
  className?: string;
  /** Opens the diff in the Git panel. */
  onOpenDiff?: () => void;
  onOpenThread?: (id: string) => void;
  findRequest?: number;
}

export function Timeline({ className = "", onOpenDiff, onOpenThread, findRequest = 0 }: TimelineProps) {
  const { timeline, threadId, thread, draftText, agents, running, respondingToApproval, respondToApproval, reportError, preferences, settings, threads } = useAppStore();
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
  const follow = useRef(true);
  const previousThread = useRef<string | null>(null);

  const [findOpen, setFindOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [matchIndex, setMatchIndex] = useState(0);
  const [usage, setUsage] = useState<{ threadId: string; value: ThreadUsage }>();
  const findInput = useRef<HTMLInputElement>(null);
  const seenFind = useRef(0);
  const matches = useMemo(() => {
    const term = query.trim().toLocaleLowerCase("nb-NO");
    return term ? timeline.filter(item => (item.type === "user" || item.type === "assistant")
      && item.text.toLocaleLowerCase("nb-NO").includes(term)).map(item => item.id) : [];
  }, [query, timeline]);
  const selectedMatch = matches[Math.min(matchIndex, matches.length - 1)];

  useLayoutEffect(() => {
    if (findRequest <= seenFind.current) return;
    seenFind.current = findRequest;
    setFindOpen(true);
    requestAnimationFrame(() => { findInput.current?.focus(); findInput.current?.select(); });
  }, [findRequest]);

  useLayoutEffect(() => {
    if (selectedMatch) scroller.current?.querySelector(`[data-message-id="${CSS.escape(selectedMatch)}"]`)?.scrollIntoView({ block: "center" });
  }, [selectedMatch]);

  useEffect(() => {
    if (!threadId || !settings.showTokenCounts || running) return;
    let active = true;
    void api.getThreadDetails(threadId).then(details => {
      if (active) setUsage({ threadId, value: details.usage });
    }).catch(() => {});
    return () => { active = false; };
  }, [threadId, settings.showTokenCounts, running]);

  useLayoutEffect(() => {
    if (previousThread.current !== threadId) {
      previousThread.current = threadId;
      follow.current = true;
    }
    if (follow.current && scroller.current) scroller.current.scrollTop = scroller.current.scrollHeight;
  }, [threadId, timeline]);

  useEffect(() => {
    if (!approval || draftText.trim() || respondingToApproval) return;
    function shortcuts(event: KeyboardEvent) {
      if (!approval || event.defaultPrevented || event.repeat || event.isComposing || event.shiftKey
        || event.altKey || event.metaKey || event.ctrlKey || !["Enter", "Escape"].includes(event.key)) return;
      const target = event.target instanceof Element ? event.target : null;
      if (document.querySelector('dialog[open], [aria-modal="true"]:not([hidden])') || target?.closest("[data-shortcut-scope]")) return;
      if (target?.closest('input, textarea, select, [contenteditable="true"]') && !target.matches("[data-composer-input]")) return;
      if (event.key === "Enter" && target?.closest("button, a[href], summary, [role=button]")) return;
      event.preventDefault();
      void respondToApproval(approval.approvalId, event.key === "Enter" ? "allow" : "deny").catch(reportError);
    }
    document.addEventListener("keydown", shortcuts);
    return () => document.removeEventListener("keydown", shortcuts);
  }, [approval, draftText, reportError, respondToApproval, respondingToApproval]);

  function renderRow(row: Row, muted = false): ReactNode {
    if ("steps" in row) return <StepGroup key={row.steps[0].id} steps={row.steps} />;
    const { item } = row;
    switch (item.type) {
      case "user":
        return <div key={item.id} data-message-id={item.id} data-find-match={selectedMatch === item.id || undefined}
          title={formatTimestamp(item.createdAt, settings.timestampFormat, true)} className="ml-auto w-fit max-w-[88%] rounded-2xl border border-border bg-surface px-4 py-2.5" aria-label="Du">
          <Markdown text={item.text} />
        </div>;
      case "assistant":
        return <article key={item.id} data-message-id={item.id} data-find-match={selectedMatch === item.id || undefined}
          title={formatTimestamp(item.createdAt, settings.timestampFormat, true)} aria-label="Agent" aria-busy={item.streaming} className={muted ? "text-[0.8125rem] text-muted" : ""}>
          <Markdown text={item.text} />
          {item.streaming && <span role="status" className="mt-1 inline-block size-2 rounded-full bg-accent motion-safe:animate-pulse"
            aria-label="Agenten skriver" />}
        </article>;
      case "html_preview":
        return <HtmlTimelinePreview key={item.id} html={item.html} title={item.title} height={item.height} />;
      case "subagent": {
        const child = threads.find(thread => thread.id === item.childThreadId);
        const provider = agents.find(agent => agent.id === item.agentId);
        const status = child?.awaitingApproval && item.status === "running" ? "Venter på godkjenning"
          : { running: "Pågår", done: "Ferdig", error: "Feilet", stopped: "Stoppet" }[item.status];
        return <section key={item.id} className="rounded-xl border border-border bg-surface p-3 text-sm" aria-label="Underagent">
          <div className="flex items-center gap-2">
            {provider ? <AgentBrandIcon brand={provider.brand} /> : <Bot size={16} />}
            <button type="button" className="min-w-0 truncate rounded text-left font-medium hover:underline disabled:opacity-65"
              disabled={!child || !onOpenThread} onClick={() => onOpenThread?.(item.childThreadId)}>{item.title}</button>
            <span className="ml-auto shrink-0 text-xs text-muted" role="status">{status}</span>
          </div>
          <p className="mt-1 text-xs text-muted">{[provider?.name, item.role, item.branch].filter(Boolean).join(" · ")}</p>
          {item.summary && <div className="mt-2 border-t border-border pt-2"><Markdown text={item.summary} /></div>}
        </section>;
      }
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
        return <div key={item.id} role={item.level === "error" ? "alert" : "status"}
          className={`flex items-start gap-2 rounded-lg px-3 py-2 text-xs ${item.level === "error" ? "bg-red-500/8 text-danger" : item.level === "warning" ? "bg-amber-500/8 text-warning" : "bg-hover text-muted"}`}>
          <CircleAlert size={14} aria-hidden="true" className="mt-0.5 shrink-0" />
          <Markdown text={item.text} />
        </div>;
    }
  }

  return (
    <>
    {findOpen && <form className="flex items-center gap-2 border-b border-border px-4 py-2" data-shortcut-scope=""
      onSubmit={event => { event.preventDefault(); if (matches.length) setMatchIndex(index => (index + 1) % matches.length); }}>
      <input ref={findInput} aria-label="Finn i tråd" placeholder="Finn i tråd" className="min-w-0 flex-1 rounded border border-border bg-surface px-2 py-1 text-sm"
        value={query} onChange={event => { setQuery(event.target.value); setMatchIndex(0); }}
        onKeyDown={event => {
          if (event.key === "Escape" && !event.defaultPrevented) { event.preventDefault(); setQuery(""); setFindOpen(false); }
        }} />
      <span className="text-xs text-muted" aria-live="polite">{matches.length ? `${Math.min(matchIndex + 1, matches.length)} av ${matches.length}` : "Ingen treff"}</span>
      <button type="submit" className="rounded px-2 py-1 text-xs hover:bg-hover" disabled={!matches.length}>Neste</button>
      <button type="button" className="rounded p-1 hover:bg-hover" aria-label="Lukk søk i tråd" onClick={() => { setQuery(""); setFindOpen(false); }}>
        <X size={15} />
      </button>
    </form>}
    <div ref={scroller} aria-label="Tidslinje" className={`min-h-0 flex-1 overflow-x-hidden overflow-y-auto overscroll-contain ${className}`}
      onScroll={(event) => {
        const { scrollHeight, scrollTop, clientHeight } = event.currentTarget;
        follow.current = scrollHeight - scrollTop - clientHeight <= 80;
      }}>
      <MarkdownSettings math={preferences.renderMath}>
      <div className="w-[100cqw]">
        <div className="mx-auto max-w-[var(--chat-width)] space-y-5 px-6 pt-10 pb-8 text-[0.875rem] leading-relaxed">
          {settings.showTokenCounts && usage && usage.threadId === threadId && <p className="text-right text-xs text-muted">
            {usage.value.inputTokens.toLocaleString("nb-NO")} inn · {usage.value.outputTokens.toLocaleString("nb-NO")} ut
          </p>}
          {splitTurns(timeline).map(({ turnId, items }, index) => {
            const live = running && turnId !== null && turnId === latestTurn;
            const { visible, folded, diffs, durationMs } = foldTurn(items, live || turnId === null);
            const rows = rowsFor(visible);
            const agent = live || turnId === null ? null : agentFor(turnId);
            const foldAt = Math.max(0, rows.findIndex((row) => !("item" in row && row.item.type === "user")));
            const fold = folded.length > 0 && (
              <FoldedWork key={`folded-${preferences.autoFoldWork}`} items={folded} durationMs={durationMs} agent={agent}
                defaultOpen={!preferences.autoFoldWork}>
                {rowsFor(folded).map((row) => renderRow(row, true))}
              </FoldedWork>
            );
            const nodes = rows.map((row) => renderRow(row));
            if (fold) nodes.splice(rows.some((row) => !("item" in row && row.item.type === "user")) ? foldAt : rows.length, 0, fold);
            // Without a fold, a finished answer gets a quiet attribution line instead.
            else if (agent && visible.some((item) => item.type === "assistant")) nodes.push(
              <p key="answered-by" className="flex items-center gap-1.5 text-[0.75rem] text-faint">
                <TurnMark agent={{ ...agent, label: "" }} /><span className="truncate">{agent.label}</span>
              </p>,
            );
            return <div key={turnId ?? `loose-${items[0].id}-${index}`} className="space-y-4">
              {nodes}
              {diffs.length > 0 && <DiffSummary diffs={diffs} onOpenDiff={onOpenDiff} />}
            </div>;
          })}
        </div>
      </div>
      </MarkdownSettings>
    </div>
    </>
  );
}
