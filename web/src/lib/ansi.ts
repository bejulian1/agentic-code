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

const sequence = /\x1b\[([0-?]*)([ -/]*)([@-~])|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|\x1b[@-Z\\-_]|[\x00-\x08\x0b\x0c\x0e-\x1a\x1c-\x1f\x7f]/g;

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

/** Parses terminal output into lines of styled segments. Only SGR is interpreted; other control codes are removed. */
export function parseAnsi(input: string): AnsiSegment[][] {
  const lines: AnsiSegment[][] = [[]];
  let style: AnsiStyle = {};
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
  return lines;
}

/** Plain text without escape sequences, for copying or searching terminal output. */
export function stripAnsi(input: string) {
  return parseAnsi(input).map((line) => line.map((segment) => segment.text).join("")).join("\n");
}
