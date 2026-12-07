import { afterEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { transactionalImporter, BULK_IMPORT_REFUSAL } from "./engine/transactionalImporter";
import { itemsDefinition } from "./registry/definitions/items";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("T3.9 online-only data-exchange", () => {
  it("transactionalImporter refuses local executeImport and reads history from server", async () => {
    await expect(
      transactionalImporter.executeImport({
        entityDef: itemsDefinition,
        fileName: "items.csv",
        rows: [],
      }),
    ).rejects.toThrow(BULK_IMPORT_REFUSAL);

    const calls: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: any) => {
        calls.push(String(input));
        return {
          ok: true,
          status: 200,
          json: async () => ({ history: [{ id: "imp_1", status: "completed" }] }),
        };
      }),
    );

    const history = await transactionalImporter.getImportHistory();
    expect(calls[0]).toContain("/api/data-exchange/history");
    expect(history).toHaveLength(1);
  });

  it("no production file in lib/data-exchange references sqliteStorage", () => {
    for (const rel of [
      "src/lib/data-exchange/registry/storeScope.ts",
      "src/lib/data-exchange/engine/transactionalImporter.ts",
      "src/lib/data-exchange/engine/gstExporter.ts",
      "src/lib/data-exchange/ui/ImportWizardModal.tsx",
      "src/lib/data-exchange/registry/definitions/items.ts",
      "src/lib/data-exchange/registry/definitions/batches.ts",
      "src/lib/data-exchange/registry/definitions/parties.ts",
      "src/lib/data-exchange/registry/definitions/categorisation.ts",
      "src/lib/data-exchange/registry/definitions/financeMasters.ts",
      "src/lib/data-exchange/registry/definitions/openingBalances.ts",
      "src/lib/data-exchange/registry/definitions/stockEvents.ts",
      "src/lib/data-exchange/registry/definitions/transactions.ts",
    ]) {
      const src = readFileSync(resolve(process.cwd(), rel), "utf8");
      expect(src).not.toContain("sqliteStorage");
    }
  });
});
