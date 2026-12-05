import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./app/App.tsx";
import { registerServiceWorker } from "./lib/pwa/pwa.ts";
import { applyAppearance, storedAppearance } from "./lib/settings/theme.ts";
import "./styles.css";

// The last session's theme, before the first paint; the account settings take over once loaded.
applyAppearance(storedAppearance());
registerServiceWorker();

const root = document.getElementById("root");
if (root === null) throw new Error("index.html is missing #root");
createRoot(root).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
