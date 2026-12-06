import { writeResolver, SaveInProgressError } from "../data/writeResolver";
import { uncertainSavesStore } from "../data/uncertainSavesStore";
import { masterWriteKey } from "../data/serverMasters";
import { listStorePurchaseOrders } from "../data/serverPurchaseOrders";
import type { SaveOutcome, ServerDocument } from "../data/types";
import { parseBusinessRuleError, formatBusinessRuleError } from "../errors/businessRuleError";

export interface POLineItemInput {
  product_id: string;
  product_name: string;
  hsn_code?: string;
  ordered_qty: number;
  received_qty?: number;
  purchase_rate: number;
  gst_percent: number;
  total_amount?: number;
}

export interface PurchaseOrderRecord {
  id: string;
  po_number: string;
  module_key: "po" | "pr";
  supplier_id: string;
  supplier_name: string;
  po_date: string;
  expected_delivery_date?: string;
  items: POLineItemInput[];
  total_amount: number;
  status: "draft" | "pending" | "partially_received" | "completed" | "cancelled";
  notes?: string;
  created_at: number;
  updated_at: number;
  /** The server's own row id: what a receipt or a delete has to name. */
  server_id?: string;
}

/**
 * A Laravel validation answer says "The given data was invalid." and puts the sentence that names
 * the field in `errors`, so the operator is told which line or party the store objected to.
 */
function validationSentence(body: Record<string, unknown> | null): string | null {
  const errors = body?.errors;
  if (!errors || typeof errors !== "object") return null;

  for (const messages of Object.values(errors as Record<string, unknown>)) {
    const first = Array.isArray(messages)
      ? messages.find((message) => typeof message === "string" && message.trim() !== "")
      : typeof messages === "string" && messages.trim() !== ""
        ? messages
        : null;
    if (first) return String(first).trim();
  }

  return null;
}

export class PurchaseOrderService {
  /** ONL-001: the order is filed by the server, which numbers it and owns the row. */
  private async runOrderCommand(key: string, payload: Record<string, unknown>): Promise<ServerDocument> {
    let outcome: SaveOutcome;
    try {
      outcome = await writeResolver.run({ key, kind: "purchase_order.create", payload });
    } catch (error) {
      if (error instanceof SaveInProgressError) {
        throw new Error("This order is already being saved. Wait for the server's answer.");
      }
      throw error;
    }

    if (outcome.status === "saved") return outcome.document;

    if (outcome.status === "not_saved") {
      const rule = parseBusinessRuleError(outcome.body ?? null);
      throw new Error(
        rule ? formatBusinessRuleError(rule) : validationSentence(outcome.body ?? null) || outcome.reason || "The server refused the order."
      );
    }

    uncertainSavesStore.record({ key, kind: "purchase_order.create", payload }, outcome);
    throw new Error(
      "The server never confirmed this order. Do not raise it again — retry it from Failed saves."
    );
  }

  async createPO(input: {
    module_key?: "po" | "pr";
    supplier_id: string;
    supplier_name: string;
    po_date: string;
    expected_delivery_date?: string;
    items: POLineItemInput[];
    notes?: string;
  }): Promise<{ success: boolean; poId: string; poNumber: string }> {
    if (input.items.length === 0) throw new Error("PO must have at least one line item");

    const key = masterWriteKey("purchase_order");
    const document = await this.runOrderCommand(key, {
      external_id: key,
      module_key: input.module_key || "po",
      supplier_id: input.supplier_id,
      supplier_name: input.supplier_name,
      po_date: input.po_date,
      expected_delivery_date: input.expected_delivery_date || null,
      notes: input.notes || null,
      items: input.items.map((it) => ({
        product_id: it.product_id,
        product_name: it.product_name,
        hsn_code: it.hsn_code || null,
        ordered_qty: it.ordered_qty,
        purchase_rate: it.purchase_rate,
        gst_percent: it.gst_percent,
      })),
    });

    const record = this.mapServerOrder((document.raw ?? {}) as Record<string, any>, key);

    return { success: true, poId: record.id, poNumber: record.po_number };
  }

  /** The order row is the server's answer: its number, its totals, its received quantities. */
  private mapServerOrder(row: Record<string, any>, tillId?: string): PurchaseOrderRecord {
    const moduleKey = String(row.module_key ?? "") === "order" ? "pr" : "po";

    return {
      id: tillId ?? String(row.external_id ?? row.id ?? ""),
      server_id: row.id != null ? String(row.id) : undefined,
      po_number: String(row.po_number ?? row.invoice_number ?? ""),
      module_key: moduleKey,
      supplier_id: String(row.supplier_id ?? row.external_supplier_id ?? ""),
      supplier_name: String(row.supplier_name ?? ""),
      po_date: String(row.po_date ?? row.invoice_date ?? "").slice(0, 10),
      expected_delivery_date: row.expected_delivery_date
        ? String(row.expected_delivery_date).slice(0, 10)
        : undefined,
      items: (Array.isArray(row.items) ? row.items : []).map((it: any) => ({
        product_id: String(it.product_id ?? it.external_product_id ?? ""),
        product_name: String(it.product_name ?? ""),
        hsn_code: it.hsn_code ? String(it.hsn_code) : "",
        ordered_qty: Number(it.ordered_qty ?? it.qty ?? 0),
        received_qty: Number(it.received_qty ?? 0),
        purchase_rate: Number(it.purchase_rate ?? 0),
        gst_percent: Number(it.gst_percent ?? 0),
        total_amount: Number(it.total_amount ?? 0),
      })),
      total_amount: Number(row.total_amount ?? row.grand_total ?? 0),
      status: (row.status ?? (moduleKey === "pr" ? "draft" : "pending")) as PurchaseOrderRecord["status"],
      notes: row.notes ? String(row.notes) : undefined,
      created_at: row.created_at ? new Date(String(row.created_at)).getTime() || Date.now() : Date.now(),
      updated_at: row.updated_at ? new Date(String(row.updated_at)).getTime() || Date.now() : Date.now(),
    };
  }

  /**
   * The order book is the store's. A store that will not answer throws: an empty list here would
   * read as a store with no orders, and the cashier would raise one the store already has.
   */
  async getAllOrders(): Promise<PurchaseOrderRecord[]> {
    const rows = await listStorePurchaseOrders();

    return rows
      .map((row) => this.mapServerOrder(row))
      .filter((order) => order.po_number)
      .sort((a, b) => b.created_at - a.created_at);
  }
}

export const purchaseOrderService = new PurchaseOrderService();
