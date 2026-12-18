import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { SupplierCombobox } from "./SupplierCombobox";
import { memoryCache } from "../../lib/data/memoryCache";
import { purchaseServer } from "../../test/purchaseServer";

/**
 * T3.4 / ONL-001 — the supplier box on the inward screen reads the store's party book.
 *
 * The list used to come from this machine's own `suppliers` table, and a read that failed was swallowed,
 * so a supplier raised at the other counter was absent and an unreachable store looked like a shop with
 * no suppliers — inviting the operator to quick-add a party the store already has.
 */

const SUPPLIER = {
  id: 101,
  external_id: "sup_101",
  type: "supplier",
  name: "MedLife Distributors",
  gstin: "32AAAAA0000A1Z5",
  phone: "9876543210",
  opening_balance: 5000,
  current_balance: 5000,
  meta: { credit_period_days: 30 },
  is_active: true,
};

const OTHER = {
  id: 102,
  type: "supplier",
  name: "Zenith Agencies",
  opening_balance: 0,
  current_balance: 0,
  is_active: true,
};

beforeEach(() => {
  memoryCache.clear();
});

afterEach(() => {
  vi.unstubAllGlobals();
  memoryCache.clear();
});

describe("SupplierCombobox — the store's directory", () => {
  it("lists the suppliers the store has, with the store's balance", async () => {
    const store = purchaseServer({ parties: [SUPPLIER, OTHER] });
    store.install();

    render(<SupplierCombobox value="" selectedSupplier={null} onChange={() => {}} />);
    await userEvent.click(screen.getByRole("combobox"));

    await waitFor(() => expect(screen.getByText("MedLife Distributors")).toBeInTheDocument());
    expect(screen.getByText("Zenith Agencies")).toBeInTheDocument();
    expect(screen.getByText(/Bal: ₹5,000\.00/)).toBeInTheDocument();
    // The answers came through the store's door, and this machine's own tables were never opened.
    expect(store.sent("GET", "/api/till/masters/parties")).toHaveLength(1);
  });

  it("names a refused directory instead of inviting a duplicate supplier", async () => {
    const store = purchaseServer({
      parties: [SUPPLIER, OTHER],
      refuse: [{ path: "/api/till/masters/parties", status: 503, body: { message: "The store is not answering." } }],
    });
    store.install();

    render(<SupplierCombobox value="" selectedSupplier={null} onChange={() => {}} />);
    await userEvent.click(screen.getByRole("combobox"));
    await userEvent.type(screen.getByRole("combobox"), "Medlife");

    await waitFor(() => expect(screen.getByText(/not answering/i)).toBeInTheDocument());
    // The empty-book invitation must not show while the book is unread.
    expect(screen.queryByText(/press enter to add/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/add as new supplier/i)).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: /retry/i })).toBeInTheDocument();
  });
});
