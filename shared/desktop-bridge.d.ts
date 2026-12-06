interface AgenticDesktopBridge {
  previewOpen(url: string): Promise<void>;
  previewNavigate(url: string): Promise<void>;
  previewClose(): Promise<void>;
  pickFolder(): Promise<string | null>;
}

/** The Electron wrapper's public bridge (`window.agenticDesktop`). Absent in a plain browser. */
interface AgenticDesktop {
  /** `process.platform` of the desktop app: "linux", "darwin" or "win32". */
  readonly platform: string;
  /** App version, e.g. "0.1.0". */
  readonly version: string;
  /** Native folder picker; null when cancelled. */
  pickDirectory(): Promise<string | null>;
  /** Opens https/http or editor (vscode, cursor, zed) links in the system handler. Other schemes are rejected. */
  openExternal(url: string): Promise<void>;
}

interface Window {
  agenticDesktopBridge?: AgenticDesktopBridge;
  agenticDesktop?: AgenticDesktop;
}
