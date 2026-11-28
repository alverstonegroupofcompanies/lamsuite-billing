import { sqliteStorage } from "../db/sqliteStorage";
import { round2 } from "../billing/billingCalculations";
import type { PartyMaster } from "./partiesStore";

export interface PartyLedgerRow {
  date: string;
  type: string;
  docNumber: string;
  debit: number;
  credit: number;
  runningBalance: number;
}

export interface PartyLedgerStatement {
  openingBalance: number;
  closingBalance: number;
  rows: PartyLedgerRow[];
}

interface LedgerEntryRow {
  id: string;
  party_id: string;
  reference_type?: string;
  reference_number?: string;
  entry_date?: string;
  debit_amount?: number;
  credit_amount?: number;
  created_at?: number;
}

interface RowSeed {
  date: string;
  type: string;
  docNumber: string;
  debit: number;
  credit: number;
  seq: number;
}

const isOpeningEntry = (referenceType: unknown) =>
  String(referenceType ?? "").toLowerCase().includes("opening");

const normaliseDate = (value: unknown): string => {
  if (typeof value === "number" && value > 0) {
    return new Date(value).toISOString().slice(0, 10);
  }
  const raw = String(value ?? "").trim();
  if (!raw) return "";
  const parsed = new Date(raw);
  return isNaN(parsed.getTime()) ? raw.slice(0, 10) : parsed.toISOString().slice(0, 10);
};

const finalise = (openingBalance: number, seeds: RowSeed[], payable = false): PartyLedgerStatement => {
  const rows = [...seeds]
    .sort((a, b) => a.date.localeCompare(b.date) || a.seq - b.seq)
    .map((seed) => ({ date: seed.date, type: seed.type, docNumber: seed.docNumber, debit: seed.debit, credit: seed.credit }));

  let running = round2(openingBalance);
  const withBalance: PartyLedgerRow[] = rows.map((row) => {
    running = round2(payable ? running + row.credit - row.debit : running + row.debit - row.credit);
    return { ...row, runningBalance: running };
  });

  return { openingBalance: round2(openingBalance), closingBalance: running, rows: withBalance };
};

async function customerStatement(party: PartyMaster): Promise<PartyLedgerStatement> {
  const [invoices, invoicePayments, customerPayments, ledgerEntries] = await Promise.all([
    sqliteStorage.findAll<any>("invoices"),
    sqliteStorage.findAll<any>("invoice_payments"),
    sqliteStorage.findAll<any>("customer_payments"),
    sqliteStorage.findAll<LedgerEntryRow>("party_ledger_entries"),
  ]);

  const openingEntries = ledgerEntries.filter(
    (entry) => entry.party_id === party.id && isOpeningEntry(entry.reference_type)
  );
  const openingBalance = openingEntries.length
    ? openingEntries.reduce(
        (sum, entry) => sum + (Number(entry.debit_amount) || 0) - (Number(entry.credit_amount) || 0),
        0
      )
    : Number(party.opening_balance) || 0;

  const myInvoices = invoices.filter(
    (inv) => inv.customer_id === party.id && String(inv.status ?? "").toLowerCase() !== "cancelled"
  );

  const seeds: RowSeed[] = [];
  const invoiceNumberById = new Map<string, string>();
  const settledInvoiceIds = new Set<string>();

  for (const inv of myInvoices) {
    const moduleKey = String(inv.module_key || "invoice");
    const isReturn = moduleKey === "credit_note" || moduleKey === "sales_return";
    const amount = round2(Number(inv.grand_total) || 0);
    const type = isReturn
      ? moduleKey === "sales_return"
        ? "Sales Return"
        : "Credit Note"
      : moduleKey === "quotation"
        ? "Quotation"
        : "Invoice";

    seeds.push({
      date: normaliseDate(inv.invoice_date),
      type,
      docNumber: String(inv.invoice_number ?? "—"),
      debit: isReturn ? 0 : amount,
      credit: isReturn ? amount : 0,
      seq: seeds.length,
    });

    invoiceNumberById.set(inv.id, String(inv.invoice_number ?? "—"));
    if (!isReturn) settledInvoiceIds.add(inv.id);
  }

  const paidByInvoice = new Map<string, number>();
  for (const payment of invoicePayments) {
    if (!settledInvoiceIds.has(payment.invoice_id)) continue;
    const status = String(payment.status ?? "").toLowerCase();
    if (status === "refunded" || status === "bounced") continue;

    const amount = round2(Number(payment.amount) || 0);
    if (amount <= 0) continue;

    paidByInvoice.set(payment.invoice_id, round2((paidByInvoice.get(payment.invoice_id) || 0) + amount));
    seeds.push({
      date: normaliseDate(payment.created_at),
      type: "Payment",
      docNumber: String(payment.reference_no || invoiceNumberById.get(payment.invoice_id) || "—"),
      debit: 0,
      credit: amount,
      seq: seeds.length,
    });
  }

  // Invoices settled before split-tender payments existed only carry paid_amount.
  for (const inv of myInvoices) {
    if (!settledInvoiceIds.has(inv.id) || paidByInvoice.has(inv.id)) continue;
    const paid = round2(Number(inv.paid_amount) || 0);
    if (paid <= 0) continue;

    seeds.push({
      date: normaliseDate(inv.invoice_date),
      type: "Payment",
      docNumber: invoiceNumberById.get(inv.id) || "—",
      debit: 0,
      credit: paid,
      seq: seeds.length,
    });
  }

  for (const payment of customerPayments) {
    if (payment.customer_id !== party.id) continue;
    const amount = round2(Number(payment.amount) || 0);
    if (amount <= 0) continue;

    seeds.push({
      date: normaliseDate(payment.payment_date),
      type: "Payment Receipt",
      docNumber: String(payment.payment_number || payment.reference_no || "—"),
      debit: 0,
      credit: amount,
      seq: seeds.length,
    });
  }

  return finalise(openingBalance, seeds);
}

function supplierEntryLabel(referenceType: unknown): string {
  switch (String(referenceType ?? "").toUpperCase()) {
    case "PURCHASE_BILL":
      return "Purchase Bill";
    case "PURCHASE_RETURN":
      return "Purchase Return";
    case "SUPPLIER_PAYMENT":
      return "Payment";
    case "JOURNAL":
      return "Journal";
    default:
      return "Entry";
  }
}

async function supplierStatement(party: PartyMaster): Promise<PartyLedgerStatement> {
  const [ledgerEntries, purchases, payments] = await Promise.all([
    sqliteStorage.findAll<LedgerEntryRow>("party_ledger_entries"),
    sqliteStorage.findAll<any>("purchase_documents"),
    sqliteStorage.findAll<any>("supplier_payments"),
  ]);

  const myEntries = ledgerEntries.filter((entry) => entry.party_id === party.id);
  const openingEntries = myEntries.filter((entry) => isOpeningEntry(entry.reference_type));
  const bodyEntries = myEntries.filter((entry) => !isOpeningEntry(entry.reference_type));

  const openingBalance = openingEntries.length
    ? openingEntries.reduce(
        (sum, entry) => sum + (Number(entry.credit_amount) || 0) - (Number(entry.debit_amount) || 0),
        0
      )
    : Number(party.opening_balance) || 0;

  const seeds: RowSeed[] = [];

  if (bodyEntries.length > 0) {
    for (const entry of bodyEntries) {
      seeds.push({
        date: normaliseDate(entry.entry_date),
        type: supplierEntryLabel(entry.reference_type),
        docNumber: String(entry.reference_number || "—"),
        debit: round2(Number(entry.debit_amount) || 0),
        credit: round2(Number(entry.credit_amount) || 0),
        seq: seeds.length,
      });
    }
  } else {
    // Legacy purchase records written before the supplier ledger existed.
    for (const doc of purchases) {
      if (doc.supplier_id !== party.id) continue;
      if (String(doc.status ?? "").toLowerCase() === "cancelled") continue;
      const moduleKey = String(doc.module_key || "purchase");
      if (moduleKey === "purchase_order" || moduleKey === "order") continue;

      const isReturn = moduleKey === "debit_note" || moduleKey === "purchase_return";
      const amount = round2(Number(doc.grand_total) || 0);
      seeds.push({
        date: normaliseDate(doc.purchase_date),
        type: isReturn ? "Purchase Return" : "Purchase Bill",
        docNumber: String(doc.supplier_invoice_no || doc.purchase_number || "—"),
        debit: isReturn ? amount : 0,
        credit: isReturn ? 0 : amount,
        seq: seeds.length,
      });
    }

    for (const payment of payments) {
      if (payment.supplier_id !== party.id) continue;
      const amount = round2(Number(payment.amount) || 0);
      if (amount <= 0) continue;
      seeds.push({
        date: normaliseDate(payment.payment_date),
        type: "Payment",
        docNumber: String(payment.payment_number || payment.reference_no || "—"),
        debit: amount,
        credit: 0,
        seq: seeds.length,
      });
    }
  }

  return finalise(openingBalance, seeds, true);
}

export async function getPartyLedgerStatement(party: PartyMaster): Promise<PartyLedgerStatement> {
  if (party.type === "customer") return customerStatement(party);
  if (party.type === "supplier") return supplierStatement(party);
  return { openingBalance: 0, closingBalance: 0, rows: [] };
}
