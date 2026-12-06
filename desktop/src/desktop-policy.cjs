// Pure desktop policies shared by the Electron main process and its unit tests. No Electron imports here.

/** Schemes the shell may open outside the app: the web plus editor deep links. Never file:, javascript: or data:. */
const EXTERNAL_PROTOCOLS = Object.freeze(["https:", "http:", "vscode:", "cursor:", "zed:"]);
const EDITOR_PROTOCOLS = Object.freeze(["vscode:", "cursor:", "zed:"]);
const MAX_EXTERNAL_URL_LENGTH = 8192;

/**
 * The normalized URL when `value` may be handed to `shell.openExternal`, otherwise null. Web links need a host
 * and no embedded credentials; editor links (`vscode://file/…:12`) need the expected `//authority/` form.
 * @param {unknown} value
 * @returns {string | null}
 */
function safeExternalUrl(value) {
  if (typeof value !== "string" || !value || value.length > MAX_EXTERNAL_URL_LENGTH) return null;
  // Control characters, whitespace and backslashes are never part of a URL the app produces.
  if (/[\\\x00-\x20\x7f]/.test(value)) return null;
  if (!/^[a-z][a-z\d+.-]*:\/\//i.test(value) || !URL.canParse(value)) return null;
  const url = new URL(value);
  const protocol = url.protocol.toLowerCase();
  if (!EXTERNAL_PROTOCOLS.includes(protocol)) return null;
  if (url.username || url.password) return null;
  if (protocol === "http:" || protocol === "https:") return url.hostname ? url.href : null;
  if (EDITOR_PROTOCOLS.includes(protocol)) return url.host || url.pathname.length > 1 ? url.href : null;
  return null;
}

/**
 * A web URL (http/https only) with a host and no credentials, for navigation checks.
 * @param {unknown} value
 * @returns {URL | null}
 */
function webUrl(value) {
  if (typeof value !== "string" || !/^https?:\/\//i.test(value) || /[\\\x00-\x20\x7f]/.test(value)) return null;
  if (!URL.canParse(value)) return null;
  const url = new URL(value);
  return url.hostname && !url.username && !url.password && ["http:", "https:"].includes(url.protocol) ? url : null;
}

const DEFAULT_WINDOW_STATE = Object.freeze({ width: 1280, height: 840, isMaximized: false });
const MIN_WINDOW_SIZE = Object.freeze({ width: 720, height: 480 });
/** How much of the title bar must stay on a display for a restored position to count as reachable. */
const MIN_VISIBLE = Object.freeze({ width: 160, height: 48 });

/**
 * @typedef {{ x: number; y: number; width: number; height: number }} Rect
 * @typedef {{ width: number; height: number; x?: number; y?: number; isMaximized: boolean }} WindowState
 */

/** @param {unknown} value */
function finite(value) {
  return typeof value === "number" && Number.isFinite(value) ? Math.round(value) : undefined;
}

/**
 * Validates saved window state against the current displays' work areas: sizes are clamped to the largest
 * display, and a position is kept only if enough of the window's top edge lands on some display (so a
 * window saved on a monitor that is now unplugged reopens centred instead of off-screen).
 * @param {unknown} raw
 * @param {readonly Rect[]} workAreas
 * @returns {WindowState}
 */
function sanitizeWindowState(raw, workAreas) {
  const input = raw && typeof raw === "object" ? /** @type {Record<string, unknown>} */ (raw) : {};
  const areas = workAreas.filter((area) => [area.x, area.y, area.width, area.height].every(Number.isFinite) && area.width > 0 && area.height > 0);
  const maxWidth = areas.length ? Math.max(...areas.map((area) => area.width)) : Infinity;
  const maxHeight = areas.length ? Math.max(...areas.map((area) => area.height)) : Infinity;
  const clamp = (/** @type {number | undefined} */ value, /** @type {number} */ fallback, /** @type {number} */ min, /** @type {number} */ max) =>
    Math.min(Math.max(value ?? fallback, Math.min(min, max)), max);
  const width = clamp(finite(input.width), DEFAULT_WINDOW_STATE.width, MIN_WINDOW_SIZE.width, maxWidth);
  const height = clamp(finite(input.height), DEFAULT_WINDOW_STATE.height, MIN_WINDOW_SIZE.height, maxHeight);
  /** @type {WindowState} */
  const state = { width, height, isMaximized: input.isMaximized === true };
  const x = finite(input.x);
  const y = finite(input.y);
  if (x === undefined || y === undefined) return state;
  const titleBar = { x, y, width, height: MIN_VISIBLE.height };
  const reachable = areas.some((area) => {
    const overlapX = Math.min(titleBar.x + titleBar.width, area.x + area.width) - Math.max(titleBar.x, area.x);
    const overlapY = Math.min(titleBar.y + titleBar.height, area.y + area.height) - Math.max(titleBar.y, area.y);
    // The top edge must not be above the work area, or the title bar would be unreachable.
    return overlapX >= Math.min(MIN_VISIBLE.width, width) && overlapY >= MIN_VISIBLE.height / 2 && y >= area.y;
  });
  return reachable ? { ...state, x, y } : state;
}

/**
 * The JSON written to `window-state.json`.
 * @param {{ bounds: Rect; isMaximized: boolean }} input
 */
function serializeWindowState({ bounds, isMaximized }) {
  return JSON.stringify({
    width: Math.round(bounds.width), height: Math.round(bounds.height), x: Math.round(bounds.x), y: Math.round(bounds.y), isMaximized,
  });
}

module.exports = {
  DEFAULT_WINDOW_STATE, EXTERNAL_PROTOCOLS, MIN_WINDOW_SIZE, safeExternalUrl, sanitizeWindowState, serializeWindowState, webUrl,
};
