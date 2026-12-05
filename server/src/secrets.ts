import type { DatabaseSync } from "node:sqlite";
import type { SecretMetadata } from "../../shared/protocol.ts";
import { AppError } from "./store-types.ts";

export function secretMetadata(value: string): SecretMetadata {
  return { configured: true, hint: value.length > 4 ? `•••${value.slice(-4)}` : "•••" };
}

export function validateSecretKey(key: string): string {
  if (!/^[a-z0-9][a-z0-9_.:-]{0,255}$/i.test(key) || Object.hasOwn(Object.prototype, key)) {
    throw new AppError(400, "invalid_secret_key", "Ugyldig navn på hemmeligheten.");
  }
  return key;
}

export class Secrets {
  private readonly db: DatabaseSync;

  constructor(db: DatabaseSync) {
    this.db = db;
    db.exec("CREATE TABLE IF NOT EXISTS secrets (key TEXT PRIMARY KEY, value TEXT NOT NULL)");
  }

  get(key: string): string | undefined {
    return (this.db.prepare("SELECT value FROM secrets WHERE key = ?").get(key) as { value: string } | undefined)?.value;
  }

  put(key: string, value: string, allowEmpty = false): SecretMetadata {
    validateSecretKey(key);
    if ((!allowEmpty && !value.trim()) || value.length > 32_768 || value.includes("\0")) {
      throw new AppError(400, "invalid_secret", "Oppgi en gyldig verdi for hemmeligheten.");
    }
    this.db.prepare("INSERT INTO secrets VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(key, value);
    return secretMetadata(value);
  }

  remove(key: string): void {
    this.db.prepare("DELETE FROM secrets WHERE key = ?").run(key);
  }

  list(): Record<string, SecretMetadata> {
    const rows = this.db.prepare("SELECT key, value FROM secrets ORDER BY key").all() as { key: string; value: string }[];
    return Object.fromEntries(rows.map(({ key, value }) => [key, secretMetadata(value)]));
  }
}
