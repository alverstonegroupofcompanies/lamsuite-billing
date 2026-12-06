import { readPartyLedger, type PartyLedgerRow, type PartyLedgerStatement } from "../data/serverPartyLedger";
import type { PartyMaster } from "./partiesStore";

export type { PartyLedgerRow, PartyLedgerStatement };

/**
 * T3.3 / ONL-001 — the ledger a counter opens for a party is the store's statement, read whole.
 *
 * Building it here meant keeping a book of bills, receipts, inward bills and ledger entries on the
 * machine, which is how two counters came to print two balances for one account. The doors behind
 * this answer for the store the counter's token belongs to, so a doctor or a patient — an account the
 * store keeps no ledger of — is answered here rather than asked for.
 */
export async function getPartyLedgerStatement(party: PartyMaster): Promise<PartyLedgerStatement> {
  if (party.type !== "customer" && party.type !== "supplier") {
    return { openingBalance: 0, closingBalance: 0, rows: [], party: null };
  }

  return readPartyLedger(party.id);
}
