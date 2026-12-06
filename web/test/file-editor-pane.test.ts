import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { after, test } from "node:test";
import type { WorkspaceFile } from "../../shared/protocol.ts";
import {
  applyIndent, countLines, detectLineEnding, isFileConflict, lineAtOffset, lineStartOffset, looksLikeFile, parseFileLineReference, tokenLines,
} from "../src/lib/file-editor.ts";
import { closeSsr, loadModule, render } from "./ssr-render.ts";

const source = (path: string) => readFileSync(new URL(path, import.meta.url), "utf8");
after(closeSsr);

test("parseFileLineReference understands chat, compiler and editor link formats", () => {
  const cases: [string, ReturnType<typeof parseFileLineReference>][] = [
    ["src/App.tsx:42", { path: "src/App.tsx", line: 42 }],
    ["src/App.tsx:42:7", { path: "src/App.tsx", line: 42, column: 7 }],
    ["src/App.tsx:10-20", { path: "src/App.tsx", line: 10, endLine: 20 }],
    ["src/App.tsx#L42", { path: "src/App.tsx", line: 42 }],
    ["src/App.tsx#L10-L20", { path: "src/App.tsx", line: 10, endLine: 20 }],
    ["src/App.tsx#L10C3-L12C1", { path: "src/App.tsx", line: 10, endLine: 12, column: 3 }],
    ["file:///abs/path.ts#L10-L20", { path: "/abs/path.ts", line: 10, endLine: 20 }],
    ["file:///home/me/My%20Project/a.ts#L5", { path: "/home/me/My Project/a.ts", line: 5 }],
    ["file:///C:/repo/a.ts#L3", { path: "C:/repo/a.ts", line: 3 }],
    ["file:///abs/path.ts", { path: "/abs/path.ts" }],
    ["src/server.ts(12,5)", { path: "src/server.ts", line: 12, column: 5 }],
    ["C:\\repo\\src\\a.ts:12", { path: "C:\\repo\\src\\a.ts", line: 12 }],
    ["`web/src/main.tsx:8`", { path: "web/src/main.tsx", line: 8 }],
    ["(see server/src/index.ts:110).", null],
    ["server/src/index.ts:110).", { path: "server/src/index.ts", line: 110 }],
    ["./README.md", { path: "./README.md" }],
    ["Makefile:3", { path: "Makefile", line: 3 }],
    ["package.json", { path: "package.json" }],
  ];
  for (const [input, expected] of cases) assert.deepEqual(parseFileLineReference(input), expected, input);
});

test("parseFileLineReference rejects URLs, hosts, versions and invalid lines", () => {
  for (const input of [
    "https://github.com/o/r/blob/main/a.ts#L3", "http://localhost:3000", "localhost:3000", "127.0.0.1:8080", "v1.2.3",
    "javascript:alert(1)", "mailto:a@b.c", "src/App.tsx:0", "src/App.tsx#L0", "file://remote-host/etc/passwd", "", "   ", "12:30",
    "word", "a".repeat(2000) + ".ts:1",
  ]) {
    assert.equal(parseFileLineReference(input), null, input);
  }
  assert.equal(parseFileLineReference("src/App.tsx:20-10")?.endLine, undefined, "a backwards range keeps only the start");
  assert.equal(looksLikeFile("src/lib"), true, "a directory-like path with letters");
  assert.equal(looksLikeFile("1.2.3"), false);
});

test("Tab inserts two spaces at the caret and indents or outdents whole selected lines", () => {
  assert.deepEqual(applyIndent("ab", 1, 1, false), { text: "a  b", selectionStart: 3, selectionEnd: 3 });
  assert.deepEqual(applyIndent("abc", 0, 2, false), { text: "  c", selectionStart: 2, selectionEnd: 2 }, "single-line selection is replaced");
  const block = applyIndent("one\ntwo\nthree", 1, 6, false);
  assert.equal(block.text, "  one\n  two\nthree");
  assert.deepEqual([block.selectionStart, block.selectionEnd], [3, 10]);
  const out = applyIndent("  one\n  two\nthree", 3, 10, true);
  assert.equal(out.text, "one\ntwo\nthree");
  assert.deepEqual([out.selectionStart, out.selectionEnd], [1, 6]);
  assert.equal(applyIndent("    x", 4, 4, true).text, "  x", "Shift+Tab at a caret outdents its line");
  assert.equal(applyIndent("x", 0, 0, true).text, "x");
  assert.equal(applyIndent("a\nb\n", 0, 2, false).text, "  a\nb\n", "a selection ending after a newline leaves the next line alone");
});

test("line helpers, conflicts and line endings", () => {
  const text = "first\nsecond\nthird";
  assert.equal(lineStartOffset(text, 1), 0);
  assert.equal(lineStartOffset(text, 2), 6);
  assert.equal(lineStartOffset(text, 99), 13);
  assert.equal(lineAtOffset(text, 7), 2);
  assert.equal(countLines(text), 3);
  assert.equal(countLines(""), 1);
  assert.equal(isFileConflict({ status: 409, code: "file_conflict" }), true);
  assert.equal(isFileConflict({ status: 409, code: "gh_failed" }), false);
  assert.equal(isFileConflict(new Error("x")), false);
  assert.equal(detectLineEnding("a\r\nb\r\n"), "\r\n");
  assert.equal(detectLineEnding("a\nb\r\n"), "\n");
  assert.deepEqual(tokenLines([{ text: "a\nb", kind: "keyword" }, { text: "c" }]), [[{ text: "a", kind: "keyword" }], [{ text: "b", kind: "keyword" }, { text: "c" }]]);
});

const file = (overrides: Partial<WorkspaceFile> = {}): WorkspaceFile => ({
  relativePath: "src/app.ts", kind: "text", size: 42, mtimeMs: 1_700_000_000_000, truncated: false,
  text: "const a = 1;\nexport function b() {\n  return a;\n}\n", language: "typescript", lineCount: 5, ...overrides,
});
const handlers = { onSave: async () => ({ path: "src/app.ts", size: 1, mtimeMs: 1 }), onReload: () => {} };

test("preview mode shows highlighted, numbered lines and marks the linked line", async () => {
  const { FileEditorPane } = await loadModule<typeof import("../src/components/surfaces/FileEditorPane.tsx")>(
    "/src/components/surfaces/FileEditorPane.tsx");
  const html = render(FileEditorPane, { file: file(), highlightLine: 2, ...handlers });
  assert.match(html, /data-shortcut-scope=""/);
  assert.match(html, /role="radio" aria-checked="true"[^>]*>.*Forhåndsvisning/s);
  assert.match(html, /Rediger/);
  assert.match(html, /data-line="2" data-highlight=""/);
  assert.doesNotMatch(html, /data-line="1" data-highlight/);
  assert.match(html, /class="tok-keyword">const</);
  assert.match(html, /aria-label="Linje 3"/);
  assert.match(html, /Lagre/);
  assert.match(html, /Tilbakestill/);
  assert.doesNotMatch(html, /Ulagrede endringer/, "a fresh file is clean");
});

test("edit mode renders a monospace editor with a synced line gutter", async () => {
  const { FileEditorPane } = await loadModule<typeof import("../src/components/surfaces/FileEditorPane.tsx")>(
    "/src/components/surfaces/FileEditorPane.tsx");
  const html = render(FileEditorPane, { file: file({ text: "a\r\nb\r\nc" }), initialMode: "edit", ...handlers });
  assert.match(html, /<pre class="t3-fe-gutter" aria-hidden="true">1\n2\n3<\/pre>/);
  assert.match(html, /<textarea[^>]*class="t3-fe-textarea"[^>]*wrap="off"[^>]*spellCheck="false"/);
  assert.match(html, />a\nb\nc<\/textarea>/, "CRLF is edited as LF");
  assert.match(html, /aria-label="Rediger src\/app\.ts"/);
});

test("binary, truncated and read-only files stay in preview", async () => {
  const { FileEditorPane } = await loadModule<typeof import("../src/components/surfaces/FileEditorPane.tsx")>(
    "/src/components/surfaces/FileEditorPane.tsx");
  const binary = render(FileEditorPane, { file: file({ kind: "binary", text: undefined }), initialMode: "edit", ...handlers });
  assert.match(binary, /Binærfiler og bilder kan ikke redigeres her/);
  assert.match(binary, /role="radio" aria-checked="false" disabled=""[^>]*>.*Rediger/s);
  assert.doesNotMatch(binary, /<textarea/);
  const truncated = render(FileEditorPane, { file: file({ truncated: true }), initialMode: "edit", ...handlers });
  assert.doesNotMatch(truncated, /<textarea/);
  assert.match(truncated, /for stor til å redigeres/);
  const readOnly = render(FileEditorPane, { file: file(), initialMode: "edit", readOnly: true, ...handlers });
  assert.doesNotMatch(readOnly, /<textarea/);
  assert.doesNotMatch(readOnly, />Lagre</);
});

test("saves are guarded by mtime and size, with a reload-or-overwrite banner on 409", () => {
  const pane = source("../src/components/surfaces/FileEditorPane.tsx");
  assert.match(pane, /expectedMtimeMs: version\.mtimeMs, expectedSize: version\.size/);
  assert.match(pane, /if \(isFileConflict\(failure\)\) setConflict\(true\)/);
  assert.match(pane, /Filen ble endret på disk etter at du åpnet den\./);
  assert.match(pane, /Last inn på nytt/);
  assert.match(pane, /Overskriv likevel/);
  assert.match(pane, /void save\(true\)/, "overwrite skips the concurrency check deliberately");
  assert.match(pane, /\(event\.metaKey \|\| event\.ctrlKey\) && !event\.altKey && !event\.shiftKey && event\.key\.toLowerCase\(\) === "s"/, "Mod+S saves");
  assert.match(pane, /document\.execCommand\?\.\("insertText"/, "Tab keeps the browser undo stack");
  assert.match(pane, /role="img" aria-label="Ulagrede endringer"/);
  // An explicit reload must discard edits: the flag is read before the deferred state updater runs.
  assert.match(pane, /const discard = discardOnLoad\.current;[\s\S]*setDraft\(\(current\) => discard \|\| current === previous \? loadedText : current\)/);
});
