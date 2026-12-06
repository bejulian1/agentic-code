// Runs sandboxed with context isolation: only these functions cross into the page, never ipcRenderer itself.
const { contextBridge, ipcRenderer } = require("electron");

const versionArgument = process.argv.find((argument) => argument.startsWith("--agentic-code-version="));
const version = versionArgument ? versionArgument.slice("--agentic-code-version=".length) : "";

/** @type {AgenticDesktopBridge} */
const bridge = {
  previewOpen: (url) => ipcRenderer.invoke("preview:open", String(url)),
  previewNavigate: (url) => ipcRenderer.invoke("preview:navigate", String(url)),
  previewClose: () => ipcRenderer.invoke("preview:close"),
  pickFolder: () => ipcRenderer.invoke("dialog:pickFolder"),
};

/** @type {AgenticDesktop} */
const desktop = {
  platform: process.platform,
  version,
  pickDirectory: () => ipcRenderer.invoke("dialog:pickFolder"),
  openExternal: (url) => ipcRenderer.invoke("shell:openExternal", String(url)),
};
Object.freeze(desktop);

// `agenticDesktopBridge` stays for existing callers (preview pane, Add project); `agenticDesktop` is the public bridge.
contextBridge.exposeInMainWorld("agenticDesktopBridge", bridge);
contextBridge.exposeInMainWorld("agenticDesktop", desktop);
