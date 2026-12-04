import { useEffect, useId, useState } from "react";
import type { AgentStatus, UsageSummary, UsageWindow } from "../../../shared/protocol.ts";
import { BrandBadge, cardClass, detailClass } from "./SettingsModal.tsx";
import type { RenderAgentIcon } from "./SettingsModal.tsx";

const numeric = new Intl.NumberFormat("nb-NO");
const emptyWindow: UsageWindow = { turns: 0, inputTokens: 0, outputTokens: 0, resetAt: null };
const activityReference = 20;

export function formatResetCountdown(resetAt: number | null, now = Date.now()): string {
  if (resetAt === null || !Number.isFinite(resetAt)) return "Ingen planlagt nullstilling";
  if (resetAt <= now) return "Nullstilles nå";
  const minutes = Math.ceil((resetAt - now) / 60_000);
  const days = Math.floor(minutes / 1_440);
  const hours = Math.floor((minutes % 1_440) / 60);
  if (days) return `Nullstilles om ${days} d${hours ? ` ${hours} t` : ""}`;
  const remainingMinutes = minutes % 60;
  if (hours) return `Nullstilles om ${hours} t${remainingMinutes ? ` ${remainingMinutes} min` : ""}`;
  return `Nullstilles om ${remainingMinutes} min`;
}

export interface UsageViewProps {
  usage: UsageSummary | null;
  agents: readonly AgentStatus[];
  renderAgentIcon?: RenderAgentIcon;
}

export function UsageView({ usage, agents, renderAgentIcon }: UsageViewProps) {
  const [now, setNow] = useState(Date.now);
  const titleId = useId();

  useEffect(() => {
    if (!usage?.agents.some(({ fiveHours, sevenDays }) => fiveHours.resetAt !== null || sevenDays.resetAt !== null)) return;
    const timer = window.setInterval(() => setNow(Date.now()), 30_000);
    return () => window.clearInterval(timer);
  }, [usage]);

  const usageByAgent = new Map(usage?.agents.map((entry) => [entry.agentId, entry]));
  const statuses = new Map(agents.map((agent) => [agent.id, agent]));
  const ids = new Set([...agents.filter((agent) => agent.enabled || agent.ready).map((agent) => agent.id), ...usageByAgent.keys()]);

  return (
    <section aria-labelledby={titleId} className="mx-auto grid w-full max-w-4xl gap-4 px-5 py-6 sm:px-6">
      <header>
        <h2 id={titleId} className="text-xl font-semibold tracking-tight">Bruk</h2>
        {usage && ids.size > 0 && <p className="mt-1 text-sm text-muted">Stolpene fylles ved {activityReference} turer per tidsvindu.</p>}
      </header>
      {!usage && <p role="status" className="text-sm text-muted">Ingen bruksdata er tilgjengelige ennå.</p>}
      {usage && ids.size === 0 && <p className="text-sm text-muted">Ingen agenter har registrert bruk ennå.</p>}
      {usage && [...ids].map((id) => {
        const agent = statuses.get(id);
        const data = usageByAgent.get(id);
        const name = agent?.name ?? id;
        return (
          <article key={id} className={`${cardClass} bg-surface p-4`}>
            <div className="mb-3 flex min-w-0 items-center gap-2.5">
              <BrandBadge name={name} accent={agent?.accent}>{agent && renderAgentIcon?.(agent.brand, 17)}</BrandBadge>
              <h3 className="break-words text-sm font-semibold">{name}</h3>
            </div>
            <div className="grid gap-4 sm:grid-cols-2">
              <ActivityWindow title="5-timers vindu" usage={data?.fiveHours ?? emptyWindow} now={now} />
              <ActivityWindow title="7-dagers vindu" usage={data?.sevenDays ?? emptyWindow} now={now} />
            </div>
          </article>
        );
      })}
    </section>
  );
}

function ActivityWindow({ title, usage, now }: { title: string; usage: UsageWindow; now: number }) {
  const id = useId();
  const turns = Math.max(0, usage.turns);
  const percentage = Math.min(100, Math.round((turns / activityReference) * 100));
  return (
    <div className="grid gap-2 border-t border-border pt-3">
      <div className="flex flex-wrap justify-between gap-1">
        <h4 id={id} className="text-sm font-medium">{title}</h4>
        <span className={detailClass}>{numeric.format(turns)} {turns === 1 ? "tur" : "turer"}</span>
      </div>
      <div role="meter" aria-labelledby={id} aria-valuemin={0} aria-valuemax={activityReference}
        aria-valuenow={Math.min(turns, activityReference)} aria-valuetext={`${numeric.format(turns)} ${turns === 1 ? "tur" : "turer"}`}
        className="h-1.5 overflow-hidden rounded-full bg-raised">
        <div className="h-full rounded-full bg-accent" style={{ width: `${percentage}%` }} />
      </div>
      <dl className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted">
        <div className="flex gap-1"><dt>Inndata</dt><dd className="font-medium tabular-nums text-foreground">{numeric.format(usage.inputTokens)} token</dd></div>
        <div className="flex gap-1"><dt>Utdata</dt><dd className="font-medium tabular-nums text-foreground">{numeric.format(usage.outputTokens)} token</dd></div>
      </dl>
      <p className={detailClass}>{formatResetCountdown(usage.resetAt, now)}</p>
    </div>
  );
}

export default UsageView;
