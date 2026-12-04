const { app, BrowserWindow, BrowserView, WebContentsView, dialog, ipcMain, session, shell } = require("electron");
const { spawn } = require("node:child_process");
const { createInterface } = require("node:readline");
const { join } = require("node:path");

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

/** @param {unknown} value */
function webUrl(value) {
  if (typeof value !== "string" || !/^https?:\/\//i.test(value) || /[\\\x00-\x20\x7f]/.test(value)) return null;
  if (!URL.canParse(value)) return null;
  const url = new URL(value);
  return url.hostname && !url.username && !url.password && ["http:", "https:"].includes(url.protocol) ? url : null;
}

/** @param {import("electron").WebContents} contents @param {(url: string) => boolean} mayNavigate */
function guardNavigation(contents, mayNavigate) {
  /** @param {import("electron").NavigationEvent} event @param {string} [legacyUrl] */
  const check = (event, legacyUrl) => {
    const url = event.url ?? legacyUrl;
    if (!url || !mayNavigate(url)) event.preventDefault();
  };
  contents.on("will-navigate", check);
  contents.on("will-redirect", check);
}

/** @param {string} origin */
async function openWindow(origin) {
  const win = new BrowserWindow({
    title: "Agentic Code", width: 1280, height: 840, show: false,
    backgroundColor: "#0b0c0f",
    webPreferences: { ...securePreferences, preload: join(__dirname, "preload.cjs") },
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
    const target = webUrl(url);
    if (target && target.origin !== origin) void shell.openExternal(target.href).catch(console.error);
    return { action: "deny" };
  });
  guardNavigation(win.webContents, (url) => webUrl(url)?.origin === origin);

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

  const channels = ["preview:open", "preview:navigate", "preview:close", "dialog:pickFolder"];
  ipcMain.handle("preview:open", (event, url) => { assertAppFrame(event); return loadPreview(url); });
  ipcMain.handle("preview:navigate", (event, url) => { assertAppFrame(event); return loadPreview(url); });
  ipcMain.handle("preview:close", (event) => { assertAppFrame(event); closePreview(); });
  ipcMain.handle("dialog:pickFolder", async (event) => {
    assertAppFrame(event);
    const result = await dialog.showOpenDialog(win, { properties: ["openDirectory"] });
    return result.canceled ? null : result.filePaths[0] ?? null;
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

app.whenReady().then(ensureWindow);
app.on("activate", ensureWindow);
app.on("window-all-closed", () => app.quit());
app.on("before-quit", (event) => {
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
