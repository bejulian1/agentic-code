import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import {
  afterClearMarker, ansiStreamLines, appendAnsi, CLEAR_MARKER_LENGTH, emptyAnsiStream, nextOutputTail, parseAnsi, stripAnsi,
} from "../src/lib/ansi.ts";

const source = (path: string) => readFileSync(new URL(path, import.meta.url), "utf8");

test("charset designation and keypad escapes never leak as literal text", () => {
  // `tput sgr0` on xterm emits ESC ( B followed by ESC [ m.
  assert.equal(stripAnsi("\u001b[31mfeil\u001b(B\u001b[m ok"), "feil ok");
  assert.equal(stripAnsi("a\u001b)0b\u001b=c\u001b>d\u001b7e\u001b8"), "abcde");
  const [line] = parseAnsi("\u001b[1;32mok\u001b(B\u001b[m slutt");
  assert.deepEqual(line.map((segment) => segment.text), ["ok", " slutt"]);
  assert.equal(line[0].style.bold, true);
  assert.deepEqual(line[1].style, {});
});

test("incremental ANSI parsing matches parsing the whole buffer, whatever the chunking", () => {
  const output = "\u001b[1;31mFeil\u001b[0m ok\r\n\u001b[38;5;46mgrønn\u001b[39m tekst\nprogress 10%\rprogress \u001b[33m55%\rprogress 100%\u001b[2K\n"
    + "\u001b[4mstrek\nfortsatt understreket\u001b[24m\r\n\u001b(B\u001b[mslutt uten linjeskift\r";
  const expected = parseAnsi(output);
  for (const size of [1, 2, 3, 5, 7, 16, output.length]) {
    let stream = emptyAnsiStream;
    for (let at = 0; at < output.length; at += size) stream = appendAnsi(stream, output.slice(at, at + size));
    assert.deepEqual(ansiStreamLines(stream), expected, `chunk size ${size}`);
  }
});

test("incremental stream keeps complete lines stable and caps them", () => {
  let stream = appendAnsi(emptyAnsiStream, "a\nb\npart");
  const first = stream.lines[0];
  stream = appendAnsi(stream, "ial\nc\n");
  assert.equal(stream.lines[0], first, "complete lines keep their identity so memoized rows skip");
  assert.deepEqual(stream.lines.map((line) => line.map((segment) => segment.text).join("")), ["a", "b", "partial", "c"]);
  const capped = appendAnsi(stream, "d\ne\n", 3);
  assert.equal(capped.lines.length, 3);
  assert.equal(capped.dropped, 3);
  assert.deepEqual(capped.lines.map((line) => line[0]?.text), ["c", "d", "e"]);
  // A progress bar without newlines folds old redraws away instead of growing the partial line.
  const progress = appendAnsi(emptyAnsiStream, Array.from({ length: 500 }, (_, index) => `\r${index}%`).join(""));
  assert.equal(progress.partial, "499%");
});

test("clearing output survives a server replay of the buffer", () => {
  let tail = nextOutputTail("", "første linje\n");
  tail = nextOutputTail(tail, "andre linje\n");
  const marker = tail;
  // The user clears; more output arrives, then the stream reconnects and the server replays its buffer.
  const replay = "første linje\nandre linje\nny linje\n";
  assert.equal(afterClearMarker(replay, marker), "ny linje\n");
  assert.equal(afterClearMarker(replay, undefined), replay);
  assert.equal(afterClearMarker(replay, ""), replay);
  // Cleared output that already scrolled out of the replay window means everything replayed is newer.
  assert.equal(afterClearMarker("helt ny\n", marker), "helt ny\n");
  assert.equal(nextOutputTail("x".repeat(CLEAR_MARKER_LENGTH), "yz").length, CLEAR_MARKER_LENGTH);
  assert.equal(nextOutputTail("gammel", "replay", true), "replay");
});

test("terminal, details card and review tabs isolate shortcuts and stale responses", () => {
  const terminal = source("../src/components/surfaces/TerminalSurface.tsx");
  assert.match(terminal, /className="t3-terminal-surface"[^>]*data-shortcut-scope=""/);
  assert.match(terminal, /scopeRef\.current !== requested/);
  assert.doesNotMatch(terminal, /parseAnsi\(text\), \[text\]\);\n[^]*AnsiOutput text=\{text\}/);
  const card = source("../src/components/ThreadDetailsCard.tsx");
  assert.match(card, /className="t3-details-card"[^>]*data-shortcut-scope=""/);
  assert.doesNotMatch(card, /t3-details-card"[^>]*data-overflow/);
  assert.match(card, /setPollError\(""\)/);
  const reviews = source("../src/components/ReviewsView.tsx");
  assert.doesNotMatch(reviews, /aria-pressed/);
  assert.match(reviews, /result\?\.key === key/);
  const files = source("../src/components/surfaces/FilesSurface.tsx");
  assert.match(files, /started === generation\.current/);
});
