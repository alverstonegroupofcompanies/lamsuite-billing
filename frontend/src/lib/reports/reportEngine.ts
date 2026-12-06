/**
 * T3.7 / ONL-001 — the till no longer computes the store's financial reports.
 *
 * The engine that summed this machine's `invoices`/`invoice_items` into the sales
 * register, daily collection, GSTR-1, HSN summary and the outstanding ageing is
 * gone: those figures are now `GET /api/till-reports/{key}` (lib/data/serverTillReports)
 * and each report screen's own `runQuery`. What remains here is the invoice row
 * shape a quotation screen still names when it reads the store's bill back.
 */

export interface InvoiceRecord {
  id: string;
  module_key: string; // 'invoice' | 'credit_note' | 'sales_return' | 'quotation'
  store_id?: string;
  invoice_number: string;
  invoice_date: string; // YYYY-MM-DD
  due_date?: string;
  customer_id?: string;
  customer_name?: string;
  customer_phone?: string;
  customer_gstin?: string;
  place_of_supply?: string; // State code or name, e.g. "32" or "32-Kerala"
  store_state_code?: string;
  tax_type?: "intra_state" | "inter_state" | string;
  subtotal: number;
  taxable_subtotal?: number;
  discount_total: number;
  tax_total: number;
  cgst_total?: number;
  sgst_total?: number;
  igst_total?: number;
  cess_total?: number;
  round_off: number;
  grand_total: number;
  paid_amount: number;
  payment_mode: string; // 'Cash' | 'UPI' | 'Card' | 'Credit' | 'Bank Transfer' | 'Cheque'
  status: string; // 'issued' | 'cancelled' | 'converted'
  sync_state?: string;
  original_invoice_number?: string;
  created_at: number;
}
