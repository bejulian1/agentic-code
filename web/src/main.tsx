import { createRoot } from "react-dom/client";
import { App } from "./App.tsx";
import { AppProvider } from "./state/store.tsx";
import "./styles/theme.css";
import "./styles/workspace.css";
// The icon picker is loaded by Settings V2 pages that tests import directly, so its styles load globally here.
import "./styles/project-icon-picker.css";

createRoot(document.getElementById("root")!).render(<AppProvider><App /></AppProvider>);
