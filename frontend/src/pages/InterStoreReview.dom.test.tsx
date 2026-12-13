import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import React from "react";
import { configure, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter, Route, Routes, useLocation } from "react-router-dom";
import { InterStoreReviewPage } from "./InterStoreReviewPage";
import { productsStore, type ProductItem } from "../lib/masters/productsStore";
import { shortcutDispatcher } from "../lib/keyboard/shortcutDispatcher";
import { memoryCache } from "../lib/data/memoryCache";

/**
 * Inter-store trading, buyer review: the seller's snapshot, mapping a line to
 * this store's catalog, the accept/reject decision in base units, and the
 * server's totals comparison for the purchase it will file.
 */

configure({ asyncUtilTimeout: 5000 });
Element.prototype.scrollIntoView = vi.fn();

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

function sellerLine(overrides: Record<string, unknown> = {}) {
  return {
    id: 9001,
    seller_product_id: 55,
    seller_product_name: "Dolo 650 Tablet",
    seller_barcode: "8901234500011",
    seller_hsn: "30049099",
    batch_no: "DL-B1",
    expiry_date: "2027-12-31",
    mfg_date: null,
    mrp: 32,
    qty: 2,
    free_qty: 0,
    loose_qty: 0,
    free_loose_qty: 0,
    units_per_pack: 15,
    unit_name: "STRIP",
    sub_unit_name: "TABLET",
    unit_price: 30,
    discount_percent: 0,
    discount_amount: 0,
    gst_percent: 12,
    cess_percent: 0,
    taxable_amount: 60,
    tax_amount: 7.2,
    total_amount: 67.2,
    buyer_product_id: null,
    buyer_product: null,
    mapping_source: null,
    accepted_qty: null,
    rejected_qty: null,
    reject_reason: null,
    conversion_note: null,
    ...overrides,
  };
}

function mappedLine() {
  return sellerLine({
    id: 9002,
    seller_product_id: 56,
    seller_product_name: "QA Syrup 100ml",
    seller_barcode: "8909000000099",
    seller_hsn: "30049011",
    batch_no: "SY-B1",
    qty: 1,
    units_per_pack: 1,
    unit_name: "BOTTLE",
    sub_unit_name: "ML",
    unit_price: 100,
    taxable_amount: 100,
    tax_amount: 12,
    total_amount: 112,
    buyer_product_id: 78,
    buyer_product: { id: 78, name: "QA Syrup (Our)", barcode: "8909000000099", units_per_pack: 1, mrp: 120, gst_percent: 12 },
    mapping_source: "barcode",
  });
}

function doc(overrides: Record<string, unknown> = {}) {
  return {
    id: 501,
    kind: "invoice",
    status: "received",
    link_id: 11,
    seller_store: { id: 7, name: "Seller Mart" },
    buyer_store: { id: 1, name: "Our Store" },
    seller_invoice_number: "INV/2627/08801",
    seller_invoice_date: "2026-12-12",
    seller_subtotal: 160,
    seller_tax_total: 19.2,
    seller_grand_total: 179.2,
    buyer_purchase_number: null,
    buyer_grand_total: null,
    mismatch_paise: null,
    mismatch_reason: null,
    reject_reason: null,
    cancel_reason: null,
    sent_at: new Date().toISOString(),
    received_at: new Date().toISOString(),
    decided_at: null,
    posted_at: null,
    cancelled_at: null,
    lines_count: 2,
    unmapped_lines_count: 1,
    ...overrides,
  };
}

function payload(overrides: Record<string, unknown> = {}) {
  return {
    document_id: 501,
    status: "received",
    supplier: { id: 31, name: "Seller Mart", gstin: "29ABCDE1234F1Z5", state_code: "29" },
    supplier_gstin: "29ABCDE1234F1Z5",
    invoice_number: "INV/2627/08801",
    invoice_date: "2026-12-12",
    payment_type: "credit",
    place_of_supply: "29-Karnataka",
    lines: [],
    unmapped_lines: [{ line_id: 9001, name: "Dolo 650 Tablet" }],
    charges: [],
    missing_charge_heads: [],
    seller_totals: { subtotal: 160, tax_total: 19.2, grand_total: 179.2 },
    buyer_preview: {
      subtotal: 160,
      tax_total: 19.2,
      cgst_total: 9.6,
      sgst_total: 9.6,
      igst_total: 0,
      round_off: 0,
      grand_total: 179.2,
      is_interstate: false,
    },
    mismatch_paise: 0,
    mismatch_tolerance_paise: 0,
    mismatch_reason_required: false,
    ...overrides,
  };
}

const BUYER_PRODUCT = {
  id: "77",
  name: "Dolo 650 15s (Our)",
  barcode: "8901234500011",
  hsn_sac_code: "30049099",
  mrp: 32,
  sel_rate: 32,
  gst_percent: 12,
  units_per_pack: 15,
  is_active: true,
} as ProductItem;

interface RecordedCall {
  method: string;
  path: string;
  body: Record<string, any> | null;
  idempotencyKey: string | null;
}

interface ReviewServer {
  calls: RecordedCall[];
  document: Record<string, any>;
  lines: Record<string, any>[];
  install(): void;
}

function reviewServer(options: { document?: Record<string, any>; lines?: Record<string, any>[]; payload?: Record<string, any> } = {}): ReviewServer {
  const state = {
    document: options.document ?? doc(),
    lines: options.lines ?? [sellerLine(), mappedLine()],
  };
  const calls: RecordedCall[] = [];
  const fetchMock = vi.fn(async (input: RequestInfo | URL, init: RequestInit = {}) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : (input as Request).url;
    const parsed = new URL(url, "http://localhost");
    const path = parsed.pathname;
    const method = String(init.method ?? "GET").toUpperCase();
    const body = typeof init.body === "string" ? JSON.parse(init.body) : null;
    calls.push({
      method,
      path,
      body,
      idempotencyKey: (init.headers as Record<string, string> | undefined)?.["X-Idempotency-Key"] ?? null,
    });

    if (path === "/api/inter-store/documents/501" && method === "GET") {
      return json({ document: state.document, lines: state.lines });
    }
    if (path === "/api/inter-store/documents/501/purchase-payload" && method === "GET") {
      return json(options.payload ?? payload());
    }
    if (path === "/api/inter-store/documents/501/map" && method === "POST") {
      for (const pick of body?.lines ?? []) {
        const line = state.lines.find((l) => l.id === pick.line_id);
        if (!line) return json({ message: "Unknown line." }, 422);
        if (Number(pick.buyer_product_id) !== 77) {
          return json({ message: "Product is not in this store's catalog." }, 422);
        }
        line.buyer_product_id = 77;
        line.buyer_product = { id: 77, name: BUYER_PRODUCT.name, barcode: BUYER_PRODUCT.barcode, units_per_pack: 15, mrp: 32, gst_percent: 12 };
        line.mapping_source = "manual";
        line.conversion_note = pick.conversion_note ?? null;
      }
      state.document = { ...state.document, unmapped_lines_count: state.lines.filter((l) => !l.buyer_product_id).length };
      return json({ document: state.document, lines: state.lines });
    }
    if (path === "/api/inter-store/documents/501/decide" && method === "POST") {
      if (body?.decision === "accept_all") {
        const unmapped = state.lines.filter((l) => !l.buyer_product_id);
        if (unmapped.length > 0) {
          return json({ message: "Every line must be mapped before accepting." }, 422);
        }
        state.document = { ...state.document, status: "accepted" };
      } else if (body?.decision === "reject") {
        if (!body?.reason) return json({ message: "A reason is required." }, 422);
        state.document = { ...state.document, status: "rejected", reject_reason: body.reason };
      } else if (body?.decision === "partial") {
        const anyReduced = (body.lines ?? []).some((pick: Record<string, any>) => {
          const line = state.lines.find((l) => l.id === pick.line_id);
          const base = line ? (line.qty + line.free_qty) * line.units_per_pack + line.loose_qty + line.free_loose_qty : 0;
          return Number(pick.accepted_qty) < base;
        });
        state.document = { ...state.document, status: anyReduced ? "partially_accepted" : "accepted" };
      }
      return json({ document: state.document });
    }
    return json({ success: true });
  });

  return {
    calls,
    get document() {
      return state.document;
    },
    lines: state.lines,
    install() {
      vi.stubGlobal("fetch", fetchMock);
    },
  };
}

const PurchaseHandoff: React.FC = () => {
  const location = useLocation();
  const id = (location.state as { interStoreDocumentId?: number } | null)?.interStoreDocumentId;
  return <div>Purchase entry for document {id}</div>;
};

function renderReview() {
  return render(
    <MemoryRouter initialEntries={["/inter-store/501"]}>
      <Routes>
        <Route path="/inter-store/:id" element={<InterStoreReviewPage />} />
        <Route path="/purchases" element={<PurchaseHandoff />} />
      </Routes>
    </MemoryRouter>
  );
}

describe("inter-store review", () => {
  beforeEach(() => {
    memoryCache.clear();
    localStorage.clear();
  });

  afterEach(() => {
    shortcutDispatcher.uninstall();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("shows the seller's line snapshot, the unmapped affordance and the mapping source tag", async () => {
    reviewServer().install();
    renderReview();

    expect(await screen.findByText("Dolo 650 Tablet")).toBeInTheDocument();
    expect(screen.getByText("8901234500011 · HSN 30049099")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Unmapped — map product/ })).toBeInTheDocument();
    expect(screen.getByText("QA Syrup (Our)")).toBeInTheDocument();
    expect(screen.getByText("barcode")).toBeInTheDocument();
    // 2 packs of 15 = 30 base units, defaulted into the accepted cell.
    expect(screen.getByLabelText("Accepted base units for Dolo 650 Tablet")).toHaveValue(30);
    expect(screen.getByText("of 30")).toBeInTheDocument();
  });

  it("maps a line through the map endpoint and refreshes the lines", async () => {
    vi.spyOn(productsStore, "searchProducts").mockResolvedValue([BUYER_PRODUCT]);
    const server = reviewServer();
    server.install();
    renderReview();

    fireEvent.click(await screen.findByRole("button", { name: /Unmapped — map product/ }));
    expect(await screen.findByText("Map Product — Dolo 650 Tablet")).toBeInTheDocument();

    fireEvent.change(screen.getByLabelText("Search this store's products"), { target: { value: "dolo" } });
    fireEvent.click(await screen.findByRole("button", { name: /Dolo 650 15s \(Our\)/ }));
    fireEvent.change(screen.getByLabelText("Conversion note (optional)"), { target: { value: "same pack" } });
    fireEvent.click(screen.getByRole("button", { name: "Save mapping" }));

    await waitFor(() => expect(screen.queryByText("Map Product — Dolo 650 Tablet")).toBeNull());
    const maps = server.calls.filter((c) => c.method === "POST" && c.path === "/api/inter-store/documents/501/map");
    expect(maps).toHaveLength(1);
    expect(maps[0].body).toMatchObject({
      lines: [{ line_id: 9001, buyer_product_id: 77, conversion_note: "same pack" }],
    });
    expect(maps[0].idempotencyKey).toMatch(/^ist_map_/);
    expect(await screen.findByText("Dolo 650 15s (Our)")).toBeInTheDocument();
    expect(screen.getByText("manual")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Unmapped — map product/ })).toBeNull();
  });

  it("prefills Create product from the seller's snapshot", async () => {
    vi.spyOn(productsStore, "searchProducts").mockResolvedValue([]);
    reviewServer().install();
    renderReview();

    fireEvent.click(await screen.findByRole("button", { name: /Unmapped — map product/ }));
    fireEvent.click(await screen.findByRole("button", { name: /Create product/ }));

    expect(await screen.findByLabelText("Product / Brand Name *")).toHaveValue("Dolo 650 Tablet");
    expect(screen.getByLabelText("Barcode / SKU (Optional)")).toHaveValue("8901234500011");
    expect(screen.getByLabelText("HSN Code")).toHaveValue("30049099");
    expect(screen.getByLabelText("MRP (₹)")).toHaveValue(32);
    expect(screen.getByLabelText("Pack Size (Loose Qty)")).toHaveValue(15);
    expect(screen.getByLabelText("GST Slab (%)")).toHaveValue("12");
  });

  it("surfaces the store's 422 with the unmapped lines when accept-all is refused", async () => {
    const server = reviewServer();
    server.install();
    renderReview();

    fireEvent.click(await screen.findByRole("button", { name: "Accept all" }));

    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("Every line must be mapped before accepting.");
    expect(alert).toHaveTextContent("Unmapped lines: Dolo 650 Tablet");
    expect(server.calls.filter((c) => c.path.endsWith("/decide"))).toHaveLength(1);
  });

  it("requires a reason to reject, then sends the rejection with it", async () => {
    const server = reviewServer();
    server.install();
    renderReview();

    fireEvent.click(await screen.findByRole("button", { name: "Reject" }));
    expect(await screen.findByText("Reject INV/2627/08801")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Reject document" }));
    expect(await screen.findByText("A reason is required to reject this document.")).toBeInTheDocument();
    expect(server.calls.filter((c) => c.path.endsWith("/decide"))).toHaveLength(0);

    fireEvent.change(screen.getByLabelText("Reason (required)"), { target: { value: "Not our supplier" } });
    fireEvent.click(screen.getByRole("button", { name: "Reject document" }));

    await waitFor(() => expect(screen.queryByText("Reject INV/2627/08801")).toBeNull());
    const decides = server.calls.filter((c) => c.path.endsWith("/decide"));
    expect(decides).toHaveLength(1);
    expect(decides[0].body).toMatchObject({ decision: "reject", reason: "Not our supplier" });
    expect(await screen.findByText("rejected")).toBeInTheDocument();
  });

  it("refuses a reduced quantity without a reason before calling the store", async () => {
    const server = reviewServer();
    server.install();
    renderReview();

    const qty = await screen.findByLabelText("Accepted base units for Dolo 650 Tablet");
    fireEvent.change(qty, { target: { value: "10" } });
    fireEvent.click(screen.getByRole("button", { name: "Save decision" }));

    expect(await screen.findByRole("alert")).toHaveTextContent("a reason is required for the refused quantity");
    expect(server.calls.filter((c) => c.path.endsWith("/decide"))).toHaveLength(0);
  });

  it("sends a partial decision in base units with per-line and overall reasons", async () => {
    const server = reviewServer();
    server.install();
    renderReview();

    const qty = await screen.findByLabelText("Accepted base units for Dolo 650 Tablet");
    fireEvent.change(qty, { target: { value: "10" } });
    fireEvent.change(screen.getByLabelText("Refusal reason for Dolo 650 Tablet"), {
      target: { value: "Damaged strips" },
    });
    fireEvent.change(screen.getByLabelText(/Overall reason/), { target: { value: "Short supply" } });
    fireEvent.click(screen.getByRole("button", { name: "Save decision" }));

    await waitFor(() => {
      const decides = server.calls.filter((c) => c.path.endsWith("/decide"));
      expect(decides).toHaveLength(1);
      expect(decides[0].body).toMatchObject({
        decision: "partial",
        reason: "Short supply",
        lines: [
          { line_id: 9001, accepted_qty: 10, reject_reason: "Damaged strips" },
          { line_id: 9002, accepted_qty: 1 },
        ],
      });
      expect(decides[0].idempotencyKey).toMatch(/^ist_decide_/);
    });
    expect(await screen.findByText("partially accepted")).toBeInTheDocument();
  });

  it("shows the totals comparison as a match, with the CGST/SGST breakdown", async () => {
    reviewServer().install();
    renderReview();

    expect(await screen.findByText("Matches the sales invoice")).toBeInTheDocument();
    expect(screen.getByText("CGST ₹9.60 · SGST ₹9.60")).toBeInTheDocument();
    expect(screen.getAllByText("₹179.20").length).toBeGreaterThan(0);
    expect(screen.queryByText(/mismatch reason will be required/)).toBeNull();
  });

  it("shows a signed difference, the reason-required notice and missing charge heads", async () => {
    reviewServer({
      payload: payload({
        mismatch_paise: -1250,
        mismatch_reason_required: true,
        missing_charge_heads: ["FREIGHT", "LOADING"],
        buyer_preview: {
          subtotal: 150,
          tax_total: 16.7,
          cgst_total: 0,
          sgst_total: 0,
          igst_total: 16.7,
          round_off: 0,
          grand_total: 166.7,
          is_interstate: true,
        },
      }),
    }).install();
    renderReview();

    expect(await screen.findByText("Difference: -₹12.50")).toBeInTheDocument();
    expect(screen.getByText("IGST ₹16.70")).toBeInTheDocument();
    expect(screen.getByText("A mismatch reason will be required when posting this purchase.")).toBeInTheDocument();
    expect(screen.getByText(/Create these charge heads in Masters before posting: FREIGHT, LOADING/)).toBeInTheDocument();
  });

  it("banners a return request with the seller's reason and still allows review", async () => {
    reviewServer({
      document: doc({ kind: "return_request", cancel_reason: "Damaged in transit" }),
    }).install();
    renderReview();

    expect(await screen.findByText("Return requested by seller — reason: Damaged in transit")).toBeInTheDocument();
    expect(screen.getByText("Dolo 650 Tablet")).toBeInTheDocument();
  });

  it("hands an accepted document to the purchases screen with its id in router state", async () => {
    reviewServer({ document: doc({ status: "accepted", unmapped_lines_count: 0 }) }).install();
    renderReview();

    fireEvent.click(await screen.findByRole("button", { name: "Create purchase" }));
    expect(await screen.findByText("Purchase entry for document 501")).toBeInTheDocument();
  });

  it("binds Alt+A to accept all, Alt+X to the reject dialog and Enter to mapping on the selected line", async () => {
    shortcutDispatcher.install();
    const server = reviewServer({
      lines: [sellerLine({ buyer_product_id: 78, buyer_product: { id: 78, name: "Dolo (Our)", barcode: "8901234500011", units_per_pack: 15, mrp: 32, gst_percent: 12 }, mapping_source: "saved" }), mappedLine()],
    });
    server.install();
    renderReview();

    await screen.findByText("Dolo 650 Tablet");

    // Alt+X opens the reject dialog; Escape closes it without a write.
    fireEvent.keyDown(window, { key: "X", altKey: true });
    expect(await screen.findByText("Reject INV/2627/08801")).toBeInTheDocument();
    fireEvent.keyDown(window, { key: "Escape" });
    await waitFor(() => expect(screen.queryByText("Reject INV/2627/08801")).toBeNull());
    expect(server.calls.filter((c) => c.path.endsWith("/decide"))).toHaveLength(0);

    // Enter opens mapping on the selected (first) line.
    fireEvent.keyDown(window, { key: "Enter" });
    expect(await screen.findByText("Map Product — Dolo 650 Tablet")).toBeInTheDocument();
    fireEvent.keyDown(window, { key: "Escape" });
    await waitFor(() => expect(screen.queryByText("Map Product — Dolo 650 Tablet")).toBeNull());

    // Alt+A accepts every mapped line.
    fireEvent.keyDown(window, { key: "A", altKey: true });
    await waitFor(() => {
      const decides = server.calls.filter((c) => c.path.endsWith("/decide"));
      expect(decides).toHaveLength(1);
      expect(decides[0].body).toMatchObject({ decision: "accept_all" });
    });
    expect(await screen.findByRole("button", { name: "Create purchase" })).toBeInTheDocument();
  });
  it("IST-017: the whole review runs from the keyboard — map, accept, create purchase", async () => {
    shortcutDispatcher.install();
    vi.spyOn(productsStore, "searchProducts").mockResolvedValue([BUYER_PRODUCT]);
    const server = reviewServer();
    server.install();
    renderReview();
    await screen.findByText("Dolo 650 Tablet");

    // Enter opens the mapping popup on the selected (unmapped) line.
    fireEvent.keyDown(window, { key: "Enter" });
    const search = await screen.findByLabelText("Search this store's products");
    fireEvent.change(search, { target: { value: "dolo" } });
    await screen.findByRole("button", { name: /Dolo 650 15s \(Our\)/ });
    // Enter picks the highlighted result, Ctrl+Enter saves the mapping.
    fireEvent.keyDown(search, { key: "Enter" });
    fireEvent.keyDown(screen.getByLabelText("Map product"), { key: "Enter", ctrlKey: true });
    await waitFor(() => expect(server.calls.filter((c) => c.path.endsWith("/map"))).toHaveLength(1));
    await waitFor(() => expect(screen.queryByText("Map Product — Dolo 650 Tablet")).toBeNull());

    // Alt+A accepts, then Alt+P opens the prefilled purchase entry.
    fireEvent.keyDown(window, { key: "A", altKey: true });
    await screen.findByRole("button", { name: "Create purchase" });
    fireEvent.keyDown(window, { key: "P", altKey: true });
    expect(await screen.findByText("Purchase entry for document 501")).toBeInTheDocument();
  });
});