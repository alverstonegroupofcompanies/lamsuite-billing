import { getIpcBridge, registerMockHandler } from "../ipc/ipcBridge";
import { MockSqliteDatabase } from "./mockSqlite";

export interface Migration {
  version: number;
  name: string;
  sql: string;
}

export const MIGRATIONS: Migration[] = [
  {
    version: 1,
    name: "initial_lamsuite_schema",
    sql: `
      CREATE TABLE IF NOT EXISTS schema_version (
        version INTEGER PRIMARY KEY,
        name TEXT NOT NULL,
        applied_at INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS invoices (
        id TEXT PRIMARY KEY,
        module_key TEXT NOT NULL DEFAULT 'invoice',
        invoice_number TEXT NOT NULL UNIQUE,
        invoice_date TEXT NOT NULL,
        due_date TEXT,
        customer_id TEXT,
        customer_name TEXT,
        customer_gstin TEXT,
        place_of_supply TEXT,
        subtotal REAL NOT NULL DEFAULT 0,
        taxable_subtotal REAL NOT NULL DEFAULT 0,
        discount_total REAL NOT NULL DEFAULT 0,
        tax_total REAL NOT NULL DEFAULT 0,
        cgst_total REAL NOT NULL DEFAULT 0,
        sgst_total REAL NOT NULL DEFAULT 0,
        igst_total REAL NOT NULL DEFAULT 0,
        cess_total REAL NOT NULL DEFAULT 0,
        round_off REAL NOT NULL DEFAULT 0,
        grand_total REAL NOT NULL DEFAULT 0,
        paid_amount REAL NOT NULL DEFAULT 0,
        payment_mode TEXT NOT NULL DEFAULT 'cash',
        payment_status TEXT NOT NULL DEFAULT 'paid',
        status TEXT NOT NULL DEFAULT 'issued',
        store_state_code TEXT DEFAULT '32',
        patient_name TEXT,
        doctor_name TEXT,
        doctor_reg_no TEXT,
        sync_state TEXT NOT NULL DEFAULT 'pending',
        external_id TEXT UNIQUE NOT NULL,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_invoices_date ON invoices(invoice_date);
      CREATE INDEX IF NOT EXISTS idx_invoices_sync ON invoices(sync_state);

      CREATE TABLE IF NOT EXISTS invoice_items (
        id TEXT PRIMARY KEY,
        invoice_id TEXT NOT NULL REFERENCES invoices(id) ON DELETE CASCADE,
        product_id TEXT NOT NULL,
        product_name TEXT NOT NULL,
        hsn_code TEXT,
        batch_no TEXT,
        expiry_date TEXT,
        qty REAL NOT NULL,
        loose_qty REAL DEFAULT 0,
        units_per_pack INTEGER DEFAULT 1,
        unit_price REAL NOT NULL,
        mrp REAL,
        discount_percent REAL DEFAULT 0,
        discount_amount REAL DEFAULT 0,
        allocated_discount REAL DEFAULT 0,
        taxable_amount REAL DEFAULT 0,
        gst_percent REAL NOT NULL,
        cgst_amount REAL DEFAULT 0,
        sgst_amount REAL DEFAULT 0,
        igst_amount REAL DEFAULT 0,
        cess_rate REAL DEFAULT 0,
        cess_amount REAL DEFAULT 0,
        total_amount REAL NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_invoice_items_invoice ON invoice_items(invoice_id);

      CREATE TABLE IF NOT EXISTS products (
        id TEXT PRIMARY KEY,
        barcode TEXT NOT NULL,
        name TEXT NOT NULL,
        print_name TEXT,
        generic_name TEXT,
        hsn_sac_code TEXT,
        category_id TEXT,
        brand_id TEXT,
        unit_id TEXT,
        mrp REAL NOT NULL,
        sel_rate REAL NOT NULL,
        ptr REAL,
        pts REAL,
        ptss REAL,
        gst_percent REAL NOT NULL,
        units_per_pack INTEGER DEFAULT 1,
        rack_location TEXT,
        shelf_location TEXT,
        reorder_level REAL DEFAULT 0,
        current_stock REAL DEFAULT 0,
        is_active INTEGER DEFAULT 1,
        external_id TEXT UNIQUE
      );

      CREATE INDEX IF NOT EXISTS idx_products_barcode ON products(barcode);

      CREATE TABLE IF NOT EXISTS product_batches (
        id TEXT PRIMARY KEY,
        product_id TEXT NOT NULL REFERENCES products(id) ON DELETE CASCADE,
        batch_no TEXT NOT NULL,
        mfg_date TEXT,
        expiry_date TEXT NOT NULL,
        stock_qty REAL NOT NULL DEFAULT 0,
        mrp REAL,
        purchase_rate REAL,
        selling_rate REAL,
        rack_location TEXT,
        shelf_location TEXT
      );

      CREATE INDEX IF NOT EXISTS idx_batches_product ON product_batches(product_id);
      CREATE INDEX IF NOT EXISTS idx_batches_expiry ON product_batches(expiry_date);

      CREATE TABLE IF NOT EXISTS stock_transactions (
        id TEXT PRIMARY KEY,
        product_id TEXT NOT NULL,
        batch_id TEXT,
        event_type TEXT NOT NULL,
        qty_delta REAL NOT NULL,
        unit_cost REAL,
        reference_type TEXT,
        reference_id TEXT,
        created_at INTEGER NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_stock_tx_product ON stock_transactions(product_id);

      CREATE TABLE IF NOT EXISTS sync_queue (
        id TEXT PRIMARY KEY,
        entity_type TEXT NOT NULL,
        entity_id TEXT NOT NULL,
        action TEXT NOT NULL,
        payload_json TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'pending',
        retry_count INTEGER DEFAULT 0,
        last_error TEXT,
        created_at INTEGER NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_sync_queue_status ON sync_queue(status);
    `,
  },
  {
    version: 2,
    name: "purchase_and_supplier_ledger_tables",
    sql: `
      CREATE TABLE IF NOT EXISTS suppliers (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        phone TEXT,
        gstin TEXT,
        address TEXT,
        state_code TEXT DEFAULT '32',
        place_of_supply TEXT DEFAULT 'Kerala',
        credit_period_days INTEGER DEFAULT 30,
        opening_balance REAL DEFAULT 0,
        outstanding_balance REAL DEFAULT 0,
        is_active INTEGER DEFAULT 1,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS purchase_documents (
        id TEXT PRIMARY KEY,
        purchase_number TEXT NOT NULL UNIQUE,
        module_key TEXT NOT NULL DEFAULT 'purchase',
        supplier_id TEXT NOT NULL,
        supplier_name TEXT NOT NULL,
        supplier_gstin TEXT,
        supplier_invoice_no TEXT NOT NULL,
        purchase_date TEXT NOT NULL,
        due_date TEXT,
        place_of_supply TEXT,
        is_interstate INTEGER DEFAULT 0,
        is_rcm INTEGER DEFAULT 0,
        itc_eligibility TEXT DEFAULT 'eligible',
        subtotal REAL NOT NULL DEFAULT 0,
        discount_total REAL NOT NULL DEFAULT 0,
        tax_total REAL NOT NULL DEFAULT 0,
        cgst_total REAL NOT NULL DEFAULT 0,
        sgst_total REAL NOT NULL DEFAULT 0,
        igst_total REAL NOT NULL DEFAULT 0,
        cess_total REAL NOT NULL DEFAULT 0,
        round_off REAL NOT NULL DEFAULT 0,
        grand_total REAL NOT NULL DEFAULT 0,
        paid_amount REAL NOT NULL DEFAULT 0,
        payment_status TEXT NOT NULL DEFAULT 'unpaid',
        status TEXT NOT NULL DEFAULT 'received',
        notes TEXT,
        sync_state TEXT NOT NULL DEFAULT 'pending',
        external_id TEXT UNIQUE NOT NULL,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_purchase_docs_date ON purchase_documents(purchase_date);
      CREATE INDEX IF NOT EXISTS idx_purchase_docs_supplier ON purchase_documents(supplier_id);
      CREATE INDEX IF NOT EXISTS idx_purchase_docs_inv_no ON purchase_documents(supplier_invoice_no);

      CREATE VIEW IF NOT EXISTS purchases AS SELECT * FROM purchase_documents;

      CREATE TABLE IF NOT EXISTS purchase_items (
        id TEXT PRIMARY KEY,
        purchase_id TEXT NOT NULL REFERENCES purchase_documents(id) ON DELETE CASCADE,
        product_id TEXT NOT NULL,
        product_name TEXT NOT NULL,
        hsn_code TEXT,
        batch_id TEXT NOT NULL,
        batch_no TEXT NOT NULL,
        mfg_date TEXT,
        expiry_date TEXT NOT NULL,
        pack_qty REAL NOT NULL,
        loose_qty REAL DEFAULT 0,
        free_qty REAL DEFAULT 0,
        units_per_pack INTEGER DEFAULT 1,
        total_units REAL NOT NULL,
        purchase_rate REAL NOT NULL,
        discount_percent REAL DEFAULT 0,
        discount_amount REAL DEFAULT 0,
        effective_unit_cost REAL NOT NULL,
        taxable_amount REAL DEFAULT 0,
        mrp REAL,
        selling_rate REAL,
        gst_percent REAL NOT NULL,
        cgst_amount REAL DEFAULT 0,
        sgst_amount REAL DEFAULT 0,
        igst_amount REAL DEFAULT 0,
        cess_amount REAL DEFAULT 0,
        tax_amount REAL NOT NULL,
        total_amount REAL NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_purchase_items_doc ON purchase_items(purchase_id);
      CREATE INDEX IF NOT EXISTS idx_purchase_items_prod ON purchase_items(product_id);

      CREATE TABLE IF NOT EXISTS party_ledger_entries (
        id TEXT PRIMARY KEY,
        party_id TEXT NOT NULL,
        party_type TEXT NOT NULL,
        entry_date TEXT NOT NULL,
        reference_type TEXT NOT NULL,
        reference_id TEXT NOT NULL,
        reference_number TEXT NOT NULL,
        debit_amount REAL NOT NULL DEFAULT 0,
        credit_amount REAL NOT NULL DEFAULT 0,
        running_balance REAL NOT NULL DEFAULT 0,
        payment_mode TEXT,
        notes TEXT,
        created_at INTEGER NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_party_ledger_party ON party_ledger_entries(party_id);
      CREATE INDEX IF NOT EXISTS idx_party_ledger_date ON party_ledger_entries(entry_date);

      CREATE TABLE IF NOT EXISTS supplier_payments (
        id TEXT PRIMARY KEY,
        payment_number TEXT NOT NULL UNIQUE,
        supplier_id TEXT NOT NULL,
        supplier_name TEXT NOT NULL,
        payment_date TEXT NOT NULL,
        amount REAL NOT NULL,
        payment_mode TEXT NOT NULL,
        reference_no TEXT,
        purchase_id TEXT,
        notes TEXT,
        sync_state TEXT NOT NULL DEFAULT 'pending',
        created_at INTEGER NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_supplier_payments_supp ON supplier_payments(supplier_id);

      CREATE TABLE IF NOT EXISTS purchase_orders (
        id TEXT PRIMARY KEY,
        po_number TEXT NOT NULL UNIQUE,
        supplier_id TEXT NOT NULL,
        supplier_name TEXT NOT NULL,
        po_date TEXT NOT NULL,
        expected_delivery_date TEXT,
        total_amount REAL NOT NULL DEFAULT 0,
        status TEXT NOT NULL DEFAULT 'pending',
        notes TEXT,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS purchase_order_items (
        id TEXT PRIMARY KEY,
        po_id TEXT NOT NULL REFERENCES purchase_orders(id) ON DELETE CASCADE,
        product_id TEXT NOT NULL,
        product_name TEXT NOT NULL,
        hsn_code TEXT,
        ordered_qty REAL NOT NULL,
        received_qty REAL DEFAULT 0,
        purchase_rate REAL NOT NULL,
        gst_percent REAL NOT NULL,
        total_amount REAL NOT NULL
      );

      CREATE TABLE IF NOT EXISTS purchase_drafts (
        id TEXT PRIMARY KEY,
        title TEXT NOT NULL,
        supplier_id TEXT,
        supplier_name TEXT,
        supplier_invoice_no TEXT,
        payload_json TEXT NOT NULL,
        updated_at INTEGER NOT NULL
      );
    `,
  },
  {
    version: 3,
    name: "store_login_staff_and_multicounter",
    sql: `
      CREATE TABLE IF NOT EXISTS store_counters (
        id TEXT PRIMARY KEY,
        store_id TEXT NOT NULL,
        counter_name TEXT NOT NULL,
        counter_code TEXT NOT NULL,
        device_uuid TEXT NOT NULL UNIQUE,
        is_hub INTEGER DEFAULT 0,
        ip_address TEXT,
        port INTEGER DEFAULT 8089,
        app_version TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'active',
        pending_queue_count INTEGER DEFAULT 0,
        last_sync_at INTEGER,
        created_at INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS counter_sequences (
        id TEXT PRIMARY KEY,
        counter_id TEXT NOT NULL,
        doc_type TEXT NOT NULL,
        financial_year TEXT NOT NULL,
        prefix TEXT NOT NULL,
        next_number INTEGER NOT NULL DEFAULT 1001,
        range_start INTEGER,
        range_end INTEGER,
        updated_at INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS staff_users (
        id TEXT PRIMARY KEY,
        store_id TEXT NOT NULL,
        username TEXT NOT NULL UNIQUE,
        full_name TEXT NOT NULL,
        role TEXT NOT NULL,
        password_hash TEXT NOT NULL,
        pin_hash TEXT NOT NULL,
        is_active INTEGER DEFAULT 1,
        must_change_password INTEGER DEFAULT 0,
        biometric_registered INTEGER DEFAULT 0,
        failed_attempts INTEGER DEFAULT 0,
        locked_until INTEGER,
        permissions_json TEXT NOT NULL,
        enabled_menus_json TEXT,
        updated_at INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS counter_sessions (
        id TEXT PRIMARY KEY,
        counter_id TEXT NOT NULL,
        user_id TEXT NOT NULL,
        user_name TEXT NOT NULL,
        user_role TEXT NOT NULL,
        started_at INTEGER NOT NULL,
        ended_at INTEGER,
        status TEXT NOT NULL,
        opening_cash REAL DEFAULT 0,
        closing_cash REAL DEFAULT 0,
        notes TEXT
      );

      CREATE TABLE IF NOT EXISTS security_audit_logs (
        id TEXT PRIMARY KEY,
        event_type TEXT NOT NULL,
        user_id TEXT,
        user_name TEXT,
        counter_id TEXT,
        details TEXT,
        ip_address TEXT,
        created_at INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS document_locks (
        document_id TEXT PRIMARY KEY,
        document_type TEXT NOT NULL,
        locked_by_counter_id TEXT NOT NULL,
        locked_by_user_id TEXT NOT NULL,
        locked_by_user_name TEXT NOT NULL,
        locked_at INTEGER NOT NULL,
        expires_at INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS distributed_held_bills (
        id TEXT PRIMARY KEY,
        held_by_counter_id TEXT NOT NULL,
        held_by_counter_name TEXT NOT NULL,
        held_by_user_name TEXT NOT NULL,
        customer_name TEXT,
        items_count INTEGER NOT NULL,
        grand_total REAL NOT NULL,
        held_at INTEGER NOT NULL,
        cart_payload TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'held',
        claimed_by_counter_id TEXT,
        claimed_at INTEGER
      );

      CREATE TABLE IF NOT EXISTS cash_shifts (
        id TEXT PRIMARY KEY,
        counter_id TEXT NOT NULL,
        counter_name TEXT NOT NULL,
        user_id TEXT NOT NULL,
        user_name TEXT NOT NULL,
        shift_date TEXT NOT NULL,
        opened_at INTEGER NOT NULL,
        closed_at INTEGER,
        opening_cash REAL NOT NULL DEFAULT 0,
        cash_in REAL NOT NULL DEFAULT 0,
        cash_out REAL NOT NULL DEFAULT 0,
        closing_cash_counted REAL,
        expected_cash REAL,
        cash_variance REAL,
        status TEXT NOT NULL DEFAULT 'open',
        payment_totals_json TEXT,
        notes TEXT,
        sync_state TEXT NOT NULL DEFAULT 'pending'
      );

      CREATE TABLE IF NOT EXISTS store_day_closes (
        id TEXT PRIMARY KEY,
        store_id TEXT NOT NULL,
        close_date TEXT NOT NULL,
        closed_by_user_id TEXT NOT NULL,
        closed_by_user_name TEXT NOT NULL,
        counters_included_json TEXT NOT NULL,
        consolidated_sales REAL NOT NULL,
        consolidated_returns REAL NOT NULL,
        consolidated_net REAL NOT NULL,
        consolidated_by_tender_json TEXT NOT NULL,
        total_cash_variance REAL NOT NULL,
        closed_at INTEGER NOT NULL,
        sync_state TEXT NOT NULL DEFAULT 'pending'
      );

      CREATE TABLE IF NOT EXISTS master_versions (
        entity_type TEXT NOT NULL,
        entity_id TEXT NOT NULL,
        version INTEGER NOT NULL DEFAULT 1,
        updated_at INTEGER NOT NULL,
        updated_by_counter_id TEXT NOT NULL,
        PRIMARY KEY (entity_type, entity_id)
      );
    `,
  },
  {
    version: 6,
    name: "data_exchange_and_extended_masters",
    sql: `
      CREATE TABLE IF NOT EXISTS import_history (
        id TEXT PRIMARY KEY,
        entity_type TEXT NOT NULL,
        file_name TEXT NOT NULL,
        file_size INTEGER DEFAULT 0,
        total_rows INTEGER NOT NULL,
        created_count INTEGER NOT NULL,
        updated_count INTEGER NOT NULL,
        skipped_count INTEGER NOT NULL,
        failed_count INTEGER NOT NULL,
        status TEXT NOT NULL DEFAULT 'completed',
        imported_by TEXT NOT NULL,
        undo_snapshot_json TEXT,
        created_at INTEGER NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_import_history_date ON import_history(created_at);

      CREATE TABLE IF NOT EXISTS import_drafts (
        id TEXT PRIMARY KEY,
        entity_type TEXT NOT NULL,
        file_name TEXT NOT NULL,
        raw_data_json TEXT NOT NULL,
        mappings_json TEXT NOT NULL,
        updated_at INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS master_lookups (
        id TEXT PRIMARY KEY,
        type TEXT NOT NULL,
        name TEXT NOT NULL,
        symbol TEXT,
        parent_name TEXT,
        address TEXT,
        precision INTEGER DEFAULT 0,
        is_active INTEGER DEFAULT 1
      );

      CREATE TABLE IF NOT EXISTS discount_rules (
        id TEXT PRIMARY KEY,
        rule_id TEXT NOT NULL,
        name TEXT NOT NULL,
        rule_type TEXT NOT NULL DEFAULT 'percentage',
        discount_percent REAL DEFAULT 0,
        min_quantity REAL DEFAULT 1,
        is_active INTEGER DEFAULT 1
      );

      CREATE TABLE IF NOT EXISTS bank_accounts (
        id TEXT PRIMARY KEY,
        bank_name TEXT NOT NULL,
        account_number TEXT NOT NULL,
        ifsc_code TEXT,
        branch TEXT,
        upi_id TEXT,
        is_active INTEGER DEFAULT 1
      );

      CREATE TABLE IF NOT EXISTS expense_heads (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        category TEXT NOT NULL DEFAULT 'operational',
        is_active INTEGER DEFAULT 1
      );

      CREATE TABLE IF NOT EXISTS sales_returns (
        id TEXT PRIMARY KEY,
        return_number TEXT NOT NULL UNIQUE,
        original_invoice_no TEXT,
        return_date TEXT NOT NULL,
        customer_name TEXT,
        grand_total REAL NOT NULL DEFAULT 0,
        reason TEXT,
        created_at INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS purchase_returns (
        id TEXT PRIMARY KEY,
        return_number TEXT NOT NULL UNIQUE,
        supplier_name TEXT NOT NULL,
        return_date TEXT NOT NULL,
        grand_total REAL NOT NULL DEFAULT 0,
        reason TEXT,
        created_at INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS quotations (
        id TEXT PRIMARY KEY,
        quotation_number TEXT NOT NULL UNIQUE,
        quotation_date TEXT NOT NULL,
        customer_name TEXT NOT NULL,
        grand_total REAL NOT NULL DEFAULT 0,
        valid_until TEXT,
        created_at INTEGER NOT NULL
      );
    `,
  },
  {
    version: 7,
    name: "create_expenses_and_customer_payments",
    sql: `
      CREATE TABLE IF NOT EXISTS expenses (
        id TEXT PRIMARY KEY,
        expense_number TEXT NOT NULL UNIQUE,
        expense_head TEXT NOT NULL,
        amount REAL NOT NULL DEFAULT 0,
        payment_mode TEXT NOT NULL DEFAULT 'Cash',
        reference_no TEXT,
        notes TEXT,
        expense_date TEXT NOT NULL,
        created_by TEXT,
        created_at INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS customer_payments (
        id TEXT PRIMARY KEY,
        payment_number TEXT NOT NULL UNIQUE,
        customer_id TEXT NOT NULL,
        customer_name TEXT NOT NULL,
        amount REAL NOT NULL DEFAULT 0,
        payment_mode TEXT NOT NULL DEFAULT 'Cash',
        reference_no TEXT,
        notes TEXT,
        payment_date TEXT NOT NULL,
        created_at INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS invoice_payments (
        id TEXT PRIMARY KEY,
        invoice_id TEXT NOT NULL,
        store_id TEXT,
        counter_id TEXT,
        counter_code TEXT,
        shift_id TEXT,
        payment_mode TEXT NOT NULL DEFAULT 'Cash',
        amount REAL NOT NULL DEFAULT 0,
        reference_no TEXT,
        status TEXT NOT NULL DEFAULT 'received',
        extra_fields TEXT,
        notes TEXT,
        received_by TEXT,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_invoice_payments_inv ON invoice_payments(invoice_id);
      CREATE INDEX IF NOT EXISTS idx_invoice_payments_ref ON invoice_payments(reference_no);
      CREATE INDEX IF NOT EXISTS idx_invoice_payments_mode ON invoice_payments(payment_mode);
      CREATE INDEX IF NOT EXISTS idx_invoice_payments_status ON invoice_payments(status);

      CREATE TABLE IF NOT EXISTS store_settings (
        id TEXT PRIMARY KEY,
        store_id TEXT,
        settings_json TEXT,
        created_at INTEGER,
        updated_at INTEGER
      );
    `,
  },
  {
    version: 8,
    name: "stock_adjustment_documents",
    sql: `
      CREATE TABLE IF NOT EXISTS stock_adjustment_documents (
        id TEXT PRIMARY KEY,
        document_id TEXT NOT NULL UNIQUE,
        mode TEXT NOT NULL DEFAULT 'adjustment',
        reason TEXT,
        notes TEXT,
        document_date TEXT,
        status TEXT NOT NULL DEFAULT 'posted',
        requires_approval INTEGER DEFAULT 0,
        total_qty REAL DEFAULT 0,
        total_value REAL DEFAULT 0,
        lines_json TEXT NOT NULL,
        created_at INTEGER NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_stock_adj_doc_date ON stock_adjustment_documents(document_date);
      CREATE INDEX IF NOT EXISTS idx_stock_adj_doc_status ON stock_adjustment_documents(status);
    `,
  },
  {
    version: 9,
    name: "purchase_bill_charges",
    sql: `
      CREATE TABLE IF NOT EXISTS purchase_charges (
        id TEXT PRIMARY KEY,
        external_id TEXT NOT NULL UNIQUE,
        store_id TEXT NOT NULL,
        purchase_id TEXT NOT NULL REFERENCES purchase_documents(id) ON DELETE CASCADE,
        seq INTEGER NOT NULL DEFAULT 1,
        head_code TEXT NOT NULL,
        head_name TEXT NOT NULL,
        note TEXT,
        treatment TEXT NOT NULL DEFAULT 'add_to_cost',
        spread_method TEXT NOT NULL DEFAULT 'value',
        spread_basis_used TEXT NOT NULL DEFAULT 'value',
        itc_eligibility TEXT NOT NULL DEFAULT 'eligible',
        is_rcm INTEGER NOT NULL DEFAULT 0,
        paid_separately INTEGER NOT NULL DEFAULT 0,
        in_payable INTEGER NOT NULL DEFAULT 1,
        paid_to_label TEXT,
        place_of_supply TEXT,
        sac_code TEXT,
        amount REAL NOT NULL DEFAULT 0,
        gst_percent REAL NOT NULL DEFAULT 0,
        taxable_amount REAL NOT NULL DEFAULT 0,
        cgst_amount REAL NOT NULL DEFAULT 0,
        sgst_amount REAL NOT NULL DEFAULT 0,
        igst_amount REAL NOT NULL DEFAULT 0,
        cess_amount REAL NOT NULL DEFAULT 0,
        total_amount REAL NOT NULL DEFAULT 0,
        allocated_amount REAL NOT NULL DEFAULT 0,
        source TEXT NOT NULL DEFAULT 'manual',
        expense_id TEXT,
        reversed_amount REAL NOT NULL DEFAULT 0,
        created_by TEXT,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_purchase_charges_doc ON purchase_charges(purchase_id);
      CREATE INDEX IF NOT EXISTS idx_purchase_charges_head ON purchase_charges(store_id, head_code);

      CREATE TABLE IF NOT EXISTS purchase_charge_allocations (
        id TEXT PRIMARY KEY,
        external_id TEXT NOT NULL UNIQUE,
        store_id TEXT NOT NULL,
        purchase_charge_id TEXT NOT NULL REFERENCES purchase_charges(id) ON DELETE CASCADE,
        purchase_item_id TEXT NOT NULL REFERENCES purchase_items(id) ON DELETE CASCADE,
        batch_id TEXT,
        basis_amount REAL NOT NULL DEFAULT 0,
        basis_share REAL NOT NULL DEFAULT 0,
        allocated_amount REAL NOT NULL DEFAULT 0,
        is_remainder_paisa INTEGER NOT NULL DEFAULT 0,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );

      CREATE UNIQUE INDEX IF NOT EXISTS purchase_charge_alloc_charge_line_unique
        ON purchase_charge_allocations(purchase_charge_id, purchase_item_id);
      CREATE INDEX IF NOT EXISTS idx_charge_allocations_line ON purchase_charge_allocations(store_id, purchase_item_id);

      ALTER TABLE purchase_documents ADD COLUMN freight_charges REAL DEFAULT 0;
      ALTER TABLE purchase_documents ADD COLUMN bill_discount_type TEXT DEFAULT 'amount';
      ALTER TABLE purchase_documents ADD COLUMN bill_discount REAL DEFAULT 0;

      ALTER TABLE purchase_items ADD COLUMN gross_weight_kg REAL;
      ALTER TABLE purchase_items ADD COLUMN charge_allocation REAL DEFAULT 0;
      ALTER TABLE purchase_items ADD COLUMN landed_unit_cost REAL;
      ALTER TABLE purchase_items ADD COLUMN original_purchase_item_id TEXT;

      ALTER TABLE product_batches ADD COLUMN landed_cost_rate REAL;
    `,
  },
  {
    version: 10,
    name: "expense_charge_traceability",
    sql: `
      ALTER TABLE expenses ADD COLUMN purchase_id TEXT;
      ALTER TABLE expenses ADD COLUMN purchase_charge_id TEXT;
      ALTER TABLE expenses ADD COLUMN gst_percent REAL DEFAULT 0;
      ALTER TABLE expenses ADD COLUMN cgst_amount REAL DEFAULT 0;
      ALTER TABLE expenses ADD COLUMN sgst_amount REAL DEFAULT 0;
      ALTER TABLE expenses ADD COLUMN igst_amount REAL DEFAULT 0;
      ALTER TABLE expenses ADD COLUMN itc_eligibility TEXT DEFAULT 'eligible';
      ALTER TABLE expenses ADD COLUMN paid_separately INTEGER DEFAULT 0;
    `,
  },
  {
    version: 11,
    name: "purchase_charge_in_payable",
    sql: `
      ALTER TABLE purchase_charges ADD COLUMN in_payable INTEGER NOT NULL DEFAULT 1;

      UPDATE purchase_charges SET in_payable = 0 WHERE paid_separately = 1;
    `,
  },
  {
    version: 12,
    name: "expense_drawer_attribution",
    sql: `
      ALTER TABLE expenses ADD COLUMN counter_id TEXT;

      CREATE INDEX IF NOT EXISTS idx_expenses_counter ON expenses(counter_id, expense_date);
    `,
  },
  {
    version: 13,
    name: "tender_applied_and_handed_over",
    sql: `
      ALTER TABLE invoice_payments ADD COLUMN tendered_amount REAL;

      ALTER TABLE invoice_payments ADD COLUMN change_amount REAL;
    `,
  },
  {
    version: 14,
    name: "salespeople_cache_and_bill_column",
    sql: `
      CREATE TABLE IF NOT EXISTS salespeople (
        id TEXT PRIMARY KEY,
        store_id TEXT NOT NULL,
        name TEXT NOT NULL,
        code TEXT,
        phone TEXT,
        counter_ids_json TEXT,
        has_pin INTEGER NOT NULL DEFAULT 0,
        is_active INTEGER NOT NULL DEFAULT 1,
        archived_at INTEGER,
        cache_synced_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_salespeople_store ON salespeople(store_id, name);

      ALTER TABLE invoices ADD COLUMN salesperson_id TEXT;

      ALTER TABLE invoices ADD COLUMN salesperson_name TEXT;
    `,
  },
  {
    version: 15,
    name: "pharmacist_confirmation_and_drug_schedule",
    sql: `
      ALTER TABLE salespeople ADD COLUMN is_pharmacist INTEGER NOT NULL DEFAULT 0;

      ALTER TABLE salespeople ADD COLUMN reg_no TEXT;

      -- NULL means the device has never been told: the server's answer decides.
      ALTER TABLE salespeople ADD COLUMN registration_valid INTEGER;

      ALTER TABLE salespeople ADD COLUMN registration_refusal TEXT;

      ALTER TABLE invoices ADD COLUMN pharmacist_id TEXT;

      ALTER TABLE invoices ADD COLUMN pharmacist_name TEXT;

      ALTER TABLE invoices ADD COLUMN pharmacist_reg_no TEXT;

      ALTER TABLE invoices ADD COLUMN pharmacist_confirmed_at INTEGER;

      ALTER TABLE products ADD COLUMN schedule_code TEXT;
    `,
  },
  {
    version: 16,
    name: "purchase_charge_include_in_assessable",
    sql: `
      -- Stored with the bill, not re-read from today's head config: flipping the switch on a
      -- ledger must never restate a bill that has already been printed.
      ALTER TABLE purchase_charges ADD COLUMN include_in_assessable INTEGER NOT NULL DEFAULT 0;
    `,
  },
  {
    version: 17,
    name: "invoice_income_charges",
    sql: `
      -- EXP-02 on the sale side: an income ledger billed under the item table. A charge is
      -- money, never stock, so nothing here touches the shelf.
      CREATE TABLE IF NOT EXISTS invoice_charges (
        id TEXT PRIMARY KEY,
        external_id TEXT NOT NULL UNIQUE,
        store_id TEXT NOT NULL,
        invoice_id TEXT NOT NULL REFERENCES invoices(id) ON DELETE CASCADE,
        seq INTEGER NOT NULL DEFAULT 1,
        head_code TEXT NOT NULL,
        head_name TEXT NOT NULL,
        note TEXT,
        spread_method TEXT NOT NULL DEFAULT 'value',
        spread_basis_used TEXT NOT NULL DEFAULT 'value',
        include_in_assessable INTEGER NOT NULL DEFAULT 0,
        place_of_supply TEXT,
        sac_code TEXT,
        amount REAL NOT NULL DEFAULT 0,
        gst_percent REAL NOT NULL DEFAULT 0,
        taxable_amount REAL NOT NULL DEFAULT 0,
        cgst_amount REAL NOT NULL DEFAULT 0,
        sgst_amount REAL NOT NULL DEFAULT 0,
        igst_amount REAL NOT NULL DEFAULT 0,
        cess_amount REAL NOT NULL DEFAULT 0,
        total_amount REAL NOT NULL DEFAULT 0,
        allocated_amount REAL NOT NULL DEFAULT 0,
        reversed_amount REAL NOT NULL DEFAULT 0,
        source TEXT NOT NULL DEFAULT 'manual',
        created_by TEXT,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_invoice_charges_doc ON invoice_charges(invoice_id);
      CREATE INDEX IF NOT EXISTS idx_invoice_charges_head ON invoice_charges(store_id, head_code);

      CREATE TABLE IF NOT EXISTS invoice_charge_allocations (
        id TEXT PRIMARY KEY,
        external_id TEXT NOT NULL UNIQUE,
        store_id TEXT NOT NULL,
        invoice_charge_id TEXT NOT NULL REFERENCES invoice_charges(id) ON DELETE CASCADE,
        invoice_item_id TEXT NOT NULL REFERENCES invoice_items(id) ON DELETE CASCADE,
        basis_amount REAL NOT NULL DEFAULT 0,
        basis_share REAL NOT NULL DEFAULT 0,
        allocated_amount REAL NOT NULL DEFAULT 0,
        is_remainder_paisa INTEGER NOT NULL DEFAULT 0,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );

      CREATE UNIQUE INDEX IF NOT EXISTS invoice_charge_alloc_charge_line_unique
        ON invoice_charge_allocations(invoice_charge_id, invoice_item_id);
      CREATE INDEX IF NOT EXISTS idx_invoice_charge_allocations_line
        ON invoice_charge_allocations(store_id, invoice_item_id);
    `,
  },
  {
    version: 18,
    name: "delta_sync_state",
    sql: `
      -- SYNC-104: rows in kv_store now say which store they belong to and which
      -- server version produced them, so a pull can be applied (and checked)
      -- without guessing or re-downloading the world.
      ALTER TABLE kv_store ADD COLUMN store_id TEXT;
      ALTER TABLE kv_store ADD COLUMN sync_version INTEGER;
      ALTER TABLE kv_store ADD COLUMN updated_ms INTEGER;

      CREATE INDEX IF NOT EXISTS idx_kv_store ON kv_store(store_id, table_name);
      CREATE INDEX IF NOT EXISTS idx_kv_version ON kv_store(store_id, table_name, sync_version);

      CREATE TABLE IF NOT EXISTS sync_cursors (
        store_id TEXT NOT NULL,
        entity_type TEXT NOT NULL,
        seq INTEGER NOT NULL DEFAULT 0,
        epoch INTEGER NOT NULL DEFAULT 1,
        updated_at INTEGER NOT NULL,
        PRIMARY KEY (store_id, entity_type)
      );

      CREATE TABLE IF NOT EXISTS sync_versions (
        store_id TEXT NOT NULL,
        entity_type TEXT NOT NULL,
        entity_id TEXT NOT NULL,
        version INTEGER NOT NULL DEFAULT 1,
        updated_at INTEGER NOT NULL,
        PRIMARY KEY (store_id, entity_type, entity_id)
      );

      CREATE TABLE IF NOT EXISTS sync_conflicts (
        queue_id TEXT PRIMARY KEY,
        entity_type TEXT NOT NULL,
        entity_id TEXT NOT NULL,
        server_version INTEGER,
        local_fields TEXT,
        server_fields TEXT,
        state TEXT NOT NULL DEFAULT 'open',
        created_at INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS sync_runs (
        id TEXT PRIMARY KEY,
        phase TEXT NOT NULL,
        started_at INTEGER NOT NULL,
        finished_at INTEGER,
        result TEXT
      );

      ALTER TABLE sync_queue ADD COLUMN queue_id TEXT;
      ALTER TABLE sync_queue ADD COLUMN store_seq INTEGER;
      ALTER TABLE sync_queue ADD COLUMN base_version INTEGER;
      ALTER TABLE sync_queue ADD COLUMN changed_fields TEXT;
      ALTER TABLE sync_queue ADD COLUMN next_retry_at INTEGER;
      ALTER TABLE sync_queue ADD COLUMN stranded_refused INTEGER DEFAULT 0;
      ALTER TABLE sync_queue ADD COLUMN conflict_state TEXT;
      ALTER TABLE sync_queue ADD COLUMN server_response TEXT;

      -- Rows queued before v2 keep their place: an id so a retry can be
      -- recognised, and a per-store sequence so ordering never depends on the
      -- wall clock. SQLite cannot compute SHA-1 here, so legacy rows get a
      -- random (but stable once written) v4-shaped id; new rows get UUIDv7 in TS.
      UPDATE sync_queue
         SET queue_id = lower(hex(randomblob(4))) || '-' || lower(hex(randomblob(2))) || '-4' ||
                        substr(lower(hex(randomblob(2))), 2) || '-a' ||
                        substr(lower(hex(randomblob(2))), 2) || '-' || lower(hex(randomblob(6)))
       WHERE queue_id IS NULL;

      UPDATE sync_queue
         SET store_seq = (
               SELECT rn FROM (
                 SELECT id AS row_id,
                        ROW_NUMBER() OVER (PARTITION BY store_id ORDER BY created_at, id) AS rn
                   FROM sync_queue
               )
               WHERE row_id = sync_queue.id
             )
       WHERE store_seq IS NULL;

      -- The online-first service already writes this log-ahead queue; v18 gives
      -- it a declared shape plus the lifecycle fields v2 needs.
      CREATE TABLE IF NOT EXISTS offline_durable_queue (
        id TEXT PRIMARY KEY,
        store_id TEXT NOT NULL,
        entity_type TEXT NOT NULL,
        document_number TEXT,
        payload_json TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'pending',
        attempts INTEGER NOT NULL DEFAULT 0,
        next_retry_at INTEGER,
        last_error TEXT,
        created_at INTEGER NOT NULL,
        updated_at INTEGER
      );

      UPDATE offline_durable_queue
         SET updated_at = created_at
       WHERE updated_at IS NULL;
    `,
  },
  {
    version: 19,
    name: "product_ptss_trade_rate",
    sql: `
      -- The till can now bill a line on PTSS, so the sub-stockist price the server
      -- sends has to have a column to land in rather than being dropped on ingest.
      ALTER TABLE products ADD COLUMN ptss REAL;
    `,
  },
];

let mockDb: MockSqliteDatabase | null = null;

export function getMockDatabase(): MockSqliteDatabase {
  if (!mockDb) {
    mockDb = new MockSqliteDatabase();
  }
  return mockDb;
}

export class SqliteStorageService {
  private initialized = false;
  private currentStoreId = "default";

  constructor() {
    this.registerMockIpcHandlers();
  }

  /**
   * Active store context for catalog scoping (P-STORE-SCOPE). Resolution order:
   * explicit switchStore value → registry/localStorage active store.
   */
  getActiveStoreId(): string {
    if (this.currentStoreId && this.currentStoreId !== "default") return this.currentStoreId;
    if (typeof window !== "undefined" && window.localStorage) {
      try {
        const fromRegistry = window.localStorage.getItem("lamsuite_active_store_id");
        if (fromRegistry) return fromRegistry;
      } catch {
        // ignore
      }
    }
    return "";
  }

  registerMockIpcHandlers() {
    const db = getMockDatabase();

    registerMockHandler("db:migrate", async () => {
      const latestVersion = MIGRATIONS[MIGRATIONS.length - 1].version;
      db.setSchemaVersion(latestVersion);
      return { success: true, version: latestVersion };
    });

    registerMockHandler("db:version", async () => {
      return { version: db.getSchemaVersion() };
    });

    registerMockHandler("db:insert", async (args) => {
      const { table, id, record } = (args as { table: string; id: string; record: Record<string, unknown> }) || {};
      if (!table || !id || !record) throw new Error("Missing table, id or record");
      db.insert(table, id, record);
      return { success: true };
    });

    registerMockHandler("db:insertBatch", async (args) => {
      const { table, items } = (args as { table: string; items: Array<{ id: string; record: Record<string, unknown> }> }) || {};
      if (!table || !Array.isArray(items)) throw new Error("Missing table or items");
      db.insertBatch(table, items);
      return { success: true, count: items.length };
    });

    registerMockHandler("db:findById", async (args) => {
      const { table, id } = (args as { table: string; id: string }) || {};
      return db.findById(table, id);
    });

    registerMockHandler("db:findAll", async (args) => {
      const { table } = (args as { table: string }) || {};
      return db.findAll(table);
    });

    registerMockHandler("db:delete", async (args) => {
      const { table, id } = (args as { table: string; id: string }) || {};
      if (!table || !id) throw new Error("Missing table or id");
      return { success: db.delete(table, id) };
    });

    registerMockHandler("db:apply", async (args) => {
      const { store_id, writes = [], deletes = [], cursors = [] } =
        (args as { store_id?: string; writes?: any[]; deletes?: any[]; cursors?: any[] }) || {};

      // Validate the whole batch before touching the map, so a rejected call
      // leaves no partial page — the native command rolls back the same way.
      if (!store_id) throw new Error("db_apply: store_id is required");
      for (const w of writes) if (!w?.table || !w?.id) throw new Error("db_apply: every write needs a table and an id");
      for (const d of deletes) if (!d?.table || !d?.id) throw new Error("db_apply: every delete needs a table and an id");
      for (const c of cursors) if (!c?.entity_type) throw new Error("db_apply: every cursor needs an entity type");

      for (const w of writes) db.insert(w.table, w.id, w.record);
      for (const d of deletes) db.delete(d.table, d.id);
      for (const c of cursors) {
        db.insert("sync_cursors", `${store_id}:${c.entity_type}`, {
          store_id,
          entity_type: c.entity_type,
          seq: c.seq,
          epoch: c.epoch,
          updated_at: Date.now(),
        });
      }
      return { success: true, written: writes.length, deleted: deletes.length, cursors: cursors.length };
    });

    registerMockHandler("db:execute", async (args) => {
      const { sql } = (args as { sql?: string }) || {};
      if (sql) {
        const match = sql.match(/DELETE\s+FROM\s+([a-zA-Z0-9_]+)/i);
        if (match) {
          db.clearTable(match[1]);
        }
      }
      return { success: true };
    });

    registerMockHandler("db:switchStore", async (args) => {
      const { store_id } = (args as { store_id: string }) || {};
      db.setStore(store_id || "default");
      return { success: true, store_id };
    });
  }

  async switchStore(storeId: string, relativeDbPath?: string): Promise<{ success: boolean; store_id: string }> {
    const bridge = getIpcBridge();
    this.currentStoreId = storeId;
    const result = await bridge.invoke<{ success: boolean; store_id: string }>("db:switchStore", {
      store_id: storeId,
      relative_db_path: relativeDbPath,
    });
    // In mock mode ensure memory db is switched
    if (bridge.runtime === "mock") {
      getMockDatabase().setStore(storeId);
    }
    // Re-initialize schema on the target store database
    await this.initDatabase(false);
    this.ensureCatalogReady(storeId).catch(() => {});
    return result;
  }

  async initDatabase(autoSeed = true): Promise<number> {
    const bridge = getIpcBridge();
    const result = await bridge.invoke<{ success: boolean; version: number }>("db:migrate");
    this.initialized = true;
    if (autoSeed) {
      this.ensureCatalogReady().catch(() => {});
    }
    return result.version;
  }

  async ensureCatalogReady(storeId?: string): Promise<{ populated: boolean; count: number; source: string }> {
    try {
      const storedActiveId = typeof window !== "undefined" && window.localStorage
        ? window.localStorage.getItem("lamsuite_active_store_id") || ""
        : "";
      const activeId =
        storeId ||
        (this.currentStoreId && this.currentStoreId !== "default" ? this.currentStoreId : "") ||
        storedActiveId;
      if (!activeId) {
        // No store context: never pull (the server would fall back to another store).
        return { populated: false, count: 0, source: "no_active_store" };
      }
      // P-STORE-SCOPE: rows without store_id are legacy pre-scope data on this
      // device — adopt them into the active store so they stay self-describing.
      const adoptLegacyRows = async (table: "products" | "product_batches") => {
        const rows = (await this.findAll<Record<string, unknown>>(table).catch(() => [])) || [];
        const legacy = rows.filter((r) => !r.store_id);
        if (legacy.length === 0) return 0;
        await this.insertBatch(
          table,
          legacy.map((r) => ({ id: String(r.id), record: { ...r, store_id: activeId } }))
        ).catch(() => {});
        return legacy.length;
      };
      await adoptLegacyRows("products");
      await adoptLegacyRows("product_batches");

      const existing = ((await this.findAll<Record<string, any>>("products")) || []).filter(
        (r) => !r.store_id || String(r.store_id) === activeId
      );
      if (Array.isArray(existing) && existing.length > 0) {
        return { populated: false, count: existing.length, source: "already_populated" };
      }

      // 1. Try pulling master delta from backend/cloud server
      try {
        const { cloudDeltaSyncService } = await import("../sync/cloudDeltaSyncService");
        const { masterDeltaClient } = await import("../sync/masterDeltaFetch");
        const syncRes = await cloudDeltaSyncService.pullMasterDelta(masterDeltaClient(activeId));
        if (syncRes.appliedProducts > 0) {
          return { populated: true, count: syncRes.appliedProducts, source: "cloud_sync" };
        }
        if (syncRes.resetProducts) {
          // The server says this store's catalog was deliberately reset, and it
          // answered the pull with nothing. That is the store's real state, so
          // report it without caching a marker: a marker kept a till from ever
          // asking again after its owner re-imported the catalog over the reset.
          return { populated: false, count: 0, source: "deliberately_empty" };
        }
      } catch (err) {
        // Offline, unclaimed counter, or a refused credential — all visible here
        // rather than swallowed, because each one leaves this till unable to bill.
        console.warn(`Catalog pull failed for store ${activeId}:`, err);
      }

      // P-STORE-SCOPE: never fabricate a demo catalog inside a real store.
      // A store with no products yet simply has no products until the owner
      // imports or copies them (seed data remains available to unit tests).
      return { populated: false, count: 0, source: "backend_empty" };
    } catch (err) {
      console.warn("ensureCatalogReady warning:", err);
      return { populated: false, count: 0, source: "error" };
    }
  }

  async getDatabaseVersion(): Promise<number> {
    const bridge = getIpcBridge();
    const result = await bridge.invoke<{ version: number }>("db:version");
    return result.version;
  }

  async insertRecord(table: string, id: string, record: Record<string, unknown> | object): Promise<void> {
    const bridge = getIpcBridge();
    await bridge.invoke("db:insert", { table, id, record: record as Record<string, unknown> });
  }

  async insertBatch(table: string, items: Array<{ id: string; record: Record<string, unknown> | object }>): Promise<void> {
    if (!items || items.length === 0) return;
    const bridge = getIpcBridge();
    if (bridge.runtime === "mock") {
      getMockDatabase().insertBatch(table, items);
      return;
    }
    try {
      await bridge.invoke("db:insertBatch", { table, items });
    } catch {
      for (const item of items) {
        await this.insertRecord(table, item.id, item.record);
      }
    }
  }

  async updateRecord(table: string, id: string, partial: Record<string, unknown> | object): Promise<void> {
    const existing = (await this.findById<Record<string, unknown>>(table, id)) || {};
    await this.insertRecord(table, id, { ...existing, ...partial });
  }

  async findByField<T = Record<string, unknown>>(table: string, field: string, value: unknown): Promise<T | null> {
    const all = await this.findAll<T>(table);
    return (all as any[]).find((rec) => (rec as any)[field] === value) || null;
  }

  async findById<T = Record<string, unknown>>(table: string, id: string): Promise<T | null> {
    const bridge = getIpcBridge();
    if (table === "purchases" || table === "purchase_documents") {
      const primary = await bridge.invoke<T | null>("db:findById", { table: "purchase_documents", id }).catch(() => null);
      if (primary) return primary;
      const alt = await bridge.invoke<T | null>("db:findById", { table: "purchases", id }).catch(() => null);
      if (alt) return alt;
      return null;
    }
    return await bridge.invoke<T | null>("db:findById", { table, id });
  }

  async findAll<T = Record<string, unknown>>(table: string): Promise<T[]> {
    const bridge = getIpcBridge();
    if (table === "purchases" || table === "purchase_documents") {
      const primary = await bridge.invoke<T[]>("db:findAll", { table: "purchase_documents" }).catch(() => []);
      if (Array.isArray(primary) && primary.length > 0) return primary;
      const alt = await bridge.invoke<T[]>("db:findAll", { table: "purchases" }).catch(() => []);
      if (Array.isArray(alt) && alt.length > 0) return alt;
      return [];
    }
    return await bridge.invoke<T[]>("db:findAll", { table });
  }

  async count(table: string): Promise<number> {
    const records = await this.findAll(table);
    return Array.isArray(records) ? records.length : 0;
  }

  async deleteRecord(table: string, id: string): Promise<boolean> {
    const bridge = getIpcBridge();
    const res = await bridge.invoke<{ success: boolean }>("db:delete", { table, id });
    return Boolean(res?.success);
  }

  async executeSql(sql: string): Promise<void> {
    const bridge = getIpcBridge();
    const match = sql.match(/DELETE\s+FROM\s+([a-zA-Z0-9_]+)/i);
    if (match) {
      const table = match[1];
      if (bridge.runtime === "mock") {
        getMockDatabase().clearTable(table);
        return;
      }
    }
    await bridge.invoke("db:execute", { sql });
  }

  async clearTable(table: string): Promise<void> {
    await this.executeSql(`DELETE FROM ${table}`);
  }

  isInitialized(): boolean {
    return this.initialized;
  }
}

export const sqliteStorage = new SqliteStorageService();
