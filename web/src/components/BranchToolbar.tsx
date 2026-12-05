import { useEffect, useId, useMemo, useRef, useState, type ReactNode } from "react";
import { Check, ChevronDown, Copy, FileDiff, FolderGit2, GitBranch, Laptop, LoaderCircle, Lock, Plus, Search } from "lucide-react";
import type { GitBranches } from "../../../shared/protocol.ts";
import { isValidBranchName } from "../lib/settings-compat.ts";
import { useAppStore } from "../state/store.tsx";
import { actionError } from "./SettingsPrimitives.tsx";

/** Groups local and remote refs for the picker, current branch first, filtered by the query. */
export function branchGroups(branches: GitBranches | null, query: string) {
  const term = query.trim().toLocaleLowerCase("nb");
  const match = (name: string) => !term || name.toLocaleLowerCase("nb").includes(term);
  const local = (branches?.local ?? []).filter(match).sort((a, b) => Number(b === branches?.current) - Number(a === branches?.current) || a.localeCompare(b));
  const localSet = new Set(branches?.local ?? []);
  const remote = (branches?.remote ?? []).filter((name) => !name.endsWith("/HEAD") && match(name));
  const exact = !!term && [...localSet, ...(branches?.remote ?? [])].some((name) => name.toLocaleLowerCase("nb") === term);
  return { local, remote, canCreate: !!query.trim() && !exact && isValidBranchName(query.trim()) };
}

/**
 * Searchable branch popover: local and remote refs, current indicator, switch, create-from-query and
 * copy name. Remote refs check out as a local tracking branch.
 */
export function BranchPicker({ projectId, threadId, current, onClose, onChanged, align = "left", placement = "below" }: {
  projectId: string; threadId?: string; current: string | null; onClose: () => void; onChanged?: (branch: string) => void;
  align?: "left" | "right"; placement?: "above" | "below";
}) {
  const { client, refreshGit } = useAppStore();
  const [branches, setBranches] = useState<GitBranches | null>(null);
  const [query, setQuery] = useState("");
  const [pending, setPending] = useState<string | null>(null);
  const [error, setError] = useState("");
  const [copied, setCopied] = useState<string | null>(null);
  const [active, setActive] = useState(0);
  const root = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const listId = useId();

  useEffect(() => {
    let alive = true;
    void client.listBranches(projectId, threadId).then((value) => { if (alive) setBranches(value); })
      .catch((failure) => { if (alive) setError(actionError(failure)); });
    input.current?.focus();
    return () => { alive = false; };
  }, [client, projectId, threadId]);

  useEffect(() => {
    function outside(event: PointerEvent) {
      if (!root.current?.parentElement?.contains(event.target as Node)) onClose();
    }
    document.addEventListener("pointerdown", outside);
    return () => document.removeEventListener("pointerdown", outside);
  }, [onClose]);

  const { local, remote, canCreate } = branchGroups(branches, query);
  const rows = useMemo(() => [
    ...(canCreate ? [{ kind: "create" as const, name: query.trim() }] : []),
    ...local.map((name) => ({ kind: "local" as const, name })),
    ...remote.map((name) => ({ kind: "remote" as const, name })),
  ], [canCreate, local, remote, query]);
  useEffect(() => { setActive(0); }, [query]);

  async function choose(row: typeof rows[number]) {
    if (pending) return;
    if (row.kind === "local" && row.name === (branches?.current ?? current)) { onClose(); return; }
    setPending(row.name);
    setError("");
    try {
      if (row.kind === "create") await client.checkoutBranch(projectId, { branch: row.name, create: true, ...(branches?.current && { startPoint: branches.current }) }, threadId);
      else if (row.kind === "remote") {
        const name = row.name.replace(/^[^/]+\//, "");
        const exists = branches?.local.includes(name);
        await client.checkoutBranch(projectId, exists ? { branch: name } : { branch: name, create: true, startPoint: row.name }, threadId);
      } else await client.checkoutBranch(projectId, { branch: row.name }, threadId);
      refreshGit();
      onChanged?.(row.kind === "remote" ? row.name.replace(/^[^/]+\//, "") : row.name);
      onClose();
    } catch (failure) { setError(actionError(failure)); }
    finally { setPending(null); }
  }

  async function copy(name: string) {
    try { await navigator.clipboard.writeText(name); setCopied(name); setTimeout(() => setCopied(null), 1400); } catch { /* ignore */ }
  }

  const row = (entry: typeof rows[number], index: number): ReactNode => {
    const selected = entry.kind === "local" && entry.name === (branches?.current ?? current);
    return <li key={`${entry.kind}/${entry.name}`} id={`${listId}-${index}`} role="option" aria-selected={index === active}
      className="t3-branch-row" data-active={index === active || undefined} onPointerMove={() => setActive(index)}>
      <button type="button" disabled={!!pending} onClick={() => void choose(entry)} title={entry.kind === "create" ? "Opprett og bytt til gren" : "Bytt til gren"}>
        {entry.kind === "create" ? <Plus size={13} aria-hidden="true" /> : <GitBranch size={13} aria-hidden="true" className={entry.kind === "remote" ? "opacity-60" : ""} />}
        <span className="truncate font-mono text-[0.75rem]">{entry.kind === "create" ? <>Opprett og bytt til <strong>{entry.name}</strong></> : entry.name}</span>
        {pending === entry.name ? <LoaderCircle size={12} aria-label="Bytter" className="ml-auto shrink-0 motion-safe:animate-spin" />
          : selected ? <Check size={13} aria-label="Gjeldende gren" className="ml-auto shrink-0 text-accent-fg" /> : null}
      </button>
      {entry.kind !== "create" && <button type="button" className="t3-branch-copy" aria-label={`Kopier grennavn ${entry.name}`} title="Kopier grennavn"
        onClick={() => void copy(entry.name)}>{copied === entry.name ? <Check size={12} aria-hidden="true" /> : <Copy size={12} aria-hidden="true" />}</button>}
    </li>;
  };

  let index = -1;
  return (
    <div ref={root} role="dialog" aria-label="Velg gren" data-shortcut-scope="" data-overflow=""
      className={`t3-branch-picker ${align === "right" ? "right-0" : "left-0"} ${placement === "above" ? "bottom-full mb-1.5" : "top-full mt-1.5"}`}
      onKeyDown={(event) => {
        if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); onClose(); }
        else if (event.key === "ArrowDown" || event.key === "ArrowUp") {
          event.preventDefault();
          if (rows.length) setActive((value) => (value + (event.key === "ArrowDown" ? 1 : rows.length - 1)) % rows.length);
        } else if (event.key === "Enter" && event.target === input.current && rows[active]) { event.preventDefault(); void choose(rows[active]); }
      }}>
      <label className="t3-search-field">
        <Search size={13} aria-hidden="true" />
        <input ref={input} value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Søk etter grener eller skriv et nytt navn"
          aria-label="Søk etter grener" role="combobox" aria-expanded="true" aria-controls={listId}
          aria-activedescendant={rows.length ? `${listId}-${active}` : undefined} spellCheck={false} autoComplete="off" />
      </label>
      {error && <p role="alert" className="t3-surface-error">{error}</p>}
      <ul id={listId} role="listbox" aria-label="Grener" className="t3-branch-list">
        {!branches && !error && <li className="t3-surface-empty" role="status">Laster grener…</li>}
        {canCreate && row(rows[++index], index)}
        {local.length > 0 && <li role="presentation" className="t3-branch-heading">Lokale grener</li>}
        {local.map(() => row(rows[++index], index))}
        {remote.length > 0 && <li role="presentation" className="t3-branch-heading">Fjerngrener</li>}
        {remote.map(() => row(rows[++index], index))}
        {branches && !rows.length && <li className="t3-surface-empty">Ingen grener passer søket.</li>}
      </ul>
    </div>
  );
}

/**
 * The strip under the composer: workspace mode (locked once the thread has started), the branch picker
 * and a dirty-file badge that opens the diff.
 */
export function BranchToolbar({ onOpenDiff }: { onOpenDiff?: () => void }) {
  const { project, thread, gitStatus, workspaceMode, patchDraft, draftOptions } = useAppStore();
  const [picker, setPicker] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  if (!project) return null;
  const inWorktree = thread ? !!thread.worktreePath : workspaceMode === "worktree";
  const branch = gitStatus?.branch ?? thread?.branch ?? null;
  const dirty = gitStatus ? new Set([...gitStatus.staged, ...gitStatus.unstaged, ...gitStatus.untracked]).size : 0;
  const review = thread?.linkedReview;
  return (
    <div className="t3-branch-toolbar" role="toolbar" aria-label="Arbeidsområde og gren">
      {thread ? <span className="t3-strip-button" data-locked="" title={`${inWorktree ? "Arbeidstre" : "Gjeldende mappe"} · ${thread.worktreePath ?? project.path}. Låst etter første melding.`}>
        {inWorktree ? <FolderGit2 size={12.5} aria-hidden="true" /> : <Laptop size={12.5} aria-hidden="true" />}
        {inWorktree ? "Arbeidstre" : "Gjeldende mappe"}
        <Lock size={10} aria-hidden="true" className="opacity-60" />
      </span> : <div role="radiogroup" aria-label="Arbeidsområde" className="t3-strip-group">
        <button type="button" role="radio" aria-checked={!inWorktree} className="t3-strip-button" title="Arbeid direkte i prosjektmappen"
          onClick={() => patchDraft({ workspaceMode: "local" })}><Laptop size={12.5} aria-hidden="true" /> Gjeldende mappe</button>
        <button type="button" role="radio" aria-checked={inWorktree} className="t3-strip-button" title="Lag et eget Git-arbeidstre for tråden"
          onClick={() => patchDraft({ workspaceMode: "worktree" })}><FolderGit2 size={12.5} aria-hidden="true" /> Arbeidstre</button>
        {inWorktree && <input value={draftOptions.branch} onChange={(event) => patchDraft({ branch: event.target.value })}
          aria-label="Navn på ny gren (valgfritt)" placeholder="ny gren (valgfritt)" spellCheck={false} className="t3-strip-input" />}
      </div>}
      <span className="flex-1" />
      {review && <a href={review.url} target="_blank" rel="noreferrer" className="t3-strip-button text-accent-fg" title={`Åpne ${review.label} #${review.number}`}>
        {review.label === "MR" ? "!" : "#"}{review.number}
      </a>}
      {dirty > 0 && onOpenDiff && <button type="button" className="t3-strip-button t3-dirty-badge" onClick={onOpenDiff}
        title={`${dirty} endrede filer · åpne diff`} aria-label={`${dirty} endrede filer, åpne diff`}>
        <FileDiff size={12} aria-hidden="true" /> {dirty}
      </button>}
      {gitStatus?.isRepo && <span className="relative">
        <button ref={trigger} type="button" className="t3-strip-button max-w-52" aria-haspopup="dialog" aria-expanded={picker}
          title={branch ? `Gren: ${branch}` : "Velg gren"} onClick={() => setPicker(!picker)}>
          <GitBranch size={12.5} aria-hidden="true" className="shrink-0" />
          <span className="truncate font-mono text-[0.6875rem]">{branch ?? "Frakoblet HEAD"}</span>
          <ChevronDown size={11} aria-hidden="true" className="shrink-0 opacity-70" />
        </button>
        {picker && <BranchPicker projectId={project.id} threadId={thread?.id} current={branch} align="right" placement="above"
          onClose={() => { setPicker(false); trigger.current?.focus(); }} />}
      </span>}
    </div>
  );
}
