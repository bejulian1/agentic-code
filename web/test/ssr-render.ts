/**
 * Loads `.tsx` components through Vite's SSR module graph (JSX, CSS imports and all) and renders them to static
 * markup, so component tests exercise real render output instead of grepping source. Not a test file itself.
 */
import { fileURLToPath } from "node:url";
import { createElement, type ComponentType } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createServer, type ViteDevServer } from "vite";

let server: Promise<ViteDevServer> | null = null;

function ssrServer() {
  server ??= createServer({
    configFile: false,
    root: fileURLToPath(new URL("../", import.meta.url)),
    logLevel: "error",
    appType: "custom",
    server: { middlewareMode: true, hmr: false, ws: false },
    optimizeDeps: { noDiscovery: true, include: [] },
  });
  return server;
}

/** Imports a module from `web/` by its root path, e.g. `/src/components/QueueSteerBar.tsx`. */
export async function loadModule<T = Record<string, unknown>>(path: string): Promise<T> {
  return (await (await ssrServer()).ssrLoadModule(path)) as T;
}

export function render<P extends object>(component: ComponentType<P>, props: P) {
  return renderToStaticMarkup(createElement(component, props));
}

/**
 * Call from `after()` so the test process can exit. Components may start lazy imports while rendering (KaTeX's
 * stylesheet, for one); wait until the SSR module graph stops growing so none is cut off by the shutdown.
 */
export async function closeSsr() {
  const current = server;
  server = null;
  if (!current) return;
  const instance = await current;
  const size = () => instance.environments.ssr.moduleGraph.idToModuleMap.size;
  for (let stable = 0, last = size(), rounds = 0; stable < 3 && rounds < 60; rounds++) {
    await new Promise((resolve) => setTimeout(resolve, 50));
    const now = size();
    stable = now === last ? stable + 1 : 0;
    last = now;
  }
  await instance.close();
}
