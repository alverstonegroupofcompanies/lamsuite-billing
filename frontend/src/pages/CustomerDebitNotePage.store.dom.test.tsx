import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { configure, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { CustomerDebitNotePage } from "./CustomerDebitNotePage";
import { billLine, billRow, billServer, debitNoteRow, type BillServer, type BillServerOptions } from "../test/billServer";
import { mastersServer } from "../test/mastersServer";
import { memoryCache } from "../lib/data/memoryCache";

/**
 * T3.3 (ONL-001) — the B2B debit note screen has no book of its own.
 *
 * The register used to be this till's `customer_debit_notes` rows: a note another counter registered
 * never appeared, the money on screen was the till's own arithmetic, and a store that refused the
 * note left the cashier holding a saved document. Here every figure is the store's answer, the
 * write goes through `/api/customer-debit-notes` under an idempotency key, and no device database is
 * installed at all — the screen has nothing else to read, which is the point.
 */

configure({ asyncUtilTimeout: 5000 });
Element.prototype.scrollIntoView = vi.fn();

const PARTY = {
  id: 41,
  external_id: "cust_medicare_b2b",
  type: "customer",
  name: "MediCare Pharma B2B",
  gstin: "32AAACM1234F1Z1",
  phone: "9876543210",
  is_active: true,
};

const PRODUCT = {
  id: "prod_dolo_cdn",
  name: "Dolo 650 Tablet",
  hsn_sac_code: "30049099",
  sel_rate: 30,
  mrp: 32,
  gst_percent: 12,
  units_per_pack: 1,
  is_active: true,
};

/** INV-101 (6 strips of DL2601 @ 30) and INV-118 (10 strips of DL2602 @ 28) — the FIFO order. */
function partyBills() {
  return [
    billRow({
      id: 101,
      external_id: "inv_101",
      invoice_number: "INV-101",
      invoice_date: "2026-05-10",
      customer_id: PARTY.id,
      customer_name: PARTY.name,
      customer_gstin: PARTY.gstin,
      place_of_supply: "32-Kerala",
      tax_type: "intra_state",
      subtotal: 180,
      taxable_subtotal: 180,
      discount_total: 0,
      tax_total: 21.6,
      cgst_total: 10.8,
      sgst_total: 10.8,
      igst_total: 0,
      grand_total: 202,
      paid_amount: 202,
      payment_mode: "Bank Transfer",
      items: [
        billLine({
          id: 901,
          product_id: "prod_dolo_cdn",
          batch_no: "DL2601",
          expiry_date: "2027-10",
          qty: 6,
          units_per_pack: 1,
          unit_price: 30,
          gst_percent: 12,
          taxable_amount: 180,
          cgst_amount: 10.8,
          sgst_amount: 10.8,
          total_amount: 201.6,
        }),
      ],
    }),
    billRow({
      id: 118,
      external_id: "inv_118",
      invoice_number: "INV-118",
      invoice_date: "2026-06-15",
      customer_id: PARTY.id,
      customer_name: PARTY.name,
      customer_gstin: PARTY.gstin,
      place_of_supply: "32-Kerala",
      tax_type: "intra_state",
      subtotal: 280,
      taxable_subtotal: 280,
      discount_total: 0,
      tax_total: 33.6,
      cgst_total: 16.8,
      sgst_total: 16.8,
      igst_total: 0,
      grand_total: 314,
      paid_amount: 314,
      payment_mode: "Bank Transfer",
      items: [
        billLine({
          id: 918,
          product_id: "prod_dolo_cdn",
          batch_no: "DL2602",
          expiry_date: "2027-12",
          qty: 10,
          units_per_pack: 1,
          unit_price: 28,
          gst_percent: 12,
          taxable_amount: 280,
          cgst_amount: 16.8,
          sgst_amount: 16.8,
          total_amount: 313.6,
        }),
      ],
    }),
  ];
}

function servedStore(options: BillServerOptions = {}): BillServer {
  const masters = mastersServer({ parties: [PARTY], products: [PRODUCT] });
  const server = billServer({
    ...options,
    bills: options.bills ?? partyBills(),
    debitNotes: options.debitNotes ?? [],
    party:
      options.party ??
      ((customerId) =>
        (masters.rows.parties ?? []).find(
          (row) => String(row.id) === customerId || String(row.external_id ?? "") === customerId,
        ) ?? null),
    otherwise:
      options.otherwise ?? (masters.fetch as unknown as (input: RequestInfo | URL, init: RequestInit) => Promise<Response>),
  });
  server.install();

  return server;
}

function openPage() {
  render(
    <MemoryRouter initialEntries={["/returns/debit-notes"]}>
      <CustomerDebitNotePage />
    </MemoryRouter>,
  );
}

/** The customer picker in the modal: a bare <label> with no htmlFor, so the door names it. */
function customerSelect(): HTMLSelectElement {
  const select = Array.from(document.querySelectorAll("select")).find((el) =>
    Array.from(el.querySelectorAll("option")).some((opt) => opt.textContent === "-- Select Customer --"),
  );
  if (!select) throw new Error("the debit note form has not offered its customer picker");

  return select as HTMLSelectElement;
}

/** A note for 7 strips at ₹30 — enough to run past the end of the oldest bill. */
async function fillNote(number = "DN-MED-777", stated = "500") {
  fireEvent.click(screen.getByRole("button", { name: /New Customer Debit Note/ }));
  await screen.findByText("Reconcile products against past invoices with batch-level FIFO matching.");

  fireEvent.change(customerSelect(), { target: { value: String(PARTY.id) } });
  fireEvent.change(screen.getByPlaceholderText("e.g. DN-2026-99"), { target: { value: number } });
  fireEvent.change(screen.getByPlaceholderText("0.00"), { target: { value: stated } });

  fireEvent.change(screen.getByPlaceholderText("Add product line..."), { target: { value: "Dolo" } });
  fireEvent.click(await screen.findByText("Dolo 650 Tablet"));

  // The buyer's quantity is what the note is priced on; the default line is one strip.
  const qty = await waitFor(() => {
    const field = document.querySelector<HTMLInputElement>('input[type="number"][value="1"]');
    if (!field) throw new Error("the added line has not offered its quantity field");

    return field;
  });
  fireEvent.change(qty, { target: { value: "7" } });
}

describe("the debit note screen reads and writes the store", () => {
  let server: BillServer;

  beforeEach(() => {
    vi.restoreAllMocks();
    memoryCache.clear();
    localStorage.clear();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("lists a note this counter never held, straight off the store's register", async () => {
    server = servedStore({
      debitNotes: [
        debitNoteRow({
          id: 705,
          external_id: "cdn_other_counter",
          debit_note_number: "DN-OTHER-COUNTER",
          customer_id: 88,
          customer_name: "Coastal Drugs",
          customer_dn_amount: 1000,
          our_calculated_amount: 970,
          variance: 30,
          status: "under_verification",
        }),
      ],
    });
    openPage();

    const number = await screen.findByText("#DN-OTHER-COUNTER");
    const row = number.closest("tr")!;
    // The money on the row is the store's verdict, not a till's preview.
    expect(row.textContent).toContain("Coastal Drugs");
    expect(row.textContent).toContain("₹1,000.00");
    expect(row.textContent).toContain("₹970.00");
    expect(row.textContent).toContain("+₹30.00");
    expect(row.textContent).toContain("Option B");
    expect(screen.getByText("1 Records")).toBeInTheDocument();

    const list = server.sent("GET", "/api/customer-debit-notes");
    expect(list).toHaveLength(1);
    // The counter's token is the store (R12), so the till never names one.
    expect(list[0].query.store_id).toBeUndefined();
    expect(screen.queryByText(/No customer debit notes found/)).toBeNull();
  });

  it("registers the note on the store's register and shows the store's arithmetic", async () => {
    server = servedStore();
    openPage();
    await screen.findByText(/No customer debit notes found/);

    await fillNote();
    // Seven strips run past the end of the oldest bill, so the FIFO pass matches two of them.
    fireEvent.click(screen.getByRole("button", { name: /^Auto-Match \(FIFO\)$/ }));
    await screen.findByText(/Auto-matched 2 invoice\(s\) for Dolo 650 Tablet/);
    const billAsks = () => server.sent("GET", "/api/invoices").filter((call) => call.query.module === "invoices");
    await waitFor(() => expect(billAsks().length).toBeGreaterThan(0));
    expect(billAsks()[0].query.customer_id).toBe(String(PARTY.id));

    fireEvent.click(screen.getByRole("button", { name: /Save Note/ }));
    await screen.findByText("Debit Note #DN-MED-777 registered successfully");

    const posts = server.sent("POST", "/api/customer-debit-notes");
    expect(posts).toHaveLength(1);
    expect(posts[0].idempotencyKey).toMatch(/^cdn_/);
    expect(posts[0].body).toMatchObject({ external_id: posts[0].idempotencyKey, debit_note_number: "DN-MED-777" });
    // The till sends the buyer's note; the store's id, number and figures come back, not out of the till.
    expect(posts[0].body).not.toHaveProperty("our_calculated_amount");

    const filed = server.debitNotes[0];
    expect(filed.id).toBe(700);
    expect(filed.customer_id).toBe(String(PARTY.id));
    expect(filed.customer_name).toBe(PARTY.name);
    expect(filed.place_of_supply).toBe("32-Kerala");
    // 7 strips FIFO across INV-101 (6) then INV-118 (1): 201.6 + 31.36, against the ₹500 the buyer wrote.
    expect(filed.lines[0].allocations.map((a: any) => [a.invoice_number, a.return_qty])).toEqual([
      ["INV-101", 6],
      ["INV-118", 1],
    ]);
    expect(filed.our_calculated_amount).toBe(232.96);
    expect(filed.variance).toBe(267.04);
    expect(filed.audit_log.map((entry: any) => entry.action)).toEqual(["DEBIT_NOTE_RECEIVED"]);

    // The table is re-read from the store, so what the cashier now sees is the filed row.
    await waitFor(() => expect(screen.getByText("#DN-MED-777")).toBeInTheDocument());
    const row = screen.getByText("#DN-MED-777").closest("tr")!;
    expect(row.textContent).toContain("₹232.96");
    expect(row.textContent).toContain("+₹267.04");
    expect(server.sent("GET", "/api/customer-debit-notes").length).toBeGreaterThan(1);
    expect(server.sent("PUT")).toHaveLength(0);
    expect(server.sent("DELETE")).toHaveLength(0);
  });

  it("shows the store's refusal and registers nothing", async () => {
    server = servedStore({
      debitNotes: [debitNoteRow({ id: 700, debit_note_number: "DN-MED-777", customer_id: 41, customer_name: PARTY.name })],
    });
    openPage();
    await screen.findByText("#DN-MED-777");

    await fillNote();
    fireEvent.click(screen.getByRole("button", { name: /Save Note/ }));

    expect(await screen.findByText("Debit Note #DN-MED-777 is already registered for this customer.")).toBeInTheDocument();
    expect(server.sent("POST", "/api/customer-debit-notes")).toHaveLength(1);
    // A refused write is not retried and leaves no second row — on the store or on the device.
    expect(server.debitNotes).toHaveLength(1);
    expect(screen.getByText("Reconcile products against past invoices with batch-level FIFO matching.")).toBeInTheDocument();
  });

  it("says the register could not be read instead of showing an empty book", async () => {
    server = servedStore({
      refuse: [
        {
          method: "GET",
          path: "/api/customer-debit-notes",
          status: 503,
          body: { message: "The debit note register is closed for a stock take." },
        },
      ],
    });
    openPage();

    expect(await screen.findByText("The debit note register is closed for a stock take.")).toBeInTheDocument();
    expect(screen.getByText("0 Records")).toBeInTheDocument();
    expect(screen.queryByText("#DN-700")).toBeNull();
  });
});
