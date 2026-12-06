import { useEffect, useId, useState, type ReactNode } from "react";
import { Bot, ChevronDown, LoaderCircle } from "lucide-react";
import type { AgentStatus } from "../../../shared/protocol.ts";
import { formatElapsed } from "../lib/navigation.ts";
import { subagentClusterSummary, type SubagentItem } from "../lib/timeline-minimap.ts";
import { AgentBrandIcon } from "./BrandIcons.tsx";
import "./subagent-cluster.css";

export { clusterSubagents, subagentClusterSummary, subagentOpenTarget, type SubagentItem } from "../lib/timeline-minimap.ts";

const MAX_ICONS = 3;

export interface SubagentClusterProps {
  items: readonly SubagentItem[];
  agents: readonly AgentStatus[];
  now: number;
  /** Whether a subagent still works (its status, refined by the child thread when known). */
  isRunning?: (item: SubagentItem) => boolean;
  /** Renders one subagent's full card when the cluster is expanded. */
  renderCard: (item: SubagentItem) => ReactNode;
  /** An item find wants to show; the cluster opens so it is visible. */
  reveal?: string | null;
  defaultOpen?: boolean;
}

/** Overlapping provider marks: up to three, then «+N». */
function StackedMarks({ items, agents, isRunning }: { items: readonly SubagentItem[]; agents: readonly AgentStatus[]; isRunning: (item: SubagentItem) => boolean }) {
  const shown = items.slice(0, MAX_ICONS);
  return <span className="t3-cluster-marks" aria-hidden="true">
    {shown.map((item) => {
      const agent = agents.find((entry) => entry.id === item.agentId);
      return <span key={item.id} className="t3-cluster-mark">
        {agent ? <AgentBrandIcon brand={agent.brand} size={13} /> : <Bot size={13} />}
        {isRunning(item) && <span className="t3-cluster-mark-dot" />}
      </span>;
    })}
    {items.length > MAX_ICONS && <span className="t3-cluster-mark t3-cluster-more">+{items.length - MAX_ICONS}</span>}
  </span>;
}

/**
 * T3's stacked subagent group: overlapping provider marks, «4 subagenter · 4 jobber», elapsed time and a chevron
 * that expands to the individual subagent cards.
 */
export function SubagentCluster({
  items, agents, now, isRunning = (item) => item.status === "running", renderCard, reveal, defaultOpen = false,
}: SubagentClusterProps) {
  const [open, setOpen] = useState(defaultOpen);
  const listId = useId();
  const summary = subagentClusterSummary(items, now, isRunning);
  const contains = !!reveal && items.some((item) => item.id === reveal);
  useEffect(() => { if (contains) setOpen(true); }, [contains, reveal]);
  const expanded = open || contains;
  const live = summary.running > 0;
  return <section className="t3-cluster" aria-label={`Underagenter: ${summary.label}`} data-live={live || undefined}>
    <button type="button" className="t3-cluster-head" aria-expanded={expanded} aria-controls={listId} onClick={() => setOpen(!expanded)}
      title={summary.titles.join(", ")}>
      <StackedMarks items={items} agents={agents} isRunning={isRunning} />
      <span className="t3-cluster-text">
        <span className="t3-cluster-label">{summary.label}</span>
        <span className="t3-cluster-status" role="status" data-live={live || undefined}>{summary.status}</span>
      </span>
      <span className="t3-cluster-elapsed">{summary.elapsedMs ? formatElapsed(summary.elapsedMs) : ""}</span>
      <ChevronDown size={14} aria-hidden="true" className="t3-cluster-chevron" />
    </button>
    <div id={listId} hidden={!expanded} className="t3-cluster-list">
      {expanded && items.map((item) => <div key={item.id}>{renderCard(item)}</div>)}
    </div>
  </section>;
}

/** «◌ Venter på 4 subagenter Dashboard share button, Share link API … Stopp» under a turn whose subagents still run. */
export function SubagentWaitingLine({ items, now, isRunning = (item) => item.status === "running", onStop }: {
  items: readonly SubagentItem[]; now: number; isRunning?: (item: SubagentItem) => boolean; onStop?: () => Promise<unknown> | void;
}) {
  const [stopping, setStopping] = useState(false);
  const summary = subagentClusterSummary(items, now, isRunning);
  if (!summary.running) return null;
  return <div className="t3-cluster-waiting" role="status">
    <span aria-hidden="true" className="t3-cluster-ring" />
    <span className="t3-cluster-waiting-label">{summary.waiting}</span>
    <span className="t3-cluster-waiting-titles" title={summary.titles.join(", ")}>{summary.titles.join(", ")}</span>
    {onStop && <button type="button" className="t3-cluster-stop" disabled={stopping}
      aria-label={summary.running === 1 ? "Stopp underagenten som kjører" : `Stopp de ${summary.running} underagentene som kjører`}
      title="Stopper underagentene som kjører. Hovedturen fortsetter." onClick={() => {
      setStopping(true);
      void Promise.resolve().then(onStop).finally(() => setStopping(false));
    }}>
      {stopping && <LoaderCircle size={12} aria-hidden="true" className="motion-safe:animate-spin" />}
      {summary.running === 1 ? "Stopp underagent" : "Stopp underagenter"}
    </button>}
  </div>;
}
