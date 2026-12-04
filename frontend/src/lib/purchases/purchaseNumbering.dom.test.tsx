import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { purchaseService, type PurchaseDocumentRecord } from "./purchaseService";
import { counterSequenceService } from "../auth/counterSequenceService";
import { PurchaseEntryForm } from "../../components/purchases/PurchaseEntryForm";
import { sqliteStorage, getMockDatabase } from "../db/sqliteStorage";
import { resetMockHandlers } from "../ipc/ipcBridge";
import { syncQueueService } from "../sync/syncQueueService";
import { supplierLedgerService } from "./supplierLedgerService";

describe("Purchase invoice numbering & editing", () => {
  beforeEach(async () => {
    resetMockHandlers();
    sqliteStorage.registerMockIpcHandlers();
    getMockDatabase().reset();
    window.localStorage.clear();
    vi.spyOn(syncQueueService, "isOnline").mockReturnValue(false);
    vi.spyOn(supplierLedgerService, "getAllSuppliers").mockResolvedValue([
      { id: "sup_1", name: "Test Supplier", is_active: true } as any,
    ]);
  });

  it("advances active counter purchase_bill sequence after posting with previewed purchase_number", async () => {
    await counterSequenceService.primeFromManifest({
      counter_id: 2,
      counter_code: "C02",
      financial_year: "26",
      items: [
        {
          doc_type: "purchase_bill",
          prefix: "C02-PUR",
          suffix: "/26",
          serial_width: 5,
          pad_zeros: true,
          next_number: 1,
        },
      ],
    });
    await counterSequenceService.hydrate(2, "C02", "26");

    const first = await purchaseService.previewNextPurchaseNumber();
    expect(first).toBe("C02-PUR-00001/26");

    await purchaseService.recordInwardPurchaseBill({
      purchase_number: first,
      supplier_id: "sup_1",
      supplier_name: "Test Supplier",
      supplier_invoice_no: "V-101",
      purchase_date: "2026-12-04",
      lines: [
        {
          product_id: "p1",
          product_name: "Item 1",
          batch_no: "B1",
          expiry_date: "2030-12-31",
          pack_qty: 1,
          loose_qty: 0,
          units_per_pack: 1,
          purchase_rate: 50,
          selling_rate: 70,
          gst_percent: 0,
          mrp: 70,
        },
      ],
    });

    const second = await purchaseService.previewNextPurchaseNumber();
    expect(second).toBe("C02-PUR-00002/26");
  });

  it("allows editing Inward Entry No later and persists the updated purchase_number", async () => {
    const posted = await purchaseService.recordInwardPurchaseBill({
      purchase_number: "PUR-500",
      supplier_id: "sup_1",
      supplier_name: "Test Supplier",
      supplier_invoice_no: "V-500",
      purchase_date: "2026-12-04",
      lines: [
        {
          product_id: "p1",
          product_name: "Item 1",
          batch_no: "B1",
          expiry_date: "2030-12-31",
          pack_qty: 2,
          loose_qty: 0,
          units_per_pack: 1,
          purchase_rate: 50,
          selling_rate: 70,
          gst_percent: 0,
          mrp: 70,
        },
      ],
    });

    render(<PurchaseEntryForm onClose={() => {}} onSuccess={() => {}} editPurchaseId={posted.purchaseId} />);

    const entryInput = (await screen.findByLabelText("Inward Entry No")) as HTMLInputElement;
    await waitFor(() => {
      expect(entryInput.value).toBe("PUR-500");
    });

    fireEvent.change(entryInput, { target: { value: "PUR-500-REV" } });
    expect(entryInput.value).toBe("PUR-500-REV");

    // Trigger post summary & confirm update
    fireEvent.click(screen.getByRole("button", { name: /Post Purchase \(F12\)/i }));
    const confirmBtn = await screen.findByRole("button", { name: /Confirm & Post Purchase/i });
    fireEvent.click(confirmBtn);

    await waitFor(async () => {
      const updated = await sqliteStorage.findById<PurchaseDocumentRecord>("purchase_documents", posted.purchaseId);
      expect(updated?.purchase_number).toBe("PUR-500-REV");
    });
  });
});
