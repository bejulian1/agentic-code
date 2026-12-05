import { constants } from "node:fs";
import { lstat, open, readdir, realpath } from "node:fs/promises";
import { basename, extname, isAbsolute, join, sep, win32 } from "node:path";
import type { WorkspaceEntry, WorkspaceFile } from "../../shared/protocol.ts";
import { git } from "./git.ts";
import { AppError } from "./store-types.ts";

const excluded = new Set([".git", "node_modules", ".hg", ".svn"]);
const fileLimit = 512 * 1024;
const maxVisited = 20_000;
const imageTypes = new Set([".png", ".jpg", ".jpeg", ".gif", ".webp", ".bmp", ".ico", ".svg", ".avif"]);
const binaryTypes = new Set([".pdf", ".zip", ".gz", ".tar", ".exe", ".dll", ".so", ".dylib", ".mp4", ".mov", ".woff", ".woff2"]);
const languages: Record<string, string> = {
  ".ts": "typescript", ".tsx": "tsx", ".js": "javascript", ".jsx": "jsx", ".mjs": "javascript", ".cjs": "javascript",
  ".json": "json", ".html": "html", ".css": "css", ".scss": "scss", ".md": "markdown", ".mdx": "markdown",
  ".py": "python", ".rs": "rust", ".go": "go", ".rb": "ruby", ".sh": "bash", ".bash": "bash", ".zsh": "bash",
  ".yaml": "yaml", ".yml": "yaml", ".toml": "toml", ".xml": "xml", ".sql": "sql", ".java": "java", ".kt": "kotlin",
  ".swift": "swift", ".c": "c", ".cpp": "cpp", ".h": "c", ".cs": "csharp", ".vue": "vue", ".svelte": "svelte",
};

function missing() { return new AppError(404, "file_not_found", "Fant ikke filen eller mappen i arbeidsområdet."); }
function invalid() { return new AppError(400, "invalid_file_path", "Stien må være relativ til arbeidsområdet."); }

function pathParts(relative: string): string[] {
  if (!relative) return [];
  if (isAbsolute(relative) || win32.isAbsolute(relative) || relative.includes("\\") || relative.length > 4_096 ||
      /[\x00-\x1f]/.test(relative)) throw invalid();
  const parts = relative.split("/");
  if (parts.some(part => !part || part === "." || part === ".." || (process.platform === "win32" && part.includes(":")))) throw invalid();
  if (parts.some(part => excluded.has(part.toLowerCase()))) throw missing();
  return parts;
}

function inside(root: string, path: string) {
  return path === root || path.startsWith(root.endsWith(sep) ? root : root + sep);
}

async function resolvePath(root: string, relative: string) {
  const parts = pathParts(relative);
  let target = root;
  let info = await lstat(root).catch(() => { throw missing(); });
  for (const part of parts) {
    if (!info.isDirectory()) throw missing();
    target = join(target, part);
    info = await lstat(target).catch(() => { throw missing(); });
    if (info.isSymbolicLink()) throw missing();
  }
  if (!inside(root, await realpath(target).catch(() => { throw missing(); }))) throw missing();
  return { target, info };
}

async function readDirectory(root: string, path: string) {
  const { target, info } = await resolvePath(root, path);
  if (!info.isDirectory()) throw missing();
  const directory = await open(target, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    if (!(await directory.stat()).isDirectory()) throw missing();
    const fdPath = process.platform === "linux" ? `/proc/self/fd/${directory.fd}` : target;
    if (!inside(root, await realpath(fdPath))) throw missing();
    const entries = await readdir(fdPath, { withFileTypes: true });
    return entries.filter(entry => !excluded.has(entry.name.toLowerCase()) && (entry.isFile() || entry.isDirectory()))
      .sort((a, b) => Number(b.isDirectory()) - Number(a.isDirectory()) || a.name.localeCompare(b.name, "nb"));
  } finally {
    await directory.close();
  }
}

async function* walk(root: string, relative: string, depth: number, signal?: AbortSignal) {
  const queue = [{ relative, depth }];
  let visited = 0;
  let cursor = 0;
  while (cursor < queue.length && visited < maxVisited) {
    const current = queue[cursor++];
    const entries = await readDirectory(root, current.relative).catch(error => {
      if (cursor === 1) throw error;
      return [];
    });
    for (const entry of entries) {
      signal?.throwIfAborted();
      if (++visited > maxVisited) return;
      const path = current.relative ? `${current.relative}/${entry.name}` : entry.name;
      const resolved = await resolvePath(root, path).catch(() => undefined);
      if (!resolved) continue;
      const { info } = resolved;
      if (info.isDirectory()) {
        if (current.depth > 1) queue.push({ relative: path, depth: current.depth - 1 });
        yield { name: entry.name, relativePath: path, kind: "dir", size: info.size, mtime: info.mtimeMs } satisfies WorkspaceEntry;
      } else if (info.isFile() && !(info.size > 16 * 1024 * 1024 &&
          (binaryTypes.has(extname(path).toLowerCase()) || imageTypes.has(extname(path).toLowerCase())))) {
        yield { name: entry.name, relativePath: path, kind: "file", size: info.size, mtime: info.mtimeMs } satisfies WorkspaceEntry;
      }
    }
  }
}

export async function listWorkspaceFiles(cwd: string, path: string, depth: number): Promise<WorkspaceEntry[]> {
  const root = await realpath(cwd).catch(() => { throw missing(); });
  const entries = [];
  for await (const entry of walk(root, path, depth)) {
    entries.push(entry);
    if (entries.length >= 2_000) break;
  }
  return entries;
}

function score(path: string, query: string): number {
  if (path.includes(query)) return path.startsWith(query) ? 0 : 1;
  let offset = 0;
  let start = -1;
  for (const character of query) {
    const index = path.indexOf(character, offset);
    if (index < 0) return Infinity;
    if (start < 0) start = index;
    offset = index + 1;
  }
  return 2 + offset - start - query.length;
}

export async function searchWorkspaceFiles(cwd: string, query: string, signal?: AbortSignal): Promise<WorkspaceEntry[]> {
  const root = await realpath(cwd).catch(() => { throw missing(); });
  const needle = query.toLocaleLowerCase("nb");
  const output = await git(root, ["ls-files", "-co", "--exclude-standard", "-z", "--", "."], { signal }).catch(error => {
    if (/not a git repository/.test(error.stderr ?? "")) return undefined;
    throw error;
  });
  if (output !== undefined) {
    const paths = [...new Set(output.split("\0").filter(Boolean))].map(path => ({ path, value: score(path.toLowerCase(), needle) }))
      .filter(({ value }) => Number.isFinite(value))
      .sort((a, b) => a.value - b.value || a.path.length - b.path.length || a.path.localeCompare(b.path, "nb"));
    const result: WorkspaceEntry[] = [];
    for (let i = 0; i < paths.length && result.length < 100; i += 32) {
      signal?.throwIfAborted();
      const entries = await Promise.all(paths.slice(i, i + 32).map(async ({ path }) => {
        const resolved = await resolvePath(root, path).catch(() => undefined);
        if (!resolved?.info.isFile()) return;
        const { size, mtimeMs } = resolved.info;
        const extension = extname(path).toLowerCase();
        if (size > 16 * 1024 ** 2 && (binaryTypes.has(extension) || imageTypes.has(extension))) return;
        return { name: basename(path), relativePath: path, kind: "file", size, mtime: mtimeMs } satisfies WorkspaceEntry;
      }));
      for (const entry of entries) if (entry && result.length < 100) result.push(entry);
    }
    return result;
  }
  const matches = [];
  for await (const entry of walk(root, "", 18, signal)) {
    if (entry.kind !== "file") continue;
    const value = score(entry.relativePath.toLocaleLowerCase("nb"), needle);
    if (Number.isFinite(value)) matches.push({ entry, value });
    if (!needle && matches.length >= 100) break;
  }
  return matches.sort((a, b) => a.value - b.value || a.entry.relativePath.length - b.entry.relativePath.length ||
    a.entry.relativePath.localeCompare(b.entry.relativePath, "nb")).slice(0, 100).map(({ entry }) => entry);
}

export async function readWorkspaceFile(cwd: string, relativePath: string): Promise<WorkspaceFile> {
  const root = await realpath(cwd).catch(() => { throw missing(); });
  const { target, info } = await resolvePath(root, relativePath);
  if (!info.isFile()) throw missing();
  const file = await open(target, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK).catch(() => { throw missing(); });
  try {
    const opened = await file.stat();
    const actual = await realpath(process.platform === "linux" ? `/proc/self/fd/${file.fd}` : target).catch(() => { throw missing(); });
    if (!opened.isFile() || opened.ino !== info.ino || opened.dev !== info.dev || !inside(root, actual)) throw missing();
    const { size } = opened;
    const truncated = size > fileLimit;
    const base = { relativePath, size, truncated };
    const extension = extname(relativePath).toLowerCase();
    if (imageTypes.has(extension)) return { ...base, kind: "image" };
    if (binaryTypes.has(extension)) return { ...base, kind: "binary" };
    const bytes = Buffer.alloc(Math.min(size, fileLimit));
    let offset = 0;
    while (offset < bytes.length) {
      const { bytesRead } = await file.read(bytes, offset, bytes.length - offset, offset);
      if (!bytesRead) break;
      offset += bytesRead;
    }
    const content = bytes.subarray(0, offset);
    if (content.includes(0)) return { ...base, kind: "binary" };
    try {
      const text = new TextDecoder("utf-8", { fatal: true }).decode(content, { stream: truncated });
      const language = basename(relativePath).toLowerCase() === "dockerfile" ? "dockerfile" : languages[extension] ?? "plaintext";
      const lineCount = text ? text.split(/\r\n|\r|\n/).length : 0;
      return { ...base, kind: "text", text, language, lineCount };
    } catch {
      return { ...base, kind: "binary" };
    }
  } finally {
    await file.close();
  }
}
