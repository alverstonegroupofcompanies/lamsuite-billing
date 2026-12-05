import { sqliteStorage } from "../db/sqliteStorage";
import { writeResolver, SaveInProgressError } from "../data/writeResolver";
import { uncertainSavesStore } from "../data/uncertainSavesStore";
import { masterWriteKey } from "../data/serverMasters";
import { connectionStore } from "../data/connectionStore";
import { onlineTransactionService } from "../sync/onlineTransactionService";
import { storeDeviceService } from "../auth/storeDeviceService";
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
      throw new Error(rule ? formatBusinessRuleError(rule) : outcome.reason || "The server refused the order.");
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
    await this.mirrorOrders([record]);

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

  private async mirrorOrders(records: PurchaseOrderRecord[]): Promise<void> {
    const ids = new Set(records.map((r) => r.id));
    const existingItems = await sqliteStorage.findAll<any>("purchase_order_items");
    for (const row of existingItems.filter((i) => ids.has(i.po_id))) {
      await sqliteStorage.deleteRecord("purchase_order_items", row.id);
    }

    for (const record of records) {
      const { items, ...head } = record;
      await sqliteStorage.insertRecord("purchase_orders", record.id, head as unknown as Record<string, unknown>);

      for (const it of items) {
        const itemId = `poi_${record.id}_${it.product_id}_${it.product_name}`;
        await sqliteStorage.insertRecord("purchase_order_items", itemId, {
          id: itemId,
          po_id: record.id,
          product_id: it.product_id,
          product_name: it.product_name,
          hsn_code: it.hsn_code || "",
          ordered_qty: it.ordered_qty,
          received_qty: it.received_qty || 0,
          purchase_rate: it.purchase_rate,
          gst_percent: it.gst_percent,
          total_amount: it.total_amount || 0,
        });
      }
    }
  }

  /**
   * The order book lives on the server. `null` means the server did not answer:
   * a register that cannot be read must not be shown as an empty one.
   */
  async getServerOrders(): Promise<PurchaseOrderRecord[] | null> {
    if (connectionStore.serverActionsBlocked()) return null;

    const baseUrl = onlineTransactionService.getEffectiveBaseUrl();
    const deviceHeaders = await storeDeviceService.getDeviceAuthHeaders();

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 15000);

    try {
      const res = await fetch(`${baseUrl}/api/purchase-orders`, {
        headers: { Accept: "application/json", ...deviceHeaders },
        signal: controller.signal,
        cache: "no-store",
      });
      if (!res.ok) return null;
      const json = await res.json();
      const rows = Array.isArray(json?.data) ? json.data : [];

      const orders = rows
        .map((row: any) => this.mapServerOrder(row))
        .filter((order: PurchaseOrderRecord) => order.po_number);

      await this.mirrorOrders(orders);
      return orders;
    } catch (_) {
      return null;
    } finally {
      clearTimeout(timer);
    }
  }

  private async mirroredOrders(): Promise<PurchaseOrderRecord[]> {
    const orders = await sqliteStorage.findAll<any>("purchase_orders");
    const allItems = await sqliteStorage.findAll<any>("purchase_order_items");

    return orders.map((po) => ({
      id: po.id,
      server_id: po.server_id,
      po_number: po.po_number,
      module_key: (po.module_key === "order" || String(po.po_number || "").startsWith("PR") ? "pr" : "po") as
        "po" | "pr",
      supplier_id: po.supplier_id,
      supplier_name: po.supplier_name,
      po_date: po.po_date,
      expected_delivery_date: po.expected_delivery_date,
      items: allItems.filter((i) => i.po_id === po.id),
      total_amount: po.total_amount || 0,
      status: po.status || "pending",
      notes: po.notes,
      created_at: po.created_at || Date.now(),
      updated_at: po.updated_at || Date.now(),
    }));
  }

  async getAllOrders(): Promise<PurchaseOrderRecord[]> {
    const fromServer = await this.getServerOrders();
    const mirrored = await this.mirroredOrders();
    if (fromServer === null) return mirrored.sort((a, b) => b.created_at - a.created_at);

    // A mirrored order the server's list does not carry is one the server never
    // took; it stays visible until the register itself says otherwise.
    const onServer = new Set(fromServer.map((o) => o.po_number));
    return [...fromServer, ...mirrored.filter((o) => !onServer.has(o.po_number))].sort(
      (a, b) => b.created_at - a.created_at
    );
  }
}

export const purchaseOrderService = new PurchaseOrderService();
