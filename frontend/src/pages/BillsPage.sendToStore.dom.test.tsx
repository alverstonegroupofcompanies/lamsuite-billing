import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { configure, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { BillsPage } from "./BillsPage";
import { billLine, billRow, billServer, type BillRow, type BillServer } from "../test/billServer";
import { memoryCache } from "../lib/data/memoryCache";
import { resetMockHandlers } from "../lib/ipc/ipcBridge";
import { shortcutDispatcher } from "../lib/keyboard/shortcutDispatcher";

/**
 * Inter-store trading, seller side: the bill drawer offers "Send to Store" for a
 * posted invoice, names the linked buyer before anything is sent, and treats the
 * server's send-once replay (200) as success. A refusal is shown with the store's
 * own message; a store with no seller links points the cashier at the owner.
 */

configure({ asyncUtilTimeout: 5000 });
Element.prototype.scrollIntoView = vi.fn();

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

function sellerLink(overrides: Record<string, unknown> = {}) {
  return {
    id: 11,
    role: "seller",
    counterpart: { store_id: 7, name: "Buyer Mart", gstin: "29ABCDE1234F1Z5", state_code: "29" },
    party_id: 31,
    enabled: true,
    auto_accept: false,
    buyer_rate_rule: "seller_rate",
    mismatch_tolerance_paise: 0,
    ...overrides,
  };
}

function sentDocument(overrides: Record<string, unknown> = {}) {
  return {
    id: 501,
    status: "sent",
    seller_invoice_number: "INV/2627/08801",
    seller_grand_total: 500,
    buyer_store: { id: 7, name: "Buyer Mart" },
    ...overrides,
  };
}

interface SendServerOptions {
  bills?: BillRow[];
  links?: unknown[];
  sendStatus?: number;
  sendBody?: unknown;
}

function servedStore(options: SendServerOptions = {}): BillServer {
  const server = billServer({
    bills: options.bills ?? [
      billRow({
        id: 84,
        external_id: "till_key_send",
        invoice_number: "INV/2627/08801",
        invoice_date: new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Kolkata" }),
        customer_name: "QA Send Customer",
        customer_phone: "9876543210",
        subtotal: 446.43,
        taxable_subtotal: 446.43,
        tax_total: 53.57,
        grand_total: 500,
        paid_amount: 500,
        items: [billLine({ id: 901, qty: 2, unit_price: 30, total_amount: 60 })],
      }),
    ],
    otherwise: (input) => {
      const path = String(input).replace(/^https?:\/\/[^/]+/, "");
      if (path.startsWith("/api/inter-store/links")) {
        return json({ links: options.links ?? [sellerLink()] });
      }
      if (/^\/api\/invoices\/[^/]+\/send-to-store/.test(path)) {
        return json(options.sendBody ?? { document: sentDocument() }, options.sendStatus ?? 201);
      }
      return json({ success: true });
    },
  });
  server.install();
  return server;
}

async function openBillDrawer() {
  render(
    <MemoryRouter initialEntries={["/bills"]}>
      <BillsPage />
    </MemoryRouter>
  );
  fireEvent.click(await screen.findByText("INV/2627/08801"));
  await screen.findByText(/Payment Tenders & Receipts/);
}

describe("the bill drawer sends a posted bill to a linked store", () => {
  let server: BillServer;

  beforeEach(() => {
    resetMockHandlers();
    memoryCache.clear();
    localStorage.clear();
  });

  afterEach(() => {
    shortcutDispatcher.uninstall();
    vi.unstubAllGlobals();
    memoryCache.clear();
  });

  it("offers Send to Store on an issued invoice, with its shortcut in the title", async () => {
    server = servedStore();
    await openBillDrawer();

    const button = await screen.findByRole("button", { name: /Send to Store/ });
    expect(button).toBeInTheDocument();
    expect(button.getAttribute("title")).toContain("Alt+Shift+S");
  });

  it("shows which store a bill was sent to, in the list and in the drawer (IST-018)", async () => {
    server = servedStore({
      bills: [
        billRow({
          id: 84,
          external_id: "till_key_send",
          invoice_number: "INV/2627/08801",
          invoice_date: new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Kolkata" }),
          customer_name: "QA Send Customer",
          customer_phone: "9876543210",
          subtotal: 446.43,
          taxable_subtotal: 446.43,
          tax_total: 53.57,
          grand_total: 500,
          paid_amount: 500,
          items: [billLine({ id: 901, qty: 2, unit_price: 30, total_amount: 60 })],
          inter_store_status: "received",
          inter_store_to_store: "Buyer Mart",
          inter_store_document_id: 501,
        } as never),
      ],
    });
    await openBillDrawer();

    expect(screen.getAllByTestId("inter-store-badge")[0].textContent).toContain("Buyer Mart");
    const note = await screen.findByTestId("inter-store-sent-note");
    expect(note.textContent).toContain("Sent to Buyer Mart");
    expect(note.textContent).toContain("received");
  });

  it("does not offer Send to Store on a cancelled bill", async () => {
    server = servedStore({
      bills: [
        billRow({
          id: 84,
          invoice_number: "INV/2627/08801",
          invoice_date: new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Kolkata" }),
          status: "cancelled",
          cancel_reason: "Wrong party",
          grand_total: 500,
        }),
      ],
    });
    await openBillDrawer();

    expect(await screen.findByText(/Cancellation Reason/)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Send to Store/ })).toBeNull();
  });

  it("does not offer Send to Store on a quotation", async () => {
    server = servedStore({
      bills: [
        billRow({
          id: 84,
          invoice_number: "INV/2627/08801",
          invoice_date: new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Kolkata" }),
          module_key: "quotation",
          grand_total: 500,
        }),
      ],
    });
    await openBillDrawer();

    expect(await screen.findByText(/Quotation: INV\/2627\/08801/)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Send to Store/ })).toBeNull();
  });

  it("sends the bill once the buyer is confirmed and shows the store's answer (201)", async () => {
    server = servedStore();
    await openBillDrawer();

    fireEvent.click(await screen.findByRole("button", { name: /Send to Store/ }));
    const dialog = (await screen.findByText("Send to Store - #INV/2627/08801")).closest(
      '[aria-label="Send to store"]'
    );

    // The confirm names the target store, its GSTIN, the bill and its money.
    expect(dialog).toHaveTextContent("Buyer Mart");
    expect(dialog).toHaveTextContent("GSTIN: 29ABCDE1234F1Z5");
    expect(dialog).toHaveTextContent("INV/2627/08801");
    expect(dialog).toHaveTextContent("₹ 500.00");

    fireEvent.click(screen.getByRole("button", { name: /Send Bill/ }));

    expect(await screen.findByText("Sent INV/2627/08801 to Buyer Mart")).toBeInTheDocument();
    await waitFor(() => expect(screen.queryByText("Send to Store - #INV/2627/08801")).toBeNull());

    const sends = server.sent("POST", "/api/invoices/84/send-to-store");
    expect(sends).toHaveLength(1);
    expect(sends[0].body).toMatchObject({ to_store_id: 7 });
    expect(sends[0].idempotencyKey).toMatch(/^inv_send_/);
  });

  it("treats the server's send-once replay (200) as success, not a second send", async () => {
    server = servedStore({ sendStatus: 200 });
    await openBillDrawer();

    fireEvent.click(await screen.findByRole("button", { name: /Send to Store/ }));
    await screen.findByText("Send to Store - #INV/2627/08801");
    fireEvent.click(screen.getByRole("button", { name: /Send Bill/ }));

    expect(await screen.findByText("Already sent to Buyer Mart — status sent")).toBeInTheDocument();
    expect(server.sent("POST", "/api/invoices/84/send-to-store")).toHaveLength(1);
  });

  it("shows the store's refusal verbatim when it will not take the send (422)", async () => {
    server = servedStore({
      sendStatus: 422,
      sendBody: {
        message: "No trading link exists with this store.",
        errors: { to_store_id: ["No trading link exists with this store."] },
      },
    });
    await openBillDrawer();

    fireEvent.click(await screen.findByRole("button", { name: /Send to Store/ }));
    await screen.findByText("Send to Store - #INV/2627/08801");
    fireEvent.click(screen.getByRole("button", { name: /Send Bill/ }));

    expect(await screen.findByText("No trading link exists with this store.")).toBeInTheDocument();
    expect(screen.queryByText(/Sent INV\/2627\/08801 to/)).toBeNull();
  });

  it("points the cashier at the owner when this store has no seller links", async () => {
    server = servedStore({ links: [] });
    await openBillDrawer();

    fireEvent.click(await screen.findByRole("button", { name: /Send to Store/ }));

    expect(
      await screen.findByText(/Ask the owner to link this store with a buyer store in the admin panel/)
    ).toBeInTheDocument();
    expect(screen.queryByText("Send to Store - #INV/2627/08801")).toBeNull();
    expect(server.sent("POST", "/send-to-store")).toHaveLength(0);
  });

  it("lets the cashier pick between linked buyers, and never offers buyer-role or disabled links", async () => {
    server = servedStore({
      links: [
        sellerLink(),
        sellerLink({
          id: 12,
          counterpart: { store_id: 9, name: "Second Pharmacy", gstin: "27XYZAB5678C1Z2", state_code: "27" },
        }),
        sellerLink({
          id: 13,
          role: "buyer",
          counterpart: { store_id: 10, name: "We Sell To Them", gstin: null, state_code: null },
        }),
        sellerLink({
          id: 14,
          enabled: false,
          counterpart: { store_id: 11, name: "Switched Off Store", gstin: null, state_code: null },
        }),
      ],
      sendBody: { document: sentDocument({ buyer_store: { id: 9, name: "Second Pharmacy" } }) },
    });
    await openBillDrawer();

    fireEvent.click(await screen.findByRole("button", { name: /Send to Store/ }));
    const dialog = (await screen.findByText("Send to Store - #INV/2627/08801")).closest(
      '[aria-label="Send to store"]'
    );
    const select = dialog?.querySelector("select");
    expect(select).toBeTruthy();
    const optionText = Array.from(select!.querySelectorAll("option")).map((o) => o.textContent);
    expect(optionText.join(" ")).toContain("Buyer Mart");
    expect(optionText.join(" ")).toContain("Second Pharmacy");
    expect(optionText.join(" ")).not.toContain("We Sell To Them");
    expect(optionText.join(" ")).not.toContain("Switched Off Store");

    fireEvent.change(select!, { target: { value: "9" } });
    expect(screen.getByText(/GSTIN: 27XYZAB5678C1Z2/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /Send Bill/ }));

    expect(await screen.findByText("Sent INV/2627/08801 to Second Pharmacy")).toBeInTheDocument();
    const sends = server.sent("POST", "/api/invoices/84/send-to-store");
    expect(sends).toHaveLength(1);
    expect(sends[0].body).toMatchObject({ to_store_id: 9 });
  });

  it("opens with Alt+Shift+S while the drawer is open, confirms with Enter and closes with Escape", async () => {
    shortcutDispatcher.install();
    server = servedStore();
    await openBillDrawer();

    fireEvent.keyDown(window, { key: "S", altKey: true, shiftKey: true });
    const heading = await screen.findByText("Send to Store - #INV/2627/08801");

    // Escape closes the confirm without sending anything.
    fireEvent.keyDown(window, { key: "Escape" });
    await waitFor(() => expect(screen.queryByText("Send to Store - #INV/2627/08801")).toBeNull());
    expect(server.sent("POST", "/send-to-store")).toHaveLength(0);

    // Reopen with the chord; Enter confirms the send.
    fireEvent.keyDown(window, { key: "S", altKey: true, shiftKey: true });
    const reopened = await screen.findByText("Send to Store - #INV/2627/08801");
    fireEvent.keyDown(reopened, { key: "Enter", bubbles: true });

    expect(await screen.findByText("Sent INV/2627/08801 to Buyer Mart")).toBeInTheDocument();
    expect(server.sent("POST", "/api/invoices/84/send-to-store")).toHaveLength(1);
    expect(heading).toBeTruthy();
  });
});