// Local SVG marks adapted from Agentic Desktop (MIT).
import { useId, type ReactNode } from "react";
import type { AgentBrandId } from "../../../shared/agents.ts";
import { GIT_HOST_CATALOG } from "../../../shared/git-hosts.ts";

const agentMarks: Record<AgentBrandId, (id: string) => ReactNode> = {
  "claude": () => <>
    <g stroke="#D97757" strokeWidth="1.65" strokeLinecap="round">
      <path d="M8 1.4v13.2M1.4 8h13.2M3.35 3.35l9.3 9.3M12.65 3.35l-9.3 9.3" />
      <path d="M5.45 1.85l5.1 12.3M10.55 1.85l-5.1 12.3M1.85 5.45l12.3 5.1M14.15 5.45l-12.3 5.1" strokeWidth="1.1" />
    </g>
    <circle cx="8" cy="8" r="1.7" fill="#D97757" />
  </>,
  "codex": () => <>
    <rect x="0.75" y="0.75" width="14.5" height="14.5" rx="3.75" fill="#10A37F" />
    <g stroke="#fff" strokeWidth="1.2" strokeLinecap="round" strokeLinejoin="round">
      <path d="M8 3.2a2.1 2.1 0 0 1 2.1 2.1v2.1L8 8.6 5.9 7.4V5.3A2.1 2.1 0 0 1 8 3.2Z" />
      <path d="M12.1 5.6a2.1 2.1 0 0 1-.77 2.87L9.5 9.5 8 8.6V6.2l1.83-1.05a2.1 2.1 0 0 1 2.27.45Z" />
      <path d="M12.1 10.4a2.1 2.1 0 0 1-2.87.77L7.4 10.1V8.6l2.1-1.2 1.83 1.05a2.1 2.1 0 0 1 .77 1.95Z" />
      <path d="M8 12.8a2.1 2.1 0 0 1-2.1-2.1V8.6L8 7.4l2.1 1.2v2.1A2.1 2.1 0 0 1 8 12.8Z" />
      <path d="M3.9 10.4a2.1 2.1 0 0 1 .77-2.87L6.5 6.5 8 7.4v2.4l-1.83 1.05a2.1 2.1 0 0 1-2.27-.45Z" />
      <path d="M3.9 5.6a2.1 2.1 0 0 1 2.87-.77L8.6 5.9v1.5L6.5 8.6 4.67 7.55A2.1 2.1 0 0 1 3.9 5.6Z" />
    </g>
  </>,
  "gemini": (uid) => <>
    <defs>
      <linearGradient id={`gem-${uid}`} x1="1.5" y1="1.5" x2="14.5" y2="14.5" gradientUnits="userSpaceOnUse">
        <stop offset="0%" stopColor="#4285F4" />
        <stop offset="52%" stopColor="#9B72CB" />
        <stop offset="100%" stopColor="#D96570" />
      </linearGradient>
    </defs>
    <path d="M8 1c.7 4.1 2.9 6.3 7 7-4.1.7-6.3 2.9-7 7-.7-4.1-2.9-6.3-7-7 4.1-.7 6.3-2.9 7-7Z" fill={`url(#gem-${uid})`} />
  </>,
  "opencode": () => <>
    <rect x="0.75" y="0.75" width="14.5" height="14.5" rx="3.75" fill="#18181B" stroke="rgba(255,255,255,0.22)" strokeWidth="0.75" />
    <path d="m4.1 5 3.1 3.1-3.1 3.1" stroke="#fff" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
    <path d="M9.3 11.2h2.6" stroke="#67E8F9" strokeWidth="1.55" strokeLinecap="round" />
  </>,
  "cursor": () => <>
    <rect x="0.75" y="0.75" width="14.5" height="14.5" rx="3.75" fill="#111318" stroke="rgba(255,255,255,0.22)" strokeWidth="0.75" />
    <path d="M8 2.7 12.7 5.4 8 8.1 3.3 5.4Z" fill="#fff" />
    <path d="M3.3 5.4 8 8.1v5.2l-4.7-2.7Z" fill="#98A2B3" />
    <path d="M8 8.1 12.7 5.4v5.2L8 13.3Z" fill="#D6DBE4" />
  </>,
  "copilot": () => <>
    <rect x="0.75" y="0.75" width="14.5" height="14.5" rx="3.75" fill="#1F2328" stroke="rgba(255,255,255,0.22)" strokeWidth="0.75" />
    <path d="M4.4 5.6 5.2 4h5.6l.8 1.6M6.6 11.5h2.8" stroke="#fff" strokeWidth="1.2" strokeLinecap="round" strokeLinejoin="round" />
    <rect x="2.9" y="6.1" width="4.4" height="3.7" rx="1.25" stroke="#fff" strokeWidth="1.15" />
    <rect x="8.7" y="6.1" width="4.4" height="3.7" rx="1.25" stroke="#fff" strokeWidth="1.15" />
    <path d="M7.3 7.4h1.4" stroke="#fff" strokeWidth="1.15" />
    <path d="M5.1 7.6v.6m5.8-.6v.6" stroke="#58A6FF" strokeWidth="1.25" strokeLinecap="round" />
  </>,
  "antigravity": (uid) => <>
    <defs>
      <linearGradient id={`agy-${uid}`} x1="3.4" y1="12.4" x2="12.6" y2="4" gradientUnits="userSpaceOnUse">
        <stop offset="0%" stopColor="#4285F4" />
        <stop offset="38%" stopColor="#34A853" />
        <stop offset="68%" stopColor="#FBBC04" />
        <stop offset="100%" stopColor="#EA4335" />
      </linearGradient>
    </defs>
    <rect x="0.75" y="0.75" width="14.5" height="14.5" rx="3.75" fill="#0B1020" stroke="rgba(255,255,255,0.24)" strokeWidth="0.75" />
    <path d="M3.4 12.4C4.5 7.6 6.1 3.9 8 3.9s3.5 3.7 4.6 8.5" stroke={`url(#agy-${uid})`} strokeWidth="1.9" strokeLinecap="round" />
    <path d="m6.4 10.6 1.6-1.65 1.6 1.65" stroke="#fff" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" />
  </>,
  "goose": () => <>
    <rect x="0.75" y="0.75" width="14.5" height="14.5" rx="3.75" fill="#2563EB" />
    <path d="M3.2 12.6c3.5-1.3 2.7-4.8 3.9-7.4a2.7 2.7 0 0 1 4.9 2.3c-.5.8-1.8 1.1-2.3 2.1-.5 1 0 2.1 1.2 3H3.2Z" fill="#fff" />
    <path d="m11.6 5.9 2 1.5-2.1.4Z" fill="#FBBF24" />
    <circle cx="10.3" cy="5.9" r="0.55" fill="#142A57" />
  </>,
  "qwen": () => <>
    <rect x="0.75" y="0.75" width="14.5" height="14.5" rx="3.75" fill="#6366F1" />
    <path d="M8 2.9 12.4 5.45v5.1L8 13.1 3.6 10.55v-5.1Z" stroke="#fff" strokeWidth="1.3" strokeLinejoin="round" />
    <path d="M8 5.3 10.35 9.4H5.65Z" fill="#fff" />
  </>,
  "mistral": () => <>
    <rect x="1.5" y="2.5" width="2.6" height="2.2" fill="#FFD800" />
    <rect x="11.9" y="2.5" width="2.6" height="2.2" fill="#FFD800" />
    <rect x="1.5" y="4.7" width="5.2" height="2.2" fill="#FFAF00" />
    <rect x="9.3" y="4.7" width="5.2" height="2.2" fill="#FFAF00" />
    <rect x="1.5" y="6.9" width="13" height="2.2" fill="#FF8205" />
    <rect x="1.5" y="9.1" width="2.6" height="2.2" fill="#FA500F" />
    <rect x="6.7" y="9.1" width="2.6" height="2.2" fill="#FA500F" />
    <rect x="11.9" y="9.1" width="2.6" height="2.2" fill="#FA500F" />
    <rect x="1.5" y="11.3" width="3.8" height="2.2" fill="#E10500" />
    <rect x="10.7" y="11.3" width="3.8" height="2.2" fill="#E10500" />
  </>,
  "auggie": () => <>
    <rect x="0.75" y="0.75" width="14.5" height="14.5" rx="3.75" fill="#7351D8" />
    <path d="M6.5 4H5.2c-.6 0-1 .4-1 1.1v1.4c0 .8-.4 1.3-1.1 1.5.7.2 1.1.7 1.1 1.5v1.4c0 .7.4 1.1 1 1.1h1.3m3-8h1.3c.6 0 1 .4 1 1.1v1.4c0 .8.4 1.3 1.1 1.5-.7.2-1.1.7-1.1 1.5v1.4c0 .7-.4 1.1-1 1.1H9.5" stroke="#fff" strokeWidth="1.3" strokeLinecap="round" strokeLinejoin="round" />
  </>,
  "cline": () => <>
    <rect x="0.75" y="0.75" width="14.5" height="14.5" rx="3.75" fill="#0F3441" stroke="rgba(255,255,255,0.22)" strokeWidth="0.75" />
    <path d="m3.7 7.5-1 1.7 1 1.7h8.6l1-1.7-1-1.7Z" fill="#DDFBFF" />
    <rect x="3.7" y="5.7" width="8.6" height="7" rx="2" fill="#DDFBFF" />
    <path d="M6.2 8.2v2m3.6-2v2" stroke="#0F3441" strokeWidth="1.4" strokeLinecap="round" />
    <circle cx="8" cy="4.1" r="1.25" fill="#5EE1F4" />
  </>,
  "kilo": () => <>
    <rect x="0.75" y="0.75" width="14.5" height="14.5" rx="3.75" fill="#FFDD00" />
    <path d="M3.4 3.4h1.3v1.3H6V6h1.3v1.3H6V6H4.7v1.3H3.4Zm5.3 0H10v1.3h1.3V6h1.3v1.3H8.7V6H10V4.7H8.7ZM3.4 8.7h1.3v2.6h2.6v1.3H3.4ZM10 8.7h2.6v3.9H8.7V10H10Zm0 1.3v1.3h1.3V10Z" fill="#18181B" fillRule="evenodd" />
  </>,
  "junie": () => <>
    <rect x="0.75" y="0.75" width="14.5" height="14.5" rx="3.75" fill="#161B19" stroke="rgba(255,255,255,0.22)" strokeWidth="0.75" />
    <path d="M6.45 3.35h3.1v3.1h-3.1Zm-3.1 3.1h3.1v3.1h-3.1Zm6.2 0h3.1v.7c0 3.75-1.9 5.5-5.5 5.5h-.7v-3.1h.7c1.65 0 2.4-.75 2.4-2.4Z" fill="#47E054" />
  </>,
  "kimi": () => <>
    <rect x="0.75" y="0.75" width="14.5" height="14.5" rx="3.75" fill="#16191E" stroke="rgba(255,255,255,0.22)" strokeWidth="0.75" />
    <path d="M9.6 3.4a4.8 4.8 0 1 0 3 8.1 4 4 0 0 1-3-8.1Z" fill="#fff" />
    <circle cx="11.6" cy="4.6" r="1.25" fill="#1783FF" />
  </>,
  "kiro": () => <>
    <rect x="0.75" y="0.75" width="14.5" height="14.5" rx="3.75" fill="#6D28D9" />
    <path d="M3.8 7.4a4.2 4.2 0 0 1 8.4 0v3.9c0 .6-.7.9-1.2.5l-1.2-1-1.3 1.1a.8.8 0 0 1-1 0l-1.3-1.1-1.2 1c-.5.4-1.2.1-1.2-.5Z" fill="#fff" />
    <circle cx="6.4" cy="7.4" r="0.72" fill="#6D28D9" />
    <circle cx="9.6" cy="7.4" r="0.72" fill="#6D28D9" />
  </>,
  "pi": () => <>
    <rect x="0.75" y="0.75" width="14.5" height="14.5" rx="3.75" fill="#7C3AED" />
    <path d="M3.8 6.3c.5-.8 1.2-1.1 2.3-1.1h6.1M6.4 5.2c-.1 2.5-.5 4.6-1.5 6.1M10 5.2c-.2 1.7-.4 3.3-.4 4.4 0 1.7 1.5 2.1 2.6.9" stroke="#fff" strokeWidth="1.45" strokeLinecap="round" strokeLinejoin="round" />
  </>,
  "demo": () => <>
    <path d="M6.4 1.8c.45 2.4 1.8 3.75 4.2 4.2-2.4.45-3.75 1.8-4.2 4.2-.45-2.4-1.8-3.75-4.2-4.2 2.4-.45 3.75-1.8 4.2-4.2Z" fill="#F59E0B" />
    <path d="M11.8 8.7c.3 1.45 1.05 2.2 2.5 2.5-1.45.3-2.2 1.05-2.5 2.5-.3-1.45-1.05-2.2-2.5-2.5 1.45-.3 2.2-1.05 2.5-2.5Z" fill="#FBBF24" />
  </>,
};

const gitMarks = {
  "github": () => <>
    <path fill="currentColor" d="M8 0C3.58 0 0 3.58 0 8c0 3.54 2.29 6.53 5.47 7.59.4.07.55-.17.55-.38 0-.19-.01-.82-.01-1.49-2.01.37-2.53-.49-2.69-.94-.09-.23-.48-.94-.82-1.13-.28-.15-.68-.52-.01-.53.63-.01 1.08.58 1.23.82.72 1.21 1.87.87 2.33.66.07-.52.28-.87.51-1.07-1.78-.2-3.64-.89-3.64-3.95 0-.87.31-1.59.82-2.15-.08-.2-.36-1.02.08-2.12 0 0 .67-.21 2.2.82.64-.18 1.32-.27 2-.27s1.36.09 2 .27c1.53-1.04 2.2-.82 2.2-.82.44 1.1.16 1.92.08 2.12.51.56.82 1.27.82 2.15 0 3.07-1.87 3.75-3.65 3.95.29.25.54.73.54 1.48 0 1.07-.01 1.93-.01 2.2 0 .21.15.46.55.38A8.01 8.01 0 0 0 16 8c0-4.42-3.58-8-8-8Z" />
  </>,
  "gitlab": () => <>
    <path fill="#E24329" d="M8 14.7 10.62 6.6H5.38Z" />
    <path fill="#FC6D26" d="M8 14.7 5.38 6.6H1.7Z" />
    <path fill="#FCA326" d="M1.7 6.6.9 9.05a.55.55 0 0 0 .2.62L8 14.7Z" />
    <path fill="#E24329" d="M1.7 6.6h3.68L3.8 1.74a.28.28 0 0 0-.53 0Z" />
    <path fill="#FC6D26" d="M8 14.7 10.62 6.6h3.68Z" />
    <path fill="#FCA326" d="m14.3 6.6.8 2.45a.55.55 0 0 1-.2.62L8 14.7Z" />
    <path fill="#E24329" d="M14.3 6.6h-3.68l1.58-4.86a.28.28 0 0 1 .53 0Z" />
  </>,
  "bitbucket": () => <>
    <path fill="#2684FF" d="M1.12 1.25a.5.5 0 0 0-.5.58l2.1 12.76a.68.68 0 0 0 .66.56h9.32a.5.5 0 0 0 .5-.42l2.18-12.9a.5.5 0 0 0-.5-.58Zm8.73 9.2H6.16l-1-5.24h5.62Z" fillRule="evenodd" />
  </>,
  "codeberg": () => <>
    <path fill="#2185D0" opacity="0.45" d="M8 1.6.7 14.4h14.6Z" />
    <path fill="#2185D0" d="M8 1.6 13.1 14.4H6.4l1.1-3.6L6.2 9.4Z" />
  </>,
  "azure-devops": () => <>
    <path fill="#0078D4" d="M15 3.65v8.4l-3.45 2.85-5.36-1.95v1.95L3.16 10.98l8.85.7V4.08ZM12.06 4.07 7.1 1v2.02L2.53 4.36 1.16 6.12v4l1.96.88V5.86Z" />
  </>,
  "gitea": () => <>
    <path fill="#609926" d="M1.6 4.6h10.6l-1.05 6.15a2.1 2.1 0 0 1-2.07 1.75H4.72a2.1 2.1 0 0 1-2.07-1.75Z" />
    <path stroke="#609926" strokeWidth="1.4" strokeLinecap="round" d="M12.1 5.6h1.05a1.55 1.55 0 0 1 0 3.1h-1.6" />
    <g stroke="#fff" strokeWidth="1" strokeLinecap="round">
      <path d="M5.4 6.4v3.6M5.4 8.2c1.6 0 2.6-.4 2.6-1.8" />
    </g>
    <circle cx="8" cy="6.2" r=".85" fill="#fff" />
  </>,
  "forgejo": () => <>
    <g fill="none" strokeWidth="1.8">
      <path stroke="#FF6600" d="M4.4 12.2V6a3.6 3.6 0 0 1 3.6-3.6H10" />
      <path stroke="#D40000" d="M4.4 12.2v-.4a3.6 3.6 0 0 1 3.6-3.6H10" />
      <circle stroke="#FF6600" cx="11.2" cy="2.4" r="1.2" />
      <circle stroke="#D40000" cx="11.2" cy="8.2" r="1.2" />
      <circle stroke="#D40000" cx="4.4" cy="13.4" r="1.2" />
    </g>
  </>,
  "gerrit": () => <>
    <rect x="1.75" y="1.75" width="12.5" height="12.5" rx="2.5" stroke="currentColor" strokeWidth="1.5" />
    <path stroke="#2E9E4E" strokeWidth="1.6" strokeLinecap="round" d="M4.6 5.6h3.2M6.2 4v3.2" />
    <path stroke="#D23B3B" strokeWidth="1.6" strokeLinecap="round" d="M8.2 10.6h3.2" />
  </>,
};

type GitHostIcon = keyof typeof gitMarks;
export const ALL_AGENT_BRANDS = Object.freeze(Object.keys(agentMarks) as AgentBrandId[]);
export const ALL_GIT_HOST_ICONS = Object.freeze(Object.keys(gitMarks) as GitHostIcon[]);

interface IconProps {
  size?: number;
  className?: string;
  label?: string;
}

export function AgentBrandIcon({ brand, size = 16, className = "shrink-0", label }: IconProps & { brand: AgentBrandId }) {
  const id = useId();
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="none" className={className}
      role={label ? "img" : undefined} aria-label={label} aria-hidden={!label} data-brand={brand}>
      {agentMarks[brand](id)}
    </svg>
  );
}

function isGitHostIcon(key: string): key is GitHostIcon {
  return Object.hasOwn(gitMarks, key);
}

export function GitHostBrandIcon({ icon, size = 15, className = "shrink-0", label }: IconProps & { icon: string }) {
  const key = GIT_HOST_CATALOG.find((host) => host.id === icon)?.icon ?? icon;
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="none" className={className}
      role={label ? "img" : undefined} aria-label={label} aria-hidden={!label} data-host={key}>
      {isGitHostIcon(key) ? gitMarks[key]() : (
        <g stroke="currentColor" strokeWidth="1.5" strokeLinecap="round">
          <circle cx="4.5" cy="3.75" r="1.5" /><circle cx="4.5" cy="12.25" r="1.5" /><circle cx="11.5" cy="6.5" r="1.5" />
          <path d="M4.5 5.25v5.5M11.5 8c0 2-2.5 2.5-7 2.75" />
        </g>
      )}
    </svg>
  );
}
