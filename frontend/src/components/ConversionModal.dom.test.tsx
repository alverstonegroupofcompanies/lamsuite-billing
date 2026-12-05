import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { ConversionModal } from "./ConversionModal";
import { PurchaseEntryForm } from "./purchases/PurchaseEntryForm";
import { productsStore } from "../lib/masters/productsStore";
import { unitsStore } from "../lib/masters/unitsStore";
import { sqliteStorage, getMockDatabase } from "../lib/db/sqliteStorage";
import { memoryCache } from "../lib/data/memoryCache";
import { withMasters } from "../test/mastersFixture";
import { resetMockHandlers } from "../lib/ipc/ipcBridge";

vi.mock("../lib/purchases/supplierLedgerService", async (importOriginal) => {
  const real = await importOriginal<typeof import("../lib/purchases/supplierLedgerService")>();
  return {
    ...real,
    supplierLedgerService: {
      ...real.supplierLedgerService,
      getAllSuppliers: async () => [{ id: "sup_qa", name: "QA Pharma", is_active: true }],
    },
  };
});

describe("ConversionModal & Purchase product master persistence", () => {
  beforeEach(() => {
    resetMockHandlers();
    sqliteStorage.registerMockIpcHandlers();
    getMockDatabase().reset();
    memoryCache.clear();
    window.localStorage.clear();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    memoryCache.clear();
  });

  it("checks 'Update Product Master permanently' by default in ConversionModal", async () => {
    vi.spyOn(unitsStore, "ensureUnitExists").mockResolvedValue({} as any);
    const onSave = vi.fn();
    render(
      <ConversionModal
        isOpen
        line={{
          id: "prod_1",
          product: {
            id: "prod_1",
            name: "Test Strip",
            units_per_pack: 10,
            unit_name: "strip",
            sub_unit_name: "tab",
          } as any,
          qty: 1,
          loose_qty: 0,
          unit_price: 100,
        } as any}
        onClose={() => {}}
        onSave={onSave}
      />,
    );

    const checkbox = screen.getByRole("checkbox", { name: /Update Product Master permanently/i }) as HTMLInputElement;
    expect(checkbox.checked).toBe(true);

    fireEvent.click(screen.getByRole("button", { name: /Apply Unit & Conversion/i }));
    await waitFor(() => {
      expect(onSave).toHaveBeenCalledWith("prod_1", 10, "strip", "tab", true);
    });
  });

  it("saves updated product unit conversion to master DB when edited from PurchaseEntryForm", async () => {
    // The catalogue is the server's now, so the row this bill sells is seeded where
    // the masters door reads it (`mastersFixture` answers that door from here).
    await sqliteStorage.insertRecord("products", "prod_pur_1", {
      id: "prod_pur_1",
      name: "Dolo 650",
      barcode: "890123",
      mrp: 35,
      sel_rate: 32,
      ptr: 25,
      gst_percent: 12,
      units_per_pack: 10,
      unit_name: "strip",
      sub_unit_name: "tab",
      current_stock: 0,
      is_active: true,
    });

    vi.spyOn(unitsStore, "ensureUnitExists").mockResolvedValue({} as any);
    // The master edit is a server write; the cache mirrors the server's row.
    const server = vi.fn(async () => ({ ok: true, status: 200, json: async () => ({ id: 501, name: "Dolo 650", units_per_pack: 12 }) }));
    vi.stubGlobal("fetch", withMasters(server));
    const upsertSpy = vi.spyOn(productsStore, "upsertProduct");

    render(
      <PurchaseEntryForm
        onClose={() => {}}
        onSuccess={() => {}}
        initialPoData={{
          po_id: "po_1",
          supplier_id: "sup_qa",
          supplier_name: "QA Pharma",
          lines: [
            {
              product_id: "prod_pur_1",
              product_name: "Dolo 650",
              hsn_code: "30049099",
              batch_no: "DL-1",
              expiry_date: "2030-12-31",
              pack_qty: 2,
              loose_qty: 0,
              units_per_pack: 10,
              purchase_rate: 25,
              selling_rate: 32,
              discount_type: "percent",
              discount_percent: 0,
              discount_amount: 0,
              gst_percent: 12,
              mrp: 35,
            },
          ],
        }}
      />,
    );

    // Open ConversionModal from the row's pack-size badge
    const convButton = await screen.findByTitle(/Click or press F4 to edit pack size/i);
    fireEvent.click(convButton);

    const checkbox = (await screen.findByRole("checkbox", {
      name: /Update Product Master permanently/i,
    })) as HTMLInputElement;
    expect(checkbox.checked).toBe(true);

    // Pick a preset (e.g., 1 Box = 12 Pcs)
    fireEvent.click(screen.getByRole("button", { name: /1 Box = 12 Pcs/i }));
    fireEvent.click(screen.getByRole("button", { name: /Apply Unit & Conversion/i }));

    await waitFor(() => {
      expect(upsertSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          id: "prod_pur_1",
          units_per_pack: 12,
          unit_name: "box",
          sub_unit_name: "pc",
        }),
      );
    });

    const saved = await productsStore.getProductById("prod_pur_1");
    expect(saved?.units_per_pack).toBe(12);
    expect(saved?.unit_name).toBe("box");
    expect(saved?.sub_unit_name).toBe("pc");
  });
});
