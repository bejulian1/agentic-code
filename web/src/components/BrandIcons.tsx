// Official agent and Git host marks, bundled locally (no CDN calls).
// Agent marks: @lobehub/icons (MIT, © LobeHub), SVGL, and the Augment Code favicon. Git marks: simple-icons (CC0-1.0),
// the Forgejo logo (CC BY-SA 4.0, Forgejo contributors) and the earlier Azure DevOps mark. See CREDITS.md.
// Brand names and logos are trademarks of their respective owners and only identify compatible tools.
import { useId } from "react";
import type { AgentBrandId } from "../../../shared/agents.ts";
import { GIT_HOST_CATALOG } from "../../../shared/git-hosts.ts";
import { EDITOR_MARKS, TOOL_MARKS, STACK_AND_SITE_MARKS, EXTRA_AGENT_MARKS, OFFICIAL_AGENT_MARKS, OFFICIAL_GIT_MARKS, type BrandMark } from "./brand-marks.ts";

const agentMarks: Record<AgentBrandId, BrandMark> = {
  ...OFFICIAL_AGENT_MARKS,
  // Not a real product: the built-in demo agent keeps a neutral sparkle.
  demo: {
    viewBox: "0 0 16 16",
    body: '<path d="M6.4 1.8c.45 2.4 1.8 3.75 4.2 4.2-2.4.45-3.75 1.8-4.2 4.2-.45-2.4-1.8-3.75-4.2-4.2 2.4-.45 3.75-1.8 4.2-4.2Z" fill="#F59E0B"/>'
      + '<path d="M11.8 8.7c.3 1.45 1.05 2.2 2.5 2.5-1.45.3-2.2 1.05-2.5 2.5-.3-1.45-1.05-2.2-2.5-2.5 1.45-.3 2.2-1.05 2.5-2.5Z" fill="#FBBF24"/>',
  },
};

const gitMarks = {
  ...OFFICIAL_GIT_MARKS,
  // No openly licensed Azure DevOps file exists in the icon sets; this is the earlier published Azure DevOps mark.
  "azure-devops": {
    viewBox: "0 0 16 16",
    body: '<path fill="#0078D4" d="M15 3.65v8.4l-3.45 2.85-5.36-1.95v1.95L3.16 10.98l8.85.7V4.08ZM12.06 4.07 7.1 1v2.02L2.53 4.36 1.16 6.12v4l1.96.88V5.86Z"/>',
  },
  // Official Forgejo logo geometry and colours (forgejo.org, CC BY-SA 4.0).
  forgejo: {
    viewBox: "0 0 212 212",
    body: '<g transform="translate(6 6)" fill="none">'
      + '<path d="M58 168v-98a50 50 0 0 1 50-50h20" stroke="#FF6600" stroke-width="25"/>'
      + '<path d="M58 168v-30a50 50 0 0 1 50-50h20" stroke="#D40000" stroke-width="25"/>'
      + '<circle cx="142" cy="20" r="18" stroke="#FF6600" stroke-width="15"/>'
      + '<circle cx="142" cy="88" r="18" stroke="#D40000" stroke-width="15"/>'
      + '<circle cx="58" cy="180" r="18" stroke="#D40000" stroke-width="15"/></g>',
  },
} satisfies Record<string, BrandMark>;

type GitHostIcon = keyof typeof gitMarks;
export const ALL_AGENT_BRANDS = Object.freeze(Object.keys(agentMarks) as AgentBrandId[]);
export const ALL_GIT_HOST_ICONS = Object.freeze(Object.keys(gitMarks) as GitHostIcon[]);

const fallbackGitMark: BrandMark = {
  viewBox: "0 0 16 16",
  body: '<g fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round">'
    + '<circle cx="4.5" cy="3.75" r="1.5"/><circle cx="4.5" cy="12.25" r="1.5"/><circle cx="11.5" cy="6.5" r="1.5"/>'
    + '<path d="M4.5 5.25v5.5M11.5 8c0 2-2.5 2.5-7 2.75"/></g>',
};

interface IconProps {
  size?: number;
  className?: string;
  label?: string;
}

/** Gradient, mask and filter IDs must be unique per instance; React's useId may contain characters URLs dislike. */
function useMarkHtml(mark: BrandMark) {
  const uid = `bi${useId().replace(/[^A-Za-z0-9_-]/g, "")}`;
  return { __html: mark.body.replaceAll("__UID__", uid) };
}

export function AgentBrandIcon({ brand, size = 16, className = "shrink-0", label }: IconProps & { brand: AgentBrandId }) {
  const mark = agentMarks[brand] ?? agentMarks.demo;
  const html = useMarkHtml(mark);
  return (
    <svg width={size} height={size} viewBox={mark.viewBox} className={className}
      role={label ? "img" : undefined} aria-label={label} aria-hidden={!label} data-brand={brand}
      dangerouslySetInnerHTML={html} />
  );
}

/** Official marks for registry agents, including ones (like Amp) that have no catalog entry. */
export type KnownAgentMark = AgentBrandId | keyof typeof EXTRA_AGENT_MARKS;

// Order matters where names overlap: specific products before their parent companies.
const agentMarkPatterns: Array<[RegExp, KnownAgentMark]> = [
  [/\bamp(?:code)?\b|sourcegraph/, "amp"],
  [/\bcline\b/, "cline"],
  [/\bcursor\b/, "cursor"],
  [/\bgoose\b/, "goose"],
  [/\bjunie\b|jetbrains/, "junie"],
  [/\bkilo(?:code)?\b/, "kilo"],
  [/\bkimi\b|moonshot/, "kimi"],
  [/\bkiro\b/, "kiro"],
  [/\bmistral\b|\bvibe\b/, "mistral"],
  [/\bopencode\b|\bopen code\b/, "opencode"],
  [/\bqwen\b/, "qwen"],
  [/\bclaude\b|anthropic/, "claude"],
  [/\bcodex\b|openai/, "codex"],
  [/\bcopilot\b/, "copilot"],
  [/\bauggie\b|\baugment\b/, "auggie"],
  [/\bantigravity\b/, "antigravity"],
  [/^pi(?:\s|$)|\bpi-(?:agent|acp|coding-agent|mono)\b|\bpi agent\b/, "pi"],
];

/**
 * Matches an agent id, name or command («acp:antigravity», «Amp», «npx @zed-industries/claude-code-acp»)
 * to an official mark. Returns null for unknown agents so callers can keep a neutral badge.
 */
export function matchAgentMark(...hints: Array<string | null | undefined>): KnownAgentMark | null {
  for (const hint of hints) {
    if (!hint) continue;
    const text = hint.toLocaleLowerCase("en").replace(/^acp:/, "").replace(/[_/@]+/g, " ").trim();
    for (const [pattern, mark] of agentMarkPatterns) if (pattern.test(text)) return mark;
  }
  return null;
}

function agentMarkFor(mark: KnownAgentMark): BrandMark {
  return Object.hasOwn(EXTRA_AGENT_MARKS, mark) ? EXTRA_AGENT_MARKS[mark as keyof typeof EXTRA_AGENT_MARKS]
    : agentMarks[mark as AgentBrandId] ?? agentMarks.demo;
}

export function KnownAgentIcon({ mark, size = 16, className = "shrink-0", label }: IconProps & { mark: KnownAgentMark }) {
  const html = useMarkHtml(agentMarkFor(mark));
  return (
    <svg width={size} height={size} viewBox={agentMarkFor(mark).viewBox} className={className}
      role={label ? "img" : undefined} aria-label={label} aria-hidden={!label} data-brand={mark}
      dangerouslySetInnerHTML={html} />
  );
}

function isGitHostIcon(key: string): key is GitHostIcon {
  return Object.hasOwn(gitMarks, key);
}

export function GitHostBrandIcon({ icon, size = 15, className = "shrink-0", label }: IconProps & { icon: string }) {
  const key = GIT_HOST_CATALOG.find((host) => host.id === icon)?.icon ?? icon;
  const mark = isGitHostIcon(key) ? gitMarks[key] : fallbackGitMark;
  const html = useMarkHtml(mark);
  return (
    <svg width={size} height={size} viewBox={mark.viewBox} className={className}
      role={label ? "img" : undefined} aria-label={label} aria-hidden={!label} data-host={key}
      dangerouslySetInnerHTML={html} />
  );
}

function OfflineMark({ mark, size = 16, label, className = "shrink-0" }: IconProps & { mark: BrandMark }) {
  const html = useMarkHtml(mark);
  return <svg width={size} height={size} viewBox={mark.viewBox} className={className}
    role={label ? "img" : undefined} aria-label={label} aria-hidden={!label} dangerouslySetInnerHTML={html} />;
}

const terminalMark: BrandMark = {
  viewBox: "0 0 24 24",
  body: '<path d="m4 6 6 6-6 6m9 0h7" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>',
};

export function EditorBrandIcon({ editor, ...props }: IconProps & { editor: keyof typeof EDITOR_MARKS | "terminal" }) {
  return <OfflineMark mark={editor === "terminal" ? terminalMark : EDITOR_MARKS[editor]} {...props} />;
}

export function McpBrandIcon(props: IconProps) {
  return <OfflineMark mark={TOOL_MARKS.mcp} {...props} />;
}

const reactMark: BrandMark = {
  viewBox: "0 0 24 24",
  body: '<g fill="none" stroke="#149eca"><ellipse cx="12" cy="12" rx="11" ry="4"/><ellipse cx="12" cy="12" rx="11" ry="4" transform="rotate(60 12 12)"/><ellipse cx="12" cy="12" rx="11" ry="4" transform="rotate(120 12 12)"/></g><circle cx="12" cy="12" r="1.75" fill="#149eca"/>',
};

export function hasSiteOrStackIcon(name: string) {
  return name === "react" || Object.hasOwn(STACK_AND_SITE_MARKS, name);
}

export function SiteOrStackIcon({ name, ...props }: IconProps & { name: string }) {
  if (!hasSiteOrStackIcon(name)) return null;
  const mark = name === "react" ? reactMark : STACK_AND_SITE_MARKS[name as keyof typeof STACK_AND_SITE_MARKS];
  return <OfflineMark mark={mark} {...props} />;
}
