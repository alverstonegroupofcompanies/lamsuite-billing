import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { ServerRefusal } from "../data/transport";
import { getPartyLedgerStatement } from "./partyLedger";
import { mastersServer, type MastersServer } from "../../test/mastersServer";
import type { PartyMaster } from "./partiesStore";

/**
 * T3.3 / ONL-001 — the ledger a counter opens is the store's statement.
 *
 * The screen used to work this book out itself from the bills, receipts, inward bills and ledger
 * entries sitting on the machine, so two counters printed two balances for one account and a bill
 * sold next door was missing. Every figure below arrives from the store's own ledger door — including
 * the running balance, which the till no longer adds up — and a store that will not answer is a
 * failure the counter sees, never an empty book.
 */

const CITY = {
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

const COASTAL = {
  id: 42,
  type: "supplier",
  name: "Coastal Suppliers",
  phone: "9876500042",
  opening_balance: 1000,
  current_balance: 2500,
  is_active: true,
};

const RAO = { id: 43, type: "doctor", name: "Dr. Rao", reg_no: "KMC-1", is_active: true };

/** The statement as the store's ledger door filed it, keyed by the party's row id. */
const BOOKS: Record<string, unknown> = {
  "41": {
    opening_balance: 500,
    current_balance: 830,
    rows: [
      { date: "2026-11-01", type: "Invoice", doc_number: "INV-A", debit: "1000.00", credit: 0, running_balance: 1500 },
      { date: "2026-11-01", type: "Payment", doc_number: "RCPT-INV-A", debit: 0, credit: "400.00", running_balance: 1100 },
      { date: "2026-11-10", type: "Payment", doc_number: "RCT-1", debit: 0, credit: 200, running_balance: 900 },
      { date: "2026-11-15", type: "Credit Note", doc_number: "CN-1", debit: 0, credit: 118, running_balance: 782 },
    ],
  },
  "42": {
    opening_balance: 1000,
    current_balance: 2500,
    rows: [
      { date: "2026-10-05", type: "Purchase Bill", doc_number: "SUP-77", debit: 0, credit: 5000, running_balance: 6000 },
      { date: "2026-11-20", type: "Payment", doc_number: "PAY-1", debit: 2000, credit: 0, running_balance: 4000 },
    ],
  },
};

function servedStore(): MastersServer {
  return mastersServer({
    parties: [CITY, COASTAL, RAO],
    ledgers: BOOKS as MastersServer["rows"]["ledgers"],
  });
}

const held = (over: Partial<PartyMaster>): PartyMaster => ({
  id: "41",
  type: "customer",
  name: "City Medicals",
  is_active: true,
  ...over,
});

describe("the party ledger is the store's statement", () => {
  let server: MastersServer;

  beforeEach(() => {
    server = servedStore();
    vi.stubGlobal("fetch", server.fetch);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("renders the rows the store ran, with the balance it opened the account with", async () => {
    const statement = await getPartyLedgerStatement(held({}));

    expect(statement.openingBalance).toBe(500);
    expect(statement.closingBalance).toBe(782);
    expect(statement.rows).toEqual([
      { date: "2026-11-01", type: "Invoice", docNumber: "INV-A", debit: 1000, credit: 0, runningBalance: 1500 },
      { date: "2026-11-01", type: "Payment", docNumber: "RCPT-INV-A", debit: 0, credit: 400, runningBalance: 1100 },
      { date: "2026-11-10", type: "Payment", docNumber: "RCT-1", debit: 0, credit: 200, runningBalance: 900 },
      { date: "2026-11-15", type: "Credit Note", docNumber: "CN-1", debit: 0, credit: 118, runningBalance: 782 },
    ]);

    // One ask, on the store's own door, naming no store: the counter's token is the store (R12).
    const asks = server.calls.filter((call) => call.method === "GET" && call.path.endsWith("/ledger"));
    expect(asks).toHaveLength(1);
    expect(asks[0].path).toBe("/api/till/masters/parties/41/ledger");
    expect(asks[0].query.store_id).toBeUndefined();
    expect(asks[0].body).toBeNull();
  });

  it("asks the same door for a supplier, whose money runs the other way", async () => {
    const statement = await getPartyLedgerStatement(
      held({ id: "42", type: "supplier", name: "Coastal Suppliers" })
    );

    // The store decides the direction of the balance; the till only prints what it is told.
    expect(statement.openingBalance).toBe(1000);
    expect(statement.closingBalance).toBe(4000);
    expect(statement.rows.map((row) => [row.type, row.docNumber, row.debit, row.credit, row.runningBalance])).toEqual([
      ["Purchase Bill", "SUP-77", 0, 5000, 6000],
      ["Payment", "PAY-1", 2000, 0, 4000],
    ]);
    expect(server.calls.filter((call) => call.path.endsWith("/ledger")).map((call) => call.path)).toEqual([
      "/api/till/masters/parties/42/ledger",
    ]);
  });

  it("does not ask the store about an account it keeps no ledger of", async () => {
    const statement = await getPartyLedgerStatement(held({ id: "43", type: "doctor", name: "Dr. Rao" }));

    // The header travels with the statement, so an account with no statement has no header either.
    expect(statement).toEqual({ party: null, openingBalance: 0, closingBalance: 0, rows: [] });
    expect(server.calls.filter((call) => call.path.endsWith("/ledger"))).toHaveLength(0);
  });

  it("fails when the store will not say, instead of showing a party an empty book", async () => {
    const silent = mastersServer({
      parties: [CITY],
      ledgers: BOOKS as MastersServer["rows"]["ledgers"],
      refuseLedger: { message: "The ledger is closed for a stock take." },
    });
    vi.stubGlobal("fetch", silent.fetch);

    const error = await getPartyLedgerStatement(held({})).catch((err) => err);
    expect(error).toBeInstanceOf(ServerRefusal);
    expect((error as ServerRefusal).message).toContain("The ledger is closed for a stock take.");
    expect(silent.calls.filter((call) => call.path.endsWith("/ledger"))).toHaveLength(1);
  });

  it("says a party this store has no account for is not this store's", async () => {
    const error = await getPartyLedgerStatement(held({ id: "cust_nobody" })).catch((err) => err);

    expect(error).toBeInstanceOf(ServerRefusal);
    expect((error as ServerRefusal).status).toBe(404);
    expect((error as ServerRefusal).code).toBe("PARTY_NOT_FOUND");
  });

  it("reads no book of its own", () => {
    const sources = ["src/lib/masters/partyLedger.ts", "src/lib/data/serverPartyLedger.ts"].map((file) =>
      readFileSync(join(process.cwd(), file), "utf8")
    );

    for (const source of sources) {
      expect(source).not.toContain("sqliteStorage");
      expect(source).not.toContain("legacyMirror");
    }

    // The tables the statement used to add up are gone with the arithmetic.
    const module = readFileSync(join(process.cwd(), "src/lib/masters/partyLedger.ts"), "utf8");
    for (const table of ["party_ledger_entries", "invoice_payments", "customer_payments", "purchase_documents", "supplier_payments"]) {
      expect(module).not.toContain(table);
    }
  });
});
