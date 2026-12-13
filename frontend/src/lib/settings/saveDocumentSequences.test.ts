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
    expect(calls[0].body.sequences.invoicePrefix).toBe("kl");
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

  // A till with nothing saved holds default start numbers (201, 101, ...) above a new store's.
  it("shows the server's start numbers, not this till's higher defaults", async () => {
    await companySettingsService.updateLocalFromRemote({
      sequences: {
        invoicePrefix: "INV",
        nextInvoiceNumber: 1,
        nextReturnNumber: 1,
        nextPurchaseNumber: 1,
        nextPurchaseReturnNumber: 1,
        nextQuotationNumber: 1,
        nextAdjustmentNumber: 1,
        nextTransferNumber: 1,
      },
    });

    const { sequences, next_invoice_number } = companySettingsService.getSettings();
    expect(sequences.nextInvoiceNumber).toBe(1);
    expect(sequences.nextPurchaseNumber).toBe(1);
    expect(sequences.nextQuotationNumber).toBe(1);
    expect(sequences.nextAdjustmentNumber).toBe(1);
    expect(sequences.nextTransferNumber).toBe(1);
    expect(next_invoice_number).toBe(1);
  });

  // Sending untouched series moves them, or is refused once another counter has billed.
  it("posts only what was edited", async () => {
    const fetched = vi.spyOn(globalThis, "fetch").mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({ success: true, changed: ["purchase_bill"], sequences: {} }),
    } as Response);
    const stored = companySettingsService.getSettings().sequences;

    await companySettingsService.saveDocumentSequences({
      ...stored,
      purchasePrefix: "PB",
      numbering: { ...stored.numbering, purchase: { width: 4, padZeros: true } },
    });

    expect(JSON.parse(String(fetched.mock.calls[0][1]?.body)).sequences).toEqual({
      purchasePrefix: "PB",
      numbering: { purchase: { width: 4, padZeros: true } },
    });
  });
});
