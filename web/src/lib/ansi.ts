/**
 * A small ANSI renderer for terminal output: SGR colours and text styles become plain data that React
 * renders as text in spans (never HTML), cursor and OSC sequences are dropped, and carriage returns
 * overwrite the current line the way progress bars expect.
 */

export interface AnsiStyle {
  fg?: string;
  bg?: string;
  bold?: boolean;
  dim?: boolean;
  italic?: boolean;
  underline?: boolean;
  inverse?: boolean;
}

export interface AnsiSegment { text: string; style: AnsiStyle }

// CSI, OSC, charset designation (`ESC ( B` from `tput sgr0`), keypad/cursor-save escapes, other two-byte
// escapes and stray C0 controls. Only CSI `m` (SGR) is interpreted; everything else is dropped.
const sequence = /\x1b\[([0-?]*)([ -/]*)([@-~])|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|\x1b[()*+\-./][ -/]*[0-~]|\x1b[78=>]|\x1b[@-Z\\-_]|[\x00-\x08\x0b\x0c\x0e-\x1a\x1c-\x1f\x7f]/g;

/** The 16 basic colours as CSS variables, so the palette follows the light or dark theme. */
export function basicColor(index: number) {
  return `var(--ansi-${index})`;
}

export function xtermColor(index: number): string {
  if (index < 16) return basicColor(index);
  if (index < 232) {
    const value = index - 16;
    const level = (step: number) => step === 0 ? 0 : 55 + step * 40;
    return `rgb(${level(Math.floor(value / 36))} ${level(Math.floor(value / 6) % 6)} ${level(value % 6)})`;
  }
  const gray = 8 + (index - 232) * 10;
  return `rgb(${gray} ${gray} ${gray})`;
}

function applySgr(style: AnsiStyle, params: number[]): AnsiStyle {
  const next = { ...style };
  for (let index = 0; index < params.length; index++) {
    const code = params[index];
    if (code === 0) { for (const key of Object.keys(next)) delete next[key as keyof AnsiStyle]; }
    else if (code === 1) next.bold = true;
    else if (code === 2) next.dim = true;
    else if (code === 3) next.italic = true;
    else if (code === 4) next.underline = true;
    else if (code === 7) next.inverse = true;
    else if (code === 22) { delete next.bold; delete next.dim; }
    else if (code === 23) delete next.italic;
    else if (code === 24) delete next.underline;
    else if (code === 27) delete next.inverse;
    else if (code >= 30 && code <= 37) next.fg = basicColor(code - 30);
    else if (code >= 90 && code <= 97) next.fg = basicColor(code - 90 + 8);
    else if (code === 39) delete next.fg;
    else if (code >= 40 && code <= 47) next.bg = basicColor(code - 40);
    else if (code >= 100 && code <= 107) next.bg = basicColor(code - 100 + 8);
    else if (code === 49) delete next.bg;
    else if (code === 38 || code === 48) {
      const key = code === 38 ? "fg" : "bg";
      if (params[index + 1] === 5 && params[index + 2] !== undefined) {
        next[key] = xtermColor(Math.min(255, Math.max(0, params[index + 2])));
        index += 2;
      } else if (params[index + 1] === 2 && params.length >= index + 5) {
        const [r, g, b] = params.slice(index + 2, index + 5).map((value) => Math.min(255, Math.max(0, value)));
        next[key] = `rgb(${r} ${g} ${b})`;
        index += 4;
      }
    }
  }
  return next;
}

/** Parses `input` starting from `initial` style; returns the lines and the SGR style in effect at the end. */
export function parseAnsiFrom(input: string, initial: AnsiStyle = {}): { lines: AnsiSegment[][]; style: AnsiStyle } {
  const lines: AnsiSegment[][] = [[]];
  let style: AnsiStyle = initial;
  const push = (text: string) => {
    const parts = text.replace(/\r\n/g, "\n").split("\n");
    parts.forEach((part, index) => {
      if (index > 0) lines.push([]);
      // A bare carriage return starts the line over, so the last redraw wins.
      const redraws = part.split("\r");
      if (redraws.length > 1) lines[lines.length - 1] = [];
      const visible = redraws.at(-1) ?? "";
      if (visible) lines[lines.length - 1].push({ text: visible, style });
    });
  };
  let last = 0;
  for (const match of input.matchAll(sequence)) {
    if (match.index > last) push(input.slice(last, match.index));
    last = match.index + match[0].length;
    if (match[3] === "m" && !match[2]) {
      const params = match[1] === "" ? [0] : match[1].split(/[;:]/).map((value) => Number.parseInt(value || "0", 10)).filter(Number.isFinite);
      style = applySgr(style, params);
    }
  }
  if (last < input.length) push(input.slice(last));
  return { lines, style };
}

/** Parses terminal output into lines of styled segments. Only SGR is interpreted; other control codes are removed. */
export function parseAnsi(input: string): AnsiSegment[][] {
  return parseAnsiFrom(input).lines;
}

/**
 * Incremental ANSI parser state for a live terminal. Complete lines are parsed once and kept (as stable
 * objects, so a memoized renderer can skip them); only the trailing, unterminated line is re-parsed when
 * more output arrives. `style` is the SGR style in effect where `partial` starts.
 */
export interface AnsiStream {
  lines: readonly AnsiSegment[][];
  /** Complete lines dropped from the front by the line cap (keeps line keys stable). */
  dropped: number;
  partial: string;
  style: AnsiStyle;
}

export const ANSI_STREAM_MAX_LINES = 5000;
const PARTIAL_LIMIT = 200_000;

export const emptyAnsiStream: AnsiStream = { lines: [], dropped: 0, partial: "", style: {} };

/** Appends output to a stream. Equivalent to `parseAnsi` over all output, but only touches the new text. */
export function appendAnsi(stream: AnsiStream, data: string, maxLines = ANSI_STREAM_MAX_LINES): AnsiStream {
  if (!data) return stream;
  const text = stream.partial + data;
  const newline = text.lastIndexOf("\n");
  let { lines, dropped, style } = stream;
  let partial = text;
  if (newline >= 0) {
    // Parse through the newline so a `\r\n` pair is never split; the final (empty) line is the new partial.
    const parsed = parseAnsiFrom(text.slice(0, newline + 1), style);
    const complete = parsed.lines.slice(0, -1);
    lines = lines.concat(complete);
    style = parsed.style;
    partial = text.slice(newline + 1);
    if (lines.length > maxLines) {
      dropped += lines.length - maxLines;
      lines = lines.slice(-maxLines);
    }
  }
  // Progress bars redraw with `\r` and never end the line: fold everything before the last redraw into the
  // starting style. A trailing `\r` is kept, because it may be the first half of a `\r\n` pair.
  const redraw = partial.slice(0, -1).lastIndexOf("\r");
  if (redraw >= 0) {
    style = parseAnsiFrom(partial.slice(0, redraw + 1), style).style;
    partial = partial.slice(redraw + 1);
  }
  if (partial.length > PARTIAL_LIMIT) partial = partial.slice(-PARTIAL_LIMIT);
  return { lines, dropped, partial, style };
}

/** All lines to render: the complete lines followed by the current, unterminated line. */
export function ansiStreamLines(stream: AnsiStream): AnsiSegment[][] {
  return [...stream.lines, parseAnsiFrom(stream.partial, stream.style).lines[0] ?? []];
}

/** Raw output kept to recognise where the user cleared the terminal when the server replays its buffer. */
export const CLEAR_MARKER_LENGTH = 512;

/** The new tail of raw output after `data` arrived (`replay` replaces it, since the server resends its buffer). */
export function nextOutputTail(tail: string, data: string, replay = false) {
  return (replay ? data : tail + data).slice(-CLEAR_MARKER_LENGTH);
}

/**
 * Drops the part of a replayed buffer the user already cleared («Tøm utdata»). `marker` is the raw output
 * tail at the moment of clearing; when it is no longer in the replay, everything replayed is newer.
 */
export function afterClearMarker(replay: string, marker: string | undefined) {
  if (!marker) return replay;
  const at = replay.lastIndexOf(marker);
  return at < 0 ? replay : replay.slice(at + marker.length);
}

/** Plain text without escape sequences, for copying or searching terminal output. */
export function stripAnsi(input: string) {
  return parseAnsi(input).map((line) => line.map((segment) => segment.text).join("")).join("\n");
}
