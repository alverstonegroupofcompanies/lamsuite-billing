import { describe, it, expect } from "vitest";
import { parseNames } from "./NamesOnlyImportForm";

describe("parseNames", () => {
  it("keeps commas, drops the header, blank lines and repeats", () => {
    expect(parseNames("Product Name\r\nDolo 650\r\n\r\nSyrup, 100ml\n dolo  650 \n")).toEqual({
      names: ["Dolo 650", "Syrup, 100ml"],
      repeated: 1,
    });
  });
});
