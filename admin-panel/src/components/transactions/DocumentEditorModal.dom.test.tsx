import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { render, screen, cleanup } from "@testing-library/react";
import { DocumentEditorModal } from "./DocumentEditorModal";

beforeEach(() => {
  vi.spyOn(global, "fetch").mockImplementation((async () =>
    new Response(JSON.stringify({ data: [] }), {
      status: 200,
      headers: { "content-type": "application/json" },
    })) as typeof fetch);
});
afterEach(cleanup);

const quotation = (items: object[]) => ({ id: 5, invoice_number: "QT-1", items });

describe("DocumentEditorModal preview", () => {
  it("prices loose tablets as their share of the pack, as the server will", () => {
    render(
      <DocumentEditorModal
        kind="quotation"
        storeId={1}
        doc={quotation([
          { product_name: "Dolo", qty: 1, loose_qty: 5, units_per_pack: 15, unit_price: 30, gst_percent: 0 },
          { product_name: "Crocin", qty: 0, loose_qty: 3, units_per_pack: 10, unit_price: 70, gst_percent: 0 },
        ])}
        onClose={() => {}}
        onSaved={() => {}}
      />
    );

    const rows = screen.getAllByRole("row");
    expect(rows.some((r) => /40\.00/.test(r.textContent || ""))).toBe(true);
    expect(rows.some((r) => /21\.00/.test(r.textContent || ""))).toBe(true);
  });
});
