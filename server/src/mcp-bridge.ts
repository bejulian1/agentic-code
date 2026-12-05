import { randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import type { Thread } from "../../shared/protocol.ts";
import type { AcpMcpServer } from "./acp-client.ts";
import type { Subagents } from "./subagents.ts";
import type { TurnRunner } from "./runner.ts";
import { AppError, asRecord, getThread, type AppStoreLike } from "./store-types.ts";

type Store = Pick<AppStoreLike, "getThread" | "listThreads" | "listProjects" | "getTimeline">;
type Runner = Pick<TurnRunner, "startTurn" | "regenerateThreadTitle">;
const supportedVersions = ["2025-11-25", "2025-06-18", "2025-03-26"];

const descriptions = {
  threadId: { type: "string", description: "ID for tråden du vil åpne." },
  query: { type: "string", description: "Trådtittel, prosjektnavn eller tråd-ID." },
  text: { type: "string", description: "Meldingen som skal starte en ny tur." },
};
const tool = (name: string, description: string, keys: Array<keyof typeof descriptions>, readOnlyHint = true) => ({
  name, description,
  inputSchema: { type: "object", properties: Object.fromEntries(keys.map((key) => [key, descriptions[key]])),
    required: keys, additionalProperties: false },
  annotations: { readOnlyHint },
});
const openTool = (name: string, description: string, properties: Record<string, unknown>,
  required: string[] = [], readOnlyHint = true) => ({
  name, description, inputSchema: { type: "object", properties, required, additionalProperties: false }, annotations: { readOnlyHint },
});
const textField = { type: "string" };
const taskSelector = { taskId: textField, childThreadId: textField };
const tools = [
  openTool("orchestrator_capabilities", "Vis tilgjengelige leverandører og det aktive modellvalget.", {}),
  openTool("delegate_task", "Start en underagent med egen tråd. Velg delt arbeidsområde eller eget arbeidstre.", {
    task: { type: "string", maxLength: 256_000 }, title: textField, role: textField,
    target: { type: "object", additionalProperties: false, properties: {
      agentId: textField, modelId: { type: ["string", "null"] }, reasoningEffort: { enum: ["low", "medium", "high", "xhigh", "max"] },
    } },
    isolation: { enum: ["shared", "worktree"] }, branch: textField, mode: { enum: ["async", "wait"] },
    timeoutMs: { type: "integer", minimum: 0 }, clientRequestId: textField,
  }, ["task"], false),
  openTool("task_status", "Vis status for en oppgave delegert fra denne tråden.", taskSelector),
  openTool("task_cancel", "Stopp en oppgave delegert fra denne tråden.", taskSelector, [], false),
  openTool("ac_thread_details", "Vis tråddetaljer. Uten tråd-ID vises denne tråden.", { threadId: textField }),
  openTool("html_render", "Vis HTML eller SVG i tråden. Forhåndsvisningen støtter HTML, CSS og SVG.", {
    html: textField, title: textField, height: { type: "integer", minimum: 1, maximum: 2000 },
  }, ["html"], false),
  tool("ac_thread_list", "Vis trådene i dette prosjektet.", []),
  tool("ac_thread_search", "Finn tråder etter tittel, prosjekt eller tråd-ID.", ["query"]),
  tool("ac_thread_read", "Les tidslinjen til en tråd i prosjektet eller i et søkeresultat.", ["threadId"]),
  tool("ac_thread_send", "Send en melding til en tråd i prosjektet eller i et søkeresultat.", ["threadId", "text"], false),
  tool("ac_thread_regenerate_title", "Lag en ny tittel for en tråd i prosjektet eller i et søkeresultat.", ["threadId"], false),
];

interface Grant {
  threadId: string;
  token: Buffer;
  discovered: Set<string>;
}

function requireString(value: unknown, name: string, max = 512): string {
  if (typeof value !== "string" || !value.trim() || value.length > max) {
    throw new AppError(400, "invalid_argument", `Oppgi en gyldig verdi for ${name}.`);
  }
  return value.trim();
}

export class McpBridge {
  private readonly store: Store;
  private readonly runner: Runner;
  private readonly subagents: Subagents;
  private readonly grants = new Map<string, Grant>();
  private readonly tokens = new Map<string, Grant>();

  constructor(store: Store, runner: Runner, subagents: Subagents) {
    this.store = store;
    this.runner = runner;
    this.subagents = subagents;
  }

  issueToken(threadId: string): string {
    getThread(this.store, threadId);
    const existing = this.grants.get(threadId);
    if (existing) return existing.token.toString("hex");
    const grant: Grant = { threadId, token: randomBytes(32), discovered: new Set() };
    const token = grant.token.toString("hex");
    this.grants.set(threadId, grant);
    this.tokens.set(token, grant);
    return token;
  }

  revokeToken(threadId: string): void {
    const grant = this.grants.get(threadId);
    if (!grant) return;
    this.grants.delete(threadId);
    this.tokens.delete(grant.token.toString("hex"));
  }

  serverForThread(threadId: string, origin: string): AcpMcpServer {
    const url = new URL("/api/internal/mcp", origin);
    if (!["127.0.0.1", "localhost", "[::1]"].includes(url.hostname) || url.protocol !== "http:") {
      throw new Error("Trådbroen krever en lokal HTTP-server på loopback-adressen.");
    }
    return { type: "http", name: "agentic-code-threads", url: url.href, headers: [
      { name: "Authorization", value: `Bearer ${this.issueToken(threadId)}` },
    ] };
  }

  assertAuthorized(token: string): void { this.authenticate(token); }

  private authenticate(token: string): Grant {
    const valid = /^[a-f0-9]{64}$/.test(token);
    const grant = valid ? this.tokens.get(token) : undefined;
    // Compare fixed-size values whether or not the token was found.
    const received = Buffer.from(valid ? token : "0".repeat(64), "hex");
    const equal = timingSafeEqual(received, grant?.token ?? Buffer.alloc(32));
    if (!equal || !grant || !this.store.getThread(grant.threadId)) {
      throw new AppError(401, "invalid_mcp_token", "Trådbroen krever et gyldig tilgangstoken.");
    }
    return grant;
  }

  async handleMcpCall(token: string, body: unknown): Promise<unknown> {
    const grant = this.authenticate(token);
    const request = asRecord(body);
    const id = request?.id;
    const validId = id === null || typeof id === "number" || typeof id === "string";
    const responseId = validId ? id : null;
    const fail = (code: number, message: string) => ({ jsonrpc: "2.0", id: responseId, error: { code, message } });
    if (request?.jsonrpc !== "2.0" || typeof request.method !== "string" || ("id" in request && !validId)) {
      return fail(-32600, "Ugyldig forespørsel");
    }
    if (!("id" in request)) return;
    const params = asRecord(request.params);
    const result = (value: unknown) => ({ jsonrpc: "2.0", id: responseId, result: value });
    switch (request.method) {
      case "initialize": {
        const offered = params?.protocolVersion;
        return result({
          protocolVersion: typeof offered === "string" && supportedVersions.includes(offered) ? offered : supportedVersions[0],
          capabilities: { tools: {} }, serverInfo: { name: "agentic-code-threads", version: "0.1.0" },
        });
      }
      case "ping": return result({});
      case "tools/list": return result({ tools });
      case "tools/call":
        if (!params || typeof params.name !== "string") return fail(-32602, "Oppgi et verktøynavn.");
        try {
          const value = await this.callTool(grant, params.name, asRecord(params.arguments) ?? {});
          return result({ content: [{ type: "text", text: JSON.stringify(value) }] });
        } catch (error) {
          const message = error instanceof AppError ? error.message : "Trådverktøyet kunne ikke fullføre forespørselen.";
          return result({ isError: true, content: [{ type: "text", text: message }] });
        }
      default: return fail(-32601, "Fant ikke metoden");
    }
  }

  private callTool(grant: Grant, name: string, args: Record<string, unknown>): unknown {
    const caller = getThread(this.store, grant.threadId);
    if (name === "ac_thread_list" || name === "ac_thread_search") {
      const projects = new Map(this.store.listProjects().map((project) => [project.id, project.name]));
      const search = name === "ac_thread_search";
      const candidates = this.store.listThreads(search ? undefined : caller.projectId);
      const describe = (thread: Thread) => ({ threadId: thread.id, title: thread.title, projectId: thread.projectId,
        project: projects.get(thread.projectId) ?? "", archived: thread.archived });
      if (!search) return candidates.slice(0, 100).map(describe);
      const query = requireString(args.query, "søkestreng").toLowerCase();
      const pastedIds = new Set(query.split(/[^a-z0-9_-]+/i));
      const matches = candidates.map(describe).filter((entry) =>
        [entry.threadId, entry.title, entry.project, entry.projectId].some((value) => value.toLowerCase().includes(query))
        || pastedIds.has(entry.threadId.toLowerCase()));
      matches.sort((a, b) => Number(pastedIds.has(b.threadId.toLowerCase())) - Number(pastedIds.has(a.threadId.toLowerCase())));
      const results = matches.slice(0, 100);
      for (const entry of results) grant.discovered.add(entry.threadId);
      return results;
    }

    if (name === "orchestrator_capabilities") return this.subagents.capabilities(caller.id);
    if (name === "delegate_task") return this.subagents.delegate(caller.id, args);
    if (name === "task_status" || name === "task_cancel") {
      const id = requireString(args.taskId ?? args.childThreadId, "oppgave-ID");
      return name === "task_status" ? this.subagents.status(caller.id, id) : this.subagents.cancel(caller.id, id);
    }
    if (name === "html_render") return this.subagents.renderHtml(caller.id, args);

    const write = name === "ac_thread_send" || name === "ac_thread_regenerate_title";
    if (name !== "ac_thread_read" && name !== "ac_thread_details" && !write) throw new AppError(400, "unknown_tool", "Ukjent trådverktøy.");
    if (write && caller.planMode) throw new AppError(403, "plan_mode", "Tråden er i planmodus. Trådverktøyene har bare lesetilgang.");
    if (write && caller.permissionMode === "ask") throw new AppError(403, "read_only", "I spørremodus har trådverktøyene bare lesetilgang.");
    const threadId = requireString(name === "ac_thread_details" ? args.threadId ?? caller.id : args.threadId, "tråd-ID");
    const target = this.store.getThread(threadId);
    if (!target || (target.projectId !== caller.projectId && !grant.discovered.has(threadId))) {
      throw new AppError(404, "thread_not_found", "Søk opp tråden før du åpner den.");
    }
    switch (name) {
      case "ac_thread_details": return this.subagents.details(threadId);
      case "ac_thread_read": return this.store.getTimeline(threadId);
      case "ac_thread_send":
        return this.runner.startTurn(threadId, { requestId: randomUUID(), text: requireString(args.text, "melding", 256_000) });
      case "ac_thread_regenerate_title": return this.runner.regenerateThreadTitle(threadId);
    }
  }
}
