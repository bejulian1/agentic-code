// Small, local file-type marks for code blocks, file-path chips and diff headers. Inspired by the
// colour language of Catppuccin and Material Icon Theme: one calm hue per family and a compact
// glyph that stays legible at 13–16 px. Everything is inline SVG; nothing is fetched.
import type { ReactNode } from "react";

export type FileTypeId =
  | "ts" | "tsx" | "js" | "jsx" | "json" | "md" | "css" | "html" | "svg" | "py" | "rs" | "go"
  | "sh" | "sql" | "yml" | "toml" | "dockerfile" | "diff";

const aliases: Record<string, FileTypeId> = {
  ts: "ts", mts: "ts", cts: "ts", typescript: "ts",
  tsx: "tsx",
  js: "js", mjs: "js", cjs: "js", javascript: "js",
  jsx: "jsx",
  json: "json", jsonc: "json", json5: "json",
  md: "md", markdown: "md", mdx: "md",
  css: "css", scss: "css", less: "css",
  html: "html", htm: "html", xhtml: "html",
  svg: "svg",
  py: "py", python: "py", pyi: "py",
  rs: "rs", rust: "rs",
  go: "go", golang: "go",
  sh: "sh", bash: "sh", zsh: "sh", shell: "sh", shellscript: "sh", console: "sh", fish: "sh",
  sql: "sql", postgres: "sql", postgresql: "sql", sqlite: "sql", mysql: "sql",
  yml: "yml", yaml: "yml",
  toml: "toml",
  dockerfile: "dockerfile", docker: "dockerfile", containerfile: "dockerfile",
  diff: "diff", patch: "diff",
};

/** File type for a fence language («tsx», «bash»), a file name («Dockerfile») or a path («src/a.ts:42»). */
export function resolveFileType(value: string | null | undefined): FileTypeId | null {
  const input = (value ?? "").trim().replace(/^language-/i, "").split(/[\s{]/)[0];
  if (!input) return null;
  const lower = input.toLowerCase();
  if (Object.hasOwn(aliases, lower)) return aliases[lower];
  // A path: drop «:42» or «#L10», then take the base name.
  const base = lower.replace(/(?::\d+)+$|#l\d+(?:-l?\d+)?$/, "").split(/[\\/]/).pop() ?? "";
  if (/^(?:docker|container)file(?:\..+)?$/.test(base) || base.endsWith(".dockerfile")) return "dockerfile";
  if (/^\.(?:bashrc|zshrc|profile|bash_profile)$/.test(base)) return "sh";
  const dot = base.lastIndexOf(".");
  if (dot < 0 || dot === base.length - 1) return null;
  const extension = base.slice(dot + 1);
  return Object.hasOwn(aliases, extension) ? aliases[extension] : null;
}

interface Mark { label: string; color: string; glyph: ReactNode }

// Short text marks use a tight, bold system face; strokes are drawn at 1.5 on a 16-unit grid.
const text = (value: string, size = 6.6) => (
  <text x="8" y="10.9" textAnchor="middle" fontSize={size} fontWeight="700" fill="currentColor"
    fontFamily="Inter, system-ui, sans-serif" letterSpacing="-0.2">{value}</text>
);
const badge = (value: string, size?: number) => <>
  <rect x="1.5" y="2.5" width="13" height="11" rx="2.6" fill="currentColor" opacity="0.16" />
  <rect x="1.5" y="2.5" width="13" height="11" rx="2.6" fill="none" stroke="currentColor" strokeWidth="1.1" opacity="0.55" />
  {text(value, size)}
</>;
const stroke = { fill: "none", stroke: "currentColor", strokeWidth: 1.5, strokeLinecap: "round", strokeLinejoin: "round" } as const;

const marks: Record<FileTypeId, Mark> = {
  ts: { label: "TypeScript", color: "#3178c6", glyph: badge("TS") },
  tsx: { label: "TSX", color: "#3b9fd6", glyph: <>
    <ellipse cx="8" cy="8" rx="6.5" ry="2.6" {...stroke} strokeWidth={1.2} />
    <ellipse cx="8" cy="8" rx="6.5" ry="2.6" {...stroke} strokeWidth={1.2} transform="rotate(60 8 8)" />
    <ellipse cx="8" cy="8" rx="6.5" ry="2.6" {...stroke} strokeWidth={1.2} transform="rotate(120 8 8)" />
    <circle cx="8" cy="8" r="1.3" fill="currentColor" />
  </> },
  js: { label: "JavaScript", color: "#d4a20f", glyph: badge("JS") },
  jsx: { label: "JSX", color: "#e0b43a", glyph: <>
    <ellipse cx="8" cy="8" rx="6.5" ry="2.6" {...stroke} strokeWidth={1.2} />
    <ellipse cx="8" cy="8" rx="6.5" ry="2.6" {...stroke} strokeWidth={1.2} transform="rotate(60 8 8)" />
    <ellipse cx="8" cy="8" rx="6.5" ry="2.6" {...stroke} strokeWidth={1.2} transform="rotate(120 8 8)" />
    <circle cx="8" cy="8" r="1.3" fill="currentColor" />
  </> },
  json: { label: "JSON", color: "#d99a1e", glyph: <>
    <path d="M6 2.5c-1.6 0-2 .8-2 2.1v1.6c0 .9-.5 1.6-1.5 1.8 1 .2 1.5.9 1.5 1.8v1.6c0 1.3.4 2.1 2 2.1" {...stroke} />
    <path d="M10 2.5c1.6 0 2 .8 2 2.1v1.6c0 .9.5 1.6 1.5 1.8-1 .2-1.5.9-1.5 1.8v1.6c0 1.3-.4 2.1-2 2.1" {...stroke} />
  </> },
  md: { label: "Markdown", color: "#5b8def", glyph: <>
    <rect x="1" y="3.5" width="14" height="9" rx="2" {...stroke} strokeWidth={1.2} />
    <path d="M3.6 10.2V5.8l1.7 2 1.7-2v4.4" {...stroke} strokeWidth={1.2} />
    <path d="M11 5.8v4.2m-1.6-1.6L11 10l1.6-1.6" {...stroke} strokeWidth={1.2} />
  </> },
  css: { label: "CSS", color: "#7c6fe0", glyph: <>
    <path d="M6.2 3 5 13M11 3 9.8 13M3 6.2h10.5M2.5 9.8H13" {...stroke} />
  </> },
  html: { label: "HTML", color: "#e5622f", glyph: <>
    <path d="M5.5 4.5 2 8l3.5 3.5M10.5 4.5 14 8l-3.5 3.5" {...stroke} />
  </> },
  svg: { label: "SVG", color: "#e0a526", glyph: <>
    <circle cx="5.2" cy="5.5" r="2.6" {...stroke} strokeWidth={1.3} />
    <rect x="8.2" y="2.9" width="5.2" height="5.2" rx="1" {...stroke} strokeWidth={1.3} />
    <path d="M8 9.6 11.4 13H4.6z" {...stroke} strokeWidth={1.3} />
  </> },
  py: { label: "Python", color: "#3f7cc4", glyph: <>
    <path d="M8 1.8c-2.6 0-3.1 1-3.1 2.2v1.4H8v.6H3.6c-1.3 0-2.2 1-2.2 2.6 0 1.7.8 2.6 2.1 2.6h1.2V9.6c0-1.2 1-2.2 2.2-2.2h3c1 0 1.8-.8 1.8-1.8V4c0-1.2-1-2.2-3.7-2.2Z" fill="currentColor" />
    <path d="M8 14.2c2.6 0 3.1-1 3.1-2.2v-1.4H8V10h4.4c1.3 0 2.2-1 2.2-2.6 0-1.7-.8-2.6-2.1-2.6h-1.2v1.6c0 1.2-1 2.2-2.2 2.2h-3c-1 0-1.8.8-1.8 1.8V12c0 1.2 1 2.2 3.7 2.2Z" fill="#e4b62f" />
    <circle cx="6.4" cy="3.6" r=".7" fill="var(--surface, #fff)" />
    <circle cx="9.6" cy="12.4" r=".7" fill="var(--surface, #fff)" />
  </> },
  rs: { label: "Rust", color: "#d0743c", glyph: <>
    <circle cx="8" cy="8" r="5" {...stroke} strokeWidth={1.3} strokeDasharray="1.6 1.05" />
    <circle cx="8" cy="8" r="3.6" {...stroke} strokeWidth={1.1} />
    {text("R", 5.2)}
  </> },
  go: { label: "Go", color: "#2aa7c9", glyph: badge("GO", 6.2) },
  sh: { label: "Shell", color: "#4cae6a", glyph: <>
    <rect x="1.5" y="2.5" width="13" height="11" rx="2.4" {...stroke} strokeWidth={1.2} />
    <path d="m4.4 6.2 2 1.8-2 1.8M8.2 10.4h3.4" {...stroke} strokeWidth={1.3} />
  </> },
  sql: { label: "SQL", color: "#d88a3f", glyph: <>
    <ellipse cx="8" cy="4" rx="5" ry="1.9" {...stroke} strokeWidth={1.3} />
    <path d="M3 4v8c0 1 2.2 1.9 5 1.9s5-.9 5-1.9V4M3 8c0 1 2.2 1.9 5 1.9S13 9 13 8" {...stroke} strokeWidth={1.3} />
  </> },
  yml: { label: "YAML", color: "#cb4b6a", glyph: <>
    <path d="m2.5 3.5 2.6 3.6v4M7.7 3.5 5.1 7.1" {...stroke} />
    <path d="M9.5 12.5h4M9.5 9h4M9.5 5.5h4" {...stroke} strokeWidth={1.3} opacity="0.7" />
  </> },
  toml: { label: "TOML", color: "#9c8b7a", glyph: <>
    <path d="M3.5 2.5h-1v11h1M12.5 2.5h1v11h-1" {...stroke} strokeWidth={1.3} />
    <path d="M5.3 5.5h5.4M8 5.5v5.4" {...stroke} />
  </> },
  dockerfile: { label: "Dockerfile", color: "#2496ed", glyph: <>
    <path d="M1.5 8.2h11.3c.6-1 1.6-1.4 2.2-1.2-.3 3.7-3 6.5-7.6 6.5-3.3 0-5.5-2-5.9-5.3Z" fill="currentColor" />
    <path d="M3.3 5.4h2v2h-2zM5.8 5.4h2v2h-2zM8.3 5.4h2v2h-2zM5.8 2.9h2v2h-2z" fill="currentColor" opacity="0.75" />
  </> },
  diff: { label: "Diff", color: "#7aa35d", glyph: <>
    <path d="M5 2.5v6M2 5.5h6" {...stroke} stroke="#4cae6a" />
    <path d="M8 12h6" {...stroke} stroke="#e0565b" />
  </> },
};

/** Readable label for a resolved type, e.g. «TypeScript» or «Dockerfile». */
export function fileTypeLabel(type: FileTypeId) {
  return marks[type].label;
}

/**
 * The mark for a file or language, or `fallback` (or nothing) when the type is unknown.
 * Decorative by default; pass `title` to give it an accessible name.
 */
export function FileTypeIcon({ name, size = 14, className, title, fallback = null }: {
  name: string | null | undefined; size?: number; className?: string; title?: string; fallback?: ReactNode;
}) {
  const type = resolveFileType(name);
  if (!type) return <>{fallback}</>;
  const mark = marks[type];
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" data-file-type={type} className={className ? `file-type-icon ${className}` : "file-type-icon"}
      style={{ color: mark.color, flexShrink: 0 }} focusable="false"
      {...(title ? { role: "img", "aria-label": title } : { "aria-hidden": true })}>
      {mark.glyph}
    </svg>
  );
}
