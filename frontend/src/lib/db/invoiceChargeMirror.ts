import { sqliteStorage } from "./sqliteStorage";

/**
 * The till's own copy of a bill's income-ledger rows, kept so a locally-held bill
 * still prints. The priced numbers belong to the server (T3.2 read them back with
 * `lib/data/serverInvoice`), and this mirror is deleted with `lib/db` at T4.2 — do
 * not add a reader that is not a print or an offline-era edit path.
 */

/** Take a bill's charge rows out, with the per-line spread they generated. */
export async function removeInvoiceCharges(invoiceId: string): Promise<void> {
  const key = String(invoiceId || "");
  if (!key) return;

  const rows = (await sqliteStorage.findAll<Record<string, any>>("invoice_charges")).filter(
    (row) => String(row.invoice_id) === key
  );
  if (rows.length === 0) return;

  const chargeIds = new Set(rows.map((row) => String(row.id)));
  const allocations = await sqliteStorage.findAll<Record<string, any>>("invoice_charge_allocations");
  for (const allocation of allocations) {
    if (chargeIds.has(String(allocation.invoice_charge_id))) {
      await sqliteStorage.deleteRecord("invoice_charge_allocations", String(allocation.id));
    }
  }
  for (const row of rows) {
    await sqliteStorage.deleteRecord("invoice_charges", String(row.id));
  }
}

/**
 * The server returns its own charge rows on the authoritative response. They are written under
 * the bill's canonical key, with each allocation pointing at the local line key the same
 * response produced (`item_<server item id>`).
 */
export async function cacheServerInvoiceCharges(
  serverCharges: any[],
  canonicalInvoiceId: string,
  storeId: string,
  /** How this caller keys its local line rows; the POST path prefixes, a pulled mirror does not. */
  itemIdFor: (serverItemId: string) => string = (id) => `item_${id}`
): Promise<void> {
  await removeInvoiceCharges(canonicalInvoiceId);

  const now = Date.now();
  for (const charge of Array.isArray(serverCharges) ? serverCharges : []) {
    if (!charge) continue;
    const chargeId = `srvchg_${String(charge.id ?? charge.external_id ?? Math.random())}`;
    await sqliteStorage.insertRecord("invoice_charges", chargeId, {
      id: chargeId,
      external_id: charge.external_id ?? null,
      store_id: storeId,
      invoice_id: canonicalInvoiceId,
      seq: Number(charge.seq) || 0,
      head_code: charge.head_code,
      head_name: charge.head_name,
      note: charge.note ?? null,
      spread_method: charge.spread_method,
      spread_basis_used: charge.spread_basis_used,
      include_in_assessable: charge.include_in_assessable ? 1 : 0,
      place_of_supply: charge.place_of_supply ?? null,
      sac_code: charge.sac_code ?? null,
      amount: Number(charge.amount) || 0,
      gst_percent: Number(charge.gst_percent) || 0,
      taxable_amount: Number(charge.taxable_amount) || 0,
      cgst_amount: Number(charge.cgst_amount) || 0,
      sgst_amount: Number(charge.sgst_amount) || 0,
      igst_amount: Number(charge.igst_amount) || 0,
      cess_amount: Number(charge.cess_amount) || 0,
      total_amount: Number(charge.total_amount) || 0,
      allocated_amount: Number(charge.allocated_amount) || 0,
      reversed_amount: Number(charge.reversed_amount) || 0,
      source: charge.source ?? "manual",
      created_by: charge.created_by ?? null,
      created_at: now,
      updated_at: now,
    });

    for (const allocation of Array.isArray(charge.allocations) ? charge.allocations : []) {
      if (!allocation || allocation.invoice_item_id === undefined || allocation.invoice_item_id === null) {
        continue;
      }
      const allocationId = `${chargeId}|${String(allocation.invoice_item_id)}`;
      await sqliteStorage.insertRecord("invoice_charge_allocations", allocationId, {
        id: allocationId,
        store_id: storeId,
        invoice_charge_id: chargeId,
        invoice_item_id: itemIdFor(String(allocation.invoice_item_id)),
        basis_amount: Number(allocation.basis_amount) || 0,
        basis_share: Number(allocation.basis_share) || 0,
        allocated_amount: Number(allocation.allocated_amount) || 0,
        is_remainder_paisa: allocation.is_remainder_paisa ? 1 : 0,
        created_at: now,
        updated_at: now,
      });
    }
  }
}
