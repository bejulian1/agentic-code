import type { createApi } from "./api.ts";
import { detectStackIcon } from "./navigation.ts";

/** Icons offered in Prosjektikon-velgeren, in display order. */
export const PROJECT_ICON_CHOICES = [
  "react", "nextjs", "vite", "typescript", "nodejs", "python", "rust", "go", "svelte", "vue", "electron", "tailwindcss",
  "docker", "postgresql", "sqlite", "supabase", "vercel", "cloudflare", "stripe", "figma", "linear", "notion", "openai", "anthropic",
] as const;

/** Looks at the project root (and package.json) to pick a stack icon, or null for the monogram. */
export async function detectProjectIcon(client: Pick<ReturnType<typeof createApi>, "listWorkspaceFiles" | "readWorkspaceFile">, projectId: string) {
  const entries = await client.listWorkspaceFiles(projectId, "");
  const names = entries.map((entry) => entry.name);
  let packageJson: string | null = null;
  if (names.includes("package.json")) {
    try { packageJson = (await client.readWorkspaceFile(projectId, "package.json")).text ?? null; } catch { /* unreadable */ }
  }
  return detectStackIcon(names, packageJson);
}
