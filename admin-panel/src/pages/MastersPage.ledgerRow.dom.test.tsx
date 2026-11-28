import { describe, it, expect, beforeEach, vi } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MastersPage } from "./MastersPage";

/**
 * Clicking a customer row opens that party's ledger statement, so the balances on
 * the masters list and the documents behind them are one click apart.
 */

vi.mock("../context/AuthContext", () => ({
  useAuth: () => ({
    hasPermission: () => true,
    isAllStores: false,
    role: "super_admin",
    activeStore: { id: 7, name: "Belagavi Branch", code: "BLG", state_code: "29", store_type: "retail" },
  }),
}));

const customer = {
  id: 91,
  store_id: 7,
  type: "customer",
  name: "Sita Traders",
  phone: "9847000001",
  gstin: "29ABCDE1234F1Z5",
  credit_limit: 5000,
  opening_balance: 0,
  current_balance: 750,
  is_active: true,
  version: 1,
};

const json = (body: unknown) =>
  new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });

let fetchMock: ReturnType<typeof vi.fn>;

beforeEach(() => {
  fetchMock = vi.fn(async (url: RequestInfo | URL) => {
    const target = String(url);
    if (target.includes("/admin/customers/91/ledger")) {
      return json({
        opening_balance: 0,
        current_balance: 750,
        transactions: [
          {
            doc_date: "2026-11-01",
            type: "Invoice",
            doc_number: "INV-7",
            debit: 750,
            credit: 0,
            running_balance: 750,
          },
        ],
      });
    }
    if (target.includes("/admin/parties")) {
      return json({ data: [customer], current_page: 1, last_page: 1, total: 1 });
    }
    return json({ data: [], current_page: 1, last_page: 1, total: 0 });
  });
  vi.spyOn(global, "fetch").mockImplementation(fetchMock as unknown as typeof fetch);
});

describe("MastersPage — party ledger from the row (LEDG-01)", () => {
  it("opens the customer statement when the row itself is clicked", async () => {
    render(<MastersPage />);
    await userEvent.click(await screen.findByRole("button", { name: /Parties & Ledgers/i }));

    await userEvent.click(await screen.findByText("Sita Traders"));

    expect(await screen.findByText(/Sita Traders — Ledger Statement/)).toBeTruthy();
    await waitFor(() => {
      expect(screen.getByText("INV-7")).toBeTruthy();
    });
    expect(
      fetchMock.mock.calls.some(([url]) => String(url).includes("/admin/customers/91/ledger"))
    ).toBe(true);
  });

  it("keeps the edit action from opening the ledger", async () => {
    render(<MastersPage />);
    await userEvent.click(await screen.findByRole("button", { name: /Parties & Ledgers/i }));

    await screen.findByText("Sita Traders");
    await userEvent.click(screen.getByTitle("Edit Party"));

    expect(await screen.findByText(/Edit customer: Sita Traders/)).toBeTruthy();
    expect(screen.queryByText(/Ledger Statement/)).toBeNull();
  });
});
