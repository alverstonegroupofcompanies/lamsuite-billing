import { describe, it, expect, beforeEach } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MastersPage } from "./MastersPage";
import { getMockDatabase, sqliteStorage } from "../lib/db/sqliteStorage";

/**
 * The till's party list opens the same statement the books are built from:
 * clicking a customer row reads its invoices and receipts out of the local store.
 */

beforeEach(async () => {
  getMockDatabase().reset();
  await sqliteStorage.initDatabase();

  await sqliteStorage.insertRecord("products", "prod_1", {
    id: "prod_1",
    name: "Paracetamol 500",
    barcode: "100000000001",
    mrp: 10,
    sel_rate: 12,
    gst_percent: 12,
    units_per_pack: 1,
    current_stock: 0,
    is_active: true,
  });

  await sqliteStorage.insertRecord("customers", "cust_sita", {
    id: "cust_sita",
    name: "Sita Traders",
    phone: "9847000001",
    opening_balance: 0,
    outstanding_balance: 450,
    is_active: true,
  });

  await sqliteStorage.insertRecord("invoices", "till_inv_1", {
    id: "till_inv_1",
    module_key: "invoice",
    invoice_number: "INV-101",
    invoice_date: "2026-11-01",
    customer_id: "cust_sita",
    customer_name: "Sita Traders",
    grand_total: 750,
    paid_amount: 300,
    status: "issued",
    created_at: Date.UTC(2026, 10, 1),
  });

  await sqliteStorage.insertRecord("invoice_payments", "till_pay_1", {
    id: "till_pay_1",
    invoice_id: "till_inv_1",
    payment_mode: "UPI",
    amount: 300,
    status: "received",
    created_at: Date.UTC(2026, 10, 1, 12),
  });
});

describe("MastersPage — party ledger from the row (LEDG-01)", () => {
  it("opens the local statement when a customer row is clicked", async () => {
    render(<MastersPage />);

    await userEvent.click(await screen.findByRole("button", { name: /Parties \(1\)/ }));
    await userEvent.click(await screen.findByText("Sita Traders"));

    expect(await screen.findByText(/Sita Traders — Ledger Statement/)).toBeTruthy();
    await waitFor(() => {
      expect(screen.getAllByText("INV-101").length).toBeGreaterThan(0);
    });
    expect(screen.getByText("Closing Balance")).toBeTruthy();
  });
});
