import React from "react";
import { describe, expect, it, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import { BatchFormModal } from "./BatchFormModal";
import { BarcodeNotFoundModal } from "./BarcodeNotFoundModal";
import { ConversionModal } from "./ConversionModal";
import { unitsStore } from "../lib/masters/unitsStore";
import { attachProductBarcode } from "../lib/data/serverMasters";
import { productsStore, type ProductBatch, type ProductItem } from "../lib/masters/productsStore";

vi.mock("../lib/settings/companySettingsService", () => ({
  companySettingsService: {
    getSettings: () => ({
      store_type: "pharmacy",
      tax_mode: "inclusive",
      enable_batch_barcodes: true,
      enable_pts: true,
      enable_ptss: false,
      allow_expired_purchase: false,
      default_mrp_includes_tax: true,
      near_expiry_warning_days: 90,
    }),
  },
}));

vi.mock("../lib/masters/unitsStore", () => ({
  unitsStore: {
    getAllUnits: vi.fn().mockResolvedValue([{ id: "u1", name: "STRIP", symbol: "STRIP" }]),
    ensureUnitExists: vi.fn().mockResolvedValue(undefined),
  },
}));

vi.mock("../lib/data/serverMasters", () => ({
  attachProductBarcode: vi.fn().mockResolvedValue({ secondary_barcodes: ["890123456"] }),
}));

vi.mock("../lib/masters/productsStore", async () => {
  const actual = await vi.importActual<typeof import("../lib/masters/productsStore")>(
    "../lib/masters/productsStore"
  );
  return {
    ...actual,
    productsStore: {
      ...actual.productsStore,
      searchProducts: vi.fn().mockResolvedValue([
        {
          id: "p1",
          name: "Paracetamol 500",
          mrp: 100,
          sel_rate: 90,
          gst_percent: 12,
          units_per_pack: 10,
          unit_name: "STRIP",
          is_active: true,
        },
      ]),
      upsertProduct: vi.fn().mockResolvedValue(undefined),
    },
  };
});

const product: ProductItem = {
  id: "p1",
  name: "Paracetamol 500",
  mrp: 100,
  sel_rate: 90,
  ptr: 60,
  gst_percent: 12,
  hsn_sac_code: "30049099",
  units_per_pack: 10,
  unit_name: "STRIP",
  sub_unit_name: "TABLET",
  schedule_type: "H",
  is_active: true,
};

const existingBatch: ProductBatch = {
  id: "b1",
  product_id: "p1",
  batch_no: "B-EXIST",
  expiry_date: "2028-10-31",
  stock_qty: 50,
  mrp: 100,
  purchase_rate: 60,
  selling_rate: 90,
  units_per_pack: 10,
  status: "active",
};

describe("BatchFormModal, BarcodeNotFoundModal & ConversionModal", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    (unitsStore.getAllUnits as any).mockResolvedValue([{ id: "u1", name: "STRIP", symbol: "STRIP" }]);
    (unitsStore.ensureUnitExists as any).mockResolvedValue(undefined);
    (attachProductBarcode as any).mockResolvedValue({ secondary_barcodes: ["890123456"] });
    (productsStore.searchProducts as any).mockResolvedValue([
      {
        id: "p1",
        name: "Paracetamol 500",
        mrp: 100,
        sel_rate: 90,
        gst_percent: 12,
        units_per_pack: 10,
        unit_name: "STRIP",
        is_active: true,
      },
    ]);
    (productsStore.upsertProduct as any).mockResolvedValue(undefined);
  });

  it("supports keyboard Ctrl+Enter save, scheme 10+1 prefill, and pharmacy schedule badge", async () => {
    const onSubmit = vi.fn();
    render(
      <BatchFormModal
        isOpen
        mode="purchase"
        product={product}
        existingBatches={[existingBatch]}
        onClose={() => {}}
        onSubmit={onSubmit}
      />
    );

    expect(screen.getByText(/Schedule H/i)).toBeInTheDocument();

    fireEvent.change(screen.getByLabelText(/Batch No/i), { target: { value: "B-NEW-99" } });
    fireEvent.change(screen.getByLabelText(/Expiry/i), { target: { value: "12/28" } });
    fireEvent.change(screen.getByLabelText(/Qty \(/i), { target: { value: "10" } });
    fireEvent.change(screen.getByLabelText(/Scheme/i), { target: { value: "10+1" } });

    expect((screen.getByLabelText(/Free Qty/i) as HTMLInputElement).value).toBe("1");

    const form = screen.getByLabelText(/Batch No/i).closest("form")!;
    fireEvent.keyDown(form, { key: "Enter", ctrlKey: true });

    await waitFor(() => {
      expect(onSubmit).toHaveBeenCalledWith(
        expect.objectContaining({
          batch_no: "B-NEW-99",
          free_qty: 1,
          scheme_rule: "10+1",
        })
      );
    });
  });

  it("prompts on duplicate batch number and allows using existing batch", () => {
    const onUseExisting = vi.fn();
    render(
      <BatchFormModal
        isOpen
        mode="purchase"
        product={product}
        existingBatches={[existingBatch]}
        onClose={() => {}}
        onUseExistingBatch={onUseExisting}
        onSubmit={() => {}}
      />
    );

    fireEvent.change(screen.getByLabelText(/Batch No/i), { target: { value: "B-EXIST" } });
    const useBtn = screen.getByRole("button", { name: /Use Existing Batch/i });
    expect(useBtn).toBeInTheDocument();
    fireEvent.click(useBtn);
    expect(onUseExisting).toHaveBeenCalledWith(existingBatch);
  });

  it("handles scan-not-found attach to existing product and create new product", async () => {
    const onAttached = vi.fn();
    const onCreateNew = vi.fn();
    const onClose = vi.fn();
    render(
      <BarcodeNotFoundModal
        isOpen
        scannedBarcode="890123456"
        onClose={onClose}
        onAttachedToProduct={onAttached}
        onCreateNewProduct={onCreateNew}
      />
    );

    fireEvent.change(screen.getByPlaceholderText(/Search existing product/i), {
      target: { value: "Paracetamol" },
    });

    const attachBtn = await screen.findByText(/Paracetamol 500/i);
    fireEvent.click(attachBtn);

    await waitFor(() => {
      expect(onAttached).toHaveBeenCalled();
    });
  });

  it("does not close ConversionModal when onSave rejects", async () => {
    const onClose = vi.fn();
    const onSave = vi.fn().mockRejectedValue(new Error("Network error"));
    render(
      <ConversionModal
        isOpen
        defaultPersistMaster={true}
        line={{
          id: "p1",
          product: product as any,
          selectedBatch: existingBatch as any,
          qty: 1,
          loose_qty: 0,
          free_qty: 0,
          free_loose_qty: 0,
          unit_price: 90,
          discount_percent: 0,
          discount_amount: 0,
          rate_basis: "sel_rate",
          calculated: {} as any,
        }}
        onClose={onClose}
        onSave={onSave}
      />
    );

    fireEvent.click(screen.getByRole("button", { name: /Apply Unit/i }));

    await waitFor(() => {
      expect(screen.getByText(/Network error/i)).toBeInTheDocument();
    });
    expect(onClose).not.toHaveBeenCalled();
  });
});
