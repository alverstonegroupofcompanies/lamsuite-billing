import { sqliteStorage } from "../db/sqliteStorage";
import { productsStore, type ProductBatch, type ProductItem } from "../masters/productsStore";
import { round2 } from "../billing/billingCalculations";
import { postStockAdjustment } from "./stockAdjustmentService";
import { interStoreTransferService } from "./interStoreTransferService";

export interface StockAdjustmentInput {
  product_id: string;
  batch_id: string;
  adjustment_qty: number; // positive for addition, negative for write-off
  reason: "Damaged" | "Expired" | "Breakage" | "Theft" | "Found Stock" | "Other";
  notes?: string;
}

export interface PhysicalReconciliationLine {
  product_id: string;
  batch_id: string;
  counted_qty: number;
}

export interface InterStoreTransferInput {
  transfer_no: string;
  source_store_id: string;
  destination_store_id: string;
  product_id: string;
  batch_id: string;
  transfer_qty: number;
}

export class InventoryService {
  /** ONL-001: the adjustment door files it; the id is the server's document. */
  async recordStockAdjustment(input: StockAdjustmentInput): Promise<{ success: boolean; adjustmentId: string }> {
    const batch = await sqliteStorage.findById<ProductBatch>("product_batches", input.batch_id);
    if (!batch) throw new Error("Batch not found for stock adjustment");

    const result = await postStockAdjustment({
      mode: "adjustment",
      lines: [
        {
          product_id: input.product_id,
          batch_id: input.batch_id,
          adjustment_qty: input.adjustment_qty,
          reason: input.reason,
          notes: input.notes,
        },
      ],
    });

    return { success: true, adjustmentId: result.document_id };
  }

  async recordPhysicalReconciliation(
    lines: PhysicalReconciliationLine[],
    auditReference = "PHY_AUDIT"
  ): Promise<{ success: boolean; adjustmentsPosted: number }> {
    const authored: Array<{ product_id: string; batch_id: string; counted_qty: number; reason: string }> = [];
    for (const line of lines) {
      const batch = await sqliteStorage.findById<ProductBatch>("product_batches", line.batch_id);
      if (!batch) continue;
      if (Number(line.counted_qty) === Number(batch.stock_qty)) continue;
      authored.push({
        product_id: line.product_id,
        batch_id: line.batch_id,
        counted_qty: line.counted_qty,
        reason: "Physical Count",
      });
    }

    if (authored.length === 0) {
      return { success: true, adjustmentsPosted: 0 };
    }

    const result = await postStockAdjustment({
      mode: "physical_count",
      notes: auditReference,
      lines: authored,
    });

    return { success: true, adjustmentsPosted: result.lines_posted };
  }

  async dispatchInterStoreTransfer(transfer: InterStoreTransferInput): Promise<{ success: boolean; transferId: string }> {
    const batch = await sqliteStorage.findById<ProductBatch>("product_batches", transfer.batch_id);
    if (!batch) throw new Error("Batch not found for store transfer");

    const product = await productsStore.getProductById(transfer.product_id);
    const upp = Math.max(1, product?.units_per_pack || 1);
    const packs = Math.floor(transfer.transfer_qty / upp);
    const loose = round2(transfer.transfer_qty - packs * upp);

    const draft = await interStoreTransferService.createDraft({
      source_store_id: transfer.source_store_id,
      destination_store_id: transfer.destination_store_id,
      lines: [
        {
          product_id: transfer.product_id,
          batch_id: transfer.batch_id,
          transfer_packs: packs,
          transfer_loose: loose,
        },
      ],
    });

    const dispatched = await interStoreTransferService.dispatchTransfer(draft.id);
    return { success: true, transferId: dispatched.server_id ?? dispatched.id };
  }

  async getBatchesNearExpiry(thresholdDays = 60, referenceDate = new Date()): Promise<ProductBatch[]> {
    const all = await sqliteStorage.findAll<ProductBatch>("product_batches");
    const cutoffDate = new Date(referenceDate.getTime() + thresholdDays * 24 * 60 * 60 * 1000)
      .toISOString()
      .slice(0, 10);

    return all
      .filter((b) => b.stock_qty > 0 && b.expiry_date <= cutoffDate)
      .sort((a, b) => a.expiry_date.localeCompare(b.expiry_date));
  }

  async getLowStockProducts(): Promise<ProductItem[]> {
    const all = await productsStore.getAllProducts();
    return all.filter((p) => {
      const isActive =
        p.is_active !== false &&
        (p.is_active as any) !== 0 &&
        (p.is_active as any) !== "0" &&
        (p.is_active as any) !== "false";
      return isActive && (p.reorder_level || 0) > 0 && (p.current_stock || 0) <= (p.reorder_level || 0);
    });
  }

  async getNegativeStockBatches(): Promise<ProductBatch[]> {
    const all = await sqliteStorage.findAll<ProductBatch>("product_batches");
    return all.filter((b) => (b.stock_qty || 0) < 0);
  }
}

export const inventoryService = new InventoryService();
