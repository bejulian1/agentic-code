/** Pure helpers for the pull request detail pane: state, checks, review decision and merge safety. */
import type { GitHubCheck, GitHubPullRequestDetail } from "../../../shared/protocol.ts";

export type MergeMethod = "merge" | "squash" | "rebase";
export type Tone = "success" | "danger" | "warning" | "accent" | "muted";

export const MERGE_METHODS: readonly { id: MergeMethod; label: string; hint: string }[] = [
  { id: "merge", label: "Flett (Merge)", hint: "Behold alle commits og lag en flettecommit" },
  { id: "squash", label: "Slå sammen (Squash)", hint: "Slå alle commits sammen til én" },
  { id: "rebase", label: "Rebase", hint: "Legg commitene lineært oppå basisgrenen" },
];

export function isMergeMethod(value: unknown): value is MergeMethod {
  return value === "merge" || value === "squash" || value === "rebase";
}

/** The method the selector starts on: an explicit preference, else the last one used, else merge. */
export function resolveDefaultMergeMethod(preference?: string | null, lastSelected?: string | null): MergeMethod {
  if (isMergeMethod(preference)) return preference;
  if (isMergeMethod(lastSelected)) return lastSelected;
  return "merge";
}

export function prStateLabel(detail: Pick<GitHubPullRequestDetail, "state" | "isDraft">): { label: string; tone: Tone } {
  const state = detail.state.toUpperCase();
  if (state === "MERGED") return { label: "Flettet", tone: "accent" };
  if (state === "CLOSED") return { label: "Lukket", tone: "danger" };
  if (detail.isDraft) return { label: "Utkast", tone: "muted" };
  return { label: "Åpen", tone: "success" };
}

export function issueStateLabel(state: string): { label: string; tone: Tone } {
  return state.toUpperCase() === "CLOSED" ? { label: "Lukket", tone: "accent" } : { label: "Åpen", tone: "success" };
}

export function reviewDecisionLabel(decision: string): { label: string; tone: Tone } | null {
  switch (decision.toUpperCase()) {
    case "APPROVED": return { label: "Godkjent", tone: "success" };
    case "CHANGES_REQUESTED": return { label: "Endringer etterspurt", tone: "danger" };
    case "REVIEW_REQUIRED": return { label: "Venter på gjennomgang", tone: "warning" };
    default: return null;
  }
}

export type CheckOutcome = "pass" | "fail" | "pending" | "skipped" | "neutral";

/**
 * GitHub reports check runs (status + conclusion) and commit statuses (state) differently; the server copies
 * whichever is present into `state`, `status` and `conclusion`. This folds them into one outcome.
 */
export function classifyCheck(check: Pick<GitHubCheck, "state" | "status" | "conclusion">): CheckOutcome {
  const conclusion = check.conclusion.toUpperCase();
  const status = check.status.toUpperCase();
  const state = check.state.toUpperCase();
  const pendingStates = ["PENDING", "QUEUED", "IN_PROGRESS", "WAITING", "REQUESTED", "EXPECTED"];
  if (pendingStates.includes(status) || (!conclusion && pendingStates.includes(state))) return "pending";
  const outcome = conclusion || state;
  if (["SUCCESS"].includes(outcome)) return "pass";
  if (["FAILURE", "ERROR", "TIMED_OUT", "CANCELLED", "STARTUP_FAILURE", "ACTION_REQUIRED", "STALE"].includes(outcome)) return "fail";
  if (outcome === "SKIPPED") return "skipped";
  if (outcome === "NEUTRAL") return "neutral";
  return status === "COMPLETED" ? "neutral" : "pending";
}

export interface CheckSummary { passed: number; failed: number; pending: number; skipped: number; total: number; label: string; tone: Tone }

export function summarizeChecks(checks: readonly GitHubCheck[]): CheckSummary {
  const counts = { pass: 0, fail: 0, pending: 0, skipped: 0, neutral: 0 };
  for (const check of checks) counts[classifyCheck(check)] += 1;
  const parts = [`${counts.pass} bestått`, `${counts.fail} feilet`, `${counts.pending} pågår`];
  if (counts.skipped) parts.push(`${counts.skipped} hoppet over`);
  const tone: Tone = !checks.length ? "muted" : counts.fail ? "danger" : counts.pending ? "warning" : "success";
  return {
    passed: counts.pass, failed: counts.fail, pending: counts.pending, skipped: counts.skipped, total: checks.length,
    label: checks.length ? parts.join(" · ") : "Ingen sjekker", tone,
  };
}

/** Failed first, then running, then the rest, keeping GitHub's order inside each group. */
export function sortChecks(checks: readonly GitHubCheck[]) {
  const rank: Record<CheckOutcome, number> = { fail: 0, pending: 1, pass: 2, neutral: 3, skipped: 4 };
  return checks.map((check, index) => ({ check, index, outcome: classifyCheck(check) }))
    .sort((a, b) => rank[a.outcome] - rank[b.outcome] || a.index - b.index);
}

export function isFullSha(value: string) {
  return /^[a-f0-9]{40}$/i.test(value);
}

/** Whether the merge bar can be used, and if not, a calm reason to show instead. */
export function mergeAvailability(detail: Pick<GitHubPullRequestDetail, "state" | "isDraft" | "mergeable" | "headRefOid" | "mergeStateStatus">):
  { ok: true; warning?: string } | { ok: false; reason: string } {
  const state = detail.state.toUpperCase();
  if (state === "MERGED") return { ok: false, reason: "Pull requesten er allerede flettet." };
  if (state === "CLOSED") return { ok: false, reason: "Pull requesten er lukket." };
  if (detail.isDraft) return { ok: false, reason: "Utkast kan ikke flettes. Merk den som klar for gjennomgang først." };
  if (!isFullSha(detail.headRefOid)) return { ok: false, reason: "Mangler commit-ID for siste gjennomgåtte versjon. Oppdater og prøv igjen." };
  if (detail.mergeable.toUpperCase() === "CONFLICTING") return { ok: false, reason: "Grenen har konflikter med basisgrenen." };
  const status = detail.mergeStateStatus.toUpperCase();
  if (status === "BLOCKED") return { ok: true, warning: "GitHub melder at flettingen er blokkert av regler for grenen." };
  if (status === "BEHIND") return { ok: true, warning: "Grenen ligger bak basisgrenen." };
  if (status === "UNSTABLE") return { ok: true, warning: "Noen sjekker har ikke bestått." };
  return { ok: true };
}

/** Error shape thrown by the API client (`ApiRequestError`), duck-typed so this stays dependency-free. */
export interface RequestFailure { status?: number; code?: string; message?: string }

/**
 * A calm message for a failed merge, by the server's code: `stale_head` (the head moved past the reviewed commit,
 * `--match-head-commit`) asks for a refresh; `merge_blocked` explains GitHub's reason; anything else says what gh said.
 */
export function describeMergeError(error: unknown): { message: string; stale: boolean } {
  const failure = (error && typeof error === "object" ? error : {}) as RequestFailure;
  const detail = failure.message && !/^GitHub CLI kunne ikke fullføre handlingen\.?$/.test(failure.message) ? failure.message : "";
  if (failure.code === "stale_head") {
    return {
      stale: true,
      message: "Pull requesten har fått nye commits etter at du så gjennom den. Oppdater og se over endringene før du prøver igjen.",
    };
  }
  if (failure.code === "merge_blocked") {
    return { stale: false, message: `GitHub blokkerte flettingen${detail ? `: ${detail.replace(/\.$/, "")}.` : "."} Sjekk regler, gjennomganger og sjekker for grenen.` };
  }
  if (failure.code === "gh_auth" || failure.status === 401) {
    return { stale: false, message: "GitHub CLI er ikke logget inn. Kjør «gh auth login» og prøv igjen." };
  }
  if (failure.code === "gh_failed" || failure.status === 409) {
    return { stale: false, message: detail || "GitHub avviste flettingen. Oppdater og prøv igjen." };
  }
  if (failure.status === 501 || failure.code === "gh_unavailable") return { stale: false, message: "Fant ikke GitHub CLI (gh) på maskinen." };
  return { stale: false, message: failure.message || "Flettingen mislyktes." };
}

/** Shortens a 40-char SHA for display. */
export function shortSha(oid: string) {
  return isFullSha(oid) ? oid.slice(0, 7) : oid;
}

/**
 * «Åpne paneler automatisk» after a turn: the diff when the turn left at least three changed files, the details
 * card (with its PR section) when the thread has a linked pull request. Off unless the setting is on.
 */
export function autoOpenPanelsAfterTurn(input: { enabled: boolean; filesChanged: number; linkedPr: boolean }) {
  return { diff: input.enabled && input.filesChanged >= 3, details: input.enabled && input.linkedPr };
}

/** Where a PR click goes: the in-app detail (`prOpenInApp`, default on), or the Git host page outside the app. */
export function prClickTarget(openInApp: boolean | undefined, url: string | undefined): "app" | "external" {
  return openInApp === false && url && /^https?:\/\//i.test(url) ? "external" : "app";
}
