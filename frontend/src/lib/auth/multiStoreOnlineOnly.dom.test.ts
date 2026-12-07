import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

describe("T3.10 online-only multi-store switch", () => {
  it("none of the T3.10 files reference sqliteStorage", () => {
    for (const rel of [
      "src/lib/masters/storeService.ts",
      "src/lib/auth/storeRegistryService.ts",
      "src/lib/auth/storeDeviceService.ts",
    ]) {
      const src = readFileSync(resolve(process.cwd(), rel), "utf8");
      expect(src).not.toContain("sqliteStorage");
    }
  });
});
