/**
 * Unified-diff parsing for the diff surface: one entry per file with status, stats and numbered rows,
 * plus side-by-side pairing. Handles renames, binary files, quoted paths, CRLF, missing newlines and combined
 * (`diff --cc`) diffs of unmerged paths, which become their own file flagged `unmerged`.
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
  /** A conflicted path from a combined diff (`diff --cc`/`diff --combined`) or `* Unmerged path`. */
  unmerged?: boolean;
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

function combinedPath(line: string): string {
  const rest = line.replace(/^diff --(?:cc|combined) /, "");
  return stripPrefix(unquote(rest)) ?? rest;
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
  /** Number of parent columns in the current hunk: 1 for ordinary diffs, 2+ for combined diffs. */
  let parents = 1;
  const start = (path = "", oldPath?: string, unmerged = false) => {
    file = { path, ...(oldPath && oldPath !== path && { oldPath }), status: "modified", ...(unmerged && { unmerged: true }), additions: 0, deletions: 0, rows: [] };
    files.push(file);
    inHunk = false;
    parents = 1;
  };
  for (const line of lines) {
    if (line.startsWith("diff --git ")) {
      const paths = headerPaths(line);
      start(paths?.[1] ?? "", paths?.[0]);
      continue;
    }
    // Combined diffs of conflicted files start a new file; their hunks must never be appended to the previous one.
    if (line.startsWith("diff --cc ") || line.startsWith("diff --combined ")) {
      const path = combinedPath(line);
      const previous = files.at(-1);
      // `* Unmerged path x` followed by `diff --cc x` describes the same file once.
      if (previous?.unmerged && previous.path === path && previous.rows.every((row) => row.kind === "note")) {
        previous.rows = [];
        file = previous;
        inHunk = false;
        parents = 1;
      } else start(path, undefined, true);
      continue;
    }
    if (line.startsWith("* Unmerged path ")) {
      start(unquote(line.slice("* Unmerged path ".length)), undefined, true);
      file!.rows.push({ kind: "note", text: "Uløst konflikt – filen har ikke en vanlig diff." });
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
    const hunk = /^(@@+) ((?:-\d+(?:,\d+)? )+)\+(\d+)(?:,\d+)? @@+(.*)$/.exec(line);
    if (hunk) {
      inHunk = true;
      parents = hunk[1].length - 1;
      if (parents > 1) current.unmerged = true;
      oldLine = Number(/-(\d+)/.exec(hunk[2])![1]);
      newLine = Number(hunk[3]);
      current.rows.push({ kind: "hunk", text: line });
      continue;
    }
    if (!inHunk) continue;
    if (line.startsWith("\\")) { current.rows.push({ kind: "note", text: "Ingen linjeskift på slutten av filen" }); continue; }
    if (parents > 1) {
      // Combined diff: one marker column per parent. The line is in the result unless a column says «-». A removed
      // line was in the parents whose column says «-»; a kept line is in the parents whose column is blank.
      const markers = line.slice(0, parents);
      const text = line.slice(parents);
      const removed = markers.includes("-");
      const added = !removed && markers.includes("+");
      const row: DiffRow = { kind: removed ? "deletion" : added ? "addition" : "context", text };
      if (removed ? markers[0] === "-" : markers[0] === " ") row.old = oldLine++;
      if (!removed) row.next = newLine++;
      if (removed) current.deletions++;
      if (added) current.additions++;
      current.rows.push(row);
      continue;
    }
    if (line.startsWith("+")) { current.additions++; current.rows.push({ kind: "addition", text: line.slice(1), next: newLine++ }); continue; }
    if (line.startsWith("-")) { current.deletions++; current.rows.push({ kind: "deletion", text: line.slice(1), old: oldLine++ }); continue; }
    current.rows.push({ kind: "context", text: line.slice(1), old: oldLine++, next: newLine++ });
  }
  return files.filter((entry) => entry.path || entry.rows.length);
}

/**
 * Pairs consecutive deletion/addition runs within a hunk side by side and pads the shorter side. A «No newline at
 * end of file» note inside a run (between the `-` and `+` lines) is moved after the run so it cannot split the pair.
 */
export function splitRows(rows: readonly DiffRow[]): SplitRow[] {
  const result: SplitRow[] = [];
  for (let index = 0; index < rows.length;) {
    const row = rows[index];
    if (row.kind === "hunk" || row.kind === "note") { result.push({ hunk: row }); index++; continue; }
    if (row.kind === "context") { result.push({ left: row, right: row }); index++; continue; }
    const removed: DiffRow[] = [];
    const added: DiffRow[] = [];
    const notes: DiffRow[] = [];
    const take = (kind: "deletion" | "addition", into: DiffRow[]) => {
      for (;;) {
        const next = rows[index];
        if (next?.kind === kind) { into.push(next); index++; }
        else if (next?.kind === "note" && into.length) { notes.push(next); index++; }
        else return;
      }
    };
    take("deletion", removed);
    take("addition", added);
    for (let line = 0; line < Math.max(removed.length, added.length); line++) result.push({ left: removed[line], right: added[line] });
    for (const note of notes) result.push({ hunk: note });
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
