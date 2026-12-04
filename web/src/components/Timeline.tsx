import { useEffect, useLayoutEffect, useRef, type ReactNode } from "react";
import {
  ArrowRight, Brain, Check, ChevronRight, Circle, CircleAlert, FileDiff, ListChecks, LoaderCircle,
  ShieldAlert, Terminal, X,
} from "lucide-react";
import type { AgentStatus, ApprovalResponse, TimelineItem } from "../../../shared/protocol.ts";
import { getPendingApproval, useAppStore } from "../state/store.tsx";

type Approval = Extract<TimelineItem, { type: "approval" }>;
type Step = Extract<TimelineItem, { type: "thinking" | "tool" }>;
type Row = { item: Exclude<TimelineItem, Step> } | { steps: Step[] };

const codeStyle = "overflow-x-auto rounded-lg border border-border bg-surface px-3 py-2.5 font-mono text-xs leading-relaxed";

function allowedLink(url: string) {
  try {
    return ["https:", "http:", "mailto:"].includes(new URL(url).protocol);
  } catch {
    return false;
  }
}

function inline(text: string): ReactNode[] {
  const parts: ReactNode[] = [];
  const tokens = /`([^`\n]+)`|\[([^\]\n]+)\]\(([^\s)]+)\)|\*\*([^*\n]+)\*\*|__([^_\n]+)__|\*([^*\n]+)\*|_([^_\n]+)_/g;
  let previous = 0;
  for (const token of text.matchAll(tokens)) {
    const at = token.index;
    parts.push(text.slice(previous, at));
    const [, code, label, url, bold, underscoreBold, italic, underscoreItalic] = token;
    if (code) parts.push(<code key={at} className="rounded bg-raised px-1 py-0.5 font-mono text-[0.9em]">{code}</code>);
    else if (label) parts.push(allowedLink(url)
      ? <a key={at} href={url} target="_blank" rel="noreferrer" className="text-accent underline underline-offset-2">{label}</a>
      : token[0]);
    else if (bold || underscoreBold) parts.push(<strong key={at}>{bold || underscoreBold}</strong>);
    else parts.push(<em key={at}>{italic || underscoreItalic}</em>);
    previous = at + token[0].length;
  }
  parts.push(text.slice(previous));
  return parts;
}

const fence = /^\s{0,3}(`{3,}|~{3,})\s*([\w+.#-]*)/;
const heading = /^\s{0,3}(#{1,6})\s+(.+)/;
const list = /^\s{0,3}([-+*]|\d+[.)])\s+(.+)/;
const quote = /^\s{0,3}>\s?/;
const divider = /^\s{0,3}(?:(?:\*\s*){3,}|(?:-\s*){3,}|(?:_\s*){3,})$/;
const startsBlock = (line: string) => !line.trim() || fence.test(line) || heading.test(line)
  || list.test(line) || quote.test(line) || divider.test(line);

export function Markdown({ text }: { text: string }) {
  const lines = text.replace(/\r\n?/g, "\n").split("\n");
  const output: ReactNode[] = [];
  let i = 0;
  while (i < lines.length) {
    const start = i;
    const line = lines[i++];
    if (!line.trim()) continue;
    const code = fence.exec(line);
    const title = heading.exec(line);
    const bullet = list.exec(line);
    if (code) {
      const end = new RegExp(`^\\s{0,3}${code[1][0]}{${code[1].length},}\\s*$`);
      while (i < lines.length && !end.test(lines[i])) i++;
      const contents = lines.slice(start + 1, i).join("\n");
      if (i < lines.length) i++;
      output.push(
        <figure key={start} className="overflow-hidden rounded-lg border border-border bg-surface">
          {code[2] && <figcaption className="border-b border-border px-3 py-1 text-[11px] text-muted">{code[2]}</figcaption>}
          <pre className="overflow-x-auto px-3 py-3 font-mono text-xs leading-relaxed"><code>{contents}</code></pre>
        </figure>,
      );
    } else if (title) {
      const Tag = title[1].length === 1 ? "h2" : title[1].length === 2 ? "h3" : "h4";
      output.push(<Tag key={start} className="font-semibold">{inline(title[2])}</Tag>);
    } else if (divider.test(line)) {
      output.push(<hr key={start} className="border-border" />);
    } else if (bullet) {
      const ordered = /^\d/.test(bullet[1]);
      const Tag = ordered ? "ol" : "ul";
      const items = [bullet[2]];
      for (let next = list.exec(lines[i] ?? ""); next && /^\d/.test(next[1]) === ordered; next = list.exec(lines[i] ?? "")) {
        items.push(next[2]);
        i++;
      }
      output.push(<Tag key={start} start={ordered ? Number.parseInt(bullet[1], 10) : undefined}
        className={`space-y-0.5 pl-5 ${ordered ? "list-decimal" : "list-disc"}`}>
        {items.map((item, index) => <li key={index}>{inline(item)}</li>)}
      </Tag>);
    } else if (quote.test(line)) {
      while (i < lines.length && quote.test(lines[i])) i++;
      output.push(<blockquote key={start} className="border-l-2 border-border pl-3 whitespace-pre-wrap text-muted">
        {inline(lines.slice(start, i).map((value) => value.replace(quote, "")).join("\n"))}
      </blockquote>);
    } else {
      while (i < lines.length && !startsBlock(lines[i])) i++;
      output.push(<p key={start} className="whitespace-pre-wrap">{inline(lines.slice(start, i).join("\n"))}</p>);
    }
  }
  return <div className="space-y-2.5 [overflow-wrap:anywhere]">{output}</div>;
}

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
            className="inline-flex items-center gap-1.5 rounded-lg bg-accent px-3 py-1.5 text-xs font-semibold text-on-accent hover:opacity-90 disabled:opacity-50">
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
    <details open={active} className="group rounded-lg border border-border bg-surface">
      <summary className="flex cursor-pointer list-none items-center gap-2 rounded-lg px-3 py-2 text-xs font-medium text-muted hover:bg-raised [&::-webkit-details-marker]:hidden">
        <ChevronRight size={13} className="shrink-0 group-open:rotate-90" aria-hidden="true" />
        <Icon size={14} className="shrink-0" aria-hidden="true" />
        <span className="min-w-0 flex-1 truncate">
          {thinking ? "Tankegang" : steps.length === 1 && steps[0].type === "tool" ? steps[0].name : `${steps.length} verktøytrinn`}
        </span>
        {active && <LoaderCircle size={13} aria-label="Pågår" className="shrink-0 motion-safe:animate-spin" />}
        {failed && <CircleAlert size={13} aria-label="Et trinn feilet" className="shrink-0 text-[light-dark(#991b1b,#fca5a5)]" />}
      </summary>
      <div className="space-y-2.5 border-t border-border px-3 py-2.5 text-xs leading-relaxed text-muted">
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

function modelName(agents: AgentStatus[], agentId: string, modelId: string | null) {
  const agent = agents.find(({ id }) => id === agentId);
  const model = agent?.models.find(({ id }) => id === modelId);
  return modelId ? `${agent?.name ?? agentId} · ${model?.name ?? modelId}` : agent?.name ?? agentId;
}

interface TimelineProps { className?: string }

export function Timeline({ className = "" }: TimelineProps) {
  const { timeline, threadId, draftText, agents, running, respondingToApproval, respondToApproval, reportError } = useAppStore();
  const latestTurn = timeline.findLast(({ turnId }) => turnId !== null)?.turnId ?? null;
  const approval = getPendingApproval(timeline);
  const scroller = useRef<HTMLDivElement>(null);
  const follow = useRef(true);
  const previousThread = useRef<string | null>(null);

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

  return (
    <div ref={scroller} aria-label="Tidslinje" className={`min-h-0 flex-1 overflow-x-hidden overflow-y-auto overscroll-contain ${className}`}
      onScroll={(event) => {
        const { scrollHeight, scrollTop, clientHeight } = event.currentTarget;
        follow.current = scrollHeight - scrollTop - clientHeight <= 80;
      }}>
      <div className="w-[100cqw]">
        <div className="mx-auto max-w-3xl space-y-3.5 px-5 py-5 text-sm leading-relaxed">
          {rowsFor(timeline).map((row) => {
            if ("steps" in row) return <StepGroup key={row.steps[0].id} steps={row.steps} />;
            const { item } = row;
            switch (item.type) {
              case "user":
                return <div key={item.id} className="ml-auto w-fit max-w-[92%] rounded-2xl bg-raised px-4 py-2.5" aria-label="Du">
                  <Markdown text={item.text} />
                </div>;
              case "assistant":
                return <article key={item.id} aria-label="Agent" aria-busy={item.streaming}>
                  <Markdown text={item.text} />
                  {item.streaming && <span role="status" className="mt-1 inline-block size-2 rounded-full bg-accent motion-safe:animate-pulse"
                    aria-label="Agenten skriver" />}
                </article>;
              case "diff":
                return <Diff key={item.id} path={item.path} patch={item.patch} />;
              case "approval":
                return <ApprovalCard key={item.id} item={item} busy={respondingToApproval !== null}
                  onDecision={(decision) => { void respondToApproval(item.approvalId, decision).catch(reportError); }} />;
              case "plan": {
                const live = running && item.turnId === latestTurn;
                return <section key={item.id} aria-label="Plan" className="rounded-lg border border-border bg-surface px-3 py-2.5">
                  <div className="mb-1.5 flex items-center gap-2 text-xs font-semibold text-muted">
                    <ListChecks size={15} aria-hidden="true" /> Plan
                  </div>
                  <ul className="space-y-1">
                    {item.steps.map((step, index) => {
                      const inProgress = step.status === "in_progress" && live;
                      const Icon = step.status === "completed" ? Check : inProgress ? LoaderCircle : Circle;
                      const label = step.status === "completed" ? "Ferdig" : inProgress ? "Pågår" : step.status === "in_progress" ? "Avbrutt" : "Venter";
                      return <li key={index} className="flex items-start gap-2 text-sm [overflow-wrap:anywhere]">
                        <Icon size={14} aria-hidden="true" className={`mt-1 shrink-0 ${step.status === "pending" ? "text-muted" : "text-accent"} ${inProgress ? "motion-safe:animate-spin" : ""}`} />
                        <span><span className="sr-only">{label}. </span>{inline(step.text)}</span>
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
                  className="flex items-start gap-2 rounded-lg border border-border bg-surface px-3 py-2 text-xs text-muted">
                  <CircleAlert size={14} aria-hidden="true" className="mt-0.5 shrink-0" />
                  <Markdown text={item.text} />
                </div>;
            }
          })}
        </div>
      </div>
    </div>
  );
}
