import { createHash, randomUUID } from "node:crypto";
import { homedir } from "node:os";
import { isAbsolute, resolve } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import type { McpServerConfig, McpServerPatch, McpServerTestResult } from "../../shared/protocol.ts";
import { findCommands } from "./agents/runtime.ts";
import type { AcpMcpServer } from "./acp-client.ts";
import { probeHttp, probeStdio } from "./mcp-probe.ts";
import { secretMetadata, type Secrets } from "./secrets.ts";
import { AppError } from "./store-types.ts";

type Stored = Omit<McpServerConfig, "headers" | "env"> & { headers: string[]; env: string[] };
const secretKey = (id: string, type: "headers" | "env", name: string) =>
  `mcp.${id}.${type}.${createHash("sha256").update(name).digest("hex")}`;

export class McpServers {
  private readonly db: DatabaseSync;
  private readonly secrets: Secrets;

  constructor(db: DatabaseSync, secrets: Secrets) {
    this.db = db;
    this.secrets = secrets;
    db.exec(`CREATE TABLE IF NOT EXISTS mcp_servers (
      id TEXT PRIMARY KEY, project_id TEXT REFERENCES projects(id) ON DELETE CASCADE, config_json TEXT NOT NULL
    );
    CREATE TRIGGER IF NOT EXISTS mcp_remove_secrets AFTER DELETE ON mcp_servers
    BEGIN DELETE FROM secrets WHERE key GLOB 'mcp.' || OLD.id || '.*'; END;`);
  }

  private read(id: string): Stored {
    const row = this.db.prepare("SELECT config_json FROM mcp_servers WHERE id = ?").get(id) as { config_json: string } | undefined;
    if (!row) throw new AppError(404, "mcp_not_found", "Fant ikke MCP-serveren.");
    return JSON.parse(row.config_json) as Stored;
  }

  private records(projectId?: string): Stored[] {
    const sql = "SELECT config_json FROM mcp_servers";
    const query = this.db.prepare(sql + (projectId === undefined ? "" : " WHERE project_id IS NULL OR project_id = ?") + " ORDER BY rowid");
    const rows = query.all(...(projectId === undefined ? [] : [projectId])) as { config_json: string }[];
    return rows.map(row => JSON.parse(row.config_json) as Stored);
  }

  private values(record: Stored, field: "headers" | "env") {
    const entries = record[field].flatMap(name => {
      const value = this.secrets.get(secretKey(record.id, field, name));
      return value === undefined ? [] : [{ name, value }];
    });
    return entries;
  }

  private view(record: Stored): McpServerConfig {
    return {
      ...record,
      env: Object.fromEntries(this.values(record, "env").map(({ name, value }) => [name, secretMetadata(value)])),
      headers: Object.fromEntries(this.values(record, "headers").map(({ name, value }) => [name, secretMetadata(value)])),
    };
  }

  list(projectId?: string): McpServerConfig[] {
    return this.records(projectId).map(record => this.view(record));
  }

  save({ env, headers, keepEnv, keepHeaders, ...input }: McpServerPatch, id?: string): McpServerConfig {
    const current = id ? this.read(id) : undefined;
    const stamp = Date.now();
    const record = {
      id: current?.id ?? randomUUID(), enabled: true, headers: [], env: [],
      createdAt: stamp, ...current, ...input, updatedAt: stamp,
    } as Stored;
    if (["agentic-code-threads", "agentic_code_threads"].includes(record.name)) {
      throw new AppError(400, "invalid_mcp", "Navnet er reservert for den innebygde trådbroen.");
    }
    if (!record.name || !record.transport || (record.transport === "stdio" ? !record.command : !record.url)) {
      throw new AppError(400, "invalid_mcp", "Oppgi navn, transport og en kommando eller nettadresse for MCP-serveren.");
    }
    if (record.transport === "stdio") {
      delete record.url;
      headers = Object.fromEntries(record.headers.map(name => [name, null]));
    } else {
      delete record.command;
      delete record.args;
      env = Object.fromEntries(record.env.map(name => [name, null]));
    }
    this.db.exec("BEGIN IMMEDIATE");
    try {
      for (const [field, entries, keep] of [["env", env, keepEnv], ["headers", headers, keepHeaders]] as const) {
        if (entries === undefined && keep === undefined) continue;
        const names = new Set(record[field]);
        if (keep) {
          for (const name of names) if (!keep.includes(name)) {
            this.secrets.remove(secretKey(record.id, field, name));
            names.delete(name);
          }
        }
        for (const [name, value] of Object.entries(entries ?? {})) {
          const key = secretKey(record.id, field, name);
          if (value === null) {
            this.secrets.remove(key);
            names.delete(name);
          } else {
            this.secrets.put(key, value, true);
            names.add(name);
          }
        }
        if (names.size > 128) throw new AppError(400, "invalid_mcp", "For mange MCP-verdier.");
        record[field] = [...names];
      }
      this.db.prepare(`INSERT INTO mcp_servers VALUES (?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET project_id = excluded.project_id, config_json = excluded.config_json`)
        .run(record.id, record.projectId ?? null, JSON.stringify(record));
      const result = this.view(record);
      this.db.exec("COMMIT");
      return result;
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }

  delete(id: string) {
    this.read(id);
    // The delete trigger also handles projects removed by cascade.
    this.db.prepare("DELETE FROM mcp_servers WHERE id = ?").run(id);
  }

  forProject(projectId: string, cwd: string): AcpMcpServer[] {
    const servers = new Map<string, Stored>();
    for (const record of this.records(projectId)) {
      if (!record.enabled || ["agentic-code-threads", "agentic_code_threads"].includes(record.name)) continue;
      if (record.projectId || !servers.has(record.name)) servers.set(record.name, record);
    }
    return [...servers.values()].map(record => {
      const name = record.name;
      return record.transport === "stdio"
        ? { name, command: this.command(record, cwd), args: record.args ?? [], env: this.values(record, "env") }
        : { name, type: record.transport, url: record.url!, headers: this.values(record, "headers") };
    });
  }

  private command(record: Stored, cwd?: string): string {
    const command = record.command!;
    return cwd && !isAbsolute(command) && !command.startsWith("~/") && /[\\/]/.test(command) ? resolve(cwd, command) : command;
  }

  /** «Test»: a real MCP `initialize` + `tools/list` handshake (see mcp-probe.ts), never echoing secret values. */
  async test(id: string, projectPath: (id: string) => string): Promise<McpServerTestResult> {
    const record = this.read(id);
    if (record.transport === "stdio") {
      const values = this.values(record, "env");
      const env = { ...process.env, ...Object.fromEntries(values.map(({ name, value }) => [name, value])) };
      const cwd = record.projectId ? projectPath(record.projectId) : undefined;
      const [executable] = await findCommands([this.command(record, cwd)], env);
      if (!executable) return { ok: false, message: "Fant ikke den kjørbare filen." };
      return probeStdio({ command: executable, args: record.args ?? [], env, cwd: cwd ?? homedir(), secrets: values.map(({ value }) => value) });
    }
    const values = this.values(record, "headers");
    return probeHttp({
      url: record.url!, headers: Object.fromEntries(values.map(({ name, value }) => [name, value])), secrets: values.map(({ value }) => value),
    });
  }
}
