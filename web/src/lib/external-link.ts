/**
 * Opening links outside the app. In the Electron wrapper everything goes through `window.agenticDesktop.openExternal`
 * (the main process checks it against its allowlist, so `vscode://file/…`, `cursor://`, `zed://`, web pages and
 * `mailto:` reach the system handler instead of being swallowed by the navigation guard). In a browser, web links
 * open in a new tab and editor deep links are handed to the OS by navigating to them.
 */
import type { MouseEvent as ReactMouseEvent } from "react";

type Host = {
  agenticDesktop?: { openExternal(url: string): Promise<void> };
  open?: (url: string, target?: string, features?: string) => unknown;
  location?: { href: string };
};

const host = (): Host | undefined => (typeof window === "undefined" ? undefined : window as unknown as Host);

export function isDesktopApp(target: Host | undefined = host()) {
  return !!target?.agenticDesktop;
}

/** Fired on `window` when a link could not be opened and the caller gave no `onError`; the app shows it as a toast. */
export const EXTERNAL_LINK_ERROR_EVENT = "agentic:external-link-error";

/** A readable Norwegian message for a link the system refused (no handler for `antigravity:`, a blocked scheme …). */
export function externalLinkErrorMessage(url: string, error: unknown) {
  const scheme = /^([a-z][a-z\d+.-]*):/i.exec(url)?.[1]?.toLowerCase();
  const reason = error instanceof Error && error.message ? error.message : "";
  return `Kunne ikke åpne ${scheme && !["http", "https"].includes(scheme) ? `«${scheme}:»-lenken` : "lenken"}${reason ? `: ${reason}` : "."}`;
}

/** Opens `url` outside the app; returns false when there is nowhere to open it. Failures reach `onError` or a toast. */
export function openExternal(url: string, target: Host | undefined = host(), onError?: (error: unknown) => void): boolean {
  if (!target || !url) return false;
  if (target.agenticDesktop) {
    void target.agenticDesktop.openExternal(url).catch((error: unknown) => {
      const failure = new Error(externalLinkErrorMessage(url, error));
      if (onError) return onError(failure);
      const events = target as Host & { dispatchEvent?: (event: Event) => boolean };
      if (typeof events.dispatchEvent === "function" && typeof CustomEvent === "function") {
        events.dispatchEvent(new CustomEvent(EXTERNAL_LINK_ERROR_EVENT, { detail: failure.message }));
      } else console.error(failure);
    });
    return true;
  }
  if (/^https?:\/\//i.test(url)) { target.open?.(url, "_blank", "noopener,noreferrer"); return true; }
  if (target.location) { target.location.href = url; return true; }
  return false;
}

/** `onClick` for an `<a href>` that leaves the app: in Electron it goes through the desktop bridge. */
export function externalLinkClick(event: ReactMouseEvent<HTMLAnchorElement>) {
  if (!isDesktopApp() || event.defaultPrevented || event.button !== 0) return;
  const href = event.currentTarget.getAttribute("href");
  if (!href) return;
  event.preventDefault();
  openExternal(href);
}
