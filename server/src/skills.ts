import { lstat, readdir, readFile, realpath } from "node:fs/promises";
import { homedir } from "node:os";
import { join, sep } from "node:path";
import type { Skill } from "../../shared/protocol.ts";

const projectFolders = [".gemini/skills", ".agents/skills", ".agent/skills", ".claude/skills"];
const globalFolders = [".gemini/config/skills", ".agents/skills", ".claude/skills"];

function scalar(value: string) {
  const trimmed = value.trim();
  if (trimmed.startsWith('"') && trimmed.endsWith('"')) {
    try { return JSON.parse(trimmed) as string; } catch { return trimmed.slice(1, -1); }
  }
  if (trimmed.startsWith("'") && trimmed.endsWith("'")) return trimmed.slice(1, -1).replaceAll("''", "'");
  return trimmed.replace(/\s+#.*$/, "");
}

export function skillFrontmatter(content: string, fallbackName: string) {
  const block = /^\uFEFF?---[ \t]*\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/.exec(content)?.[1];
  const lines = block?.split(/\r?\n/) ?? [];
  let name = fallbackName;
  let description = "";
  for (let i = 0; i < lines.length; i++) {
    const field = /^(name|description):[ \t]*(.*)$/.exec(lines[i]);
    if (!field) continue;
    let value = field[2];
    if (/^[>|][+-]?$/.test(value)) {
      const chunks = [];
      while (i + 1 < lines.length && (!lines[i + 1] || /^[ \t]/.test(lines[i + 1]))) chunks.push(lines[++i].trim());
      value = chunks.join(value.startsWith(">") ? " " : "\n").trim();
    } else {
      value = scalar(value);
    }
    if (field[1] === "name" && value) name = value;
    if (field[1] === "description") description = value;
  }
  return { name: name.slice(0, 256), description: description.slice(0, 4_096) };
}

export async function discoverSkills(project: string | undefined, disabled: readonly string[], home = homedir()): Promise<Skill[]> {
  const sources = [
    ...(project ? projectFolders.map(folder => ({ root: project, folder, scope: "project" as const })) : []),
    ...globalFolders.map(folder => ({ root: home, folder, scope: "global" as const })),
  ];
  const ignored = new Set(disabled);
  const skills = new Map<string, Skill>();
  for (const { root, folder, scope } of sources) {
    const directory = join(root, folder);
    const entries = await readdir(directory, { withFileTypes: true }).catch(() => []);
    for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name, "nb")).slice(0, 1_000)) {
      if (!entry.isDirectory() && !entry.isSymbolicLink()) continue;
      try {
        const path = join(directory, entry.name, "SKILL.md");
        const [actual, base] = await Promise.all([realpath(path), realpath(root)]);
        if (!actual.startsWith(base + sep) || skills.has(actual)) continue;
        const info = await lstat(actual);
        if (!info.isFile() || info.size > 128 * 1024) continue;
        const metadata = skillFrontmatter(await readFile(actual, "utf8"), entry.name);
        skills.set(actual, { id: actual, path, scope, ...metadata, enabled: !ignored.has(actual) });
      } catch {
        // Files may disappear during discovery.
      }
    }
  }
  return [...skills.values()];
}
