import { useId, useState } from "react";
import type { FormEvent } from "react";
import { Link2 } from "lucide-react";
import { GIT_HOST_CATALOG, normalizeGitHostWebBase, parseGitReviewUrl } from "../../../shared/git-hosts.ts";
import type { CustomGitHostConfig, GitHostCatalogEntry, LinkedReview } from "../../../shared/git-hosts.ts";
import { BrandBadge, ModalFrame, actionError, buttonClass, detailClass, errorClass, inputClass, primaryButtonClass } from "./SettingsModal.tsx";
import type { ActionResult, RenderGitHostIcon } from "./SettingsModal.tsx";

const examples = "https://github.com/org/repo/pull/12 eller https://gitlab.com/org/repo/-/merge_requests/42";

export function describeReview(review: LinkedReview, gitHosts: readonly GitHostCatalogEntry[] = GIT_HOST_CATALOG,
  customGitHosts: readonly CustomGitHostConfig[] = []) {
  const host = gitHosts.find(({ id }) => id === review.hostId) ?? GIT_HOST_CATALOG.find(({ id }) => id === review.hostId);
  const custom = customGitHosts.find(({ hostId, webBaseUrl }) => hostId === review.hostId &&
    normalizeGitHostWebBase(webBaseUrl)?.replace(/^https?:\/\//, "") === review.instance);
  return {
    hostName: custom?.name || host?.name || review.instance,
    icon: custom?.iconVariant ?? host?.icon ?? review.hostId,
    reviewLabel: host?.reviewLabel ?? review.label,
    reviewShortLabel: host?.reviewShortLabel ?? review.label,
  };
}

export interface LinkReviewModalProps {
  open?: boolean;
  customGitHosts?: readonly CustomGitHostConfig[];
  gitHosts?: readonly GitHostCatalogEntry[];
  onClose: () => void;
  onLinkReview: (url: string) => ActionResult;
  renderGitHostIcon?: RenderGitHostIcon;
}

export function LinkReviewModal({ open = true, ...props }: LinkReviewModalProps) {
  return (
    <ModalFrame open={open} title="Knytt til PR/MR" onClose={props.onClose} widthClass="max-w-xl">
      <LinkReviewForm {...props} />
    </ModalFrame>
  );
}

function LinkReviewForm({ customGitHosts, gitHosts, onClose, onLinkReview, renderGitHostIcon }: Omit<LinkReviewModalProps, "open">) {
  const [url, setUrl] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const id = useId();
  const review = parseGitReviewUrl(url, customGitHosts);
  const label = review && describeReview(review, gitHosts, customGitHosts);
  const invalid = url.trim() !== "" && !review;

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!review) {
      setError("Skriv inn en fullstendig lenke til en PR, MR eller Gerrit-endring på en registrert Git-leverandør.");
      return;
    }
    setSaving(true);
    setError("");
    try { await onLinkReview(review.url); onClose(); }
    catch (failure) { setError(actionError(failure)); }
    finally { setSaving(false); }
  }

  return (
    <form noValidate onSubmit={(event) => void submit(event)} className="grid gap-3 px-5 py-5 sm:px-6">
      <label className="grid gap-1.5 text-sm font-medium">Lenke til PR/MR
        <input data-modal-initial type="url" required className={inputClass} placeholder={examples} value={url}
          aria-describedby={`${id}-example${error || invalid ? ` ${id}-error` : ""}`}
          aria-invalid={invalid || (Boolean(error) && !review)} disabled={saving}
          onChange={(event) => { setUrl(event.target.value); setError(""); }} />
      </label>
      <p id={`${id}-example`} className={`${detailClass} break-words`}>Eksempelvis {examples}</p>
      {label && review && (
        <div role="status" className="flex min-w-0 items-center gap-2 rounded-lg bg-raised p-2">
          <BrandBadge name={label.hostName}>{renderGitHostIcon?.(label.icon, 17)}</BrandBadge>
          <div className="min-w-0">
            <p className="break-words text-sm font-medium">{label.hostName} · {label.reviewShortLabel} #{review.number}</p>
            <p className={`${detailClass} break-words`}>{review.repo}</p>
          </div>
        </div>
      )}
      {(error || invalid) && <p id={`${id}-error`} role={error ? "alert" : undefined} className={errorClass}>
        {error || "Lenken ble ikke gjenkjent. Bruk en fullstendig lenke fra en Git-leverandør i innstillingene."}
      </p>}
      <div className="flex justify-end gap-2">
        <button type="button" className={buttonClass} onClick={onClose}>Avbryt</button>
        <button type="submit" className={primaryButtonClass} disabled={saving}>
          <Link2 size={15} aria-hidden="true" /> {saving ? "Knytter til…" : "Knytt til tråden"}
        </button>
      </div>
    </form>
  );
}

export default LinkReviewModal;
