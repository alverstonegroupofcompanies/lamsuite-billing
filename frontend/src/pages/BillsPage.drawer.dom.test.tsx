import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { configure, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { BillsPage } from "./BillsPage";
import { getMockDatabase, sqliteStorage } from "../lib/db/sqliteStorage";
import { billLine, billRow, billServer, type BillServer, type BillServerOptions } from "../test/billServer";
import { memoryCache } from "../lib/data/memoryCache";
import { resetMockHandlers } from "../lib/ipc/ipcBridge";

/**
 * T3.3 — what the bill drawer shows is what the store filed.
 *
 * The drawer used to render a revision history the till had written to its own device and a
 * balance it had computed itself, so a second counter's edit never appeared and a receipt could be
 * "recorded" on a machine the store had never heard from. Both now come from `/api/invoices`, and
 * the only money write the screen makes is the customer door under an idempotency key.
 */

configure({ asyncUtilTimeout: 5000 });
Element.prototype.scrollIntoView = vi.fn();

function servedStore(options: BillServerOptions = {}): BillServer {
  const server = billServer({
    ...options,
    bills: options.bills ?? [
      billRow({
        id: 84,
        external_id: "till_key_drawer",
        invoice_number: "INV/2627/08801",
        // The register opens on the store's today, so the bill has to be dated there.
        invoice_date: new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Kolkata" }),
        customer_id: 41,
        customer_name: "QA Ledger Customer",
        customer_phone: "9876543210",
        subtotal: 446.43,
        taxable_subtotal: 446.43,
        tax_total: 53.57,
        grand_total: 500,
        paid_amount: 200,
        payment_mode: "Cash",
        payment_status: "partially_paid",
        items: [billLine({ id: 901, qty: 2, unit_price: 30, total_amount: 60 })],
        payments: [{ id: 884, payment_mode: "Cash", amount: 200, status: "received" }],
        history: [
          {
            action: "revised",
            at: "2026-12-05T10:00:00.000000Z",
            actor: "Cashier Anvar",
            reason: "Customer dropped a strip",
            summary: "1 line(s) filed. Total changed from ₹540.00 to ₹500.00",
            old_total: 540,
            new_total: 500,
            counter_code: "C01",
            approval_id: "appr_9",
            approval_mode: "manager",
          },
        ],
      }),
    ],
    // The page's other reads (masters, settings) are not what this test is about.
    otherwise: () => new Response(JSON.stringify({ success: true }), { status: 200, headers: { "Content-Type": "application/json" } }),
  });
  server.install();
  return server;
}

function openDrawer() {
  render(
    <MemoryRouter initialEntries={["/bills"]}>
      <BillsPage />
    </MemoryRouter>
  );
}

async function openBillDrawer() {
  openDrawer();
  fireEvent.click(await screen.findByText("INV/2627/08801"));
  const actions = await screen.findAllByText("View / Actions");
  fireEvent.click(actions[0]);
}

describe("the bill drawer reads the store's bill", () => {
  let server: BillServer;

  beforeEach(async () => {
    resetMockHandlers();
    sqliteStorage.registerMockIpcHandlers();
    getMockDatabase().reset();
    await sqliteStorage.initDatabase();
    memoryCache.clear();
    localStorage.clear();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("shows the store's revision trail, with the operator and the money the store filed", async () => {
    server = servedStore();
    await openBillDrawer();

    expect(await screen.findByText("Audit & Revision Trail")).toBeInTheDocument();
    expect(screen.getByText("EDITED")).toBeInTheDocument();
    // The person who made the change and what it changed, as the store recorded them.
    expect(screen.getByText("Cashier Anvar")).toBeInTheDocument();
    expect(screen.getByText(/Total changed from ₹540\.00 to ₹500\.00/)).toBeInTheDocument();

    // The drawer's figures came from the store's row for this bill, asked by the register's id.
    expect(server.sent("GET", "/api/invoices/84").length).toBeGreaterThan(0);
  });

  it("files a receipt through the customer door and shows the balance the store left", async () => {
    server = servedStore();
    await openBillDrawer();

    fireEvent.click(await screen.findByRole("button", { name: /Receive Payment \(₹300\.00 due\)/ }));
    await screen.findByText("Receive Payment - #INV/2627/08801");

    const amount = screen.getByPlaceholderText("0.00");
    expect((amount as HTMLInputElement).value).toBe("300");
    const reference = screen.getByPlaceholderText("e.g. UTR / Approval code / Cheque No.");
    fireEvent.change(reference, { target: { value: "UPI-UTR-77123" } });

    const dialog = screen.getByText("Receive Payment - #INV/2627/08801").closest('[aria-label="Receive payment"]');
    const mode = dialog?.querySelector("select");
    expect(mode).toBeTruthy();
    fireEvent.change(mode!, { target: { value: "UPI" } });

    fireEvent.click(screen.getByRole("button", { name: /Record Payment Receipt/ }));

    expect(await screen.findByText("Payment receipt recorded successfully!")).toBeInTheDocument();

    const receipt = server.sent("POST", "/api/payments/customer");
    expect(receipt).toHaveLength(1);
    expect(receipt[0].idempotencyKey).toMatch(/^inv_rcpt_till_key_drawer_/);
    expect(receipt[0].body).toMatchObject({
      customer_id: 41,
      amount: 300,
      payment_mode: "UPI",
      reference_no: "UPI-UTR-77123",
      allocations: [{ invoice_id: 84, amount: 300 }],
    });

    // The tenders listed are the store's rows re-read, so the receipt appears without the till
    // appending anything to its own book.
    const tenders = await screen.findByText(/Payment Tenders & Receipts/);
    expect(tenders.textContent).toContain("(2)");
    expect(screen.getByText("UPI-UTR-77123")).toBeInTheDocument();
    await waitFor(() => expect(screen.queryByRole("button", { name: /Receive Payment/ })).toBeNull());
    // Nothing else was written: no local tender, no mirror row, no second door.
    expect(server.calls.filter((c) => c.method === "PUT" || c.method === "DELETE")).toHaveLength(0);
  });

  it("shows the store's refusal of a receipt and keeps its own figures on screen", async () => {
    server = servedStore({
      refuse: [
        {
          method: "POST",
          path: "/api/payments/customer",
          status: 422,
          body: { message: "This bill is already settled in full." },
        },
      ],
    });
    await openBillDrawer();

    fireEvent.click(await screen.findByRole("button", { name: /Receive Payment \(₹300\.00 due\)/ }));
    await screen.findByText("Receive Payment - #INV/2627/08801");
    fireEvent.click(screen.getByRole("button", { name: /Record Payment Receipt/ }));

    expect(await screen.findByText("This bill is already settled in full.")).toBeInTheDocument();
    expect(screen.getByText(/Payment Tenders & Receipts/).textContent).toContain("(1)");
    expect(screen.queryByText("Payment receipt recorded successfully!")).toBeNull();
  });
});
