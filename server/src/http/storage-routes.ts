import type { IncomingMessage, ServerResponse } from "node:http";
import type { AppSettings, TimelineItem, WsServerEvent } from "../../../shared/protocol.ts";
import type { AppStore } from "../db.ts";
import { AppError } from "../store-types.ts";

type ExportedMessage = Extract<TimelineItem, { type: "user" | "assistant" }>;
interface StorageContext {
  req: IncomingMessage;
  res: ServerResponse;
  url: URL;
  store: AppStore;
  version: string;
  isRunning: (id: string) => boolean;
  revokeToken: (id: string) => void;
  broadcast: (event: WsServerEvent) => void;
  sendJson: (res: ServerResponse, status: number, body: unknown) => void;
}

function safeMarkdownText(text: string) {
  return text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
}

function redactCredentials(settings: AppSettings) {
  const configs = [...Object.values(settings.agentConfigs ?? {}), ...settings.customAgents ?? []];
  const secrets = configs.flatMap(config => Object.entries(config.envVars ?? {}))
    .filter(([key, value]) => value && /key|token|secret|pass(?:word|phrase|wd)?|credential|auth/i.test(key))
    .map(([, value]) => value);
  const instanceValues = (settings.providerInstances ?? []).flatMap(instance => Object.values(instance.env ?? {}).filter(Boolean));
  const unique = [...new Set([...secrets, ...instanceValues])].sort((a, b) => b.length - a.length);
  return (text: string) => unique.reduce((result, secret) => result.replaceAll(secret, "[skjult]"), text);
}

export function handleStorageRoute(ctx: StorageContext): boolean {
  const { req, res, url, store, version, sendJson } = ctx;
  if (req.method === "GET" && url.pathname === "/api/storage/stats") {
    sendJson(res, 200, store.getStorageStats(version));
  } else if (req.method === "GET" && url.pathname === "/api/export/threads") {
    const format = url.searchParams.get("format") ?? "json";
    if (format !== "json" && format !== "markdown") throw new AppError(400, "invalid_format", "Velg json eller markdown.");
    const redact = redactCredentials(store.getRuntimeSettings());
    const threads = store.listThreads().map(({ id, projectId, title, agentId, modelId, archived, createdAt, updatedAt }) => ({
      id, projectId, title: redact(title), agentId, modelId: modelId && redact(modelId), archived, createdAt, updatedAt,
      messages: store.getTimeline(id).filter((item): item is ExportedMessage => item.type === "user" || item.type === "assistant")
        .map(({ type, text, createdAt }) => ({ role: type, text: redact(text), createdAt })),
    }));
    const json = format === "json";
    const data = json ? JSON.stringify({ threads }, null, 2) + "\n" : threads.map(thread => {
      const title = safeMarkdownText(thread.title.replace(/\s+/g, " "));
      const messages = thread.messages.map(message => {
        const label = message.role === "user" ? "Bruker" : "Assistent";
        const text = safeMarkdownText(message.text).split(/\r?\n/).map(line => "> " + line).join("\n");
        return ["### " + label, text].join("\n\n");
      });
      return ["## " + title, ...messages].join("\n\n");
    }).join("\n\n");
    res.writeHead(200, {
      "Content-Type": json ? "application/json; charset=utf-8" : "text/markdown; charset=utf-8",
      "Content-Disposition": json ? 'attachment; filename="agentic-code-threads.json"' : 'attachment; filename="agentic-code-threads.md"',
      "X-Content-Type-Options": "nosniff",
      "Cache-Control": "no-store",
    }).end(data);
  } else if (req.method === "POST" && url.pathname === "/api/storage/purge-archived") {
    const ids = store.purgeArchivedThreads(ctx.isRunning);
    for (const threadId of ids) {
      ctx.revokeToken(threadId);
      ctx.broadcast({ type: "thread.deleted", threadId });
    }
    sendJson(res, 200, { deletedThreads: ids.length });
  } else {
    return false;
  }
  return true;
}
