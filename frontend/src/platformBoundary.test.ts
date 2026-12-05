import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";
import { createBrowserAdapter } from "./lib/platform/browser";
import { createTauriAdapter } from "./lib/platform/tauri";
import { platform, resetPlatform } from "./lib/platform";

/**
 * T2.1 / WEB-002 / P-NO-LOCAL-DATA R3 — the desktop seam.
 *
 * One front end runs inside the Tauri shell and inside a plain browser, so
 * anything only a shell can do — the native printer, the OS credential store, a
 * save dialog, the updater, the window's own menu — sits behind `lib/platform`,
 * which answers with a browser fallback instead of a desktop call. A screen that
 * calls `invoke` works on one host and silently does nothing on the other, so
 * this scan reads platformLedger.json and fails if any file outside the list
 * reaches the shell or writes browser storage.
 *
 * The ledger is debt, not permission: an entry that no longer violates the rule
 * fails too, so the list can only shrink. frontend/eslint.config.js enforces the
 * same rule in the editor and in CI from the same file.
 */

const SRC = new URL("./", import.meta.url).pathname;
const LEDGER = JSON.parse(readFileSync(new URL("../platformLedger.json", import.meta.url), "utf8"));

function walk(dir: string): string[] {
  return readdirSync(dir).flatMap((entry) => {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) return walk(full);
    if (!/\.(ts|tsx)$/.test(entry)) return [];
    if (/\.(test|spec)\.(ts|tsx)$/.test(entry)) return [];
    return [relative(SRC, full)];
  });
}

const production = walk(SRC);

function read(rel: string): string {
  return readFileSync(join(SRC, rel), "utf8");
}

/** Files matching `needle`, outside the seam itself and outside lib/prefs. */
function offenders(needle: RegExp): string[] {
  return production
    .filter((rel) => !rel.startsWith("lib/platform/") && !rel.startsWith("lib/prefs/"))
    .filter((rel) => needle.test(read(rel)))
    .sort();
}

const SHELL = /@tauri-apps[/\\]|__TAURI|\binvokeCommand\b|\bgetIpcBridge\b|ipc\/ipcBridge/;
const STORAGE = /\blocalStorage\b|\bsessionStorage\b|\bindexedDB\b/;

const shellDebt = Object.keys(LEDGER.shell).sort();
const storageDebt = Object.keys(LEDGER.storage).sort();

describe("the platform seam exists and is chosen once (WEB-002)", () => {
  it("has the interface, both adapters and one boot-time pick", () => {
    for (const rel of ["lib/platform/index.ts", "lib/platform/types.ts", "lib/platform/tauri.ts", "lib/platform/browser.ts"]) {
      expect(existsSync(join(SRC, rel)), rel).toBe(true);
    }

    resetPlatform();
    const first = platform();
    expect(platform()).toBe(first);
    // No shell global in this process, so the seam answers with the browser host.
    expect(first.kind).toBe("browser");
    resetPlatform();
  });

  it("both adapters answer every capability the CR names", () => {
    const adapters = [createBrowserAdapter(), createTauriAdapter()];

    expect(adapters.map((adapter) => adapter.kind)).toEqual(["browser", "tauri"]);

    for (const adapter of adapters) {
      for (const capability of ["print", "tokens", "files", "scanner", "updater", "window"] as const) {
        expect(adapter, `${adapter.kind}.${capability}`).toHaveProperty(capability);
      }
      expect(typeof adapter.print.send).toBe("function");
      expect(typeof adapter.print.listPrinters).toBe("function");
      expect(typeof adapter.tokens.read).toBe("function");
      expect(typeof adapter.files.save).toBe("function");
      expect(typeof adapter.updater.check).toBe("function");
      expect(typeof adapter.window.onNavigate).toBe("function");
      expect(typeof adapter.window.openExternal).toBe("function");
    }
  });

  it("both hosts report the same scanner story", () => {
    // The barcode gun is a keyboard in both hosts; no screen may wait for a native scan.
    for (const adapter of [createBrowserAdapter(), createTauriAdapter()]) {
      expect(adapter.scanner).toEqual({ mode: "keyboard-wedge", native: false });
    }
  });
});

describe("the browser fallback needs no shell (WEB-003)", () => {
  it("refuses the shell-only paths plainly instead of throwing", async () => {
    const adapter = createBrowserAdapter();

    expect(await adapter.print.listPrinters()).toEqual([]);
    expect(await adapter.updater.check()).toEqual({
      supported: false,
      available: false,
      status: "unsupported",
      error: "browser_host",
    });
    expect(await adapter.updater.install()).toMatchObject({ supported: false });
    expect(adapter.updater.enabled).toBe(false);
    expect(await adapter.window.relaunch()).toBe(false);
    expect(await adapter.files.open("/tmp/x.pdf")).toBe(false);
    expect(await adapter.files.reveal("/tmp/x.pdf")).toBe(false);
    expect(adapter.tokens.location).toBe("memory");
  });

  it("keeps a token in this page session only", async () => {
    const adapter = createBrowserAdapter();

    await adapter.tokens.write("device_token", "token-value");
    expect(await adapter.tokens.read("device_token")).toBe("token-value");
    // Never mirrored where a later visit could read it back.
    expect(localStorage.getItem("device_token")).toBeNull();
    expect(localStorage.getItem("lamsuite_vault_device_token")).toBeNull();

    await adapter.tokens.remove("device_token");
    expect(await adapter.tokens.read("device_token")).toBeNull();
  });

  it("prints through the document and saves as a download", async () => {
    const adapter = createBrowserAdapter();

    // With no DOM in this environment both fall back to an honest refusal rather
    // than opening a window the operator never asked for. jsdom proves the real
    // print frame and download anchor in lib/platform/platform.dom.test.ts.
    expect(await adapter.print.send({ html: "<p>bill</p>" })).toEqual({
      sent: false,
      via: "unavailable",
      error: "no_print_host",
    });
    expect(await adapter.print.send({})).toEqual({
      sent: false,
      via: "unavailable",
      error: "no_print_host",
    });
    expect(await adapter.files.save({ filename: "bill.csv", data: "a,b" })).toMatchObject({
      saved: false,
      error: "no_download_host",
    });
    expect(await adapter.window.openExternal("https://example.test")).toBe(false);
  });
});

describe("the rest of the app reaches the host through the seam (R3)", () => {
  it("only the ledger's modules still call the shell", () => {
    expect(offenders(SHELL)).toEqual(shellDebt);
  });

  it("only the ledger's modules still write browser storage", () => {
    expect(offenders(STORAGE)).toEqual(storageDebt);
  });

  it("the ledger carries no paid-off or invented debt", () => {
    for (const [rel, reason] of Object.entries<string>({ ...LEDGER.shell, ...LEDGER.storage })) {
      expect(existsSync(join(SRC, rel)), `${rel} is listed but does not exist: ${reason}`).toBe(true);
      expect(reason.length, `${rel} needs the task that clears it`).toBeGreaterThan(5);
      expect(rel.startsWith("lib/platform/"), `${rel} may never be debt: the seam owns these calls`).toBe(false);
    }

    for (const rel of shellDebt) {
      expect(SHELL.test(read(rel)), `${rel} no longer calls the shell — drop it from the ledger`).toBe(true);
    }
    for (const rel of storageDebt) {
      expect(STORAGE.test(read(rel)), `${rel} no longer uses storage — drop it from the ledger`).toBe(true);
    }
  });
});
