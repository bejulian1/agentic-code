interface AgenticDesktopBridge {
  previewOpen(url: string): Promise<void>;
  previewNavigate(url: string): Promise<void>;
  previewClose(): Promise<void>;
  pickFolder(): Promise<string | null>;
}

interface Window {
  agenticDesktopBridge?: AgenticDesktopBridge;
}
