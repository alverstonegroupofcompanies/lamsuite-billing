/**
 * IST-003: turns a pasted or uploaded CSV (or cells copied out of Excel, which arrive
 * tab-separated) into the rows `POST /admin/trading/mappings/import` takes. Parsing only —
 * the server decides what matches, and a dry run shows the owner before anything is saved.
 */

export interface MappingImportRow {
  source_product_id?: number;
  source_barcode?: string;
  source_name?: string;
  dest_product_id?: number;
  dest_barcode?: string;
  dest_name?: string;
}

export interface ParsedMappingImport {
  rows: MappingImportRow[];
  errors: string[];
}

/** One CSV line into cells; honours quoted fields and doubled quotes. */
export function splitDelimited(line: string, delimiter: string): string[] {
  const cells: string[] = [];
  let current = "";
  let quoted = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (quoted) {
      if (ch === '"' && line[i + 1] === '"') {
        current += '"';
        i++;
      } else if (ch === '"') {
        quoted = false;
      } else {
        current += ch;
      }
    } else if (ch === '"') {
      quoted = true;
    } else if (ch === delimiter) {
      cells.push(current.trim());
      current = "";
    } else {
      current += ch;
    }
  }
  cells.push(current.trim());
  return cells;
}

const norm = (header: string) => header.toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_|_$/g, "");

/** A bare number of 6+ digits is a barcode; a short number an id; anything else a name. */
function sideFromFree(value: string, side: "source" | "dest"): MappingImportRow {
  if (/^\d{6,}$/.test(value)) return { [`${side}_barcode`]: value } as MappingImportRow;
  if (/^\d{1,5}$/.test(value)) return { [`${side}_product_id`]: Number(value) } as MappingImportRow;
  return { [`${side}_name`]: value } as MappingImportRow;
}

const HEADER_TO_FIELD: Record<string, keyof MappingImportRow> = {
  seller_id: "source_product_id",
  seller_product_id: "source_product_id",
  seller_barcode: "source_barcode",
  seller_name: "source_name",
  seller_product_name: "source_name",
  buyer_id: "dest_product_id",
  buyer_product_id: "dest_product_id",
  buyer_barcode: "dest_barcode",
  buyer_name: "dest_name",
  buyer_product_name: "dest_name",
};

export function parseMappingImport(text: string): ParsedMappingImport {
  const lines = text.split(/\r?\n/).filter((l) => l.trim() !== "");
  if (lines.length < 2) {
    return { rows: [], errors: ["Paste or choose a file with a header row and at least one mapping row."] };
  }

  const delimiter = lines[0].includes("\t") ? "\t" : ",";
  const headers = splitDelimited(lines[0], delimiter).map(norm);
  const sellerFree = headers.indexOf("seller_product");
  const buyerFree = headers.indexOf("buyer_product");
  const known = headers.some((h) => HEADER_TO_FIELD[h]);

  if (!known && (sellerFree < 0 || buyerFree < 0)) {
    return {
      rows: [],
      errors: ["The first row must name the columns: seller_product and buyer_product (or seller_barcode, seller_name, buyer_barcode, buyer_name)."],
    };
  }

  const rows: MappingImportRow[] = [];
  const errors: string[] = [];

  lines.slice(1).forEach((line, index) => {
    const cells = splitDelimited(line, delimiter);
    let row: MappingImportRow = {};

    headers.forEach((header, col) => {
      const value = (cells[col] ?? "").trim();
      if (value === "") return;
      const field = HEADER_TO_FIELD[header];
      if (field) {
        (row as Record<string, unknown>)[field] = field.endsWith("_id") ? Number(value) : value;
      } else if (header === "seller_product") {
        row = { ...row, ...sideFromFree(value, "source") };
      } else if (header === "buyer_product") {
        row = { ...row, ...sideFromFree(value, "dest") };
      }
    });

    const hasSource = row.source_product_id || row.source_barcode || row.source_name;
    const hasDest = row.dest_product_id || row.dest_barcode || row.dest_name;
    if (!hasSource || !hasDest) {
      errors.push(`Row ${index + 2}: both the seller product and the buyer product are needed.`);
      return;
    }
    rows.push(row);
  });

  if (rows.length > 1000) {
    return { rows: [], errors: ["An import holds up to 1000 rows. Split the file."] };
  }

  return { rows, errors };
}
