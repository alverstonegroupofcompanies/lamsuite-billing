import { invokeCommand } from "../ipc/ipcBridge";
import type {
  PlatformAdapter,
  PrintOutcome,
  PrintRequest,
  SaveFileOutcome,
  SaveFileRequest,
  UpdaterState,
} from "./types";

/**
 * The Tauri adapter: every call goes to a command or module the shell registers.
 * `@tauri-apps/api/*` is imported lazily so this file costs nothing in a browser
 * bundle, and a missing command lands as `sent: false` / `saved: false` rather
 * than an exception, because the caller's next move is a message to the operator.
 */

type AsyncImport<T> = Promise<T | null>;

async function shellModule<T>(path: string): AsyncImport<T> {
  try {
    return (await import(/* @vite-ignore */ path)) as T;
  } catch {
    return null;
  }
}

const NOOP = () => {};

async function command<T>(cmd: string, args?: Record<string, unknown>): Promise<T | null> {
  try {
    return await invokeCommand<T>(cmd, args);
  } catch {
    return null;
  }
}

export function createTauriAdapter(): PlatformAdapter {
  return {
    kind: "tauri",

    print: {
      async listPrinters(): Promise<string[]> {
        const printers = await command<string[]>("get_system_printers");
        return Array.isArray(printers) ? printers : [];
      },

      async send(job: PrintRequest): Promise<PrintOutcome> {
        const result = await command<{
          success?: boolean;
          job_id?: string;
          error?: string;
          fallback_to_webview?: boolean;
        }>("print_native_job", {
          printer_name: job.printer ?? "",
          paper_size: job.paperSize ?? "a4",
          document_type: job.documentType ?? "",
          document_number: job.documentNumber ?? "",
          copies: job.copies ?? 1,
          silent: job.silent ?? false,
          html_content: job.html ?? "",
          pdf_base64: job.pdfBase64 ?? "",
          raw_bytes: job.rawBytes ?? [],
          auto_cut: job.autoCut ?? false,
          cash_drawer: job.cashDrawer ?? false,
        });

        if (!result) {
          return { sent: false, via: "unavailable", error: "print_command_unavailable" };
        }
        if (result.fallback_to_webview) {
          // The shell could not reach the printer and asked the webview to print;
          // the caller keeps its own preview path for that case.
          return { sent: false, via: "window", error: result.error ?? "native_fallback" };
        }
        return {
          sent: Boolean(result.success),
          via: "native",
          jobId: result.job_id,
          error: result.error,
        };
      },
    },

    tokens: {
      location: "os-vault",

      async read(key: string): Promise<string | null> {
        return await command<string | null>("secure_store_get", { key });
      },

      async write(key: string, value: string): Promise<void> {
        await command("secure_store_set", { key, value });
      },

      async remove(key: string): Promise<void> {
        await command("secure_store_delete", { key });
      },
    },

    files: {
      async save(request: SaveFileRequest): Promise<SaveFileOutcome> {
        const dialog = await shellModule<{
          save: (options: { defaultPath?: string; filters?: unknown[] }) => Promise<string | null>;
        }>("@tauri-apps/api/dialog");
        if (!dialog) {
          return { saved: false, via: "unavailable", error: "dialog_module_missing" };
        }

        try {
          const path = await dialog.save({
            defaultPath: request.filename,
            filters: request.filters ?? [{ name: request.filename, extensions: [extensionOf(request.filename)] }],
          });
          if (!path) {
            return { saved: false, via: "dialog", error: "cancelled" };
          }

          const fs = await shellModule<{
            writeTextFile: (args: { path: string; contents: string }) => Promise<void>;
            writeBinaryFile: (args: { path: string; contents: Uint8Array }) => Promise<void>;
          }>("@tauri-apps/api/fs");
          if (!fs) {
            return { saved: false, via: "unavailable", path, error: "fs_module_missing" };
          }

          if (typeof request.data === "string") {
            await fs.writeTextFile({ path, contents: request.data });
          } else {
            await fs.writeBinaryFile({ path, contents: request.data });
          }
          return { saved: true, via: "dialog", path };
        } catch (err) {
          return { saved: false, via: "unavailable", error: String((err as Error)?.message ?? err) };
        }
      },

      async open(path: string): Promise<boolean> {
        return Boolean(await command("open_file", { path }));
      },

      async reveal(path: string): Promise<boolean> {
        return Boolean(await command("reveal_file", { path }));
      },
    },

    scanner: {
      mode: "keyboard-wedge",
      native: false,
    },

    updater: {
      enabled: true,

      async check(endpoint?: string): Promise<UpdaterState> {
        const result = await command<{ available?: boolean; status?: string; error?: string }>(
          "updater_check",
          endpoint ? { endpoint } : undefined
        );
        return {
          supported: true,
          available: Boolean(result?.available),
          status: result?.status ?? "checked",
          error: result?.error,
        };
      },

      async install(endpoint?: string): Promise<UpdaterState> {
        const result = await command<{ success?: boolean; error?: string }>(
          "updater_install",
          endpoint ? { endpoint } : undefined
        );
        return {
          supported: true,
          available: false,
          status: result?.success ? "installed" : "failed",
          error: result?.error,
        };
      },

      async onStatus(handler: (state: UpdaterState) => void): Promise<() => void> {
        const updater = await shellModule<{
          onUpdaterEvent: (cb: (error: string | null) => void) => Promise<() => void>;
        }>("@tauri-apps/api/updater");
        if (!updater) return NOOP;

        return await updater
          .onUpdaterEvent((error) => {
            handler({
              supported: true,
              available: false,
              status: error ? "failed" : "checking",
              error: error ?? undefined,
            });
          })
          .catch(() => NOOP);
      },
    },

    window: {
      async onNavigate(handler: (target: string) => void): Promise<() => void> {
        const event = await shellModule<{
          listen: <T>(name: string, cb: (e: { payload: T }) => void) => Promise<() => void>;
        }>("@tauri-apps/api/event");
        if (!event) return NOOP;

        return await event
          .listen<string>("menu:navigate", (e) => handler(String(e.payload)))
          .catch(() => NOOP);
      },

      async openExternal(url: string): Promise<boolean> {
        const shell = await shellModule<{ open: (target: string) => Promise<void> }>("@tauri-apps/api/shell");
        if (!shell) return false;

        try {
          await shell.open(url);
          return true;
        } catch {
          return false;
        }
      },

      async relaunch(): Promise<boolean> {
        const process = await shellModule<{ relaunch: () => Promise<void> }>("@tauri-apps/api/process");
        if (!process) return false;

        try {
          await process.relaunch();
          return true;
        } catch {
          return false;
        }
      },
    },
  };
}

function extensionOf(filename: string): string {
  const dot = filename.lastIndexOf(".");
  return dot > 0 ? filename.slice(dot + 1) : "txt";
}
