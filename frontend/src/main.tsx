import "./lib/platform/polyfills";
// Before the app: its key listener has to be registered ahead of every other.
import "./lib/auth/lockInputGuard";
import React from "react";
import ReactDOM from "react-dom/client";
import "@fontsource/ibm-plex-sans/latin-400.css";
import "@fontsource/ibm-plex-sans/latin-500.css";
import "@fontsource/ibm-plex-sans/latin-600.css";
import "@fontsource/ibm-plex-sans/latin-ext-400.css";
import "@fontsource/ibm-plex-sans/latin-ext-500.css";
import "@fontsource/ibm-plex-sans/latin-ext-600.css";
import "@fontsource/noto-sans-malayalam/malayalam-400.css";
import "@fontsource/noto-sans-malayalam/malayalam-600.css";
import App from "./App";
import { I18nProvider } from "./lib/i18n/I18nContext";
import { installCounterRequestIdentity } from "./lib/auth/counterRequestIdentity";
import { installEnterFlow } from "./lib/keyboard/enterFlow";
import { installTableArrowNav } from "./lib/keyboard/tableArrowNav";
import "./index.css";

installCounterRequestIdentity();
installEnterFlow();
installTableArrowNav();

const rootElement = document.getElementById("root");
if (rootElement) {
  ReactDOM.createRoot(rootElement).render(
    <React.StrictMode>
      <I18nProvider>
        <App />
      </I18nProvider>
    </React.StrictMode>
  );
}
