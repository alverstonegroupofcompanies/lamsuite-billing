import { afterEach, describe, expect, it, vi } from "vitest";
import { companySettingsService } from "./companySettingsService";

/**
 * The Document Sequences screen saves to the store's live series through its own endpoint,
 * and the till then shows the series as the server stored it.
 */
describe("saveDocumentSequences", () => {
  afterEach(() => vi.restoreAllMocks());

  it("posts the sequences to /api/numbering/series and adopts the stored series", async () => {
    const calls: { url: string; body: any }[] = [];
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
      calls.push({ url: String(input), body: init?.body ? JSON.parse(String(init.body)) : null });
      return {
        ok: true,
        status: 200,
        json: async () => ({
          success: true,
          changed: ["sales_invoice"],
          sequences: {
            invoicePrefix: "KL",
            nextInvoiceNumber: 1001,
            numbering: { invoice: { suffix: "/A", width: 5, padZeros: true } },
          },
        }),
      } as Response;
    });

    const updated = await companySettingsService.saveDocumentSequences({
      ...companySettingsService.getSettings().sequences,
      invoicePrefix: "kl",
      nextInvoiceNumber: 1001,
    });

    expect(calls).toHaveLength(1);
    expect(calls[0].url).toMatch(/\/api\/numbering\/series$/);
    expect(calls[0].body.sequences.nextInvoiceNumber).toBe(1001);
    expect(updated.sequences.invoicePrefix).toBe("KL");
    expect(updated.invoice_prefix).toBe("KL");
    expect(companySettingsService.previewNextInvoiceNumber()).toBe("KL-01001/A");
  });

  it("reports the server's reason when a series is refused", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue({
      ok: false,
      status: 422,
      json: async () => ({
        success: false,
        code: "SERIES_START_ALREADY_ISSUED",
        message: "Invoice numbers up to serial 12 are already issued in 2026-27. Start at 13 or higher.",
      }),
    } as Response);

    await expect(
      companySettingsService.saveDocumentSequences({ ...companySettingsService.getSettings().sequences, nextInvoiceNumber: 5 })
    ).rejects.toThrow(/Start at 13 or higher/);
  });
});
