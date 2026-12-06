import assert from "node:assert/strict";
import test from "node:test";
import { parsePatch, splitRows } from "../src/lib/diff.ts";

test("combined diffs of conflicted files become their own unmerged file", () => {
  const patch = [
    "diff --git a/src/ok.ts b/src/ok.ts",
    "index 1111111..2222222 100644",
    "--- a/src/ok.ts",
    "+++ b/src/ok.ts",
    "@@ -1,2 +1,2 @@",
    " keep",
    "-old",
    "+new",
    "diff --cc src/conflict.ts",
    "index 3333333,4444444..0000000",
    "--- a/src/conflict.ts",
    "+++ b/src/conflict.ts",
    "@@@ -1,3 -1,3 +1,7 @@@",
    "  shared",
    "++<<<<<<< HEAD",
    " +ours",
    "++=======",
    "+ theirs",
    "++>>>>>>> feature",
    "- dropped",
    "  tail",
  ].join("\n");
  const files = parsePatch(patch);
  assert.deepEqual(files.map((file) => file.path), ["src/ok.ts", "src/conflict.ts"]);
  const [ok, conflict] = files;
  assert.equal(ok.unmerged, undefined);
  assert.equal(ok.rows.length, 4, "conflicted hunks are never appended to the previous file");
  assert.equal(conflict.unmerged, true);
  assert.equal(conflict.rows[0].kind, "hunk");
  const body = conflict.rows.slice(1);
  assert.deepEqual(body.map((row) => row.kind), ["context", "addition", "addition", "addition", "addition", "addition", "deletion", "context"]);
  assert.deepEqual(body.map((row) => row.text), ["shared", "<<<<<<< HEAD", "ours", "=======", "theirs", ">>>>>>> feature", "dropped", "tail"]);
  // Result line numbers run 1..7 across every line that survives in the merge result.
  assert.deepEqual(body.filter((row) => row.next !== undefined).map((row) => row.next), [1, 2, 3, 4, 5, 6, 7]);
  assert.equal(conflict.additions, 5);
  assert.equal(conflict.deletions, 1);
});

test("diff --combined and `* Unmerged path` headers start new files and merge with a following diff --cc", () => {
  const files = parsePatch([
    "* Unmerged path a.txt",
    "diff --cc a.txt",
    "@@@ -1,1 -1,1 +1,1 @@@",
    "- x",
    " -y",
    "++z",
    "diff --combined \"b c.txt\"",
    "@@@ -2 -2 +2 @@@",
    "  same",
  ].join("\n"));
  assert.deepEqual(files.map((file) => [file.path, file.unmerged]), [["a.txt", true], ["b c.txt", true]]);
  assert.equal(files[0].rows.filter((row) => row.kind === "note").length, 0);
  // «- x» was in the first parent, « -y» only in the second, «++z» in neither.
  assert.deepEqual(files[0].rows.slice(1).map((row) => [row.kind, row.old, row.next]), [["deletion", 1, undefined], ["deletion", undefined, undefined], ["addition", undefined, 1]]);
  assert.equal(files[1].rows[1].old, 2);
  assert.equal(files[1].rows[1].next, 2);
  const staged = parsePatch("* Unmerged path conflicted.ts\n");
  assert.equal(staged.length, 1);
  assert.equal(staged[0].unmerged, true);
  assert.equal(staged[0].rows[0].kind, "note");
});

test("a missing final newline between - and + lines keeps the side-by-side pair aligned", () => {
  const [file] = parsePatch([
    "diff --git a/end.txt b/end.txt",
    "--- a/end.txt",
    "+++ b/end.txt",
    "@@ -1,2 +1,2 @@",
    " first",
    "-last",
    "\\ No newline at end of file",
    "+last!",
    "\\ No newline at end of file",
  ].join("\n"));
  assert.deepEqual(file.rows.map((row) => row.kind), ["hunk", "context", "deletion", "note", "addition", "note"]);
  const pairs = splitRows(file.rows);
  assert.equal(pairs.length, 5);
  assert.equal(pairs[2].left?.text, "last");
  assert.equal(pairs[2].right?.text, "last!", "the - and + lines stay on the same row");
  assert.equal(pairs[3].hunk?.kind, "note");
  assert.equal(pairs[4].hunk?.kind, "note");
  // A note after an unpaired deletion run is kept and does not swallow the next context row.
  const lone = splitRows([
    { kind: "deletion", text: "gone", old: 3 }, { kind: "note", text: "Ingen linjeskift på slutten av filen" }, { kind: "context", text: "c", old: 4, next: 3 },
  ]);
  assert.deepEqual(lone.map((pair) => pair.hunk ? "note" : pair.left?.kind === "context" ? "context" : "pair"), ["pair", "note", "context"]);
});
