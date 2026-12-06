/**
 * Terminal sessions shared by every view of one workspace scope (the right panel's Terminal tab and the bottom
 * drawer). Both views read the same session list, so opening both never spawns two shells, a new or closed tab
 * shows up in both, only the view the user works in sends `terminal.resize`, and a draft's shells move to the
 * thread it becomes on the first send.
 *
 * Also the per-session input queue: keystrokes keep their order across the WebSocket and the REST fallback.
 */
import { useSyncExternalStore } from "react";
import type { TerminalSession } from "../../../shared/protocol.ts";

export interface TerminalScopeSnapshot {
  sessions: readonly TerminalSession[];
  loaded: boolean;
  error: string;
}

interface Entry {
  snapshot: TerminalScopeSnapshot;
  loading: Promise<void> | null;
  autoStarted: boolean;
  /** The view whose size the PTYs follow; null lets any view resize. */
  resizeOwner: string | null;
}

const EMPTY: TerminalScopeSnapshot = Object.freeze({ sessions: Object.freeze([]) as readonly TerminalSession[], loaded: false, error: "" });
const scopes = new Map<string, Entry>();
const listeners = new Map<string, Set<() => void>>();
const adopted = new Set<string>();

export function terminalScopeKey(projectId: string, threadId?: string | null) {
  return `${projectId}/${threadId ?? ""}`;
}

function entry(scope: string): Entry {
  let value = scopes.get(scope);
  if (!value) {
    value = { snapshot: EMPTY, loading: null, autoStarted: false, resizeOwner: null };
    scopes.set(scope, value);
  }
  return value;
}

// Listeners run in a microtask: adoption can happen while App renders, and React must not update other
// components during that render.
const dirty = new Set<string>();
function emit(scope: string) {
  if (dirty.has(scope)) return;
  dirty.add(scope);
  queueMicrotask(() => {
    dirty.delete(scope);
    for (const listener of listeners.get(scope) ?? []) listener();
  });
}

function patch(scope: string, next: Partial<TerminalScopeSnapshot>) {
  const value = entry(scope);
  value.snapshot = { ...value.snapshot, ...next };
  emit(scope);
}

export function readTerminalScope(scope: string): TerminalScopeSnapshot {
  return scopes.get(scope)?.snapshot ?? EMPTY;
}

export function subscribeTerminalScope(scope: string, listener: () => void) {
  let set = listeners.get(scope);
  if (!set) listeners.set(scope, set = new Set());
  set.add(listener);
  return () => { set.delete(listener); };
}

export function useTerminalScope(scope: string) {
  return useSyncExternalStore(
    (listener) => subscribeTerminalScope(scope, listener),
    () => readTerminalScope(scope),
    () => EMPTY,
  );
}

export function updateTerminalSessions(scope: string, update: (sessions: readonly TerminalSession[]) => readonly TerminalSession[]) {
  const current = readTerminalScope(scope).sessions;
  const next = update(current);
  if (next !== current) patch(scope, { sessions: next, loaded: true });
}

/** Loads the scope's sessions once; concurrent views share the request. `force` re-reads (e.g. after an error). */
export function loadTerminalScope(scope: string, fetch: () => Promise<readonly TerminalSession[]>, force = false): Promise<void> {
  const value = entry(scope);
  if (value.loading) return value.loading;
  if (value.snapshot.loaded && !force) return Promise.resolve();
  const request = fetch().then((sessions) => {
    // Sessions created locally while the list was loading (another view's auto-start) stay.
    const known = new Map(sessions.map((session) => [session.id, session]));
    for (const local of readTerminalScope(scope).sessions) if (!known.has(local.id)) known.set(local.id, local);
    patch(scope, { sessions: [...known.values()], loaded: true, error: "" });
  }, (failure: unknown) => {
    patch(scope, { loaded: true, error: failure instanceof Error && failure.message ? failure.message : "Kunne ikke laste terminalene." });
  }).finally(() => { value.loading = null; });
  value.loading = request;
  return request;
}

/** True for exactly one caller per scope: the view that opens the first shell automatically. */
export function claimTerminalAutoStart(scope: string) {
  const value = entry(scope);
  if (value.autoStarted) return false;
  value.autoStarted = true;
  return true;
}

/** The focused or newly shown view takes over resizing; the PTY follows that view's grid. */
export function claimTerminalResize(scope: string, owner: string) {
  entry(scope).resizeOwner = owner;
}

export function releaseTerminalResize(scope: string, owner: string) {
  const value = scopes.get(scope);
  if (value?.resizeOwner === owner) value.resizeOwner = null;
}

export function ownsTerminalResize(scope: string, owner: string) {
  const current = scopes.get(scope)?.resizeOwner ?? null;
  return current === null || current === owner;
}

/**
 * A draft became a thread: its running shells move to the thread's scope (and, through `adopt`, to the thread on
 * the server), so the terminal stays put instead of a second shell starting. Idempotent; safe to call in render.
 */
export function adoptTerminalScope(from: string, to: string, adopt: (sessionId: string) => Promise<unknown>) {
  const key = `${from}\u0000${to}`;
  if (from === to || adopted.has(key)) return [];
  adopted.add(key);
  const moving = readTerminalScope(from).sessions.filter((session) => !session.exited);
  if (!moving.length) return [];
  const source = entry(from);
  const target = entry(to);
  patch(from, { sessions: readTerminalScope(from).sessions.filter((session) => session.exited) });
  const ids = new Set(target.snapshot.sessions.map((session) => session.id));
  patch(to, { sessions: [...target.snapshot.sessions, ...moving.filter((session) => !ids.has(session.id))], loaded: true });
  target.autoStarted = true;
  source.autoStarted = false;
  for (const session of moving) void adopt(session.id).catch(() => { /* It keeps running; the next list shows where. */ });
  return moving.map((session) => session.id);
}

/** Test helper. */
export function resetTerminalScopes() {
  scopes.clear();
  adopted.clear();
}

export type SocketStatus = "connecting" | "connected" | "disconnected";

export const SOCKET_STATUS_LABEL: Record<SocketStatus, string> = {
  connected: "Tilkoblet",
  connecting: "Kobler til…",
  disconnected: "Frakoblet",
};

/** Largest UTF-8 payload one `terminal.input` frame (or REST batch) carries; big pastes are split into slices. */
export const TERMINAL_INPUT_CHUNK_BYTES = 4 * 1024;

/**
 * Splits terminal input into slices of at most `limit` UTF-8 bytes without cutting a surrogate pair, so a large
 * paste never exceeds the WebSocket frame limit (which would close the socket with code 1009).
 */
export function chunkTerminalInput(data: string, limit = TERMINAL_INPUT_CHUNK_BYTES): string[] {
  if (!data) return [];
  const chunks: string[] = [];
  let start = 0;
  let bytes = 0;
  for (let index = 0; index < data.length;) {
    const code = data.codePointAt(index)!;
    const width = code < 0x80 ? 1 : code < 0x800 ? 2 : code < 0x10000 ? 3 : 4;
    const units = code > 0xffff ? 2 : 1;
    if (bytes + width > limit && index > start) {
      chunks.push(data.slice(start, index));
      start = index;
      bytes = 0;
    }
    bytes += width;
    index += units;
  }
  chunks.push(data.slice(start));
  return chunks;
}

const encoder = new TextEncoder();
const utf8Bytes = (text: string) => encoder.encode(text).length;

/**
 * One FIFO of keystrokes per session. While the socket connects, keys wait and flush in order once it opens; while
 * it is down they go over REST on one promise chain (batched up to one chunk), so a fast typist never sees «ls»
 * arrive as «sl». Large pastes are split into ≤ 4 KiB slices first. `pump()` must be called when the socket status
 * changes.
 */
export function terminalInputQueue(deps: {
  status: () => SocketStatus;
  /** WebSocket send; false when the frame could not be sent. */
  send: (data: string) => boolean;
  rest: (data: string) => Promise<unknown>;
  onError?: (error: unknown) => void;
}) {
  const pending: string[] = [];
  let posting = false;
  function pump() {
    while (pending.length && !posting) {
      const status = deps.status();
      if (status === "connected" && deps.send(pending[0])) { pending.shift(); continue; }
      if (status === "connecting") return;
      // REST batches consecutive slices while they fit in one chunk; the rest follows on the same chain.
      let data = pending.shift()!;
      while (pending.length && utf8Bytes(data) + utf8Bytes(pending[0]) <= TERMINAL_INPUT_CHUNK_BYTES) data += pending.shift()!;
      posting = true;
      void deps.rest(data).catch((error) => deps.onError?.(error)).finally(() => {
        posting = false;
        pump();
      });
      return;
    }
  }
  return {
    push(data: string) {
      if (!data) return;
      pending.push(...chunkTerminalInput(data));
      pump();
    },
    pump,
    get size() { return pending.length; },
    get posting() { return posting; },
  };
}

type TerminalChannelStream = {
  setTerminal(sessionId: string | null): void;
  sendTerminalInput(sessionId: string, data: string): boolean;
  resizeTerminal(sessionId: string, cols: number, rows: number): boolean;
  close(): void;
};

/**
 * Opens the event stream for one terminal session plus its input queue. The stream may report its status
 * synchronously while it is being constructed (`openEventStream` calls `onStatus("connecting")` right away), so
 * both handles are declared before the stream opens and every use of them is guarded — reading them in the
 * temporal dead zone crashed the whole React tree when a terminal opened.
 */
export function openTerminalChannel<S extends TerminalChannelStream, E>(deps: {
  sessionId: string;
  open: (handlers: { onStatus: (status: SocketStatus) => void; onEvent: (event: E) => void }) => S;
  onStatus: (status: SocketStatus) => void;
  onEvent: (event: E) => void;
  /** The PTY size to re-send after a reconnect, when this view owns resizing. */
  resizeOnConnect: () => { cols: number; rows: number } | null;
  rest: (data: string) => Promise<unknown>;
  onError?: (error: unknown) => void;
}) {
  let status: SocketStatus = "connecting";
  let events: S | null = null;
  let inputs: ReturnType<typeof terminalInputQueue> | null = null;
  events = deps.open({
    onStatus: (next) => {
      status = next;
      deps.onStatus(next);
      // The PTY may have missed a resize while the socket was down.
      const size = next === "connected" ? deps.resizeOnConnect() : null;
      if (size) events?.resizeTerminal(deps.sessionId, size.cols, size.rows);
      inputs?.pump();
    },
    onEvent: deps.onEvent,
  });
  const stream = events;
  // Keystrokes keep their order: buffered while the socket connects, then WS, else one REST chain.
  inputs = terminalInputQueue({
    status: () => status,
    send: (data) => stream.sendTerminalInput(deps.sessionId, data),
    rest: deps.rest,
    onError: deps.onError,
  });
  stream.setTerminal(deps.sessionId);
  inputs.pump();
  return { stream, inputs };
}
