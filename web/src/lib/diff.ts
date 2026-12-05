/**
 * Unified-diff parsing for the diff surface: one entry per file with status, stats and numbered rows,
 * plus side-by-side pairing. Handles renames, binary files, quoted paths, CRLF and missing newlines.
 */

export type FileStatus = "modified" | "added" | "deleted" | "renamed" | "binary";
export type RowKind = "context" | "addition" | "deletion" | "hunk" | "note";

export interface DiffRow {
  kind: RowKind;
  text: string;
  old?: number;
  next?: number;
}

export interface DiffFile {
  path: string;
  oldPath?: string;
  status: FileStatus;
  additions: number;
  deletions: number;
  rows: DiffRow[];
}

export interface SplitRow {
  hunk?: DiffRow;
  left?: DiffRow;
  right?: DiffRow;
}

function unquote(value: string): string {
  const path = value.replace(/\r$/, "").replace(/\t$/, "");
  if (!path.startsWith('"') || !path.endsWith('"')) return path;
  const escapes: Record<string, string> = { t: "\t", n: "\n", r: "\r", b: "\b", a: "\x07", f: "\f", v: "\v" };
  return path.slice(1, -1).replace(/(?:\\[0-7]{3})+|\\(.)/g, (match, escaped: string | undefined) => {
    if (escaped !== undefined) return escapes[escaped] ?? escaped;
    const bytes = match.slice(1).split("\\").map((octal) => Number.parseInt(octal, 8));
    return new TextDecoder().decode(Uint8Array.from(bytes));
  });
}

function stripPrefix(path: string) {
  return path === "/dev/null" ? null : path.replace(/^[ab]\//, "");
}

function headerPaths(line: string): [string, string] | null {
  const quoted = /^diff --git ("(?:[^"\\]|\\.)*"|\S+) ("(?:[^"\\]|\\.)*"|\S+)$/.exec(line);
  if (quoted) return [stripPrefix(unquote(quoted[1])) ?? "", stripPrefix(unquote(quoted[2])) ?? ""];
  // Unquoted paths with spaces: «a/x y b/x y» splits where both halves name the same file.
  const rest = line.slice("diff --git ".length);
  const middle = rest.indexOf(" b/");
  if (rest.startsWith("a/") && middle > 0) return [rest.slice(2, middle), rest.slice(middle + 3)];
  return null;
}

/** Splits a multi-file patch into files. Text before the first `diff --git` is treated as one file when it has hunks. */
export function parsePatch(patch: string): DiffFile[] {
  if (!patch.trim()) return [];
  const lines = patch.replace(/\r\n/g, "\n").replace(/\n$/, "").split("\n");
  const files: DiffFile[] = [];
  let file: DiffFile | null = null;
  let oldLine = 0;
  let newLine = 0;
  let inHunk = false;
  const start = (path = "", oldPath?: string) => {
    file = { path, ...(oldPath && oldPath !== path && { oldPath }), status: "modified", additions: 0, deletions: 0, rows: [] };
    files.push(file);
    inHunk = false;
  };
  for (const line of lines) {
    if (line.startsWith("diff --git ")) {
      const paths = headerPaths(line);
      start(paths?.[1] ?? "", paths?.[0]);
      continue;
    }
    if (!file) start();
    const current = file!;
    if (!inHunk) {
      if (line.startsWith("new file mode")) { current.status = "added"; continue; }
      if (line.startsWith("deleted file mode")) { current.status = "deleted"; continue; }
      if (line.startsWith("rename from ")) { current.oldPath = unquote(line.slice(12)); current.status = "renamed"; continue; }
      if (line.startsWith("rename to ")) { current.path = unquote(line.slice(10)); current.status = "renamed"; continue; }
      if (line.startsWith("Binary files ") || line === "GIT binary patch") {
        current.status = "binary";
        current.rows.push({ kind: "note", text: "Binærfil – kan ikke vises som tekst." });
        continue;
      }
      if (line.startsWith("--- ")) {
        const path = stripPrefix(unquote(line.slice(4)));
        if (path === null) current.status = "added";
        else if (!current.path) current.path = path;
        continue;
      }
      if (line.startsWith("+++ ")) {
        const path = stripPrefix(unquote(line.slice(4)));
        if (path === null) current.status = "deleted";
        else current.path = path;
        continue;
      }
    }
    const hunk = /^@@+ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@+(.*)$/.exec(line);
    if (hunk) {
      inHunk = true;
      oldLine = Number(hunk[1]);
      newLine = Number(hunk[2]);
      current.rows.push({ kind: "hunk", text: line });
      continue;
    }
    if (!inHunk) continue;
    if (line.startsWith("\\")) { current.rows.push({ kind: "note", text: "Ingen linjeskift på slutten av filen" }); continue; }
    if (line.startsWith("+")) { current.additions++; current.rows.push({ kind: "addition", text: line.slice(1), next: newLine++ }); continue; }
    if (line.startsWith("-")) { current.deletions++; current.rows.push({ kind: "deletion", text: line.slice(1), old: oldLine++ }); continue; }
    current.rows.push({ kind: "context", text: line.slice(1), old: oldLine++, next: newLine++ });
  }
  return files.filter((entry) => entry.path || entry.rows.length);
}

/** Pairs consecutive deletion/addition runs within a hunk side by side and pads the shorter side. */
export function splitRows(rows: readonly DiffRow[]): SplitRow[] {
  const result: SplitRow[] = [];
  for (let index = 0; index < rows.length;) {
    const row = rows[index];
    if (row.kind === "hunk" || row.kind === "note") { result.push({ hunk: row }); index++; continue; }
    if (row.kind === "context") { result.push({ left: row, right: row }); index++; continue; }
    const removed: DiffRow[] = [];
    const added: DiffRow[] = [];
    while (rows[index]?.kind === "deletion") removed.push(rows[index++]);
    while (rows[index]?.kind === "addition") added.push(rows[index++]);
    for (let line = 0; line < Math.max(removed.length, added.length); line++) result.push({ left: removed[line], right: added[line] });
  }
  return result;
}

/** A synthetic all-additions file for untracked files, which `git diff` does not include. */
export function untrackedFile(path: string, text: string): DiffFile {
  const lines = text.replace(/\r\n/g, "\n").replace(/\n$/, "").split("\n");
  return {
    path, status: "added", additions: lines.length, deletions: 0,
    rows: [{ kind: "hunk", text: `@@ -0,0 +1,${lines.length} @@` }, ...lines.map((text, index) => ({ kind: "addition" as const, text, next: index + 1 }))],
  };
}

export function totals(files: readonly Pick<DiffFile, "additions" | "deletions">[]) {
  return files.reduce((sum, file) => ({ additions: sum.additions + file.additions, deletions: sum.deletions + file.deletions }), { additions: 0, deletions: 0 });
}

export function isTestPath(path: string) {
  return /(?:^|\/)(?:__tests__|tests?|specs?)(?:\/|$)|\.(?:test|spec)\.[^/]+$|(?:^|\/)test_[^/]+\.py$|_test\.(?:go|py)$/.test(path);
}

export const STATUS_LABELS: Record<FileStatus, string> = {
  modified: "Endret", added: "Ny", deleted: "Slettet", renamed: "Omdøpt", binary: "Binær",
};
