import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { getMockDatabase, sqliteStorage } from "../db/sqliteStorage";
import { productsStore, type ProductBatch, type ProductItem } from "../masters/productsStore";
import { DEFAULT_STOCK_ADJUSTMENT_POLICY, type StockAdjustmentPolicyConfig } from "../settings/companySettingsService";
import { memoryCache } from "../data/memoryCache";
import { withMasters } from "../../test/mastersFixture";
import {
  StockAdjustmentPolicyError,
  computeAdjustmentQty,
  parseStockAdjustmentCsv,
  postStockAdjustment,
  resolveStockAdjustmentLines,
  validateStockAdjustmentDocument,
  type StockAdjustmentDocumentInput,
  type StockAdjustmentLineInput,
} from "./stockAdjustmentService";

const product = (overrides: Partial<ProductItem>): ProductItem => ({
  id: "p1",
  name: "Paracetamol 500mg",
  barcode: "8901001",
  mrp: 20,
  sel_rate: 18,
  gst_percent: 12,
  units_per_pack: 10,
  current_stock: 100,
  is_active: true,
  ...overrides,
});

const batch = (overrides: Partial<ProductBatch>): ProductBatch => ({
  id: "b1",
  product_id: "p1",
  batch_no: "B-01",
  expiry_date: "2027-12-31",
  stock_qty: 100,
  purchase_rate: 10,
  ...overrides,
});

const line = (overrides: Partial<StockAdjustmentLineInput> = {}): StockAdjustmentLineInput => ({
  product_id: "p1",
  batch_id: "b1",
  adjustment_qty: -5,
  reason: "Damaged",
  notes: "broken strip",
  ...overrides,
});

const policy = (overrides: Partial<StockAdjustmentPolicyConfig> = {}): StockAdjustmentPolicyConfig => ({
  ...DEFAULT_STOCK_ADJUSTMENT_POLICY,
  ...overrides,
});

async function seed(): Promise<void> {
  await sqliteStorage.insertRecord("products", "p1", product({ id: "p1" }));
  await sqliteStorage.insertRecord("products", "p2", product({ id: "p2", name: "Dolo 650mg", barcode: "8901002", current_stock: 40 }));
  await sqliteStorage.insertRecord("product_batches", "b1", batch({ id: "b1", product_id: "p1", stock_qty: 100 }));
  await sqliteStorage.insertRecord("product_batches", "b2", batch({ id: "b2", product_id: "p2", batch_no: "D-02", stock_qty: 40 }));
}

const postedReply = (overrides: Record<string, any> = {}) => ({
  success: true,
  duplicate: false,
  id: 901,
  document_id: "adj_test_1",
  document_number: "ADJ/2026-27/0001",
  status: "posted",
  requires_approval: false,
  lines_count: 2,
  total_qty: 9,
  adjustments_posted: 2,
  affected_batches: [
    { product_id: "p1", batch_id: "b1", batch_no: "B-01", stock_qty: 95, qty_delta: -5, unit_cost: 10 },
    { product_id: "p2", batch_id: "b2", batch_no: "D-02", stock_qty: 44, qty_delta: 4, unit_cost: 10 },
  ],
  ...overrides,
});

function stubServer(body: Record<string, any>, status = 201) {
  const calls: Array<{ url: string; init: any }> = [];
  vi.stubGlobal(
    "fetch",
    withMasters(
      vi.fn(async (url: any, init: any) => {
        calls.push({ url: String(url), init });
        return { ok: status < 400, status, json: async () => body };
      }),
    ),
  );
  return calls;
}

describe("Stock adjustment documents (items 27-28)", () => {
  beforeEach(async () => {
    getMockDatabase().reset();
    memoryCache.clear();
    await sqliteStorage.initDatabase();
    Object.defineProperty(navigator, "onLine", { value: false, configurable: true });
    await seed();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("computes physical-count deltas and keeps explicit adjustment deltas", () => {
    expect(computeAdjustmentQty(100, 95, undefined, "physical_count")).toBe(-5);
    expect(computeAdjustmentQty(20, 24, undefined, "physical_count")).toBe(4);
    expect(computeAdjustmentQty(20, null, undefined, "physical_count")).toBe(0);
    expect(computeAdjustmentQty(100, 95, -7, "adjustment")).toBe(-7);
  });

  it("resolves lines from batches, filling product name and system stock", async () => {
    const [batches, products] = await Promise.all([
      sqliteStorage.findAll<ProductBatch>("product_batches"),
      productsStore.getAllProducts(false),
    ]);
    const map: Record<string, ProductItem> = {};
    products.forEach((p) => (map[p.id] = p));

    const { lines, lineErrors } = resolveStockAdjustmentLines(
      { mode: "physical_count", lines: [{ product_id: "p1", batch_id: "b1", counted_qty: 95, reason: "Physical Count" }] },
      batches,
      map
    );

    expect(lineErrors).toEqual({});
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatchObject({
      line_no: 1,
      product_id: "p1",
      product_name: "Paracetamol 500mg",
      batch_no: "B-01",
      system_qty: 100,
      adjustment_qty: -5,
      unit_cost: 10,
    });
  });

  it("rejects lines whose batch cannot be found instead of guessing", () => {
    const { lines, lineErrors } = resolveStockAdjustmentLines(
      { mode: "adjustment", lines: [{ product_id: "p1", batch_id: "missing", adjustment_qty: 1, reason: "Other" }] },
      [batch({})],
      { p1: product({}) }
    );
    expect(lines).toHaveLength(0);
    expect(lineErrors[1][0]).toContain("batch");
  });

  it("blocks negative stock, disallowed roles and missing notes from the shared policy", async () => {
    const [batches, products] = await Promise.all([
      sqliteStorage.findAll<ProductBatch>("product_batches"),
      productsStore.getAllProducts(false),
    ]);
    const map: Record<string, ProductItem> = {};
    products.forEach((p) => (map[p.id] = p));

    const document: StockAdjustmentDocumentInput = {
      mode: "adjustment",
      lines: [line({ adjustment_qty: -150, notes: "", reason: "" })],
    };
    const { lines } = resolveStockAdjustmentLines(document, batches, map);

    const negative = validateStockAdjustmentDocument(document, lines, {}, {
      policy: policy({ require_notes: true }),
      role: "cashier",
    });
    expect(negative.errors.some((e) => e.includes("note"))).toBe(true);
    expect(negative.lineErrors[1].some((e) => e.toLowerCase().includes("negative stock"))).toBe(true);

    const roleBlocked = validateStockAdjustmentDocument(document, lines, {}, {
      policy: policy({ allowed_roles: ["store_owner"] }),
      role: "cashier",
    });
    expect(roleBlocked.errors.some((e) => e.includes("cannot post"))).toBe(true);

    const managerAllowed = validateStockAdjustmentDocument(document, lines, {}, {
      policy: policy({ allowed_roles: ["manager"], allow_negative_stock: true }),
      role: "store_manager",
    });
    expect(managerAllowed.errors).toEqual([]);
  });

  it("flags approval thresholds and value limits", async () => {
    const [batches, products] = await Promise.all([
      sqliteStorage.findAll<ProductBatch>("product_batches"),
      productsStore.getAllProducts(false),
    ]);
    const map: Record<string, ProductItem> = {};
    products.forEach((p) => (map[p.id] = p));
    const document: StockAdjustmentDocumentInput = { mode: "adjustment", lines: [line({ adjustment_qty: -10 })] };
    const { lines } = resolveStockAdjustmentLines(document, batches, map);

    const approval = validateStockAdjustmentDocument(document, lines, {}, {
      policy: policy({ approval_threshold_value: 50 }),
    });
    expect(approval.requiresApproval).toBe(true);
    expect(approval.totalValue).toBe(100);

    const overLimit = validateStockAdjustmentDocument(document, lines, {}, {
      policy: policy({ max_value_per_document: 25 }),
    });
    expect(overLimit.errors.some((e) => e.includes("per-adjustment limit"))).toBe(true);
  });

  it("locks documents dated before the policy cutoff", () => {
    const document: StockAdjustmentDocumentInput = {
      mode: "adjustment",
      document_date: "2026-01-01",
      lines: [line()],
    };
    const result = validateStockAdjustmentDocument(
      document,
      [{ ...line(), line_no: 1, system_qty: 100, adjustment_qty: -5, unit_cost: 10, product_name: "Paracetamol" }],
      {},
      { policy: policy({ locked_before_date: "2026-06-30" }) }
    );
    expect(result.errors.some((e) => e.includes("locked"))).toBe(true);
  });

  it("mirrors the counter's daily document and unit allowance", () => {
    const now = new Date("2026-11-22T10:00:00");
    const document: StockAdjustmentDocumentInput = { mode: "adjustment", lines: [line({ adjustment_qty: 6 })] };
    const resolved = [
      { ...line({ adjustment_qty: 6 }), line_no: 1, system_qty: 100, adjustment_qty: 6, unit_cost: 10, product_name: "Paracetamol" },
    ];

    const docCapped = validateStockAdjustmentDocument(document, resolved, {}, {
      policy: policy({ max_documents_per_day: 1 }),
      now,
      recentDocuments: [{ total_qty: 2, status: "posted", created_at: now.getTime() }],
    });
    expect(docCapped.errors.some((e) => e.includes("Daily stock adjustment limit"))).toBe(true);

    const rejectedIgnored = validateStockAdjustmentDocument(document, resolved, {}, {
      policy: policy({ max_documents_per_day: 1 }),
      now,
      recentDocuments: [{ total_qty: 2, status: "rejected", created_at: now.getTime() }],
    });
    expect(rejectedIgnored.errors).toEqual([]);

    const unitsCapped = validateStockAdjustmentDocument(document, resolved, {}, {
      policy: policy({ max_units_per_day: 10 }),
      now,
      recentDocuments: [{ total_qty: 6, status: "posted", created_at: now.getTime() }],
    });
    expect(unitsCapped.errors.some((e) => e.toLowerCase().includes("units"))).toBe(true);
  });

  it("names no device store: the ledger, the document and the audit trail are the store's", () => {
    const source = readFileSync(join(process.cwd(), "src/lib/stock/stockAdjustmentService.ts"), "utf8");

    // T3.5 / ONL-001: the adjustment is the store's document, its stock effect is the
    // store's shelf and its trail is the store's. This module only prices the screen,
    // sends the lines and folds the answer into the catalogue copies it holds.
    expect(source).not.toContain("sqliteStorage");
    expect(source).not.toContain("legacyMirror");
    expect(source).not.toContain("product_batches");
    expect(source).not.toContain("stock_transactions");
    expect(source).not.toContain("stock_adjustment_documents");
  });

  it("posts the document once and folds the store's shelf into the held catalog", async () => {
    const calls = stubServer(postedReply());
    const fold = vi.spyOn(productsStore, "upsertBatch");

    const result = await postStockAdjustment(
      {
        document_id: "adj_test_1",
        mode: "adjustment",
        notes: "Cycle count",
        lines: [line({ adjustment_qty: -5 }), line({ product_id: "p2", batch_id: "b2", adjustment_qty: 4, reason: "Found Stock" })],
      },
      { policy: policy() }
    );

    expect(result).toMatchObject({
      success: true,
      document_id: "adj_test_1",
      document_number: "ADJ/2026-27/0001",
      status: "posted",
      lines_posted: 2,
      total_qty: 9,
    });

    expect(calls).toHaveLength(1);
    expect(calls[0].url).toContain("/api/stock/adjustments");
    const sent = JSON.parse(calls[0].init.body);
    expect(sent).toMatchObject({
      document_id: "adj_test_1",
      mode: "adjustment",
      notes: "Cycle count",
    });
    expect(sent.lines).toHaveLength(2);
    expect(sent.lines[0]).toMatchObject({ product_id: "p1", batch_no: "B-01", adjustment_qty: -5, reason: "Damaged" });

    // The shelf counts the store answered with, folded into the copies this counter holds.
    expect(fold).toHaveBeenCalledTimes(2);
    const folded = fold.mock.calls.map(([batch]) => [batch.id, batch.stock_qty]).sort();
    expect(folded).toEqual([
      ["b1", 95],
      ["b2", 44],
    ]);

    // No device ledger, document or audit row — and the fixture's shelf is left as seeded.
    expect(await sqliteStorage.findAll("stock_transactions")).toHaveLength(0);
    expect(await sqliteStorage.findAll("stock_adjustment_documents")).toHaveLength(0);
    expect(await sqliteStorage.findAll("security_audit_logs")).toHaveLength(0);
    expect((await sqliteStorage.findById<ProductBatch>("product_batches", "b1"))?.stock_qty).toBe(100);
  });

  it("posts physical-count lines using counted minus system stock", async () => {
    const calls = stubServer(postedReply());
    const fold = vi.spyOn(productsStore, "upsertBatch");

    const result = await postStockAdjustment(
      {
        mode: "physical_count",
        lines: [
          { product_id: "p1", batch_id: "b1", counted_qty: 95, reason: "Physical Count" },
          { product_id: "p2", batch_id: "b2", counted_qty: 44, reason: "Physical Count" },
        ],
      },
      { policy: policy() }
    );
    expect(result.status).toBe("posted");
    expect(result.total_qty).toBe(9);

    const sent = JSON.parse(calls[0].init.body);
    expect(sent.mode).toBe("physical_count");
    expect(sent.lines.map((l: any) => l.counted_qty)).toEqual([95, 44]);
    expect(sent.lines.map((l: any) => l.adjustment_qty)).toEqual([-5, 4]);

    const folded = fold.mock.calls.map(([batch]) => [batch.id, batch.stock_qty]).sort();
    expect(folded).toEqual([
      ["b1", 95],
      ["b2", 44],
    ]);
    expect(await sqliteStorage.findAll("stock_transactions")).toHaveLength(0);
  });

  it("holds the catalog unchanged when the server says the document needs approval", async () => {
    stubServer(
      postedReply({
        document_id: "adj_pending_1",
        document_number: null,
        status: "pending_approval",
        requires_approval: true,
        adjustments_posted: 0,
        affected_batches: [],
      }),
      200,
    );
    const fold = vi.spyOn(productsStore, "upsertBatch");

    const result = await postStockAdjustment(
      {
        document_id: "adj_pending_1",
        mode: "adjustment",
        lines: [line({ adjustment_qty: -5 })],
      },
      { policy: policy({ approval_threshold_value: 1 }) }
    );

    expect(result.status).toBe("pending_approval");
    expect(result.requires_approval).toBe(true);
    expect(result.lines_posted).toBe(0);

    // A document that waits for approval changed no shelf, so nothing is folded.
    expect(fold).not.toHaveBeenCalled();
    expect(await sqliteStorage.findAll("stock_transactions")).toHaveLength(0);
    expect((await sqliteStorage.findById<ProductBatch>("product_batches", "b1"))?.stock_qty).toBe(100);
  });

  it("writes nothing when the server refuses the adjustment", async () => {
    stubServer({ success: false, error: "VALIDATION_FAILED", message: "Negative stock is blocked for this store." }, 422);
    const fold = vi.spyOn(productsStore, "upsertBatch");

    await expect(
      postStockAdjustment(
        { document_id: "adj_refused_1", mode: "adjustment", lines: [line({ adjustment_qty: -5 })] },
        { policy: policy() }
      )
    ).rejects.toThrow(/Negative stock is blocked/);

    expect(fold).not.toHaveBeenCalled();
    expect(await sqliteStorage.findAll("stock_adjustment_documents")).toHaveLength(0);
    expect(await sqliteStorage.findAll("stock_transactions")).toHaveLength(0);
    const b1 = await sqliteStorage.findById<ProductBatch>("product_batches", "b1");
    expect(b1?.stock_qty).toBe(100);
  });

  it("throws a policy error with per-line messages instead of posting partially", async () => {
    await expect(
      postStockAdjustment(
        { mode: "adjustment", lines: [line({ adjustment_qty: -150 }), line({ product_id: "p2", batch_id: "b2", adjustment_qty: 1 })] },
        { policy: policy() }
      )
    ).rejects.toBeInstanceOf(StockAdjustmentPolicyError);

    const b1 = await sqliteStorage.findById<ProductBatch>("product_batches", "b1");
    const b2 = await sqliteStorage.findById<ProductBatch>("product_batches", "b2");
    expect(b1?.stock_qty).toBe(100);
    expect(b2?.stock_qty).toBe(40);
    expect(await sqliteStorage.findAll("stock_transactions")).toHaveLength(0);
    expect(await sqliteStorage.findAll("stock_adjustment_documents")).toHaveLength(0);
  });

  it("parses comma-separated CSV with a validation preview and no silent clamping", async () => {
    const text = [
      "Barcode,Batch,Counted,Reason,Notes",
      "8901001,B-01,95,Damaged,broken strip",
      "9999999,B-01,10,Other,unknown product",
      "8901002,NOPE,5,Other,unknown batch",
      "8901002,D-02,not-a-number,Other,bad qty",
    ].join("\n");

    const [batches, products] = await Promise.all([
      sqliteStorage.findAll<ProductBatch>("product_batches"),
      productsStore.getAllProducts(false),
    ]);
    const result = parseStockAdjustmentCsv(text, batches, products, "physical_count");

    expect(result.summary).toEqual({ totalRows: 4, validCount: 1, invalidCount: 3 });
    expect(result.validLines).toHaveLength(1);
    expect(result.validLines[0]).toMatchObject({
      product_id: "p1",
      batch_id: "b1",
      counted_qty: 95,
      adjustment_qty: -5,
      notes: "broken strip",
    });
    expect(result.invalidRows.map((r) => r.row)).toEqual([3, 4, 5]);
    expect(result.invalidRows[0].error).toContain("not found");
    expect(result.invalidRows[1].error).toContain("Batch");
    expect(result.invalidRows[2].error).toContain("number");
  });

  it("accepts tab-separated spreadsheet pastes and adjustment deltas", async () => {
    const text = ["Product\tBatch\tAdjustment\n8901001\tB-01\t-3", "8901002\tD-02\t2"].join("\n");
    const [batches, products] = await Promise.all([
      sqliteStorage.findAll<ProductBatch>("product_batches"),
      productsStore.getAllProducts(false),
    ]);
    const result = parseStockAdjustmentCsv(text, batches, products, "adjustment");

    expect(result.validLines).toHaveLength(2);
    expect(result.validLines[0].adjustment_qty).toBe(-3);
    expect(result.validLines[1].adjustment_qty).toBe(2);
    expect(result.validLines[0].counted_qty).toBeUndefined();
  });
});
