import type { Cell, SheetGrid, WorkbookGrid } from "./workbookReader";

/**
 * Turns "a sheet that looks like an invoice" into structured bills without a fixed template.
 *
 * Nothing is read by column letter or row number. A sheet is understood by what its cells SAY:
 *  - the table is the row whose cells name a product and a quantity (whatever else it names);
 *  - each table column gets a role from its heading, by synonym, and the person can re-assign any
 *    heading on the screen, which re-reads every sheet with the same heading;
 *  - the invoice number, date and customer are found by their labels above the table, wherever the
 *    label sits and whichever cell beside or below it holds the value;
 *  - a flat file (one row per line, with invoice / customer columns) is grouped by invoice number.
 */
export type Role =
  | "product"
  | "qty"
  | "free"
  | "rate"
  | "mrp"
  | "gst"
  | "discount"
  | "batch"
  | "expiry"
  | "hsn"
  | "amount"
  | "invoice_no"
  | "date"
  | "customer"
  | "phone"
  | "gstin"
  | "paid"
  | "ignore";

export const ROLE_LABELS: Record<Role, string> = {
  product: "Product name",
  qty: "Quantity",
  free: "Free quantity",
  rate: "Unit price (before GST)",
  mrp: "MRP",
  gst: "GST %",
  discount: "Discount %",
  batch: "Batch no",
  expiry: "Expiry",
  hsn: "HSN",
  amount: "Line total (check only)",
  invoice_no: "Invoice no (per row)",
  date: "Invoice date (per row)",
  customer: "Customer (per row)",
  phone: "Customer phone (per row)",
  gstin: "Customer GSTIN (per row)",
  paid: "Paid amount (per row)",
  ignore: "Ignore",
};

/** Heading words → role, strongest first. Headings are compared after `normHeader`. */
const EXACT: Array<[Role, string[]]> = [
  ["product", ["product name", "product", "item name", "item", "items", "description", "item description", "particulars", "medicine", "medicine name", "name of item", "goods"]],
  ["qty", ["qty", "quantity", "qnty", "qty billed", "sale qty", "sold qty", "billed qty"]],
  ["free", ["free", "free qty", "free quantity", "bonus", "scheme qty"]],
  ["rate", ["rate", "unit price", "unit rate", "sale rate", "sales rate", "selling price", "price", "rate per unit", "selling rate", "net rate", "ptr", "pts"]],
  ["mrp", ["mrp", "m r p", "max retail price", "maximum retail price"]],
  ["gst", ["gst", "gst %", "tax", "tax %", "gst percent", "gst rate", "tax rate", "igst", "igst %"]],
  ["discount", ["disc", "disc %", "discount", "discount %", "disc percent", "discount percent"]],
  ["batch", ["batch", "batch no", "batch number", "batch no."]],
  ["expiry", ["expiry", "exp", "exp date", "expiry date", "expire", "exp."]],
  ["hsn", ["hsn", "hsn code", "hsn sac", "hsn/sac"]],
  ["amount", ["total", "amount", "line total", "net amount", "taxable value", "value", "total amount"]],
  ["invoice_no", ["invoice no", "invoice number", "bill no", "bill number", "inv no", "invoice"]],
  ["date", ["invoice date", "bill date", "date"]],
  ["customer", ["customer", "customer name", "party", "party name", "buyer", "billing to", "bill to"]],
  ["phone", ["phone", "mobile", "phone no", "mobile no", "contact", "contact no", "customer phone"]],
  ["gstin", ["gstin", "customer gstin", "gst no", "gst number"]],
  ["paid", ["paid", "paid amount", "amount paid", "received"]],
];

/** Headings that look like a role but are deliberately not it (e.g. "LESS TAX" is not the GST rate). */
const NEVER = new Set(["less tax", "sl", "sl no", "sr no", "s no", "no", "sno", "sr", "#", "slno", "sl.no"]);

export function normHeader(value: Cell): string {
  if (value === null || value === undefined) return "";
  if (value instanceof Date) return "";
  return String(value)
    .toLowerCase()
    .replace(/[^a-z0-9%#/]+/g, " ")
    .trim();
}

interface RoleGuess {
  role: Role;
  /** Lower is stronger: index inside the synonym list. */
  rank: number;
}

export function guessRole(norm: string): RoleGuess | null {
  if (!norm || NEVER.has(norm)) return null;
  for (const [role, words] of EXACT) {
    const at = words.indexOf(norm);
    if (at >= 0) return { role, rank: at };
  }
  if (/\bmrp\b/.test(norm)) return { role: "mrp", rank: 50 };
  if (/\bhsn\b/.test(norm)) return { role: "hsn", rank: 50 };
  if (/\bbatch\b/.test(norm)) return { role: "batch", rank: 50 };
  if (/\bexp/.test(norm)) return { role: "expiry", rank: 50 };
  if (/\bfree\b/.test(norm)) return { role: "free", rank: 50 };
  if (/\b(qty|quantity)\b/.test(norm)) return { role: "qty", rank: 50 };
  if (/\b(product|item|particulars|description)\b/.test(norm)) return { role: "product", rank: 50 };
  if (/\b(gst|igst|tax)\b/.test(norm) && !/\bless\b/.test(norm)) return { role: "gst", rank: 50 };
  if (/\b(disc|discount)\b/.test(norm)) return { role: "discount", rank: 50 };
  if (/\brate\b|\bprice\b/.test(norm)) return { role: "rate", rank: 60 };
  return null;
}

export interface ParsedLine {
  row: number;
  product: string;
  qty: number;
  free: number;
  rate: number | null;
  mrp: number | null;
  gst: number | null;
  discountPercent: number | null;
  batch: string | null;
  expiry: string | null;
  hsn: string | null;
  amount: number | null;
}

export interface ParsedBill {
  /** Unique within the file: the sheet name, plus a counter when a sheet holds several bills. */
  key: string;
  sheet: string;
  invoiceNo: string | null;
  date: string | null;
  dateFrom: "sheet" | "sheetName" | "none";
  customerName: string;
  customerFrom: "sheet" | "sheetName";
  phone: string | null;
  gstin: string | null;
  address: string | null;
  lines: ParsedLine[];
  /** What the sheet itself says it adds up to — for reconciliation only, never for filing. */
  sheetTotals: { sub: number | null; gst: number | null; grand: number | null; paid: number | null };
  issues: string[];
}

export interface HeadingInfo {
  /** Normalised heading, the key an override is stored under. */
  norm: string;
  /** The heading as written in the first sheet it appeared in. */
  text: string;
  role: Role;
  sheets: number;
}

export interface ParseOutcome {
  bills: ParsedBill[];
  skipped: Array<{ sheet: string; reason: string }>;
  headings: HeadingInfo[];
}

export type RoleOverrides = Record<string, Role>;

const GSTIN_RE = /\b\d{2}[A-Z]{5}\d{4}[A-Z][1-9A-Z]Z[0-9A-Z]\b/i;
const PHONE_RE = /(?:\+?91[\s-]*)?([6-9]\d{9})\b/;

export function toNumber(value: Cell): number | null {
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  if (typeof value !== "string") return null;
  const cleaned = value.replace(/[₹,\s]|rs\.?/gi, "").replace(/%$/, "");
  if (cleaned === "" || !/^-?\d*\.?\d+$/.test(cleaned)) return null;
  return Number(cleaned);
}

function pad(n: number): string {
  return String(n).padStart(2, "0");
}

function isoOf(y: number, m: number, d: number): string | null {
  if (m < 1 || m > 12 || d < 1 || d > 31 || y < 1990 || y > 2100) return null;
  const probe = new Date(Date.UTC(y, m - 1, d));
  if (probe.getUTCMonth() !== m - 1) return null;
  return `${y}-${pad(m)}-${pad(d)}`;
}

/** A date cell or date-ish text as YYYY-MM-DD (day first, as Indian sheets write it). */
export function toIsoDate(value: Cell): string | null {
  if (value instanceof Date) return isoOf(value.getUTCFullYear(), value.getUTCMonth() + 1, value.getUTCDate());
  if (typeof value !== "string") return null;
  const t = value.trim();
  const iso = /^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})/.exec(t);
  if (iso) return isoOf(Number(iso[1]), Number(iso[2]), Number(iso[3]));
  const dmy = /(\d{1,2})[\s.\-/]+(\d{1,2})[\s.\-/]+(\d{2,4})/.exec(t);
  if (dmy) {
    const y = Number(dmy[3]);
    return isoOf(y < 100 ? 2000 + y : y, Number(dmy[2]), Number(dmy[1]));
  }
  return null;
}

function text(cell: Cell): string {
  if (cell === null || cell === undefined) return "";
  if (cell instanceof Date) return toIsoDate(cell) ?? "";
  return String(cell).trim();
}

function isLabelLike(cell: Cell): boolean {
  const t = normHeader(cell);
  return (
    /^(invoice|bill|inv)\b.*\b(no|number|date)\b/.test(t) ||
    /^(date of supply|due date|billing to|bill to|gst|gstin)\b/.test(t) ||
    /\bno$/.test(t)
  );
}

/**
 * The value that belongs to a label: the first filled cell within two columns to its right on the
 * same row (labels are often followed by a merged blank). Further than that is another block's
 * value — a blank invoice number must not borrow the customer name that sits beside it.
 */
function valueRightOf(row: Cell[], col: number): { value: Cell; col: number } | null {
  for (let c = col + 1; c < row.length && c <= col + 2; c += 1) {
    const v = row[c];
    if (v === null || v === undefined || text(v) === "") continue;
    if (typeof v === "string" && isLabelLike(v)) return null;
    return { value: v, col: c };
  }
  return null;
}

interface HeaderFind {
  row: number;
  /** Column → role for this sheet, after overrides and de-duplication. */
  columns: Map<number, Role>;
  headings: Array<{ norm: string; text: string; role: Role }>;
}

function findHeader(rows: Cell[][], overrides: RoleOverrides): HeaderFind | null {
  let best: { row: number; score: number } | null = null;
  const limit = Math.min(rows.length, 120);
  for (let r = 0; r < limit; r += 1) {
    const roles = new Set<Role>();
    for (const cell of rows[r] ?? []) {
      const norm = normHeader(cell);
      const role = overrides[norm] ?? guessRole(norm)?.role;
      if (role && role !== "ignore") roles.add(role);
    }
    if (!roles.has("product") || !roles.has("qty")) continue;
    if (!best || roles.size > best.score) best = { row: r, score: roles.size };
  }
  if (!best) return null;

  const headerRow = rows[best.row] ?? [];
  const taken = new Map<Role, { col: number; rank: number }>();
  const columns = new Map<number, Role>();
  const headings: HeaderFind["headings"] = [];

  headerRow.forEach((cell, col) => {
    const norm = normHeader(cell);
    if (!norm) return;
    const forced = overrides[norm];
    if (forced) {
      columns.set(col, forced);
      headings.push({ norm, text: text(cell), role: forced });
      return;
    }
    const guess = guessRole(norm);
    if (!guess) {
      headings.push({ norm, text: text(cell), role: "ignore" });
      return;
    }
    const held = taken.get(guess.role);
    if (!held || guess.rank < held.rank) {
      if (held) columns.delete(held.col);
      taken.set(guess.role, { col, rank: guess.rank });
      columns.set(col, guess.role);
      headings.push({ norm, text: text(cell), role: guess.role });
    } else {
      headings.push({ norm, text: text(cell), role: "ignore" });
    }
  });
  // A heading that lost out to a stronger synonym was pushed first as its role; settle the record.
  for (const h of headings) {
    const col = headerRow.findIndex((c) => normHeader(c) === h.norm);
    if (col >= 0 && !columns.has(col) && !overrides[h.norm]) h.role = "ignore";
    else if (col >= 0 && columns.has(col)) h.role = columns.get(col)!;
  }

  return { row: best.row, columns, headings };
}

function stopsTable(row: Cell[]): boolean {
  for (const cell of row) {
    if (typeof cell !== "string") continue;
    const n = normHeader(cell);
    if (/^(our bank details|sub total|subtotal|total gst|grand total|in words|terms and conditions|authorised signatory)/.test(n)) return true;
  }
  return false;
}

function pickCol(columns: Map<number, Role>, role: Role): number | null {
  for (const [col, r] of columns) if (r === role) return col;
  return null;
}

interface BlockInfo {
  invoiceNo: string | null;
  date: string | null;
  name: string | null;
  phone: string | null;
  gstin: string | null;
  address: string | null;
}

/** The labelled details above the table: invoice number, date, "billing to" block. */
function readBlock(rows: Cell[][], headerRow: number): BlockInfo {
  const info: BlockInfo = { invoiceNo: null, date: null, name: null, phone: null, gstin: null, address: null };
  let invoiceValueCol = -1;
  let billingAt: { row: number; col: number } | null = null;

  for (let r = 0; r < headerRow; r += 1) {
    const row = rows[r] ?? [];
    row.forEach((cell, c) => {
      if (typeof cell !== "string") return;
      const n = normHeader(cell);
      if (!n) return;
      if (/^(invoice|inv|bill) ?(no|number|num|#)$/.test(n) || n === "invoice no") {
        const v = valueRightOf(row, c);
        if (v && info.invoiceNo === null) {
          info.invoiceNo = text(v.value);
          invoiceValueCol = v.col;
        }
      } else if (/^(invoice|bill) date$|^date$/.test(n)) {
        const v = valueRightOf(row, c);
        const iso = v ? toIsoDate(v.value) : null;
        if (iso && info.date === null) {
          info.date = iso;
          invoiceValueCol = Math.max(invoiceValueCol, v!.col);
        }
      } else if (/^(billing to|bill to|billed to|sold to|buyer|consignee|customer|customer name|party|party name|name of customer)$/.test(n)) {
        const v = valueRightOf(row, c);
        if (v && typeof v.value === "string" && info.name === null && !/^billing|^bill to/.test(n)) {
          info.name = text(v.value);
        } else if (!billingAt) {
          billingAt = { row: r, col: c };
        }
      }
    });
  }

  if (billingAt && info.name === null) {
    const { row: labelRow, col: labelCol } = billingAt as { row: number; col: number };
    const minCol = invoiceValueCol >= 0 ? invoiceValueCol + 1 : Math.max(0, labelCol - 3);
    const lines: string[] = [];
    for (let r = labelRow + 1; r < headerRow && r <= labelRow + 6; r += 1) {
      const row = rows[r] ?? [];
      for (let c = minCol; c < row.length; c += 1) {
        const t = text(row[c]);
        if (!t || (typeof row[c] === "string" && isLabelLike(row[c]))) continue;
        if (typeof row[c] === "number" && String(row[c]).length >= 10 && !PHONE_RE.test(String(row[c]))) continue;
        lines.push(t);
      }
    }
    if (lines.length > 0) {
      info.name = lines[0];
      const rest = lines.slice(1);
      for (const line of [lines[0], ...rest]) {
        info.gstin ??= GSTIN_RE.exec(line)?.[0].toUpperCase() ?? null;
        info.phone ??= PHONE_RE.exec(line)?.[1] ?? null;
      }
      const addr = rest.filter((l) => !/contact|phone|mobile|gst/i.test(l)).join(", ");
      info.address = addr || null;
    }
  }

  if (info.name) info.name = info.name.replace(/\s+/g, " ").trim();
  return info;
}

function readTotals(rows: Cell[][], from: number): ParsedBill["sheetTotals"] {
  const totals: ParsedBill["sheetTotals"] = { sub: null, gst: null, grand: null, paid: null };
  for (let r = from; r < rows.length; r += 1) {
    const row = rows[r] ?? [];
    row.forEach((cell, c) => {
      if (typeof cell !== "string") return;
      const n = normHeader(cell);
      const find = () => {
        for (let k = c + 1; k < row.length; k += 1) {
          const v = toNumber(row[k]);
          if (v !== null) return v;
        }
        return null;
      };
      if (n === "sub total" || n === "subtotal") totals.sub ??= find();
      else if (n === "total gst" || n === "gst total" || n === "total tax") totals.gst ??= find();
      else if (n === "grand total") totals.grand ??= find();
      else if (n === "net amount" && totals.grand === null) totals.grand = find();
      else if (n === "paid amount" || n === "amount paid") totals.paid ??= find();
    });
  }
  return totals;
}

function cleanSheetName(name: string): string {
  return name
    .replace(/\(?\s*\d{1,2}[\s.\-/]+\d{1,2}[\s.\-/]+\d{2,4}\s*\)?/g, " ")
    .replace(/[()]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function parseSheet(sheet: SheetGrid, overrides: RoleOverrides, collect: Map<string, HeadingInfo>): {
  bills: ParsedBill[];
  skipped?: string;
} {
  const rows = sheet.rows;
  const header = findHeader(rows, overrides);
  if (!header) return { bills: [], skipped: "No table with a product column and a quantity column was found." };

  for (const h of header.headings) {
    const seen = collect.get(h.norm);
    if (seen) seen.sheets += 1;
    else collect.set(h.norm, { norm: h.norm, text: h.text, role: h.role, sheets: 1 });
  }

  const col = (role: Role) => pickCol(header.columns, role);
  const cols = {
    product: col("product")!,
    qty: col("qty")!,
    free: col("free"),
    rate: col("rate"),
    mrp: col("mrp"),
    gst: col("gst"),
    discount: col("discount"),
    batch: col("batch"),
    expiry: col("expiry"),
    hsn: col("hsn"),
    amount: col("amount"),
    invoice_no: col("invoice_no"),
    date: col("date"),
    customer: col("customer"),
    phone: col("phone"),
    gstin: col("gstin"),
    paid: col("paid"),
  };

  const block = readBlock(rows, header.row);
  const sheetDate = toIsoDate(sheet.name);

  type Group = { invoiceNo: string | null; date: string | null; customer: string | null; phone: string | null; gstin: string | null; paid: number | null; lines: ParsedLine[] };
  const groups = new Map<string, Group>();
  let tableEnd = rows.length;

  for (let r = header.row + 1; r < rows.length; r += 1) {
    const row = rows[r] ?? [];
    if (stopsTable(row)) {
      tableEnd = r;
      break;
    }
    const product = text(row[cols.product]);
    if (!product) continue;
    if (/^total\b/i.test(product)) {
      tableEnd = r;
      break;
    }
    const qty = toNumber(row[cols.qty]);
    const rate = cols.rate === null ? null : toNumber(row[cols.rate]);
    if (qty === null && rate === null) continue; // a heading line inside the table

    const rowInvoice = cols.invoice_no === null ? null : text(row[cols.invoice_no]) || null;
    const groupKey = rowInvoice ?? "";
    let group = groups.get(groupKey);
    if (!group) {
      group = { invoiceNo: rowInvoice, date: null, customer: null, phone: null, gstin: null, paid: null, lines: [] };
      groups.set(groupKey, group);
    }
    if (cols.date !== null) group.date ??= toIsoDate(row[cols.date]);
    if (cols.customer !== null) group.customer ??= text(row[cols.customer]) || null;
    if (cols.phone !== null) group.phone ??= text(row[cols.phone]) || null;
    if (cols.gstin !== null) group.gstin ??= text(row[cols.gstin]).toUpperCase() || null;
    if (cols.paid !== null) group.paid ??= toNumber(row[cols.paid]);

    const expiryCell = cols.expiry === null ? null : row[cols.expiry];
    group.lines.push({
      row: r + 1,
      product: product.replace(/\s+/g, " "),
      qty: qty ?? 0,
      free: cols.free === null ? 0 : toNumber(row[cols.free]) ?? 0,
      rate,
      mrp: cols.mrp === null ? null : toNumber(row[cols.mrp]),
      gst: cols.gst === null ? null : toNumber(row[cols.gst]),
      discountPercent: cols.discount === null ? null : toNumber(row[cols.discount]),
      batch: cols.batch === null ? null : text(row[cols.batch]) || null,
      expiry: expiryCell === null || expiryCell === undefined ? null : toIsoDate(expiryCell) ?? (text(expiryCell) || null),
      hsn: cols.hsn === null ? null : text(row[cols.hsn]).replace(/\.0+$/, "") || null,
      amount: cols.amount === null ? null : toNumber(row[cols.amount]),
    });
  }

  const totals = readTotals(rows, Math.min(tableEnd, rows.length));
  const bills: ParsedBill[] = [];
  const fallbackName = cleanSheetName(sheet.name) || sheet.name;
  let index = 0;
  for (const group of groups.values()) {
    index += 1;
    const issues: string[] = [];
    const customerName = group.customer || block.name || fallbackName;
    const customerFrom: ParsedBill["customerFrom"] = group.customer || block.name ? "sheet" : "sheetName";
    const date = group.date || block.date || sheetDate;
    const dateFrom: ParsedBill["dateFrom"] = group.date || block.date ? "sheet" : sheetDate ? "sheetName" : "none";
    if (!date) issues.push("No invoice date found in the sheet or its name.");
    else if (dateFrom === "sheetName") issues.push("Date taken from the sheet name.");
    if (customerFrom === "sheetName") issues.push("No customer found in the sheet; using the sheet name.");
    if (group.lines.length === 0) issues.push("No item rows found.");
    for (const l of group.lines) {
      if (!(l.qty > 0)) issues.push(`Row ${l.row}: no quantity for ${l.product}.`);
      else if (l.rate === null) issues.push(`Row ${l.row}: no price for ${l.product}.`);
    }
    bills.push({
      key: groups.size > 1 ? `${sheet.name} #${index}` : sheet.name,
      sheet: sheet.name,
      invoiceNo: group.invoiceNo || block.invoiceNo || null,
      date,
      dateFrom,
      customerName,
      customerFrom,
      phone: group.phone || block.phone,
      gstin: group.gstin || block.gstin,
      address: block.address,
      lines: group.lines,
      sheetTotals: totals,
      issues,
    });
  }
  return { bills };
}

export function parseWorkbook(workbook: WorkbookGrid, overrides: RoleOverrides = {}): ParseOutcome {
  const bills: ParsedBill[] = [];
  const skipped: ParseOutcome["skipped"] = [];
  const collect = new Map<string, HeadingInfo>();

  for (const sheet of workbook.sheets) {
    const result = parseSheet(sheet, overrides, collect);
    if (result.skipped) {
      const hasContent = sheet.rows.some((r) => (r ?? []).some((c) => c !== null && text(c) !== ""));
      if (hasContent) skipped.push({ sheet: sheet.name, reason: result.skipped });
      continue;
    }
    for (const bill of result.bills) {
      if (bill.lines.length === 0) skipped.push({ sheet: sheet.name, reason: "The table has no item rows." });
      else bills.push(bill);
    }
  }

  // Invoice numbers repeated across sheets are a real mistake in the source — say so on each.
  const seen = new Map<string, ParsedBill[]>();
  for (const bill of bills) {
    if (!bill.invoiceNo) continue;
    seen.set(bill.invoiceNo, [...(seen.get(bill.invoiceNo) ?? []), bill]);
  }
  for (const [no, list] of seen) {
    if (list.length > 1) {
      for (const bill of list) bill.issues.push(`Invoice no ${no} appears on ${list.length} sheets (${list.map((b) => b.sheet.trim()).join(" · ")}).`);
    }
  }

  return { bills, skipped, headings: [...collect.values()].sort((a, b) => b.sheets - a.sheets) };
}
