import { describe, expect, it, vi } from "vitest";
import { listBills, readInvoiceCharges } from "./serverInvoice";
import { ServerRefusal, TransportError } from "./transport";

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

/**
 * T3.3 — the bills register is the store's list, asked for with the filters the
 * cashier set. The till used to page through its own cache and paste unsynced bills
 * in front of the answer, so a register could hold a bill the store never took.
 */
function page(rows: unknown[], extra: Record<string, unknown> = {}) {
  return jsonResponse({
    current_page: 1,
    data: rows,
    per_page: 50,
    last_page: 3,
    total: 128,
    total_store_invoices: 4210,
    store_id: 7,
    ...extra,
  });
}

describe("the bills register is the store's answer", () => {
  it("asks for the window, the filters and the page the cashier is looking at", async () => {
    const fetchFn = vi.fn(async () => page([]));

    await listBills(
      {
        page: 2,
        perPage: 50,
        startDate: "2026-12-01",
        endDate: "2026-12-31",
        status: "issued",
        paymentMode: "UPI",
        search: "dolo",
      },
      { fetchFn, identity },
    );

    const url = new URL(String(fetchFn.mock.calls[0][0]), "http://localhost");
    expect(url.pathname).toBe("/api/invoices");
    expect(Object.fromEntries(url.searchParams)).toMatchObject({
      start_date: "2026-12-01",
      end_date: "2026-12-31",
      status: "issued",
      payment_mode: "UPI",
      search: "dolo",
      page: "2",
      per_page: "50",
    });
    // Nothing in the request names a store: the counter's token is the store (R12).
    expect(url.searchParams.has("store_id")).toBe(false);
    expect((fetchFn.mock.calls[0][1] as { headers: Record<string, string> }).headers["X-Device-Token"]).toBe(
      "device-invoice-token",
    );
  });

  it("gives the screen a bill in its own words, tenders and all", async () => {
    const fetchFn = vi.fn(async () =>
      page([
        {
          id: 88,
          external_id: "ext_88",
          invoice_number: "INV/2627/000088",
          invoice_date: "2026-12-05T09:30:00.000000Z",
          customer_name: null,
          customer_phone: "9876543210",
          subtotal: "500.00",
          discount_total: "50.00",
          tax_total: "90.00",
          round_off: "0.00",
          grand_total: "540.00",
          paid_amount: "300.00",
          payment_mode: "UPI",
          status: "issued",
          counter_code: "C02",
          payments: [{ id: 5, payment_mode: "UPI", amount: "300.00", reference_no: "REF5" }],
        },
      ]),
    );

    const list = await listBills({}, { fetchFn, identity });

    expect(list.bills[0]).toMatchObject({
      id: "88",
      external_id: "ext_88",
      invoice_number: "INV/2627/000088",
      customer_name: "Walk-in Customer",
      customer_phone: "9876543210",
      grand_total: 540,
      paid_amount: 300,
      payment_mode: "UPI",
      status: "issued",
      user_counter: "Counter C02",
    });
    expect(list.bills[0].payments).toMatchObject([{ amount: 300, reference_no: "REF5" }]);
    // The till has no copy of this bill to be waiting to send, so nothing marks it so.
    expect(list.bills[0]).not.toHaveProperty("sync_state");

    expect(list.total).toBe(128);
    expect(list.lastPage).toBe(3);
    expect(list.totalStoreBills).toBe(4210);
  });

  it("asks the store for its credit notes when the return screen needs them", async () => {
    const fetchFn = vi.fn(async () => page([]));

    await listBills({ module: "credit_notes", perPage: 200 }, { fetchFn, identity });

    const url = new URL(String(fetchFn.mock.calls[0][0]), "http://localhost");
    expect(url.searchParams.get("module")).toBe("credit_notes");
    expect(url.searchParams.get("per_page")).toBe("200");
  });

  it("fails when the store will not answer, instead of showing a stale cache", async () => {
    const dead = vi.fn(async () => {
      throw new TypeError("fetch failed");
    });
    await expect(listBills({}, { fetchFn: dead, identity })).rejects.toBeInstanceOf(TransportError);

    const refused = vi.fn(async () => jsonResponse({ success: false, error: "STORE_DISABLED" }, 403));
    await expect(listBills({}, { fetchFn: refused, identity })).rejects.toBeInstanceOf(ServerRefusal);
  });
});
