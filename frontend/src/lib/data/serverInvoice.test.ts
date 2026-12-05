import { describe, expect, it, vi } from "vitest";
import { readInvoiceCharges } from "./serverInvoice";
import { ServerRefusal } from "./transport";

/**
 * T3.2 — the ledgers a bill charged are read back from the server that priced them.
 *
 * The till used to rebuild these rows from its own engine run and keep them in a
 * device table, so an edit could re-price a bill the customer already paid. The door
 * asks for one bill by the key this till holds for it, and repeats what the server
 * filed, including the share each goods line took.
 */
const identity = { headers: { "X-Device-Token": "device-invoice-token" } };

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

describe("the bill's income ledgers come from the server", () => {
  it("reads the rows in billing order, with the spread each line took", async () => {
    const fetchFn = vi.fn(async () =>
      jsonResponse({
        id: 41,
        invoice_number: "INV/2627/000007",
        charges: [
          {
            id: 12,
            external_id: "chg_courier_9",
            seq: 2,
            head_code: "COURIER",
            head_name: "Courier Charges Collected",
            amount: "100.00",
            gst_percent: "18.00",
            include_in_assessable: false,
            spread_method: "value",
            source: "manual",
            allocations: [
              { invoice_item_id: 501, basis_amount: "1000.00", basis_share: 0.25, allocated_amount: "25.00" },
              { invoice_item_id: 502, basis_amount: "3000.00", basis_share: 0.75, allocated_amount: "75.00", is_remainder_paisa: true },
            ],
          },
          { id: 11, seq: 1, head_code: "FREIGHT", head_name: "Freight", amount: "50.00", gst_percent: "5.00", allocations: [] },
        ],
      }),
    );

    const charges = await readInvoiceCharges("INV/2627/000007", { fetchFn, identity });

    expect(String(fetchFn.mock.calls[0][0])).toContain("/api/invoices/INV%2F2627%2F000007");
    expect(charges.map((c) => c.seq)).toEqual([1, 2]);
    expect(charges[1]).toMatchObject({
      id: "12",
      external_id: "chg_courier_9",
      head_code: "COURIER",
      amount: 100,
      gst_percent: 18,
      include_in_assessable: false,
      source: "manual",
    });
    expect(charges[1].allocations).toHaveLength(2);
    expect(charges[1].allocations[1]).toMatchObject({
      invoice_item_id: "502",
      allocated_amount: 75,
      is_remainder_paisa: true,
    });
    expect(charges[0].allocations).toEqual([]);
  });

  it("answers a bill with no ledgers with an empty list", async () => {
    const fetchFn = vi.fn(async () => jsonResponse({ id: 42, invoice_number: "INV/2627/000008", charges: [] }));

    await expect(readInvoiceCharges("42", { fetchFn, identity })).resolves.toEqual([]);
  });

  it("says so when the server has no such bill", async () => {
    const fetchFn = vi.fn(async () => jsonResponse({ message: "No query results for model [App\\Models\\Invoice] 999" }, 404));

    await expect(readInvoiceCharges("999", { fetchFn, identity })).rejects.toBeInstanceOf(ServerRefusal);
  });
});
