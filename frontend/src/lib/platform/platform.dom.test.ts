import { afterEach, describe, expect, it, vi } from "vitest";
import { createBrowserAdapter } from "./browser";

/**
 * T2.1 / WEB-003 — the browser half of the seam, run in a DOM.
 *
 * These two are the promises the hosted till runs on: a bill still prints and an
 * export still reaches the operator's disk, with no shell to ask.
 */

const objectUrls: string[] = [];
let createObjectURL: PropertyDescriptor | undefined;
let revokeObjectURL: PropertyDescriptor | undefined;

afterEach(() => {
  document.body.innerHTML = "";
  objectUrls.length = 0;
  vi.restoreAllMocks();
  if (createObjectURL) Object.defineProperty(URL, "createObjectURL", createObjectURL);
  else delete (URL as unknown as Record<string, unknown>).createObjectURL;
  if (revokeObjectURL) Object.defineProperty(URL, "revokeObjectURL", revokeObjectURL);
  else delete (URL as unknown as Record<string, unknown>).revokeObjectURL;
  createObjectURL = undefined;
  revokeObjectURL = undefined;
});

describe("printing without a shell", () => {
  it("sends the document to the browser's own print dialog", async () => {
    const adapter = createBrowserAdapter();

    expect(await adapter.print.send({ html: "<h1>INV/2627/000001</h1>", paperSize: "a4" })).toEqual({
      sent: true,
      via: "window",
    });

    const frame = document.querySelector("iframe");
    expect(frame?.getAttribute("srcdoc")).toContain("INV/2627/000001");
    expect(frame?.getAttribute("aria-hidden")).toBe("true");
  });

  it("refuses an empty job instead of printing the till's own page", async () => {
    expect(await createBrowserAdapter().print.send({})).toMatchObject({
      sent: false,
      via: "unavailable",
      error: "nothing_to_print",
    });
    expect(document.querySelector("iframe")).toBeNull();
  });

  it("still names no printers, because the OS dialog does", async () => {
    expect(await createBrowserAdapter().print.listPrinters()).toEqual([]);
  });
});

describe("saving without a shell", () => {
  it("hands the file to the browser as a download", async () => {
    const blobs: Blob[] = [];
    createObjectURL = Object.getOwnPropertyDescriptor(URL, "createObjectURL");
    revokeObjectURL = Object.getOwnPropertyDescriptor(URL, "revokeObjectURL");
    Object.defineProperty(URL, "createObjectURL", {
      configurable: true,
      value: (blob: Blob) => {
        blobs.push(blob);
        return "blob:export/1";
      },
    });
    const revoked: string[] = [];
    Object.defineProperty(URL, "revokeObjectURL", {
      configurable: true,
      value: (url: string) => void revoked.push(url),
    });

    const click = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (this: HTMLAnchorElement) {
      objectUrls.push(`${this.download}|${this.href}`);
    });

    const adapter = createBrowserAdapter();
    const outcome = await adapter.files.save({
      filename: "sales-2627.csv",
      data: "invoice,total\nINV/2627/000001,120.00",
      mimeType: "text/csv",
    });

    expect(outcome).toMatchObject({ saved: true, via: "download", path: "sales-2627.csv" });
    expect(click).toHaveBeenCalledTimes(1);
    expect(objectUrls).toEqual(["sales-2627.csv|blob:export/1"]);
    expect(blobs).toHaveLength(1);
    expect(blobs[0].type).toBe("text/csv");

    expect(await adapter.files.open("sales-2627.csv")).toBe(false);
    expect(await adapter.files.reveal("sales-2627.csv")).toBe(false);
  });

  it("sends binary data through as bytes", async () => {
    let seen: Blob | null = null;
    Object.defineProperty(URL, "createObjectURL", {
      configurable: true,
      value: (blob: Blob) => {
        seen = blob;
        return "blob:export/2";
      },
    });
    Object.defineProperty(URL, "revokeObjectURL", { configurable: true, value: () => {} });
    vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});

    const bytes = new Uint8Array([37, 80, 68, 70]);
    expect(await createBrowserAdapter().files.save({ filename: "bill.pdf", data: bytes })).toMatchObject({
      saved: true,
    });
    expect((seen as unknown as Blob).size).toBe(bytes.length);
  });
});

describe("the window the browser host does not own", () => {
  it("opens an external link in a new tab and has no menu to listen to", async () => {
    const opened: string[] = [];
    vi.spyOn(window, "open").mockImplementation((url?: string | URL, target?: string, features?: string) => {
      opened.push(`${url}|${target}|${features}`);
      return {} as Window;
    });

    const adapter = createBrowserAdapter();
    expect(await adapter.window.openExternal("https://wa.me/919900000000")).toBe(true);
    expect(opened).toEqual(["https://wa.me/919900000000|_blank|noopener,noreferrer"]);

    const seen: string[] = [];
    const unlisten = await adapter.window.onNavigate((target) => seen.push(target));
    unlisten();
    expect(seen).toEqual([]);
  });

  it("has nothing to relaunch", async () => {
    expect(await createBrowserAdapter().window.relaunch()).toBe(false);
  });
});
