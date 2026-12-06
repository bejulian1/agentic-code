import { createRoot } from "react-dom/client";
import { App } from "./App.tsx";
import { AppProvider } from "./state/store.tsx";
import "./styles/theme.css";
import "./styles/workspace.css";

createRoot(document.getElementById("root")!).render(<AppProvider><App /></AppProvider>);
