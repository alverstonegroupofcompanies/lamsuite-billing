import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getMockDatabase, sqliteStorage } from "../db/sqliteStorage";
import {
  purchaseService,
  type PurchaseLineItemInput,
  type PurchaseDocumentInput,
} from "./purchaseService";
import { supplierLedgerService, type SupplierMaster } from "./supplierLedgerService";
import { productsStore } from "../masters/productsStore";

/**
 * Keyboard-first inward entry after ONL-001. The operator still builds ten lines, deletes
 * one and undoes it, keys free goods and discounts — but the single save is one request to
 * the server, and the shelf, the supplier's balance and the bill's number are the server's
 * answer. The till keeps a mirror row so the entry can be reopened and edited.
 */

const dummySupplier: SupplierMaster = {
  id: "sup_apex",
  name: "Apex Healthcare Pvt Ltd",
  phone: "9876543210",
  gstin: "32ABCDE1234F1Z5",
  place_of_supply: "32-Kerala",
  credit_period_days: 30,
  opening_balance: 0,
  outstanding_balance: 0,
  is_active: true,
};

function purchaseReply(body: any, overrides: Record<string, unknown> = {}) {
  return {
    ok: true,
    status: 201,
    json: async () => ({
      success: true,
      purchase: {
        id: 811,
        external_id: body.external_id,
        document_number: "PUR/2026-27/0011",
        invoice_number: body.invoice_number,
        supplier_invoice_no: body.supplier_invoice_no ?? body.invoice_number,
        supplier_name: body.supplier_name,
        invoice_date: body.invoice_date,
        subtotal: 500,
        tax_total: 60,
        cgst_total: 30,
        sgst_total: 30,
        igst_total: 0,
        grand_total: 560,
        status: "received",
        items: (body.lines ?? body.items ?? []).map((line: any, idx: number) => ({
          id: 960 + idx,
          product_name: line.product_name,
          batch_no: line.batch_no,
          qty: line.qty ?? line.pack_qty ?? 0,
          pack_qty: line.pack_qty ?? line.qty ?? 0,
          units_per_pack: line.units_per_pack ?? 1,
          purchase_rate: line.purchase_rate,
          gst_percent: line.gst_percent,
        })),
        ...overrides,
      },
    }),
  } as any;
}

let server: ReturnType<typeof vi.fn>;

function stubServer(overrides: Record<string, unknown> = {}) {
  server = vi.fn(async (_input: any, init: any) => {
    const body = init?.body ? JSON.parse(String(init.body)) : {};
    return purchaseReply(body, overrides);
  });
  vi.stubGlobal("fetch", server);
  return server;
}

describe("Keyboard-first inward entry through the server (ONL-001)", () => {
  beforeEach(async () => {
    getMockDatabase().reset();
    await sqliteStorage.initDatabase();
    await supplierLedgerService.upsertSupplier(dummySupplier);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("1. sends the ten-line bill once, with free goods, loose units and the restored line", async () => {
    await productsStore.upsertProduct({
      id: "prod_amox",
      name: "Amoxicillin 500mg Capsule",
      barcode: "8901001",
      mrp: 120,
      ptr: 80,
      sel_rate: 120,
      gst_percent: 12,
      hsn_sac_code: "300490",
      units_per_pack: 10,
      current_stock: -5,
      is_active: true,
    });

    const lines: PurchaseLineItemInput[] = [
      {
        product_id: "prod_amox",
        product_name: "Amoxicillin 500mg Capsule",
        hsn_code: "300490",
        batch_no: "AMX-EX1",
        expiry_date: "2028-12-31",
        pack_qty: 10,
        units_per_pack: 10,
        purchase_rate: 80,
        gst_percent: 12,
      },
      {
        product_id: "prod_dolo",
        product_name: "Dolo 650mg Tablet",
        hsn_code: "300490",
        batch_no: "DOLO-N1",
        expiry_date: "2027-10-31",
        pack_qty: 20,
        units_per_pack: 15,
        purchase_rate: 22,
        gst_percent: 12,
      },
      {
        product_id: "prod_pan",
        product_name: "Pantoprazole 40mg",
        hsn_code: "300490",
        batch_no: "PAN-B2",
        expiry_date: "2028-06-30",
        pack_qty: 10,
        free_qty: 2,
        units_per_pack: 10,
        purchase_rate: 60,
        gst_percent: 12,
      },
      {
        product_id: "prod_azith",
        product_name: "Azithromycin 500mg",
        hsn_code: "300490",
        batch_no: "AZI-01",
        expiry_date: "2027-12-31",
        pack_qty: 5,
        units_per_pack: 5,
        purchase_rate: 100,
        discount_percent: 5,
        gst_percent: 12,
      },
      {
        product_id: "prod_cough",
        product_name: "Cough Syrup 100ml",
        hsn_code: "300490",
        batch_no: "CS-05",
        expiry_date: "2027-08-31",
        pack_qty: 3,
        loose_qty: 4,
        units_per_pack: 1,
        purchase_rate: 45,
        gst_percent: 12,
      },
      {
        product_id: "prod_vitc",
        product_name: "Vitamin C Chewable",
        hsn_code: "300490",
        batch_no: "VIT-88",
        expiry_date: "2028-03-31",
        pack_qty: 15,
        units_per_pack: 20,
        purchase_rate: 30,
        selling_rate: 3,
        gst_percent: 12,
      },
      {
        product_id: "prod_new_inline",
        product_name: "Electrolyte ORS Powder 21g",
        hsn_code: "210690",
        batch_no: "ORS-101",
        expiry_date: "2028-11-30",
        pack_qty: 50,
        units_per_pack: 1,
        purchase_rate: 15,
        mrp: 22,
        selling_rate: 22,
        gst_percent: 12,
      },
      {
        product_id: "prod_cet",
        product_name: "Cetirizine 10mg",
        hsn_code: "300490",
        batch_no: "CET-202",
        expiry_date: "2027-09-30",
        pack_qty: 10,
        units_per_pack: 10,
        purchase_rate: 12,
        gst_percent: 12,
      },
      {
        product_id: "prod_gel",
        product_name: "Diclofenac Gel 30g",
        hsn_code: "300490",
        batch_no: "GEL-99",
        expiry_date: "2028-04-30",
        pack_qty: 12,
        units_per_pack: 1,
        purchase_rate: 55,
        gst_percent: 12,
      },
      {
        product_id: "prod_multi",
        product_name: "Multivitamin Tonic 200ml",
        hsn_code: "300490",
        batch_no: "MUL-77",
        expiry_date: "2028-01-31",
        pack_qty: 8,
        units_per_pack: 1,
        purchase_rate: 90,
        gst_percent: 12,
      },
    ];

    // Delete line 10, then undo with Ctrl+Z: the save must carry all ten.
    const deletedLine = lines.pop()!;
    lines.push(deletedLine);

    const purchaseInput: PurchaseDocumentInput = {
      supplier_id: dummySupplier.id,
      supplier_name: dummySupplier.name,
      supplier_gstin: dummySupplier.gstin,
      supplier_invoice_no: "INV-APEX-8899",
      purchase_date: "2026-10-31",
      due_date: "2026-11-30",
      place_of_supply: "32-Kerala",
      is_interstate: false,
      lines,
    };

    stubServer();
    const result = await purchaseService.recordInwardPurchaseBill(purchaseInput);

    expect(result.success).toBe(true);
    expect(result.purchaseNumber).toBe("PUR/2026-27/0011");
    expect(server).toHaveBeenCalledTimes(1);

    const [, init] = server.mock.calls[0] as any[];
    const sent = JSON.parse(String(init.body));
    expect(sent.lines).toHaveLength(10);
    expect(sent.lines[2]).toMatchObject({ batch_no: "PAN-B2", free_qty: 2, units_per_pack: 10 });
    expect(sent.lines[3]).toMatchObject({ batch_no: "AZI-01", discount_percent: 5 });
    expect(sent.lines[4]).toMatchObject({ batch_no: "CS-05", loose_qty: 4 });
    expect(sent.lines[9]).toMatchObject({ batch_no: "MUL-77", product_name: "Multivitamin Tonic 200ml" });

    // Trade discount maths stays a pure calculation on the entry screen.
    const calcAzith = purchaseService.calculateLineTotals(lines[3]);
    expect(calcAzith.discount_amount).toBe(25);
    expect(calcAzith.taxable_amount).toBe(475);
    expect(calcAzith.total_amount).toBe(532);

    // No second shelf, no second ledger: the server moved the stock and the payable.
    expect(await sqliteStorage.findAll("stock_transactions")).toHaveLength(0);
    expect(await sqliteStorage.findAll("product_batches")).toHaveLength(0);
    const supplier = await supplierLedgerService.getSupplierById(dummySupplier.id);
    expect(supplier?.outstanding_balance).toBe(0);

    // The mirror row is the server's answer, holding its lines.
    const mirror = await sqliteStorage.findById<any>("purchase_documents", result.purchaseId);
    expect(mirror.purchase_number).toBe("PUR/2026-27/0011");
    expect(mirror.server_id).toBe("811");
    expect(mirror.lines).toHaveLength(10);
  });

  it("2. a duplicate vendor bill is refused by the server, not re-filed by the till", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => ({
        ok: false,
        status: 422,
        json: async () => ({
          message: "Supplier invoice #DUP-BILL-001 is already recorded",
          errors: {},
        }),
      })) as any
    );

    await expect(
      purchaseService.recordInwardPurchaseBill({
        supplier_id: dummySupplier.id,
        supplier_name: dummySupplier.name,
        supplier_invoice_no: "DUP-BILL-001",
        purchase_date: "2026-10-31",
        lines: [
          {
            product_id: "prod_test",
            product_name: "Test Paracetamol",
            batch_no: "B-01",
            expiry_date: "2028-12-31",
            pack_qty: 5,
            purchase_rate: 20,
            gst_percent: 12,
          },
        ],
      })
    ).rejects.toThrow(/already recorded/);

    // Nothing was filed locally when the server refused.
    expect(await sqliteStorage.findAll("purchase_documents")).toHaveLength(0);
  });

  it("2b. the duplicate check still reads the till's own mirrors", async () => {
    await sqliteStorage.insertRecord("purchase_documents", "pb_dup_key", {
      id: "pb_dup_key",
      external_id: "pb_dup_key",
      purchase_number: "PUR/2026-27/0009",
      module_key: "purchase",
      supplier_id: dummySupplier.id,
      supplier_name: dummySupplier.name,
      supplier_invoice_no: "DUP-BILL-001",
      purchase_date: "2026-10-31",
      status: "received",
      grand_total: 560,
      created_at: Date.now(),
    });

    const dup = await purchaseService.checkDuplicateInvoice(dummySupplier.id, "DUP-BILL-001");
    expect(dup?.supplier_invoice_no).toBe("DUP-BILL-001");
  });

  it("3. an edit revises the same bill on the server and keeps its number", async () => {
    const originalInput: PurchaseDocumentInput = {
      supplier_id: dummySupplier.id,
      supplier_name: dummySupplier.name,
      supplier_invoice_no: "REV-TEST-001",
      purchase_date: "2026-10-31",
      lines: [
        {
          product_id: "prod_rev",
          product_name: "Revision Test Item",
          batch_no: "REV-B1",
          expiry_date: "2028-10-31",
          pack_qty: 10,
          units_per_pack: 1,
          purchase_rate: 50,
          gst_percent: 12,
        },
      ],
    };

    stubServer({ grand_total: 560, tax_total: 60 });
    const originalResult = await purchaseService.recordInwardPurchaseBill(originalInput);

    stubServer({ grand_total: 840, tax_total: 90, subtotal: 750 });
    const updateResult = await purchaseService.updatePurchaseBill(
      originalResult.purchaseId,
      {
        ...originalInput,
        lines: [{ ...originalInput.lines[0], pack_qty: 15 }],
      },
      "Quantity adjusted from 10 to 15"
    );
    expect(updateResult.success).toBe(true);

    const [url, init] = server.mock.calls[0] as any[];
    expect(String(url)).toContain(`/api/purchases/${encodeURIComponent(originalResult.purchaseId)}`);
    expect(init.method).toBe("PUT");
    const sent = JSON.parse(String(init.body));
    expect(sent.items[0]).toMatchObject({ pack_qty: 15, qty: 15 });

    // The revise never renumbers: the mirror keeps the server's number and takes its new totals.
    const updatedDoc = await sqliteStorage.findById<any>("purchase_documents", originalResult.purchaseId);
    expect(updatedDoc?.purchase_number).toBe("PUR/2026-27/0011");
    expect(updatedDoc?.grand_total).toBe(840);
    expect(await sqliteStorage.findAll("stock_transactions")).toHaveLength(0);
  });
});
