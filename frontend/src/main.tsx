import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { HashRouter } from "react-router-dom";
import { App } from "./App";
import "./styles.css";
import "./manuscript-theme.css";

// Only one entry may mount if a slow request finishes after a manual retry.
const container=document.getElementById("root")!;
if (!container.dataset.mounted) {
  container.dataset.mounted="true";
  mount();
}

function mount() {
  createRoot(container).render(
    <StrictMode>
      <HashRouter>
        <App />
      </HashRouter>
    </StrictMode>,
  );

  // Production only: the dev server must never be shadowed by a cached build.
  if (import.meta.env.PROD && "serviceWorker" in navigator && window.isSecureContext) {
    window.addEventListener("load", () => {
      navigator.serviceWorker.register(`${import.meta.env.BASE_URL}sw.js`).catch(() => undefined);
    });
  }
}
