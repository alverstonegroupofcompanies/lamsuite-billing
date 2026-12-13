import { describe, expect, it } from "vitest";
import { parseMappingImport } from "./tradingMappingImport";

describe("parseMappingImport (IST-003)", () => {
  it("reads seller_product / buyer_product, telling barcode, id and name apart", () => {
    const { rows, errors } = parseMappingImport(
      ["seller_product,buyer_product", "8901000000011,8901000000099", "12,34", 'Crocin 650,"Paracetamol, 650mg"'].join("\n")
    );
    expect(errors).toEqual([]);
    expect(rows).toEqual([
      { source_barcode: "8901000000011", dest_barcode: "8901000000099" },
      { source_product_id: 12, dest_product_id: 34 },
      { source_name: "Crocin 650", dest_name: "Paracetamol, 650mg" },
    ]);
  });

  it("accepts cells copied out of Excel (tab separated) and explicit columns", () => {
    const { rows } = parseMappingImport("seller_barcode\tbuyer_name\n8901000000011\tCrocin 650");
    expect(rows).toEqual([{ source_barcode: "8901000000011", dest_name: "Crocin 650" }]);
  });

  it("names the row that is missing a side and still keeps the good rows", () => {
    const { rows, errors } = parseMappingImport("seller_product,buyer_product\n8901000000011,\n8901000000012,8901000000013");
    expect(rows).toHaveLength(1);
    expect(errors).toEqual(["Row 2: both the seller product and the buyer product are needed."]);
  });

  it("refuses a file with no recognisable header", () => {
    expect(parseMappingImport("a,b\n1,2").errors[0]).toMatch(/must name the columns/);
    expect(parseMappingImport("only a header").rows).toEqual([]);
  });
});
