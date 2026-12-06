import { shortcutHint } from "../lib/keybindings.ts";
import { threadCopyTargets } from "../lib/sidebar-model.ts";
import { legacyOverridesV2 } from "./settings/keybindings-v2-model.ts";
import { buildSnoozeMenu, normalizeSnoozeRules } from "./settings/threads-settings-model.ts";
import { ThreadTitleMenu, threadTitleMenu, TitleRenameField, type TitleMenuEntry } from "./ThreadTitleMenu.tsx";
import { useEffect, useId, useRef, useState, type ReactNode, type RefObject } from "react";
import {
  ArchiveRestore, Check, ChevronDown, Ellipsis, Link2, Monitor, Moon, PanelBottom, PanelLeft, PanelRight, PanelTopOpen,
  Pin, Play, Plus, Settings, Sparkles, SquarePen, Sun, Trash2,
} from "lucide-react";
import { isIndefiniteSnooze, type ThemeMode, type Thread } from "../../../shared/protocol.ts";
import { useAppStore } from "../state/store.tsx";
import { ProjectIcon } from "./ProjectIcon.tsx";

export interface TopBarProps {
  sidebarOpen: boolean;
  usageOpen?: boolean;
  onRegenerateTitle: (thread: Thread) => Promise<unknown>;
  onToggleSidebar: () => void;
  gitPanelOpen?: boolean;
  onToggleGitPanel: () => void;
  /** Floating «Tråddetaljer og lineage» card. */
  detailsOpen?: boolean;
  onToggleDetails?: () => void;
  /** Number of running child agents, shown on the details toggle. */
  liveChildren?: number;
  onOpenLinkReview: (thread: Thread) => void;
  onDeleteThread?: (thread: Thread) => void | Promise<void>;
  onRunProjectAction: (id: string) => Promise<void>;
  runningActionId: string | null;
  onNewThread?: () => void;
  onOpenProjectSettings?: () => void;
  /** Opens Settings › Tråder to customize snooze options. */
  onOpenSnoozeSettings?: () => void;
  /** «Bunnterminal»: the interactive shell under the composer. */
  bottomTerminalOpen?: boolean;
  onToggleBottomTerminal?: () => void;
  /** «Finn i tråd» from the title menu. */
  onFindInThread?: () => void;
  /** «Ny tråd på <branch>» from the title menu. */
  onNewThreadOnBranch?: (thread: Thread, branch: string | null) => void;
  notify?: (message: string) => void;
}

const themes = [
  { mode: "system", label: "System", icon: Monitor },
  { mode: "light", label: "Lyst", icon: Sun },
  { mode: "dark", label: "Mørkt", icon: Moon },
] satisfies Array<{ mode: ThemeMode; label: string; icon: typeof Monitor }>;

const iconButton = "inline-flex h-8 shrink-0 items-center justify-center gap-0.5 rounded-md px-1.5 text-muted hover:bg-hover hover:text-foreground aria-expanded:bg-hover aria-expanded:text-foreground aria-pressed:bg-raised aria-pressed:text-foreground disabled:opacity-40";
const menuClass = "absolute top-full right-0 z-30 mt-1.5 max-h-[calc(100dvh-4rem)] w-60 overflow-y-auto rounded-xl border border-border bg-surface p-1 shadow-popover";

function MenuAction({
  children, onClick, disabled, danger, title,
}: { children: ReactNode; onClick: () => void; disabled?: boolean; danger?: boolean; title?: string }) {
  return (
    <button type="button" onClick={onClick} disabled={disabled} title={title}
      className={`flex w-full items-center gap-2.5 rounded-md px-2.5 py-1.5 text-left text-[0.8125rem] hover:bg-hover disabled:opacity-40 ${danger ? "text-danger" : ""}`}>
      {children}
    </button>
  );
}

/** A small disclosure menu that closes on outside clicks, focus loss and Escape. */
function useMenu(): [boolean, (open: boolean) => void, RefObject<HTMLDivElement | null>, RefObject<HTMLButtonElement | null>] {
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!open) return;
    root.current?.querySelector<HTMLButtonElement>("[data-overflow] button:not(:disabled)")?.focus();
    function outside(event: PointerEvent) {
      if (!root.current?.contains(event.target as Node)) setOpen(false);
    }
    document.addEventListener("pointerdown", outside);
    return () => document.removeEventListener("pointerdown", outside);
  }, [open]);
  return [open, setOpen, root, trigger];
}

function Menu({ label, icon, open, setOpen, root, trigger, children, disabled }: {
  label: string; icon: ReactNode; open: boolean; setOpen: (open: boolean) => void; disabled?: boolean;
  root: RefObject<HTMLDivElement | null>; trigger: RefObject<HTMLButtonElement | null>; children: ReactNode;
}) {
  const id = useId();
  return (
    <div ref={root} className="relative shrink-0" data-shortcut-scope=""
      onBlur={(event) => {
        if (event.relatedTarget && !event.currentTarget.contains(event.relatedTarget)) setOpen(false);
      }}
      onKeyDown={(event) => {
        if (event.key !== "Escape" || !open) return;
        event.preventDefault();
        event.stopPropagation();
        setOpen(false);
        trigger.current?.focus();
      }}>
      <button ref={trigger} type="button" className={iconButton} onClick={() => setOpen(!open)} disabled={disabled}
        aria-label={label} title={label} aria-expanded={open} aria-controls={id}>
        {icon}
      </button>
      {open && <div id={id} data-overflow="" className={menuClass}>{children}</div>}
    </div>
  );
}

export function TopBar({
  sidebarOpen, usageOpen, onRegenerateTitle, onToggleSidebar, gitPanelOpen = false, onToggleGitPanel,
  detailsOpen = false, onToggleDetails, liveChildren = 0, onOpenLinkReview, onDeleteThread, onRunProjectAction, runningActionId, onNewThread, onOpenProjectSettings,
  onOpenSnoozeSettings, bottomTerminalOpen = false, onToggleBottomTerminal, onFindInThread, onNewThreadOnBranch, notify,
}: TopBarProps) {
  const store = useAppStore();
  const { project, thread, gitStatus, settings, timeline, updateSettings, updateThread, reportError } = store;
  const [moreOpen, setMoreOpen, moreRoot, moreTrigger] = useMenu();
  const [addOpen, setAddOpen, addRoot, addTrigger] = useMenu();
  const [renaming, setRenaming] = useState(false);
  useEffect(() => { setRenaming(false); }, [thread?.id]);
  const host = gitStatus?.gitHost;
  const newThreadKeys = shortcutHint("new-thread", legacyOverridesV2(settings.keybindings));
  const dirtyCount = gitStatus
    ? new Set([...gitStatus.staged, ...gitStatus.unstaged, ...gitStatus.untracked]).size : 0;
  const firstPrompt = timeline.find((item) => item.type === "user");
  const reviewLabel = host?.reviewShortLabel ?? thread?.linkedReview?.label ?? "PR/MR";
  const prefersDark = typeof window !== "undefined" && window.matchMedia?.("(prefers-color-scheme: dark)").matches;
  const dark = settings.theme === "dark" || (settings.theme === "system" && prefersDark);

  const branch = gitStatus?.branch ?? thread?.branch ?? null;
  const copyTargets = thread ? threadCopyTargets(thread, { projectPath: project?.path, branch }) : null;
  const titleGroups = thread ? threadTitleMenu(thread, {
    branch: copyTargets?.branch ?? null, path: copyTargets?.path ?? null,
    running: store.running, hasPrompt: !!firstPrompt, canDelete: !!onDeleteThread,
    canOpenProjectSettings: !!onOpenProjectSettings, canOpenSnoozeSettings: !!onOpenSnoozeSettings,
    snoozeOptions: buildSnoozeMenu(normalizeSnoozeRules(settings.snoozeOptions, settings.snoozePresets), Date.now())
      .flatMap((option) => option.at === null ? [] : [{ label: option.label, time: option.time, at: option.at }]),
  }) : [];

  function copy(text: string, message: string) {
    void navigator.clipboard?.writeText(text).then(() => notify?.(message), () => notify?.("Kunne ikke kopiere til utklippstavlen."));
  }

  /** Runs a «Trådvalg» entry from the title dropdown. */
  function titleAction(entry: TitleMenuEntry) {
    if (!thread || !copyTargets) return;
    const act = (task: () => unknown) => { void Promise.resolve().then(task).catch(reportError); };
    switch (entry.id) {
      case "find": return onFindInThread?.();
      case "new-on-branch": return onNewThreadOnBranch ? onNewThreadOnBranch(thread, branch) : onNewThread?.();
      case "pin": return act(() => updateThread(thread.id, { pinned: !thread.pinned }));
      case "settle": return act(() => updateThread(thread.id, { archived: true, unread: false }).then(() => notify?.("Tråden er fullført")));
      case "snooze": return act(() => updateThread(thread.id, { snoozedUntil: entry.at ?? null })
        .then(() => notify?.(isIndefiniteSnooze(entry.at) ? "Slumret på ubestemt tid" : `Slumret til ${entry.hint ?? ""}`.trim())));
      case "unsnooze": return act(() => updateThread(thread.id, { snoozedUntil: null }));
      case "snooze-settings": return onOpenSnoozeSettings?.();
      case "rename": return setRenaming(true);
      case "regenerate": return act(() => onRegenerateTitle(thread));
      case "copy-path": return copyTargets.path ? copy(copyTargets.path, "Stien er kopiert") : undefined;
      case "copy-branch": return copyTargets.branch ? copy(copyTargets.branch, "Grenen er kopiert") : undefined;
      case "copy-thread": return copy(copyTargets.thread, "Trådlenken er kopiert");
      case "copy-title": return copy(copyTargets.title, "Trådtittelen er kopiert");
      case "copy-id": return copy(copyTargets.id, "Tråd-ID-en er kopiert");
      case "project-settings": return onOpenProjectSettings?.();
      case "archive": return act(() => updateThread(thread.id, { archived: true, unread: false, pinned: false, snoozedUntil: null })
        .then(() => notify?.("Tråden er arkivert")));
      case "delete": return act(() => onDeleteThread?.(thread));
      default: return;
    }
  }

  function run(close: (open: boolean) => void, trigger: RefObject<HTMLButtonElement | null>, action: () => void | Promise<unknown>) {
    close(false);
    trigger.current?.focus();
    void Promise.resolve().then(action).catch(reportError);
  }

  return (
    <header className="relative z-20 flex h-12 min-w-0 shrink-0 items-center gap-1.5 border-b border-border bg-background px-2.5 sm:px-3">
      <button id="sidebar-toggle" type="button" className={iconButton} aria-controls="workspace-sidebar"
        aria-expanded={sidebarOpen} aria-label={sidebarOpen ? "Lukk sidepanelet" : "Åpne sidepanelet"}
        title={sidebarOpen ? "Lukk sidepanelet" : "Åpne sidepanelet"} onClick={onToggleSidebar}>
        <PanelLeft size={16} aria-hidden="true" />
      </button>
      <nav aria-label="Prosjekt og tråd" className="ml-1 flex min-w-0 flex-1 items-center gap-2 text-[0.84375rem]">
        {!usageOpen && project && <>
          <ProjectIcon project={project} size={16} />
          <span title={project.path} className="min-w-0 max-w-[40%] truncate text-muted">{project.name}</span>
          <span aria-hidden="true" className="shrink-0 text-faint">/</span>
        </>}
        {!usageOpen && thread ? renaming
          ? <TitleRenameField title={thread.title || "Ny tråd"} onDone={(title) => {
            setRenaming(false);
            if (title) void updateThread(thread.id, { title }).catch(reportError);
          }} />
          : <ThreadTitleMenu title={thread.title || "Ny tråd"} groups={titleGroups} onSelect={titleAction} />
          : <span aria-current="page" className="min-w-0 truncate font-medium">{usageOpen ? "Bruk" : "Ny tråd"}</span>}
        {thread?.pinned && !usageOpen && <Pin size={12} aria-label="Festet" className="shrink-0 text-faint" />}
      </nav>
      <Menu label="Ny tråd og handlinger" open={addOpen} setOpen={setAddOpen} root={addRoot} trigger={addTrigger}
        icon={<><Plus size={16} aria-hidden="true" /><ChevronDown size={11} aria-hidden="true" className="opacity-70" /></>}>
        {onNewThread && <MenuAction onClick={() => run(setAddOpen, addTrigger, onNewThread)}>
          <SquarePen size={14} aria-hidden="true" /> <span className="flex-1">Ny tråd</span>
          {newThreadKeys.label && <kbd className="font-sans text-[0.6875rem] text-faint">{newThreadKeys.label}</kbd>}
        </MenuAction>}
        {!!project?.actions.length && (
          <div role="group" aria-label="Prosjekthandlinger" className="mt-1 border-t border-border pt-1">
            <p className="px-2.5 py-1 text-[0.71875rem] font-medium text-faint">Prosjekthandlinger</p>
            {project.actions.map((action) => (
              <MenuAction key={action.id} title={action.command} disabled={runningActionId !== null}
                onClick={() => run(setAddOpen, addTrigger, () => onRunProjectAction(action.id))}>
                <Play size={13} className="shrink-0" aria-hidden="true" />
                <span className="min-w-0 flex-1 truncate">{runningActionId === action.id ? `${action.name} kjører…` : action.name}</span>
                {action.shortcut && <kbd className="font-sans text-[0.6875rem] text-faint">{action.shortcut}</kbd>}
              </MenuAction>
            ))}
          </div>
        )}
        {project && onOpenProjectSettings && <div className="mt-1 border-t border-border pt-1">
          <MenuAction onClick={() => run(setAddOpen, addTrigger, onOpenProjectSettings)}>
            <Settings size={14} aria-hidden="true" /> {project.actions.length ? "Rediger handlinger…" : "Legg til handling…"}
          </MenuAction>
        </div>}
      </Menu>
      {thread && onToggleDetails && <button id="details-toggle" type="button" className={`${iconButton} relative`} onClick={onToggleDetails}
        aria-pressed={detailsOpen} aria-label={liveChildren ? `Tråddetaljer, ${liveChildren} underagenter kjører` : "Tråddetaljer og lineage"}
        title={liveChildren ? `Tråddetaljer · ${liveChildren} kjører` : "Tråddetaljer og lineage"}>
        <PanelTopOpen size={16} aria-hidden="true" />
        {liveChildren > 0 && <span aria-hidden="true" className="absolute top-1 right-0.5 grid min-w-3.5 place-items-center rounded-full bg-success px-0.5 text-[0.5625rem] leading-3.5 font-semibold text-background tabular-nums">{liveChildren}</span>}
      </button>}
      {onToggleBottomTerminal && <button id="bottom-terminal-toggle" type="button" className={iconButton} onClick={onToggleBottomTerminal}
        aria-pressed={bottomTerminalOpen} disabled={!project} aria-label="Bunnterminal" title={bottomTerminalOpen ? "Skjul bunnterminalen" : "Bunnterminal"}>
        <PanelBottom size={16} aria-hidden="true" />
      </button>}
      <button id="git-toggle" type="button" className={`${iconButton} relative`} onClick={onToggleGitPanel} aria-pressed={gitPanelOpen}
        aria-label={dirtyCount ? `Høyrepanel, ${dirtyCount} endrede filer` : "Høyrepanel"}
        title={dirtyCount ? `Høyrepanel · ${dirtyCount} endrede filer` : "Høyrepanel"} disabled={!project}>
        <PanelRight size={16} aria-hidden="true" />
        {dirtyCount > 0 && <span aria-hidden="true" className="absolute top-1.5 right-1 size-1.5 rounded-full bg-accent" />}
      </button>
      <button type="button" className={iconButton} title={dark ? "Bytt til lyst tema" : "Bytt til mørkt tema"}
        aria-label={dark ? "Bytt til lyst tema" : "Bytt til mørkt tema"}
        onClick={() => { void updateSettings({ theme: dark ? "light" : "dark" }).catch(reportError); }}>
        {dark ? <Sun size={15} aria-hidden="true" /> : <Moon size={15} aria-hidden="true" />}
      </button>
      <Menu label="Flere valg" open={moreOpen} setOpen={setMoreOpen} root={moreRoot} trigger={moreTrigger}
        icon={<Ellipsis size={17} aria-hidden="true" />}>
        {thread && <>
          <MenuAction disabled={!firstPrompt} onClick={() => run(setMoreOpen, moreTrigger, () => onRegenerateTitle(thread))}>
            <Sparkles size={14} aria-hidden="true" /> Lag ny tittel
          </MenuAction>
          <MenuAction onClick={() => run(setMoreOpen, moreTrigger, () => onOpenLinkReview(thread))}>
            <Link2 size={14} aria-hidden="true" /> {thread.linkedReview ? `Endre ${reviewLabel}-kobling` : `Koble til ${reviewLabel}`}
          </MenuAction>
          <MenuAction onClick={() => run(setMoreOpen, moreTrigger, () => updateThread(thread.id, { pinned: !thread.pinned }))}>
            <Pin size={14} aria-hidden="true" /> {thread.pinned ? "Løsne tråden" : "Fest tråden"}
          </MenuAction>
          <MenuAction onClick={() => run(setMoreOpen, moreTrigger, () => updateThread(thread.id, thread.archived ? { archived: false } : { archived: true, unread: false }))}>
            {thread.archived ? <ArchiveRestore size={14} aria-hidden="true" /> : <Check size={14} aria-hidden="true" />}
            {thread.archived ? "Flytt tilbake til innboksen" : "Marker som ferdig"}
          </MenuAction>
        </>}
        <div className={`px-2.5 py-2 ${thread ? "mt-1 border-t border-border" : ""}`}>
          <div className="mb-1.5 text-[0.71875rem] font-medium text-faint">Tema</div>
          <div role="group" aria-label="Tema" className="flex gap-0.5 rounded-lg bg-raised p-0.5">
            {themes.map(({ mode, label, icon: Icon }) => (
              <button key={mode} type="button" aria-pressed={settings.theme === mode}
                onClick={() => { void updateSettings({ theme: mode }).catch(reportError); }}
                className="flex flex-1 items-center justify-center gap-1 rounded-md px-1 py-1 text-xs text-muted hover:text-foreground aria-pressed:bg-surface aria-pressed:text-foreground aria-pressed:shadow-xs">
                <Icon size={12} aria-hidden="true" /> {label}
              </button>
            ))}
          </div>
        </div>
        {thread && <div className="mt-1 border-t border-border pt-1">
          <MenuAction danger disabled={!onDeleteThread} onClick={() => run(setMoreOpen, moreTrigger, () => onDeleteThread?.(thread))}>
            <Trash2 size={14} aria-hidden="true" /> Slett tråden
          </MenuAction>
        </div>}
      </Menu>
    </header>
  );
}
