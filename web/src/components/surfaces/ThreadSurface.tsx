import { useEffect, useMemo, useRef, useState } from "react";
import { ArrowUp, ChevronRight, LoaderCircle, MessagesSquare, Square, Workflow } from "lucide-react";
import type { ApprovalResponse, ReasoningEffort, TimelineItem } from "../../../../shared/protocol.ts";
import { openEventStream } from "../../lib/api.ts";
import { formatElapsed } from "../../lib/navigation.ts";
import { getPendingApproval, upsertTimeline, useAppStore } from "../../state/store.tsx";
import { AgentBrandIcon } from "../BrandIcons.tsx";
import { AccessControl, accessPatch, EFFORT_LABELS } from "../Composer.tsx";
import { Timeline, type TimelineSource } from "../Timeline.tsx";
import { actionError } from "../SettingsPrimitives.tsx";

/**
 * A child thread side by side with its parent: «Subagent av · <forelder>», live status, the full streaming
 * timeline over its own WebSocket subscription, and a compact composer to steer or stop it.
 */
export function ThreadSurface({ threadId, active, onOpenThread }: { threadId: string; active: boolean; onOpenThread: (id: string) => void }) {
  const store = useAppStore();
  const { client, threads, agents, reportError, updateThread, preferences } = store;
  const enterToSend = preferences.enterToSend;
  const thread = threads.find((entry) => entry.id === threadId) ?? null;
  const parent = thread?.parentThreadId ? threads.find((entry) => entry.id === thread.parentThreadId) ?? null : null;
  const [items, setItems] = useState<TimelineItem[]>([]);
  const [text, setText] = useState("");
  const [sending, setSending] = useState(false);
  const [stopping, setStopping] = useState(false);
  const [responding, setResponding] = useState<string | null>(null);
  const [error, setError] = useState("");
  const [now, setNow] = useState(() => Date.now());
  const editor = useRef<HTMLTextAreaElement>(null);
  const agent = agents.find((entry) => entry.id === thread?.agentId);
  const model = agent?.models.find((entry) => entry.id === thread?.modelId);
  const pending = getPendingApproval(items);
  const running = !!thread?.running || !!thread?.awaitingApproval || !!pending;
  const effort: ReasoningEffort = thread?.reasoningEffort ?? "high";
  const latestTurn = items.findLast((item) => item.turnId !== null)?.turnId ?? null;
  const startedAt = useMemo(() => {
    if (!latestTurn) return thread?.updatedAt ?? Date.now();
    return items.find((item) => item.turnId === latestTurn)?.createdAt ?? Date.now();
  }, [items, latestTurn, thread?.updatedAt]);

  useEffect(() => {
    setItems([]);
    let fallback: ReturnType<typeof setInterval> | undefined;
    const stream = openEventStream({
      onStatus: (status) => {
        clearInterval(fallback);
        if (status !== "connected") {
          // Without the socket, poll the timeline so the side panel keeps moving.
          fallback = setInterval(() => { void client.getTimeline(threadId).then(setItems).catch(() => {}); }, 2500);
        }
      },
      onEvent: (event) => {
        if (event.type === "timeline.snapshot" && event.threadId === threadId) setItems(event.items);
        else if (event.type === "timeline.upsert" && event.threadId === threadId) setItems((current) => upsertTimeline(current, event.item));
      },
    });
    stream.setThread(threadId);
    return () => { clearInterval(fallback); stream.close(); };
  }, [client, threadId]);

  useEffect(() => {
    if (!running) return;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [running]);

  useEffect(() => {
    const node = editor.current;
    if (!node) return;
    node.style.height = "auto";
    node.style.height = `${Math.min(node.scrollHeight, 160)}px`;
  }, [text]);

  const source: TimelineSource = {
    threadId, thread, timeline: items, running, respondingToApproval: responding,
    respondToApproval: async (approvalId: string, decision: ApprovalResponse["decision"]) => {
      setResponding(approvalId);
      try { await client.respondToApproval(threadId, approvalId, { decision }); }
      finally { setResponding(null); }
    },
  };

  async function send() {
    const message = text.trim();
    if (!message || running || sending) return;
    setSending(true);
    setError("");
    try {
      await client.startTurn(threadId, { requestId: crypto.randomUUID(), text: message });
      setText("");
    } catch (failure) { setError(actionError(failure)); }
    finally { setSending(false); }
  }

  async function stop() {
    const turnId = pending?.turnId ?? latestTurn;
    if (!turnId || stopping) return;
    setStopping(true);
    try { await client.cancelTurn(threadId, { turnId }); }
    catch (failure) { setError(actionError(failure)); }
    finally { setStopping(false); }
  }

  if (!thread) return <div className="t3-surface-empty"><MessagesSquare size={18} aria-hidden="true" /> Tråden finnes ikke lenger.</div>;

  const status = thread.awaitingApproval || pending ? "Venter på godkjenning" : running ? `Jobber i ${formatElapsed(now - startedAt)}`
    : thread.lastStatus === "error" ? "Feilet" : thread.lastStatus === "stopped" ? "Stoppet" : "Ferdig";

  return (
    <section className="t3-thread-surface" aria-label={`Underagent: ${thread.title}`}>
      <header className="t3-thread-head">
        {parent ? <p className="t3-thread-lineage">
          <Workflow size={12} aria-hidden="true" /> Subagent av ·
          <button type="button" onClick={() => onOpenThread(parent.id)} title="Åpne foreldertråden">{parent.title || "Ny tråd"}</button>
        </p> : <p className="t3-thread-lineage"><MessagesSquare size={12} aria-hidden="true" /> Sidetråd</p>}
        <button type="button" className="t3-thread-pill" onClick={() => onOpenThread(thread.id)} title="Åpne tråden i hovedvinduet">
          {agent && <AgentBrandIcon brand={agent.brand} size={14} />}
          <span className="truncate font-medium">{thread.title || "Ny tråd"}</span>
          {thread.role && <span className="t3-thread-role">{thread.role}</span>}
          <ChevronRight size={13} aria-hidden="true" className="shrink-0 opacity-70" />
        </button>
        <p className="t3-thread-status" role="status" data-running={running || undefined}>
          {running && <span aria-hidden="true" className="working-ring size-[11px]" />}{status}
        </p>
      </header>
      <Timeline source={source} compact onOpenThread={onOpenThread} />
      <form className="t3-mini-composer" onSubmit={(event) => { event.preventDefault(); void send(); }}>
        {error && <p role="alert" className="t3-surface-error">{error}</p>}
        <textarea ref={editor} value={text} rows={2} aria-label={`Melding til ${thread.title}`} data-shortcut-scope=""
          placeholder={`Skriv til underagenten (${enterToSend ? "Enter" : "Ctrl/⌘+Enter"} sender)`}
          aria-keyshortcuts={enterToSend ? "Enter Control+Enter Meta+Enter" : "Control+Enter Meta+Enter"}
          onChange={(event) => setText(event.target.value)}
          onKeyDown={(event) => {
            // Same rule as the main composer: Ctrl/⌘+Enter always sends, plain Enter only with «Enter sender melding».
            if (event.key !== "Enter" || event.shiftKey || event.altKey || event.nativeEvent.isComposing) return;
            const modifier = event.metaKey || event.ctrlKey;
            if (!modifier && !enterToSend) return;
            event.preventDefault();
            if (!event.repeat) void send();
          }} />
        <div className="t3-mini-composer-bar">
          <span className="t3-mini-model" title={[agent?.name, model?.name, EFFORT_LABELS[effort]].filter(Boolean).join(" · ")}>
            {agent && <AgentBrandIcon brand={agent.brand} size={14} />}
            <span className="truncate font-medium text-foreground">{model?.name ?? agent?.name ?? thread.agentId}</span>
            <span className="text-muted">{EFFORT_LABELS[effort]}</span>
          </span>
          <AccessControl permissionMode={thread.permissionMode} planMode={thread.planMode} disabled={running}
            onChange={(level) => { void updateThread(thread.id, accessPatch(level)).catch(reportError); }} />
          {running ? <button type="button" className="t3-mini-send t3-mini-stop" aria-label="Stopp underagenten" title="Stopp" disabled={stopping}
            onClick={() => void stop()}>
            {stopping ? <LoaderCircle size={14} aria-hidden="true" className="motion-safe:animate-spin" /> : <Square size={10} fill="currentColor" aria-hidden="true" />}
          </button> : <button type="submit" className="t3-mini-send" aria-label="Send melding til underagenten" disabled={!text.trim() || sending}>
            {sending ? <LoaderCircle size={14} aria-hidden="true" className="motion-safe:animate-spin" /> : <ArrowUp size={15} strokeWidth={2.25} aria-hidden="true" />}
          </button>}
        </div>
      </form>
    </section>
  );
}
