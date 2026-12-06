import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import {
  ArrowUpFromLine, Bot, Check, ChevronDown, ChevronRight, Copy, CornerLeftUp, ExternalLink, FileDiff, FolderGit2, GitBranch, GitMerge,
  GitPullRequest, GitPullRequestDraft, Hash, History, Laptop, Link2, LoaderCircle, Plus, Send, SquareTerminal, Tag, Unlink, Workflow, X,
} from "lucide-react";
import type { GitHubItem, GitHubList, Project, SubagentSummary, Thread, ThreadDetails } from "../../../shared/protocol.ts";
import { isGitHubReview } from "../../../shared/git-hosts.ts";
import { otherPullRequests, showMoreLabel, visibleDetailRows } from "../lib/pr-merge-wiring.ts";
import { parsePatch, totals } from "../lib/diff.ts";
import { formatElapsed } from "../lib/navigation.ts";
import { editorLink, editorShellCommand, openInEditorLabel } from "../lib/settings-compat.ts";
import { externalLinkClick, openExternal } from "../lib/external-link.ts";
import { prClickTarget } from "../lib/pr-detail.ts";
import { subagentOpenTarget } from "../lib/timeline-minimap.ts";
import { useAppStore } from "../state/store.tsx";
import { AgentBrandIcon, EditorBrandIcon, GitHostBrandIcon } from "./BrandIcons.tsx";
import { BranchPicker } from "./BranchToolbar.tsx";
import { EditorMenu } from "./surfaces/FilesSurface.tsx";
import { actionError, ModalFrame } from "./SettingsPrimitives.tsx";
import { PrDetailLoader } from "./PrDetailLoader.tsx";
import "./thread-details-card.css";

export { otherPullRequests, showMoreLabel, visibleDetailRows } from "../lib/pr-merge-wiring.ts";

const numberFormat = new Intl.NumberFormat("nb-NO", { notation: "compact", maximumFractionDigits: 1 });

/** Splits children into the live lineage and «Tidligere agenter». Pure so it can be tested. */
export function lineageGroups(children: readonly SubagentSummary[]) {
  const live = children.filter((child) => child.running || child.awaitingApproval || child.status === "running");
  const previous = children.filter((child) => !live.includes(child));
  return { live, previous };
}

function Section({ title, icon, action, children }: { title: string; icon?: ReactNode; action?: ReactNode; children: ReactNode }) {
  return <section className="t3-details-section" aria-label={title}>
    <h3>{icon}{title}<span className="flex-1" />{action}</h3>
    {children}
  </section>;
}

/**
 * Floating «Tråddetaljer og lineage» card, docked over the top right of the chat (a popover on narrow
 * screens): workspace and editor, Git and review, live subagent lineage and thread metadata.
 */
export function ThreadDetailsCard({ project, thread, onClose, onOpenDiff, onOpenWorkspace, onOpenSubagent, onOpenThread, onDelegate, notify, onOpenFile }: {
  project: Project; thread: Thread; onClose: () => void; onOpenDiff: () => void; onOpenWorkspace: (focus: "scripts" | "commit" | null) => void;
  onOpenSubagent: (id: string, title: string) => void; onOpenThread: (id: string) => void; onDelegate: () => void; notify: (message: string) => void;
  /** Opens a changed file from the PR detail in the Files surface. */
  onOpenFile?: (path: string) => void;
}) {
  const { client, threads, agents, gitStatus, preferences, settings, updateSettings, updateThread, linkReview, refreshGit } = useAppStore();
  const [details, setDetails] = useState<ThreadDetails | null>(null);
  const [diffTotals, setDiffTotals] = useState<{ additions: number; deletions: number } | null>(null);
  const [error, setError] = useState("");
  const [pollError, setPollError] = useState("");
  const [pending, setPending] = useState<string | null>(null);
  const [branchPicker, setBranchPicker] = useState(false);
  const [editorMenu, setEditorMenu] = useState(false);
  const [showPrevious, setShowPrevious] = useState(false);
  const [tagDraft, setTagDraft] = useState("");
  const [copied, setCopied] = useState(false);
  const [pullRequests, setPullRequests] = useState<{ threadId: string; list: GitHubList } | null>(null);
  const [morePrs, setMorePrs] = useState(false);
  /** The pull request open in the detail sheet (in-app merge, checks, files). */
  const [prDetail, setPrDetail] = useState<number | null>(null);
  const rows = visibleDetailRows(settings);
  const [now, setNow] = useState(() => Date.now());
  const card = useRef<HTMLElement>(null);
  const path = thread.worktreePath || project.path;
  const editor = preferences.defaultEditor;
  const link = editorLink(path, editor);
  const review = thread.linkedReview;
  const parent = thread.parentThreadId ? threads.find((entry) => entry.id === thread.parentThreadId) : null;
  const agent = agents.find((entry) => entry.id === thread.agentId);
  const branch = gitStatus?.branch ?? thread.branch ?? null;

  // Polls one request at a time (the next starts 4 s after the previous settles), drops responses for an earlier
  // thread, and keeps its own error so a successful poll clears a stale failure without hiding action errors.
  useEffect(() => {
    let alive = true;
    let timer = 0;
    const load = async () => {
      try {
        const value = await client.getThreadDetails(thread.id);
        if (!alive) return;
        setDetails(value);
        setPollError("");
      } catch (failure) {
        if (alive) setPollError(actionError(failure));
      } finally {
        if (alive) timer = window.setTimeout(() => void load(), 4000);
      }
    };
    void load();
    return () => { alive = false; window.clearTimeout(timer); };
  }, [client, thread.id, thread.updatedAt]);

  useEffect(() => { setDetails(null); setPollError(""); }, [thread.id]);

  useEffect(() => {
    if (!gitStatus?.isRepo) { setDiffTotals(null); return; }
    const controller = new AbortController();
    void client.getGitDiff(project.id, thread.id, controller.signal)
      .then((diff) => { if (!controller.signal.aborted) setDiffTotals(totals(parsePatch(`${diff.unstaged}\n${diff.staged}`))); })
      .catch(() => {});
    return () => controller.abort();
  }, [client, project.id, thread.id, gitStatus]);

  // Open pull requests for the repo, loaded once per thread, for the T3 PR stack and «Vis N flere».
  const githubRepo = !!gitStatus?.isRepo && (!gitStatus.gitHost || gitStatus.gitHost.hostId === "github" || gitStatus.gitHost.hostId === "github-enterprise");
  useEffect(() => {
    if (!githubRepo || !rows.has("linked-pr")) return;
    const controller = new AbortController();
    void client.listPullRequests(project.id, thread.id, controller.signal)
      .then((list) => { if (!controller.signal.aborted) setPullRequests({ threadId: thread.id, list }); })
      .catch(() => {});
    return () => controller.abort();
  }, [client, project.id, thread.id, githubRepo, rows.has("linked-pr")]);
  const prList = pullRequests?.threadId === thread.id ? pullRequests.list : null;
  const others = useMemo(() => otherPullRequests(prList, review, branch), [prList, review?.number, review?.url, branch]);

  const { live, previous } = useMemo(() => lineageGroups(details?.children ?? []), [details]);

  useEffect(() => {
    if (!live.length) return;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [live.length]);

  useEffect(() => { card.current?.focus(); }, []);

  async function run(key: string, action: () => Promise<unknown>, success?: string) {
    setPending(key);
    setError("");
    try { await action(); refreshGit(); if (success) notify(success); }
    catch (failure) { setError(actionError(failure)); }
    finally { setPending(null); }
  }

  async function copy(value: string, message: string) {
    try { await navigator.clipboard.writeText(value); notify(message); } catch { setError("Kunne ikke kopiere til utklippstavlen."); }
  }

  function addTag() {
    const tag = tagDraft.trim().replace(/^#/, "");
    if (!tag || thread.tags.includes(tag)) { setTagDraft(""); return; }
    setTagDraft("");
    void run("tags", () => updateThread(thread.id, { tags: [...thread.tags, tag] }));
  }

  const mainView = settings.subagentOpenTarget === "main-view";
  const childRow = (child: SubagentSummary) => {
    const childThread = threads.find((entry) => entry.id === child.childThreadId);
    const childAgent = agents.find((entry) => entry.id === child.agentId);
    const running = child.running || child.status === "running";
    const meta = child.awaitingApproval ? "Venter" : running ? formatElapsed(now - (childThread?.createdAt ?? now))
      : child.status === "error" ? "Feilet" : child.status === "stopped" ? "Stoppet" : "Ferdig";
    return <li key={child.childThreadId}>
      <button type="button" className="t3-details-row t3-lineage-row" title={`Åpne ${child.title} ${mainView ? "i hovedvisningen" : "i sidepanelet"}`}
        // «Åpne underagent i» (Chat): side panel or main view; Ctrl/⌘-click and middle-click always open the full thread.
        onClick={(event) => subagentOpenTarget(settings.subagentOpenTarget, event) === "main-view"
          ? onOpenThread(child.childThreadId) : onOpenSubagent(child.childThreadId, child.title)}
        onAuxClick={(event) => { if (event.button === 1) { event.preventDefault(); onOpenThread(child.childThreadId); } }}>
        <span className="relative inline-flex">{childAgent ? <AgentBrandIcon brand={childAgent.brand} size={14} /> : <Bot size={14} aria-hidden="true" />}
          {running && <span aria-hidden="true" className="t3-live-dot t3-live-dot-sm" />}</span>
        <span className="t3-details-label">{child.title}</span>
        {child.role && <span className="t3-pill">{child.role}</span>}
        <span className="t3-details-meta" data-running={running || undefined}>{meta}</span>
      </button>
    </li>;
  };

  /** One T3 pull request row: icon, two-line title, number and a «Slå sammen» button that opens the in-app merge. */
  // «Åpne PR-er i appen» off: a PR click goes to the Git host instead of the in-app merge sheet.
  const openPr = (number: number, url?: string) => prClickTarget(settings.prOpenInApp, url) === "external" && url ? openExternal(url) : setPrDetail(number);
  const prRow = (number: number, title: string, draft = false, linked = false, url?: string) => <li key={number}>
    <div className="t3-details-pr-row" data-draft={draft || undefined}>
      {draft ? <GitPullRequestDraft size={14} aria-hidden="true" /> : <GitPullRequest size={14} aria-hidden="true" />}
      <button type="button" className="t3-details-pr-main text-left" onClick={() => openPr(number, url)}
        title={prClickTarget(settings.prOpenInApp, url) === "external" ? `Åpne #${number} på GitHub` : `Åpne #${number} i appen`}>
        <span className="t3-details-pr-name">{title}</span>
        <span className="t3-details-pr-number">#{number}{linked ? " · koblet" : ""}</span>
      </button>
      <span className="flex items-center gap-0.5">
        {linked && <button type="button" className="t3-tool size-6" aria-label="Fjern koblingen til pull requesten" title="Fjern kobling" disabled={!!pending}
          onClick={() => void run("unlink", () => linkReview(thread.id, null), "Tilknytningen er fjernet")}><Unlink size={12} aria-hidden="true" /></button>}
        <button type="button" className="t3-details-merge" onClick={() => openPr(number, url)}
          title="Se sjekker og slå sammen i appen" aria-label={`Slå sammen #${number}`}>
          <GitMerge size={12} aria-hidden="true" className="mr-1 inline" />Slå sammen
        </button>
      </span>
    </div>
  </li>;
  const stack: { number: number; title: string; draft: boolean; linked: boolean; url?: string }[] = [
    ...(review && isGitHubReview(review) ? [{
      number: review.number, linked: true, url: review.url, draft: !!prList?.items.find((item) => item.number === review.number)?.isDraft,
      title: prList?.items.find((item) => item.number === review.number)?.title ?? `${review.label} #${review.number} · ${review.repo}`,
    }] : []),
    ...others.map((item: GitHubItem) => ({ number: item.number, title: item.title, draft: !!item.isDraft, linked: false, url: item.url })),
  ];
  const hiddenPrs = Math.max(0, stack.length - 1);
  const prStack = stack.length > 0 && <div className="t3-details-prs">
    <ul className="grid gap-0.5" aria-label="Pull requests">
      {(morePrs ? stack : stack.slice(0, 1)).map((entry) => prRow(entry.number, entry.title, entry.draft, entry.linked, entry.url))}
    </ul>
    {hiddenPrs > 0 && <button type="button" className="t3-details-row t3-details-more" aria-expanded={morePrs} onClick={() => setMorePrs(!morePrs)}>
      <ChevronDown size={13} aria-hidden="true" /><span className="t3-details-label">{morePrs ? "Vis færre" : showMoreLabel(hiddenPrs)}</span>
    </button>}
  </div>;

  const usage = details?.usage;
  return (
    <aside ref={card} className="t3-details-card" aria-label="Tråddetaljer og lineage" tabIndex={-1} data-shortcut-scope=""
      onKeyDown={(event) => {
        // The card owns Escape: it closes the card and never reaches the composer (stop) or an approval (deny).
        if (event.key !== "Escape" || event.nativeEvent.isComposing) return;
        event.stopPropagation();
        if (!event.defaultPrevented) { event.preventDefault(); onClose(); }
      }}>
      <header className="t3-details-head">
        {agent && <AgentBrandIcon brand={agent.brand} size={15} />}
        <h2 title={thread.title}>{thread.title || "Ny tråd"}</h2>
        <button type="button" className="t3-tool" aria-label="Lukk tråddetaljer" title="Lukk" onClick={onClose}><X size={14} aria-hidden="true" /></button>
      </header>
      {(error || pollError) && <p role="alert" className="t3-surface-error">{error || pollError}</p>}

      {(rows.has("workspace") || rows.has("editor") || rows.has("scripts")) &&
      <Section title="Arbeidsområde" icon={thread.worktreePath ? <FolderGit2 size={12} aria-hidden="true" /> : <Laptop size={12} aria-hidden="true" />}>
        {rows.has("workspace") && <button type="button" className="t3-details-row" title={`${path} · kopier sti`} onClick={() => void copy(path, "Mappestien er kopiert")}>
          <span className="t3-details-label font-mono text-[0.75rem]">{path.split("/").filter(Boolean).at(-1) ?? path}</span>
          <span className="t3-details-meta">{thread.worktreePath ? "Arbeidstre" : "Lokal"}</span>
        </button>}
        {rows.has("editor") && <div className="t3-split-button w-full">
          {link ? <a href={link} onClick={externalLinkClick} className="t3-chip-button flex-1 justify-start"><EditorBrandIcon editor={editor} size={14} /> {openInEditorLabel(editor)}</a>
            : <button type="button" className="t3-chip-button flex-1 justify-start" onClick={() => void copy(editorShellCommand(path, editor), "Kommandoen er kopiert")}>
              <EditorBrandIcon editor={editor} size={14} /> {openInEditorLabel(editor)}</button>}
          <button type="button" className="t3-chip-button" aria-label="Velg editor" aria-haspopup="menu" aria-expanded={editorMenu} onClick={() => setEditorMenu(!editorMenu)}>
            <ChevronDown size={13} aria-hidden="true" /></button>
          {editorMenu && <EditorMenu current={editor} onClose={() => setEditorMenu(false)}
            onPick={(id) => { setEditorMenu(false); void updateSettings({ defaultEditor: id }); }} />}
        </div>}
        {rows.has("scripts") && <button type="button" className="t3-details-row text-muted" onClick={() => onOpenWorkspace("scripts")}>
          <Plus size={14} aria-hidden="true" /><span className="t3-details-label">Legg til prosjektskript</span>
          {project.actions.length > 0 && <span className="t3-details-meta">{project.actions.length}</span>}
        </button>}
      </Section>}

      {gitStatus?.isRepo && (rows.has("branch") || rows.has("linked-pr") || rows.has("commit-push") || rows.has("changes")) &&
      <Section title="Git og review" icon={<GitBranch size={12} aria-hidden="true" />}>
        {rows.has("branch") && <div className="relative">
          <button type="button" className="t3-details-row" aria-haspopup="dialog" aria-expanded={branchPicker} onClick={() => setBranchPicker(!branchPicker)}>
            <GitBranch size={14} aria-hidden="true" />
            <span className="t3-details-label font-mono text-[0.75rem]">{branch ?? "Frakoblet HEAD"}</span>
            {(gitStatus.ahead > 0 || gitStatus.behind > 0) && <span className="t3-details-meta">↑{gitStatus.ahead} ↓{gitStatus.behind}</span>}
            <ChevronDown size={12} aria-hidden="true" />
          </button>
          {branchPicker && <BranchPicker projectId={project.id} threadId={thread.id} current={branch} onClose={() => setBranchPicker(false)} />}
        </div>}
        {rows.has("linked-pr") && (review && isGitHubReview(review) ? prStack : review ? <div className="t3-details-pr">
          <a href={review.url} target="_blank" rel="noopener noreferrer" className="t3-details-pr-title" title={review.url}>
            <GitPullRequest size={14} aria-hidden="true" className="shrink-0 text-success" />
            <span className="truncate">{review.label} {review.label === "MR" ? "!" : "#"}{review.number}</span>
            <span className="truncate text-[0.6875rem] font-normal text-muted">{review.repo}</span>
            <ExternalLink size={12} aria-hidden="true" className="ml-auto shrink-0 text-muted" />
          </a>
          <div className="flex flex-wrap gap-1.5">
            <a href={review.url} target="_blank" rel="noopener noreferrer" className="t3-chip-button"><GitMerge size={13} aria-hidden="true" /> Slå sammen</a>
            <button type="button" className="t3-chip-button" disabled={!!pending} onClick={() => void run("unlink", () => linkReview(thread.id, null), "Tilknytningen er fjernet")}>
              <Unlink size={13} aria-hidden="true" /> Fjern kobling</button>
          </div>
        </div> : <>
          {others.length > 0 && prStack}
          <button type="button" className="t3-details-row text-muted" onClick={() => onOpenWorkspace(null)}>
            <Link2 size={14} aria-hidden="true" /><span className="t3-details-label">Knytt til eller opprett PR</span>
            {gitStatus.gitHost && <GitHostBrandIcon icon={gitStatus.gitHost.icon} size={13} />}
          </button>
        </>)}
        {rows.has("commit-push") && <button type="button" className="t3-details-row" onClick={() => onOpenWorkspace("commit")}>
          {pending === "commit" ? <LoaderCircle size={14} aria-hidden="true" className="motion-safe:animate-spin" /> : <ArrowUpFromLine size={14} aria-hidden="true" />}
          <span className="t3-details-label">Commit og push</span>
          {gitStatus.staged.length > 0 && <span className="t3-details-meta">{gitStatus.staged.length} klargjort</span>}
        </button>}
        {rows.has("changes") && <button type="button" className="t3-details-row" onClick={onOpenDiff}>
          <FileDiff size={14} aria-hidden="true" />
          <span className="t3-details-label">Endringer</span>
          {diffTotals && <span className="t3-stat-pill"><span className="text-success">+{diffTotals.additions.toLocaleString("nb-NO")}</span>
            <span className="text-danger">−{diffTotals.deletions.toLocaleString("nb-NO")}</span></span>}
          <ChevronRight size={13} aria-hidden="true" />
        </button>}
      </Section>}

      {(rows.has("lineage") || rows.has("previous-agents")) &&
      <Section title={live.length ? `Lineage · ${live.length} kjører` : "Lineage"} icon={<Workflow size={12} aria-hidden="true" />}
        action={<button type="button" className="t3-tool size-6" aria-label="Deleger oppgave" title="Deleger oppgave …" onClick={onDelegate}><Send size={12} aria-hidden="true" /></button>}>
        {rows.has("lineage") && parent && <button type="button" className="t3-details-row" onClick={() => onOpenThread(parent.id)} title="Gå til foreldertråden">
          <CornerLeftUp size={14} aria-hidden="true" /><span className="t3-details-label">Subagent av · {parent.title || "Ny tråd"}</span>
        </button>}
        {!details && <p className="text-[0.75rem] text-muted" role="status">Laster …</p>}
        {details && !details.children.length && !parent && <p className="text-[0.75rem] text-muted">Ingen underagenter ennå.</p>}
        {rows.has("lineage") && live.length > 0 && <ul className="grid" aria-label="Kjørende underagenter">{live.map(childRow)}</ul>}
        {rows.has("previous-agents") && previous.length > 0 && <>
          <button type="button" className="t3-details-row text-muted" aria-expanded={showPrevious} onClick={() => setShowPrevious(!showPrevious)}>
            <History size={14} aria-hidden="true" /><span className="t3-details-label">Tidligere agenter</span>
            <span className="t3-details-meta">{previous.length}</span>
            <ChevronRight size={13} aria-hidden="true" className={showPrevious ? "rotate-90" : ""} />
          </button>
          {showPrevious && <ul className="grid">{previous.map(childRow)}</ul>}
        </>}
      </Section>}

      {(rows.has("thread-id") || rows.has("tokens") || rows.has("turns") || rows.has("checkpoints") || rows.has("tags")) &&
      <Section title="Metadata" icon={<Hash size={12} aria-hidden="true" />}>
        <dl className="t3-details-kv">
          {rows.has("thread-id") && <><dt>Tråd-ID</dt>
          <dd><button type="button" className="inline-flex max-w-full items-center gap-1 font-mono text-[0.6875rem] hover:text-foreground" title="Kopier tråd-ID"
            onClick={() => { void navigator.clipboard.writeText(thread.id).then(() => { setCopied(true); setTimeout(() => setCopied(false), 1400); }).catch(() => {}); }}>
            <span className="truncate">{thread.id.slice(0, 13)}…</span>{copied ? <Check size={11} aria-label="Kopiert" /> : <Copy size={11} aria-hidden="true" />}
          </button></dd></>}
          {rows.has("tokens") && usage && <><dt>Tokens</dt><dd title={`${usage.inputTokens.toLocaleString("nb-NO")} inn · ${usage.outputTokens.toLocaleString("nb-NO")} ut`}>
            {numberFormat.format(usage.inputTokens)} inn · {numberFormat.format(usage.outputTokens)} ut</dd></>}
          {rows.has("turns") && usage && <><dt>Turer</dt><dd>{usage.turns}</dd></>}
          {rows.has("checkpoints") && details && <><dt>Sjekkpunkter</dt><dd>{details.checkpoints.length}</dd></>}
        </dl>
        {rows.has("tags") && <div className="t3-details-tags" aria-label="Merkelapper">
          <Tag size={12} aria-hidden="true" className="text-muted" />
          {thread.tags.map((tag) => <span key={tag} className="t3-pill">{tag}
            <button type="button" aria-label={`Fjern merkelapp ${tag}`} className="-mr-1 hover:text-foreground"
              onClick={() => void run("tags", () => updateThread(thread.id, { tags: thread.tags.filter((entry) => entry !== tag) }))}><X size={10} aria-hidden="true" /></button>
          </span>)}
          <input value={tagDraft} onChange={(event) => setTagDraft(event.target.value)} placeholder="+ merkelapp" aria-label="Legg til merkelapp"
            onKeyDown={(event) => { if (event.key === "Enter") { event.preventDefault(); addTag(); } }} onBlur={() => { if (tagDraft.trim()) addTag(); }} />
        </div>}
      </Section>}
      <div className="t3-details-section">
        <button type="button" className="t3-details-row text-muted" onClick={() => onOpenWorkspace(null)}>
          <SquareTerminal size={14} aria-hidden="true" /><span className="t3-details-label">Åpne arbeidsområde og Git</span><ChevronRight size={13} aria-hidden="true" />
        </button>
      </div>
      {prDetail !== null && <ModalFrame title={`Pull request #${prDetail}`} header={false} widthClass="max-w-2xl" layoutClass="overflow-hidden"
        onClose={() => setPrDetail(null)}>
        <div className="t3-pr-modal-body">
          <PrDetailLoader projectId={project.id} threadId={thread.id} number={prDetail} onClose={() => setPrDetail(null)}
            onMerged={notify} onOpenFile={onOpenFile && ((file) => { setPrDetail(null); onOpenFile(file); })} />
        </div>
      </ModalFrame>}
    </aside>
  );
}
