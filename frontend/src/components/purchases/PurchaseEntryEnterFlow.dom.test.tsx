import { afterEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { PurchaseEntryForm } from "./PurchaseEntryForm";
import { purchaseService, type PurchaseLineItemInput } from "../../lib/purchases/purchaseService";
import { companySettingsService, type ColumnSetting } from "../../lib/settings/companySettingsService";
import { productsStore, type ProductItem } from "../../lib/masters/productsStore";

/**
 * The entry row's Enter loop walks the fields the operator has switched on, in column order, and
 * Enter on the last one adds the line. A product picked into the row counts in the bill's totals
 * straight away.
 */

vi.mock("../../lib/purchases/supplierLedgerService", async (importOriginal) => {
  const real = await importOriginal<typeof import("../../lib/purchases/supplierLedgerService")>();
  return {
    ...real,
    supplierLedgerService: {
      ...real.supplierLedgerService,
      getAllSuppliers: async () => [{ id: "sup_qa", name: "QA Pharma", is_active: true }],
    },
  };
});

const LINE: PurchaseLineItemInput = {
  product_id: "prod_a",
  product_name: "Committed Tablet A",
  hsn_code: "30049090",
  batch_no: "TA-1",
  expiry_date: "2030-12-31",
  pack_qty: 10,
  loose_qty: 0,
  free_qty: 0,
  units_per_pack: 1,
  mrp: 150,
  purchase_rate: 100,
  selling_rate: 150,
  discount_type: "percent",
  discount_percent: 0,
  discount_amount: 0,
  gst_percent: 12,
} as PurchaseLineItemInput;

const SYRUP = {
  id: "prod_cs",
  name: "QA Cough Syrup",
  barcode: "8909000000099",
  hsn_sac_code: "30049011",
  mrp: 120,
  sel_rate: 115,
  ptr: 60,
  gst_percent: 12,
  units_per_pack: 1,
  current_stock: 40,
  is_active: true,
} as ProductItem;

// Batch, expiry, free qty and discount switched off; HSN switched on.
const HIDDEN = new Set(["batch_no", "expiry_date", "free_qty", "discount", "brand_mfr"]);
const SHOWN = new Set(["hsn"]);

function setup(hidden: Set<string> = HIDDEN) {
  const real = companySettingsService.getPurchaseColumns();
  const columns: ColumnSetting[] = real.map((c) => ({
    ...c,
    visible: hidden.has(c.id) ? false : SHOWN.has(c.id) ? true : c.visible,
  }));
  vi.spyOn(companySettingsService, "getPurchaseColumns").mockReturnValue(columns);
  const settings = companySettingsService.getSettings();
  vi.spyOn(companySettingsService, "getSettings").mockReturnValue({ ...settings, batch_required: false });
  vi.spyOn(purchaseService, "getLastPurchaseForItem").mockResolvedValue(null as never);
  vi.spyOn(productsStore, "findProductByBarcode").mockImplementation(async (q: string) => (q === SYRUP.barcode ? SYRUP : null));
  vi.spyOn(productsStore, "searchProducts").mockResolvedValue([SYRUP]);
  vi.spyOn(productsStore, "getAllProducts").mockResolvedValue([SYRUP]);
  return render(
    <PurchaseEntryForm
      onClose={vi.fn()}
      onSuccess={vi.fn()}
      initialPoData={{ po_id: "", supplier_id: "sup_qa", supplier_name: "QA Pharma", lines: [LINE] }}
    />
  );
}

const label = (el: Element | null) =>
  el?.getAttribute("placeholder") || el?.getAttribute("id") || el?.getAttribute("title") || el?.tagName || "none";

async function pickSyrup(container: HTMLElement) {
  const product = (await waitFor(() => container.querySelector("tfoot input"))) as HTMLInputElement;
  product.focus();
  fireEvent.change(product, { target: { value: SYRUP.barcode } });
  fireEvent.keyDown(product, { key: "Enter" });
  await waitFor(() => expect(container.querySelector("tfoot input[placeholder='Sell']")).not.toBeNull());
}

afterEach(() => vi.restoreAllMocks());

describe("Purchase entry row Enter loop", () => {
  it("walks only the switched-on fields, in order, and Enter on the last adds the line", async () => {
    const { container } = setup();
    await pickSyrup(container);

    // The row puts the cursor on its first field by itself.
    await waitFor(() => expect(container.querySelector("tfoot")!.contains(document.activeElement)).toBe(true));

    const visited: string[] = [];
    for (let i = 0; i < 20; i++) {
      const at = document.activeElement;
      if (!container.querySelector("tfoot")!.contains(at)) break;
      if (at === container.querySelector("tfoot input[placeholder*='product name']")) break;
      visited.push(label(at));
      fireEvent.keyDown(at as Element, { key: "Enter" });
      await waitFor(() => expect(document.activeElement).not.toBe(at));
    }

    // Stops on Rate, GST, HSN and Sell; never on a hidden column.
    for (const shown of ["Rate", "HSN 4/6/8", "Sell"]) expect(visited).toContain(shown);
    expect(visited.some((v) => v.startsWith("purchase-batch"))).toBe(false);
    expect(visited).not.toContain("MM/YY");
    expect(visited.some((v) => v.startsWith("purchase-free-qty"))).toBe(false);
    expect(visited.indexOf("Rate")).toBeLessThan(visited.indexOf("Sell"));
    expect(visited[visited.length - 1]).toBe("Sell");

    // Enter on Sell added the line: two rows on the bill, an empty entry row ready for the next scan.
    await waitFor(() => expect(container.querySelectorAll("tbody tr[role='row']").length).toBe(2));
    expect(container.querySelector("tfoot input[placeholder='Sell']")).toBeNull();
  });

  it("starts at the first column after a pick, and Batch does not take the cursor out of turn", async () => {
    const { container } = setup(new Set());
    await pickSyrup(container);
    // Past the batch box's own focus timer and the row's.
    await new Promise((resolve) => setTimeout(resolve, 150));
    expect(document.activeElement?.id).toBe("purchase-unit-1");
    fireEvent.keyDown(document.activeElement as Element, { key: "Enter" });
    await waitFor(() => expect(document.activeElement?.id).toBe("purchase-batch-1"));
  });

  it("counts the picked product in the totals before Enter adds it", async () => {
    const { container } = setup();
    // 10 × ₹100 at 12% = ₹1,120.00 on the bill.
    await waitFor(() => expect(screen.getAllByText("₹1,120.00").length).toBeGreaterThan(0));

    await pickSyrup(container);

    // ₹60 + 12% in the entry row joins the payable at once: taxable ₹1,060, tax ₹127.20, rounded ₹1,187.
    await waitFor(() => expect(screen.getAllByText("₹1,060.00").length).toBeGreaterThan(0));
    expect(screen.getAllByText("₹127.20").length).toBeGreaterThan(0);
    expect(screen.getAllByText("₹1,187.00").length).toBeGreaterThan(0);
    expect(container.querySelectorAll("tbody tr[role='row']").length).toBe(1);
  });
});
