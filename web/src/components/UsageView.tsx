import { useEffect, useId, useState } from "react";
import { ArrowLeft, RefreshCw } from "lucide-react";
import { USAGE_PERIOD_MS } from "../../../shared/protocol.ts";
import type { AgentStatus, UsagePeriod, UsageSummary, UsageWindow } from "../../../shared/protocol.ts";
import { api } from "../lib/api.ts";
import { BrandBadge, PanelSegments, actionError } from "./SettingsModal.tsx";
import type { RenderAgentIcon } from "./SettingsModal.tsx";

// Vite loads the stylesheet in the browser. The standalone Node tests render JSX without a CSS loader.
if (import.meta.env) void import("../styles/t3-panels.css");

const numeric = new Intl.NumberFormat("nb-NO");
const percent = new Intl.NumberFormat("nb-NO", { style: "percent", maximumFractionDigits: 1 });
const date = new Intl.DateTimeFormat("nb-NO", { day: "numeric", month: "short" });
const views = [["tokens", "Tokens"], ["cost", "Kostnad"], ["limits", "Grenser"]] as const;
const periods = [["24h", "24t"], ["7d", "7d"], ["30d", "30d"], ["90d", "90d"]] as const satisfies readonly (readonly [UsagePeriod, string])[];
const periodNames: Record<UsagePeriod, string> = {
  "5h": "de siste 5 timene", "24h": "det siste døgnet", "7d": "de siste 7 dagene", "30d": "de siste 30 dagene", "90d": "de siste 90 dagene",
};
const emptyWindow: UsageWindow = { inputTokens: 0, outputTokens: 0, turns: 0, resetAt: null };
const chartColors = ["#63bbae", "#8ca5e7", "#cf9879", "#b19ad0", "#83a978", "#d5b477"];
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

export interface AgentQuota {
  id: string;
  agentId: string;
  label: string;
  remainingPercent: number;
  resetAt: number | null;
}

export type UsageViewMode = typeof views[number][0];

export interface UsageViewProps {
  usage: UsageSummary | null;
  agents: readonly AgentStatus[];
  renderAgentIcon?: RenderAgentIcon;
  loadUsage?: () => Promise<UsageSummary>;
  quotas?: readonly AgentQuota[];
  initialView?: UsageViewMode;
  initialPeriod?: Exclude<UsagePeriod, "5h">;
  onBack?: () => void;
}

function tokens(window: UsageWindow) {
  return window.inputTokens + window.outputTokens;
}

/**
 * The window for one agent and period. Summaries from older servers only carry the 5-hour and
 * 7-day windows, so other periods return null when `windows` is missing.
 */
export function usageWindow(usage: UsageSummary, agentId: string, period: UsagePeriod): UsageWindow | null {
  const listed = usage.windows?.[period];
  if (listed) return listed.find((entry) => entry.agentId === agentId) ?? emptyWindow;
  const entry = usage.agents.find((agent) => agent.agentId === agentId);
  if (period === "5h") return entry?.fiveHours ?? emptyWindow;
  if (period === "7d") return entry?.sevenDays ?? emptyWindow;
  return null;
}

export function hasUsagePeriod(usage: UsageSummary, period: UsagePeriod) {
  return !!usage.windows?.[period] || period === "5h" || period === "7d";
}

export function usageRows(usage: UsageSummary, agents: readonly AgentStatus[], period: UsagePeriod = "7d") {
  const statuses = new Map(agents.map((agent) => [agent.id, agent]));
  const ids = usage.windows?.[period]?.map(({ agentId }) => agentId) ?? (hasUsagePeriod(usage, period) ? usage.agents.map(({ agentId }) => agentId) : []);
  return ids
    .map((agentId) => {
      const window = usageWindow(usage, agentId, period) ?? emptyWindow;
      const fiveHours = usageWindow(usage, agentId, "5h") ?? emptyWindow;
      const sevenDays = usageWindow(usage, agentId, "7d") ?? emptyWindow;
      return {
        agentId, window, fiveHours, sevenDays,
        agent: statuses.get(agentId),
        tokens: tokens(window),
        recent: Math.min(tokens(fiveHours), tokens(window)),
      };
    })
    .sort((a, b) => b.tokens - a.tokens || a.agentId.localeCompare(b.agentId))
    .map((entry, index) => ({ ...entry, color: chartColors[index % chartColors.length] }));
}

/** Re-renders every 30 seconds while a countdown is visible. */
function useNow(active: boolean) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    if (!active) return;
    setNow(Date.now());
    const timer = window.setInterval(() => setNow(Date.now()), 30_000);
    return () => window.clearInterval(timer);
  }, [active]);
  return now;
}

export function UsageView({
  usage, agents, renderAgentIcon, loadUsage = api.getUsage, quotas = [], initialView = "tokens", initialPeriod = "7d", onBack,
}: UsageViewProps) {
  const [view, setView] = useState<UsageViewMode>(initialView);
  const [period, setPeriod] = useState<Exclude<UsagePeriod, "5h">>(initialPeriod);
  const [refreshed, setRefreshed] = useState<UsageSummary | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const id = useId();
  const summary = refreshed && (!usage || refreshed.asOf > usage.asOf) ? refreshed : usage;
  const rows = summary ? usageRows(summary, agents, period) : [];
  const activeAgents = new Set([
    ...agents.filter((agent) => agent.installed || agent.enabled || agent.ready).map((agent) => agent.id),
    ...(summary ? usageRows(summary, agents, "7d") : []).map(({ agentId }) => agentId),
    ...(summary?.windows?.["5h"] ?? []).map(({ agentId }) => agentId),
    ...quotas.map(({ agentId }) => agentId),
  ]);

  async function refresh() {
    setLoading(true);
    setError("");
    try { setRefreshed(await loadUsage()); }
    catch (failure) { setError(actionError(failure)); }
    finally { setLoading(false); }
  }

  return (
    <section aria-labelledby={id} className="t3-usage">
      <header className="t3-panel-heading">
        <div className="t3-usage-heading">
          {onBack && <button type="button" className="t3-back-button" onClick={onBack}>
            <ArrowLeft size={15} aria-hidden="true" /> Tilbake
          </button>}
          <h2 id={id} className="sr-only">Bruk</h2>
          <span>Alle miljøer</span>
        </div>
        <div className="t3-panel-actions">
          <PanelSegments label="Visning" options={views} value={view} onChange={setView} />
          <PanelSegments label="Periode" options={periods} value={period} onChange={setPeriod} disabled={view === "limits"} />
          <button className="t3-icon-button" type="button" aria-label="Oppdater bruksdata" title="Oppdater bruksdata"
            disabled={loading} onClick={() => void refresh()}>
            <RefreshCw size={15} aria-hidden="true" className={loading ? "motion-safe:animate-spin" : undefined} />
          </button>
        </div>
      </header>

      {error && <p className="t3-panel-error" role="alert">{error}</p>}
      {view === "limits" ? (
        <div className="t3-limits">
          {activeAgents.size === 0 && <p className="t3-empty" role="status">Ingen agenter er konfigurert ennå.</p>}
          {[...activeAgents].map((agentId) => {
            const agent = agents.find(({ id }) => id === agentId);
            const agentQuotas = quotas.filter((quota) => quota.agentId === agentId);
            return (
              <article key={agentId} className="t3-limit-card">
                <h3><BrandBadge name={agent?.name ?? agentId} accent={agent?.accent}>
                  {agent && renderAgentIcon?.(agent.brand, 16)}
                </BrandBadge>{agent?.name ?? agentId}</h3>
                <div className="t3-limit-windows">
                  {agentQuotas.length > 0 && <ProviderLimits quotas={agentQuotas} />}
                  {summary && <LocalActivityLimits summary={summary} agentId={agentId} />}
                  {agentQuotas.length === 0 && <p className="t3-muted">Leverandøren rapporterer ingen kvote. Stolpene viser lokal aktivitet i rullerende vinduer.</p>}
                </div>
              </article>
            );
          })}
        </div>
      ) : !summary ? (
        <p className="t3-empty" role="status">{loading ? "Henter bruksdata…" : "Ingen bruksdata er tilgjengelige ennå."}</p>
      ) : !hasUsagePeriod(summary, period) ? (
        <p className="t3-empty" role="status">Agentserveren rapporterer ikke denne perioden ennå. Oppdater appen eller velg 7d.</p>
      ) : (
        <UsageDashboard summary={summary} rows={rows} period={period} costView={view === "cost"} renderAgentIcon={renderAgentIcon} />
      )}
    </section>
  );
}

const localWindows = [["5h", "Økt", "5 t"], ["7d", "Uke", "7 d"]] as const;

/** Hatched T3-style bars for the 5-hour and 7-day rolling windows recorded on this machine. */
export function LocalActivityLimits({ summary, agentId }: { summary: UsageSummary; agentId: string }) {
  const entries = localWindows.map(([period, label, span]) => ({ period, label, span, usage: usageWindow(summary, agentId, period) ?? emptyWindow }));
  const now = useNow(entries.some(({ usage }) => usage.resetAt !== null));
  return (
    <>
      {entries.map(({ period, label, span, usage }) => {
        const turns = Math.max(0, usage.turns);
        const fill = Math.min(100, Math.round(turns / activityReference * 100));
        const countdown = usage.resetAt === null ? "Ingen aktivitet i vinduet" : formatResetCountdown(usage.resetAt, now);
        const count = `${numeric.format(turns)} ${turns === 1 ? "tur" : "turer"}`;
        return (
          <section key={period} className="t3-quota-window" data-local="">
            <div><h4>{label} <span className="t3-muted">· lokal aktivitet, {span}</span></h4>
              <p><strong className="t3-number">{count}</strong></p></div>
            <div className="t3-limit-track t3-quota-track" role="meter" aria-label={`${label}, lokal aktivitet siste ${span}`}
              aria-valuenow={Math.min(turns, activityReference)} aria-valuemin={0} aria-valuemax={activityReference}
              aria-valuetext={`${count} av ${activityReference} på skalaen`}>
              <span className="t3-quota-fill" style={{ width: `${fill}%` }} />
              <span className="t3-quota-reset" title={countdown}>{usage.resetAt === null ? countdown : `↺ ${countdown.replace(/^Nullstilles (om )?/, "")}`}</span>
            </div>
          </section>
        );
      })}
    </>
  );
}

export function ProviderLimits({ quotas }: { quotas: readonly AgentQuota[] }) {
  const valid = quotas.filter(({ remainingPercent }) => Number.isFinite(remainingPercent) && remainingPercent >= 0 && remainingPercent <= 100);
  const now = useNow(valid.some(({ resetAt }) => resetAt !== null && Number.isFinite(resetAt)));

  if (!valid.length) return <div className="t3-limit-track">Ingen aktiv grense rapportert</div>;

  return (
    <div className="t3-limit-windows">
      {valid.map(({ id, label, remainingPercent, resetAt }) => {
        const remaining = percent.format(remainingPercent / 100);
        const countdown = formatResetCountdown(resetAt, now);
        return (
          <section key={id} className="t3-quota-window">
            <div><h4>{label}</h4><p><strong className="t3-number">{remaining}</strong> igjen</p></div>
            <div className="t3-limit-track t3-quota-track" role="meter" aria-label={label}
              aria-valuenow={remainingPercent} aria-valuemin={0} aria-valuemax={100} aria-valuetext={`${remaining} igjen`}>
              <span className="t3-quota-fill" style={{ width: `${remainingPercent}%` }} />
              <span className="t3-quota-reset" title={countdown}>↺ {countdown.replace(/^Nullstilles om /, "")}</span>
            </div>
          </section>
        );
      })}
    </div>
  );
}

function UsageDashboard({ summary, rows, period, costView, renderAgentIcon }: {
  summary: UsageSummary;
  rows: ReturnType<typeof usageRows>;
  period: UsagePeriod;
  costView: boolean;
  renderAgentIcon?: RenderAgentIcon;
}) {
  const totals = rows.reduce((sum, row) => ({
    tokens: sum.tokens + row.tokens,
    input: sum.input + row.window.inputTokens,
    output: sum.output + row.window.outputTokens,
    turns: sum.turns + row.window.turns,
  }), { tokens: 0, input: 0, output: 0, turns: 0 });
  const share = (count: number) => totals.tokens ? count / totals.tokens : 0;
  const shareLabel = (count: number) => totals.tokens ? percent.format(share(count)) : "—";
  const range = `${date.format(summary.asOf - USAGE_PERIOD_MS[period])}–${date.format(summary.asOf)}`;

  return (
    <>
      <div className="t3-usage-overview">
        <div className="t3-usage-summary">
          <p className="t3-kicker">{costView ? "Registrert kostnad" : "Behandlede tokens"}</p>
          {costView
            ? <p className="t3-usage-figure t3-usage-figure-muted">Ikke rapportert av lokal agent</p>
            : <p className="t3-usage-figure">{numeric.format(totals.tokens)}</p>}
          <p className="t3-muted">{costView ? `Andelene viser tokens · ${range}` : range}</p>
          {rows.map(({ agentId, agent, color, tokens: count }) => (
            <div key={agentId} className="t3-agent-share">
              <div>
                <span><BrandBadge name={agent?.name ?? agentId} accent={agent?.accent}>
                  {agent && renderAgentIcon?.(agent.brand, 15)}
                </BrandBadge> {agent?.name ?? agentId}</span>
                <span className="t3-number">{shareLabel(count)}</span>
              </div>
              <div className="t3-share-track" aria-hidden="true">
                {count > 0 && <span style={{ backgroundColor: color, width: `${share(count) * 100}%` }} />}
              </div>
            </div>
          ))}
        </div>
        <TokenChart rows={rows} total={totals.tokens} />
      </div>

      <dl className="t3-kpis">
        {[
          ["Behandlede tokens", numeric.format(totals.tokens)],
          ["Inndata", numeric.format(totals.input)],
          ["Utdata", numeric.format(totals.output)],
          ["Turer", numeric.format(totals.turns)],
          ["Hurtigbufret", "—"],
        ].map(([label, value]) => (
          <div key={label}><dt>{label}</dt><dd className="t3-number">{value}</dd></div>
        ))}
      </dl>

      <section className="t3-usage-breakdown">
        <h3>Fordeling</h3>
        <p className="t3-muted">Bruken er registrert per agent. Modell, hurtigbuffer og kostnad er ikke rapportert.</p>
        <div className="t3-table-scroll">
          <table className="t3-usage-table">
            <thead><tr>{["Modell", "Kostnad", "Andel", "Tokens"].map((label) => <th key={label} scope="col">{label}</th>)}</tr></thead>
            <tbody>
              {rows.map(({ agentId, agent, tokens: count }) => (
                <tr key={agentId}>
                  <th scope="row">{agent?.name ?? agentId}</th>
                  <td>—</td><td>{shareLabel(count)}</td><td>{numeric.format(count)}</td>
                </tr>
              ))}
              {rows.length === 0 && <tr><td colSpan={4}>Ingen registrert aktivitet {periodNames[period]}.</td></tr>}
            </tbody>
          </table>
        </div>
      </section>

      {rows.length > 0 && (
        <details className="t3-activity" open>
          <summary>Registrerte turer <span className="t3-muted">Stolpene viser inntil {activityReference} turer per vindu.</span></summary>
          {rows.map(({ agentId, agent, fiveHours, sevenDays }) => (
            <div key={agentId} className="t3-activity-row">
              <h4>{agent?.name ?? agentId}</h4>
              <ActivityWindow title="Siste 5 timer" usage={fiveHours} />
              <ActivityWindow title="Siste 7 dager" usage={sevenDays} />
            </div>
          ))}
        </details>
      )}
    </>
  );
}

function TokenChart({ rows, total }: { rows: ReturnType<typeof usageRows>; total: number }) {
  const id = useId();
  // The API reports two nested totals. Stacked steps show those snapshots without interpolating missing history.
  let earlier = 0;
  let full = 0;
  const y = (value: number) => 145 - 125 * value / Math.max(total, 1);
  return (
    <figure className="t3-token-chart" aria-labelledby={id}>
      <figcaption id={id}>Akkumulerte tokens</figcaption>
      {total > 0 ? (
        <>
          <svg viewBox="0 0 488 150" preserveAspectRatio="none" role="img"
            aria-label="Registrerte tokens per agent, før de siste fem timene og for hele perioden">
            {[20, 82.5, 145].map((line) => <path key={line} d={`M0 ${line}H488`} className="t3-chart-gridline" />)}
            {rows.map((row) => {
              const lowerEarlier = y(earlier);
              const lowerFull = y(full);
              earlier += Math.max(0, row.tokens - row.recent);
              full += row.tokens;
              return (
                <g key={row.agentId}>
                  <path d={`M0 ${lowerEarlier} H244 V${lowerFull} H488 V${y(full)} H244 V${y(earlier)} H0 Z`}
                    fill={row.color} fillOpacity={0.35} />
                  <path d={`M0 ${y(earlier)} H244 V${y(full)} H488`}
                    stroke={row.color} fill="none" strokeWidth={1.5} vectorEffect="non-scaling-stroke" />
                </g>
              );
            })}
          </svg>
          <div className="t3-chart-labels"><span>Uten de siste 5 timene</span><span>Hele perioden</span></div>
        </>
      ) : <p className="t3-empty">Ingen registrerte tokens i perioden.</p>}
    </figure>
  );
}

function ActivityWindow({ title, usage }: { title: string; usage: UsageWindow }) {
  const id = useId();
  const turns = Math.max(0, usage.turns);
  const percentage = Math.min(100, Math.round(turns / activityReference * 100));
  const label = `${numeric.format(turns)} ${turns === 1 ? "tur" : "turer"}`;
  return (
    <div className="t3-activity-window">
      <span id={id}>{title}</span><span className="t3-number">{label}</span>
      <div role="meter" aria-labelledby={id} aria-valuemin={0} aria-valuemax={activityReference}
        aria-valuenow={Math.min(turns, activityReference)} aria-valuetext={label} className="t3-share-track">
        <span style={{ width: `${percentage}%` }} />
      </div>
    </div>
  );
}

export default UsageView;
