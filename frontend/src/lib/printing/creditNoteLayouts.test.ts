import { describe, expect, it } from "vitest";
import { calculateHsnSummary, printingEngine, type InvoicePrintData } from "./printingEngine";
import { dotMatrixRenderer } from "./dotMatrixRenderer";

const creditNote = {
  store_name: "LamStone Healthcare Center",
  invoice_number: "SRN/2627/000005",
  invoice_date: "2026-12-30",
  document_title: "CREDIT NOTE",
  customer_name: "Ravi Test",
  lines: [{ description: "Dolo 650mg Tablet", hsn_code: "30049099", qty: 15, rate: 2, gst_percent: 12, amount: 30 }],
  subtotal: 26.79,
  tax_total: 3.21,
  round_off: 0,
  grand_total: 30,
  payment_mode: "Cash",
  payments: [{ mode: "Cash", amount: 30 }],
  terms_and_conditions: "Goods once sold cannot be returned.",
} as InvoicePrintData;

const saleWording = /Grand Total|GRAND TOTAL|Paid via|Goods once sold|TERMS|\(Paid\)/i;

describe("credit note wording on every paper size", () => {
  it.each(["a4", "a5", "half_a4", "thermal_80mm"] as const)("%s", (paperSize) => {
    const html = printingEngine.generateInvoiceHtml(creditNote, { paperSize });
    // What the paper shows: no comments, tags or class names.
    const body = html.slice(html.indexOf("<body")).replace(/<!--[\s\S]*?-->/g, "").replace(/<[^>]*>/g, " ");
    expect(body).toMatch(/Credit Amount/i);
    expect(body).toContain("Refund");
    expect(body).not.toMatch(saleWording);
  });

  it.each([60, 80, 120, 132])("dot matrix %i columns", (columns) => {
    const text = dotMatrixRenderer.renderInvoice(creditNote, { columns });
    expect(text).toContain("CREDIT AMOUNT");
    // Only the narrow layouts list the tenders.
    if (columns <= 80) expect(text).toContain("Refunded via Cash");
    expect(text).not.toMatch(saleWording);
  });

  it("splits the tax so CGST and SGST add back to what was charged", () => {
    const [row] = calculateHsnSummary(creditNote.lines);
    expect([row.cgstAmount, row.sgstAmount, row.totalTax]).toEqual([1.61, 1.6, 3.21]);
  });

  it.each([120, 132])("shows the pre-tax value of a tax-inclusive line at %i columns", (columns) => {
    const text = dotMatrixRenderer.renderInvoice(creditNote, { columns });
    expect(text).toContain("26.79");
    expect(text).not.toContain("26.40");
  });

  it("keeps an 8-digit HSN code whole on 6 inch paper", () => {
    expect(dotMatrixRenderer.renderInvoice(creditNote, { columns: 50 })).toMatch(/30049099 +26\.79/);
  });

  it("prints Half-A4 on a 210 x 148mm page, through both print routes", () => {
    for (const bytes of [
      printingEngine.generateInvoicePdf(creditNote, { paperSize: "half_a4" }),
      printingEngine.renderDocumentPdf("tax_invoice", creditNote, { paperSize: "half_a4" }),
    ]) {
      const [, w, h] = new TextDecoder("latin1").decode(bytes).match(/\/MediaBox \[0 0 ([\d.]+) ([\d.]+)\]/)!;
      expect(Number(w)).toBeCloseTo(595.3, 0);
      expect(Number(h)).toBeCloseTo(419.5, 0);
    }
  });

  it("carries a long bill over to further half pages", () => {
    const long = { ...creditNote, lines: Array.from({ length: 40 }, () => creditNote.lines[0]) };
    const pdf = new TextDecoder("latin1").decode(printingEngine.generateInvoicePdf(long, { paperSize: "half_a4" }));
    expect(pdf.match(/\/MediaBox/g)!.length).toBeGreaterThan(1);
  });

  it("makes an A5 PDF on an A5 page", () => {
    const pdf = new TextDecoder("latin1").decode(printingEngine.generateInvoicePdf(creditNote, { paperSize: "a5" }));
    const [, w, h] = pdf.match(/\/MediaBox \[0 0 ([\d.]+) ([\d.]+)\]/)!;
    expect(Number(w)).toBeCloseTo(419.5, 0);
    expect(Number(h)).toBeLessThanOrEqual(595.5);
  });
});
