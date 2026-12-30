import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { PurchaseEntryForm } from "./PurchaseEntryForm";
import { purchaseService } from "../../lib/purchases/purchaseService";
import { companySettingsService } from "../../lib/settings/companySettingsService";
import { productsStore } from "../../lib/masters/productsStore";
import type { InterStorePurchasePayload } from "../../lib/sales/interStoreInboxService";

/**
 * IST-009/010/013: a converted invoice opens the normal purchase entry prefilled from the
 * server's payload, says whether it matches the sales invoice to the paisa, and refuses to
 * post a difference without a reason. An invoice that already became a purchase opens that
 * purchase instead.
 */

const payloadRef: { current: InterStorePurchasePayload } = { current: null as never };

vi.mock("../../lib/sales/interStoreInboxService", async (importOriginal) => {
  const real = await importOriginal<typeof import("../../lib/sales/interStoreInboxService")>();
  return {
    ...real,
    getPurchasePayload: async () => payloadRef.current,
    refreshPendingIncomingCount: async () => 0,
  };
});

vi.mock("../../lib/purchases/supplierLedgerService", async (importOriginal) => {
  const real = await importOriginal<typeof import("../../lib/purchases/supplierLedgerService")>();
  return {
    ...real,
    supplierLedgerService: {
      ...real.supplierLedgerService,
      getAllSuppliers: async () => [{ id: "12", name: "Seller Store", gstin: "32AAACS1111A1Z5", is_active: true }],
    },
  };
});

function payload(overrides: Partial<InterStorePurchasePayload> = {}): InterStorePurchasePayload {
  return {
    document_id: 9,
    status: "accepted",
    target_purchase_id: null,
    buyer_purchase_number: null,
    supplier: { id: 12, name: "Seller Store", gstin: "32AAACS1111A1Z5", state_code: "32" },
    supplier_gstin: "32AAACS1111A1Z5",
    invoice_number: "INV-SELLER-77",
    invoice_date: "2026-12-12",
    payment_type: "credit",
    place_of_supply: "32",
    lines: [
      {
        product_id: "501",
        product_name: "Converted Paracetamol",
        hsn_code: "30049099",
        batch_no: "IDP-B1",
        expiry_date: "2029-06-30",
        mfg_date: "2026-01-15",
        pack_qty: 10,
        loose_qty: 0,
        free_qty: 0,
        free_loose_qty: 0,
        units_per_pack: 1,
        purchase_rate: 100,
        mrp: 150,
        selling_rate: 150,
        gst_percent: 12,
        discount_type: "percent",
        discount_percent: 0,
        discount_amount: 0,
      },
    ],
    unmapped_lines: [],
    charges: [],
    missing_charge_heads: [],
    seller_totals: { subtotal: 1000, tax_total: 120, grand_total: 1120 },
    buyer_preview: { subtotal: 1000, tax_total: 120, cgst_total: 60, sgst_total: 60, igst_total: 0, round_off: 0, grand_total: 1120, is_interstate: false },
    mismatch_paise: 0,
    mismatch_tolerance_paise: 0,
    mismatch_reason_required: false,
    ...overrides,
  };
}

beforeEach(() => {
  const settings = companySettingsService.getSettings();
  vi.spyOn(companySettingsService, "getSettings").mockReturnValue({ ...settings, batch_required: false });
  vi.spyOn(purchaseService, "getLastPurchaseForItem").mockResolvedValue(null as never);
  vi.spyOn(productsStore, "getAllProducts").mockResolvedValue([]);
  vi.spyOn(productsStore, "searchProducts").mockResolvedValue([]);
});
afterEach(() => vi.restoreAllMocks());

const open = (onAlready = vi.fn()) =>
  render(
    <PurchaseEntryForm onClose={vi.fn()} onSuccess={vi.fn()} interStoreDocumentId={9} onInterStoreAlreadyPosted={onAlready} />
  );

describe("Purchase entry from an inter-store invoice", () => {
  it("prefills the bill and says it matches the sales invoice", async () => {
    payloadRef.current = payload();
    const { container } = open();

    await waitFor(() => expect(screen.getByText(/Matches the sales invoice/)).toBeTruthy());
    expect(screen.getByText(/From invoice INV-SELLER-77/)).toBeTruthy();
    expect(container.querySelectorAll("tbody tr[role='row']").length).toBe(1);
    expect(screen.getAllByText("Converted Paracetamol").length).toBeGreaterThan(0);
    const billNo = Array.from(container.querySelectorAll("input")).find((i) => (i as HTMLInputElement).value === "INV-SELLER-77");
    expect(billNo).toBeTruthy();
    // No reason box when nothing differs.
    expect(screen.queryByLabelText(/Reason for the difference/)).toBeNull();
  });

  it("shows the exact difference and holds the post until a reason is typed", async () => {
    payloadRef.current = payload({ seller_totals: { subtotal: 1000, tax_total: 120, grand_total: 1119.5 } });
    open();

    await waitFor(() => expect(screen.getByText(/₹0.50 more than the sales invoice/)).toBeTruthy());
    fireEvent.click(screen.getByRole("button", { name: "My sell rate" }));
    const reason = screen.getByLabelText(/Reason for the difference/) as HTMLInputElement;

    // F12 without a reason: refused, cursor lands on the reason box.
    // The supplier is seated once its balance strip appears.
    await waitFor(() => expect(screen.getAllByText("Bal:").length).toBeGreaterThan(0));
    fireEvent.keyDown(window, { key: "F12" });
    await waitFor(() => expect(screen.getByText(/Enter the reason for the difference/)).toBeTruthy());
    expect(document.activeElement).toBe(reason);
  });

  it("asks which sell rate to use and puts the choice on the lines", async () => {
    const base = payload();
    payloadRef.current = payload({ lines: [{ ...base.lines[0], mrp: 150, selling_rate: 131 }] });
    const { container } = open();
    const row = () => container.querySelector("tbody tr[role='row']")!.textContent ?? "";

    await waitFor(() => expect(screen.getByText("Which sell rate for these items?")).toBeTruthy());
    expect(row()).toContain("131.00");

    fireEvent.click(screen.getByRole("button", { name: "MRP" }));
    await waitFor(() => expect(screen.queryByText("Which sell rate for these items?")).toBeNull());
    expect(row()).not.toContain("131.00");

    // Changing the mind brings the store's own rate back.
    fireEvent.click(screen.getByRole("button", { name: /Sell rate: MRP/ }));
    fireEvent.click(screen.getByRole("button", { name: "My sell rate" }));
    await waitFor(() => expect(row()).toContain("131.00"));
  });

  it("will not post a manual-rate bill while a line has no sell rate", async () => {
    payloadRef.current = payload();
    open();

    fireEvent.click(await screen.findByRole("button", { name: "Enter manually" }));
    await waitFor(() => expect(screen.getAllByText("Bal:").length).toBeGreaterThan(0));
    fireEvent.keyDown(window, { key: "F12" });
    await waitFor(() => expect(screen.getByText(/Enter the sell rate for Converted Paracetamol/)).toBeTruthy());
  });

  it("opens the purchase it already became instead of a second one", async () => {
    payloadRef.current = payload({ status: "posted", target_purchase_id: 77, buyer_purchase_number: "PB/0001" });
    const onAlready = vi.fn();
    open(onAlready);

    await waitFor(() => expect(onAlready).toHaveBeenCalledWith(77));
    expect(screen.queryByText(/Matches the sales invoice/)).toBeNull();
  });
});
