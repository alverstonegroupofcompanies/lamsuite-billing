import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { MastersPage } from "./MastersPage";
import { mastersServer, type MastersServer } from "../test/mastersServer";
import { memoryCache } from "../lib/data/memoryCache";

/**
 * T3.3 (LEDG-01) — clicking a party row opens the store's statement.
 *
 * The row used to add up the invoices, receipts and inward bills sitting on this machine, so the same
 * customer could be printed at two balances by two counters. Nothing here installs a device database:
 * the click names the party on the store's ledger door and the screen prints the rows it answers with.
 */

const SITA = {
  id: 51,
  external_id: "cust_sita",
  type: "customer",
  name: "Sita Traders",
  phone: "9847000001",
  opening_balance: 0,
  current_balance: 450,
  is_active: true,
};

let server: MastersServer;

beforeEach(() => {
  memoryCache.clear();
  server = mastersServer({
    parties: [SITA],
    ledgers: {
      "51": {
        opening_balance: 0,
        current_balance: 450,
        rows: [
          { date: "2026-11-01", type: "Invoice", doc_number: "INV-101", debit: 750, credit: 0, running_balance: 750 },
          { date: "2026-11-01", type: "Payment", doc_number: "RCPT-INV-101", debit: 0, credit: 300, running_balance: 450 },
        ],
      },
    },
  });
  vi.stubGlobal("fetch", server.fetch);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("MastersPage — party ledger from the row (LEDG-01)", () => {
  it("opens the store's statement when a customer row is clicked", async () => {
    render(
      <MemoryRouter initialEntries={["/masters/products"]}>
        <Routes>
          <Route path="/masters/:tab?" element={<MastersPage />} />
        </Routes>
      </MemoryRouter>
    );

    await userEvent.click(await screen.findByRole("tab", { name: /Parties/ }));
    await userEvent.click(await screen.findByText("Sita Traders"));

    expect(await screen.findByText(/Sita Traders — Ledger Statement/)).toBeTruthy();
    const billRow = await waitFor(() => {
      const cell = screen.getByText("INV-101");
      const row = cell.closest("tr");
      if (!row?.textContent?.includes("750.00")) throw new Error("the store has not answered yet");

      return row;
    });
    expect(billRow.textContent).toContain("750.00");
    expect(screen.getByText("Closing Balance").parentElement?.textContent).toContain("450.00");

    const asks = server.calls.filter((call) => call.path.endsWith("/ledger"));
    expect(asks).toHaveLength(1);
    expect(asks[0].path).toBe("/api/till/masters/parties/51/ledger");
    // The counter's token is the store (R12): the ask names a party, never a branch.
    expect(asks[0].query.store_id).toBeUndefined();
  });
});
