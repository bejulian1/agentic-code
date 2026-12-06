import { useEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from "react";
import { CornerDownRight, ListOrdered, Paperclip, Pencil, X } from "lucide-react";
import type { QueuedTurnItem } from "../../../shared/protocol.ts";
import { orderedQueue, queuePreview } from "../lib/follow-up.ts";
import "./queue-steer-bar.css";

export {
  followUpLabel, isFollowUpInvert, orderedQueue, parseSlashCommand, queuePreview, resolveFollowUpDelivery, SLASH_COMMANDS_V2,
  type FollowUpDelivery, type SlashCommandIdV2, type SlashCommandV2,
} from "../lib/follow-up.ts";

export interface QueueSteerBarProps {
  /** Follow-ups waiting for the running turn (`thread.queuedTurns` / `thread.queue.updated`). */
  items: readonly QueuedTurnItem[];
  /** Whether a turn is running. Steering is only offered while it is. */
  running?: boolean;
  /** Sends the queued message into the running turn now (`POST /threads/:id/queue/:itemId/steer`). */
  onSteer: (id: string) => void | Promise<unknown>;
  /** Removes the message from the queue (`DELETE /threads/:id/queue/:itemId`). */
  onRemove: (id: string) => void | Promise<unknown>;
  /** Saves edited text (`PATCH /threads/:id/queue/:itemId`). Editing is hidden when omitted. */
  onEdit?: (id: string, text: string) => void | Promise<unknown>;
  /** Shortcut hint for flipping the delivery of one message, e.g. «Ctrl+Enter». */
  invertHint?: string;
  className?: string;
}

function QueueRow({ item, position, running, busy, onSteer, onRemove, onEdit, onBusy }: {
  item: QueuedTurnItem; position: number; running: boolean; busy: boolean;
  onSteer: QueueSteerBarProps["onSteer"]; onRemove: QueueSteerBarProps["onRemove"]; onEdit?: QueueSteerBarProps["onEdit"];
  onBusy: (id: string, task: () => void | Promise<unknown>) => Promise<boolean>;
}) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(item.text);
  const editor = useRef<HTMLTextAreaElement>(null);
  const attachments = item.attachmentIds?.length ?? 0;
  const steering = item.mode === "steer";

  useEffect(() => { if (!editing) setDraft(item.text); }, [item.text, editing]);
  useEffect(() => {
    if (!editing || !editor.current) return;
    const field = editor.current;
    field.focus();
    field.setSelectionRange(field.value.length, field.value.length);
  }, [editing]);

  const trimmed = draft.trim();
  const save = async () => {
    if (!onEdit || !trimmed) return;
    if (trimmed === item.text.trim()) { setEditing(false); return; }
    if (await onBusy(item.id, () => onEdit(item.id, trimmed))) setEditing(false);
  };
  const keys = (event: ReactKeyboardEvent<HTMLTextAreaElement>) => {
    event.stopPropagation();
    if (event.key === "Escape") { event.preventDefault(); setDraft(item.text); setEditing(false); }
    else if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) { event.preventDefault(); void save(); }
  };

  return <li className="t3-queue-row" data-mode={item.mode} data-editing={editing ? "" : undefined} aria-busy={busy || undefined}>
    <span className="t3-queue-pos" aria-label={`Nummer ${position} i køen`}>{position}</span>
    {editing ? <div className="t3-queue-edit" data-shortcut-scope="">
      <textarea ref={editor} value={draft} rows={Math.min(6, Math.max(2, draft.split("\n").length))}
        aria-label={`Rediger melding ${position} i køen`} onChange={(event) => setDraft(event.target.value)} onKeyDown={keys} disabled={busy} />
      <div className="t3-queue-edit-actions">
        <button type="button" className="t3-queue-btn" data-variant="primary" onClick={() => void save()} disabled={busy || !trimmed}>Lagre</button>
        <button type="button" className="t3-queue-btn" onClick={() => { setDraft(item.text); setEditing(false); }} disabled={busy}>Avbryt</button>
      </div>
    </div> : <>
      <p className="t3-queue-text" title={item.text}>{queuePreview(item.text) || <em>Tom melding</em>}</p>
      {attachments > 0 && <span className="t3-queue-badge" title={`${attachments} vedlegg`}>
        <Paperclip size={11} aria-hidden="true" />{attachments}<span className="sr-only"> vedlegg</span>
      </span>}
      {steering && <span className="t3-queue-badge" data-tone="accent" title="Sendes inn i turen som pågår">Styring</span>}
      <div className="t3-queue-actions">
        {running && !steering && <button type="button" className="t3-queue-btn" data-variant="steer" disabled={busy}
          title="Send meldingen inn i turen som pågår nå (Steer)" onClick={() => void onBusy(item.id, () => onSteer(item.id))}>
          <CornerDownRight size={12} aria-hidden="true" />Styr nå
        </button>}
        {onEdit && <button type="button" className="t3-queue-icon" aria-label={`Rediger melding ${position}`} title="Rediger"
          disabled={busy} onClick={() => setEditing(true)}><Pencil size={12} aria-hidden="true" /></button>}
        <button type="button" className="t3-queue-icon" data-variant="danger" aria-label={`Fjern melding ${position} fra køen`} title="Fjern"
          disabled={busy} onClick={() => void onBusy(item.id, () => onRemove(item.id))}><X size={13} aria-hidden="true" /></button>
      </div>
    </>}
  </li>;
}

/**
 * The strip above the composer that lists follow-ups queued while the agent works. Each can be steered into the
 * running turn right away, edited in place or removed. Renders nothing when the queue is empty.
 */
export function QueueSteerBar({ items, running = false, onSteer, onRemove, onEdit, invertHint = "Ctrl+Enter", className }: QueueSteerBarProps) {
  const [busy, setBusy] = useState<ReadonlySet<string>>(() => new Set());
  const [error, setError] = useState("");
  const mounted = useRef(true);
  useEffect(() => () => { mounted.current = false; }, []);

  if (!items.length) return null;
  const queue = orderedQueue(items);

  const run = async (id: string, task: () => void | Promise<unknown>) => {
    setError("");
    setBusy((current) => new Set(current).add(id));
    try {
      await task();
      return true;
    } catch (failure) {
      if (mounted.current) setError(failure instanceof Error && failure.message ? failure.message : "Handlingen mislyktes.");
      return false;
    } finally {
      if (mounted.current) setBusy((current) => { const next = new Set(current); next.delete(id); return next; });
    }
  };

  return <section className={["t3-queue", className].filter(Boolean).join(" ")} aria-label="Meldinger i kø">
    <header className="t3-queue-head">
      <ListOrdered size={13} aria-hidden="true" />
      <span>{queue.length === 1 ? "1 melding i kø" : `${queue.length} meldinger i kø`}</span>
      <span className="t3-queue-hint">{running ? `${invertHint} bytter mellom Styr og Kø` : "Sendes når agenten er klar"}</span>
    </header>
    <ol className="t3-queue-list">
      {queue.map(({ item, position }) => <QueueRow key={item.id} item={item} position={position} running={running}
        busy={busy.has(item.id)} onSteer={onSteer} onRemove={onRemove} onEdit={onEdit} onBusy={run} />)}
    </ol>
    {error && <p className="t3-queue-error" role="alert">{error}</p>}
  </section>;
}
