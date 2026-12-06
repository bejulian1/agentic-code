import { useEffect, useId, useState } from "react";
import type { KeyboardEvent, ReactNode } from "react";
import {
  Box, CircleDot, Command, FileDiff, Folder, FolderOpen, FolderTree, GitBranch, GitPullRequest, Info, Keyboard, LayoutPanelTop, MessageSquare, MessageSquareText,
  Play, Search, SquareTerminal, SunMoon, WandSparkles,
} from "lucide-react";
import type { AgentStatus, Project, Thread, ThreadSearchResult } from "../../../shared/protocol.ts";
import { api } from "../lib/api.ts";
import { bindingFor, COMMANDS, keyLabel, type CommandId, type Keybindings } from "../lib/keybindings.ts";
import { BrandBadge, ModalFrame } from "./SettingsModal.tsx";
import type { RenderAgentIcon } from "./SettingsModal.tsx";

export const paletteGroups = ["Handlinger", "Tråder", "Prosjekter", "Agenter"] as const;
export type PaletteGroup = typeof paletteGroups[number];

export interface PaletteItem {
  id: string;
  group: PaletteGroup;
  label: string;
  detail?: string;
  keywords?: readonly string[];
}

function normalizeSearch(value: string) {
  return value.toLocaleLowerCase("nb").normalize("NFKD").replace(/\p{M}/gu, "").replace(/ø/g, "o").replace(/æ/g, "ae");
}

export function filterPaletteItems<T extends PaletteItem>(items: readonly T[], query: string): T[] {
  const words = normalizeSearch(query).trim().split(/\s+/).filter(Boolean);
  const grouped = paletteGroups.flatMap((group) => items.filter((item) => item.group === group));
  if (!words.length) return grouped;
  return grouped.filter(({ label, detail, group, keywords }) => {
    const searchable = normalizeSearch([label, detail, group, ...(keywords ?? [])].join(" "));
    return words.every((word) => searchable.includes(word));
  });
}

const actions = [
  { id: "projects", label: "Bytt prosjekt…", keywords: ["prosjekt", "project", "mappe", "velg"], icon: FolderOpen },
  { id: "setup", label: "Sett opp flere agenter…", keywords: ["installasjon", "setup", "oppsett"], icon: WandSparkles },
  { id: "usage", label: "Bruk", keywords: ["tokens", "usage"], icon: Command },
  { id: "toggle-theme", label: "Bytt tema", keywords: ["lys", "mørk", "theme"], icon: SunMoon },
  { id: "details", label: "Tråddetaljer og lineage", keywords: ["underagenter", "lineage", "details"], icon: Info, thread: true },
  { id: "workspace", label: "Åpne arbeidsområde og Git", keywords: ["git", "gren", "commit", "push", "worktree"], icon: LayoutPanelTop, project: true },
  { id: "scripts", label: "Prosjektskript", keywords: ["kjør", "script", "handling"], icon: Play, project: true },
  { id: "prs", label: "Pull requests", keywords: ["pr", "github", "gjennomgang"], icon: GitPullRequest, project: true },
  { id: "issues", label: "GitHub-saker", keywords: ["issues", "saker", "github"], icon: CircleDot, project: true },
] as const;
const commandIcons: Partial<Record<CommandId, ReactNode>> = {
  "git-panel": <GitBranch size={16} />, diff: <FileDiff size={16} />, files: <FolderTree size={16} />, terminal: <SquareTerminal size={16} />,
};
export type PaletteActionId = typeof actions[number]["id"] | CommandId;

export interface CommandPaletteProps {
  open: boolean;
  threads: readonly Thread[];
  projects: readonly Project[];
  agents: readonly AgentStatus[];
  settingsKeybindings?: Keybindings;
  hasProject?: boolean;
  hasThread?: boolean;
  canShowDetails?: boolean;
  onClose: () => void;
  onAction: (action: PaletteActionId) => void;
  onSelectThread: (threadId: string) => void;
  onSelectProject: (projectId: string) => void;
  onSelectAgent: (agentId: string) => void;
  renderAgentIcon?: RenderAgentIcon;
}

interface CommandItem extends PaletteItem {
  icon?: ReactNode;
  run: () => void;
}

export function CommandPalette({ open, onClose, ...props }: CommandPaletteProps) {
  return (
    <ModalFrame open={open} onClose={onClose} title="Kommandopalett" widthClass="max-w-xl" header={false}>
      <PaletteSearch {...props} onClose={onClose} />
    </ModalFrame>
  );
}

function PaletteSearch({
  threads, projects, agents, renderAgentIcon, settingsKeybindings, hasProject, hasThread, canShowDetails, onClose, onAction, onSelectThread, onSelectProject, onSelectAgent,
}: Omit<CommandPaletteProps, "open">) {
  const [query, setQuery] = useState("");
  const [cursor, setCursor] = useState(0);
  const listId = useId();
  const [matches, setMatches] = useState<ThreadSearchResult[]>([]);
  const projectNames = new Map(projects.map(({ id, name }) => [id, name]));
  const commands: CommandItem[] = [
    ...actions.filter((action) => (!("thread" in action) || hasThread && canShowDetails !== false) && (!("project" in action) || hasProject))
      .map(({ id, label, icon: Icon, ...rest }): CommandItem => ({
        id, group: "Handlinger", label, keywords: "keywords" in rest ? rest.keywords : undefined, icon: <Icon size={16} />, run: () => onAction(id),
      })),
    ...COMMANDS.filter(command => command.id !== "palette"
      && (command.scope !== "project" || hasProject) && (command.scope !== "thread" || hasThread)).map((command): CommandItem => ({
      id: command.id, group: "Handlinger", label: command.label, detail: keyLabel(bindingFor(command, settingsKeybindings)),
      icon: commandIcons[command.id] ?? <Keyboard size={16} />, run: () => onAction(command.id),
    })),
    // Message hits from the server search, for threads whose title does not already match.
    ...matches.filter(({ thread }) => !thread.archived).map(({ thread, matches: hits }): CommandItem => ({
      id: `search/${thread.id}`, group: "Tråder", label: thread.title || "Ny tråd", detail: hits[0]?.snippet ?? projectNames.get(thread.projectId),
      keywords: [query], icon: <MessageSquareText size={16} />, run: () => onSelectThread(thread.id),
    })),
    ...threads.filter((thread) => !thread.archived).map((thread): CommandItem => ({
      id: thread.id, group: "Tråder", label: thread.title, detail: projectNames.get(thread.projectId),
      icon: <MessageSquare size={16} />, run: () => onSelectThread(thread.id),
    })),
    ...projects.filter((project) => !project.archived).map((project): CommandItem => ({
      id: project.id, group: "Prosjekter", label: project.name, detail: project.path,
      icon: <Folder size={16} />, run: () => onSelectProject(project.id),
    })),
    ...agents.filter(({ ready, installed }) => ready || installed).map((agent): CommandItem => ({
      id: agent.id, group: "Agenter", label: agent.name, keywords: [agent.brand, agent.id],
      icon: renderAgentIcon?.(agent.brand, 16) ?? <BrandBadge name={agent.name} accent={agent.accent} />,
      run: () => onSelectAgent(agent.id),
    })),
  ];
  useEffect(() => {
    const term = query.trim();
    if (term.length < 3) { setMatches([]); return; }
    const controller = new AbortController();
    const timer = setTimeout(() => {
      void api.searchThreads(term, undefined, controller.signal).then(setMatches).catch(() => {});
    }, 180);
    return () => { clearTimeout(timer); controller.abort(); };
  }, [query]);

  const titled = new Set(filterPaletteItems(commands.filter((item) => item.group === "Tråder" && !item.id.startsWith("search/")), query).map((item) => item.id));
  const visible = filterPaletteItems(commands, query).filter((item) => !item.id.startsWith("search/") || !titled.has(item.id.slice(7)));
  const active = Math.min(cursor, visible.length - 1);

  function execute(item: CommandItem) {
    onClose();
    requestAnimationFrame(item.run);
  }

  function onKeyDown(event: KeyboardEvent<HTMLInputElement>) {
    if (event.nativeEvent.isComposing || visible.length === 0) return;
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      const next = (active + (event.key === "ArrowDown" ? 1 : visible.length - 1)) % visible.length;
      setCursor(next);
      document.getElementById(`${listId}-${next}`)?.scrollIntoView({ block: "nearest" });
    } else if (event.key === "Enter") {
      event.preventDefault();
      execute(visible[active]);
    }
  }

  let index = -1;
  return (
    <div className="flex min-h-0 flex-col">
      <label className="sticky top-0 z-10 flex items-center gap-2.5 border-b border-border bg-surface px-4 py-1">
        <Search size={18} className="shrink-0 text-muted" aria-hidden="true" />
        <span className="sr-only">Søk i kommandopaletten</span>
        <input data-modal-initial type="search" role="combobox" aria-autocomplete="list" aria-expanded="true"
          aria-controls={listId} aria-activedescendant={active >= 0 ? `${listId}-${active}` : undefined} autoComplete="off"
          className="min-w-0 flex-1 rounded-md bg-transparent px-2 py-2.5 text-sm placeholder:text-muted focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring focus-visible:outline-none"
          placeholder="Søk etter handlinger, tråder, meldinger, prosjekter og agenter" value={query}
          onChange={(event) => { setQuery(event.target.value); setCursor(0); }} onKeyDown={onKeyDown} />
        <kbd className="shrink-0 rounded border border-border bg-raised px-1.5 py-0.5 font-mono text-xs text-muted">Esc</kbd>
      </label>
      <div role="listbox" id={listId} aria-label="Søkeresultater" className="max-h-[min(60dvh,30rem)] overflow-y-auto p-2">
        {paletteGroups.map((group) => {
          const entries = visible.filter((item) => item.group === group);
          if (entries.length === 0) return null;
          return (
            <div key={group} role="group" aria-label={group} className="mb-1.5 last:mb-0">
              <p aria-hidden="true" className="px-2 py-1.5 text-xs font-semibold text-muted">{group}</p>
              {entries.map((item) => {
                const current = ++index;
                return (
                  <div key={item.id} role="option" id={`${listId}-${current}`} aria-selected={active === current}
                    className={`flex min-w-0 cursor-pointer items-center gap-2.5 rounded-md px-2 py-1.5 text-sm ${active === current ? "bg-raised" : ""}`}
                    onPointerMove={() => setCursor(current)}
                    onMouseDown={(event) => event.preventDefault()} onClick={() => execute(item)}>
                    <span aria-hidden="true" className="grid size-8 shrink-0 place-items-center text-muted">{item.icon ?? <Box size={16} />}</span>
                    <span className="min-w-0 flex-1 truncate font-medium">{item.label}</span>
                    {item.detail && <span className="max-w-[40%] truncate text-xs text-muted">{item.detail}</span>}
                  </div>
                );
              })}
            </div>
          );
        })}
      </div>
      {visible.length === 0 && <p role="status" className="px-4 pb-4 pt-1 text-sm text-muted">Ingen treff.</p>}
    </div>
  );
}

export default CommandPalette;
