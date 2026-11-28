import { describe, it, expect, beforeEach } from "vitest";
import { getMockDatabase, sqliteStorage } from "../db/sqliteStorage";
import { getPartyLedgerStatement } from "./partyLedger";
import type { PartyMaster } from "./partiesStore";

const baseParty = (overrides: Partial<PartyMaster>): PartyMaster => ({
  id: "party_1",
  type: "customer",
  name: "Test Party",
  is_active: true,
  ...overrides,
});

describe("party ledger statement", () => {
  beforeEach(async () => {
    getMockDatabase().reset();
    await sqliteStorage.initDatabase();
  });

  it("builds a customer statement from invoices, tenders and receipts", async () => {
    const party = baseParty({ id: "cust_ravi", type: "customer", name: "Ravi", opening_balance: 100 });

    await sqliteStorage.insertRecord("invoices", "inv_1", {
      id: "inv_1",
      invoice_number: "INV-001",
      invoice_date: "2026-04-01",
      customer_id: "cust_ravi",
      module_key: "invoice",
      grand_total: 1000,
      paid_amount: 0,
      status: "issued",
    });
    await sqliteStorage.insertRecord("invoices", "inv_2", {
      id: "inv_2",
      invoice_number: "INV-002",
      invoice_date: "2026-04-02",
      customer_id: "cust_ravi",
      module_key: "invoice",
      grand_total: 500,
      paid_amount: 500,
      status: "issued",
    });
    await sqliteStorage.insertRecord("invoices", "inv_cn", {
      id: "inv_cn",
      invoice_number: "CN-001",
      invoice_date: "2026-04-03",
      customer_id: "cust_ravi",
      module_key: "credit_note",
      grand_total: 200,
      paid_amount: 0,
      status: "issued",
    });
    await sqliteStorage.insertRecord("invoice_payments", "pay_1", {
      id: "pay_1",
      invoice_id: "inv_1",
      payment_mode: "UPI",
      amount: 300,
      status: "received",
      created_at: Date.UTC(2026, 3, 5, 9, 30),
    });
    await sqliteStorage.insertRecord("customer_payments", "rcp_1", {
      id: "rcp_1",
      payment_number: "RCP-CUST-00001",
      customer_id: "cust_ravi",
      customer_name: "Ravi",
      amount: 150,
      payment_mode: "Cash",
      payment_date: "2026-04-06",
      created_at: Date.UTC(2026, 3, 6),
    });

    const statement = await getPartyLedgerStatement(party);

    expect(statement.openingBalance).toBe(100);
    expect(statement.rows).toHaveLength(6);
    expect(statement.rows.map((row) => row.type)).toEqual([
      "Invoice",
      "Invoice",
      "Payment",
      "Credit Note",
      "Payment",
      "Payment Receipt",
    ]);
    expect(statement.rows[0]).toMatchObject({ debit: 1000, credit: 0, runningBalance: 1100 });
    expect(statement.rows[2]).toMatchObject({ debit: 0, credit: 500, runningBalance: 1100 });
    expect(statement.rows[3]).toMatchObject({ debit: 0, credit: 200, runningBalance: 900 });
    expect(statement.rows[4]).toMatchObject({ debit: 0, credit: 300, runningBalance: 600 });
    expect(statement.closingBalance).toBe(450);
    expect(statement.rows[5]).toMatchObject({ type: "Payment Receipt", credit: 150, runningBalance: 450 });
  });

  it("uses an imported opening entry once and ignores payment tenders that were refunded", async () => {
    const party = baseParty({ id: "cust_meera", type: "customer", name: "Meera", opening_balance: 0 });

    await sqliteStorage.insertRecord("party_ledger_entries", "op_1", {
      id: "op_1",
      party_id: "cust_meera",
      party_type: "customer",
      entry_date: "2026-04-01",
      reference_type: "opening_balance",
      reference_number: "OPENING-BAL",
      debit_amount: 2500,
      credit_amount: 0,
      created_at: Date.now(),
    });
    await sqliteStorage.insertRecord("invoices", "inv_ref", {
      id: "inv_ref",
      invoice_number: "INV-009",
      invoice_date: "2026-04-02",
      customer_id: "cust_meera",
      module_key: "invoice",
      grand_total: 800,
      paid_amount: 0,
      status: "issued",
    });
    await sqliteStorage.insertRecord("invoice_payments", "pay_ref", {
      id: "pay_ref",
      invoice_id: "inv_ref",
      amount: 800,
      status: "refunded",
      created_at: Date.UTC(2026, 3, 3),
    });

    const statement = await getPartyLedgerStatement(party);

    expect(statement.openingBalance).toBe(2500);
    expect(statement.rows).toHaveLength(1);
    expect(statement.closingBalance).toBe(3300);
  });

  it("builds a supplier statement from ledger entries without double-counting the opening", async () => {
    const party = baseParty({ id: "sup_1", type: "supplier", name: "Apex", opening_balance: 1000 });

    const entries = [
      {
        id: "op_sup",
        party_id: "sup_1",
        party_type: "supplier",
        entry_date: "2026-04-01",
        reference_type: "opening_balance",
        reference_number: "OPENING-PAYABLE",
        debit_amount: 0,
        credit_amount: 1000,
        created_at: 1,
      },
      {
        id: "bill_1",
        party_id: "sup_1",
        party_type: "supplier",
        entry_date: "2026-10-01",
        reference_type: "PURCHASE_BILL",
        reference_number: "PB-01",
        debit_amount: 0,
        credit_amount: 5000,
        created_at: 2,
      },
      {
        id: "pay_sup",
        party_id: "sup_1",
        party_type: "supplier",
        entry_date: "2026-10-02",
        reference_type: "SUPPLIER_PAYMENT",
        reference_number: "PAY-SUP-000001",
        debit_amount: 2000,
        credit_amount: 0,
        created_at: 3,
      },
    ];
    for (const entry of entries) {
      await sqliteStorage.insertRecord("party_ledger_entries", entry.id, entry);
    }

    const statement = await getPartyLedgerStatement(party);

    expect(statement.openingBalance).toBe(1000);
    expect(statement.rows.map((row) => row.type)).toEqual(["Purchase Bill", "Payment"]);
    expect(statement.closingBalance).toBe(4000);
  });

  it("falls back to purchase documents for suppliers that predate the ledger", async () => {
    const party = baseParty({ id: "sup_legacy", type: "supplier", name: "Legacy Vendor", opening_balance: 0 });

    await sqliteStorage.insertRecord("purchase_documents", "pd_1", {
      id: "pd_1",
      purchase_number: "PB-L1",
      module_key: "purchase",
      supplier_id: "sup_legacy",
      supplier_name: "Legacy Vendor",
      supplier_invoice_no: "V-881",
      purchase_date: "2026-09-10",
      grand_total: 3000,
      status: "received",
    });
    await sqliteStorage.insertRecord("supplier_payments", "sp_1", {
      id: "sp_1",
      payment_number: "PAY-SUP-000002",
      supplier_id: "sup_legacy",
      supplier_name: "Legacy Vendor",
      payment_date: "2026-09-20",
      amount: 1200,
      payment_mode: "Cash",
      created_at: Date.now(),
    });

    const statement = await getPartyLedgerStatement(party);

    expect(statement.rows).toHaveLength(2);
    expect(statement.rows[0]).toMatchObject({ type: "Purchase Bill", docNumber: "V-881", credit: 3000 });
    expect(statement.rows[1]).toMatchObject({ type: "Payment", debit: 1200 });
    expect(statement.closingBalance).toBe(1800);
  });
});
