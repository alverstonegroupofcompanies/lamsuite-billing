import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { configure, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { SalesReturnPage } from "./SalesReturnPage";
import { billLine, billRow, billServer, type BillServer, type BillServerOptions } from "../test/billServer";
import { memoryCache } from "../lib/data/memoryCache";

/**
 * T3.3 (ONL-002/DOC-001) — the returns screen has no book of its own.
 *
 * The register used to be this till's `sales_returns` rows, so a note raised at Counter C02 never
 * showed here, the number was drawn on the device, and a store's refusal still left a note behind
 * locally. Below, every figure comes from the fake store's doors, and no device database is
 * installed at all: the screen has nothing else to read, which is the point.
 */

configure({ asyncUtilTimeout: 5000 });
Element.prototype.scrollIntoView = vi.fn();

const ORIGINAL_ID = 120;
const ORIGINAL_NUMBER = "INV-2026-0001";

/** Four strips at ₹25, taxed at 12% — one strip back is ₹25 taxable, ₹3 tax, ₹28 credit. */
function originalBill() {
  return billRow({
    id: ORIGINAL_ID,
    external_id: "till-key-INV-2026-0001",
    invoice_number: ORIGINAL_NUMBER,
    invoice_date: "2026-11-01",
    customer_id: 41,
    customer_name: "Amit Sharma",
    customer_phone: "9876543210",
    subtotal: 100,
    taxable_subtotal: 100,
    discount_total: 0,
    tax_total: 12,
    cgst_total: 6,
    sgst_total: 6,
    grand_total: 112,
    paid_amount: 112,
    payment_mode: "Cash",
    place_of_supply: "32-Kerala",
    items: [
      billLine({
        id: 501,
        product_id: "prod_dolo_sr",
        product_name: "Dolo 650 Tablet",
        hsn_code: "30049099",
        batch_no: "DL2601",
        expiry_date: "2027-10",
        qty: 4,
        units_per_pack: 1,
        loose_qty: 0,
        unit_price: 25,
        gst_percent: 12,
        taxable_amount: 100,
        cgst_amount: 6,
        sgst_amount: 6,
        total_amount: 112,
      }),
    ],
  });
}

/** A note this counter never held — filed by another till under its own key. */
function otherCounterNote() {
  return billRow({
    id: 88,
    external_id: "sr_other_counter",
    module_key: "credit_note",
    invoice_number: "SR/2627/0005",
    invoice_date: "2026-11-20",
    customer_id: 41,
    customer_name: "Amit Sharma",
    grand_total: 28,
    taxable_subtotal: 25,
    tax_total: 3,
    paid_amount: 28,
    payment_mode: "UPI",
    original_invoice_number: ORIGINAL_NUMBER,
    items: [
      billLine({
        id: 9101,
        product_id: "prod_dolo_sr",
        product_name: "Dolo 650 Tablet",
        batch_no: "DL2601",
        qty: 1,
        units_per_pack: 1,
        total_amount: 28,
        stock_action: "restock",
      }),
    ],
  });
}

function servedStore(options: BillServerOptions = {}): BillServer {
  const server = billServer({
    ...options,
    bills: options.bills ?? [originalBill(), otherCounterNote()],
    otherwise:
      options.otherwise ??
      (() => new Response(JSON.stringify({ success: true }), { status: 200, headers: { "Content-Type": "application/json" } })),
  });
  server.install();

  return server;
}

async function openReturnForm() {
  render(
    <MemoryRouter initialEntries={["/returns/sales"]}>
      <SalesReturnPage />
    </MemoryRouter>
  );
  fireEvent.click(await screen.findByText("New Return (F7)"));
  await screen.findByText("New Sales Return / Credit Note");
}

async function pickOriginalBill() {
  fireEvent.change(screen.getByLabelText(/Or Search Any Bill/i), { target: { value: ORIGINAL_NUMBER } });
  const option = await waitFor(() => {
    const el = document.getElementById(`sales-return-invoice-option-${ORIGINAL_ID}`);
    if (!el) throw new Error(`the store has not offered bill ${ORIGINAL_ID} yet`);

    return el;
  });
  fireEvent.click(option);
  await screen.findByText("Select items to return:");
}

/** Ticking a line puts one unit on the return, which is the quantity the store is told. */
async function returnOneStripAndSave() {
  const row = document.querySelector('[data-return-line="0"]')!;
  fireEvent.click(row.querySelector('input[type="checkbox"]')!);
  await waitFor(() => expect((row.querySelector('input[type="number"]') as HTMLInputElement).value).toBe("1"));
  fireEvent.click(screen.getByRole("button", { name: /Next: Payment/ }));
  fireEvent.click(await screen.findByRole("button", { name: /Save & Print Credit Note/ }));
}

describe("the returns screen reads and writes the store", () => {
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
    server = servedStore();
    render(
      <MemoryRouter initialEntries={["/returns/sales"]}>
        <SalesReturnPage />
      </MemoryRouter>
    );

    const noteNumber = await screen.findByText("SR/2627/0005");
    expect(noteNumber).toBeInTheDocument();
    // The row is the store's bill: the bill it credits and the money it credits, as filed.
    expect(noteNumber.closest("tr")?.textContent).toContain(ORIGINAL_NUMBER);
    expect(noteNumber.closest("tr")?.textContent).toContain("₹ 28.00");

    const list = server.sent("GET", "/api/invoices");
    expect(list).toHaveLength(1);
    expect(list[0].query.module).toBe("credit_notes");
    // The counter's token is the store (R12), so the till never names one.
    expect(list[0].query.store_id).toBeUndefined();
    expect(screen.queryByText("No sales returns yet")).toBeNull();
  });

  it("files a return through the store's door and shows the number the store drew", async () => {
    server = servedStore();
    await openReturnForm();
    await pickOriginalBill();
    await returnOneStripAndSave();

    const toast = await screen.findByText(/Credit Note SR\/2627\/\d{4} created/);
    const noteNumber = toast.textContent!.match(/SR\/2627\/\d{4}/)![0];

    const posts = server.sent("POST", "/api/returns/sales");
    expect(posts).toHaveLength(1);
    expect(posts[0].idempotencyKey).toMatch(/^sr_/);
    expect(posts[0].body).toMatchObject({
      external_id: posts[0].idempotencyKey,
      original_invoice_number: ORIGINAL_NUMBER,
      refund_mode: "Cash",
      items: [{ product_id: "prod_dolo_sr", batch_no: "DL2601", qty: 1, stock_action: "restock" }],
    });

    // The note on the store's book carries the store's own figures, not the till's preview.
    const filed = server.bills.find((row) => row.module_key === "credit_note" && row.external_id === posts[0].idempotencyKey)!;
    expect(filed.invoice_number).toBe(noteNumber);
    expect(filed.taxable_subtotal).toBe(25);
    expect(filed.tax_total).toBe(3);
    expect(filed.grand_total).toBe(28);

    // The screen re-reads the register rather than inserting its own row, then prints the store's
    // note. The register was asked twice unfiltered (on open and after the save); the third credit-note
    // read was the narrowed ask for what this bill already gave back.
    const registerReads = () =>
      server.sent("GET", "/api/invoices").filter((call) => call.query.module === "credit_notes");
    await waitFor(() => expect(registerReads().filter((call) => !call.query.search)).toHaveLength(2));
    expect(registerReads().filter((call) => call.query.search === ORIGINAL_NUMBER)).toHaveLength(1);
    await waitFor(() => expect(document.querySelector("tbody tr")?.textContent).toContain(noteNumber));
    expect(await screen.findByText(`Credit Note Preview - #${noteNumber}`)).toBeInTheDocument();

    // No device write of any kind: the note exists because the store filed it.
    expect(server.calls.filter((call) => call.method === "PUT" || call.method === "DELETE")).toHaveLength(0);
  });

  it("shows the store's refusal, keeps the return on screen and files nothing", async () => {
    server = servedStore({
      refuse: [
        {
          method: "POST",
          path: "/api/returns/sales",
          status: 422,
          body: { error: "BILL_LOCKED", message: "This bill is being edited at Counter C02." },
        },
      ],
    });
    await openReturnForm();
    await pickOriginalBill();
    await returnOneStripAndSave();

    expect(await screen.findByText("This bill is being edited at Counter C02.")).toBeInTheDocument();
    expect(screen.queryByText(/Credit Note SR\/2627/)).toBeNull();
    // A refused write is not retried and leaves no note — on the store or on the device.
    expect(server.sent("POST", "/api/returns/sales")).toHaveLength(1);
    expect(server.bills.filter((row) => row.module_key === "credit_note")).toHaveLength(1);
    expect(screen.getByText("New Sales Return / Credit Note")).toBeInTheDocument();
  });

  it("says the register could not be read instead of showing an empty book", async () => {
    server = servedStore({
      refuse: [
        {
          method: "GET",
          path: "/api/invoices",
          status: 503,
          body: { message: "The register is closed for a stock take." },
        },
      ],
    });
    render(
      <MemoryRouter initialEntries={["/returns/sales"]}>
        <SalesReturnPage />
      </MemoryRouter>
    );

    expect(await screen.findByText("The credit note register could not be read")).toBeInTheDocument();
    expect(screen.getByText("The register is closed for a stock take.")).toBeInTheDocument();
    expect(screen.queryByText("No sales returns yet")).toBeNull();
    expect(screen.queryByText("SR/2627/0005")).toBeNull();
  });
});
