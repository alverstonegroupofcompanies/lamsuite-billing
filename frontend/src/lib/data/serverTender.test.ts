import { describe, expect, it, vi } from "vitest";
import { readPaymentReferenceUsage } from "./serverTender";

/**
 * T3.2 — whether a cheque, UTR or bank reference was already taken in is the
 * store's fact. The till used to answer it from the bills sitting on its own
 * machine, so the same reference could be tendered twice across counters.
 */
const identity = { headers: { "X-Device-Token": "device-tender-token" } };

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

describe("a tender reference is checked against the store", () => {
  it("asks the store for the exact reference it holds", async () => {
    const fetchFn = vi.fn(async () => jsonResponse({ success: true, reference: "CHQ 90091", used: false, used_by: [] }));

    const usage = await readPaymentReferenceUsage(" CHQ 90091 ", { fetchFn, identity });

    const url = new URL(String(fetchFn.mock.calls[0][0]));
    expect(url.pathname).toBe("/api/payments/reference-usage");
    expect(url.searchParams.get("reference")).toBe("CHQ 90091");
    const headers = (fetchFn.mock.calls[0][1] as { headers: Record<string, string> }).headers;
    expect(headers["X-Device-Token"]).toBe("device-tender-token");
    expect(usage).toEqual({ used: false, used_by: [] });
  });

  it("names the bills already holding the reference", async () => {
    const fetchFn = vi.fn(async () =>
      jsonResponse({
        success: true,
        reference: "UTR-55001",
        used: true,
        used_by: [
          {
            reference_no: "UTR-55001",
            status: "received",
            invoice_number: "INV/2627/000012",
            invoice_date: "2026-12-05",
            amount: 1500,
          },
        ],
      }),
    );

    const usage = await readPaymentReferenceUsage("UTR-55001", { fetchFn, identity });

    expect(usage.used).toBe(true);
    expect(usage.used_by[0]).toMatchObject({
      invoice_number: "INV/2627/000012",
      status: "received",
      amount: 1500,
    });
  });

  it("does not ask a question with no reference in it", async () => {
    const fetchFn = vi.fn(async () => jsonResponse({}));

    await expect(readPaymentReferenceUsage("   ", { fetchFn, identity })).resolves.toEqual({ used: false, used_by: [] });
    expect(fetchFn).not.toHaveBeenCalled();
  });
});
