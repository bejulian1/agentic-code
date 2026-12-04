import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import {
  Archive, ChevronRight, Ellipsis, GitBranch, Link2, Monitor, Moon, PanelLeft,
  Pin, Play, Sparkles, Sun, Trash2,
} from "lucide-react";
import type { ThemeMode, Thread } from "../../../shared/protocol.ts";
import { useAppStore } from "../state/store.tsx";
import { GitHostBrandIcon } from "./BrandIcons.tsx";

export interface TopBarProps {
  sidebarOpen: boolean;
  usageOpen?: boolean;
  onRegenerateTitle: (thread: Thread) => Promise<unknown>;
  onToggleSidebar: () => void;
  gitPanelOpen?: boolean;
  onToggleGitPanel: () => void;
  onOpenLinkReview: (thread: Thread) => void;
  onDeleteThread?: (thread: Thread) => void | Promise<void>;
  onRunProjectAction: (id: string) => Promise<void>;
  runningActionId: string | null;
}

const themes = [
  { mode: "system", label: "System", icon: Monitor },
  { mode: "light", label: "Lyst", icon: Sun },
  { mode: "dark", label: "Mørkt", icon: Moon },
] satisfies Array<{ mode: ThemeMode; label: string; icon: typeof Monitor }>;

const buttonStyle = "inline-flex h-8 shrink-0 items-center justify-center gap-1.5 rounded-md px-2 text-muted hover:bg-raised hover:text-foreground aria-expanded:bg-raised aria-pressed:bg-raised disabled:opacity-40";

function OverflowAction({
  children, onClick, disabled, danger, title,
}: { children: ReactNode; onClick: () => void; disabled?: boolean; danger?: boolean; title?: string }) {
  return (
    <button type="button" onClick={onClick} disabled={disabled} title={title}
      className={`flex w-full items-center gap-2 rounded-md px-2.5 py-2 text-left text-sm hover:bg-raised disabled:opacity-40 ${danger ? "text-[light-dark(#991b1b,#fca5a5)]" : ""}`}>
      {children}
    </button>
  );
}

export function TopBar({
  sidebarOpen, usageOpen, onRegenerateTitle, onToggleSidebar, gitPanelOpen = false, onToggleGitPanel,
  onOpenLinkReview, onDeleteThread, onRunProjectAction, runningActionId,
}: TopBarProps) {
  const store = useAppStore();
  const { project, thread, gitStatus, settings, timeline, updateSettings, updateThread, reportError } = store;
  const [open, setOpen] = useState(false);
  const overflow = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const menuId = useId();
  const host = gitStatus?.gitHost;
  const dirtyCount = gitStatus
    ? new Set([...gitStatus.staged, ...gitStatus.unstaged, ...gitStatus.untracked]).size : 0;
  const firstPrompt = timeline.find((item) => item.type === "user");
  const reviewLabel = host?.reviewShortLabel ?? thread?.linkedReview?.label ?? "PR/MR";

  useEffect(() => {
    if (!open) return;
    overflow.current?.querySelector<HTMLButtonElement>("[data-overflow] button:not(:disabled)")?.focus();
    function outside(event: PointerEvent) {
      if (!overflow.current?.contains(event.target as Node)) setOpen(false);
    }
    document.addEventListener("pointerdown", outside);
    return () => document.removeEventListener("pointerdown", outside);
  }, [open]);

  function run(action: () => void | Promise<unknown>) {
    setOpen(false);
    trigger.current?.focus();
    void Promise.resolve().then(action).catch(reportError);
  }

  return (
    <header className="relative z-20 flex h-13 min-w-0 shrink-0 items-center gap-2 border-b border-border bg-surface px-3 sm:gap-3 sm:px-4">
      <button id="sidebar-toggle" type="button" className={buttonStyle} aria-controls="workspace-sidebar"
        aria-expanded={sidebarOpen} aria-label={sidebarOpen ? "Lukk sidepanelet" : "Åpne sidepanelet"}
        title={sidebarOpen ? "Lukk sidepanelet" : "Åpne sidepanelet"} onClick={onToggleSidebar}>
        <PanelLeft size={17} aria-hidden="true" />
      </button>
      <nav aria-label="Prosjekt og tråd" className="flex min-w-0 flex-1 items-center gap-1.5 text-sm sm:gap-2">
        {!usageOpen && project && <>
          {host && <GitHostBrandIcon icon={host.icon} label={host.hostName} />}
          <span title={project.name} className="min-w-0 max-w-[45%] truncate font-medium text-muted">{project.name}</span>
          <ChevronRight size={14} className="shrink-0 text-muted" aria-hidden="true" />
        </>}
        <span title={usageOpen ? undefined : thread?.title} aria-current="page" className="min-w-0 truncate font-semibold">
          {usageOpen ? "Bruk" : thread?.title || "Ny tråd"}
        </span>
      </nav>
      <button id="git-toggle" type="button" className={buttonStyle} onClick={onToggleGitPanel} aria-pressed={gitPanelOpen}
        aria-label={dirtyCount ? `Git, ${dirtyCount} endrede filer` : "Git"}
        disabled={!project}>
        <GitBranch size={15} aria-hidden="true" />
        <span className="text-xs font-medium">Git</span>
        {dirtyCount > 0 && <span className="rounded bg-raised px-1.5 text-[11px] tabular-nums">{dirtyCount}</span>}
      </button>
      <div ref={overflow} className="relative shrink-0" data-shortcut-scope=""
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
        <button ref={trigger} type="button" className={buttonStyle} onClick={() => setOpen(!open)}
          aria-label="Flere valg" title="Flere valg" aria-expanded={open} aria-controls={menuId}>
          <Ellipsis size={19} aria-hidden="true" />
        </button>
        {open && (
          <div id={menuId} data-overflow="" className="absolute top-full right-0 z-30 mt-2 max-h-[calc(100dvh-4rem)] w-60 overflow-y-auto rounded-xl border border-border bg-surface p-1.5 shadow-lg">
            {thread && <>
              <OverflowAction disabled={!firstPrompt} onClick={() => run(() => onRegenerateTitle(thread))}>
                <Sparkles size={15} aria-hidden="true" /> Lag ny tittel
              </OverflowAction>
              <OverflowAction onClick={() => run(() => onOpenLinkReview(thread))}>
                <Link2 size={15} aria-hidden="true" /> {thread.linkedReview ? `Endre ${reviewLabel}-kobling` : `Koble til ${reviewLabel}`}
              </OverflowAction>
              <OverflowAction onClick={() => run(() => updateThread(thread.id, { pinned: !thread.pinned }))}>
                <Pin size={15} aria-hidden="true" /> {thread.pinned ? "Løsne tråden" : "Fest tråden"}
              </OverflowAction>
              <OverflowAction onClick={() => run(() => updateThread(thread.id, { archived: !thread.archived }))}>
                <Archive size={15} aria-hidden="true" /> {thread.archived ? "Gjenopprett tråden" : "Arkiver tråden"}
              </OverflowAction>
            </>}
            {!!project?.actions.length && (
              <div role="group" aria-label="Prosjekthandlinger" className={thread ? "mt-1 border-t border-border pt-1" : ""}>
                <p className="px-2.5 py-1 text-xs font-medium text-muted">Prosjekthandlinger</p>
                {project.actions.map((action) => (
                  <OverflowAction key={action.id} title={action.command} disabled={runningActionId !== null}
                    onClick={() => run(() => onRunProjectAction(action.id))}>
                    <Play size={14} className="shrink-0" aria-hidden="true" />
                    <span className="min-w-0 truncate">{runningActionId === action.id ? `${action.name} kjører…` : action.name}</span>
                  </OverflowAction>
                ))}
              </div>
            )}
            <div className={`px-2.5 py-2 ${thread || project?.actions.length ? "mt-1 border-t border-border" : ""}`}>
              <div className="mb-1.5 text-xs font-medium text-muted">Tema</div>
              <div role="group" aria-label="Tema" className="flex gap-1 rounded-lg bg-raised p-1">
                {themes.map(({ mode, label, icon: Icon }) => (
                  <button key={mode} type="button" aria-pressed={settings.theme === mode}
                    onClick={() => { void updateSettings({ theme: mode }).catch(reportError); }}
                    className="flex flex-1 items-center justify-center gap-1 rounded-md px-1 py-1 text-xs text-muted hover:text-foreground aria-pressed:bg-surface aria-pressed:text-foreground">
                    <Icon size={12} aria-hidden="true" /> {label}
                  </button>
                ))}
              </div>
            </div>
            {thread && <OverflowAction danger disabled={!onDeleteThread} onClick={() => run(() => onDeleteThread?.(thread))}>
              <Trash2 size={15} aria-hidden="true" /> Slett tråden
            </OverflowAction>}
          </div>
        )}
      </div>
    </header>
  );
}
