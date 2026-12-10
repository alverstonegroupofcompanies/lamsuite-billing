import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { PurchaseEntryForm } from "./PurchaseEntryForm";
import { purchaseService, type PurchaseLineItemInput } from "../../lib/purchases/purchaseService";
import { companySettingsService } from "../../lib/settings/companySettingsService";
import { productsStore, type ProductItem } from "../../lib/masters/productsStore";

/**
 * Typing into any Purchase Entry field keeps every character. A field selects its value when it
 * gets focus, and the next keys append. Fields used to re-select (or remount) on every keystroke,
 * so "123" came out as "3".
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

function setup() {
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

const orderedCols = () =>
  companySettingsService
    .getPurchaseColumns()
    .filter((c) => c.visible !== false)
    .sort((a, b) => (a.order || 0) - (b.order || 0));

const NUMBER_CELLS = ["expiry_date", "qty", "free_qty", "mrp", "ptr", "purchase_rate", "discount", "gst", "hsn", "selling_rate"];

async function editCommittedCell(container: HTMLElement, colId: string) {
  const row = await waitFor(() => {
    const r = container.querySelector("tbody tr[role='row']");
    expect(r).not.toBeNull();
    return r as HTMLTableRowElement;
  });
  const cell = row.querySelectorAll("td")[orderedCols().findIndex((c) => c.id === colId)];
  fireEvent.click(cell);
  fireEvent.doubleClick(cell);
}

describe("Purchase Entry typing", () => {
  it.each(orderedCols().map((c) => c.id).filter((id) => NUMBER_CELLS.includes(id)))(
    "a committed line's %s cell keeps every digit typed",
    async (colId) => {
      const user = userEvent.setup();
      const { container } = setup();
      await editCommittedCell(container, colId);
      await waitFor(() => expect(document.activeElement?.tagName).toBe("INPUT"));

      await user.keyboard("123");
      expect((document.activeElement as HTMLInputElement).value).toContain("123");
    }
  );

  it("a committed line's batch keeps every character, typed fast", async () => {
    const user = userEvent.setup();
    const { container } = setup();
    await editCommittedCell(container, "batch_no");
    const trigger = await waitFor(() => {
      const el = document.getElementById("purchase-batch-edit-0");
      expect(el).not.toBeNull();
      return el as HTMLElement;
    });
    await waitFor(() => expect(trigger.contains(document.activeElement) || document.activeElement === trigger).toBe(true));

    // Faster than the dropdown moves focus to its search box.
    await user.keyboard("AB12");
    await waitFor(() => expect((document.activeElement as HTMLInputElement).value).toBe("AB12"));
  });

  it("every entry-row field keeps every digit typed", async () => {
    const user = userEvent.setup();
    const { container } = setup();
    const product = (await waitFor(() => container.querySelector("tfoot input"))) as HTMLInputElement;
    product.focus();
    fireEvent.change(product, { target: { value: SYRUP.barcode } });
    fireEvent.keyDown(product, { key: "Enter" });
    await waitFor(() => expect(container.querySelectorAll("tfoot input").length).toBeGreaterThan(3));
    // Scanning moves focus to the batch picker on a timer; let that settle first.
    await new Promise((r) => setTimeout(r, 400));

    const failures: string[] = [];
    const count = container.querySelectorAll("tfoot input").length;
    for (let i = 1; i < count; i++) {
      const el = container.querySelectorAll("tfoot input")[i] as HTMLInputElement | undefined;
      if (!el || el.readOnly || el.disabled) continue;
      const label = el.getAttribute("placeholder") || el.getAttribute("title") || `#${i}`;
      el.focus();
      el.select();
      await user.keyboard("123");
      const live = document.activeElement as HTMLInputElement;
      if (live !== el || !live.value.includes("123")) failures.push(`${label}: "${live?.value}"`);
    }
    expect(failures).toEqual([]);
  });

  it("entry-row rates under one rupee keep their leading zero", async () => {
    const user = userEvent.setup();
    const { container } = setup();
    const product = (await waitFor(() => container.querySelector("tfoot input"))) as HTMLInputElement;
    product.focus();
    fireEvent.change(product, { target: { value: SYRUP.barcode } });
    fireEvent.keyDown(product, { key: "Enter" });
    await waitFor(() => expect(container.querySelector("tfoot input[placeholder='Rate']")).not.toBeNull());
    await new Promise((r) => setTimeout(r, 400));

    for (const placeholder of ["MRP", "Rate", "Sell"]) {
      const el = container.querySelector(`tfoot input[placeholder='${placeholder}']`) as HTMLInputElement;
      el.focus();
      el.select();
      await user.keyboard("0.85");
      expect(`${placeholder}=${el.value}`).toBe(`${placeholder}=0.85`);
    }
  });
});
