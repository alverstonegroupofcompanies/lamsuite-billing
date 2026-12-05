import { sqliteStorage } from "../db/sqliteStorage";
import { writeResolver, SaveInProgressError } from "../data/writeResolver";
import { uncertainSavesStore } from "../data/uncertainSavesStore";
import { parseBusinessRuleError, formatBusinessRuleError } from "../errors/businessRuleError";
import type { SaveOutcome, ServerDocument } from "../data/types";
import { masterWriteKey } from "../data/serverMasters";
import { storeToday } from "../dateTimeUtils";
import type { InvoiceRecord, InvoiceItemRecord } from "../reports/reportEngine";

export interface QuotationLineInput {
  product_id: string;
  product_name: string;
  batch_id: string;
  batch_no?: string;
  expiry_date?: string;
  hsn_code?: string;
  qty: number;
  loose_qty?: number;
  units_per_pack?: number;
  unit_price: number;
  discount_percent?: number;
  discount_amount?: number;
  gst_percent: number;
}

export interface QuotationOptions {
  customer_id?: string;
  customer_name?: string;
  customer_phone?: string;
  customer_gstin?: string;
  place_of_supply?: string;
  store_id?: string;
}

export class PosSalesReturnService {
  /**
   * ONL-001 / T2.5: the counter files the quotation on the server, which draws
   * its number, and the till caches the row it gets back. Nothing is previewed
   * or queued locally.
   */
  async createQuotation(
    _quotationNumber: string | undefined,
    customerName: string = "Walk-in Customer",
    lines: QuotationLineInput[] = [],
    _defaultTaxMode: string = "exclusive",
    options: QuotationOptions = {}
  ): Promise<{ success: boolean; quotationId: string; quotationNumber: string }> {
    if (lines.length === 0) {
      throw new Error("Cannot save a quotation without line items.");
    }

    const key = masterWriteKey("quotation");
    const payload = {
      external_id: key,
      customer_id: options.customer_id,
      customer_name: customerName,
      customer_phone: options.customer_phone,
      customer_gstin: options.customer_gstin,
      place_of_supply: options.place_of_supply,
      invoice_date: storeToday(),
      status: "issued",
      items: lines.map((line) => ({
        product_id: line.product_id,
        product_name: line.product_name,
        batch_no: line.batch_no,
        expiry_date: line.expiry_date,
        qty: line.qty,
        loose_qty: line.loose_qty || 0,
        units_per_pack: line.units_per_pack || 1,
        unit_price: line.unit_price,
        discount_percent: line.discount_percent || 0,
        discount_amount: line.discount_amount || 0,
        gst_percent: line.gst_percent,
      })),
    };

    const document = await this.runQuotationCommand("quotation.create", key, payload);
    const quotation = await this.mirrorQuotation(document);

    return { success: true, quotationId: quotation.id, quotationNumber: quotation.invoice_number };
  }

  async convertQuotationToInvoice(quotationId: string): Promise<{ success: boolean; quotation: InvoiceRecord }> {
    const key = masterWriteKey("quotation-convert");
    const document = await this.runQuotationCommand(
      "quotation.convert",
      key,
      { id: quotationId }
    );
    const quotation = await this.mirrorQuotation(document);

    return { success: true, quotation };
  }

  private async runQuotationCommand(
    kind: "quotation.create" | "quotation.convert",
    key: string,
    payload: Record<string, unknown>,
  ): Promise<ServerDocument> {
    let outcome: SaveOutcome;
    try {
      outcome = await writeResolver.run({ key, kind, payload });
    } catch (error) {
      if (error instanceof SaveInProgressError) {
        throw new Error("A quotation is already being saved. Wait for the server's answer.");
      }
      throw error;
    }

    if (outcome.status === "saved") return outcome.document;

    if (outcome.status === "not_saved") {
      const rule = parseBusinessRuleError(outcome.body ?? null);
      throw new Error(
        rule ? formatBusinessRuleError(rule) : (outcome.reason || "The server refused the quotation.")
      );
    }

    uncertainSavesStore.record({ key, kind, payload }, outcome);
    throw new Error(
      "The server never confirmed this quotation. Do not save it again — retry it from Failed saves."
    );
  }

  /** The local invoice row is the server's quotation, kept for the list and the print. */
  private async mirrorQuotation(document: ServerDocument): Promise<InvoiceRecord> {
    const server = (document.raw ?? {}) as Record<string, any>;
    const serverItems = Array.isArray(server.items) ? server.items : [];
    const id = String(server.id ?? document.id);
    const number = document.number ?? String(server.invoice_number ?? "");
    const now = Date.now();

    const quotationRow = {
      ...server,
      id,
      server_id: id,
      external_id: server.external_id,
      module_key: "quotation",
      invoice_number: number,
      status: String(server.status ?? (document.kind === "quotation.convert" ? "converted" : "issued")),
      sync_state: "synced",
      created_at: now,
    } as unknown as InvoiceRecord;

    await sqliteStorage.insertRecord("invoices", id, quotationRow);

    for (let i = 0; i < serverItems.length; i++) {
      const item = serverItems[i] as Record<string, any>;
      const itemId = String(item.id ?? `qi_${id}_${i}`);
      await sqliteStorage.insertRecord("invoice_items", itemId, {
        ...item,
        id: itemId,
        invoice_id: id,
        hsn_code: item.hsn_code ?? item.hsn_sac_code,
      } as unknown as InvoiceItemRecord);
    }

    return quotationRow;
  }
}

export const posSalesReturnService = new PosSalesReturnService();
