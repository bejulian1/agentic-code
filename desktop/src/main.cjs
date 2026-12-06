const { app, BrowserWindow, BrowserView, Menu, WebContentsView, dialog, ipcMain, screen, session, shell } = require("electron");
const { spawn } = require("node:child_process");
const { mkdirSync, readFileSync, renameSync, writeFileSync } = require("node:fs");
const { homedir } = require("node:os");
const { createInterface } = require("node:readline");
const { join } = require("node:path");
const {
  MIN_WINDOW_SIZE, UNLOAD_PROMPT, allowAppPermission, appMenuTemplate, closeAfterUnloadPrompt, safeExternalUrl, sanitizeWindowState,
  serializeWindowState, webUrl,
} = require("./desktop-policy.cjs");

const serverEntry = join(__dirname, "..", "..", "server", "src", "index.ts");
const serverProgram = `
  import { pathToFileURL } from "node:url";
  const { createAppServer } = await import(pathToFileURL(process.argv[1]).href);
  const server = await createAppServer();
  server.listen(0, "127.0.0.1", () => process.stdout.write(
    JSON.stringify({ agenticCodePort: server.address().port }) + "\\n"
  ));
  process.on("SIGTERM", shutdown);
  process.stdin.on("end", shutdown).resume();

  function shutdown() {
    server.close(() => process.exit(0));
    server.closeAllConnections?.();
    setTimeout(() => process.exit(0), 1000).unref();
  }
`;

const securePreferences = { sandbox: true, contextIsolation: true, nodeIntegration: false };

// Same data directory as the server (server/src/index.ts), so all local state lives together.
const dataDir = process.env.AGENTIC_CODE_DATA_DIR || join(homedir(), ".local", "share", "agentic-code");
const windowStateFile = join(dataDir, "window-state.json");

/** Saved bounds, validated against the displays that exist now. */
function loadWindowState() {
  let raw = null;
  try { raw = JSON.parse(readFileSync(windowStateFile, "utf8")); } catch { /* First start or unreadable: use defaults. */ }
  // The primary display first: a window without a reachable saved position opens (and is clamped) there.
  const primary = screen.getPrimaryDisplay().workArea;
  const others = screen.getAllDisplays().map((display) => display.workArea)
    .filter((area) => area.x !== primary.x || area.y !== primary.y || area.width !== primary.width || area.height !== primary.height);
  return sanitizeWindowState(raw, [primary, ...others]);
}

/** @param {import("electron").BrowserWindow} win */
function saveWindowState(win) {
  if (win.isDestroyed()) return;
  try {
    mkdirSync(dataDir, { recursive: true });
    const temporary = `${windowStateFile}.${process.pid}.tmp`;
    writeFileSync(temporary, serializeWindowState({ bounds: win.getNormalBounds(), isMaximized: win.isMaximized() }), { mode: 0o600 });
    renameSync(temporary, windowStateFile);
  } catch (error) {
    console.error("Could not save the window state:", error);
  }
}

/** @type {import("node:child_process").ChildProcessWithoutNullStreams | null} */
let serverProcess = null;
/** @type {Promise<void> | null} */
let opening = null;
let shuttingDown = false;
let serverStopped = false;

/** @returns {Promise<number>} */
function startServer() {
  const child = spawn(process.env.AGENTIC_CODE_NODE || "node", [
    "--experimental-strip-types", "--input-type=module", "-e", serverProgram, serverEntry,
  ], { stdio: ["pipe", "pipe", "pipe"], windowsHide: true });
  serverProcess = child;
  child.stderr.pipe(process.stderr, { end: false });
  child.stdin.on("error", () => { /* The server may have already closed its stdin. */ });
  return new Promise((resolve, reject) => {
    const lines = createInterface({ input: child.stdout });
    const timer = setTimeout(() => fail(new Error("The local Agentic Code server did not start in time.")), 10_000);
    let listening = false;

    /** @param {Error} error */
    function fail(error) {
      clearTimeout(timer);
      if (listening && !shuttingDown) {
        dialog.showErrorBox("Agentic Code", error.message);
        app.quit();
      } else {
        reject(error);
      }
    }

    lines.on("line", (line) => {
      try {
        const port = JSON.parse(line)?.agenticCodePort;
        if (!listening && Number.isInteger(port) && port >= 1 && port <= 65535) {
          listening = true;
          clearTimeout(timer);
          resolve(port);
          return;
        }
      } catch {
        // Ordinary server logs can share stdout with the port announcement.
      }
      process.stdout.write(line + "\n");
    });
    child.on("error", fail);
    child.once("exit", (code, signal) => {
      if (serverProcess === child) serverProcess = null;
      fail(new Error(`The local Agentic Code server exited (${signal ?? code}).`));
    });
  });
}

/** @param {string} origin */
async function waitForHealth(origin) {
  const deadline = Date.now() + 10_000;
  while (!shuttingDown && serverProcess && Date.now() < deadline) {
    try {
      const response = await fetch(`${origin}/api/health`, { redirect: "error", signal: AbortSignal.timeout(500) });
      if (response.ok && (await response.json()).ok === true) return;
    } catch {
      // Retry while the server process is running and the startup deadline remains.
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  if (!shuttingDown) throw new Error("The local Agentic Code server did not pass its health check.");
}

/**
 * @param {import("electron").WebContents} contents @param {(url: string) => boolean} mayNavigate
 * @param {(url: string) => void} [handOff] receives refused navigations (an editor deep link, a mailto: or an
 *   outside web page clicked in the app), which then open in the system handler through the allowlist.
 */
function guardNavigation(contents, mayNavigate, handOff) {
  /** @param {import("electron").NavigationEvent} event @param {string} [legacyUrl] */
  const check = (event, legacyUrl) => {
    const url = event.url ?? legacyUrl;
    if (url && mayNavigate(url)) return;
    event.preventDefault();
    if (url && handOff) handOff(url);
  };
  contents.on("will-navigate", check);
  contents.on("will-redirect", check);
}

/** @param {string} origin */
async function openWindow(origin) {
  const saved = loadWindowState();
  const win = new BrowserWindow({
    title: "Agentic Code", width: saved.width, height: saved.height,
    ...(saved.x !== undefined && saved.y !== undefined && { x: saved.x, y: saved.y }),
    minWidth: MIN_WINDOW_SIZE.width, minHeight: MIN_WINDOW_SIZE.height, show: false,
    backgroundColor: "#0b0c0f",
    webPreferences: {
      ...securePreferences, preload: join(__dirname, "preload.cjs"),
      additionalArguments: [`--agentic-code-version=${app.getVersion()}`],
    },
  });
  if (saved.isMaximized) win.maximize();
  /** @type {ReturnType<typeof setTimeout> | undefined} */
  let saveTimer;
  const scheduleSave = () => {
    clearTimeout(saveTimer);
    saveTimer = setTimeout(() => saveWindowState(win), 500);
  };
  for (const event of /** @type {const} */ (["resize", "move", "maximize", "unmaximize"])) win.on(event, scheduleSave);
  win.on("close", () => {
    clearTimeout(saveTimer);
    saveWindowState(win);
  });
  // The page's `beforeunload` guard (unsaved file edits) asks natively; «Lukk uten å lagre» lets the unload proceed.
  // Closing the window, Ctrl+Q and a signal all pass through here before the server is stopped.
  win.webContents.on("will-prevent-unload", (event) => {
    const response = dialog.showMessageBoxSync(win, { ...UNLOAD_PROMPT, buttons: [...UNLOAD_PROMPT.buttons] });
    if (closeAfterUnloadPrompt(response)) event.preventDefault();
  });
  const localPort = new URL(origin).port;
  const previewSession = session.fromPartition("agentic-code-preview");
  previewSession.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
  previewSession.setPermissionCheckHandler(() => false);
  previewSession.webRequest.onBeforeRequest(({ url }, callback) => {
    // Keep the untrusted preview separated from the app's privileged local API,
    // including DNS aliases of its loopback address.
    callback({ cancel: URL.canParse(url) && new URL(url).port === localPort });
  });
  win.webContents.setWindowOpenHandler(({ url }) => {
    // Links leave the app only through the allowlist (web and editor deep links); the app never opens windows.
    const target = safeExternalUrl(url);
    if (target && webUrl(target)?.origin !== origin) void shell.openExternal(target).catch(console.error);
    return { action: "deny" };
  });
  guardNavigation(win.webContents, (url) => webUrl(url)?.origin === origin, (url) => {
    const target = safeExternalUrl(url);
    if (target && webUrl(target)?.origin !== origin) void shell.openExternal(target).catch(console.error);
  });
  // The app itself asks for nothing beyond the clipboard, notifications and fullscreen; everything else is denied.
  const appSession = win.webContents.session;
  appSession.setPermissionRequestHandler((contents, permission, callback, details) =>
    callback(allowAppPermission(permission, details?.requestingUrl ?? contents.getURL(), origin)));
  appSession.setPermissionCheckHandler((_contents, permission, requestingOrigin) => allowAppPermission(permission, requestingOrigin, origin));

  /** @type {{ view: import("electron").WebContentsView | import("electron").BrowserView; detach: () => void } | null} */
  let preview = null;

  function layoutPreview() {
    if (!preview || win.isDestroyed()) return;
    const [width, height] = win.getContentSize();
    const paneWidth = Math.min(Math.max(Math.round(width * 0.4), 300), Math.floor(width * 0.55));
    preview.view.setBounds({ x: width - paneWidth, y: 48, width: paneWidth, height: Math.max(0, height - 48) });
  }

  function closePreview() {
    if (!preview) return;
    const { view, detach } = preview;
    preview = null;
    if (!win.isDestroyed()) detach();
    if (!view.webContents.isDestroyed()) view.webContents.close();
  }

  /** @param {unknown} input */
  async function loadPreview(input) {
    const url = typeof input === "string" ? webUrl(input.trim()) : null;
    if (!url || url.port === localPort) throw new Error("Preview requires an HTTP or HTTPS page outside the Agentic Code server.");
    if (!preview) {
      const options = { webPreferences: { ...securePreferences, session: previewSession } };
      if (typeof WebContentsView === "function") {
        const view = new WebContentsView(options);
        win.contentView.addChildView(view);
        preview = { view, detach: () => win.contentView.removeChildView(view) };
      } else {
        if (typeof BrowserView !== "function") throw new Error("This Electron version has no preview view.");
        const view = new BrowserView(options);
        win.addBrowserView(view);
        preview = { view, detach: () => win.removeBrowserView(view) };
      }
      const contents = preview.view.webContents;
      guardNavigation(contents, (target) => {
        const destination = webUrl(target);
        return Boolean(destination && destination.port !== localPort);
      });
      contents.setWindowOpenHandler(() => ({ action: "deny" }));
      layoutPreview();
    }
    await preview.view.webContents.loadURL(url.href);
  }

  /** @param {import("electron").IpcMainInvokeEvent} event */
  function assertAppFrame(event) {
    const frame = event.senderFrame;
    if (win.isDestroyed() || event.sender !== win.webContents || !frame || frame !== win.webContents.mainFrame ||
      webUrl(frame.url)?.origin !== origin) {
      throw new Error("Desktop request did not come from the Agentic Code window.");
    }
  }

  const channels = ["preview:open", "preview:navigate", "preview:close", "dialog:pickFolder", "shell:openExternal"];
  ipcMain.handle("preview:open", (event, url) => { assertAppFrame(event); return loadPreview(url); });
  ipcMain.handle("preview:navigate", (event, url) => { assertAppFrame(event); return loadPreview(url); });
  ipcMain.handle("preview:close", (event) => { assertAppFrame(event); closePreview(); });
  ipcMain.handle("dialog:pickFolder", async (event) => {
    assertAppFrame(event);
    const result = await dialog.showOpenDialog(win, { properties: ["openDirectory"] });
    return result.canceled ? null : result.filePaths[0] ?? null;
  });
  ipcMain.handle("shell:openExternal", async (event, url) => {
    assertAppFrame(event);
    const target = safeExternalUrl(url);
    if (!target) throw new Error("Only https, http and editor links (vscode, cursor, zed, antigravity) can be opened.");
    await shell.openExternal(target);
  });
  win.on("resize", layoutPreview);
  win.on("closed", () => {
    for (const channel of channels) ipcMain.removeHandler(channel);
    closePreview();
  });
  win.once("ready-to-show", () => { if (!win.isDestroyed() && !shuttingDown) win.show(); });
  await win.loadURL(origin);
}

function ensureWindow() {
  if (opening || shuttingDown || BrowserWindow.getAllWindows().length) return;
  opening = (async () => {
    const port = await startServer();
    const origin = `http://127.0.0.1:${port}`;
    await waitForHealth(origin);
    if (!shuttingDown) await openWindow(origin);
  })().catch((error) => {
    if (shuttingDown) return;
    dialog.showErrorBox("Agentic Code", error instanceof Error ? error.message : String(error));
    app.quit();
  }).finally(() => { opening = null; });
}

// One app per user: a second launch focuses the existing window instead of starting a second server.
if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on("second-instance", () => {
    const [win] = BrowserWindow.getAllWindows();
    if (!win) return ensureWindow();
    if (win.isMinimized()) win.restore();
    win.focus();
  });
  app.whenReady().then(() => {
    // A minimal menu: editing, zoom and window roles. Reload and DevTools only with AGENTIC_CODE_DEVTOOLS=1.
    Menu.setApplicationMenu(Menu.buildFromTemplate(appMenuTemplate({ platform: process.platform, devTools: process.env.AGENTIC_CODE_DEVTOOLS === "1" })));
    ensureWindow();
  });
}
app.on("activate", ensureWindow);
// The local server belongs to the window: closing the last window quits and stops it on every platform.
app.on("window-all-closed", () => app.quit());
// Ctrl+C in the launching terminal or a service manager stop goes through the same graceful path.
for (const signal of /** @type {const} */ (["SIGINT", "SIGTERM"])) process.once(signal, () => app.quit());
// `before-quit` only starts closing the windows; each may still be kept by the unsaved-edits confirm, which aborts
// the quit. The server is stopped in `will-quit`, which runs only after every window has actually closed.
app.on("will-quit", (event) => {
  shuttingDown = true;
  const child = serverProcess;
  if (serverStopped || !child?.pid || child.exitCode !== null || child.signalCode !== null) return;
  event.preventDefault();
  if (child.stdin.writableEnded) return;
  const timer = setTimeout(() => child.kill("SIGKILL"), 1500);
  child.once("exit", () => {
    clearTimeout(timer);
    serverStopped = true;
    app.quit();
  });
  child.stdin.end();
});
// Last resort: never leave an orphaned server behind, even when Electron exits without `will-quit`.
process.once("exit", () => {
  const child = serverProcess;
  if (child?.pid && child.exitCode === null && child.signalCode === null) child.kill("SIGTERM");
});
