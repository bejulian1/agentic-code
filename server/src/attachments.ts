import { randomUUID } from "node:crypto";
import { copyFileSync, existsSync, linkSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import type { IncomingMessage } from "node:http";
import { basename, join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import type { Attachment } from "../../shared/protocol.ts";
import { AppError, asRecord } from "./store-types.ts";

export const attachmentLimit = 10 * 1024 * 1024;
const uuid = /^[a-f\d-]{36}$/;
const extensions = new Map(Object.entries({
  "image/png": ".png", "image/jpeg": ".jpg", "image/gif": ".gif", "image/webp": ".webp", "image/bmp": ".bmp",
  "application/pdf": ".pdf", "text/plain": ".txt",
}));
const acceptedImages = new Set(["image/png", "image/jpeg", "image/gif", "image/webp", "image/bmp"]);

interface Upload { name: string; mimeType: string; data: Buffer }

function invalidAttachment() {
  return new AppError(400, "invalid_attachment", "Velg et bilde, en UTF-8-tekstfil eller en PDF.");
}

function verifyUpload(name: unknown, declared: unknown, data: Buffer): Upload {
  if (typeof name !== "string" || !name.trim() || name.length > 255 || /[\\/\x00-\x1f\x7f]/.test(name) ||
      typeof declared !== "string" || !data.length) throw invalidAttachment();
  if (data.length > attachmentLimit) throw new AppError(413, "attachment_too_large", "Vedlegget kan være opptil 10 MiB.");
  const prefix = data.subarray(0, 12);
  const first = prefix.toString("latin1");
  let type;
  if (prefix.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))) type = "image/png";
  else if (prefix[0] === 0xff && prefix[1] === 0xd8 && prefix[2] === 0xff) type = "image/jpeg";
  else if (/^GIF8[79]a/.test(first)) type = "image/gif";
  else if (first.startsWith("RIFF") && first.slice(8) === "WEBP") type = "image/webp";
  else if (first.startsWith("BM") && declared === "image/bmp") type = "image/bmp";
  else if (first.startsWith("%PDF-")) type = "application/pdf";
  else {
    if (acceptedImages.has(declared) || declared === "application/pdf" || data.includes(0)) throw invalidAttachment();
    try {
      new TextDecoder("utf-8", { fatal: true }).decode(data);
    } catch {
      throw invalidAttachment();
    }
    type = "text/plain";
  }
  return { name: name.trim(), mimeType: type, data };
}

async function readUploadBody(req: IncomingMessage, max: number) {
  if (Number(req.headers["content-length"]) > max) throw new AppError(413, "attachment_too_large", "Vedlegget kan være opptil 10 MiB.");
  const buffers: Buffer[] = [];
  let size = 0;
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    const bytes = Buffer.from(chunk);
    size += bytes.length;
    if (size > max) {
      req.resume();
      throw new AppError(413, "attachment_too_large", "Vedlegget kan være opptil 10 MiB.");
    }
    buffers.push(bytes);
  }
  return Buffer.concat(buffers, size);
}

export async function readUpload(req: IncomingMessage): Promise<Upload> {
  const type = req.headers["content-type"] ?? "";
  if (/^multipart\/form-data\b/i.test(type)) {
    const bytes = await readUploadBody(req, attachmentLimit + 64 * 1024);
    const request = new Request("http://localhost", { method: "POST", headers: { "content-type": type }, body: new Uint8Array(bytes) });
    const form = await request.formData().catch(() => { throw invalidAttachment(); });
    const files = [...form.values()].filter(value => typeof value !== "string");
    if (files.length !== 1) throw invalidAttachment();
    const file = files[0];
    return verifyUpload(file.name, file.type, Buffer.from(await file.arrayBuffer()));
  }
  if (!/^application\/json\b/i.test(type)) throw new AppError(415, "unsupported_upload", "Send vedlegget som JSON eller multipart.");
  const bytes = await readUploadBody(req, Math.ceil(attachmentLimit / 3) * 4 + 64 * 1024);
  const record = asRecord(JSON.parse(bytes.toString("utf8")));
  const data = record?.data ?? record?.base64;
  if (typeof data !== "string" || !data || data.length % 4 !== 0 || /[^A-Za-z0-9+/=]/.test(data) ||
      data.indexOf("=") !== -1 && !/^={1,2}$/.test(data.slice(data.indexOf("=")))) throw invalidAttachment();
  return verifyUpload(record?.name, record?.mimeType ?? record?.type ?? "", Buffer.from(data, "base64"));
}

export class Attachments {
  private readonly db: DatabaseSync;
  private readonly directory: string;

  constructor(db: DatabaseSync, dataDir: string) {
    this.db = db;
    this.directory = join(dataDir, "attachments");
    db.exec(`CREATE TABLE IF NOT EXISTS attachments (
      id TEXT PRIMARY KEY, thread_id TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
      name TEXT NOT NULL, mime_type TEXT NOT NULL, size INTEGER NOT NULL, created_at INTEGER NOT NULL
    )`);
  }

  private threadDirectory(threadId: string) {
    if (!threadId || threadId !== basename(threadId) || threadId === "." || threadId === ".." || /[\\/\0]/.test(threadId)) {
      throw new AppError(400, "invalid_attachment", "Ugyldig tråd-ID for vedlegget.");
    }
    return join(this.directory, threadId);
  }

  path(attachment: Attachment) {
    if (!uuid.test(attachment.id)) throw invalidAttachment();
    const legacyPath = join(this.threadDirectory(attachment.threadId), attachment.id);
    return existsSync(legacyPath) ? legacyPath : legacyPath + (extensions.get(attachment.mimeType) ?? "");
  }

  get(id: string): Attachment {
    const record = this.db.prepare(`SELECT id, thread_id AS threadId, name, mime_type AS mimeType, size, created_at AS createdAt
      FROM attachments WHERE id = ?`).get(id) as Attachment | undefined;
    if (!record) throw new AppError(404, "attachment_not_found", "Fant ikke vedlegget.");
    return record;
  }

  forThread(threadId: string, ids: readonly string[]) {
    if (ids.length > 16) throw new AppError(400, "too_many_attachments", "Legg til opptil 16 vedlegg per melding.");
    return [...new Set(ids)].map(id => {
      const attachment = this.get(id);
      if (attachment.threadId !== threadId) throw new AppError(404, "attachment_not_found", "Fant ikke vedlegget i denne tråden.");
      return attachment;
    });
  }

  save(threadId: string, upload: Upload): Attachment {
    const { data, name, mimeType } = upload;
    const record: Attachment = { threadId, id: randomUUID(), name, mimeType, size: data.length, createdAt: Date.now() };
    mkdirSync(this.threadDirectory(threadId), { mode: 0o700, recursive: true });
    writeFileSync(this.path(record), data, { flag: "wx", mode: 0o600 });
    try {
      this.insert(record);
      return record;
    } catch (error) {
      rmSync(this.path(record), { force: true });
      throw error;
    }
  }

  clone(source: Attachment, threadId: string): Attachment {
    const record = { ...source, threadId, id: randomUUID() };
    mkdirSync(this.threadDirectory(threadId), { mode: 0o700, recursive: true });
    try {
      linkSync(this.path(source), this.path(record));
    } catch (error) {
      if (!["EXDEV", "EPERM", "ENOTSUP"].includes((error as NodeJS.ErrnoException).code ?? "")) throw error;
      copyFileSync(this.path(source), this.path(record));
    }
    this.insert(record);
    return record;
  }

  private insert({ id, threadId, name, mimeType, size, createdAt }: Attachment) {
    this.db.prepare("INSERT INTO attachments VALUES (?, ?, ?, ?, ?, ?)").run(id, threadId, name, mimeType, size, createdAt);
  }

  removeFiles(threadId: string) {
    rmSync(this.threadDirectory(threadId), { force: true, recursive: true });
  }

  read(attachment: Attachment) {
    return readFile(this.path(attachment)).catch(error => {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") throw new AppError(404, "attachment_not_found", "Fant ikke vedleggsfilen.");
      throw error;
    });
  }
}
