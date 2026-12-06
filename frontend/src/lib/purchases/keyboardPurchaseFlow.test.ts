import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getMockDatabase, sqliteStorage } from "../db/sqliteStorage";
import {
  purchaseService,
  type PurchaseLineItemInput,
  type PurchaseDocumentInput,
} from "./purchaseService";
import { supplierLedgerService, type SupplierMaster } from "./supplierLedgerService";
import { productsStore } from "../masters/productsStore";
import { memoryCache } from "../data/memoryCache";
import { purchaseServer, type PurchaseServer, type PurchaseServerOptions } from "../../test/purchaseServer";

/**
 * Keyboard-first inward entry after ONL-001. The operator still builds ten lines, deletes one and
 * undoes it, keys free goods and discounts — but the single save is one request to the store, and
 * the shelf, the supplier's balance and the bill's number are the store's answer. The till keeps no
 * mirror row: a reopened bill is read back from the store, which is also where another counter's
 * edits and voids show up.
 */

const dummySupplier: SupplierMaster = {
  id: "7",
  name: "Apex Healthcare Pvt Ltd",
  phone: "9876543210",
  gstin: "32ABCDE1234F1Z5",
  place_of_supply: "32-Kerala",
  credit_period_days: 30,
  opening_balance: 0,
  outstanding_balance: 0,
  is_active: true,
};

/**
 * The store this till files with: one supplier, and the bills each test names. The supplier is the
 * store's own row — the id the bill carries is the id the directory answers with, and its balance is
 * the store's figure rather than one this machine ran up.
 */
const FLOW_PARTIES = [
  {
    id: 7,
    external_id: "sup_apex",
    type: "supplier",
    name: "Apex Healthcare Pvt Ltd",
    opening_balance: 0,
    current_balance: 0,
    meta: { credit_period_days: 30 },
    is_active: true,
  },
];

function stubServer(options: PurchaseServerOptions = {}): PurchaseServer {
  const store = purchaseServer({ parties: FLOW_PARTIES, series: "PUR/2026-27-", ...options });
  store.install();

  return store;
}

describe("Keyboard-first inward entry through the server (ONL-001)", () => {
  beforeEach(async () => {
    memoryCache.clear();
    getMockDatabase().reset();
    await sqliteStorage.initDatabase();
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

    const store = stubServer();
    const result = await purchaseService.recordInwardPurchaseBill(purchaseInput);

    expect(result.success).toBe(true);
    expect(result.purchaseNumber).toBe("PUR/2026-27-0001");
    expect(store.fetch).toHaveBeenCalledTimes(1);

    const [post] = store.sent("POST", "/api/purchases");
    const sent = post.body as any;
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
    // The supplier on screen is the store's directory row; filing a bill here wrote no copy of it.
    const supplier = await supplierLedgerService.getSupplierById(dummySupplier.id);
    expect(supplier).toMatchObject({ name: "Apex Healthcare Pvt Ltd", credit_period_days: 30, outstanding_balance: 0 });
    expect(await sqliteStorage.findAll("suppliers")).toHaveLength(0);

    // The bill lives in the store's book, holding its lines — this machine filed no copy of it.
    const filed = store.find(result.purchaseId);
    expect(filed?.document_number).toBe("PUR/2026-27-0001");
    expect(filed?.supplier_invoice_no).toBe("INV-APEX-8899");
    expect((filed?.items as any[])).toHaveLength(10);
    expect(await sqliteStorage.findById("purchase_documents", result.purchaseId)).toBeNull();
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

  it("2b. the duplicate check reads the store's book, not this till's", async () => {
    const store = stubServer({
      purchases: [
        {
          external_id: "pb_other_counter",
          supplier_id: 7,
          supplier_name: "Apex Healthcare Pvt Ltd",
          supplier_invoice_no: "DUP-BILL-001",
          document_number: "PUR/2026-27-0007",
          invoice_date: "2026-10-31",
        },
      ],
    });

    const dup = await purchaseService.checkDuplicateInvoice(dummySupplier.id, "DUP-BILL-001");

    expect(dup?.supplier_invoice_no).toBe("DUP-BILL-001");
    // The bill was never typed here — the device holds nothing of it, so only the store could answer.
    expect(await sqliteStorage.findById("purchase_documents", "pb_other_counter")).toBeNull();
    expect(store.calls[0].path).toBe("/api/purchases");
  });

  it("3. an edit revises the same bill on the store and keeps its number", async () => {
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

    const store = stubServer();
    const originalResult = await purchaseService.recordInwardPurchaseBill(originalInput);
    const updateResult = await purchaseService.updatePurchaseBill(
      originalResult.purchaseId,
      {
        ...originalInput,
        lines: [{ ...originalInput.lines[0], pack_qty: 15 }],
      },
      "Quantity adjusted from 10 to 15"
    );

    expect(updateResult.success).toBe(true);
    expect(updateResult.purchaseNumber).toBe("PUR/2026-27-0001");

    const [revise] = store.sent("PUT", "/api/purchases");
    expect(revise.path).toBe(`/api/purchases/${encodeURIComponent(originalResult.purchaseId)}`);
    expect(revise.idempotencyKey).toMatch(/^pe_/);
    const sent = revise.body as any;
    expect(sent.items[0]).toMatchObject({ pack_qty: 15, qty: 15 });
    expect(sent.lines[0]).toMatchObject({ pack_qty: 15 });

    // The revise never renumbers: the store's row keeps its number and takes the new lines.
    const edited = store.find(originalResult.purchaseId);
    expect(edited?.document_number).toBe("PUR/2026-27-0001");
    expect((edited?.items as any[])[0].pack_qty).toBe(15);
    expect(await sqliteStorage.findById("purchase_documents", originalResult.purchaseId)).toBeNull();
    expect(await sqliteStorage.findAll("stock_transactions")).toHaveLength(0);
  });
});
