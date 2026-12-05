import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { registerMockHandler, resetMockHandlers } from "../ipc/ipcBridge";
import { createBrowserAdapter } from "./browser";
import { platform, resetPlatform } from "./index";
import { createTauriAdapter } from "./tauri";

/**
 * T2.1 — the seam's own behaviour: the Tauri adapter must send the commands the
 * shell registers, and the browser adapter must answer the same calls without one.
 * `registerMockHandler` stands in for the Rust side, which is the same channel the
 * shell answers on.
 */

const commandLog: Array<{ cmd: string; args?: unknown }> = [];

function answer(cmd: string, value: unknown) {
  registerMockHandler(cmd, (args) => {
    commandLog.push({ cmd, args });
    return value;
  });
}

beforeEach(() => {
  commandLog.length = 0;
  resetMockHandlers();
  resetPlatform();
});

afterEach(() => {
  resetMockHandlers();
  resetPlatform();
  delete (globalThis as Record<string, unknown>).__TAURI_IPC__;
});

describe("the tauri adapter drives the shell's commands", () => {
  it("keeps device tokens in the OS vault and nowhere else", async () => {
    answer("secure_store_get", null);
    answer("secure_store_set", { success: true });
    answer("secure_store_delete", { success: true });

    const adapter = createTauriAdapter();
    expect(adapter.tokens.location).toBe("os-vault");

    await adapter.tokens.write("store:7:device_token", "abc");
    expect(await adapter.tokens.read("store:7:device_token")).toBeNull();
    await adapter.tokens.remove("store:7:device_token");

    expect(commandLog.map((entry) => entry.cmd)).toEqual([
      "secure_store_set",
      "secure_store_get",
      "secure_store_delete",
    ]);
    expect(commandLog[0].args).toEqual({ key: "store:7:device_token", value: "abc" });
    expect(localStorage.getItem("store:7:device_token")).toBeNull();
  });

  it("passes a thermal job to the native printer with its identity", async () => {
    answer("print_native_job", { success: true, job_id: "job-42" });

    const adapter = createTauriAdapter();
    const outcome = await adapter.print.send({
      html: "<p>INV/2627/000001</p>",
      printer: "Xprinter-80",
      paperSize: "thermal",
      documentType: "invoice",
      documentNumber: "INV/2627/000001",
      copies: 2,
      silent: true,
      autoCut: true,
      cashDrawer: true,
    });

    expect(outcome).toEqual({ sent: true, via: "native", jobId: "job-42", error: undefined });
    expect(commandLog[0].args).toMatchObject({
      printer_name: "Xprinter-80",
      paper_size: "thermal",
      document_type: "invoice",
      document_number: "INV/2627/000001",
      copies: 2,
      silent: true,
      auto_cut: true,
      cash_drawer: true,
    });
  });

  it("says so when the shell has no printer command", async () => {
    const adapter = createTauriAdapter();

    // No handler registered: in mock mode the channel throws, which is the same
    // shape as an older shell that never built the command.
    expect(await adapter.print.send({ html: "<p>x</p>" })).toEqual({
      sent: false,
      via: "unavailable",
      error: "print_command_unavailable",
    });
    expect(await adapter.print.listPrinters()).toEqual([]);
  });

  it("reports a webview fallback rather than claiming a print", async () => {
    answer("print_native_job", { success: false, fallback_to_webview: true, error: "printer offline" });

    expect(await createTauriAdapter().print.send({ html: "<p>x</p>" })).toMatchObject({
      sent: false,
      via: "window",
      error: "printer offline",
    });
  });

  it("asks the shell about updates and files", async () => {
    answer("updater_check", { available: true, status: "available" });
    answer("updater_install", { success: true });
    answer("open_file", { success: true });
    answer("reveal_file", null);

    const adapter = createTauriAdapter();
    expect(adapter.updater.enabled).toBe(true);
    expect(await adapter.updater.check("https://example.test/app.json")).toEqual({
      supported: true,
      available: true,
      status: "available",
      error: undefined,
    });
    expect(await adapter.updater.install()).toMatchObject({ supported: true, status: "installed" });
    expect(await adapter.files.open("/tmp/bill.pdf")).toBe(true);
    expect(await adapter.files.reveal("/tmp/bill.pdf")).toBe(false);
    // Without an endpoint argument the shell uses its bundled feed.
    expect(commandLog[1].args).toBeUndefined();
  });
});

describe("the browser adapter answers with no shell", () => {
  it("holds the token per page session", async () => {
    const adapter = createBrowserAdapter();

    await adapter.tokens.write("device_token", "issued-on-this-device");
    expect(await adapter.tokens.read("device_token")).toBe("issued-on-this-device");
    expect(commandLog).toEqual([]); // never reached a native command
  });

  it("still has no shell for its updater", async () => {
    expect(await createBrowserAdapter().window.onNavigate).toBeTypeOf("function");

    const unlisten = await createBrowserAdapter().window.onNavigate();
    expect(() => unlisten()).not.toThrow();
  });
});

describe("the host pick", () => {
  it("chooses the shell when it is hosting the app", () => {
    (globalThis as Record<string, unknown>).__TAURI_IPC__ = () => {};
    resetPlatform();

    expect(platform().kind).toBe("tauri");
    // Frozen after boot: later calls keep the first answer even if globals change.
    delete (globalThis as Record<string, unknown>).__TAURI_IPC__;
    expect(platform().kind).toBe("tauri");
  });

  it("chooses the browser when there is no shell", () => {
    expect(platform().kind).toBe("browser");
  });
});

describe("the seam does not leak across hosts", () => {
  it("keeps mock handlers out of the browser adapter's way", async () => {
    answer("secure_store_get", "from-the-shell");

    // The same key on both hosts: the shell finds the vault entry, the browser
    // has never heard of it, and no native command was reached on the way.
    expect(await createBrowserAdapter().tokens.read("store:9:device_token")).toBeNull();
    expect(commandLog).toEqual([]);
    expect(await createTauriAdapter().tokens.read("store:9:device_token")).toBe("from-the-shell");
    expect(commandLog).toHaveLength(1);
  });

  it("never lets a failed native call reject into a screen", async () => {
    registerMockHandler("secure_store_get", () => {
      throw new Error("keychain locked");
    });

    const adapter = createTauriAdapter();
    await expect(adapter.tokens.read("device_token")).resolves.toBeNull();
    await expect(adapter.files.save({ filename: "a.csv", data: "1" })).resolves.toMatchObject({
      saved: false,
      via: "unavailable",
    });
  });
});
