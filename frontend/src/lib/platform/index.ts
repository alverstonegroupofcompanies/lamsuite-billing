import { detectRuntime } from "../ipc/ipcBridge";
import { createBrowserAdapter } from "./browser";
import { createTauriAdapter } from "./tauri";
import type { PlatformAdapter } from "./types";

/**
 * The host is decided once, at boot, and every module after that asks
 * `platform()`. Re-detecting per call would let a screen take the Tauri branch
 * while another takes the browser branch in the same session, which is how a
 * desktop build ends up printing to a hidden iframe.
 */

let selected: PlatformAdapter | null = null;

export function platform(): PlatformAdapter {
  if (!selected) {
    selected = detectRuntime() === "tauri" ? createTauriAdapter() : createBrowserAdapter();
  }
  return selected;
}

/** Only for a test that needs to pretend the app booted on the other host. */
export function resetPlatform(): void {
  selected = null;
}

export { createBrowserAdapter } from "./browser";
export { createTauriAdapter } from "./tauri";
export type {
  PlatformAdapter,
  PlatformKind,
  PrintOutcome,
  PrintRequest,
  SaveFileOutcome,
  SaveFileRequest,
  TokenStore,
  UpdaterState,
} from "./types";
