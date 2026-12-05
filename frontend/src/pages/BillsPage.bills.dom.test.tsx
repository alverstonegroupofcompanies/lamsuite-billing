import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { configure, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { BillsPage } from "./BillsPage";
import { getMockDatabase, sqliteStorage } from "../lib/db/sqliteStorage";
import { memoryCache } from "../lib/data/memoryCache";
import { withMasters } from "../test/mastersFixture";
import { resetMockHandlers } from "../lib/ipc/ipcBridge";

/**
 * T3.3 — the bills register lists what the store holds.
 *
 * The page used to page through its own SQLite cache whenever the wire was down, and
 * pasted locally-held bills in front of the server's answer, so two counters could read
 * two different registers and a bill could sit on the screen that the store never took.
 * The list is one server call now; a store that will not answer is a failed load.
 */

Element.prototype.scrollIntoView = vi.fn();
configure({ asyncUtilTimeout: 5000 });

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

function billsPage(rows: unknown[], extra: Record<string, unknown> = {}) {
  return json({
    current_page: 1,
    data: rows,
    per_page: 50,
    last_page: 3,
    total: 128,
    total_store_invoices: 4210,
    ...extra,
  });
}

function serverBill(overrides: Record<string, unknown> = {}) {
  return {
    id: 8801,
    invoice_number: "INV/2627/08801",
    invoice_date: "2026-12-05T09:30:00.000000Z",
    customer_name: "QA Register Bill",
    customer_phone: "9876543210",
    subtotal: 540,
    discount_total: 0,
    tax_total: 0,
    round_off: 0,
    grand_total: 540,
    paid_amount: 540,
    payment_mode: "Cash",
    status: "issued",
    counter_code: "C01",
    ...overrides,
  };
}

function openBills() {
  render(
    <MemoryRouter initialEntries={["/bills"]}>
      <BillsPage />
    </MemoryRouter>
  );
}

describe("the bills register is the store's list", () => {
  beforeEach(async () => {
    resetMockHandlers();
    sqliteStorage.registerMockIpcHandlers();
    getMockDatabase().reset();
    await sqliteStorage.initDatabase();
    memoryCache.clear();
    localStorage.clear();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    memoryCache.clear();
  });

  it("shows the bills the store answers, with the store's own counts", async () => {
    const lists: string[] = [];
    const fetchFn = vi.fn(async (input: RequestInfo | URL) => {
      const path = String(input).replace(/^https?:\/\/[^/]+/, "");
      if (path.startsWith("/api/invoices")) {
        lists.push(path);
        return billsPage([serverBill()]);
      }
      return json({ success: true });
    });
    vi.stubGlobal("fetch", withMasters(fetchFn));

    openBills();

    expect(await screen.findByText("QA Register Bill")).toBeInTheDocument();
    expect(lists[0]).toContain("/api/invoices?");
    // The counts on the bar are the store's, not a count of rows this till kept.
    expect(await screen.findByText("128")).toBeInTheDocument();
    expect(screen.getByText(/4210 in store/)).toBeInTheDocument();
    expect(screen.queryByText(/Showing cached bills/)).toBeNull();
  });

  it("carries the filters the cashier set on the request the store answers", async () => {
    const lists: string[] = [];
    const fetchFn = vi.fn(async (input: RequestInfo | URL) => {
      const path = String(input).replace(/^https?:\/\/[^/]+/, "");
      if (path.startsWith("/api/invoices")) {
        lists.push(path);
        return billsPage([]);
      }
      return json({ success: true });
    });
    vi.stubGlobal("fetch", withMasters(fetchFn));

    openBills();
    await screen.findByText(/No invoices found/);

    const asked = new URL(lists[lists.length - 1], "http://localhost");
    // The register opens on the store's today, not on everything the device remembers.
    expect(asked.searchParams.get("per_page")).toBeTruthy();
    expect(asked.searchParams.has("store_id")).toBe(false);
  });

  it("reports a failed load instead of putting its own cache on screen", async () => {
    // A bill this machine kept for itself must never appear as a store bill.
    await sqliteStorage.insertRecord("invoices", "local_only_1", {
      id: "local_only_1",
      module_key: "invoice",
      invoice_number: "INV-LOCAL-ONLY",
      invoice_date: new Date().toISOString().slice(0, 10),
      customer_name: "Local Cache Customer",
      grand_total: 999,
      payment_mode: "Cash",
      status: "issued",
      sync_state: "pending",
      created_at: Date.now(),
    });

    const fetchFn = vi.fn(async (input: RequestInfo | URL) => {
      const path = String(input).replace(/^https?:\/\/[^/]+/, "");
      if (path.startsWith("/api/invoices")) throw new TypeError("fetch failed");
      return json({ success: true });
    });
    vi.stubGlobal("fetch", withMasters(fetchFn));

    openBills();

    expect(await screen.findByText(/could not read the register/i)).toBeInTheDocument();
    expect(screen.queryByText("Local Cache Customer")).toBeNull();
    expect(screen.queryByText("INV-LOCAL-ONLY")).toBeNull();
  });

  it("no longer offers to download the store's history onto the machine", () => {
    const source = readFileSync(join(process.cwd(), "src/pages/BillsPage.tsx"), "utf8");
    expect(source).not.toContain("sqliteStorage");
    expect(source).not.toContain("invoicePullService");
    expect(source).not.toContain("Sync History");
    expect(source).not.toContain("pendingSyncCount");
    // A register that named one of the developer's own stores could never be shipped.
    expect(source).not.toMatch(/activeStore\?\.id === "4"/);
  });
});
