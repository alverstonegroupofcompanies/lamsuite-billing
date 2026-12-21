export type DesktopRuntime = "tauri" | "electron" | "mock";

export type MockHandler = (args?: unknown) => Promise<unknown> | unknown;

const mockHandlers = new Map<string, MockHandler>();
const inMemorySecureVault = new Map<string, string>();

/**
 * CNT-006: the desktop keeps these in the OS credential store. The key shape is
 * the rule on both sides, so a mock can never look more secure than the app.
 */
const CREDENTIAL_KEY = /(device_token|refresh_token|access_token)$/i;

export function isCredentialKey(key: string): boolean {
  return CREDENTIAL_KEY.test(String(key || ""));
}

/**
 * Admin web access (no counter): its sign-in is the one credential the browser
 * build keeps across a reload, so a refresh does not burn a single-use key. It
 * expires on the server after 7 days and can be revoked from the admin panel.
 */
export function survivesReload(value: unknown): boolean {
  return typeof value === "string" && value.startsWith("lsa_");
}

function initDefaultMockHandlers() {
  mockHandlers.set("secure_store_set", (args: any) => {
    inMemorySecureVault.set(args.key, args.value);
    if (!isCredentialKey(args.key)) {
      if (typeof localStorage !== "undefined") {
        try { localStorage.setItem(`lamsuite_vault_${args.key}`, args.value); } catch (_) {}
      }
    } else if (survivesReload(args.value) && typeof localStorage !== "undefined") {
      try { localStorage.setItem(`lamsuite_vault_${args.key}`, args.value); } catch (_) {}
    }
    return { success: true };
  });
  mockHandlers.set("secure_store_get", (args: any) => {
    if (inMemorySecureVault.has(args.key)) {
      return inMemorySecureVault.get(args.key) || null;
    }
    if (typeof localStorage !== "undefined") {
      try {
        const stored = localStorage.getItem(`lamsuite_vault_${args.key}`);
        if (stored !== null && (!isCredentialKey(args.key) || survivesReload(stored))) {
          inMemorySecureVault.set(args.key, stored);
          return stored;
        }
      } catch (_) {}
    }
    return null;
  });
  mockHandlers.set("secure_store_delete", (args: any) => {
    inMemorySecureVault.delete(args.key);
    if (typeof localStorage !== "undefined") {
      try { localStorage.removeItem(`lamsuite_vault_${args.key}`); } catch (_) {}
    }
    return { success: true };
  });
  mockHandlers.set("get_device_ipv4", () => {
    return "127.0.0.1";
  });
}

initDefaultMockHandlers();

export function registerMockHandler(command: string, handler: MockHandler): void {
  mockHandlers.set(command, handler);
}

export function resetMockHandlers(): void {
  mockHandlers.clear();
  inMemorySecureVault.clear();
  initDefaultMockHandlers();
}

function getGlobalScope(): Record<string, unknown> {
  if (typeof window !== "undefined") return window as unknown as Record<string, unknown>;
  if (typeof globalThis !== "undefined") return globalThis as unknown as Record<string, unknown>;
  return {};
}

/**
 * Checks whether the application is currently running inside the Tauri native desktop window.
 */
export function isTauri(): boolean {
  const g = getGlobalScope() as any;
  return Boolean(g.__TAURI_IPC__ || g.__TAURI__ || g.__TAURI_METADATA__);
}

export function detectRuntime(): DesktopRuntime {
  const g = getGlobalScope() as any;
  if (isTauri()) {
    return "tauri";
  }
  if (g.electron) {
    return "electron";
  }
  return "mock";
}

async function callTauri<T>(cmd: string, args?: Record<string, unknown>): Promise<T> {
  const g = getGlobalScope() as any;

  // 1. Check window.__TAURI__?.tauri?.invoke (standard withGlobalTauri in Tauri v1)
  if (typeof g.__TAURI__?.tauri?.invoke === "function") {
    return await g.__TAURI__.tauri.invoke(cmd, args);
  }

  // 2. Check window.__TAURI__?.invoke
  if (typeof g.__TAURI__?.invoke === "function") {
    return await g.__TAURI__.invoke(cmd, args);
  }

  // 3. Check official @tauri-apps/api/tauri invoke (uses window.__TAURI_IPC__)
  if (typeof g.__TAURI_IPC__ === "function") {
    try {
      const { invoke } = await import("@tauri-apps/api/tauri");
      return await invoke<T>(cmd, args);
    } catch (err) {
      console.warn("Dynamic import of @tauri-apps/api/tauri invoke failed:", err);
    }
  }

  throw new Error(`Tauri invoke is not available in current window for command: ${cmd}`);
}

export interface IpcBridge {
  runtime: DesktopRuntime;
  invoke<T = unknown>(command: string, args?: Record<string, unknown>): Promise<T>;
}

class DesktopIpcBridge implements IpcBridge {
  get runtime(): DesktopRuntime {
    return detectRuntime();
  }

  async invoke<T = unknown>(command: string, args?: Record<string, unknown>): Promise<T> {
    const runtime = this.runtime;

    if (runtime === "tauri") {
      // Transform command names like "db:insert" -> "db_insert", "db:findAll" -> "db_find_all"
      const snakeCmd = command
        .replace(/:/g, "_")
        .replace(/([A-Z])/g, "_$1")
        .toLowerCase();

      // Dual-case argument map (Tauri serde deserialization can expect camelCase or snake_case depending on configuration)
      const dualArgs: Record<string, unknown> = {};
      if (args && typeof args === "object") {
        for (const [k, v] of Object.entries(args)) {
          dualArgs[k] = v;
          // camelCase -> snake_case
          const snakeKey = k.replace(/([A-Z])/g, "_$1").toLowerCase();
          dualArgs[snakeKey] = v;
          // snake_case -> camelCase
          const camelKey = k.replace(/_([a-z])/g, (_, letter) => letter.toUpperCase());
          dualArgs[camelKey] = v;
        }
      }

      try {
        return await callTauri<T>(snakeCmd, dualArgs);
      } catch (tauriError: any) {
        const errText = String(tauriError?.message || tauriError || "");
        // Only try original un-snaked command if command was not found
        if (errText.includes("not found") || errText.includes("Command") || errText.includes("unrecognized")) {
          try {
            return await callTauri<T>(command, dualArgs);
          } catch (innerError: any) {
            const innerText = String(innerError?.message || innerError || "");
            if (innerText.includes("not found") || innerText.includes("Command")) {
              const handler = mockHandlers.get(command);
              if (handler) {
                return (await handler(args)) as T;
              }
            }
            throw innerError;
          }
        }
        throw tauriError;
      }
    }

    if (runtime === "electron") {
      const electron = (getGlobalScope() as any).electron as {
        invoke?: <R>(cmd: string, a?: unknown) => Promise<R>;
        [key: string]: unknown;
      };
      if (typeof electron?.invoke === "function") {
        return await electron.invoke<T>(command, args);
      }
      throw new Error(`Electron IPC invoked without registered invoke handler for ${command}`);
    }

    // Mock / Web mode (used for Vitest tests and development previews)
    const handler = mockHandlers.get(command);
    if (!handler) {
      throw new Error(`No mock handler registered for ${command} in mock mode.`);
    }
    return (await handler(args)) as T;
  }
}

let bridgeInstance: IpcBridge | null = null;

export function getIpcBridge(): IpcBridge {
  if (!bridgeInstance) {
    bridgeInstance = new DesktopIpcBridge();
  }
  return bridgeInstance;
}

/**
 * Central wrapper to invoke backend commands safely in Tauri or fallback to mock/browser.
 */
export async function invokeCommand<T = unknown>(command: string, args?: Record<string, unknown>): Promise<T> {
  return await getIpcBridge().invoke<T>(command, args);
}
