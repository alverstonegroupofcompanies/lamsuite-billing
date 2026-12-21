import { describe, expect, it } from "vitest";
import { strToU8, zipSync } from "fflate";
import { readDelimited, readXlsx, type Cell } from "./workbookReader";
import { parseWorkbook } from "./sheetParser";
import { NameIndex, normName, similarity } from "./nameMatching";
import { buildInvoicePayload } from "./salesSheetImporter";

const d = (y: number, m: number, day: number) => new Date(Date.UTC(y, m - 1, day));

/** The shape of the owner's own workbook: label block on top, table, footer. */
function invoiceSheet(extraCols: boolean): Cell[][] {
  const head: Cell[] = extraCols
    ? ["SL", "HSN", "Product Name ", "MRP", "QTY", "BATCH", "EXPIRY", "TAX", "LESS TAX", "RATE", "TOTAL"]
    : ["SL", "HSN", "Product Name ", "Qty", "MRP", "TAX", "LESS TAX", "RATE", "SELLING RATE", "Total"];
  const line = (n: number, name: string): Cell[] =>
    extraCols
      ? [n, 9619, name, 99, 4, "B01", d(2029, 8, 12), 5, 94.05, 89.5, 358]
      : [n, null, name, 4, 99, 5, 94.05, 89.5, 85, 358];
  const blank = (): Cell[] => [];
  return [
    blank(), blank(),
    ["Lamstone Health Care Pvt Ltd"],
    [null, null, null, "Invoice No", "LHC-1", null, null, null, null, "BILLING TO"],
    [null, null, null, "Invoice Date:", d(2026, 7, 15), null, null, null, null, "ALVERSTONE DRUG HOUSE"],
    [null, null, null, "Date of supply", null, null, null, null, null, "AK BUILDING  Contact No - 9746397686"],
    head,
    line(1, "PONDS POWDER 200 GM"),
    line(2, "PONDS SANDAL 80 GM"),
    [3],
    ["OUR BANK DETAILS", null, null, null, null, null, null, null, null, "Sub Total ", 716],
    [null, null, null, null, null, null, null, null, null, "Total GST ", 35.8],
    [null, null, null, null, null, null, null, null, null, "Grand Total ", 752],
  ];
}

describe("sheet parser", () => {
  it("reads either column order and picks RATE over SELLING RATE", () => {
    for (const extra of [false, true]) {
      const out = parseWorkbook({ fileName: "a", sheets: [{ name: "MULLERIA 15-07-26", rows: invoiceSheet(extra) }] });
      expect(out.bills).toHaveLength(1);
      const b = out.bills[0];
      expect(b.invoiceNo).toBe("LHC-1");
      expect(b.date).toBe("2026-07-15");
      expect(b.customerName).toBe("ALVERSTONE DRUG HOUSE");
      expect(b.lines).toHaveLength(2);
      expect(b.lines[0]).toMatchObject({ product: "PONDS POWDER 200 GM", qty: 4, rate: 89.5, gst: 5, mrp: 99 });
      expect(b.sheetTotals).toMatchObject({ sub: 716, gst: 35.8, grand: 752 });
      if (extra) expect(b.lines[0]).toMatchObject({ batch: "B01", expiry: "2029-08-12" });
    }
  });

  it("does not take a neighbouring block's text as a blank invoice number", () => {
    const rows = invoiceSheet(true);
    rows[3] = [null, null, null, "Invoice No", null, null, null, null, null, "SYNDIA MEDICALS"];
    const [b] = parseWorkbook({ fileName: "a", sheets: [{ name: "X", rows }] }).bills;
    expect(b.invoiceNo).toBeNull();
  });

  it("lets a heading be re-read as another role", () => {
    const rows = invoiceSheet(false);
    const [b] = parseWorkbook({ fileName: "a", sheets: [{ name: "X", rows }] }, { "selling rate": "rate", rate: "ignore" }).bills;
    expect(b.lines[0].rate).toBe(85);
  });

  it("groups a flat CSV by its invoice-number column", () => {
    const csv = [
      "Invoice No,Date,Customer,Item,Qty,Price,GST %",
      "A1,05-08-2026,Ravi,Crocin,2,10,12",
      "A1,05-08-2026,Ravi,Dolo,1,20,12",
      "A2,06/08/2026,Sita,Crocin,3,10,12",
    ].join("\n");
    const out = parseWorkbook(readDelimited(csv, "sales.csv"));
    expect(out.bills.map((b) => [b.invoiceNo, b.customerName, b.date, b.lines.length])).toEqual([
      ["A1", "Ravi", "2026-08-05", 2],
      ["A2", "Sita", "2026-08-06", 1],
    ]);
  });

  it("skips a sheet with no product/quantity table and flags a missing date", () => {
    const out = parseWorkbook({ fileName: "a", sheets: [{ name: "Notes", rows: [["hello", "world"]] }, { name: "Plain", rows: [["Item", "Qty", "Rate"], ["Soap", 1, 5]] }] });
    expect(out.skipped.map((s) => s.sheet)).toEqual(["Notes"]);
    expect(out.bills[0].date).toBeNull();
    expect(out.bills[0].issues.join(" ")).toMatch(/No invoice date/);
  });
});

describe("xlsx reader", () => {
  it("reads strings, numbers and dates from a minimal workbook", () => {
    const files = {
      "xl/workbook.xml": strToU8(`<workbook><sheets><sheet name="S &amp; 1" sheetId="1" r:id="rId1"/></sheets></workbook>`),
      "xl/_rels/workbook.xml.rels": strToU8(`<Relationships><Relationship Id="rId1" Target="worksheets/sheet1.xml"/></Relationships>`),
      "xl/sharedStrings.xml": strToU8(`<sst><si><t>Item</t></si><si><t>Soap</t></si></sst>`),
      "xl/styles.xml": strToU8(`<styleSheet><cellXfs><xf numFmtId="0"/><xf numFmtId="14"/></cellXfs></styleSheet>`),
      "xl/worksheets/sheet1.xml": strToU8(
        `<worksheet><sheetData><row r="2"><c r="B2" t="s"><v>0</v></c><c r="C2" s="1"><v>46218</v></c></row><row r="3"><c r="B3" t="s"><v>1</v></c><c r="C3"><v>12.5</v></c></row></sheetData></worksheet>`,
      ),
    };
    const wb = readXlsx(zipSync(files), "t.xlsx");
    expect(wb.sheets[0].name).toBe("S & 1");
    expect(wb.sheets[0].rows[1][1]).toBe("Item");
    expect((wb.sheets[0].rows[1][2] as Date).toISOString().slice(0, 10)).toBe("2026-07-15");
    expect(wb.sheets[0].rows[2][2]).toBe(12.5);
  });
});

describe("name matching", () => {
  it("normalises units and ranks near spellings, keeping sizes apart", () => {
    expect(normName("PONDS PINK LILLY 80GM")).toBe(normName("Ponds pink lilly 80 gm"));
    const index = new NameIndex([
      { id: 1, name: "SEBA MED FRESH SHOWER 200ML" },
      { id: 2, name: "PONDS SANDAL 80 GM" },
      { id: 3, name: "PONDS SANDAL 200 GM" },
    ]);
    expect(index.rank("SEB MED FRESH SHOWER 200ML")[0].item.id).toBe(1);
    expect(index.rank("PONDS SANDAL 80 GM")[0]).toMatchObject({ score: 1 });
    expect(similarity("PONDS SANDAL 80 GM", "PONDS SANDAL 200 GM")).toBeLessThan(0.8);
  });
});

describe("invoice payload", () => {
  it("files before-GST prices, the sheet's GST, batch, and an idempotency key", () => {
    const [bill] = parseWorkbook({ fileName: "a", sheets: [{ name: "X 15-07-26", rows: invoiceSheet(true) }] }).bills;
    const payload = buildInvoicePayload(
      { bill, date: "2026-07-15", customerName: "ALVERSTONE" },
      (l) => (l.product.startsWith("PONDS POWDER") ? { id: 7, name: "PONDS POWDER 200GM" } : null),
      { id: 9, name: "ALVERSTONE" },
      { payment: "credit", useSheetGst: true, fallbackDate: null },
      "sheetimp:LHC-1:2026-07-15",
    )!;
    expect(payload).toMatchObject({ tax_mode: "exclusive", customer_id: 9, idempotency_key: "sheetimp:LHC-1:2026-07-15", paid_amount: 0, payments: [] });
    expect(payload.items).toEqual([expect.objectContaining({ product_id: 7, qty: 4, unit_price: 89.5, gst_percent: 5, batch_no: "B01", expiry_date: "2029-08-12" })]);
  });
});
