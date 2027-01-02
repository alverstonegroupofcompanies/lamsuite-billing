import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

describe("enterFlow copy", () => {
  it("matches the billing app's version", () => {
    const read = (path: string) => readFileSync(resolve(process.cwd(), path), "utf8");
    expect(read("src/utils/enterFlow.ts")).toBe(read("../frontend/src/lib/keyboard/enterFlow.ts"));
  });
});
