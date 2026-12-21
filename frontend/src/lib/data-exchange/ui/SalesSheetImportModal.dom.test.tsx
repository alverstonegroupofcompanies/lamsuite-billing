import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";

const filed: Record<string, unknown>[] = [];
vi.mock("../salesSheets/salesSheetImporter", async (orig) => {
  const real = await orig<typeof import("../salesSheets/salesSheetImporter")>();
  return {
    ...real,
    loadProductCatalog: async () => [{ id: 11, name: "CROCIN 500", gst: 12, mrp: 20 }],
    loadCustomerDirectory: async () => [{ id: 5, name: "RAVI MEDICALS" }],
  };
});
vi.mock("../../data/serverDocuments", () => ({
  saveDocument: async (c: { payload: Record<string, unknown> }) => {
    filed.push(c.payload);
    return { kind: "invoice", id: filed.length, number: `INV-${filed.length}`, state: "saved", raw: { grand_total: 123.4 } };
  },
}));
vi.mock("../../data/serverMasters", () => ({
  listProducts: async () => [],
  listParties: async () => [],
  saveProduct: async () => ({ id: 99, raw: {} }),
  saveParty: async () => ({ id: 98, raw: {} }),
  masterWriteKey: (p: string) => p,
}));
vi.mock("../../data/serverSearch", () => ({ searchProducts: async () => [] }));

import { SalesSheetImportModal } from "./SalesSheetImportModal";

afterEach(cleanup);

describe("SalesSheetImportModal", () => {
  it("reads a flat CSV, proposes matches, and files it through invoice.create", async () => {
    const csv = ["Invoice No,Date,Customer,Item,Qty,Price,GST %", "A1,05-08-2026,Ravi Medicals,Crocin 500,2,10,12", "A1,05-08-2026,Ravi Medicals,New Thing,1,20,12"].join("\n");
    const { container } = render(<SalesSheetImportModal isOpen onClose={() => {}} />);
    const input = container.querySelector('input[type="file"]') as HTMLInputElement;
    fireEvent.change(input, { target: { files: [new File([csv], "sales.csv", { type: "text/csv" })] } });

    await waitFor(() => expect(screen.getByText(/Invoices \(1\/1\)/)).toBeTruthy());
    fireEvent.click(screen.getByText(/Products \(2\)/));
    expect(screen.getByText("Crocin 500")).toBeTruthy();
    expect(screen.getByText("New Thing")).toBeTruthy();

    fireEvent.click(screen.getByText(/Invoices \(1\/1\)/));
    fireEvent.click(screen.getByText("Import 1 invoices"));
    fireEvent.click(screen.getByText("Yes, import"));

    await waitFor(() => expect(screen.getByText(/1 invoice\(s\) filed/)).toBeTruthy());
    expect(filed).toHaveLength(1);
    expect(filed[0]).toMatchObject({ customer_id: 5, tax_mode: "exclusive", invoice_date: "2026-08-05", idempotency_key: "sheetimp:A1:2026-08-05" });
    const items = filed[0].items as Array<Record<string, unknown>>;
    expect(items.map((i) => i.product_id)).toEqual([11, 99]);
  });
});
