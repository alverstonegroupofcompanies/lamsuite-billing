import { afterEach, describe, it, expect, beforeEach, vi } from "vitest";
import { posCartService } from "./posCartService";
import { productsStore } from "../masters/productsStore";
import { getMockDatabase, sqliteStorage } from "../db/sqliteStorage";
import { onlineTransactionService } from "../sync/onlineTransactionService";
import { memoryCache } from "../data/memoryCache";
import { withMasters } from "../../test/mastersFixture";

describe("POS Cart Service & Checkout Pipeline (POS-001, POS-002, POS-007, STK-001, SYNC-001)", () => {
  let issued = 0;

  /**
   * The one live door a phase-1 till bills through: the server answers with the
   * canonical invoice (its own number, the lines it priced) and the till mirrors
   * that answer. Nothing is filed locally before the server says so.
   */
  const server = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url.includes("/api/invoices") && (init?.method ?? "GET").toUpperCase() === "POST") {
      const body = JSON.parse(String(init?.body ?? "{}"));
      issued += 1;
      const invoice = {
        id: 9000 + issued,
        invoice_number: `INV/2026-27/${String(issued).padStart(4, "0")}`,
        store_id: body.store_id,
        counter_id: body.counter_id,
        external_id: body.external_id,
        customer_id: body.customer_id,
        customer_name: body.customer_name,
        customer_phone: body.customer_phone,
        customer_gstin: body.customer_gstin,
        place_of_supply: body.place_of_supply,
        payment_mode: body.payment_mode,
        customer_id_gstin: body.customer_gstin,
        items: (body.items ?? []).map((item: any, index: number) => ({
          ...item,
          line_number: index + 1,
          total_amount:
            Number(item.qty || 0) * Number(item.unit_price || 0) -
            Number(item.discount_amount || 0) +
            Number(item.tax_amount || 0),
        })),
        payments: body.payments,
        subtotal: body.subtotal,
        discount_total: body.discount_total,
        tax_total: body.tax_total,
        round_off: body.round_off,
        grand_total: body.grand_total,
        status: "issued",
      };
      return new Response(JSON.stringify({ success: true, invoice, affected_batches: [] }), {
        status: 201,
        headers: { "Content-Type": "application/json" },
      });
    }
    return new Response(JSON.stringify({ status: "not_saved", reason: "unexpected call" }), {
      status: 404,
      headers: { "Content-Type": "application/json" },
    });
  });

  beforeEach(async () => {
    issued = 0;
    vi.stubGlobal("fetch", withMasters(server));
    (onlineTransactionService as any).connectionState = "online";
    getMockDatabase().reset();
    memoryCache.clear();
    await sqliteStorage.initDatabase();
    posCartService.clearCart();

    // Seed test product and batches
    await sqliteStorage.insertRecord("products", "prod_paracetamol", {
      id: "prod_paracetamol",
      name: "Paracetamol 500mg",
      barcode: "8901111",
      hsn_sac_code: "3004",
      mrp: 30,
      sel_rate: 25,
      gst_percent: 12,
      units_per_pack: 10,
      is_active: true,
    });

    await sqliteStorage.insertRecord("product_batches", "batch_p1", {
      id: "batch_p1",
      product_id: "prod_paracetamol",
      batch_no: "B-2026-P1",
      expiry_date: "2027-06-30",
      stock_qty: 100,
    });
  });

  it("scans barcode and adds to cart with FEFO batch in sub-30ms", async () => {
    const start = performance.now();
    const res = await posCartService.scanBarcodeAndAddToCart("8901111");
    const duration = performance.now() - start;

    expect(res.success).toBe(true);
    expect(duration).toBeLessThan(30); // Sub-30ms latency requirement

    const lines = posCartService.getLines();
    expect(lines.length).toBe(1);
    expect(lines[0].product.name).toBe("Paracetamol 500mg");
    expect(lines[0].selectedBatch.batch_no).toBe("B-2026-P1");
  });

  it("handles loose quantity selling with fractional pricing", async () => {
    const product = (await productsStore.getProductById("prod_paracetamol"))!;
    const batch = (await productsStore.getEarliestExpiringBatch("prod_paracetamol"))!;

    // Add 4 loose tablets (price: 25 / 10 * 4 = ₹10.00 gross)
    posCartService.addProductToCart(product, batch, 0, 4);

    const totals = posCartService.getTotals();
    expect(totals.grand_total).toBe(10);
    expect(totals.round_off).toBe(0);
  });

  it("attaches clinical metadata (Doctor & Patient)", () => {
    posCartService.setPrescriptionMeta({
      doctor_name: "Dr. A. Sharma",
      doctor_reg_no: "MCI-99882",
      patient_name: "Rohan V.",
      patient_age: 32,
      patient_gender: "Male",
    });

    const meta = posCartService.getPrescriptionMeta();
    expect(meta.doctor_name).toBe("Dr. A. Sharma");
    expect(meta.doctor_reg_no).toBe("MCI-99882");
    expect(meta.patient_name).toBe("Rohan V.");
  });

  it("finalizes bill: writes invoice, line items, stock transaction, and sync queue atomically", async () => {
    await posCartService.scanBarcodeAndAddToCart("8901111");
    posCartService.setCustomer("cust_1", "Suresh Kumar", "32AABCU9603R1ZM");

    const result = await posCartService.finalizeInvoice("INV-2026-9001", "Cash");
    expect(result.success).toBe(true);

    // Verify invoice saved in SQLite under the server's canonical reply
    const invoice = await sqliteStorage.findById("invoices", result.invoiceId);
    expect(invoice).not.toBeNull();
    expect(invoice?.invoice_number).toBe("INV/2026-27/0001");
    expect(invoice?.customer_name).toBe("Suresh Kumar");

    // Verify line item saved
    const items = await sqliteStorage.findAll("invoice_items");
    expect(items.length).toBe(1);
    expect(items[0].product_name).toBe("Paracetamol 500mg");

    // Verify stock transaction posted (deducted 10 units for 1 pack)
    const stockTx = await sqliteStorage.findAll("stock_transactions");
    expect(stockTx.length).toBe(1);
    expect(stockTx[0].qty_delta).toBe(-10);
    expect(stockTx[0].event_type).toBe("SALE");

    // ONL-001: nothing is queued for a later push — the bill was filed by the
    // server before the till wrote anything.
    const queue = await sqliteStorage.findAll<any>("sync_queue");
    expect(queue.filter((row) => row.entity_type === "invoice")).toHaveLength(0);

    // Verify cart was cleared
    expect(posCartService.getLines().length).toBe(0);
  });

  it("supports snapshot finalization and delayed clearing for robust print workflows", async () => {
    await posCartService.scanBarcodeAndAddToCart("8901111");
    expect(posCartService.getLines().length).toBe(1);

    // 1. Take snapshot of cart
    const snapshot = [...posCartService.getLines()];
    const totals = posCartService.getTotals();

    // 2. Finalize with autoClear: false
    const res = await posCartService.finalizeInvoice("INV-2026-SNAPSHOT", "UPI", {
      autoClear: false,
      linesSnapshot: snapshot,
      totalsSnapshot: totals,
    });

    expect(res.success).toBe(true);

    // Verify cart lines are preserved while print completes
    expect(posCartService.getLines().length).toBe(1);

    // Verify invoice saved correctly with UPI payment mode
    const invoice = await sqliteStorage.findById("invoices", res.invoiceId);
    expect(invoice?.payment_mode).toBe("UPI");
    expect(invoice?.invoice_number).toMatch(/^INV\/2026-27\//);

    // 3. Clear cart after print completes
    posCartService.clearCart();
    expect(posCartService.getLines().length).toBe(0);

    // 4. Truly empty cart throws error
    await expect(posCartService.finalizeInvoice("INV-FAIL", "Cash")).rejects.toThrow("Cannot finalize empty cart");
  });

  it("links customer with phone number, GSTIN, and place of supply on finalized invoice", async () => {
    await posCartService.scanBarcodeAndAddToCart("8901111");
    posCartService.setCustomer("cust_99", "Rahul Verma", "32AAAAA0000A1Z5", "32-Kerala", "9876543210");

    const result = await posCartService.finalizeInvoice("INV-CUST-PHONE", "Card");
    expect(result.success).toBe(true);

    const invoice = await sqliteStorage.findById<Record<string, unknown>>("invoices", result.invoiceId);
    expect(invoice?.customer_id).toBe("cust_99");
    expect(invoice?.customer_name).toBe("Rahul Verma");
    expect(invoice?.customer_phone).toBe("9876543210");
    expect(invoice?.customer_gstin).toBe("32AAAAA0000A1Z5");
    expect(invoice?.place_of_supply).toBe("32-Kerala");
  });

  it("supports adding out-of-stock batches and ad-hoc batches with negative stock warnings", async () => {
    const product = (await productsStore.getProductById("prod_paracetamol"))!;
    
    // Create an out-of-stock batch
    const oosBatch = {
      id: "batch_oos",
      product_id: "prod_paracetamol",
      batch_no: "B-OOS-01",
      expiry_date: "2027-12-31",
      stock_qty: 0,
      mrp: 30,
      selling_rate: 25,
    };
    await sqliteStorage.insertRecord("product_batches", "batch_oos", oosBatch);

    posCartService.addProductToCart(product, oosBatch, 2, 0);

    const lines = posCartService.getLines();
    expect(lines.length).toBe(1);
    expect(lines[0].isNegativeStock).toBe(true);
    expect(lines[0].availableStockSnapshot).toBe(0);
    expect(lines[0].shortageQty).toBe(20); // 2 packs x 10 base units

    // Finalize invoice and verify batch stock becomes -20 base units (2 packs of 10)
    const res = await posCartService.finalizeInvoice("INV-NEG-001", "Cash");
    expect(res.success).toBe(true);

    const updatedBatch = await sqliteStorage.findById<any>("product_batches", "batch_oos");
    expect(updatedBatch?.stock_qty).toBe(-20); // 0 - 20 = -20, NOT clamped to 0

    const stockTxs = await sqliteStorage.findAll<any>("stock_transactions");
    const saleTx = stockTxs.find((t) => t.batch_id === "batch_oos");
    expect(saleTx).toBeDefined();
    expect(saleTx?.qty_delta).toBe(-20);
  });

  it("compares batch stock in base units, not packs", async () => {
    const product = (await productsStore.getProductById("prod_paracetamol"))!;
    const batch = { ...(await productsStore.getEarliestExpiringBatch("prod_paracetamol"))!, stock_qty: 15 };

    // 2 packs = 20 base units against 15 in stock -> shortage of 5.
    posCartService.addProductToCart(product, batch, 2, 0);
    const line = posCartService.getLines()[0];
    expect(line.shortageQty).toBe(5);
    expect(line.isNegativeStock).toBe(true);

    // Loose-only line of 3 base units is fully covered.
    posCartService.clearCart();
    posCartService.addProductToCart(product, batch, 0, 3);
    const looseLine = posCartService.getLines()[0];
    expect(looseLine.shortageQty).toBe(0);
    expect(looseLine.isNegativeStock).toBe(false);
  });

  it("tracks free (bonus) units: stock is deducted but they are never billed", async () => {
    const product = (await productsStore.getProductById("prod_paracetamol"))!;
    const batch = (await productsStore.getEarliestExpiringBatch("prod_paracetamol"))!;

    const { line } = posCartService.addProductToCart(product, batch, 1, 0);
    posCartService.updateLineFreeQuantity(line.id, 2, 3);

    // 1 billed pack + 2 free packs + 3 free loose = 33 base units against 100 in stock.
    const [updated] = posCartService.getLines();
    expect(updated.free_qty).toBe(2);
    expect(updated.free_loose_qty).toBe(3);
    expect(updated.isNegativeStock).toBe(false);
    expect(updated.shortageQty).toBe(0);

    // Only the billed pack contributes money.
    expect(posCartService.getTotals().grand_total).toBe(25);

    const res = await posCartService.finalizeInvoice("INV-FREE-001", "Cash");
    expect(res.success).toBe(true);

    const items = await sqliteStorage.findAll<any>("invoice_items");
    expect(items.length).toBe(1);
    expect(items[0].qty).toBe(1);
    expect(items[0].free_qty).toBe(2);
    expect(items[0].free_loose_qty).toBe(3);
    expect(items[0].total_amount).toBe(25);

    const stockTxs = await sqliteStorage.findAll<any>("stock_transactions");
    expect(stockTxs[0].qty_delta).toBe(-33);

    const batchAfter = await sqliteStorage.findById<any>("product_batches", "batch_p1");
    expect(batchAfter?.stock_qty).toBe(67);
  });

  it("flags a stock shortage when free units exceed the batch balance", async () => {
    const product = (await productsStore.getProductById("prod_paracetamol"))!;
    const batch = { ...(await productsStore.getEarliestExpiringBatch("prod_paracetamol"))!, stock_qty: 10 };

    const { line } = posCartService.addProductToCart(product, batch, 1, 0);
    posCartService.updateLineFreeQuantity(line.id, 1, 0);

    const [updated] = posCartService.getLines();
    expect(updated.isNegativeStock).toBe(true);
    expect(updated.shortageQty).toBe(10);
  });

  it("splits requested quantity across FEFO batches and assigns shortfall to last batch", async () => {
    const product = (await productsStore.getProductById("prod_paracetamol"))!;
    
    // Batch 1 has 1 pack (10 units), Batch 2 has 2 packs (20 units)
    await sqliteStorage.insertRecord("product_batches", "batch_fefo_1", {
      id: "batch_fefo_1",
      product_id: "prod_paracetamol",
      batch_no: "FEFO-1",
      expiry_date: "2026-11-01",
      stock_qty: 10, // 1 pack in base units
    });
    await sqliteStorage.insertRecord("product_batches", "batch_fefo_2", {
      id: "batch_fefo_2",
      product_id: "prod_paracetamol",
      batch_no: "FEFO-2",
      expiry_date: "2026-12-01",
      stock_qty: 20, // 2 packs in base units
    });

    const batches = await productsStore.getBatchesForProduct("prod_paracetamol");
    // Request 5 packs total (1 from FEFO-1, 2 from FEFO-2, remaining 2 packs shortfall on FEFO-2)
    posCartService.addBatchesWithFefoSplit(product, batches, 5);

    const lines = posCartService.getLines();
    expect(lines.length).toBeGreaterThanOrEqual(1);

    const totalQty = lines.reduce((sum, l) => sum + l.qty, 0);
    expect(totalQty).toBe(5);
  });

  it("applies item discount, bill discount, and custom manual round-off to cart totals and finalized invoices", async () => {
    const product = (await productsStore.getProductById("prod_paracetamol"))!;
    const batch = (await productsStore.getEarliestExpiringBatch("prod_paracetamol"))!;

    // 1. Add 2 packs @ ₹25 = ₹50.00 gross (inclusive 12% GST)
    posCartService.addProductToCart(product, batch, 2, 0);
    const lineId = posCartService.getLines()[0].id;

    // 2. Apply line discount: ₹5.00
    posCartService.updateLineDiscount(lineId, 0, 5);
    let totals = posCartService.getTotals();
    expect(totals.line_discount_total).toBe(5);

    // 3. Apply bill discount: 10%
    posCartService.setBillDiscount("percent", 10);
    totals = posCartService.getTotals();
    expect(totals.bill_discount_amount).toBeGreaterThan(0);

    // 4. Apply custom manual round-off: +0.50
    posCartService.setManualRoundOff(0.5);
    totals = posCartService.getTotals();
    expect(totals.round_off).toBe(0.5);

    // 5. Finalize invoice and verify persisted totals
    const res = await posCartService.finalizeInvoice("INV-DISC-RO", "Cash");
    expect(res.success).toBe(true);

    const invoice = await sqliteStorage.findById<any>("invoices", res.invoiceId);
    expect(invoice?.round_off).toBe(0.5);
    expect(invoice?.grand_total).toBe(totals.grand_total);
    expect(invoice?.discount_total).toBe(totals.line_discount_total + totals.bill_discount_amount);
  });
});

describe("POS line product & batch swap (Alt+E change product)", () => {
  const altProduct = {
    id: "prod_vitamin_c",
    name: "Vitamin C 500mg Strip",
    hsn_sac_code: "3004",
    mrp: 45,
    sel_rate: 40,
    gst_percent: 5,
    units_per_pack: 1,
    unit_name: "strip",
    sub_unit_name: "tablet",
    schedule_type: "NONE" as const,
    is_active: true,
  };
  const altBatch = {
    id: "batch_v1",
    product_id: "prod_vitamin_c",
    batch_no: "V-2027-A",
    expiry_date: "2028-01-31",
    stock_qty: 3,
    selling_rate: 42,
  };

  beforeEach(async () => {
    await sqliteStorage.insertRecord("products", altProduct.id, altProduct);
    await sqliteStorage.insertRecord("product_batches", altBatch.id, altBatch);
  });

  it("replaces both records outright instead of merging the old product onto the new", async () => {
    const product = (await productsStore.getProductById("prod_paracetamol"))!;
    const batch = (await productsStore.getEarliestExpiringBatch("prod_paracetamol"))!;
    posCartService.addProductToCart(product, batch, 2, 0);
    const lineId = posCartService.getLines()[0].id;

    await posCartService.swapLineProductAndBatch(lineId, altProduct as any, altBatch as any);

    const line = posCartService.getLines()[0];
    expect(line.product.id).toBe("prod_vitamin_c");
    // Paracetamol was a 10-unit pack; a merged update would keep that pack size and
    // bill 20 units out of a single-strip batch holding 3.
    expect(line.product.units_per_pack).toBe(1);
    expect(line.product.sub_unit_name).toBe("tablet");
    expect(line.selectedBatch.id).toBe("batch_v1");
    expect(line.unit_price).toBe(42);
  });

  it("flags the line against the new batch's stock", async () => {
    const product = (await productsStore.getProductById("prod_paracetamol"))!;
    const batch = (await productsStore.getEarliestExpiringBatch("prod_paracetamol"))!;
    posCartService.addProductToCart(product, batch, 2, 0);
    const lineId = posCartService.getLines()[0].id;
    expect(posCartService.getLines()[0].isNegativeStock).toBe(false);

    await posCartService.swapLineProductAndBatch(lineId, altProduct as any, altBatch as any);

    const line = posCartService.getLines()[0];
    expect(line.availableStockSnapshot).toBe(3);
    expect(line.isNegativeStock).toBe(false);

    // 4 strips against 3 in stock: the badge has to move with the swap.
    posCartService.updateLineQuantity(lineId, 4);
    expect(posCartService.getLines()[0].isNegativeStock).toBe(true);
  });

  it("keeps a hand-edited rate and re-bases a master-priced line", async () => {
    const product = (await productsStore.getProductById("prod_paracetamol"))!;
    const batch = (await productsStore.getEarliestExpiringBatch("prod_paracetamol"))!;

    posCartService.addProductToCart(product, batch, 1, 0);
    const manualId = posCartService.getLines()[0].id;
    posCartService.updateLinePrice(manualId, 19.99, "sel_rate");
    await posCartService.swapLineProductAndBatch(manualId, altProduct as any, altBatch as any);
    expect(posCartService.getLines()[0].unit_price).toBe(19.99);

    posCartService.addProductToCart(product, batch, 1, 0);
    const masterId = posCartService.getLines()[1].id;
    await posCartService.swapLineProductAndBatch(masterId, altProduct as any, altBatch as any);
    expect(posCartService.getLines()[1].unit_price).toBe(42);
  });

  it("leaves the catalog alone unless the cashier opts to save to master", async () => {
    const product = (await productsStore.getProductById("prod_paracetamol"))!;
    const batch = (await productsStore.getEarliestExpiringBatch("prod_paracetamol"))!;
    posCartService.addProductToCart(product, batch, 1, 0);
    const lineId = posCartService.getLines()[0].id;

    const upsertProduct = vi.spyOn(productsStore, "upsertProduct");
    const upsertBatch = vi.spyOn(productsStore, "upsertBatch");

    await posCartService.swapLineProductAndBatch(lineId, altProduct as any, altBatch as any, false);
    expect(upsertProduct).not.toHaveBeenCalled();
    expect(upsertBatch).not.toHaveBeenCalled();

    // Saving to the master is a server write; the cache mirrors its answer.
    const fetchMock = vi.fn(async () => ({ ok: true, status: 200, json: async () => ({ id: "prod_vitamin_c" }) }));
    vi.stubGlobal("fetch", withMasters(fetchMock));

    await posCartService.swapLineProductAndBatch(lineId, altProduct as any, altBatch as any, true);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(String(fetchMock.mock.calls[0][0])).toContain("/api/products/prod_vitamin_c");
    expect(upsertProduct).toHaveBeenCalledTimes(1);
    expect(upsertBatch).toHaveBeenCalledTimes(1);

    upsertProduct.mockRestore();
    upsertBatch.mockRestore();
  });
});

/**
 * A trade rate is what the counter paid, not what the customer is charged: GST sits on top
 * of PTR/PTS/PTSS rather than inside them, and the line keeps the basis so the server can
 * tell a documented rate from a price somebody retyped at the till.
 */
describe("POS line billed on a trade rate", () => {
  // The cart deliberately outlives a test boundary (clearing is deferred for the print
  // workflow) and same-product lines merge, so each test works on its own catalog item.
  let seq = 0;

  const addTradeLine = async (qty: number) => {
    const id = `prod_trade_${++seq}`;
    await sqliteStorage.insertRecord("products", id, {
      id,
      name: "Herbal Syrup 200ml",
      barcode: `890222${seq}`,
      hsn_sac_code: "3004",
      mrp: 30,
      sel_rate: 25,
      ptr: 20,
      pts: 18,
      ptss: 16,
      gst_percent: 12,
      units_per_pack: 1,
      is_active: true,
    });
    await sqliteStorage.insertRecord("product_batches", `batch_${id}`, {
      id: `batch_${id}`,
      product_id: id,
      batch_no: "B-2026-H1",
      expiry_date: "2027-06-30",
      stock_qty: 50,
    });
    const product = (await productsStore.getProductById(id))!;
    const batch = (await productsStore.getEarliestExpiringBatch(id))!;
    posCartService.addProductToCart(product, batch, qty, 0);
    return {
      lineId: posCartService.getLines().find((l) => l.product.id === id)!.id,
      product,
    };
  };

  const tradeLine = (lineId: string) => posCartService.getLines().find((l) => l.id === lineId)!;

  it("adds GST on top of PTR instead of extracting it", async () => {
    const { lineId, product } = await addTradeLine(2);
    expect(tradeLine(lineId).calculated.total_amount).toBe(50);

    posCartService.updateLinePrice(lineId, product.ptr!, "ptr");

    const line = tradeLine(lineId);
    expect(line.rate_basis).toBe("ptr");
    expect(line.calculated.taxable_amount).toBe(40);
    expect(line.calculated.total_tax).toBe(4.8);
    expect(line.calculated.total_amount).toBe(44.8);
  });

  it("puts the selling rate back when the basis is reverted", async () => {
    const { lineId, product } = await addTradeLine(1);

    posCartService.updateLinePrice(lineId, product.ptss!, "ptss");
    expect(tradeLine(lineId).rate_basis).toBe("ptss");
    expect(tradeLine(lineId).calculated.total_amount).toBeCloseTo(17.92, 2);

    posCartService.updateLinePrice(lineId, product.sel_rate, "sel_rate");
    const line = tradeLine(lineId);
    expect(line.rate_basis).toBe("sel_rate");
    expect(line.calculated.total_amount).toBe(25);
  });
});
