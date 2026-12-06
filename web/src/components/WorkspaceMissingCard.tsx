import { useCallback, useEffect, useState } from "react";
import { FolderX, LoaderCircle } from "lucide-react";
import { ApiRequestError, type createApi } from "../lib/api.ts";
import "./workspace-missing-card.css";

/** Listing the workspace root answers 404 `file_not_found` when the folder is gone from disk. */
export function isWorkspaceMissing(error: unknown) {
  return error instanceof ApiRequestError && error.status === 404 && error.code === "file_not_found";
}

type Probe = { key: string; missing: boolean };

/**
 * Probes whether the project (or the thread's worktree) folder still exists. Re-runs when the project, thread or
 * `revision` changes (for example after an error notice in the timeline) and on `recheck()`.
 */
export function useWorkspaceProbe(client: Pick<ReturnType<typeof createApi>, "listWorkspaceFiles">,
  projectId: string | null | undefined, threadId: string | null | undefined, revision = 0) {
  const key = `${projectId ?? ""}/${threadId ?? ""}`;
  const [probe, setProbe] = useState<Probe | null>(null);
  const [checking, setChecking] = useState(false);
  const [manual, setManual] = useState(0);

  useEffect(() => {
    if (!projectId) return;
    const controller = new AbortController();
    setChecking(true);
    void client.listWorkspaceFiles(projectId, "", threadId ?? undefined, controller.signal)
      .then(() => { if (!controller.signal.aborted) setProbe({ key, missing: false }); })
      .catch((failure) => { if (!controller.signal.aborted) setProbe({ key, missing: isWorkspaceMissing(failure) }); })
      .finally(() => { if (!controller.signal.aborted) setChecking(false); });
    return () => controller.abort();
  }, [client, projectId, threadId, key, revision, manual]);

  const recheck = useCallback(() => setManual((value) => value + 1), []);
  return { missing: probe?.key === key && probe.missing, checking, recheck };
}

/**
 * T3's warm amber «Arbeidsmappen mangler» card above the composer: the thread's folder no longer exists on disk.
 * Offers the affected project's settings (where the missing folder is explained), to hide the card, or to check again.
 */
export function WorkspaceMissingCard({ path, checking = false, onChangeFolder, onContinue, onRecheck }: {
  path: string; checking?: boolean; onChangeFolder?: () => void; onContinue: () => void; onRecheck: () => void;
}) {
  return <section className="t3-missing-card" role="alert" aria-label="Arbeidsmappen mangler">
    <p className="t3-missing-title"><FolderX size={14} aria-hidden="true" /> Arbeidsmappen mangler</p>
    <p className="t3-missing-path" title={path}>{path}</p>
    <div className="t3-missing-actions">
      {onChangeFolder && <button type="button" className="t3-missing-btn" data-variant="primary" onClick={onChangeFolder}>Endre prosjektmappe</button>}
      {/* Honest: this only hides the card for this folder in this session; nothing is detached or changed. */}
      <button type="button" className="t3-missing-btn" onClick={onContinue} title="Skjul kortet for denne mappen til neste gang appen starter">Skjul varsel</button>
      <button type="button" className="t3-missing-btn" data-variant="quiet" onClick={onRecheck} disabled={checking}>
        {checking && <LoaderCircle size={12} aria-hidden="true" className="motion-safe:animate-spin" />}Sjekk på nytt
      </button>
    </div>
  </section>;
}
