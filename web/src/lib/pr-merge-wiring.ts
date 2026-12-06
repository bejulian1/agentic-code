/**
 * Pure wiring between the PR/issue detail panes and the store: the merge request body, the remembered merge
 * method, which Thread details rows are visible and the «other pull requests» list in the details card.
 * Free of React so `node --test` can import it directly.
 */
import type { GitHubItem, GitHubList, GitHubPullRequestDetail, LinkedReview } from "../../../shared/protocol.ts";
import { readAppearanceExtra, type ThreadDetailId } from "../components/settings/appearance-v2-model.ts";
import { isUnsupportedEndpoint, UNSUPPORTED_ENDPOINT_MESSAGE, type MergePullRequestRequest } from "./api.ts";
import { isMergeMethod, resolveDefaultMergeMethod, type MergeMethod } from "./pr-detail.ts";

/**
 * The body for `POST …/prs/:number/merge`. The expected head is always the commit the user reviewed in the pane
 * (`detail.headRefOid`), never a value the request could supply on its own, so a push after review is never merged.
 */
export function buildMergeRequest(
  detail: Pick<GitHubPullRequestDetail, "headRefOid">, method: MergeMethod, deleteBranch: boolean,
): MergePullRequestRequest {
  return { expectedHeadOid: detail.headRefOid, method, deleteBranch };
}

export const LAST_MERGE_METHOD_KEY = "agentic.pr.lastMergeMethod";

type ReadStorage = Pick<Storage, "getItem"> | undefined;
type WriteStorage = Pick<Storage, "setItem"> | undefined;

function defaultStorage(): Storage | undefined {
  try { return globalThis.localStorage; } catch { return undefined; }
}

export function readLastMergeMethod(storage: ReadStorage = defaultStorage()): MergeMethod | null {
  try {
    const value = storage?.getItem(LAST_MERGE_METHOD_KEY);
    return isMergeMethod(value) ? value : null;
  } catch { return null; }
}

export function writeLastMergeMethod(method: MergeMethod, storage: WriteStorage = defaultStorage()) {
  try { storage?.setItem(LAST_MERGE_METHOD_KEY, method); } catch { /* storage unavailable */ }
}

/** The method the merge bar starts on: Settings › Kildekontroll's preference, else the last one used here, else merge. */
export function defaultMergeMethod(preference: string | null | undefined, storage: ReadStorage = defaultStorage()): MergeMethod {
  return resolveDefaultMergeMethod(preference, readLastMergeMethod(storage));
}

/** Rows of the Thread details card the user kept on in Innstillinger › Utseende › Tråddetaljer. */
export function visibleDetailRows(settings: unknown): ReadonlySet<ThreadDetailId> {
  return new Set(readAppearanceExtra(settings).threadDetails);
}

/**
 * Open pull requests to list next to the linked one, without the linked PR itself. PRs whose head is the thread's
 * branch come first (the stack the thread works on), then the most recently updated.
 */
export function otherPullRequests(
  list: Pick<GitHubList, "available" | "items"> | null | undefined, linked: Pick<LinkedReview, "number" | "url"> | null | undefined,
  branch?: string | null,
): GitHubItem[] {
  if (!list?.available) return [];
  return list.items
    .filter((item) => !linked || (item.url !== linked.url && item.number !== linked.number))
    .map((item, index) => ({ item, index }))
    .sort((a, b) => Number(!!branch && b.item.branch === branch) - Number(!!branch && a.item.branch === branch)
      || (Date.parse(b.item.updatedAt) || 0) - (Date.parse(a.item.updatedAt) || 0) || a.index - b.index)
    .map(({ item }) => item);
}

/** «Vis 3 flere» under the first PR; nothing when everything already shows. */
export function showMoreLabel(hidden: number) {
  return hidden > 0 ? `Vis ${hidden} flere` : "";
}

/** The prompt a new thread starts with when the user picks «Start tråd fra sak». */
export function issuePrompt(issue: { number: number; title: string; url: string }) {
  return `Løs sak #${issue.number}: ${issue.title}\n\n${issue.url}\n\nLes saken, finn årsaken i koden og foreslå en løsning før du endrer noe.`;
}

/** A load failure for the detail panes, with a clear message when the server predates the endpoint. */
export function detailLoadError(error: unknown): string {
  if (isUnsupportedEndpoint(error)) return UNSUPPORTED_ENDPOINT_MESSAGE;
  return error instanceof Error && error.message ? error.message : "Kunne ikke hente detaljene fra GitHub.";
}
