// Pure desktop policies shared by the Electron main process and its unit tests. No Electron imports here.

/**
 * Schemes the shell may open outside the app: the web, `mailto:` and editor deep links to a file. Never file:,
 * javascript: or data:.
 */
const EDITOR_PROTOCOLS = Object.freeze(["vscode:", "cursor:", "zed:", "antigravity:"]);
const EXTERNAL_PROTOCOLS = Object.freeze(["https:", "http:", ...EDITOR_PROTOCOLS, "mailto:"]);
const MAX_EXTERNAL_URL_LENGTH = 8192;

/**
 * The normalized URL when `value` may be handed to `shell.openExternal`, otherwise null. Web links need a host
 * and no embedded credentials; editor links must open a file (`vscode://file/…:12`) — other editor authorities such
 * as `vscode://vscode.git/clone?url=…` run commands and are refused; `mailto:` needs one plain address.
 * @param {unknown} value
 * @returns {string | null}
 */
function safeExternalUrl(value) {
  if (typeof value !== "string" || !value || value.length > MAX_EXTERNAL_URL_LENGTH) return null;
  // Control characters, whitespace and backslashes are never part of a URL the app produces.
  if (/[\\\x00-\x20\x7f]/.test(value)) return null;
  if (/^mailto:/i.test(value)) return safeMailto(value);
  if (!/^[a-z][a-z\d+.-]*:\/\//i.test(value) || !URL.canParse(value)) return null;
  const url = new URL(value);
  const protocol = url.protocol.toLowerCase();
  if (!EXTERNAL_PROTOCOLS.includes(protocol)) return null;
  if (url.username || url.password) return null;
  if (protocol === "http:" || protocol === "https:") return url.hostname ? url.href : null;
  // Only `<editor>://file/<absolute path>[:line[:column]]`, never an extension or command authority.
  if (EDITOR_PROTOCOLS.includes(protocol)) return url.host.toLowerCase() === "file" && url.pathname.length > 1 && !url.search ? url.href : null;
  return null;
}

/**
 * `mailto:` with a single address and at most a subject/body query; no `cc`/`bcc`/attachment tricks.
 * @param {string} value
 */
function safeMailto(value) {
  const match = /^mailto:([^?@\s,;]+@[^?@\s,;]+)(\?.*)?$/i.exec(value);
  if (!match || !URL.canParse(value)) return null;
  const query = new URLSearchParams(match[2]?.slice(1) ?? "");
  for (const key of query.keys()) if (!["subject", "body"].includes(key.toLowerCase())) return null;
  return `mailto:${match[1]}${match[2] ?? ""}`;
}

/** Permissions the app window may use: copying to the clipboard, completion notifications and fullscreen. */
const APP_PERMISSIONS = Object.freeze(["clipboard-sanitized-write", "notifications", "fullscreen"]);

/**
 * Deny-by-default permission policy for the app session: only `APP_PERMISSIONS`, and only for the app's own origin.
 * @param {string} permission
 * @param {string | undefined} requestingUrl
 * @param {string} appOrigin
 */
function allowAppPermission(permission, requestingUrl, appOrigin) {
  if (!APP_PERMISSIONS.includes(permission)) return false;
  return webUrl(requestingUrl)?.origin === appOrigin;
}

/**
 * The application menu. Production has no reload or DevTools entries (no accidental Ctrl+R that drops unsaved
 * edits); `devTools` (AGENTIC_CODE_DEVTOOLS=1) adds them. Electron roles only, so this stays a pure template.
 * @param {{ platform: string; devTools: boolean }} options
 */
function appMenuTemplate({ platform, devTools }) {
  const mac = platform === "darwin";
  /** @type {Array<{ label?: string; role?: string; type?: string; submenu?: Array<{ role?: string; type?: string }> }>} */
  const template = [];
  if (mac) template.push({ role: "appMenu" });
  template.push({ label: "Rediger", submenu: [
    { role: "undo" }, { role: "redo" }, { type: "separator" }, { role: "cut" }, { role: "copy" }, { role: "paste" }, { role: "selectAll" },
  ] });
  template.push({ label: "Vis", submenu: [
    ...(devTools ? [{ role: "reload" }, { role: "forceReload" }, { role: "toggleDevTools" }, { type: "separator" }] : []),
    { role: "resetZoom" }, { role: "zoomIn" }, { role: "zoomOut" }, { type: "separator" }, { role: "togglefullscreen" },
  ] });
  // No `close` role: its CmdOrCtrl+W accelerator closed the whole app when the web app had nothing to close. The
  // window closes from its title bar or with Ctrl+Q (quit), both through the unsaved-edits confirm.
  template.push({ label: "Vindu", submenu: [{ role: "minimize" }, ...(mac ? [{ role: "zoom" }] : [{ type: "separator" }, { role: "quit" }])] });
  return template;
}

/** The native confirm shown when the page's `beforeunload` guard wants to keep the window open. */
const UNLOAD_PROMPT = Object.freeze({
  type: "question",
  title: "Agentic Code",
  message: "Du har ulagrede filendringer. Vil du lukke uten å lagre?",
  detail: "Endringer som ikke er lagret, går tapt.",
  buttons: Object.freeze(["Lukk uten å lagre", "Avbryt"]),
  defaultId: 1,
  cancelId: 1,
  noLink: true,
});

/**
 * True when the user chose to close anyway (the `will-prevent-unload` handler then calls `preventDefault()`, which
 * lets the unload proceed). Any other answer keeps the window and the edits.
 * @param {number} response
 */
function closeAfterUnloadPrompt(response) {
  return response === 0;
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
  const savedX = finite(input.x);
  const savedY = finite(input.y);
  // The display the window opens on: the one under the saved title bar, else the primary (first) display. The
  // size is clamped to that display, so a window saved on a large monitor never overflows a smaller one.
  const target = (savedX !== undefined && savedY !== undefined
    ? areas.find((area) => savedX + 80 >= area.x && savedX + 80 < area.x + area.width && savedY >= area.y && savedY < area.y + area.height)
    : undefined) ?? areas[0];
  const maxWidth = target ? target.width : Infinity;
  const maxHeight = target ? target.height : Infinity;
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
  APP_PERMISSIONS, DEFAULT_WINDOW_STATE, EDITOR_PROTOCOLS, EXTERNAL_PROTOCOLS, MIN_WINDOW_SIZE, UNLOAD_PROMPT, allowAppPermission, appMenuTemplate,
  closeAfterUnloadPrompt, safeExternalUrl,
  sanitizeWindowState, serializeWindowState, webUrl,
};
