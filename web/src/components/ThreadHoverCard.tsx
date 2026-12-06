import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState, type CSSProperties, type FocusEvent, type PointerEvent } from "react";
import { createPortal } from "react-dom";
import { ChevronDown, GitBranch, GitPullRequest, Monitor, Target } from "lucide-react";
import type { AgentStatus, Project, Thread } from "../../../shared/protocol.ts";
import { HOVER_CARD_DELAY_MS, hoverCardModel, hoverCardPosition } from "../lib/sidebar-model.ts";
import { AgentBrandIcon } from "./BrandIcons.tsx";
import { ProjectIcon } from "./ProjectIcon.tsx";

// Lazy so plain Node imports of the sidebar (tests reach `formatAge` through ReviewsView) never load CSS; Vite
// defines `import.meta.env` and bundles the stylesheet.
if (import.meta.env) void import("./thread-hover-card.css");

export { hoverCardModel, hoverCardPosition, HOVER_CARD_DELAY_MS } from "../lib/sidebar-model.ts";

/** Grace period for moving the pointer from the row onto the card. */
const LEAVE_GRACE_MS = 140;

export interface HoverTarget { threadId: string; row: { top: number; bottom: number }; sidebarRight: number }

export function currentHostname() {
  return typeof location === "undefined" ? "" : location.hostname;
}

/**
 * Hover-intent for sidebar thread rows: the card opens after {@link HOVER_CARD_DELAY_MS} over a row (or on keyboard
 * focus), stays while the pointer moves onto it, and closes on leave, scroll, resize, Escape, a click elsewhere or
 * when the window loses focus. Touch pointers never open it, and `enabled: false` (narrow layouts) turns it off.
 */
export function useThreadHoverCard(enabled: boolean) {
  const [target, setTarget] = useState<HoverTarget | null>(null);
  const openTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const closeTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const card = useRef<HTMLDivElement | null>(null);

  const clearTimers = useCallback(() => {
    clearTimeout(openTimer.current);
    clearTimeout(closeTimer.current);
  }, []);
  const close = useCallback(() => { clearTimers(); setTarget(null); }, [clearTimers]);

  useEffect(() => { if (!enabled) close(); }, [enabled, close]);
  useEffect(() => clearTimers, [clearTimers]);

  useEffect(() => {
    if (!target) return;
    const outside = (event: Event) => { if (!(event.target instanceof Node && card.current?.contains(event.target))) close(); };
    const key = (event: KeyboardEvent) => { if (event.key === "Escape") close(); };
    document.addEventListener("pointerdown", outside, true);
    document.addEventListener("scroll", outside, true);
    document.addEventListener("keydown", key, true);
    window.addEventListener("resize", close);
    window.addEventListener("blur", close);
    return () => {
      document.removeEventListener("pointerdown", outside, true);
      document.removeEventListener("scroll", outside, true);
      document.removeEventListener("keydown", key, true);
      window.removeEventListener("resize", close);
      window.removeEventListener("blur", close);
    };
  }, [target, close]);

  const schedule = useCallback((threadId: string, element: HTMLElement, delay = HOVER_CARD_DELAY_MS) => {
    if (!enabled) return;
    clearTimers();
    openTimer.current = setTimeout(() => {
      if (!element.isConnected) return;
      const rect = element.getBoundingClientRect();
      const sidebar = element.closest("#workspace-sidebar")?.getBoundingClientRect();
      setTarget({ threadId, row: { top: rect.top, bottom: rect.bottom }, sidebarRight: sidebar?.right ?? rect.right });
    }, delay);
  }, [enabled, clearTimers]);

  const leave = useCallback(() => {
    clearTimeout(openTimer.current);
    clearTimeout(closeTimer.current);
    closeTimer.current = setTimeout(() => setTarget(null), LEAVE_GRACE_MS);
  }, []);

  /** Spread onto a thread row (`<li>`). */
  const rowProps = useCallback((threadId: string) => ({
    onPointerEnter: (event: PointerEvent<HTMLElement>) => {
      if (event.pointerType === "touch" || event.buttons) return;
      schedule(threadId, event.currentTarget);
    },
    onPointerLeave: leave,
    onFocus: (event: FocusEvent<HTMLElement>) => {
      // Keyboard focus only: a mouse click focuses the row button too, and that must not pop the card.
      if (event.target instanceof HTMLElement && event.target.matches(":focus-visible")) schedule(threadId, event.currentTarget, HOVER_CARD_DELAY_MS);
    },
    onBlur: (event: FocusEvent<HTMLElement>) => {
      if (!event.currentTarget.contains(event.relatedTarget as Node | null)) leave();
    },
  }), [schedule, leave]);

  /** Spread onto the card so moving onto it keeps it open. */
  const cardProps = {
    ref: card,
    onPointerEnter: () => clearTimeout(closeTimer.current),
    onPointerLeave: leave,
  };

  return { target: enabled ? target : null, rowProps, cardProps, close };
}

export interface ThreadHoverCardProps {
  thread: Thread;
  target: HoverTarget;
  threads: readonly Thread[];
  projects: readonly Project[];
  agents: readonly AgentStatus[];
  hostname?: string;
  cardProps?: ReturnType<typeof useThreadHoverCard>["cardProps"];
}

/** The calm floating card next to the sidebar: title, project, machine, branch, model and the PR stack. */
export function ThreadHoverCardView({ thread, threads, projects, agents, hostname, expandStack = false, onExpandStack, id, style, cardProps }: {
  thread: Thread; threads: readonly Thread[]; projects: readonly Project[]; agents: readonly AgentStatus[]; hostname?: string;
  expandStack?: boolean; onExpandStack?: () => void; id?: string; style?: CSSProperties;
  cardProps?: ThreadHoverCardProps["cardProps"];
}) {
  const model = hoverCardModel(thread, { threads, projects, agents, hostname, expandStack });
  const total = model.stack.length + model.hiddenStack;
  return <div id={id} role="tooltip" className="t3-hovercard" style={style} data-shortcut-scope="" {...cardProps}>
    <p className="t3-hovercard-title">{model.title}</p>
    <ul className="t3-hovercard-meta">
      <li><ProjectIcon project={model.project} name={model.projectName} size={14} className="t3-hovercard-icon" />
        <span className="t3-hovercard-text">{model.projectName}</span></li>
      <li><Monitor size={14} aria-hidden="true" /><span className="t3-hovercard-text">{model.machine}</span></li>
      {model.branch && <li data-muted=""><GitBranch size={14} aria-hidden="true" />
        <span className="t3-hovercard-text t3-hovercard-branch">{model.branch}</span></li>}
      <li>{model.agent ? <AgentBrandIcon brand={model.agent.brand} size={14} className="t3-hovercard-icon" /> : <Monitor size={14} aria-hidden="true" />}
        <span className="t3-hovercard-text">{model.modelLabel}</span></li>
      {model.goal && <li><Target size={14} aria-hidden="true" /><span className="t3-hovercard-text">Mål: {model.goal}</span></li>}
    </ul>
    {model.stack.length > 0 ? <div className="t3-hovercard-stack" aria-label="PR-stabel">
      <ol>
        {model.stack.map((entry, index) => <li key={entry.url} data-current={entry.current || undefined}
          style={{ paddingLeft: `${Math.min(entry.depth, 6) * 0.75}rem` }} title={`${entry.label} ${entry.title}`}>
          <GitPullRequest size={13} aria-hidden="true" />
          <span className="t3-hovercard-num">{entry.label}</span>
          <span className="t3-hovercard-text truncate">{entry.title}</span>
          {index === 0 && <span className="t3-hovercard-chain">kjede · {total}</span>}
        </li>)}
      </ol>
      {model.hiddenStack > 0 && <button type="button" className="t3-hovercard-more" onClick={onExpandStack}>
        <ChevronDown size={12} aria-hidden="true" /> Vis {model.hiddenStack} flere
      </button>}
    </div> : model.review && <p className="t3-hovercard-review">
      <GitPullRequest size={13} aria-hidden="true" /><span className="t3-hovercard-num">{model.review.text}</span>
      <span className="t3-hovercard-text truncate">{model.review.repo}</span>
    </p>}
  </div>;
}

/** Portal wrapper that measures itself and stays inside the viewport. */
export function ThreadHoverCard({ thread, target, threads, projects, agents, hostname = currentHostname(), cardProps }: ThreadHoverCardProps) {
  const [expandStack, setExpandStack] = useState(false);
  const [position, setPosition] = useState<{ left: number; top: number } | null>(null);
  const id = useId();
  const node = useRef<HTMLDivElement | null>(null);
  useEffect(() => { setExpandStack(false); }, [thread.id]);

  useLayoutEffect(() => {
    const element = node.current?.firstElementChild as HTMLElement | null;
    if (!element) return;
    const { width, height } = element.getBoundingClientRect();
    setPosition(hoverCardPosition(target.row, target.sidebarRight, { width, height }, { width: window.innerWidth, height: window.innerHeight }));
  }, [target, expandStack, thread]);

  if (typeof document === "undefined") return null;
  return createPortal(<div ref={node}>
    <ThreadHoverCardView id={id} thread={thread} threads={threads} projects={projects} agents={agents} hostname={hostname}
      expandStack={expandStack} onExpandStack={() => setExpandStack(true)} cardProps={cardProps}
      style={{ left: position?.left ?? target.sidebarRight + 8, top: position?.top ?? target.row.top, visibility: position ? undefined : "hidden" }} />
  </div>, document.body);
}
