// Mermaid diagrams for ```mermaid fences. Mermaid is large, so it loads on first use through a
// dynamic import that Vite splits into its own chunk; nothing is fetched from the network.
// securityLevel "strict" sanitises labels and disables click handlers and HTML in nodes.

export type MermaidScheme = "light" | "dark";
export type MermaidResult = { ok: true; svg: string } | { ok: false; error: string };

export function isMermaidLanguage(lang: string) {
  const id = lang.trim().split(/[\s{]/)[0].replace(/^language-/i, "").toLowerCase();
  return id === "mermaid" || id === "mmd";
}

/** Colours that match the obsidian (dark) and paper (light) themes. Mermaid needs literal colours. */
export function mermaidConfig(scheme: MermaidScheme) {
  const dark = scheme === "dark";
  return {
    startOnLoad: false,
    securityLevel: "strict" as const,
    theme: "base" as const,
    look: "classic" as const,
    fontFamily: "Inter, Geist, system-ui, sans-serif",
    htmlLabels: false,
    flowchart: { htmlLabels: false, curve: "basis" as const, padding: 12 },
    themeVariables: dark ? {
      darkMode: true, background: "#111114", fontSize: "13px", dropShadow: "none",
      primaryColor: "#1c1c21", primaryTextColor: "#f4f4f5", primaryBorderColor: "#3f3f48",
      secondaryColor: "#172036", secondaryTextColor: "#e4e4e7", secondaryBorderColor: "#2f4a7a",
      tertiaryColor: "#16161a", tertiaryTextColor: "#e4e4e7", tertiaryBorderColor: "#33333b",
      lineColor: "#7a7a85", textColor: "#e4e4e7", mainBkg: "#1c1c21", nodeBorder: "#3f3f48",
      clusterBkg: "#141418", clusterBorder: "#2c2c33", edgeLabelBackground: "#111114", titleColor: "#f4f4f5",
      noteBkgColor: "#262217", noteTextColor: "#f4f4f5", noteBorderColor: "#5c4a1f",
      actorBkg: "#1c1c21", actorBorder: "#3f3f48", actorTextColor: "#f4f4f5", signalColor: "#a1a1aa", signalTextColor: "#e4e4e7",
      git0: "#3b82f6", git1: "#34d399", git2: "#fbbf24", git3: "#fb8a6a",
    } : {
      darkMode: false, background: "#ffffff", fontSize: "13px", dropShadow: "none",
      primaryColor: "#f4f4f6", primaryTextColor: "#09090b", primaryBorderColor: "#c9c9d1",
      secondaryColor: "#eef3fe", secondaryTextColor: "#1f2937", secondaryBorderColor: "#a9c1f5",
      tertiaryColor: "#fafafb", tertiaryTextColor: "#27272a", tertiaryBorderColor: "#dcdce2",
      lineColor: "#71717a", textColor: "#27272a", mainBkg: "#f4f4f6", nodeBorder: "#c9c9d1",
      clusterBkg: "#fafafb", clusterBorder: "#e0e0e6", edgeLabelBackground: "#ffffff", titleColor: "#09090b",
      noteBkgColor: "#fff8e6", noteTextColor: "#27272a", noteBorderColor: "#e8c46a",
      actorBkg: "#f4f4f6", actorBorder: "#c9c9d1", actorTextColor: "#09090b", signalColor: "#52525b", signalTextColor: "#27272a",
      git0: "#2563eb", git1: "#047857", git2: "#b45309", git3: "#c2410c",
    },
  };
}

/** The first meaningful lines of a Mermaid error, without the long token dump. */
export function summarizeMermaidError(error: unknown): string {
  const message = error instanceof Error ? error.message : typeof error === "string" ? error : "";
  const lines = message.split(/\r?\n/).map((line) => line.trimEnd()).filter((line) => line.trim() && !/^-*\^$/.test(line.trim()));
  const summary = lines.slice(0, 2).join(" · ").replace(/\s+/g, " ").trim();
  if (!summary) return "Ukjent syntaksfeil.";
  return summary.length > 220 ? `${summary.slice(0, 217)}…` : summary;
}

type MermaidApi = typeof import("mermaid")["default"];
let loading: Promise<MermaidApi> | null = null;
let queue: Promise<unknown> = Promise.resolve();
let counter = 0;
const cache = new Map<string, MermaidResult>();

function load() {
  loading ??= import("mermaid").then((module) => module.default).catch((error: unknown) => {
    loading = null;
    throw error;
  });
  return loading;
}

/** The cached result for a diagram, if it has already been drawn in this scheme. */
export function cachedMermaid(code: string, scheme: MermaidScheme) {
  return cache.get(`${scheme}\n${code}`);
}

/**
 * Draws a diagram as SVG. Renders run one at a time because Mermaid keeps one global
 * configuration; the theme is set right before each render.
 */
export function renderMermaid(code: string, scheme: MermaidScheme): Promise<MermaidResult> {
  const key = `${scheme}\n${code}`;
  const cached = cache.get(key);
  if (cached) return Promise.resolve(cached);
  const task = queue.then(async (): Promise<MermaidResult> => {
    const again = cache.get(key);
    if (again) return again;
    const id = `agentic-mermaid-${++counter}`;
    let result: MermaidResult;
    try {
      const mermaid = await load();
      mermaid.initialize(mermaidConfig(scheme));
      await mermaid.parse(code);
      const { svg } = await mermaid.render(id, code);
      result = { ok: true, svg };
    } catch (error) {
      result = { ok: false, error: summarizeMermaidError(error) };
    } finally {
      // A failed render can leave its scratch element behind.
      if (typeof document !== "undefined") for (const stray of [id, `d${id}`]) document.getElementById(stray)?.remove();
    }
    if (cache.size >= 60) cache.delete(cache.keys().next().value as string);
    cache.set(key, result);
    return result;
  });
  queue = task.catch(() => {});
  return task;
}
