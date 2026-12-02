import { useEffect } from "react";
import { useNavigate } from "react-router-dom";
import { isTauri } from "../lib/ipc/ipcBridge";

// The native File menu's "Go to Dashboard" item arrives as a window event; the
// listener can only be mounted once the router is available.
export const DesktopMenuBridge = () => {
  const navigate = useNavigate();

  useEffect(() => {
    if (!isTauri()) {
      return;
    }
    let unlisten: (() => void) | undefined;
    let cancelled = false;
    void (async () => {
      try {
        const { listen } = await import("@tauri-apps/api/event");
        const off = await listen<string>("menu:navigate", (event) => {
          if (event.payload === "dashboard") {
            navigate("/dashboard");
          }
        });
        if (cancelled) {
          off();
        } else {
          unlisten = off;
        }
      } catch {
        // Browser preview has no Tauri event bridge.
      }
    })();
    return () => {
      cancelled = true;
      unlisten?.();
    };
  }, [navigate]);

  return null;
};
