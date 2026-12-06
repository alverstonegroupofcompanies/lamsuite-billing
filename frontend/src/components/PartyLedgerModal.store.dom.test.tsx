import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import { PartyLedgerModal } from "./PartyLedgerModal";
import { mastersServer, type MastersServer } from "../test/mastersServer";
import { memoryCache } from "../lib/data/memoryCache";
import type { PartyMaster } from "../lib/masters/partiesStore";

/**
 * T3.3 / ONL-001 — the statement a counter opens for a party is the store's book.
 *
 * The modal used to read the bills, receipts and inward bills sitting on this machine and add up its
 * own running balance, which is how one account came to have two balances. No device database is
 * installed for any test below: the screen has nothing else to read, which is the point.
 */

const PARTY: Record<string, unknown> = {
  id: 41,
  external_id: "cust_city_medicals",
  type: "customer",
  name: "City Medicals",
  phone: "9876543210",
  gstin: "32AAACB5678K1Z9",
  opening_balance: 500,
  current_balance: 830,
  is_active: true,
};

const QUIET: Record<string, unknown> = {
  id: 44,
  type: "supplier",
  name: "Nilgiri Traders",
  opening_balance: 0,
  current_balance: 0,
  is_active: true,
};

const STATEMENT = {
  opening_balance: 500,
  current_balance: 830,
  rows: [
    { date: "2026-11-01", type: "Invoice", doc_number: "INV-A", debit: 1000, credit: 0, running_balance: 1500 },
    { date: "2026-11-01", type: "Payment", doc_number: "RCPT-INV-A", debit: 0, credit: 400, running_balance: 1100 },
    { date: "2026-11-15", type: "Credit Note", doc_number: "CN-1", debit: 0, credit: 118, running_balance: 782 },
  ],
};

function servedStore(options: Record<string, unknown> = {}): MastersServer {
  return mastersServer({
    parties: [PARTY, QUIET],
    ledgers: { "41": STATEMENT },
    ...options,
  });
}

const party = (over: Partial<PartyMaster> = {}): PartyMaster => ({
  id: "41",
  type: "customer",
  name: "City Medicals",
  phone: "9876543210",
  gstin: "32AAACB5678K1Z9",
  opening_balance: 500,
  is_active: true,
  ...over,
});

describe("the party ledger screen reads the store", () => {
  let server: MastersServer;

  beforeEach(() => {
    memoryCache.clear();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("prints the rows the store filed and the balance the store ran", async () => {
    server = servedStore();
    vi.stubGlobal("fetch", server.fetch);
    render(<PartyLedgerModal party={party()} onClose={vi.fn()} />);

    const first = await screen.findByText("INV-A");
    expect(screen.getByText("City Medicals — Ledger Statement")).toBeInTheDocument();
    expect(first.closest("tr")?.textContent).toContain("1,000.00");
    expect(first.closest("tr")?.textContent).toContain("1,500.00");
    expect(screen.getByText("RCPT-INV-A").closest("tr")?.textContent).toContain("400.00");
    expect(screen.getByText("CN-1").closest("tr")?.textContent).toContain("782.00");

    // Opening and closing are the store's figures, not a balance this screen worked out.
    const opening = screen.getByText("Opening Balance").parentElement?.textContent ?? "";
    const closing = screen.getByText("Closing Balance").parentElement?.textContent ?? "";
    expect(opening).toContain("500.00");
    expect(closing).toContain("782.00");

    const asks = server.calls.filter((call) => call.path.endsWith("/ledger"));
    expect(asks).toHaveLength(1);
    expect(asks[0].path).toBe("/api/till/masters/parties/41/ledger");
    expect(asks[0].query.store_id).toBeUndefined();
  });

  it("says the store would not answer rather than showing a party an empty book", async () => {
    server = servedStore({ refuseLedger: { message: "The ledger is closed for a stock take." } });
    vi.stubGlobal("fetch", server.fetch);
    render(<PartyLedgerModal party={party()} onClose={vi.fn()} />);

    expect(await screen.findByText("The party ledger could not be read")).toBeInTheDocument();
    expect(screen.getByText("The ledger is closed for a stock take.")).toBeInTheDocument();
    expect(screen.queryByText("No transactions found for this party.")).toBeNull();
    await waitFor(() => expect(server.calls.filter((call) => call.path.endsWith("/ledger"))).toHaveLength(1));
  });

  it("shows an account with nothing on it as an empty statement, not a failure", async () => {
    server = servedStore();
    vi.stubGlobal("fetch", server.fetch);
    render(<PartyLedgerModal party={party({ id: "44", type: "supplier", name: "Nilgiri Traders" })} onClose={vi.fn()} />);

    expect(await screen.findByText("No transactions found for this party.")).toBeInTheDocument();
    expect(screen.queryByText("The party ledger could not be read")).toBeNull();
    expect(server.calls.filter((call) => call.path.endsWith("/ledger")).map((call) => call.path)).toEqual([
      "/api/till/masters/parties/44/ledger",
    ]);
  });
});
