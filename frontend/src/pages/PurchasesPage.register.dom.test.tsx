import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { PurchasesPage } from "./PurchasesPage";
import { sqliteStorage } from "../lib/db/sqliteStorage";
import { supplierLedgerService } from "../lib/purchases/supplierLedgerService";
import { purchaseOrderService } from "../lib/purchases/purchaseOrderService";
import { purchaseServer } from "../test/purchaseServer";
import { withMasters } from "../test/mastersFixture";

/**
 * T3.4 / ONL-001 — the inward register on this screen is the store's book.
 *
 * The list used to show the bills typed on this machine first, so a bill entered at the other
 * counter appeared late or not at all, and a store nobody could reach still looked like a register
 * with bills in it. Both cases are keyed here against the store's own doors.
 */

const PARTIES = [{ id: 4, external_id: "sup_devi", name: "Devi Pharma" }];

function renderPage() {
  return render(
    <MemoryRouter initialEntries={["/purchases"]}>
      <PurchasesPage />
    </MemoryRouter>
  );
}

describe("Purchases list reads the store's inward register", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    vi.spyOn(sqliteStorage, "findAll").mockResolvedValue([]);
    vi.spyOn(supplierLedgerService, "getAllSuppliers").mockResolvedValue([]);
    vi.spyOn(supplierLedgerService, "getSupplierAgeingAnalysis").mockResolvedValue([]);
    vi.spyOn(supplierLedgerService, "getSupplierStatement").mockResolvedValue(null as never);
    vi.spyOn(purchaseOrderService, "getAllOrders").mockResolvedValue([]);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("shows a bill another counter filed", async () => {
    const store = purchaseServer({
      parties: PARTIES,
      products: [],
      purchases: [
        {
          external_id: "pb_here",
          supplier_id: 4,
          supplier_name: "Devi Pharma",
          supplier_invoice_no: "DP-900",
          document_number: "ADH-PB26-27-0007",
          invoice_date: "2026-11-22",
          grand_total: 700,
        },
        {
          external_id: "pb_elsewhere",
          supplier_id: 4,
          supplier_name: "Devi Pharma",
          supplier_invoice_no: "DP-901",
          document_number: "ADH-PB26-27-0008",
          invoice_date: "2026-11-23",
          grand_total: 7301,
        },
      ],
      otherwise: withMasters(
        vi.fn(async () => ({ ok: true, status: 200, json: async () => ({}) }) as unknown as typeof fetch)
      ),
    });
    store.install();

    renderPage();

    await waitFor(() => expect(screen.getByText("ADH-PB26-27-0008")).toBeInTheDocument());
    expect(screen.getByText("ADH-PB26-27-0007")).toBeInTheDocument();
    expect(screen.getByText("DP-901")).toBeInTheDocument();

    // The list is the store's register, asked as this counter; the machine's own copy is not consulted.
    expect(store.calls[0]).toMatchObject({ method: "GET", path: "/api/purchases" });
    expect(store.calls[0].query.store_id).toBeUndefined();
  });

  it("says the store could not be read instead of showing an empty register", async () => {
    const store = purchaseServer({
      parties: PARTIES,
      products: [],
      refuse: [{ method: "GET", path: "/api/purchases", status: 503 }],
      otherwise: withMasters(
        vi.fn(async () => ({ ok: true, status: 200, json: async () => ({}) }) as unknown as typeof fetch)
      ),
    });
    store.install();

    renderPage();

    await waitFor(() =>
      expect(screen.getByText(/Could not read the inward register from the store/i)).toBeInTheDocument()
    );
    expect(screen.getByText(/so this register is empty/i)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Retry/i })).toBeInTheDocument();
    expect(screen.queryByText("No purchase bills match the selected filters")).not.toBeNull();
  });

  it("says the order book could not be read instead of showing this machine's copy", async () => {
    vi.mocked(purchaseOrderService.getAllOrders).mockRejectedValue(
      new Error("The store could not be reached.")
    );
    const store = purchaseServer({
      parties: PARTIES,
      products: [],
      purchases: [],
      otherwise: withMasters(
        vi.fn(async () => ({ ok: true, status: 200, json: async () => ({}) }) as unknown as typeof fetch)
      ),
    });
    store.install();

    renderPage();
    fireEvent.click(await screen.findByRole("button", { name: /Purchase Orders & Requests/i }));

    await waitFor(() =>
      expect(screen.getByText(/Could not read the order book from the store/i)).toBeInTheDocument()
    );
    expect(screen.getByText(/so this book is empty/i)).toBeInTheDocument();
    expect(screen.queryByText("No purchase orders created yet")).not.toBeInTheDocument();
    // The book is read once, from the store, and a failed read is not quietly replaced with a mirror.
    expect(purchaseOrderService.getAllOrders).toHaveBeenCalledTimes(1);
  });
});
