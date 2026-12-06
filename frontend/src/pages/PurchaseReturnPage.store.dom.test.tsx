import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { PurchaseReturnPage } from "./PurchaseReturnPage";
import { getMockDatabase, sqliteStorage } from "../lib/db/sqliteStorage";
import { purchaseLine, purchaseRow, purchaseServer } from "../test/purchaseServer";
import { withMasters } from "../test/mastersFixture";

/**
 * T3.4 / ONL-001 — the debit note register on this screen is the store's book.
 *
 * The list used to put this machine's own `purchase_returns` rows in front of the store's, so a note
 * posted at the other counter arrived late or not at all, a note opened from the device's copy of its
 * lines, and a store nobody could reach still looked like a register with notes in it. Both the register
 * and the bill picker are keyed here against the store's doors.
 */

const PARTIES = [{ id: 4, external_id: "sup_apollo_pr", name: "Apollo Pharma Distributors Pvt Ltd" }];
const PRODUCTS = [{ id: 12, external_id: "prod_amx_pr", name: "Amoxicillin 500mg Capsule", gst_percent: 12 }];

function inwardBill() {
  return purchaseRow({
    id: 601,
    external_id: "pb_bill_1",
    supplier_id: 4,
    supplier_name: "Apollo Pharma Distributors Pvt Ltd",
    supplier_gstin: "32AAACA1234B1Z2",
    supplier_invoice_no: "AP-9988",
    invoice_number: "AP-9988",
    document_number: "PUR/2026-27/0001",
    invoice_date: "2026-11-15",
    subtotal: 1200,
    tax_total: 144,
    grand_total: 1344,
    status: "received",
    items: [
      purchaseLine({
        product_id: 12,
        product_name: "Amoxicillin 500mg Capsule",
        batch_no: "AMX501",
        expiry_date: "2027-12",
        pack_qty: 20,
        loose_qty: 0,
        units_per_pack: 1,
        purchase_rate: 60,
        gst_percent: 12,
      }),
    ],
  });
}

/** A note another counter posted: the store drew its number, so this machine has never seen the row. */
function postedNote() {
  return purchaseRow({
    id: 77,
    external_id: null,
    module_key: "purchase_return",
    supplier_id: 4,
    supplier_name: "Apollo Pharma Distributors Pvt Ltd",
    supplier_invoice_no: "AP-9988",
    invoice_number: "DN/2026-27/0007",
    document_number: "DN/2026-27/0007",
    invoice_date: "2026-11-19",
    subtotal: 500,
    tax_total: 60,
    grand_total: 560,
    status: "completed",
    items: [
      purchaseLine({
        id: 301,
        product_id: 12,
        product_name: "Amoxicillin 500mg Capsule",
        batch_no: "AMX501",
        expiry_date: "2027-12",
        pack_qty: 5,
        loose_qty: 0,
        units_per_pack: 1,
        purchase_rate: 100,
        gst_percent: 12,
        taxable_amount: 500,
      }),
    ],
  });
}

function stubStore(options: Parameters<typeof purchaseServer>[0] = {}) {
  const store = purchaseServer({
    parties: PARTIES,
    products: PRODUCTS,
    series: "PUR/2026-27/",
    dnSeries: "DN/2026-27/",
    purchases: [inwardBill(), postedNote()],
    otherwise: withMasters(
      vi.fn(async () => ({ ok: true, status: 200, json: async () => ({}) }) as unknown as typeof fetch)
    ),
    ...options,
  });
  store.install();

  return store;
}

function renderPage() {
  return render(
    <MemoryRouter initialEntries={["/returns/purchase"]}>
      <PurchaseReturnPage />
    </MemoryRouter>
  );
}

describe("PurchaseReturnPage reads the store's note book", () => {
  beforeEach(async () => {
    getMockDatabase().reset();
    await sqliteStorage.initDatabase();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("lists a note this till never posted, with the store's number and money", async () => {
    const store = stubStore();

    renderPage();

    await waitFor(() => expect(screen.getByText("DN/2026-27/0007")).toBeInTheDocument());
    expect(screen.getByText("Apollo Pharma Distributors Pvt Ltd")).toBeInTheDocument();
    expect(screen.getByText("AP-9988")).toBeInTheDocument();
    expect(screen.getByText("2026-11-19")).toBeInTheDocument();

    // The register and the picker are two reads of one store door; the machine's own table is untouched.
    const asked = store.sent("GET", "/api/purchases");
    expect(asked.map((call) => call.query.module).sort()).toEqual(["purchase_returns", "purchases"]);
    expect(asked.every((call) => call.query.store_id === undefined)).toBe(true);
    expect(await sqliteStorage.findAll("purchase_returns")).toHaveLength(0);
  });

  it("says the store could not be read instead of showing an empty register", async () => {
    stubStore({ refuse: [{ method: "GET", path: "/api/purchases", status: 503 }] });

    renderPage();

    await waitFor(() =>
      expect(screen.getByText(/Could not read the debit note register from the store/i)).toBeInTheDocument()
    );
    expect(screen.getByText(/so this register is empty/i)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Retry/i })).toBeInTheDocument();
    expect(screen.queryByText("No purchase returns yet")).not.toBeInTheDocument();
  });

  it("offers the store's inward bill to return against", async () => {
    const store = stubStore();

    renderPage();
    await waitFor(() => expect(screen.getByText("DN/2026-27/0007")).toBeInTheDocument());

    fireEvent.click(screen.getByRole("button", { name: /New Purchase Return/i }));
    const search = await screen.findByPlaceholderText(/PB-123456/);
    const callsBefore = store.calls.length;

    fireEvent.change(search, { target: { value: "AP-9988" } });

    // The picker was filled from the store's inward book on mount, so a supplier invoice typed here
    // resolves against that list without a second ask.
    await waitFor(() => expect(screen.getByText("PUR/2026-27/0001")).toBeInTheDocument());
    expect(store.calls).toHaveLength(callsBefore);
  });
});
