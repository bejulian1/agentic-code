import type { IncomingMessage, Server } from "node:http";
import type { Duplex } from "node:stream";
import { WebSocket, WebSocketServer } from "ws";
import type { WsClientMessage, WsServerEvent } from "../../shared/protocol.ts";
import type { Terminals } from "./terminal.ts";
import type { TurnRunner } from "./runner.ts";
import { AppError, asRecord, getThread, type AppStoreLike } from "./store-types.ts";

type Store = Pick<AppStoreLike, "getThread" | "getTimeline">;
type Runner = Pick<TurnRunner, "cancel" | "resolveApproval">;
/** Largest client frame; large terminal pastes (the web client also splits them into 4 KiB slices) must never hit 1009. */
export const WS_MAX_PAYLOAD = 128 * 1024;
const isIdentifier = (value: unknown): value is string => typeof value === "string" && value.length > 0 && value.length <= 256;

function parseMessage(value: unknown): WsClientMessage {
  const message = asRecord(value);
  const threadId = message?.threadId;
  if ((message?.type === "terminal.subscribe" || message?.type === "terminal.unsubscribe") && isIdentifier(message.sessionId)) {
    return { type: message.type, sessionId: message.sessionId };
  }
  if (message && isIdentifier(message.sessionId)) {
    if (message.type === "terminal.input" && typeof message.data === "string") {
      return { type: message.type, sessionId: message.sessionId, data: message.data };
    }
    if (message.type === "terminal.resize" && typeof message.cols === "number" && typeof message.rows === "number") {
      return { type: message.type, sessionId: message.sessionId, cols: message.cols, rows: message.rows };
    }
  }
  if (message && isIdentifier(threadId)) {
    switch (message.type) {
      case "subscribe":
      case "unsubscribe": return { type: message.type, threadId };
      case "cancel":
        if (isIdentifier(message.turnId)) return { type: "cancel", threadId, turnId: message.turnId };
        break;
      case "approval":
        if (isIdentifier(message.approvalId) && (message.decision === "allow" || message.decision === "deny")) {
          return { type: "approval", threadId, approvalId: message.approvalId, decision: message.decision };
        }
        break;
    }
  }
  throw new AppError(400, "invalid_message", "Ugyldig WebSocket-melding.");
}

function allowedOrigin(req: IncomingMessage): boolean {
  if (!["127.0.0.1", "::1", "::ffff:127.0.0.1"].includes(req.socket.remoteAddress ?? "")) return false;
  const origin = req.headers.origin;
  if (!/^(?:localhost|127\.0\.0\.1|\[::1\])(?::\d+)?$/i.test(req.headers.host ?? "")) return false;
  if (origin === undefined) return true;
  try {
    const url = new URL(origin);
    return (url.protocol === "http:" || url.protocol === "https:") &&
      ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname) && url.host === req.headers.host;
  } catch {
    return false;
  }
}

export class WebSocketHub {
  private readonly hub = new WebSocketServer({ noServer: true, maxPayload: WS_MAX_PAYLOAD });
  private readonly server: Server;
  private readonly subscriptions = new Map<WebSocket, { threads: Set<string>; terminals: Set<string> }>();
  private readonly onUpgrade: (req: IncomingMessage, socket: Duplex, head: Buffer) => void;

  constructor(server: Server, store: Store, runner: Runner, terminals?: Terminals) {
    this.server = server;
    this.hub.on("connection", (socket) => {
      const subscriptions = { threads: new Set<string>(), terminals: new Set<string>() };
      this.subscriptions.set(socket, subscriptions);
      socket.on("close", () => this.subscriptions.delete(socket));
      socket.on("error", () => socket.terminate());
      socket.on("message", async (raw, binary) => {
        let threadId: string | undefined;
        try {
          if (binary) throw new AppError(400, "invalid_message", "Send WebSocket-meldinger som JSON-tekst.");
          let value: unknown;
          try {
            value = JSON.parse(raw.toString());
          } catch {
            throw new AppError(400, "invalid_message", "Send WebSocket-meldinger som JSON-tekst.");
          }
          const message = parseMessage(value);
          if ("sessionId" in message) {
            if (!terminals) throw new AppError(404, "terminal_not_found", "Fant ikke terminaløkten.");
            if (message.type === "terminal.input") {
              await terminals.input(message.sessionId, message.data);
            } else if (message.type === "terminal.resize") {
              const size = await terminals.resize(message.sessionId, message.cols, message.rows);
              this.send(socket, { type: "terminal.resized", sessionId: message.sessionId, ...size });
            } else if (message.type === "terminal.subscribe") {
              const replay = terminals.replay(message.sessionId);
              subscriptions.terminals.add(message.sessionId);
              for (const event of replay) this.send(socket, event);
            } else {
              subscriptions.terminals.delete(message.sessionId);
            }
            return;
          }
          threadId = message.threadId;
          switch (message.type) {
            case "subscribe":
              const thread = getThread(store, threadId);
              this.send(socket, { type: "timeline.snapshot", threadId, items: store.getTimeline(threadId) });
              subscriptions.threads.add(threadId);
              this.send(socket, { type: "thread.queue.updated", threadId, queue: thread.queuedTurns ?? [] });
              for (const session of terminals?.list(threadId) ?? []) {
                for (const event of terminals!.replay(session.id)) this.send(socket, event);
              }
              break;
            case "unsubscribe": subscriptions.threads.delete(threadId); break;
            case "approval": runner.resolveApproval(threadId, message.approvalId, message.decision); break;
            case "cancel": runner.cancel(threadId, message.turnId); break;
          }
        } catch (error) {
          this.send(socket, { type: "error", threadId, error: error instanceof AppError
            ? { code: error.code, message: error.message }
            : { code: "internal_error", message: "WebSocket-forespørselen mislyktes." } });
        }
      });
    });
    this.onUpgrade = (req, socket, head) => {
      if (req.url?.split("?", 1)[0] !== "/ws") {
        socket.end("HTTP/1.1 404 Not Found\r\nConnection: close\r\n\r\n");
      } else if (!allowedOrigin(req)) {
        socket.end("HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n");
      } else {
        this.hub.handleUpgrade(req, socket, head, (ws) => this.hub.emit("connection", ws, req));
      }
    };
    server.on("upgrade", this.onUpgrade);
  }

  broadcastGlobal = (event: WsServerEvent): void => {
    for (const socket of this.subscriptions.keys()) this.send(socket, event);
  };

  broadcastThread = (threadId: string, event: WsServerEvent): void => {
    for (const [socket, { threads }] of this.subscriptions) {
      if (threads.has(threadId)) this.send(socket, event);
    }
  };

  get clientCount() { return this.subscriptions.size; }

  broadcastTerminal = (event: Extract<WsServerEvent, { type: "terminal.output" | "terminal.exit" }>, threadId: string | null): void => {
    for (const [socket, { threads, terminals }] of this.subscriptions) {
      if (terminals.has(event.sessionId) || (threadId !== null && threads.has(threadId))) this.send(socket, event);
      if (event.type === "terminal.exit") terminals.delete(event.sessionId);
    }
  };

  close(): void {
    this.server.off("upgrade", this.onUpgrade);
    for (const socket of this.subscriptions.keys()) socket.terminate();
    this.subscriptions.clear();
    this.hub.close();
  }

  private send(socket: WebSocket, event: WsServerEvent): void {
    if (socket.readyState !== WebSocket.OPEN) return;
    if (socket.bufferedAmount > 4 * 1024 * 1024) {
      socket.terminate();
      return;
    }
    socket.send(JSON.stringify(event));
  }
}
