import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { PurchasesPage } from "./PurchasesPage";
import { sqliteStorage } from "../lib/db/sqliteStorage";
import { supplierLedgerService } from "../lib/purchases/supplierLedgerService";
import { purchaseOrderService } from "../lib/purchases/purchaseOrderService";
import { purchaseServer } from "../test/purchaseServer";
import { withMasters } from "../test/mastersFixture";

/**
 * T3.4 / ONL-001 — the ledger tab is the store's book of what it owes.
 *
 * The supplier picker, the statement and the ageing used to be worked out of this machine's copies of
 * the party, bill and payment rows, so a supplier raised next door was missing here and an unreachable
 * store still showed a balance sheet. Each of the three shows its own failed read.
 */

const PARTIES = [{ id: 4, external_id: "sup_devi", name: "Devi Pharma" }];

function fakeStore(refuse: Parameters<typeof purchaseServer>[0]["refuse"] = []) {
  const store = purchaseServer({
    parties: PARTIES,
    products: [],
    purchases: [],
    refuse,
    otherwise: withMasters(
      vi.fn(async () => ({ ok: true, status: 200, json: async () => ({}) }) as unknown as typeof fetch)
    ),
  });
  store.install();

  return store;
}

async function openLedgerTab() {
  fireEvent.click(await screen.findByRole("button", { name: /Supplier Ledger & Ageing/i }));
}

beforeEach(() => {
  vi.restoreAllMocks();
  vi.spyOn(sqliteStorage, "findAll").mockResolvedValue([]);
  vi.spyOn(purchaseOrderService, "getAllOrders").mockResolvedValue([]);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("Purchases ledger tab reads the store", () => {
  it("says the supplier book could not be read instead of offering an empty picker", async () => {
    vi.spyOn(supplierLedgerService, "getAllSuppliers").mockRejectedValue(new Error("The store is not answering."));
    vi.spyOn(supplierLedgerService, "getSupplierAgeingAnalysis").mockResolvedValue([]);
    fakeStore();

    render(
      <MemoryRouter initialEntries={["/purchases"]}>
        <PurchasesPage />
      </MemoryRouter>
    );
    await openLedgerTab();

    await waitFor(() =>
      expect(screen.getByText(/Could not read the supplier book from the store/i)).toBeInTheDocument()
    );
    expect(screen.getByText(/not because the shop has no suppliers/i)).toBeInTheDocument();
    // The picker is empty under the sentence that explains it, and says the read failed rather than
    // "no suppliers on the store", which would invite a quick-add of a party the store already has.
    const options = [...document.querySelectorAll("select option")].map((o) => o.textContent);
    expect(options).toContain("No suppliers read");
    expect(options).not.toContain("No suppliers on the store");
    expect(screen.getByRole("button", { name: /Retry/i })).toBeInTheDocument();
  });

  it("shows the store's own statement rows and its credit period", async () => {
    vi.spyOn(supplierLedgerService, "getAllSuppliers").mockResolvedValue([
      { id: "101", name: "MedLife Distributors", outstanding_balance: 2500, is_active: true },
    ]);
    vi.spyOn(supplierLedgerService, "getSupplierAgeingAnalysis").mockResolvedValue([]);
    vi.spyOn(supplierLedgerService, "getSupplierStatement").mockResolvedValue({
      supplier: { id: "101", name: "MedLife Distributors", credit_period_days: 45, outstanding_balance: 2500 } as never,
      entries: [
        {
          id: "e1",
          party_id: "101",
          party_type: "supplier",
          entry_date: "2026-10-05",
          reference_type: "PURCHASE_BILL",
          reference_id: "7",
          reference_number: "SUP-77",
          debit_amount: 0,
          credit_amount: 5000,
          running_balance: 6000,
          created_at: 0,
        },
      ],
      summary: {
        openingBalance: 1000,
        totalPurchases: 5000,
        totalPayments: 0,
        totalReturns: 0,
        closingBalance: 6000,
      },
    } as never);
    fakeStore();

    render(
      <MemoryRouter initialEntries={["/purchases"]}>
        <PurchasesPage />
      </MemoryRouter>
    );
    await openLedgerTab();

    expect(await screen.findByText("SUP-77")).toBeInTheDocument();
    // The credit period printed beside the account is the one the store holds for it.
    expect(screen.getByText(/Credit Period:/)).toHaveTextContent("45 Days");
    expect(screen.getByText("₹6000.00")).toBeInTheDocument();
  });

  it("takes the credit period from the account rather than inventing thirty days", async () => {
    vi.spyOn(supplierLedgerService, "getAllSuppliers").mockResolvedValue([
      { id: "101", name: "MedLife Distributors", outstanding_balance: 0, is_active: true },
    ]);
    vi.spyOn(supplierLedgerService, "getSupplierAgeingAnalysis").mockResolvedValue([]);
    vi.spyOn(supplierLedgerService, "getSupplierStatement").mockResolvedValue({
      supplier: { id: "101", name: "MedLife Distributors", credit_period_days: null } as never,
      entries: [],
      summary: { openingBalance: 0, totalPurchases: 0, totalPayments: 0, totalReturns: 0, closingBalance: 0 },
    } as never);
    fakeStore();

    render(
      <MemoryRouter initialEntries={["/purchases"]}>
        <PurchasesPage />
      </MemoryRouter>
    );
    await openLedgerTab();

    await waitFor(() => expect(screen.getByText("MedLife Distributors")).toBeInTheDocument());
    const creditLine = screen.getByText(/Credit Period:/);
    expect(creditLine).toHaveTextContent("not set on the account");
    // No number of days is printed for an account the panel never gave a credit period to.
    expect(creditLine.textContent).not.toMatch(/\d+ Days/);
  });

  it("shows a refused statement as a failed read, not as an account with no entries", async () => {
    vi.spyOn(supplierLedgerService, "getAllSuppliers").mockResolvedValue([
      { id: "101", name: "MedLife Distributors", outstanding_balance: 0, is_active: true },
    ]);
    vi.spyOn(supplierLedgerService, "getSupplierAgeingAnalysis").mockResolvedValue([]);
    vi.spyOn(supplierLedgerService, "getSupplierStatement").mockRejectedValue(
      new Error("The ledger door is closed.")
    );
    fakeStore();

    render(
      <MemoryRouter initialEntries={["/purchases"]}>
        <PurchasesPage />
      </MemoryRouter>
    );
    await openLedgerTab();

    await waitFor(() =>
      expect(screen.getByText(/Could not read this account from the store/i)).toBeInTheDocument()
    );
    expect(screen.getByText("The statement could not be read, so nothing is listed.")).toBeInTheDocument();
    expect(screen.queryByText("No transactions recorded for this supplier")).not.toBeInTheDocument();
  });

  it("says the payables could not be read instead of showing nobody owing", async () => {
    vi.spyOn(supplierLedgerService, "getAllSuppliers").mockResolvedValue([]);
    vi.spyOn(supplierLedgerService, "getSupplierAgeingAnalysis").mockRejectedValue(
      new Error("The store is not answering.")
    );
    fakeStore();

    render(
      <MemoryRouter initialEntries={["/purchases"]}>
        <PurchasesPage />
      </MemoryRouter>
    );
    await openLedgerTab();

    await waitFor(() =>
      expect(screen.getByText(/Could not read the payables from the store/i)).toBeInTheDocument()
    );
    expect(screen.getByText(/does not mean nothing is owed/i)).toBeInTheDocument();
    // The ageing is the store's register: a refused read asks once and never falls back to the device.
    expect(supplierLedgerService.getSupplierAgeingAnalysis).toHaveBeenCalledTimes(1);
  });
});
