import { useEffect, useState } from "react";
import type { GitDiff, GitWorktree, Project } from "../../../shared/protocol.ts";
import { useAppStore } from "../state/store.tsx";
import { GitPanel, type GitPanelView } from "./GitPanel.tsx";
import { GitHostBrandIcon } from "./BrandIcons.tsx";

export function WorkspaceGit({ project, onLinkReview, notify, onRunProjectAction, runningActionId, onOpenWorktreeThread, viewRequest }: {
  project: Project; onLinkReview: () => void; notify: (message: string) => void;
  viewRequest?: { view: GitPanelView; at: number };
  onRunProjectAction: (id: string) => Promise<void>;
  runningActionId: string | null;
  onOpenWorktreeThread: (worktree: GitWorktree) => Promise<void>;
}) {
  const { client, gitStatus, thread, settings, data, refreshGit, linkReview, reportError } = useAppStore();
  const id = thread?.id;
  const projectId = project.id;
  const [diff, setDiff] = useState<GitDiff | null>(null);

  useEffect(() => {
    refreshGit();
    const interval = window.setInterval(() => { if (!document.hidden) refreshGit(); }, 5000);
    window.addEventListener("focus", refreshGit);
    return () => { window.clearInterval(interval); window.removeEventListener("focus", refreshGit); };
  }, [refreshGit]);

  useEffect(() => {
    const controller = new AbortController();
    if (gitStatus?.staged.length || gitStatus?.unstaged.length) {
      void client.getGitDiff(projectId, id, controller.signal).then(setDiff).catch(error => {
        if (!controller.signal.aborted) reportError(error);
      });
    } else setDiff(null);
    return () => controller.abort();
  }, [client, projectId, id, gitStatus, reportError]);

  async function stage(path: string, action: "stage" | "unstage") {
    await client.stageFiles(projectId, [path], action, id);
    refreshGit();
  }

  return <GitPanel gitStatus={gitStatus} diff={diff} thread={thread} gitHosts={data?.gitHosts}
    actions={project.actions} runningActionId={runningActionId} onRunProjectAction={onRunProjectAction} viewRequest={viewRequest}
    onOpenWorktreeThread={onOpenWorktreeThread}
    customGitHosts={settings.customGitHosts} renderGitHostIcon={(icon, size) => <GitHostBrandIcon icon={icon} size={size} />}
    onRefresh={refreshGit} onStage={path => stage(path, "stage")} onUnstage={path => stage(path, "unstage")}
    onCommit={async message => {
      const commit = await client.commit(projectId, { message }, id);
      refreshGit();
      notify(`Commit opprettet · ${commit.sha.slice(0, 7)}`);
    }}
    onCreateWorktree={async branch => {
      await client.createWorktree(projectId, branch);
      refreshGit();
      notify(`Arbeidstre opprettet · ${branch}`);
    }}
    onOpenLinkReview={onLinkReview} onUnlinkReview={async () => { if (id) await linkReview(id, null); }} />;
}
