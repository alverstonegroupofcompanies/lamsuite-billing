import { describe, expect, it } from "vitest";
import { similarBatches } from "./similarBatches";

const batches = [{ batch_no: "DL9812" }, { batch_no: "PA24A" }];

describe("similarBatches", () => {
  it("finds the batch behind a typo", () => {
    expect(similarBatches("dl98123", batches)).toEqual([{ batch_no: "DL9812" }]);
  });

  it("offers nothing for an unrelated number", () => {
    expect(similarBatches("ZZZ999", batches)).toEqual([]);
  });
});
