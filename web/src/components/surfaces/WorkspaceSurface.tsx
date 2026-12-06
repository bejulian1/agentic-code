import { Fragment, useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import {
  ArrowDown, ArrowDownToLine, ArrowUp, ArrowUpFromLine, ChevronDown, Copy, ExternalLink, FileCode, FolderGit2, GitBranch, GitCommitHorizontal,
  GitPullRequest, History, Link2, Monitor, Play, Plus, RefreshCw, SquarePen, Trash2, Unlink,
} from "lucide-react";
import type { GitCommit, GitWorktree, Project, ProjectActionRunResult, Thread } from "../../../../shared/protocol.ts";
import { editorLink, editorShellCommand, openInEditorLabel } from "../../lib/settings-compat.ts";
import { externalLinkClick } from "../../lib/external-link.ts";
import { useAppStore } from "../../state/store.tsx";
import { BranchPicker } from "../BranchToolbar.tsx";
import { EditorBrandIcon, GitHostBrandIcon } from "../BrandIcons.tsx";
import { ApiRequestError } from "../../lib/api.ts";
import { AnsiOutput } from "./TerminalSurface.tsx";
import { ConfirmStrip } from "./DiffSurface.tsx";
import { EditorMenu } from "./FilesSurface.tsx";
import { actionError } from "../SettingsPrimitives.tsx";
import { formatAge } from "../Sidebar.tsx";

export type WorkspaceFocus = "workspace" | "scripts" | "commit" | "worktrees" | "review" | null;

function Section({ id, title, action, children }: { id: string; title: string; action?: ReactNode; children: ReactNode }) {
  return <section className="t3-ws-section" data-section={id} aria-label={title}>
    <div className="t3-ws-heading"><h3>{title}</h3>{action}</div>
    {children}
  </section>;
}

/** Arbeidsområde, Git og synk: editor, branch, sync, commit, PR, log, worktrees and runnable project scripts. */
export function WorkspaceSurface({ project, thread, focus, notify, onOpenDiff, onLinkReview, onOpenWorktreeThread, onOpenProjectSettings }: {
  project: Project; thread: Thread | null; focus?: WorkspaceFocus; notify: (message: string) => void; onOpenDiff: () => void;
  onLinkReview: () => void; onOpenWorktreeThread: (worktree: GitWorktree) => Promise<void>; onOpenProjectSettings: () => void;
}) {
  const { client, gitStatus, refreshGit, preferences, updateSettings, linkReview, reportError } = useAppStore();
  const threadId = thread?.id;
  const [pending, setPending] = useState<string | null>(null);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const [picker, setPicker] = useState(false);
  const [editorMenu, setEditorMenu] = useState(false);
  const [log, setLog] = useState<GitCommit[]>([]);
  const [worktreeBranch, setWorktreeBranch] = useState("");
  const [showWorktreeForm, setShowWorktreeForm] = useState(false);
  /** The worktree being confirmed for deletion; `force` once the server reported uncommitted changes. */
  const [removing, setRemoving] = useState<{ path: string; force: boolean } | null>(null);
  const [prForm, setPrForm] = useState<{ title: string; body: string; draft: boolean } | null>(null);
  const [outputs, setOutputs] = useState<Record<string, ProjectActionRunResult>>({});
  const root = useRef<HTMLDivElement>(null);
  const path = thread?.worktreePath || project.path;
  const editor = preferences.defaultEditor;
  const link = editorLink(path, editor);
  const review = thread?.linkedReview;
  const host = gitStatus?.gitHost;
  const changed = gitStatus ? new Set([...gitStatus.staged, ...gitStatus.unstaged, ...gitStatus.untracked]).size : 0;

  useEffect(() => {
    if (!gitStatus?.isRepo) return;
    let alive = true;
    void client.gitLog(project.id, threadId, 12).then((value) => { if (alive) setLog(value); }).catch(() => {});
    return () => { alive = false; };
  }, [client, project.id, threadId, gitStatus]);

  useEffect(() => {
    if (!focus) return;
    requestAnimationFrame(() => {
      const target = root.current?.querySelector<HTMLElement>(`[data-section="${focus}"]`);
      target?.scrollIntoView({ block: "start", behavior: "smooth" });
      (target?.querySelector<HTMLElement>("textarea, input, button:not(:disabled)"))?.focus({ preventScroll: true });
    });
  }, [focus]);

  async function run(key: string, action: () => Promise<unknown>, success?: string) {
    setPending(key);
    setError("");
    try {
      await action();
      refreshGit();
      if (success) notify(success);
      return true;
    } catch (failure) { setError(actionError(failure)); return false; }
    finally { setPending(null); }
  }

  function focusRemoveTrigger(target: string) {
    requestAnimationFrame(() => {
      const trigger = root.current?.querySelector<HTMLButtonElement>(`[data-remove-trigger="${CSS.escape(target)}"]`);
      (trigger?.isConnected ? trigger : root.current?.querySelector<HTMLElement>('[data-section="worktrees"] button:not(:disabled)'))?.focus({ preventScroll: true });
    });
  }

  /** Deletes without --force first; only a «worktree_dirty» conflict offers the second, forced confirmation. */
  async function removeWorktree(worktree: GitWorktree, name: string, force: boolean) {
    setPending("remove-worktree");
    setError("");
    try {
      await client.removeWorktree(project.id, { path: worktree.path, force });
      setRemoving(null);
      refreshGit();
      notify(`Arbeidstreet ${name} er slettet`);
      focusRemoveTrigger(worktree.path);
    } catch (failure) {
      if (!force && failure instanceof ApiRequestError && failure.code === "worktree_dirty") setRemoving({ path: worktree.path, force: true });
      else { setRemoving(null); setError(actionError(failure)); focusRemoveTrigger(worktree.path); }
    } finally { setPending(null); }
  }

  async function copy(value: string, text: string) {
    try { await navigator.clipboard.writeText(value); notify(text); } catch { setError("Kunne ikke kopiere til utklippstavlen."); }
  }

  function commit(event: FormEvent, push: boolean) {
    event.preventDefault();
    const text = message.trim();
    if (!text || !gitStatus?.staged.length) return;
    void run(push ? "commit-push" : "commit", async () => {
      const result = await client.commit(project.id, { message: text }, threadId);
      setMessage("");
      if (push) await client.syncGit(project.id, { action: "push", setUpstream: true }, threadId);
      notify(push ? `Commit ${result.sha.slice(0, 7)} er pushet` : `Commit opprettet · ${result.sha.slice(0, 7)}`);
    });
  }

  const busy = pending !== null;
  return (
    <div ref={root} className="t3-workspace-surface">
      {error && <p role="alert" className="t3-surface-error">{error}</p>}
      <Section id="workspace" title="Arbeidsområde">
        <div className="t3-ws-row">
          <Monitor size={14} aria-hidden="true" />
          <span className="t3-ws-label" title={path}>{path}</span>
          <button type="button" className="t3-tool" aria-label="Kopier mappesti" title="Kopier mappesti" onClick={() => void copy(path, "Mappestien er kopiert")}>
            <Copy size={13} aria-hidden="true" />
          </button>
        </div>
        <div className="t3-split-button t3-ws-editor">
          {link ? <a href={link} onClick={externalLinkClick} className="t3-chip-button"><EditorBrandIcon editor={editor} size={14} /> {openInEditorLabel(editor)}</a>
            : <button type="button" className="t3-chip-button" onClick={() => void copy(editorShellCommand(path, editor), "Kommandoen er kopiert")}>
              <EditorBrandIcon editor={editor} size={14} /> {editor === "terminal" ? "Kopier cd-kommando" : `Kopier ${openInEditorLabel(editor).replace(/^Åpne i /, "")}-kommando`}
            </button>}
          <button type="button" className="t3-chip-button" aria-label="Velg editor" aria-expanded={editorMenu} onClick={() => setEditorMenu(!editorMenu)}>
            <ChevronDown size={12} aria-hidden="true" />
          </button>
          {editorMenu && <EditorMenu current={editor} onClose={() => setEditorMenu(false)}
            onPick={(id) => { setEditorMenu(false); void updateSettings({ defaultEditor: id }).catch(reportError); }} />}
        </div>
        {host && URL.canParse(host.remoteWebUrl) && <a className="t3-ws-row t3-ws-link" href={host.remoteWebUrl} target="_blank" rel="noopener noreferrer">
          <GitHostBrandIcon icon={host.icon} size={14} /><span className="t3-ws-label">{host.hostName} · {host.repo}</span><ExternalLink size={12} aria-hidden="true" />
        </a>}
      </Section>

      {gitStatus?.isRepo && <Section id="branch" title="Gren og synkronisering">
        <div className="t3-ws-row relative">
          <GitBranch size={14} aria-hidden="true" />
          <button type="button" className="t3-ws-branch" aria-haspopup="dialog" aria-expanded={picker} onClick={() => setPicker(!picker)}>
            <span className="truncate font-mono">{gitStatus.branch ?? "Frakoblet HEAD"}</span><ChevronDown size={12} aria-hidden="true" />
          </button>
          <span className="t3-ahead-behind" aria-label={`${gitStatus.ahead} foran, ${gitStatus.behind} bak`}>
            <ArrowUp size={11} aria-hidden="true" />{gitStatus.ahead}<ArrowDown size={11} aria-hidden="true" />{gitStatus.behind}
          </span>
          {picker && <BranchPicker projectId={project.id} threadId={threadId} current={gitStatus.branch} onClose={() => setPicker(false)}
            onChanged={(branch) => notify(`Byttet til ${branch}`)} />}
        </div>
        <div className="t3-ws-buttons">
          <button type="button" className="t3-chip-button" disabled={busy} onClick={() => void run("fetch", () => client.syncGit(project.id, { action: "fetch" }, threadId), "Hentet fra fjernlageret")}>
            <RefreshCw size={13} aria-hidden="true" className={pending === "fetch" ? "motion-safe:animate-spin" : ""} /> Fetch
          </button>
          <button type="button" className="t3-chip-button" disabled={busy} onClick={() => void run("pull", () => client.syncGit(project.id, { action: "pull" }, threadId), "Pull fullført")}>
            <ArrowDownToLine size={13} aria-hidden="true" /> Pull{gitStatus.behind ? ` ${gitStatus.behind}` : ""}
          </button>
          <button type="button" className="t3-chip-button" disabled={busy} onClick={() => void run("push", () => client.syncGit(project.id, { action: "push", setUpstream: true }, threadId), "Push fullført")}>
            <ArrowUpFromLine size={13} aria-hidden="true" /> Push{gitStatus.ahead ? ` ${gitStatus.ahead}` : ""}
          </button>
        </div>
      </Section>}

      {gitStatus?.isRepo && <Section id="commit" title="Endringer og commit">
        <button type="button" className="t3-ws-row t3-ws-link" onClick={onOpenDiff}>
          <FileCode size={14} aria-hidden="true" />
          <span className="t3-ws-label"><strong className="font-medium">Endringer</strong> <span className="text-muted">
            {changed} {changed === 1 ? "fil" : "filer"} · {gitStatus.staged.length} klargjort</span></span>
          <ExternalLink size={12} aria-hidden="true" className="opacity-0" />
        </button>
        <form className="t3-ws-commit" onSubmit={(event) => commit(event, false)}>
          <textarea value={message} onChange={(event) => setMessage(event.target.value)} rows={2} aria-label="Commit-melding"
            placeholder={gitStatus.staged.length ? "Beskriv endringen" : "Klargjør minst én fil i diffen først"} disabled={busy} />
          <div className="t3-ws-buttons">
            <button type="submit" className="t3-chip-button t3-primary" disabled={busy || !message.trim() || !gitStatus.staged.length}>
              <GitCommitHorizontal size={13} aria-hidden="true" /> {pending === "commit" ? "Committer…" : "Commit"}
            </button>
            <button type="button" className="t3-chip-button" disabled={busy || !message.trim() || !gitStatus.staged.length} onClick={(event) => commit(event, true)}>
              <ArrowUpFromLine size={13} aria-hidden="true" /> {pending === "commit-push" ? "Pusher…" : "Commit og push"}
            </button>
          </div>
        </form>
      </Section>}

      {gitStatus?.isRepo && <Section id="review" title="Pull request">
        {review ? <div className="t3-ws-review">
          <GitPullRequest size={14} aria-hidden="true" className="text-success" />
          <a href={review.url} target="_blank" rel="noopener noreferrer" className="t3-ws-label">
            {[`${review.label} ${review.label === "MR" ? "!" : "#"}${review.number}`, review.repo?.trim()].filter(Boolean).join(" · ")}
          </a>
          <button type="button" className="t3-tool" aria-label="Fjern tilknytning" title="Fjern tilknytning" disabled={busy}
            onClick={() => thread && void run("unlink", () => linkReview(thread.id, null), "Tilknytningen er fjernet")}><Unlink size={13} aria-hidden="true" /></button>
        </div> : <div className="t3-ws-buttons">
          {thread && <button type="button" className="t3-chip-button" onClick={onLinkReview}><Link2 size={13} aria-hidden="true" /> Knytt til PR/MR</button>}
          {(host?.hostId === "github" || host?.hostId === "github-enterprise") && <button type="button" className="t3-chip-button" aria-expanded={!!prForm}
            onClick={() => setPrForm(prForm ? null : { title: thread?.title ?? "", body: "", draft: true })}><Plus size={13} aria-hidden="true" /> Opprett PR</button>}
          {gitStatus.compareUrl && <a className="t3-chip-button" href={gitStatus.compareUrl} target="_blank" rel="noopener noreferrer"><ExternalLink size={13} aria-hidden="true" /> Sammenlign</a>}
        </div>}
        {prForm && !review && <form className="t3-ws-commit" onSubmit={(event) => {
          event.preventDefault();
          void run("pr", async () => {
            const { url } = await client.createPullRequest(project.id, { title: prForm.title.trim(), body: prForm.body, draft: prForm.draft }, threadId);
            if (thread) await linkReview(thread.id, url);
            setPrForm(null);
          }, "Pull requesten er opprettet");
        }}>
          <input value={prForm.title} onChange={(event) => setPrForm({ ...prForm, title: event.target.value })} aria-label="Tittel" placeholder="Tittel" required />
          <textarea value={prForm.body} onChange={(event) => setPrForm({ ...prForm, body: event.target.value })} rows={3} aria-label="Beskrivelse" placeholder="Beskrivelse (valgfritt)" />
          <label className="flex items-center gap-2 text-[0.78125rem] text-muted"><input type="checkbox" checked={prForm.draft}
            onChange={(event) => setPrForm({ ...prForm, draft: event.target.checked })} /> Utkast</label>
          <button type="submit" className="t3-chip-button t3-primary" disabled={busy || !prForm.title.trim()}>{pending === "pr" ? "Oppretter…" : "Opprett pull request"}</button>
        </form>}
      </Section>}

      {gitStatus?.isRepo && log.length > 0 && <Section id="log" title="Siste commits">
        <ol className="t3-ws-log">
          {log.map((entry) => <li key={entry.sha} title={`${entry.sha}\n${entry.author}`}>
            <History size={12} aria-hidden="true" className="shrink-0 text-faint" />
            <code>{entry.shortSha}</code>
            <span className="truncate">{entry.subject}</span>
            {entry.refs.filter((ref) => !ref.startsWith("tag:")).slice(0, 1).map((ref) => <span key={ref} className="t3-pill">{ref.replace(/^HEAD -> /, "")}</span>)}
            <span className="ml-auto shrink-0 tabular-nums text-faint">{formatAge(Date.now() - Date.parse(entry.date))}</span>
          </li>)}
        </ol>
      </Section>}

      {gitStatus?.isRepo && <Section id="worktrees" title={`Arbeidstrær · ${gitStatus.worktrees.length}`} action={
        <button type="button" className="t3-tool" aria-expanded={showWorktreeForm} aria-label="Nytt arbeidstre" title="Nytt arbeidstre"
          onClick={() => setShowWorktreeForm(!showWorktreeForm)}><Plus size={14} aria-hidden="true" /></button>}>
        <ul className="t3-ws-list">
          {gitStatus.worktrees.map((worktree) => {
            const name = worktree.branch ?? worktree.head?.slice(0, 8) ?? "Frakoblet HEAD";
            const main = worktree.path === project.path;
            const confirming = removing?.path === worktree.path ? removing : null;
            return <Fragment key={worktree.path}><li className="t3-ws-row" data-current={worktree.path === path || undefined}>
              <FolderGit2 size={14} aria-hidden="true" />
              <span className="t3-ws-label font-mono" title={worktree.path}>{name}</span>
              <button type="button" className="t3-tool" disabled={busy} aria-label={`Ny tråd i arbeidstreet ${name}`} title="Ny tråd i arbeidstreet"
                onClick={() => void run("open-worktree", () => onOpenWorktreeThread(worktree))}><SquarePen size={13} aria-hidden="true" /></button>
              {!main && <button type="button" className="t3-tool" disabled={busy} aria-label={`Slett arbeidstreet ${name}`} title="Slett arbeidstre"
                data-remove-trigger={worktree.path} aria-expanded={!!confirming}
                onClick={() => setRemoving(confirming ? null : { path: worktree.path, force: false })}><Trash2 size={13} aria-hidden="true" /></button>}
            </li>
            {confirming && <li className="list-none">
              <ConfirmStrip key={confirming.force ? "force" : "plain"} label={`Slett arbeidstreet ${name}`} busy={busy}
                confirmLabel={confirming.force ? "Slett likevel" : "Slett"}
                onCancel={() => { setRemoving(null); focusRemoveTrigger(worktree.path); }}
                onConfirm={() => void removeWorktree(worktree, name, confirming.force)}>
                {confirming.force ? <>
                  <p>Arbeidstreet «{name}» har endringer som ikke er committet.</p>
                  <p>«Slett likevel» forkaster dem permanent. Dette kan ikke angres.</p>
                </> : <>
                  <p>Mappen <code className="font-mono">{worktree.path}</code> fjernes. Grenen beholdes.</p>
                  <p>Har arbeidstreet endringer som ikke er committet, blir du spurt én gang til.</p>
                </>}
              </ConfirmStrip>
            </li>}
            </Fragment>;
          })}
        </ul>
        {showWorktreeForm && <form className="t3-ws-commit" onSubmit={(event) => {
          event.preventDefault();
          const branch = worktreeBranch.trim();
          if (branch) void run("worktree", () => client.createWorktree(project.id, branch).then(() => { setWorktreeBranch(""); setShowWorktreeForm(false); }), `Arbeidstre opprettet · ${branch}`);
        }}>
          <input value={worktreeBranch} onChange={(event) => setWorktreeBranch(event.target.value)} placeholder="f.eks. feat/min-oppgave" aria-label="Ny gren" required />
          <button type="submit" className="t3-chip-button t3-primary" disabled={busy || !worktreeBranch.trim()}>{pending === "worktree" ? "Oppretter…" : "Opprett arbeidstre"}</button>
        </form>}
      </Section>}

      <Section id="scripts" title="Prosjektskript" action={<button type="button" className="t3-tool" aria-label="Legg til prosjektskript" title="Legg til prosjektskript"
        onClick={onOpenProjectSettings}><Plus size={14} aria-hidden="true" /></button>}>
        {!project.actions.length && <p className="text-[0.78125rem] text-muted">Ingen skript ennå. Legg til for eksempel «npm test» i prosjektinnstillingene.</p>}
        <ul className="t3-ws-list">
          {project.actions.map((action) => {
            const result = outputs[action.id];
            return <li key={action.id} className="t3-ws-script">
              <div className="t3-ws-row">
                <Play size={13} aria-hidden="true" />
                <span className="t3-ws-label" title={action.command}>{action.name} <code className="text-faint">{action.command}</code></span>
                {result && <span className={`t3-pill ${result.exitCode === 0 ? "text-success" : "text-danger"}`}>{result.exitCode === 0 ? "OK" : `Kode ${result.exitCode}`}</span>}
                <button type="button" className="t3-chip-button" disabled={busy} onClick={() => void run(`action/${action.id}`, async () => {
                  const value = await client.runProjectAction(project.id, action.id, threadId);
                  setOutputs((current) => ({ ...current, [action.id]: value }));
                })}>{pending === `action/${action.id}` ? "Kjører…" : "Kjør"}</button>
              </div>
              {result && (result.stdout || result.stderr) && <details className="t3-ws-output" open={result.exitCode !== 0}>
                <summary>Utdata · {(result.durationMs / 1000).toLocaleString("nb-NO", { maximumFractionDigits: 1 })} s</summary>
                {result.stdout && <pre aria-label="Standard utdata"><AnsiOutput text={result.stdout} /></pre>}
                {result.stderr && <pre aria-label="Feilutdata" className="text-danger"><AnsiOutput text={result.stderr} /></pre>}
              </details>}
            </li>;
          })}
        </ul>
      </Section>
    </div>
  );
}
