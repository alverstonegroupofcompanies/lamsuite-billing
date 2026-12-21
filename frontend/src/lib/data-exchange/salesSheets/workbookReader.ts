import { unzipSync, strFromU8 } from "fflate";

/**
 * Reads a spreadsheet the user picked into plain grids, whatever its layout: every sheet of an
 * .xlsx workbook, or the one table of a .csv / .tsv. Nothing here knows what a sales invoice is —
 * that is `sheetParser`'s job — so the same reader serves any future sheet import.
 *
 * A cell is a string, a number, a Date (an Excel date, as UTC midnight) or null when empty.
 */
export type Cell = string | number | Date | null;

export interface SheetGrid {
  name: string;
  rows: Cell[][];
}

export interface WorkbookGrid {
  fileName: string;
  sheets: SheetGrid[];
}

const BUILTIN_DATE_FORMATS = new Set([
  14, 15, 16, 17, 18, 19, 20, 21, 22, 27, 28, 29, 30, 31, 32, 33, 34, 35, 36, 45, 46, 47, 50, 51, 52, 53, 54, 55, 56,
  57, 58,
]);

function decodeXml(text: string): string {
  return text
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(Number(d)))
    .replace(/&amp;/g, "&");
}

/** Text of every <t> run inside a fragment — a shared string or an inline string. */
function textRuns(fragment: string): string {
  const parts: string[] = [];
  const re = /<t(?:\s[^>]*)?>([\s\S]*?)<\/t>/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(fragment))) parts.push(decodeXml(m[1]));
  return parts.join("");
}

function columnIndex(ref: string): number {
  const letters = /^[A-Z]+/i.exec(ref)?.[0].toUpperCase() ?? "A";
  let n = 0;
  for (const ch of letters) n = n * 26 + (ch.charCodeAt(0) - 64);
  return n - 1;
}

/** Excel's serial day number (1900 system) as a UTC-midnight Date. */
export function excelSerialToDate(serial: number): Date {
  const whole = Math.floor(serial);
  // Excel counts a phantom 29 Feb 1900, so serials from 61 on are one day ahead of the epoch maths.
  const days = whole > 59 ? whole - 1 : whole;
  return new Date(Date.UTC(1899, 11, 31) + days * 86_400_000);
}

function isDateFormatCode(code: string): boolean {
  const stripped = code.replace(/"[^"]*"/g, "").replace(/\[[^\]]*\]/g, "").replace(/\\./g, "");
  return /[dmyh]/i.test(stripped) && !/^[#0.,?%\s]*$/.test(stripped) && !/e\+?0/i.test(stripped);
}

function dateStyleFlags(stylesXml: string | undefined): boolean[] {
  if (!stylesXml) return [];
  const custom = new Map<number, string>();
  const fmtRe = /<numFmt\s[^>]*?numFmtId="(\d+)"[^>]*?formatCode="([^"]*)"/g;
  let f: RegExpExecArray | null;
  while ((f = fmtRe.exec(stylesXml))) custom.set(Number(f[1]), decodeXml(f[2]));

  const cellXfs = /<cellXfs[^>]*>([\s\S]*?)<\/cellXfs>/.exec(stylesXml)?.[1] ?? "";
  const flags: boolean[] = [];
  const xfRe = /<xf\s[^>]*?numFmtId="(\d+)"/g;
  let x: RegExpExecArray | null;
  while ((x = xfRe.exec(cellXfs))) {
    const id = Number(x[1]);
    flags.push(BUILTIN_DATE_FORMATS.has(id) || (custom.has(id) && isDateFormatCode(custom.get(id)!)));
  }
  return flags;
}

function resolveTarget(base: string, target: string): string {
  if (target.startsWith("/")) return target.slice(1);
  const parts = base.split("/").slice(0, -1);
  for (const seg of target.split("/")) {
    if (seg === "..") parts.pop();
    else if (seg !== ".") parts.push(seg);
  }
  return parts.join("/");
}

function parseSheetXml(xml: string, shared: string[], dateFlags: boolean[]): Cell[][] {
  const rows: Cell[][] = [];
  const rowRe = /<row\b([^>]*?)(?:\/>|>([\s\S]*?)<\/row>)/g;
  let rm: RegExpExecArray | null;
  let autoRow = 0;
  while ((rm = rowRe.exec(xml))) {
    const rIdx = /\br="(\d+)"/.exec(rm[1]);
    const rowNo = rIdx ? Number(rIdx[1]) - 1 : autoRow;
    autoRow = rowNo + 1;
    const body = rm[2] ?? "";
    const row: Cell[] = [];
    const cellRe = /<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g;
    let cm: RegExpExecArray | null;
    let autoCol = 0;
    while ((cm = cellRe.exec(body))) {
      const attrs = cm[1];
      const ref = /\br="([A-Z]+\d+)"/i.exec(attrs)?.[1];
      const col = ref ? columnIndex(ref) : autoCol;
      autoCol = col + 1;
      const type = /\bt="([^"]+)"/.exec(attrs)?.[1] ?? "n";
      const styleIdx = Number(/\bs="(\d+)"/.exec(attrs)?.[1] ?? 0);
      const inner = cm[2] ?? "";
      const raw = /<v>([\s\S]*?)<\/v>/.exec(inner)?.[1];
      let value: Cell = null;
      if (type === "s" && raw !== undefined) value = shared[Number(raw)] ?? null;
      else if (type === "inlineStr") value = textRuns(inner) || null;
      else if (type === "str" && raw !== undefined) value = decodeXml(raw);
      else if (type === "b" && raw !== undefined) value = raw === "1" ? "TRUE" : "FALSE";
      else if (type === "e") value = null;
      else if (raw !== undefined && raw !== "") {
        const n = Number(raw);
        if (Number.isFinite(n)) value = dateFlags[styleIdx] ? excelSerialToDate(n) : n;
      }
      if (typeof value === "string" && value === "") value = null;
      row[col] = value;
    }
    for (let i = 0; i < row.length; i += 1) if (row[i] === undefined) row[i] = null;
    rows[rowNo] = row;
  }
  for (let i = 0; i < rows.length; i += 1) if (rows[i] === undefined) rows[i] = [];
  return rows;
}

export function readXlsx(bytes: Uint8Array, fileName: string): WorkbookGrid {
  const files = unzipSync(bytes);
  const text = (path: string): string | undefined => (files[path] ? strFromU8(files[path]) : undefined);

  const workbookXml = text("xl/workbook.xml");
  if (!workbookXml) throw new Error("This does not look like an Excel (.xlsx) workbook.");
  const relsXml = text("xl/_rels/workbook.xml.rels") ?? "";

  const rels = new Map<string, string>();
  const relRe = /<Relationship\b([^>]*)\/?>/g;
  let rr: RegExpExecArray | null;
  while ((rr = relRe.exec(relsXml))) {
    const id = /\bId="([^"]+)"/.exec(rr[1])?.[1];
    const target = /\bTarget="([^"]+)"/.exec(rr[1])?.[1];
    if (id && target) rels.set(id, resolveTarget("xl/workbook.xml", target));
  }

  const sharedXml = text("xl/sharedStrings.xml");
  const shared: string[] = [];
  if (sharedXml) {
    const siRe = /<si\b[^>]*>([\s\S]*?)<\/si>/g;
    let s: RegExpExecArray | null;
    while ((s = siRe.exec(sharedXml))) shared.push(textRuns(s[1]));
  }
  const dateFlags = dateStyleFlags(text("xl/styles.xml"));

  const sheets: SheetGrid[] = [];
  const sheetRe = /<sheet\b([^>]*)\/?>/g;
  let sm: RegExpExecArray | null;
  while ((sm = sheetRe.exec(workbookXml))) {
    const name = decodeXml(/\bname="([^"]*)"/.exec(sm[1])?.[1] ?? `Sheet${sheets.length + 1}`);
    const rid = /\br:id="([^"]+)"/.exec(sm[1])?.[1];
    const path = (rid && rels.get(rid)) || `xl/worksheets/sheet${sheets.length + 1}.xml`;
    const xml = text(path);
    if (!xml) continue;
    sheets.push({ name, rows: parseSheetXml(xml, shared, dateFlags) });
  }

  return { fileName, sheets };
}

/** RFC 4180 reader with the delimiter sniffed from the first lines. */
export function readDelimited(raw: string, fileName: string): WorkbookGrid {
  const textIn = raw.replace(/^\uFEFF/, "");
  const sample = textIn.split(/\r?\n/).slice(0, 5).join("\n");
  const counts: Record<string, number> = { ",": 0, "\t": 0, ";": 0, "|": 0 };
  for (const ch of sample) if (ch in counts) counts[ch] += 1;
  const delimiter = Object.entries(counts).sort((a, b) => b[1] - a[1])[0][0];

  const rows: Cell[][] = [];
  let row: string[] = [];
  let field = "";
  let quoted = false;
  const endField = () => {
    row.push(field);
    field = "";
  };
  const endRow = () => {
    endField();
    rows.push(row.map((v) => (v.trim() === "" ? null : v.trim())));
    row = [];
  };
  for (let i = 0; i < textIn.length; i += 1) {
    const ch = textIn[i];
    if (quoted) {
      if (ch === '"' && textIn[i + 1] === '"') {
        field += '"';
        i += 1;
      } else if (ch === '"') quoted = false;
      else field += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === delimiter) endField();
    else if (ch === "\n") endRow();
    else if (ch !== "\r") field += ch;
  }
  if (field !== "" || row.length > 0) endRow();

  return { fileName, sheets: [{ name: fileName.replace(/\.[^.]+$/, "") || "Sheet1", rows }] };
}

export async function readWorkbookFile(file: File): Promise<WorkbookGrid> {
  const lower = file.name.toLowerCase();
  if (lower.endsWith(".xlsx") || lower.endsWith(".xlsm")) {
    return readXlsx(new Uint8Array(await file.arrayBuffer()), file.name);
  }
  if (lower.endsWith(".xls")) {
    throw new Error("Old .xls files can't be read. Open it in Excel and save as .xlsx (or .csv), then pick it again.");
  }
  return readDelimited(await file.text(), file.name);
}
