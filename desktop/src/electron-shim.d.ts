/// <reference path="../../shared/desktop-bridge.d.ts" />
declare module "electron" {
  export interface Event { preventDefault(): void }
  export interface NavigationEvent extends Event { url?: string }
  export interface WebContents {
    mainFrame: { url: string };
    close(): void;
    isDestroyed(): boolean;
    loadURL(url: string): Promise<void>;
    setWindowOpenHandler(handler: (details: { url: string }) => { action: "deny" }): void;
    on(event: "will-navigate" | "will-redirect", listener: (event: NavigationEvent, url?: string) => void): void;
    on(event: "will-prevent-unload", listener: (event: Event) => void): void;
    getURL(): string;
    session: Session;
  }
  export interface Session {
    setPermissionRequestHandler(handler: (contents: WebContents, permission: string, callback: (granted: boolean) => void,
      details?: { requestingUrl?: string }) => void): void;
    setPermissionCheckHandler(handler: (contents: WebContents | null, permission: string, requestingOrigin: string) => boolean): void;
    webRequest: { onBeforeRequest(handler: (details: { url: string }, callback: (result: { cancel: boolean }) => void) => void): void };
  }
  export interface IpcMainInvokeEvent {
    sender: WebContents;
    senderFrame: { url: string } | null;
  }
  interface WebPreferences {
    sandbox: boolean;
    contextIsolation: boolean;
    nodeIntegration: boolean;
    preload?: string;
    session?: Session;
    additionalArguments?: string[];
  }
  interface Bounds { x: number; y: number; width: number; height: number }
  export const app: {
    whenReady(): Promise<void>;
    getVersion(): string;
    on(event: "activate" | "window-all-closed" | "second-instance", listener: () => void): void;
    on(event: "before-quit" | "will-quit", listener: (event: Event) => void): void;
    requestSingleInstanceLock(): boolean;
    quit(): void;
  };
  export class BrowserWindow {
    constructor(options: {
      title: string; width: number; height: number; x?: number; y?: number; minWidth?: number; minHeight?: number;
      show: boolean; backgroundColor: string; webPreferences: WebPreferences;
    });
    static getAllWindows(): BrowserWindow[];
    contentView: { addChildView(view: WebContentsView): void; removeChildView(view: WebContentsView): void };
    webContents: WebContents;
    addBrowserView(view: BrowserView): void;
    removeBrowserView(view: BrowserView): void;
    getContentSize(): [number, number];
    getNormalBounds(): Bounds;
    isMaximized(): boolean;
    isMinimized(): boolean;
    restore(): void;
    focus(): void;
    maximize(): void;
    isDestroyed(): boolean;
    loadURL(url: string): Promise<void>;
    show(): void;
    on(event: "resize" | "move" | "maximize" | "unmaximize" | "close" | "closed", listener: () => void): void;
    once(event: "ready-to-show", listener: () => void): void;
  }
  export class WebContentsView {
    constructor(options: { webPreferences: WebPreferences });
    webContents: WebContents;
    setBounds(bounds: Bounds): void;
  }
  export class BrowserView extends WebContentsView {}
  export const dialog: {
    showErrorBox(title: string, message: string): void;
    showMessageBoxSync(win: BrowserWindow, options: { type: string; title: string; message: string; detail: string; buttons: string[];
      defaultId: number; cancelId: number; noLink: boolean }): number;
    showOpenDialog(win: BrowserWindow, options: { properties: ["openDirectory"] }): Promise<{ canceled: boolean; filePaths: string[] }>;
  };
  export const ipcMain: {
    handle(channel: string, handler: (event: IpcMainInvokeEvent, ...args: unknown[]) => unknown): void;
    removeHandler(channel: string): void;
  };
  export const ipcRenderer: {
    invoke(channel: "preview:open" | "preview:navigate", url: string): Promise<void>;
    invoke(channel: "preview:close"): Promise<void>;
    invoke(channel: "dialog:pickFolder"): Promise<string | null>;
    invoke(channel: "shell:openExternal", url: string): Promise<void>;
  };
  export const contextBridge: { exposeInMainWorld(key: string, api: object): void };
  export const session: { fromPartition(partition: string): Session };
  export const shell: { openExternal(url: string): Promise<void> };
  export const screen: { getAllDisplays(): { workArea: Bounds }[]; getPrimaryDisplay(): { workArea: Bounds } };
  export const Menu: {
    buildFromTemplate(template: ReadonlyArray<object>): unknown;
    setApplicationMenu(menu: unknown): void;
  };
}
