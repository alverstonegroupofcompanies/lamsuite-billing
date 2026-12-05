import type {
  PlatformAdapter,
  PrintOutcome,
  PrintRequest,
  SaveFileOutcome,
  SaveFileRequest,
  UpdaterState,
} from "./types";

/**
 * The browser adapter (WEB-003): what the app does when there is no shell.
 *
 * Print goes through the document's own print dialog, a save becomes a download,
 * a token lives in this page session only, and the updater says plainly that it
 * cannot help — the hosted app is updated when the operator reloads it. Nothing
 * here persists to disk, which is the point of the online-only model.
 */

/** Per page session: a reload or a new tab starts empty and the till signs in again. */
const sessionTokens = new Map<string, string>();

const unsupported: UpdaterState = {
  supported: false,
  available: false,
  status: "unsupported",
  error: "browser_host",
};

export function createBrowserAdapter(): PlatformAdapter {
  return {
    kind: "browser",

    print: {
      async listPrinters(): Promise<string[]> {
        // A browser cannot name the printers; the OS dialog inside window.print does.
        return [];
      },

      async send(job: PrintRequest): Promise<PrintOutcome> {
        if (typeof window === "undefined" || typeof window.print !== "function") {
          return { sent: false, via: "unavailable", error: "no_print_host" };
        }
        if (!job.html && !job.pdfBase64) {
          return { sent: false, via: "unavailable", error: "nothing_to_print" };
        }

        try {
          const frame = document.createElement("iframe");
          frame.setAttribute("aria-hidden", "true");
          frame.style.position = "fixed";
          frame.style.right = "0";
          frame.style.bottom = "0";
          frame.style.width = "0";
          frame.style.height = "0";
          frame.style.border = "0";
          if (job.html) frame.setAttribute("srcdoc", job.html);
          document.body.appendChild(frame);

          await new Promise<void>((resolve) => {
            frame.addEventListener("load", () => resolve(), { once: true });
            // A frame that never reports ready must not hold up the sale.
            setTimeout(resolve, 1000);
            if (frame.contentWindow?.document?.readyState === "complete") resolve();
          });

          const view = frame.contentWindow;
          if (!view) {
            frame.remove();
            return { sent: false, via: "unavailable", error: "frame_blocked" };
          }

          view.focus();
          view.print();
          // Deliberately left in the document: the print dialog reads it
          // asynchronously, and removing it early cancels the job.
          return { sent: true, via: "window" };
        } catch (err) {
          return { sent: false, via: "unavailable", error: String((err as Error)?.message ?? err) };
        }
      },
    },

    tokens: {
      location: "memory",

      async read(key: string): Promise<string | null> {
        return sessionTokens.get(key) ?? null;
      },

      async write(key: string, value: string): Promise<void> {
        sessionTokens.set(key, value);
      },

      async remove(key: string): Promise<void> {
        sessionTokens.delete(key);
      },
    },

    files: {
      async save(request: SaveFileRequest): Promise<SaveFileOutcome> {
        if (typeof document === "undefined" || typeof URL.createObjectURL !== "function") {
          return { saved: false, via: "unavailable", error: "no_download_host" };
        }

        try {
          const bytes =
            typeof request.data === "string" ? new TextEncoder().encode(request.data) : request.data;
          const blob = new Blob([bytes], { type: request.mimeType ?? "application/octet-stream" });
          const url = URL.createObjectURL(blob);
          const anchor = document.createElement("a");
          anchor.href = url;
          anchor.download = request.filename;
          document.body.appendChild(anchor);
          anchor.click();
          anchor.remove();
          // Held by reference: the release runs after the download has started.
          const revoke = typeof URL.revokeObjectURL === "function" ? URL.revokeObjectURL.bind(URL) : null;
          if (revoke) setTimeout(() => revoke(url), 1000);

          return { saved: true, via: "download", path: request.filename };
        } catch (err) {
          return { saved: false, via: "unavailable", error: String((err as Error)?.message ?? err) };
        }
      },

      async open(): Promise<boolean> {
        // The browser already opened the file when it saved it.
        return false;
      },

      async reveal(): Promise<boolean> {
        return false;
      },
    },

    scanner: {
      mode: "keyboard-wedge",
      native: false,
    },

    updater: {
      enabled: false,

      async check(): Promise<UpdaterState> {
        return unsupported;
      },

      async install(): Promise<UpdaterState> {
        return unsupported;
      },

      async onStatus(): Promise<() => void> {
        return () => {};
      },
    },

    window: {
      async onNavigate(): Promise<() => void> {
        return () => {};
      },

      async openExternal(url: string): Promise<boolean> {
        if (typeof window === "undefined") return false;
        return Boolean(window.open(url, "_blank", "noopener,noreferrer"));
      },

      async relaunch(): Promise<boolean> {
        return false;
      },
    },
  };
}
