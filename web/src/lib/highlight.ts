/**
 * A small, dependency-free syntax highlighter for code blocks in assistant messages.
 * It returns plain tokens (text + class); the UI renders them as React text nodes, so
 * highlighted code never passes through innerHTML.
 */

export type TokenKind =
  | "keyword" | "string" | "number" | "comment" | "function" | "type" | "property"
  | "tag" | "attr" | "variable" | "punct" | "inserted" | "deleted" | "meta" | "heading";

export interface Token { text: string; kind?: TokenKind }

type Rule = [pattern: RegExp, kind: TokenKind | ((match: string, source: string, end: number) => TokenKind | undefined)];

interface Language { label: string; rules: Rule[] }

/** Above this size, code is shown without colours to keep streaming smooth. */
export const HIGHLIGHT_LIMIT = 60_000;

const words = (list: string) => new Set(list.split(/\s+/).filter(Boolean));

function identifier(keywords: Set<string>, builtins: Set<string> = new Set(), options: { types?: boolean } = {}) {
  return (word: string, source: string, end: number): TokenKind | undefined => {
    if (keywords.has(word)) return "keyword";
    if (builtins.has(word)) return "type";
    if (/^\s*\(/.test(source.slice(end, end + 40))) return "function";
    if (options.types && /^[A-Z][A-Za-z0-9_]*[a-z][A-Za-z0-9_]*$/.test(word)) return "type";
    return undefined;
  };
}

const number: Rule = [/(?:0[xX][\da-fA-F_]+|0[bB][01_]+|(?:\d[\d_]*\.?[\d_]*|\.\d[\d_]*)(?:[eE][+-]?\d+)?)n?\b/y, "number"];
const doubleQuoted: Rule = [/"(?:\\[\s\S]|[^"\\\n])*"?/y, "string"];
const singleQuoted: Rule = [/'(?:\\[\s\S]|[^'\\\n])*'?/y, "string"];
const slashComments: Rule[] = [[/\/\/[^\n]*/y, "comment"], [/\/\*[\s\S]*?(?:\*\/|$)/y, "comment"]];
const operators: Rule = [/[{}()[\];,.:?<>=!&|+\-*/%^~@#]+/y, "punct"];

const jsKeywords = words(`
  abstract as async await break case catch class const continue debugger declare default delete do else enum export
  extends false finally for from function get if implements import in infer instanceof interface is keyof let namespace
  new null of override private protected public readonly return satisfies set static super switch this throw true try
  type typeof undefined unique var void while with yield`);
const jsBuiltins = words(`
  string number boolean bigint symbol object unknown never any Array Promise Map Set Record Partial Readonly Pick Omit
  Error Date RegExp JSON Math Object String Number Boolean console window document globalThis`);

const javascript: Language = {
  label: "TypeScript",
  rules: [
    ...slashComments,
    [/`(?:\\[\s\S]|[^`\\])*`?/y, "string"],
    doubleQuoted, singleQuoted,
    [/@[A-Za-z_$][\w$]*/y, "meta"],
    number,
    [/[A-Za-z_$][\w$]*/y, identifier(jsKeywords, jsBuiltins, { types: true })],
    operators,
  ],
};

const json: Language = {
  label: "JSON",
  rules: [
    ...slashComments,
    [/"(?:\\[\s\S]|[^"\\\n])*"(?=\s*:)/y, "property"],
    doubleQuoted,
    [/-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?/y, "number"],
    [/\b(?:true|false|null)\b/y, "keyword"],
    [/[{}[\],:]/y, "punct"],
  ],
};

const cssRules: Rule[] = [
  [/\/\*[\s\S]*?(?:\*\/|$)/y, "comment"],
  doubleQuoted, singleQuoted,
  [/@[\w-]+/y, "keyword"],
  [/#[\da-fA-F]{3,8}\b(?![\w-]*\s*[{,])/y, "number"],
  [/-?(?:\d+\.?\d*|\.\d+)(?:%|[a-zA-Z]+)?/y, "number"],
  [/--[\w-]+/y, "variable"],
  [/[\w-]+(?=\s*:(?![^;{}]*\{))/y, "property"],
  [/[.#][\w-]+/y, "type"],
  [/[\w-]+(?=\()/y, "function"],
  [/!important\b/y, "keyword"],
  [/[{}();:,>+~*=[\]]/y, "punct"],
];
const css: Language = { label: "CSS", rules: cssRules };

const bashKeywords = words("if then else elif fi for while until do done case esac in function return local export select time");
const bashBuiltins = words(`
  alias cd echo exit printf read set shift source test unset eval exec trap sudo npm npx pnpm yarn node git gh cargo go
  python python3 pip docker kubectl curl wget make cat ls cp mv rm mkdir grep sed awk chmod chown tar ssh`);
const bash: Language = {
  label: "Bash",
  rules: [
    [/(?:^|(?<=\s))#[^\n]*/my, "comment"],
    doubleQuoted, singleQuoted,
    [/\$(?:\{[^}\n]*\}?|\(|[A-Za-z_]\w*|[@*#?$!0-9-])/y, "variable"],
    [/(?<=\s)--?[A-Za-z][\w-]*/y, "attr"],
    [/^\s*\$(?=\s)/my, "meta"],
    [/\d+\b/y, "number"],
    [/[A-Za-z_][\w.-]*/y, (word, source, end) => bashKeywords.has(word) ? "keyword"
      : bashBuiltins.has(word) ? "function" : /^\s*\(\)/.test(source.slice(end, end + 4)) ? "function" : undefined],
    [/[|&;<>()]+/y, "punct"],
  ],
};

const pyKeywords = words(`
  and as assert async await break class continue def del elif else except False finally for from global if import in is
  lambda None nonlocal not or pass raise return True try while with yield match case self`);
const pyBuiltins = words("int float str bool list dict set tuple bytes object type len range print open isinstance super Exception");
const python: Language = {
  label: "Python",
  rules: [
    [/#[^\n]*/y, "comment"],
    [/[rbfuRBFU]{0,2}(?:"""[\s\S]*?(?:"""|$)|'''[\s\S]*?(?:'''|$))/y, "string"],
    [/[rbfuRBFU]{0,2}(?:"(?:\\[\s\S]|[^"\\\n])*"?|'(?:\\[\s\S]|[^'\\\n])*'?)/y, "string"],
    [/@[\w.]+/y, "meta"],
    number,
    [/[A-Za-z_]\w*/y, identifier(pyKeywords, pyBuiltins, { types: true })],
    operators,
  ],
};

const rustKeywords = words(`
  as async await break const continue crate dyn else enum extern false fn for if impl in let loop match mod move mut pub
  ref return self Self static struct super trait true type unsafe use where while`);
const rustBuiltins = words("i8 i16 i32 i64 i128 isize u8 u16 u32 u64 u128 usize f32 f64 bool char str String Vec Option Result Box Some None Ok Err");
const rust: Language = {
  label: "Rust",
  rules: [
    ...slashComments,
    doubleQuoted,
    [/'(?:\\.|[^'\\\n])'/y, "string"],
    [/'[A-Za-z_]\w*/y, "meta"],
    [/#!?\[[^\]\n]*\]/y, "meta"],
    [/[A-Za-z_]\w*!/y, "function"],
    number,
    [/[A-Za-z_]\w*/y, identifier(rustKeywords, rustBuiltins, { types: true })],
    operators,
  ],
};

const goKeywords = words(`
  break case chan const continue default defer else fallthrough for func go goto if import interface map package range
  return select struct switch type var true false nil iota`);
const goBuiltins = words("bool byte error float32 float64 int int8 int16 int32 int64 rune string uint uint8 uint16 uint32 uint64 any make new len cap append panic");
const go: Language = {
  label: "Go",
  rules: [
    ...slashComments,
    doubleQuoted,
    [/`[^`]*`?/y, "string"],
    [/'(?:\\.|[^'\\\n])+'/y, "string"],
    number,
    [/[A-Za-z_]\w*/y, identifier(goKeywords, goBuiltins, { types: true })],
    operators,
  ],
};

const sqlKeywords = words(`
  select from where and or not insert into values update set delete create table alter drop index view join left right
  inner outer full on as group by order having limit offset union all distinct case when then else end is null like in
  between exists primary key foreign references default unique returning with asc desc begin commit rollback if`);
const sqlTypes = words("int integer bigint smallint text varchar char boolean bool date timestamp timestamptz numeric decimal real float json jsonb uuid serial");
const sql: Language = {
  label: "SQL",
  rules: [
    [/--[^\n]*/y, "comment"],
    [/\/\*[\s\S]*?(?:\*\/|$)/y, "comment"],
    [/'(?:''|[^'])*'?/y, "string"],
    [/"[^"\n]*"?/y, "property"],
    number,
    [/[A-Za-z_]\w*/y, (word, source, end) => {
      const lower = word.toLowerCase();
      if (sqlKeywords.has(lower)) return "keyword";
      if (sqlTypes.has(lower)) return "type";
      return /^\s*\(/.test(source.slice(end, end + 20)) ? "function" : undefined;
    }],
    [/[(),;.*=<>!+-]+/y, "punct"],
  ],
};

const markdown: Language = {
  label: "Markdown",
  rules: [
    [/^#{1,6}\s[^\n]*/my, "heading"],
    [/^\s*(?:[-*+]|\d+[.)])\s/my, "punct"],
    [/^\s*>/my, "punct"],
    [/`[^`\n]+`/y, "string"],
    [/\*\*[^*\n]+\*\*|__[^_\n]+__/y, "keyword"],
    [/\[[^\]\n]*\]\([^)\n]*\)/y, "function"],
  ],
};

const yaml: Language = {
  label: "YAML",
  rules: [
    [/#[^\n]*/y, "comment"],
    [/^(\s*-?\s*)?[\w.-]+(?=\s*:(?:\s|$))/my, "property"],
    doubleQuoted, singleQuoted,
    [/\b(?:true|false|null|yes|no|on|off)\b/y, "keyword"],
    number,
    [/[:\-|>[\]{},]/y, "punct"],
  ],
};

const diff: Language = {
  label: "Diff",
  rules: [
    [/^(?:\+\+\+|---)[^\n]*/my, "meta"],
    [/^@@[^\n]*/my, "meta"],
    [/^\+[^\n]*/my, "inserted"],
    [/^-[^\n]*/my, "deleted"],
  ],
};

/** HTML, XML and SVG use a tiny state machine: attributes are only coloured inside tags. */
function tokenizeMarkup(source: string): Token[] {
  const tokens: Token[] = [];
  const push = (text: string, kind?: TokenKind) => {
    if (!text) return;
    const last = tokens.at(-1);
    if (last && last.kind === kind && !kind) last.text += text;
    else tokens.push(kind ? { text, kind } : { text });
  };
  const outside = /<!--[\s\S]*?(?:-->|$)|<!\[CDATA\[[\s\S]*?(?:\]\]>|$)|<![^>]*>?|<\?[\s\S]*?(?:\?>|$)|<\/?[A-Za-z][\w:.-]*|&#?\w+;/g;
  let at = 0;
  while (at < source.length) {
    outside.lastIndex = at;
    const match = outside.exec(source);
    if (!match) { push(source.slice(at)); break; }
    push(source.slice(at, match.index));
    const text = match[0];
    at = match.index + text.length;
    if (text.startsWith("<!--") || text.startsWith("<![CDATA[")) { push(text, "comment"); continue; }
    if (text.startsWith("<!") || text.startsWith("<?")) { push(text, "meta"); continue; }
    if (text.startsWith("&")) { push(text, "variable"); continue; }
    push(text, "tag");
    const inside = /\s+|\/?>|[^\s=>/"']+|=|"[^"]*"?|'[^']*'?|\//y;
    while (at < source.length) {
      inside.lastIndex = at;
      const part = inside.exec(source);
      if (!part) { push(source[at]); at++; continue; }
      at += part[0].length;
      const value = part[0];
      if (value === ">" || value === "/>") { push(value, "tag"); break; }
      if (/^\s+$/.test(value) || value === "=" || value === "/") push(value, value.trim() ? "punct" : undefined);
      else if (/^["']/.test(value)) push(value, "string");
      else push(value, "attr");
    }
  }
  return tokens;
}

const languages: Record<string, Language | "markup"> = {
  ts: javascript, tsx: javascript, typescript: javascript, mts: javascript, cts: javascript,
  js: { ...javascript, label: "JavaScript" }, jsx: { ...javascript, label: "JSX" }, javascript: { ...javascript, label: "JavaScript" },
  mjs: { ...javascript, label: "JavaScript" }, cjs: { ...javascript, label: "JavaScript" },
  json: json, jsonc: json, json5: json,
  css, scss: { ...css, label: "SCSS" }, less: { ...css, label: "Less" },
  sh: bash, bash, shell: bash, zsh: bash, console: bash, shellscript: bash,
  py: python, python,
  rs: rust, rust,
  go, golang: go,
  sql, postgres: sql, postgresql: sql, sqlite: sql, mysql: sql,
  md: markdown, markdown,
  yml: yaml, yaml,
  diff, patch: diff,
  html: "markup", htm: "markup", xml: "markup", svg: "markup", vue: "markup", svelte: "markup", xhtml: "markup",
};

const markupLabels: Record<string, string> = {
  html: "HTML", htm: "HTML", xhtml: "HTML", xml: "XML", svg: "SVG", vue: "Vue", svelte: "Svelte",
};

/** Normalises a fence info string («TS», «language-tsx», «ts title=x») to a lowercase language id. */
export function normalizeLanguage(info: string): string {
  return info.trim().split(/[\s{]/)[0].replace(/^language-/i, "").toLowerCase();
}

/** A readable label for the code block header, e.g. «TypeScript», «Bash» or the raw id. */
export function languageLabel(lang: string): string {
  const id = normalizeLanguage(lang);
  const language = languages[id];
  if (language === "markup") return markupLabels[id] ?? id.toUpperCase();
  if (language) return id === "tsx" ? "TSX" : language.label;
  return id ? id.charAt(0).toUpperCase() + id.slice(1) : "Tekst";
}

export function isKnownLanguage(lang: string) {
  return Object.hasOwn(languages, normalizeLanguage(lang));
}

export function highlight(code: string, lang: string): Token[] {
  const id = normalizeLanguage(lang);
  const language = Object.hasOwn(languages, id) ? languages[id] : undefined;
  if (!language || !code || code.length > HIGHLIGHT_LIMIT) return [{ text: code }];
  if (language === "markup") return tokenizeMarkup(code);
  const tokens: Token[] = [];
  let plain = "";
  const flush = () => { if (plain) tokens.push({ text: plain }); plain = ""; };
  let at = 0;
  outer: while (at < code.length) {
    for (const [pattern, kind] of language.rules) {
      pattern.lastIndex = at;
      const match = pattern.exec(code);
      if (!match || !match[0]) continue;
      const text = match[0];
      const end = at + text.length;
      const resolved = typeof kind === "function" ? kind(text, code, end) : kind;
      if (resolved) { flush(); tokens.push({ text, kind: resolved }); }
      else plain += text;
      at = end;
      continue outer;
    }
    plain += code[at++];
  }
  flush();
  return tokens;
}
