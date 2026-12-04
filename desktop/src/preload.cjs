const { contextBridge, ipcRenderer } = require("electron");

/** @type {AgenticDesktopBridge} */
const bridge = {
  previewOpen: (url) => ipcRenderer.invoke("preview:open", url),
  previewNavigate: (url) => ipcRenderer.invoke("preview:navigate", url),
  previewClose: () => ipcRenderer.invoke("preview:close"),
  pickFolder: () => ipcRenderer.invoke("dialog:pickFolder"),
};

contextBridge.exposeInMainWorld("agenticDesktopBridge", bridge);
