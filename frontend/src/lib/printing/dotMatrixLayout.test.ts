import { describe, it, expect } from "vitest";
import { dotMatrixRenderer } from "./dotMatrixRenderer";
import { buildDotMatrixDocument } from "./dotMatrixDocument";
import { isPaperWiderThanPrinter, PaperSize } from "./printerManagerService";
import { printingEngine, withPreviewBackdropRemoved } from "./printingEngine";
import type { InvoicePrintData, CreditNotePrintData } from "./printingEngine";

const invoice: InvoicePrintData = {
  invoice_number: "INV/2627/000022",
  invoice_date: "2026-12-31",
  store_name: "Lamstone Healthcare Center",
  store_address: "Main Healthcare Complex, Kerala - 682001",
  store_gstin: "32AAAAA0000A1Z5",
  fssai_no: "10020041000123",
  place_of_supply: "32-Kerala",
  customer_name: "Walk-in Customer",
  payment_mode: "UPI",
  payments: [{ mode: "UPI", amount: 100, reference_no: "REF998877" }],
  balance_due: 51,
  lines: [
    { description: "Paracetamol 500mg Tablet", hsn_code: "30049099", batch_no: "TESTCASH", expiry_date: "2028-12", qty: 1, rate: 28, gst_percent: 12, amount: 27.16 },
    { description: "Dolo 650mg Tablet", hsn_code: "30049099", batch_no: "DL981234", expiry_date: "2029-01", qty: 3, rate: 30, gst_percent: 12, amount: 87.3 },
  ],
  subtotal: 135.11,
  tax_total: 16.21,
  cgst_total: 8.12,
  sgst_total: 8.09,
  round_off: -0.32,
  grand_total: 151,
  terms_and_conditions: "Goods once sold cannot be returned without original cash memo.",
};

const PAPERS: Array<[PaperSize, number]> = [
  ["dot_matrix_6in", 50],
  ["dot_matrix_10in", 80],
  ["dot_matrix_12in", 120],
  ["dot_matrix_15in", 132],
];

const render = (paper: PaperSize, data: any = invoice, docType = "tax_invoice", extra = {}) =>
  buildDotMatrixDocument(docType, data, paper, { printerCarriageColumns: 0, ...extra });

const widest = (text: string) => Math.max(...text.split("\n").map((l) => l.trimEnd().length));

describe("dot matrix layout", () => {
  it.each(PAPERS)("%s lays out at %i columns, and nothing runs past the rules", (paper, cols) => {
    const { text, options } = render(paper);
    expect(options.columns).toBe(cols);
    const rule = text.split("\n").find((l) => l.trim().startsWith("-"))!;
    expect(rule.trim()).toHaveLength(cols);
    expect(widest(text)).toBeLessThanOrEqual(rule.length);
  });

  it.each(PAPERS)("%s keeps batch numbers, words, FSSAI, payment and balance whole", (paper) => {
    const { text } = render(paper);
    for (const whole of ["TESTCASH", "DL981234", "Paracetamol", "Tablet", "10020041000123", "REF998877", "Balance (Credit)", "INV/2627/000022"]) {
      expect(text).toContain(whole);
    }
    expect(text).not.toMatch(/CustomeInv/);
  });

  it("uses the custom paper width", () => {
    expect(render("dot_matrix_custom", invoice, "tax_invoice", { customWidthInches: 6 }).options.columns).toBe(50);
    expect(render("dot_matrix_custom", invoice, "tax_invoice", { customWidthInches: 13 }).options.columns).toBe(120);
  });

  it("shows IGST and cess, not CGST/SGST, on a 12\" inter-state bill", () => {
    const { text } = render("dot_matrix_12in", {
      ...invoice,
      lines: invoice.lines.map((l) => ({ ...l, igst_amount: 1 })),
      cgst_total: 0,
      sgst_total: 0,
      igst_total: 16.21,
      cess_total: 2.5,
    });
    expect(text).toContain("Integrated (IGST)");
    expect(text).toContain("IGST Rate");
    expect(text).toContain("Cess Total");
    expect(text).not.toContain("CGST");
  });

  it.each(PAPERS)("%s repeats its own table heading and numbers each continued page", (paper) => {
    const lines = Array.from({ length: 200 }, (_, i) => ({ ...invoice.lines[1], batch_no: `B${i}` }));
    const pages = render(paper, { ...invoice, lines }).text.split("\x0C");
    expect(pages.length).toBeGreaterThan(2);
    const heading = pages[0].split("\n").find((l) => l.includes("Item Desc"))!;
    expect(pages[1]).toContain(heading);
    expect(pages[1]).toContain("Continued from Page 1 ");
    expect(pages[2]).toContain("Continued from Page 2 ");
  });

  it("keeps a long item name and batch on a credit note", () => {
    const note = {
      return_number: "CN-1",
      return_date: "2026-12-31",
      store_name: "Lamstone",
      customer_name: "Walk-in",
      lines: [{ ...invoice.lines[0], batch_no: "LONGBATCH-000123" }],
      subtotal: 24.25,
      tax_total: 2.91,
      grand_total: 27,
    } as unknown as CreditNotePrintData;
    for (const [paper] of PAPERS) {
      const { text } = render(paper, note, "credit_note");
      expect(text).toContain("Tablet");
      expect(text).toContain("LONGBATCH-000123");
    }
  });

  it("condenses a wide layout only when the carriage cannot hold it, or when asked", () => {
    const condensed = (carriage: number | undefined, cpi?: "10cpi" | "17cpi_condensed") =>
      Array.from(
        dotMatrixRenderer.generateEscPBytes("x\n", { columns: 132, cpi, printerCarriageColumns: carriage })
      ).includes(0x0f);
    expect(condensed(136, "10cpi")).toBe(false);
    expect(condensed(80, "10cpi")).toBe(true);
    expect(condensed(136, "17cpi_condensed")).toBe(true);
    expect(condensed(undefined)).toBe(true);
  });

  it("warns that 12\" and 15\" paper is wider than a 10\" carriage", () => {
    // 10 is the custom width box's default, which must not stand in for a named size.
    for (const paper of ["dot_matrix_12in", "dot_matrix_15in"] as PaperSize[]) {
      expect(isPaperWiderThanPrinter(paper, null, null, 10).isWider).toBe(true);
    }
  });

  it("draws the ruler with no blank rows, numbers ending on their own column", () => {
    const html = dotMatrixRenderer.generateMonospaceHtmlPreview("x\n", { columns: 120 });
    const ruler = html.match(/<div class="ruler-container">.*?<\/div><\/div>/s)![0];
    expect(ruler).not.toContain("\n");
    const tens = ruler.match(/ruler-tens">([^<]*)</)![1];
    expect(tens).toHaveLength(120);
    expect(tens.slice(98, 100)).toBe("10");
  });
});

describe("print preview page", () => {
  const note = {
    return_number: "PRN-1",
    return_date: "2026-12-31",
    store_name: "Lamstone",
    supplier_name: "Southern Drug Distributors",
    lines: [{ ...invoice.lines[0] }],
    subtotal: 24.25,
    tax_total: 2.91,
    grand_total: 27,
  };

  it.each(["debit_note", "credit_note", "purchase_bill", "tax_invoice"])("scales a %s sheet on A5 only", (docType) => {
    const data = docType === "tax_invoice" ? invoice : note;
    const html = (paperSize: PaperSize) => printingEngine.renderDocumentHtml(docType, data, { paperSize });
    expect(html("a5")).toContain(".a4-sheet { zoom:");
    expect(html("a4")).not.toContain(".a4-sheet { zoom:");
  });

  it("removes the backdrop on screen only, and leaves a receipt as it is", () => {
    const sheet = printingEngine.renderDocumentHtml("debit_note", note, { paperSize: "a4" });
    expect(withPreviewBackdropRemoved(sheet)).toContain("@media screen { html, body { background: transparent");
    const receipt = printingEngine.renderDocumentHtml("debit_note", note, { paperSize: "thermal_80mm" });
    expect(withPreviewBackdropRemoved(receipt)).toBe(receipt);
  });
});

describe("return note party names", () => {
  it.each(PAPERS)("%s wraps a long supplier name clear of the column beside it", (paper) => {
    const { text } = render(
      paper,
      {
        return_number: "PRN-1",
        return_date: "2026-12-31",
        store_name: "Lamstone",
        supplier_name: "Southern Drug Distributors and Surgical Agencies Private Limited Ernakulam",
        supplier_gstin: "32AABCS4567M1Z1",
        lines: [invoice.lines[0]],
        subtotal: 24.25,
        tax_total: 2.91,
        grand_total: 27,
      },
      "debit_note"
    );
    expect(text).toContain("Ernakulam");
    expect(text).not.toMatch(/[A-Za-z]GSTIN?:|[A-Za-z]GST:/);
  });
});
