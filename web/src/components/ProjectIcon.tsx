import type { Project } from "../../../shared/protocol.ts";

import { hasSiteOrStackIcon, SiteOrStackIcon } from "./BrandIcons.tsx";

/** Up to two letters taken from the words (or the start) of a project name. */
export function projectInitials(name: string): string {
  const words = name.normalize("NFKC").split(/[^\p{L}\p{N}]+/u).filter(Boolean);
  if (!words.length) return "?";
  const letters = words.length === 1 ? [...words[0]].slice(0, 2) : [[...words[0]][0], [...words[1]][0]];
  return letters.join("").toLocaleUpperCase("nb");
}

/** A stable hue per project name, so a project keeps its tile colour across sessions. */
export function projectHue(name: string): number {
  let hash = 0;
  for (const char of name) hash = (hash * 31 + char.codePointAt(0)!) >>> 0;
  return hash % 360;
}

export function ProjectIcon({ project, name, size = 16, className = "" }: {
  project?: Pick<Project, "name" | "color" | "icon"> | null;
  name?: string;
  size?: number;
  className?: string;
}) {
  // Monochrome marks (Rust, Vercel, Next.js …) draw in currentColor, so pin it to the foreground on every theme.
  if (project?.icon && hasSiteOrStackIcon(project.icon)) return <SiteOrStackIcon name={project.icon} size={size} className={`shrink-0 text-foreground ${className}`} />;
  const label = project?.name ?? name ?? "";
  if (!label) {
    return <span aria-hidden="true" style={{ width: size, height: size }}
      className={`inline-block shrink-0 rounded-[4px] border border-dashed border-border-strong ${className}`} />;
  }
  const hue = projectHue(label);
  const tint = project?.color || `hsl(${hue} 62% 52%)`;
  return (
    <span aria-hidden="true" data-project-icon=""
      style={{
        width: size, height: size, fontSize: Math.max(7, Math.round(size * 0.5)),
        color: tint, backgroundColor: `color-mix(in oklab, ${tint} 16%, transparent)`,
        boxShadow: `inset 0 0 0 1px color-mix(in oklab, ${tint} 30%, transparent)`,
      }}
      className={`inline-grid shrink-0 place-items-center rounded-[4px] font-semibold leading-none tracking-tight select-none ${className}`}>
      {projectInitials(label)}
    </span>
  );
}
