/** Back/forward thread history, sidebar width and other small pure helpers for the workspace shell. */

export interface History { entries: string[]; index: number }

export const emptyHistory: History = { entries: [], index: -1 };
const MAX_HISTORY = 100;

/** Records a visit. Visiting the current entry is a no-op; visiting after going back drops the forward stack. */
export function visit(history: History, id: string): History {
  if (history.entries[history.index] === id) return history;
  const entries = [...history.entries.slice(0, history.index + 1), id].slice(-MAX_HISTORY);
  return { entries, index: entries.length - 1 };
}

/** Moves back (-1) or forward (+1), skipping entries that no longer exist. */
export function travel(history: History, delta: -1 | 1, exists: (id: string) => boolean = () => true): History {
  let index = history.index + delta;
  while (index >= 0 && index < history.entries.length && !exists(history.entries[index])) index += delta;
  return index >= 0 && index < history.entries.length ? { ...history, index } : history;
}

export function canTravel(history: History, delta: -1 | 1, exists: (id: string) => boolean = () => true) {
  return travel(history, delta, exists) !== history;
}

export const SIDEBAR_WIDTH = { min: 216, max: 420, default: 264 } as const;

export function clampSidebarWidth(width: number) {
  return Math.round(Math.min(SIDEBAR_WIDTH.max, Math.max(SIDEBAR_WIDTH.min, Number.isFinite(width) ? width : SIDEBAR_WIDTH.default)));
}

/** Arrow keys move a separator by 16 px (Shift: 64 px); Home and End jump to the limits. */
export function separatorKey(key: string, shift: boolean, value: number, limits: { min: number; max: number }, direction: 1 | -1 = 1) {
  const step = shift ? 64 : 16;
  if (key === "ArrowRight") return value + step * direction;
  if (key === "ArrowLeft") return value - step * direction;
  if (key === "Home") return direction === 1 ? limits.min : limits.max;
  if (key === "End") return direction === 1 ? limits.max : limits.min;
  return null;
}

/**
 * The stack icon for a project from the names in its root folder. Frameworks win over languages,
 * so a Vite + React app gets React rather than TypeScript. Returns null when nothing is recognised.
 */
export function detectStackIcon(names: readonly string[], packageJson?: string | null): string | null {
  const files = new Set(names.map((name) => name.toLowerCase()));
  const has = (...candidates: string[]) => candidates.some((name) => files.has(name));
  let dependencies: Record<string, unknown> = {};
  if (packageJson) {
    try {
      const parsed = JSON.parse(packageJson) as { dependencies?: Record<string, unknown>; devDependencies?: Record<string, unknown> };
      dependencies = { ...parsed.dependencies, ...parsed.devDependencies };
    } catch { /* ignore malformed package.json */ }
  }
  const uses = (name: string) => Object.hasOwn(dependencies, name);
  if (uses("next") || has("next.config.js", "next.config.mjs", "next.config.ts")) return "nextjs";
  if (uses("electron")) return "electron";
  if (uses("svelte") || uses("@sveltejs/kit") || has("svelte.config.js")) return "svelte";
  if (uses("vue") || uses("nuxt")) return "vue";
  if (uses("react") || uses("react-dom")) return "react";
  if (uses("vite") || has("vite.config.ts", "vite.config.js", "vite.config.mjs")) return "vite";
  if (uses("tailwindcss") || has("tailwind.config.js", "tailwind.config.ts")) return "tailwindcss";
  if (has("cargo.toml")) return "rust";
  if (has("go.mod")) return "go";
  if (has("pyproject.toml", "requirements.txt", "setup.py", "pipfile")) return "python";
  if (uses("typescript") || has("tsconfig.json")) return "typescript";
  if (has("package.json")) return "nodejs";
  if (has("dockerfile", "docker-compose.yml", "compose.yaml")) return "docker";
  return null;
}

/** «1m 50s», «12m», «2t 5m»: compact elapsed time for live subagent rows. */
export function formatElapsed(ms: number) {
  const seconds = Math.max(0, Math.floor(ms / 1000));
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return seconds % 60 && minutes < 10 ? `${minutes}m ${seconds % 60}s` : `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  return minutes % 60 ? `${hours}t ${minutes % 60}m` : `${hours}t`;
}

export interface FindHit { itemId: string; occurrence: number }

/** Every case-insensitive occurrence of `query` in each item's text, in timeline order. */
export function findHits(items: readonly { id: string; text: string }[], query: string): FindHit[] {
  const term = query.trim().toLocaleLowerCase("nb-NO");
  if (!term) return [];
  const hits: FindHit[] = [];
  for (const item of items) {
    const text = item.text.toLocaleLowerCase("nb-NO");
    let occurrence = 0;
    for (let at = text.indexOf(term); at >= 0 && hits.length < 2000; at = text.indexOf(term, at + term.length)) {
      hits.push({ itemId: item.id, occurrence: occurrence++ });
    }
  }
  return hits;
}
