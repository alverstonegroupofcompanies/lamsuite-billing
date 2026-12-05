import { sqliteStorage } from "../db/sqliteStorage";
import { counterSequenceService } from "../auth/counterSequenceService";
import {
  NUMBERING_SERIES,
  formatDocumentNumber,
  mergeNumberingRules,
  parseSerialNumber,
  readSeries,
  type DocumentSeries,
  type NumberingRule,
} from "../billing/documentNumberFormat";
import { getResolvedApiBaseUrl } from "../../config/env";

const memoryFallbackStorage = new Map<string, string>();

const safeStorage = {
  getItem(key: string): string | null {
    try {
      if (typeof window !== "undefined" && window.localStorage && typeof window.localStorage.getItem === "function") {
        return window.localStorage.getItem(key);
      }
      if (typeof localStorage !== "undefined" && typeof localStorage.getItem === "function") {
        return localStorage.getItem(key);
      }
    } catch (_) {}
    return memoryFallbackStorage.get(key) ?? null;
  },
  setItem(key: string, value: string): void {
    try {
      if (typeof window !== "undefined" && window.localStorage && typeof window.localStorage.setItem === "function") {
        window.localStorage.setItem(key, value);
        return;
      }
      if (typeof localStorage !== "undefined" && typeof localStorage.setItem === "function") {
        localStorage.setItem(key, value);
        return;
      }
    } catch (_) {}
    memoryFallbackStorage.set(key, value);
  },
  removeItem(key: string): void {
    try {
      if (typeof window !== "undefined" && window.localStorage && typeof window.localStorage.removeItem === "function") {
        window.localStorage.removeItem(key);
        return;
      }
      if (typeof localStorage !== "undefined" && typeof localStorage.removeItem === "function") {
        localStorage.removeItem(key);
        return;
      }
    } catch (_) {}
    memoryFallbackStorage.delete(key);
  },
};

export interface ColumnSetting {
  id: string;
  label: string;
  visible: boolean;
  width?: number; // width in pixels or flex
  order: number;
  required?: boolean; // If true, cannot be hidden (e.g. product, qty, total)
}

export interface HeaderFieldSetting {
  id: string;
  label: string;
  visible: boolean;
  required?: boolean;
  order: number;
}

export interface BillingScreenPreset {
  id: string;
  name: string;
  description: string;
  isBuiltin?: boolean;
  columns: ColumnSetting[];
  headerFields: HeaderFieldSetting[];
}

export interface DocumentSequenceConfig {
  invoicePrefix: string;
  nextInvoiceNumber: number;
  returnPrefix: string;
  nextReturnNumber: number;
  purchaseReturnPrefix?: string;
  nextPurchaseReturnNumber?: number;
  purchasePrefix: string;
  nextPurchaseNumber: number;
  quotationPrefix: string;
  nextQuotationNumber: number;
  adjustmentPrefix: string;
  nextAdjustmentNumber: number;
  transferPrefix: string;
  nextTransferNumber: number;
  /**
   * How each series renders its serial — suffix, minimum digit width, zero fill. A series missing
   * here prints `PREFIX-N` as it always did; the counter series overrides these per counter.
   */
  numbering?: Partial<Record<DocumentSeries, NumberingRule>>;
}

export interface PrintingConfig {
  paperSize:
    | "thermal_80mm"
    | "thermal_58mm"
    | "a4"
    | "a5"
    | "half_a4"
    | "dot_matrix_6in"
    | "dot_matrix_10in"
    | "dot_matrix_80col"
    | "dot_matrix_12in"
    | "dot_matrix_120col"
    | "dot_matrix_15in"
    | "dot_matrix_132col";
  copies: number;
  activeTemplate: "thermal_standard" | "thermal_compact" | "a4_tax_invoice" | "hospital_detailed";
  footerNote: string;
  termsAndConditions: string;
  jurisdictionNote: string;
  brandByline: string;
  printDrugLicenses: boolean;
  printDoctorDetails: boolean;
  printPatientDetails: boolean;
  printUpiQrCode: boolean;
  printHsnSummary: boolean;
  printDiscountColumn: boolean;
  printMrp: boolean;
  previewMode: "always" | "skip_thermal" | "never";
  defaultCopyMarker?: string;
  silentPrinting: boolean;
  selectedPrinterName?: string;
  dotMatrixEndOfJob?: "stop_immediately" | "feed_tear_off" | "form_feed";
  dotMatrixTearOffFeedLines?: number;
  dotMatrixPageLength?: 66 | 72 | 33 | "continuous";
  dotMatrixCommandSet?: "esc_p" | "tvs_native" | "plain_ascii";
  dotMatrixDefaultPaperWidth?: "6in" | "10in" | "12in" | "15in";
  dotMatrixCarriageWidth?: 80 | 120 | 132 | 136;
  dotMatrixAutoCenter?: boolean;
}

export type BillsDefaultPeriod = "today" | "yesterday" | "last7days" | "month" | "all";

export interface WorkspaceSettings {
  theme: "light" | "dark" | "system";
  density: "compact" | "comfortable";
  fontSize: "sm" | "base" | "lg";
  notificationsEnabled: boolean;
  autoUpdateCheck: boolean;
  wifiStrengthSimulator: number; // 0 - 100%
  defaultLandingPage?: "dashboard" | "pos" | "bills" | "stock" | "purchases";
  /** Store-owner default period for the Past Bills register; users may pin their own. */
  billsDefaultPeriod?: BillsDefaultPeriod;
}

export interface InventoryStockSettings {
  allowSellingOutOfStock: "always" | "ask" | "never";
  warnOnNegativeStock: boolean;
  requireManagerPinForNegativeStock: boolean;
  allowExpiredBatchSale: "warn_confirm" | "block";
}

/**
 * Per-store stock adjustment restrictions. Mirrors the Laravel
 * StockAdjustmentPolicy so the desktop can block locally and the server can
 * still enforce the same rules.
 */
export interface StockAdjustmentPolicyConfig {
  allow_negative_stock: boolean;
  allowed_roles: string[];
  allowed_reasons: string[];
  max_qty_per_line: number | null;
  max_value_per_document: number | null;
  max_documents_per_day: number | null;
  max_units_per_day: number | null;
  require_notes: boolean;
  approval_threshold_value: number | null;
  approval_threshold_qty: number | null;
  approver_roles: string[];
  locked_before_date: string | null;
  allowed_time_window: { start: string; end: string } | null;
}

/**
 * PUR-016 / CFG-003. Mirrors the `billing.purchase_charges` block the Laravel server keeps, so
 * the till reverses a supplier bill's charges exactly the way the cloud will when the note syncs.
 */
export interface PurchaseChargePolicyConfig {
  reverse_on_return: "proportional" | "sunk";
  /**
   * CR-C-11 / PUR-016: pull a separately-paid charge into what the supplier is owed, for stores
   * whose supplier bill already includes freight the operator pays the transporter for.
   */
  separately_paid_in_payable: boolean;
}

export const DEFAULT_PURCHASE_CHARGE_POLICY: PurchaseChargePolicyConfig = {
  reverse_on_return: "proportional",
  separately_paid_in_payable: false,
};

export const DEFAULT_STOCK_ADJUSTMENT_POLICY: StockAdjustmentPolicyConfig = {
  allow_negative_stock: false,
  allowed_roles: [],
  allowed_reasons: [],
  max_qty_per_line: null,
  max_value_per_document: null,
  max_documents_per_day: null,
  max_units_per_day: null,
  require_notes: false,
  approval_threshold_value: null,
  approval_threshold_qty: null,
  approver_roles: ["store_owner", "manager", "super_admin"],
  locked_before_date: null,
  allowed_time_window: null,
};

export interface SecurityConfig {
  idleTimeoutMinutes: number;
  maxFailedLogins: number;
  allowBiometricSignIn: boolean;
  defaultRole: "cashier" | "pharmacist" | "store_manager" | "admin";
  /** Hours cached staff credentials stay usable while offline. 0 disables the limit. */
  offlineGraceHours: number;
  /** Roles allowed to stay signed in on more than one counter at a time. */
  allowMultiCounterRoles: string[];
}

export interface WalletConfig {
  enabled: boolean;
  maxCreditLimit: number;
  referencePrefix: string;
}

export interface EmailSmtpConfig {
  enabled: boolean;
  host: string;
  port: number;
  encryption: "tls" | "ssl" | "none";
  fromEmail: string;
  fromName: string;
  replyTo?: string;
  username?: string;
  password?: string;
}

export interface WhatsAppConfig {
  enabled: boolean;
  provider: "openwa" | "manual_link";
  apiUrl: string;            // Default: "https://wa-api.alverstone.in"
  apiKey: string;            // OpenWA API key
  sessionId: string;         // Default: "default"
  sendPdfInvoice: boolean;   // Attach generated PDF
  autoSendOnBillSave: boolean; // Auto-send when phone is entered
  customCaption?: string;
}

export interface BillingKeyboardSettings {
  enterAfterQty: "search" | "next_column" | "next_row";
  autoFocusQtyAfterAdd: boolean;
  selectAllOnFocus: boolean;
  quickDeleteWithoutConfirm: boolean;
  scannerSpeedThresholdMs: number;
  productEntryStyle?: "inline_row" | "search_bar";
  entryRowPosition?: "bottom" | "top";
  addLineMode?: "immediate" | "after_enter";
  keyBindings?: Record<string, string>;
}

export type ReferenceRequirement = "off" | "optional" | "required";

export interface PaymentModeConfig {
  id: string;
  name: string;
  enabled: boolean;
  referenceRequirement: ReferenceRequirement;
  referenceLabel: string;
  referencePlaceholder?: string;
  referenceRegex?: string;
  referenceMinLength?: number;
  referenceMaxLength?: number;
  duplicateCheck: "off" | "warn" | "block";
  extraFields: {
    payerVpa?: boolean;
    cardNetwork?: boolean;
    cardLastFour?: boolean;
    bankName?: boolean;
    chequeDate?: boolean;
    notes?: boolean;
  };
}

export interface StoreUpiAccount {
  id: string;
  upiId: string;
  payeeName: string;
  merchantCode?: string;
  qrSubtext?: string;
  isDefault: boolean;
  counterOverrides?: string[];
}

export interface UpiSettingsConfig {
  enabled: boolean;
  showInSettlement: boolean;
  showOnPrintedBills: boolean;
  qrSubtext: string;
  accounts: StoreUpiAccount[];
  defaultUpiId?: string;
  defaultPayeeName?: string;
}

export function validateUpiId(vpa: string): boolean {
  if (!vpa || typeof vpa !== "string") return false;
  const clean = vpa.trim();
  return /^[a-zA-Z0-9.\-_]{2,256}@[a-zA-Z]{2,64}$/.test(clean);
}

export interface PaymentSettingsConfig {
  modes: PaymentModeConfig[];
  upiVpa?: string;
  upiPayeeName?: string;
  enableDynamicUpiQr: boolean;
  enableQuickDenominations: boolean;
  creditPolicy: "allow_with_limit" | "warn_on_exceed" | "block_on_exceed";
  printShowReferences: boolean;
  upi?: UpiSettingsConfig;
}

export interface CompanySettings {
  store_id: string;
  /** SET-03: the server's settings version (stores.version) this document was read at. */
  settings_version?: number;
  store_name: string;
  display_name?: string;
  phone: string;
  email?: string;
  address: string;
  state_code: string;
  gstin?: string;
  drug_license_numbers?: string[];
  fssai_no?: string;
  currency_symbol: string;

  // Store & Tax Configuration
  store_type?: "pharmacy" | "cosmetics" | "kirana_general" | "clothing" | "electronics" | "stationery" | "wholesale" | "restaurant" | "other";
  /** TAX-02: the store's MRP ceiling switch, read from the server. Unset means on. */
  enforce_mrp_capping?: boolean;
  /**
   * MIG-02: the store's Data Migration switch. A flag rather than a menu row because
   * the wizard was open on every till before Menu & Feature Control could close it,
   * and an unset flag has to mean "as it was". Unset means on.
   */
  allow_data_migration?: boolean;
  /**
   * SYNC-111 / T6.5: the owner's offline switch. Unset means on, as it was
   * before the switch existed; `false` means this till must not bill offline.
   */
  allow_offline_billing?: boolean;
  /**
   * The Alt+E product editor's Stock Qty field. Unlike the switches above, an unset
   * flag means OFF: the field was never meant to be reachable from the billing screen,
   * and a till that has not received this flag must not offer it.
   */
  allow_pos_stock_edit?: boolean;
  /**
   * SYNC-111 / T6.5: what each role may do while the server is unreachable.
   * An entry for a role is that role's whole policy; a role without an entry
   * keeps this till's built-in allowances.
   */
  offline_permissions?: Record<string, string[]>;
  gst_type: "regular" | "composition" | "no_tax";
  allow_tax_override_per_bill?: boolean;

  // Billing
  tax_mode: "inclusive" | "exclusive";
  purchase_tax_mode: "inclusive" | "exclusive";
  default_hsn_code: string;
  credit_period_days: number;
  default_discount_percent: number;
  default_payment_mode: "cash" | "upi" | "card" | "credit" | "split";
  round_off_enabled: boolean;
  default_rate_basis: "sel_rate" | "mrp" | "ptr" | "pts" | "ptss";

  // Sequences
  sequences: DocumentSequenceConfig;
  invoice_prefix: string; // legacy shortcut
  next_invoice_number: number; // legacy shortcut

  // Sub-configs
  printing: PrintingConfig;
  workspace: WorkspaceSettings;
  security: SecurityConfig;
  inventory: InventoryStockSettings;
  stock_adjustment_policy?: StockAdjustmentPolicyConfig;
  purchase_charges?: PurchaseChargePolicyConfig;
  wallet: WalletConfig;
  smtp: EmailSmtpConfig;
  whatsapp: WhatsAppConfig;
  keyboard: BillingKeyboardSettings;
  payments: PaymentSettingsConfig;
  invoice_columns: ColumnSetting[];
  header_fields: HeaderFieldSetting[];
  active_billing_preset: string;
  saved_billing_presets: BillingScreenPreset[];

  // Purchase Inward screen columns & layouts
  enable_pts?: boolean;
  enable_ptss?: boolean;
  freight_is_taxable?: boolean;
  /** Batch & expiry capture. Defaults to true for pharmacy stores, false otherwise. */
  batch_required?: boolean;
  /** GAP-01 / SPR-006: does a bill have to name the person who sold it. */
  salesperson_on_bill?: "off" | "optional" | "required";
  purchase_columns?: ColumnSetting[];
  purchase_header_fields?: HeaderFieldSetting[];
  active_purchase_preset?: string;
  saved_purchase_presets?: BillingScreenPreset[];

  enabled_menu_items: string[];
  is_active?: boolean;
}

export const DEFAULT_COLUMNS: ColumnSetting[] = [
  { id: "idx", label: "#", visible: true, width: 40, order: 1, required: true },
  { id: "product_name", label: "Product Name", visible: true, width: 260, order: 2, required: true },
  { id: "batch_no", label: "Batch", visible: true, width: 110, order: 3 },
  { id: "expiry_date", label: "Expiry", visible: true, width: 95, order: 4 },
  { id: "qty", label: "Quantity", visible: true, width: 175, order: 5, required: true },
  { id: "mrp", label: "MRP (₹)", visible: true, width: 85, order: 6 },
  { id: "rate", label: "Rate (₹)", visible: true, width: 85, order: 7 },
  // Order 7 keeps these beside Rate for stores whose saved layout lacks them: the
  // merge appends them last, and a stable sort puts them right after Rate anyway.
  { id: "ptr", label: "PTR (₹)", visible: false, width: 80, order: 7 },
  { id: "pts", label: "PTS (₹)", visible: false, width: 80, order: 7 },
  { id: "ptss", label: "PTSS (₹)", visible: false, width: 80, order: 7 },
  { id: "discount", label: "Disc %", visible: true, width: 75, order: 8 },
  { id: "gst", label: "GST %", visible: true, width: 75, order: 9 },
  { id: "hsn", label: "HSN/SAC", visible: false, width: 90, order: 10 },
  { id: "free_qty", label: "Free Qty", visible: false, width: 130, order: 11 },
  { id: "rack_shelf", label: "Rack/Shelf", visible: false, width: 90, order: 12 },
  { id: "current_stock", label: "Stock", visible: false, width: 80, order: 13 },
  { id: "total", label: "Total (₹)", visible: true, width: 100, order: 14, required: true },
  { id: "actions", label: "Action", visible: true, width: 60, order: 15, required: true },
];

export const DEFAULT_HEADER_FIELDS: HeaderFieldSetting[] = [
  { id: "invoice_no", label: "Invoice No", visible: true, required: true, order: 1 },
  { id: "customer_name", label: "Customer Name", visible: true, required: true, order: 2 },
  { id: "customer_phone", label: "Mobile Number", visible: true, order: 3 },
  { id: "customer_gstin", label: "Customer GSTIN", visible: false, order: 4 },
  { id: "doctor", label: "Doctor Details", visible: true, order: 5 },
  { id: "patient", label: "Patient Details", visible: true, order: 6 },
  { id: "payment_mode", label: "Payment Mode", visible: true, order: 7 },
  { id: "salesman", label: "Salesman / Staff", visible: false, order: 8 },
  { id: "notes", label: "Bill Notes / Remarks", visible: false, order: 9 },
];

export const BUILTIN_BILLING_PRESETS: BillingScreenPreset[] = [
  {
    id: "pharmacy",
    name: "Pharmacy",
    description: "Complete clinical billing with Batch, Expiry, Pack+Loose units, Doctor, and Patient details.",
    isBuiltin: true,
    columns: DEFAULT_COLUMNS.map((c) => ({
      ...c,
      visible: ["idx", "product_name", "batch_no", "expiry_date", "qty", "free_qty", "mrp", "rate", "discount", "gst", "total", "actions"].includes(c.id),
    })),
    headerFields: DEFAULT_HEADER_FIELDS.map((h) => ({
      ...h,
      visible: ["invoice_no", "customer_name", "customer_phone", "doctor", "patient", "payment_mode"].includes(h.id),
    })),
  },
  {
    id: "retail",
    name: "Retail",
    description: "Standard retail counter layout with Product, Qty, MRP, Rate, Discount, and GST.",
    isBuiltin: true,
    columns: DEFAULT_COLUMNS.map((c) => ({
      ...c,
      visible: ["idx", "product_name", "qty", "mrp", "rate", "discount", "gst", "total", "actions"].includes(c.id),
    })),
    headerFields: DEFAULT_HEADER_FIELDS.map((h) => ({
      ...h,
      visible: ["invoice_no", "customer_name", "customer_phone", "payment_mode"].includes(h.id),
    })),
  },
  {
    id: "fast_counter",
    name: "Fast Counter (Minimal)",
    description: "Streamlined ultra-fast checkout showing only Product, Qty, Rate, and Net Total.",
    isBuiltin: true,
    columns: DEFAULT_COLUMNS.map((c) => ({
      ...c,
      visible: ["idx", "product_name", "qty", "rate", "total", "actions"].includes(c.id),
    })),
    headerFields: DEFAULT_HEADER_FIELDS.map((h) => ({
      ...h,
      visible: ["invoice_no", "customer_name", "payment_mode"].includes(h.id),
    })),
  },
];

export const DEFAULT_PURCHASE_COLUMNS: ColumnSetting[] = [
  { id: "idx", label: "#", visible: true, width: 40, order: 1, required: true },
  { id: "product_name", label: "Product", visible: true, width: 240, order: 2, required: true },
  { id: "batch_no", label: "Batch", visible: true, width: 105, order: 3, required: true },
  { id: "expiry_date", label: "Expiry (MM/YY)", visible: true, width: 95, order: 4, required: true },
  { id: "mfg_date", label: "Mfg Date", visible: false, width: 95, order: 5 },
  { id: "qty", label: "Quantity", visible: true, width: 140, order: 6, required: true },
  { id: "free_qty", label: "Free Qty", visible: true, width: 80, order: 7 },
  { id: "mrp", label: "MRP (₹)", visible: true, width: 85, order: 8 },
  { id: "ptr", label: "PTR (₹)", visible: false, width: 80, order: 9 },
  { id: "pts", label: "PTS (₹)", visible: false, width: 80, order: 10 },
  { id: "ptss", label: "PTSS (₹)", visible: false, width: 80, order: 11 },
  { id: "purchase_rate", label: "Pur. Rate (₹)", visible: true, width: 95, order: 12, required: true },
  { id: "discount", label: "Disc %/₹", visible: true, width: 75, order: 13 },
  { id: "discount_amount", label: "Disc (₹)", visible: false, width: 75, order: 14 },
  { id: "scheme", label: "Scheme", visible: false, width: 75, order: 15 },
  { id: "gst", label: "GST %", visible: true, width: 70, order: 16 },
  { id: "hsn", label: "HSN", visible: false, width: 85, order: 17 },
  { id: "selling_rate", label: "Selling Rate / pack (₹)", visible: true, width: 95, order: 18 },
  { id: "margin", label: "Margin %", visible: true, width: 80, order: 19 },
  { id: "taxable_value", label: "Taxable (₹)", visible: true, width: 90, order: 20 },
  { id: "tax", label: "Tax (₹)", visible: true, width: 85, order: 21 },
  { id: "total", label: "Total (₹)", visible: true, width: 100, order: 22, required: true },
  { id: "actions", label: "Action", visible: true, width: 60, order: 23, required: true },
];

export const DEFAULT_PURCHASE_HEADER_FIELDS: HeaderFieldSetting[] = [
  { id: "entry_no", label: "Entry No", visible: true, required: true, order: 1 },
  { id: "supplier", label: "Supplier", visible: true, required: true, order: 2 },
  { id: "supplier_bill_no", label: "Supplier Bill No", visible: true, required: true, order: 3 },
  { id: "bill_date", label: "Bill Date", visible: true, required: true, order: 4 },
  { id: "received_date", label: "Received Date", visible: true, order: 5 },
  { id: "purchase_type", label: "Purchase Type", visible: true, order: 6 },
  { id: "due_date", label: "Due Date", visible: true, order: 7 },
  { id: "place_of_supply", label: "Place of Supply / GST", visible: true, order: 8 },
  { id: "po_grn_link", label: "Link PO / GRN", visible: true, order: 9 },
  { id: "remarks", label: "Remarks", visible: true, order: 10 },
];

export const BUILTIN_PURCHASE_PRESETS: BillingScreenPreset[] = [
  {
    id: "pharmacy_inward",
    name: "Pharmacy Inward (Complete)",
    description: "Full clinical inward with Batch, Expiry, Pack/Loose, Free Qty, MRP, Purchase Rate, Margins & GST.",
    isBuiltin: true,
    columns: DEFAULT_PURCHASE_COLUMNS.map((c) => ({
      ...c,
      visible: ["idx", "product_name", "batch_no", "expiry_date", "qty", "free_qty", "mrp", "purchase_rate", "discount", "gst", "selling_rate", "margin", "taxable_value", "total", "actions"].includes(c.id),
    })),
    headerFields: DEFAULT_PURCHASE_HEADER_FIELDS.map((h) => ({ ...h, visible: true })),
  },
  {
    id: "standard_inward",
    name: "Standard Inward",
    description: "Standard inventory receiving layout with Product, Batch, Expiry, Qty, Rate, Tax & Totals.",
    isBuiltin: true,
    columns: DEFAULT_PURCHASE_COLUMNS.map((c) => ({
      ...c,
      visible: ["idx", "product_name", "batch_no", "expiry_date", "qty", "free_qty", "mrp", "purchase_rate", "discount", "gst", "taxable_value", "tax", "total", "actions"].includes(c.id),
    })),
    headerFields: DEFAULT_PURCHASE_HEADER_FIELDS.map((h) => ({
      ...h,
      visible: ["entry_no", "supplier", "supplier_bill_no", "bill_date", "purchase_type", "due_date", "place_of_supply"].includes(h.id),
    })),
  },
  {
    id: "price_margin",
    name: "Pricing & Trade Margin",
    description: "Focus on MRP, PTR, PTS, Purchase Rate, Selling Rate, and Margin analysis.",
    isBuiltin: true,
    columns: DEFAULT_PURCHASE_COLUMNS.map((c) => ({
      ...c,
      visible: ["idx", "product_name", "batch_no", "expiry_date", "qty", "mrp", "ptr", "pts", "purchase_rate", "selling_rate", "margin", "total", "actions"].includes(c.id),
    })),
    headerFields: DEFAULT_PURCHASE_HEADER_FIELDS.map((h) => ({ ...h, visible: true })),
  },
  {
    id: "fast_wholesale",
    name: "Fast Wholesale (Minimal)",
    description: "Minimalist ultra-fast receiving showing only Product, Batch, Expiry, Qty, Rate, and Net Total.",
    isBuiltin: true,
    columns: DEFAULT_PURCHASE_COLUMNS.map((c) => ({
      ...c,
      visible: ["idx", "product_name", "batch_no", "expiry_date", "qty", "purchase_rate", "gst", "total", "actions"].includes(c.id),
    })),
    headerFields: DEFAULT_PURCHASE_HEADER_FIELDS.map((h) => ({
      ...h,
      visible: ["entry_no", "supplier", "supplier_bill_no", "bill_date", "purchase_type"].includes(h.id),
    })),
  },
];

export const DEFAULT_PAYMENT_MODES: PaymentModeConfig[] = [
  {
    id: "cash",
    name: "Cash",
    enabled: true,
    referenceRequirement: "off",
    referenceLabel: "N/A",
    duplicateCheck: "off",
    extraFields: { notes: true },
  },
  {
    id: "upi",
    name: "UPI",
    enabled: true,
    referenceRequirement: "required",
    referenceLabel: "UPI Transaction ID / UTR",
    referencePlaceholder: "12-digit UTR or txn ID",
    referenceRegex: "^[0-9A-Za-z_-]{6,35}$",
    referenceMinLength: 6,
    referenceMaxLength: 35,
    duplicateCheck: "warn",
    extraFields: { payerVpa: true, notes: true },
  },
  {
    id: "card",
    name: "Card",
    enabled: true,
    referenceRequirement: "required",
    referenceLabel: "Card Approval Code / Auth Code",
    referencePlaceholder: "Approval code or last 4",
    duplicateCheck: "warn",
    extraFields: { cardLastFour: true, cardNetwork: true, notes: true },
  },
  {
    id: "bank_transfer",
    name: "Bank Transfer",
    enabled: true,
    referenceRequirement: "optional",
    referenceLabel: "Bank Reference / UTR",
    referencePlaceholder: "NEFT/RTGS/IMPS ref",
    duplicateCheck: "warn",
    extraFields: { bankName: true, notes: true },
  },
  {
    id: "cheque",
    name: "Cheque",
    enabled: true,
    referenceRequirement: "required",
    referenceLabel: "Cheque Number",
    referencePlaceholder: "6-digit cheque number",
    referenceMinLength: 6,
    referenceMaxLength: 20,
    duplicateCheck: "block",
    extraFields: { bankName: true, chequeDate: true, notes: true },
  },
  {
    id: "wallet",
    name: "Wallet / Store Credit",
    enabled: true,
    referenceRequirement: "optional",
    referenceLabel: "Wallet Ref / Mobile",
    duplicateCheck: "warn",
    extraFields: { notes: true },
  },
  {
    id: "gift_voucher",
    name: "Gift Voucher",
    enabled: true,
    referenceRequirement: "required",
    referenceLabel: "Voucher Code",
    duplicateCheck: "block",
    extraFields: { notes: true },
  },
  {
    id: "credit",
    name: "Credit (Udhari)",
    enabled: true,
    referenceRequirement: "off",
    referenceLabel: "Credit Agreement Ref",
    duplicateCheck: "off",
    extraFields: { notes: true },
  },
];

export const DEFAULT_UPI_SETTINGS: UpiSettingsConfig = {
  enabled: true,
  showInSettlement: true,
  showOnPrintedBills: true,
  qrSubtext: "Scan & Pay with any UPI app",
  accounts: [],
  defaultUpiId: "",
  defaultPayeeName: "",
};

export const DEFAULT_PAYMENT_SETTINGS: PaymentSettingsConfig = {
  modes: [...DEFAULT_PAYMENT_MODES],
  upiVpa: "",
  upiPayeeName: "",
  enableDynamicUpiQr: true,
  enableQuickDenominations: true,
  creditPolicy: "block_on_exceed",
  printShowReferences: false,
  upi: DEFAULT_UPI_SETTINGS,
};

export const DEFAULT_SETTINGS: CompanySettings = {
  store_id: "store_main",
  store_name: "Retail Store",
  display_name: "Retail Store",
  phone: "",
  email: "",
  address: "",
  state_code: "32",
  gstin: "",
  drug_license_numbers: [],
  fssai_no: "",
  currency_symbol: "₹",

  store_type: "pharmacy",
  gst_type: "regular",
  allow_tax_override_per_bill: false,
  allow_offline_billing: true,
  allow_pos_stock_edit: false,
  offline_permissions: {},

  tax_mode: "inclusive",
  purchase_tax_mode: "exclusive",
  default_hsn_code: "30049099",
  credit_period_days: 30,
  default_discount_percent: 0,
  default_payment_mode: "cash",
  round_off_enabled: true,
  default_rate_basis: "sel_rate",

  invoice_prefix: "INV",
  next_invoice_number: 1001,
  sequences: {
    invoicePrefix: "INV",
    nextInvoiceNumber: 1001,
    returnPrefix: "SR",
    nextReturnNumber: 1,
    purchaseReturnPrefix: "PR",
    nextPurchaseReturnNumber: 1,
    purchasePrefix: "PUR",
    nextPurchaseNumber: 201,
    quotationPrefix: "QUO",
    nextQuotationNumber: 101,
    adjustmentPrefix: "ADJ",
    nextAdjustmentNumber: 401,
    transferPrefix: "TRF",
    nextTransferNumber: 501,
  },

  printing: {
    paperSize: "thermal_80mm",
    copies: 1,
    activeTemplate: "thermal_standard",
    footerNote: "Thank you for shopping with us!",
    termsAndConditions: "Goods once sold cannot be returned without original cash memo.",
    jurisdictionNote: "Subject to Local Jurisdiction only.",
    brandByline: "LamSuite Billing",
    printDrugLicenses: true,
    printDoctorDetails: true,
    printPatientDetails: true,
    printUpiQrCode: true,
    printHsnSummary: true,
    printDiscountColumn: true,
    printMrp: true,
    previewMode: "always",
    defaultCopyMarker: "Original for Recipient",
    silentPrinting: true,
    selectedPrinterName: "Default System Thermal Printer",
    dotMatrixEndOfJob: "stop_immediately",
    dotMatrixTearOffFeedLines: 0,
    dotMatrixPageLength: 66,
    dotMatrixCommandSet: "esc_p",
    dotMatrixDefaultPaperWidth: "10in",
    dotMatrixCarriageWidth: 80,
    dotMatrixAutoCenter: true,
  },

  workspace: {
    theme: "light",
    density: "comfortable",
    fontSize: "base",
    notificationsEnabled: true,
    autoUpdateCheck: true,
    wifiStrengthSimulator: 95,
    defaultLandingPage: "dashboard",
    billsDefaultPeriod: "today",
  },

  security: {
    idleTimeoutMinutes: 15,
    maxFailedLogins: 5,
    allowBiometricSignIn: true,
    defaultRole: "cashier",
    offlineGraceHours: 72,
    allowMultiCounterRoles: [],
  },

  inventory: {
    allowSellingOutOfStock: "always",
    warnOnNegativeStock: true,
    requireManagerPinForNegativeStock: false,
    allowExpiredBatchSale: "warn_confirm",
  },

  stock_adjustment_policy: { ...DEFAULT_STOCK_ADJUSTMENT_POLICY },

  purchase_charges: { ...DEFAULT_PURCHASE_CHARGE_POLICY },

  wallet: {
    enabled: true,
    maxCreditLimit: 10000,
    referencePrefix: "WLT",
  },

  smtp: {
    enabled: false,
    host: "smtp.mailgun.org",
    port: 587,
    encryption: "tls",
    fromEmail: "invoices@lamstone.in",
    fromName: "LamStone Billing Desk",
    replyTo: "support@lamstone.in",
  },

  whatsapp: {
    enabled: true,
    provider: "openwa",
    apiUrl: "https://wa-api.alverstone.in",
    apiKey: "",
    sessionId: "default",
    sendPdfInvoice: true,
    autoSendOnBillSave: false,
    customCaption: "",
  },

  payments: { ...DEFAULT_PAYMENT_SETTINGS },

  keyboard: {
    enterAfterQty: "search",
    autoFocusQtyAfterAdd: true,
    selectAllOnFocus: true,
    quickDeleteWithoutConfirm: true,
    scannerSpeedThresholdMs: 45,
    productEntryStyle: "inline_row",
    entryRowPosition: "bottom",
    addLineMode: "immediate",
    keyBindings: {
      focusSearch: "F1",
      checkout: "F12",
      holdBill: "F8",
      recallBill: "F9",
      findBill: "F6",
      newBill: "Ctrl+N",
      clearBill: "Ctrl+Backspace",
      deleteLine: "Delete",
      undoDelete: "Ctrl+Z",
      changeBatch: "Ctrl+B",
      toggleUnitRate: "Ctrl+U",
      editConversion: "Ctrl+E",
      editDiscount: "F2",
      editRate: "F3",
      focusCustomer: "Alt+C",
      focusMobile: "Alt+M",
      focusDoctor: "Alt+D",
      focusPatient: "Alt+P",
      columnsConfig: "Ctrl+Shift+C",
      shortcutsHelp: "?",
    },
  },

  invoice_columns: [...DEFAULT_COLUMNS],
  header_fields: [...DEFAULT_HEADER_FIELDS],
  active_billing_preset: "pharmacy",
  saved_billing_presets: [...BUILTIN_BILLING_PRESETS],

  enable_pts: false,
  enable_ptss: false,
  freight_is_taxable: false,
  batch_required: true,
  salesperson_on_bill: "required",
  purchase_columns: [...DEFAULT_PURCHASE_COLUMNS],
  purchase_header_fields: [...DEFAULT_PURCHASE_HEADER_FIELDS],
  active_purchase_preset: "pharmacy_inward",
  saved_purchase_presets: [...BUILTIN_PURCHASE_PRESETS],
  enabled_menu_items: [
    "dashboard",
    "pos",
    "bills",
    "sales_returns",
    "customer_debit_notes",
    "purchases",
    "purchase_returns",
    "expenses",
    "stock",
    "stock_transfers",
    "reports",
    "masters",
    "import_export",
    "settings",
    "counters",
  ],
};

/** SET-03: the store's settings changed elsewhere since this device read them. */
/** The server never took the delta, so the till's settings stay as they were. */
export class SettingsNotSavedError extends Error {
  constructor() {
    super(
      "These settings need the store server, and it did not answer. Nothing was changed — reconnect and save again."
    );
    this.name = "SettingsNotSavedError";
  }
}

export class SettingsConflictError extends Error {
  constructor(message?: string) {
    super(message || "These settings were changed elsewhere since this screen loaded. Review them and save again.");
    this.name = "SettingsConflictError";
  }
}

/** An owner policy payload decides the roles it names; junk is dropped, not guessed. */
function mergeOfflinePermissions(
  current: Record<string, string[]> | undefined,
  incoming: unknown
): Record<string, string[]> {
  if (!incoming || typeof incoming !== "object" || Array.isArray(incoming)) {
    return current ?? {};
  }
  const out: Record<string, string[]> = {};
  for (const [role, operations] of Object.entries(incoming as Record<string, unknown>)) {
    if (Array.isArray(operations)) {
      out[role] = operations.filter((op): op is string => typeof op === "string");
    }
  }
  return out;
}

export class CompanySettingsService {
  private currentSettings: CompanySettings = { ...DEFAULT_SETTINGS };

  async loadSettings(): Promise<CompanySettings> {
    const record = await sqliteStorage.findById<CompanySettings>("store_settings", "active_config");
    if (record) {
      this.currentSettings = {
        ...DEFAULT_SETTINGS,
        ...record,
        sequences: { ...DEFAULT_SETTINGS.sequences, ...(record.sequences || {}) },
        printing: { ...DEFAULT_SETTINGS.printing, ...(record.printing || {}) },
        workspace: { ...DEFAULT_SETTINGS.workspace, ...(record.workspace || {}) },
        security: { ...DEFAULT_SETTINGS.security, ...(record.security || {}) },
        inventory: { ...DEFAULT_SETTINGS.inventory, ...(record.inventory || {}) },
        stock_adjustment_policy: {
          ...DEFAULT_STOCK_ADJUSTMENT_POLICY,
          ...(record.stock_adjustment_policy || {}),
        },
        purchase_charges: {
          ...DEFAULT_PURCHASE_CHARGE_POLICY,
          ...(record.purchase_charges || {}),
        },
        wallet: { ...DEFAULT_SETTINGS.wallet, ...(record.wallet || {}) },
        smtp: { ...DEFAULT_SETTINGS.smtp, ...(record.smtp || {}) },
        whatsapp: { ...DEFAULT_SETTINGS.whatsapp, ...(record.whatsapp || {}) },
        keyboard: { ...DEFAULT_SETTINGS.keyboard, ...(record.keyboard || {}) },
        payments: {
          ...DEFAULT_SETTINGS.payments,
          ...(record.payments || {}),
          modes: record.payments?.modes?.length ? record.payments.modes : [...DEFAULT_PAYMENT_MODES],
        },
        invoice_columns: record.invoice_columns?.length ? record.invoice_columns : [...DEFAULT_COLUMNS],
        header_fields: record.header_fields?.length ? record.header_fields : [...DEFAULT_HEADER_FIELDS],
        active_billing_preset: record.active_billing_preset || "pharmacy",
        saved_billing_presets: record.saved_billing_presets?.length ? record.saved_billing_presets : [...BUILTIN_BILLING_PRESETS],
        purchase_columns: record.purchase_columns?.length ? record.purchase_columns : [...DEFAULT_PURCHASE_COLUMNS],
        purchase_header_fields: record.purchase_header_fields?.length ? record.purchase_header_fields : [...DEFAULT_PURCHASE_HEADER_FIELDS],
        active_purchase_preset: record.active_purchase_preset || "pharmacy_inward",
        saved_purchase_presets: record.saved_purchase_presets?.length ? record.saved_purchase_presets : [...BUILTIN_PURCHASE_PRESETS],
        enable_pts: record.enable_pts ?? DEFAULT_SETTINGS.enable_pts,
        enable_ptss: record.enable_ptss ?? DEFAULT_SETTINGS.enable_ptss,
        freight_is_taxable: record.freight_is_taxable ?? DEFAULT_SETTINGS.freight_is_taxable,
        batch_required: record.batch_required ?? ((record.store_type || "pharmacy") === "pharmacy"),
        salesperson_on_bill: record.salesperson_on_bill ?? DEFAULT_SETTINGS.salesperson_on_bill,
        enabled_menu_items: record.enabled_menu_items?.length
          ? [...new Set([
              ...record.enabled_menu_items,
              ...(record.enabled_menu_items.includes("import_export") ? [] : ["import_export"]),
              ...(record.enabled_menu_items.includes("expenses") ? [] : ["expenses"]),
            ])]
          : [...DEFAULT_SETTINGS.enabled_menu_items],
      };
    }
    return { ...this.currentSettings };
  }

  /**
   * Resolves the authoritative UPI account for a given counter code or store default.
   */
  getActiveUpi(
    counterCodeOrSettings?: string | CompanySettings,
    explicitCounterCode?: string
  ): {
    vpa: string;
    payeeName: string;
    qrSubtext: string;
    merchantCode?: string;
    showInSettlement?: boolean;
    showOnPrintedBills?: boolean;
    enabled?: boolean;
  } | null {
    let s: CompanySettings;
    let counterCode: string | undefined;

    if (typeof counterCodeOrSettings === "string") {
      counterCode = counterCodeOrSettings;
      s = this.getSettings();
    } else if (counterCodeOrSettings && typeof counterCodeOrSettings === "object") {
      s = counterCodeOrSettings;
      counterCode = explicitCounterCode;
    } else {
      s = this.getSettings();
      counterCode = explicitCounterCode;
    }

    const upiConfig = s.payments?.upi || (s as any).paymentSettings?.upi;
    if (upiConfig && upiConfig.enabled === false) {
      return null;
    }

    if (upiConfig && upiConfig.accounts && upiConfig.accounts.length > 0) {
      if (counterCode) {
        const counterMatch = upiConfig.accounts.find((a: any) =>
          a.counterOverrides && a.counterOverrides.some((c: any) => c.toLowerCase() === counterCode!.toLowerCase())
        );
        if (counterMatch && counterMatch.upiId) {
          return {
            vpa: counterMatch.upiId,
            payeeName: counterMatch.payeeName || s.display_name || s.store_name,
            qrSubtext: counterMatch.qrSubtext || upiConfig.qrSubtext || "Scan with any UPI app to pay",
            merchantCode: counterMatch.merchantCode,
            showInSettlement: upiConfig.showInSettlement !== false,
            showOnPrintedBills: upiConfig.showOnPrintedBills !== false,
            enabled: upiConfig.enabled !== false,
          };
        }
      }

      const defaultAcc = upiConfig.accounts.find((a: any) => a.isDefault) || upiConfig.accounts[0];
      if (defaultAcc && defaultAcc.upiId) {
        return {
          vpa: defaultAcc.upiId,
          payeeName: defaultAcc.payeeName || s.display_name || s.store_name,
          qrSubtext: defaultAcc.qrSubtext || upiConfig.qrSubtext || "Scan with any UPI app to pay",
          merchantCode: defaultAcc.merchantCode,
          showInSettlement: upiConfig.showInSettlement !== false,
          showOnPrintedBills: upiConfig.showOnPrintedBills !== false,
          enabled: upiConfig.enabled !== false,
        };
      }
    }

    const legacyVpa = s.payments?.upiVpa || (s as any).paymentSettings?.upiVpa;
    if (legacyVpa && validateUpiId(legacyVpa)) {
      return {
        vpa: legacyVpa,
        payeeName: s.payments?.upiPayeeName || (s as any).paymentSettings?.upiPayeeName || s.display_name || s.store_name,
        qrSubtext: "Scan with any UPI app to pay",
        showInSettlement: true,
        showOnPrintedBills: true,
        enabled: true,
      };
    }

    return null;
  }

  getStorePrintHeader(): {
    store_name: string;
    display_name?: string;
    store_address?: string;
    store_phone?: string;
    store_email?: string;
    store_gstin?: string;
    store_type?: string;
    gst_type?: string;
    drug_license_numbers?: string[];
    fssai_no?: string;
    upi_vpa?: string;
    footer_text?: string;
    terms_and_conditions?: string;
    jurisdiction_note?: string;
  } {
    const s = this.getSettings();
    const upi = this.getActiveUpi();
    const name = s.display_name || s.store_name || "Store";

    return {
      store_name: name,
      display_name: s.display_name || name,
      store_address: s.address || "",
      store_phone: s.phone || "",
      store_email: s.email || "",
      store_gstin: s.gstin || "",
      store_type: s.store_type || "pharmacy",
      gst_type: s.gst_type || "regular",
      drug_license_numbers: s.drug_license_numbers || [],
      fssai_no: s.fssai_no || "",
      upi_vpa: upi?.vpa || s.payments?.upiVpa || "",
      footer_text: s.printing?.footerNote || "",
      terms_and_conditions: s.printing?.termsAndConditions || "",
      jurisdiction_note: s.printing?.jurisdictionNote || "",
    };
  }

  getSettings(): CompanySettings {
    return { ...this.currentSettings };
  }

  getBillingColumns(): ColumnSetting[] {
    const mergeDefaults = (columns: ColumnSetting[]) => {
      const known = new Set(columns.map((c) => c.id));
      return [...columns, ...DEFAULT_COLUMNS.filter((c) => !known.has(c.id))];
    };

    const local = safeStorage.getItem("lamsuite_counter_columns");
    if (local) {
      try {
        const parsed = JSON.parse(local);
        if (Array.isArray(parsed) && parsed.length > 0) return mergeDefaults(parsed);
      } catch (_) {}
    }
    return this.currentSettings.invoice_columns?.length
      ? mergeDefaults(this.currentSettings.invoice_columns)
      : [...DEFAULT_COLUMNS];
  }

  async setBillingColumns(columns: ColumnSetting[], persistStore = false): Promise<void> {
    safeStorage.setItem("lamsuite_counter_columns", JSON.stringify(columns));
    this.currentSettings.invoice_columns = [...columns];
    if (persistStore) {
      await this.saveStoreSettings({ invoice_columns: columns });
    }
  }

  getHeaderFields(): HeaderFieldSetting[] {
    const local = safeStorage.getItem("lamsuite_counter_header_fields");
    if (local) {
      try {
        const parsed = JSON.parse(local);
        if (Array.isArray(parsed) && parsed.length > 0) return parsed;
      } catch (_) {}
    }
    return this.currentSettings.header_fields?.length
      ? this.currentSettings.header_fields
      : [...DEFAULT_HEADER_FIELDS];
  }

  async setHeaderFields(fields: HeaderFieldSetting[], persistStore = false): Promise<void> {
    safeStorage.setItem("lamsuite_counter_header_fields", JSON.stringify(fields));
    this.currentSettings.header_fields = [...fields];
    if (persistStore) {
      await this.saveStoreSettings({ header_fields: fields });
    }
  }

  getBillingPresets(): BillingScreenPreset[] {
    const storePresets = this.currentSettings.saved_billing_presets || [];
    const map = new Map<string, BillingScreenPreset>();
    BUILTIN_BILLING_PRESETS.forEach((p) => map.set(p.id, p));
    storePresets.forEach((p) => map.set(p.id, p));
    return Array.from(map.values());
  }

  async applyBillingPreset(presetId: string, persistStore = false): Promise<{ columns: ColumnSetting[]; headerFields: HeaderFieldSetting[] }> {
    const presets = this.getBillingPresets();
    const preset = presets.find((p) => p.id === presetId) || BUILTIN_BILLING_PRESETS[0];

    const columns = [...preset.columns];
    const headerFields = [...preset.headerFields];

    await this.setBillingColumns(columns, persistStore);
    await this.setHeaderFields(headerFields, persistStore);
    this.currentSettings.active_billing_preset = preset.id;

    if (persistStore) {
      await this.saveStoreSettings({
        active_billing_preset: preset.id,
        invoice_columns: columns,
        header_fields: headerFields,
      });
    }

    return { columns, headerFields };
  }

  async saveCustomBillingPreset(
    name: string,
    description: string,
    columns: ColumnSetting[],
    headerFields: HeaderFieldSetting[]
  ): Promise<BillingScreenPreset> {
    const newPreset: BillingScreenPreset = {
      id: `preset_custom_${Date.now()}`,
      name,
      description,
      isBuiltin: false,
      columns,
      headerFields,
    };

    const currentPresets = this.getBillingPresets().filter((p) => !p.isBuiltin);
    currentPresets.push(newPreset);

    await this.saveStoreSettings({
      saved_billing_presets: [...BUILTIN_BILLING_PRESETS, ...currentPresets],
      active_billing_preset: newPreset.id,
    });

    return newPreset;
  }

  async deleteCustomBillingPreset(presetId: string): Promise<boolean> {
    const target = this.getBillingPresets().find((p) => p.id === presetId);
    if (!target || target.isBuiltin) return false;

    const remaining = (this.currentSettings.saved_billing_presets || []).filter((p) => p.id !== presetId);
    await this.saveStoreSettings({
      saved_billing_presets: remaining,
      active_billing_preset: "pharmacy",
    });
    return true;
  }

  getPurchaseColumns(): ColumnSetting[] {
    const mergeDefaults = (columns: ColumnSetting[]) => {
      const known = new Set(columns.map((c) => c.id));
      return [...columns, ...DEFAULT_PURCHASE_COLUMNS.filter((c) => !known.has(c.id))];
    };

    const local = safeStorage.getItem("lamsuite_purchase_columns");
    if (local) {
      try {
        const parsed = JSON.parse(local);
        if (Array.isArray(parsed) && parsed.length > 0) return mergeDefaults(parsed);
      } catch (_) {}
    }
    return this.currentSettings.purchase_columns?.length
      ? mergeDefaults(this.currentSettings.purchase_columns)
      : [...DEFAULT_PURCHASE_COLUMNS];
  }

  async setPurchaseColumns(columns: ColumnSetting[], persistStore = false): Promise<void> {
    safeStorage.setItem("lamsuite_purchase_columns", JSON.stringify(columns));
    this.currentSettings.purchase_columns = [...columns];
    if (persistStore) {
      await this.saveStoreSettings({ purchase_columns: columns });
    }
  }

  getPurchaseHeaderFields(): HeaderFieldSetting[] {
    const local = safeStorage.getItem("lamsuite_purchase_header_fields");
    if (local) {
      try {
        const parsed = JSON.parse(local);
        if (Array.isArray(parsed) && parsed.length > 0) return parsed;
      } catch (_) {}
    }
    return this.currentSettings.purchase_header_fields?.length
      ? this.currentSettings.purchase_header_fields
      : [...DEFAULT_PURCHASE_HEADER_FIELDS];
  }

  async setPurchaseHeaderFields(fields: HeaderFieldSetting[], persistStore = false): Promise<void> {
    safeStorage.setItem("lamsuite_purchase_header_fields", JSON.stringify(fields));
    this.currentSettings.purchase_header_fields = [...fields];
    if (persistStore) {
      await this.saveStoreSettings({ purchase_header_fields: fields });
    }
  }

  getPurchasePresets(): BillingScreenPreset[] {
    const storePresets = this.currentSettings.saved_purchase_presets || [];
    const map = new Map<string, BillingScreenPreset>();
    BUILTIN_PURCHASE_PRESETS.forEach((p) => map.set(p.id, p));
    storePresets.forEach((p) => map.set(p.id, p));
    return Array.from(map.values());
  }

  async applyPurchasePreset(presetId: string, persistStore = false): Promise<{ columns: ColumnSetting[]; headerFields: HeaderFieldSetting[] }> {
    const presets = this.getPurchasePresets();
    const preset = presets.find((p) => p.id === presetId) || BUILTIN_PURCHASE_PRESETS[0];

    const columns = [...preset.columns];
    const headerFields = [...preset.headerFields];

    await this.setPurchaseColumns(columns, persistStore);
    await this.setPurchaseHeaderFields(headerFields, persistStore);
    this.currentSettings.active_purchase_preset = preset.id;

    if (persistStore) {
      await this.saveStoreSettings({
        active_purchase_preset: preset.id,
        purchase_columns: columns,
        purchase_header_fields: headerFields,
      });
    }

    return { columns, headerFields };
  }

  async saveCustomPurchasePreset(
    name: string,
    description: string,
    columns: ColumnSetting[],
    headerFields: HeaderFieldSetting[]
  ): Promise<BillingScreenPreset> {
    const newPreset: BillingScreenPreset = {
      id: `preset_pur_custom_${Date.now()}`,
      name,
      description,
      isBuiltin: false,
      columns,
      headerFields,
    };

    const currentPresets = this.getPurchasePresets().filter((p) => !p.isBuiltin);
    currentPresets.push(newPreset);

    await this.saveStoreSettings({
      saved_purchase_presets: [...BUILTIN_PURCHASE_PRESETS, ...currentPresets],
      active_purchase_preset: newPreset.id,
    });

    return newPreset;
  }

  async deleteCustomPurchasePreset(presetId: string): Promise<boolean> {
    const target = this.getPurchasePresets().find((p) => p.id === presetId);
    if (!target || target.isBuiltin) return false;

    const remaining = (this.currentSettings.saved_purchase_presets || []).filter((p) => p.id !== presetId);
    await this.saveStoreSettings({
      saved_purchase_presets: remaining,
      active_purchase_preset: "pharmacy_inward",
    });
    return true;
  }

  async resetBillingLayoutToDefault(): Promise<{ columns: ColumnSetting[]; headerFields: HeaderFieldSetting[] }> {
    safeStorage.removeItem("lamsuite_counter_columns");
    safeStorage.removeItem("lamsuite_counter_header_fields");
    return await this.applyBillingPreset("pharmacy", true);
  }

  /**
   * SET-03: saves on this device only. Routine work (document numbers, local
   * layout mirrors, test setup) uses this, and it never reaches the store's
   * settings on the server.
   */
  async saveLocalSettings(updates: Partial<CompanySettings>): Promise<CompanySettings> {
    return this.applyLocally(updates);
  }

  /**
   * SET-03: an explicit store save (the Settings screen, "save as store
   * default", a saved layout preset). Only the keys whose value actually
   * changed are sent, together with the settings_version this device read, so
   * a stale till cannot overwrite what another device or the panel saved.
   *
   * - 409: the server's settings are reloaded here and SettingsConflictError
   *   is thrown so the screen can tell the user to review and save again.
   * - Other 4xx (permission, validation): thrown as an Error, nothing queued.
   * - Unreachable / 5xx: the same delta is queued for the background sync.
   */
  async saveStoreSettings(updates: Partial<CompanySettings>): Promise<CompanySettings> {
    const delta = this.changedKeys(updates);

    // ONL-001: the server holds the store's settings, so it takes the change
    // first and this machine's mirror follows. A save it refused is not applied.
    if (Object.keys(delta).length > 0) {
      await this.pushStoreDelta(delta);
    }

    await this.applyLocally(updates);

    return { ...this.currentSettings };
  }

  /** The subset of `updates` that differs from what this device holds now. */
  private changedKeys(updates: Partial<CompanySettings>): Record<string, unknown> {
    const current = this.currentSettings as unknown as Record<string, unknown>;
    const delta: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(updates)) {
      if (key === "store_id" || key === "settings_version" || value === undefined) continue;
      if (JSON.stringify(value) !== JSON.stringify(current[key])) {
        delta[key] = value;
      }
    }
    return delta;
  }

  private async applyLocally(updates: Partial<CompanySettings>): Promise<CompanySettings> {
    updates = { ...updates };
    // Keep legacy top-level shortcuts in sync with sequences
    if (updates.invoice_prefix) {
      if (!updates.sequences) updates.sequences = { ...this.currentSettings.sequences };
      updates.sequences.invoicePrefix = updates.invoice_prefix;
    }
    if (updates.next_invoice_number) {
      if (!updates.sequences) updates.sequences = { ...this.currentSettings.sequences };
      updates.sequences.nextInvoiceNumber = updates.next_invoice_number;
    }

    this.currentSettings = {
      ...this.currentSettings,
      ...updates,
      sequences: { ...this.currentSettings.sequences, ...(updates.sequences || {}) },
      printing: { ...this.currentSettings.printing, ...(updates.printing || {}) },
      workspace: { ...this.currentSettings.workspace, ...(updates.workspace || {}) },
      security: { ...this.currentSettings.security, ...(updates.security || {}) },
      wallet: { ...this.currentSettings.wallet, ...(updates.wallet || {}) },
      smtp: { ...this.currentSettings.smtp, ...(updates.smtp || {}) },
      whatsapp: { ...this.currentSettings.whatsapp, ...(updates.whatsapp || {}) },
      payments: { ...this.currentSettings.payments, ...(updates.payments || {}) },
    };

    if (updates.payments?.upi || updates.payments?.upiVpa) {
      try {
        const auditId = `audit_upi_${Date.now()}_${Math.random().toString(16).slice(2, 6)}`;
        await sqliteStorage.insertRecord("security_audit_logs", auditId, {
          id: auditId,
          event_type: "UPI_SETTINGS_UPDATED",
          timestamp: Date.now(),
          details: JSON.stringify({
            accounts: this.currentSettings.payments?.upi?.accounts?.map((a) => ({
              upiId: a.upiId,
              payeeName: a.payeeName,
              isDefault: a.isDefault,
              counterOverrides: a.counterOverrides,
            })),
            defaultVpa: this.currentSettings.payments?.upi?.defaultUpiId || this.currentSettings.payments?.upiVpa,
            enabled: this.currentSettings.payments?.upi?.enabled,
          }),
        });
      } catch (err) {
        console.warn("Failed to record UPI update in audit log:", err);
      }
    }

    if (this.currentSettings.sequences) {
      this.currentSettings.invoice_prefix = this.currentSettings.sequences.invoicePrefix;
      this.currentSettings.next_invoice_number = this.currentSettings.sequences.nextInvoiceNumber;
    }

    await this.persistLocal();

    return { ...this.currentSettings };
  }

  private async persistLocal(): Promise<void> {
    await sqliteStorage.insertRecord(
      "store_settings",
      "active_config",
      this.currentSettings as unknown as Record<string, unknown>
    );
  }

  /**
   * Sends one store-settings delta (SET-03). The server's answer is the only
   * outcome that saves: a conflict reloads its settings and a missing answer is
   * refused, because a delta parked on this till has no queue left to carry it.
   */
  private async pushStoreDelta(delta: Record<string, unknown>): Promise<void> {
    const storeId = String(this.currentSettings.store_id || "1");
    const baseUrl = getResolvedApiBaseUrl();
    const body: Record<string, unknown> = { ...delta, store_id: storeId };
    if (this.currentSettings.settings_version !== undefined && this.currentSettings.settings_version !== null) {
      body.settings_version = this.currentSettings.settings_version;
    }

    let res: Response | null = null;
    try {
      // B8b: the counter saves its store's settings. Dynamic import because the
      // device service already reads settings back from this module.
      const { storeDeviceService } = await import("../auth/storeDeviceService");
      const controller = new AbortController();
      const timeoutId = setTimeout(() => controller.abort(), 1000);
      res = await fetch(`${baseUrl}/api/settings`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Accept: "application/json",
          "X-Store-Id": storeId,
          "Store-Id": storeId,
          ...(await storeDeviceService.getDeviceAuthHeaders()),
        },
        body: JSON.stringify(body),
        signal: controller.signal,
      });
      clearTimeout(timeoutId);
    } catch (_) {
      res = null; // The tail of this method refuses a delta the server never saw.
    }

    if (res && res.ok) {
      const json = await res.json().catch(() => null);
      const nextVersion = json?.settings?.settings_version;
      if (nextVersion !== undefined && nextVersion !== null) {
        this.currentSettings.settings_version = Number(nextVersion);
        await this.persistLocal();
      }
      return;
    }

    if (res && res.status === 409) {
      const json = await res.json().catch(() => null);
      if (json?.settings) {
        await this.updateLocalFromRemote(json.settings);
      } else {
        await this.fetchRemoteSettings(storeId).catch(() => undefined);
      }
      throw new SettingsConflictError(json?.message);
    }

    if (res && res.status >= 400 && res.status < 500) {
      const json = await res.json().catch(() => null);
      throw new Error(json?.message || `Store settings were not saved (HTTP ${res.status}).`);
    }

    throw new SettingsNotSavedError();
  }

  /**
   * Fetches the latest authoritative store settings from the central database
   * and saves them to local SQLite DB so all devices on this store share the exact settings.
   */
  async fetchRemoteSettings(storeId?: string): Promise<CompanySettings> {
    const activeStore = String(storeId || this.currentSettings.store_id || "1");
    const baseUrl = getResolvedApiBaseUrl();

    try {
      const { storeDeviceService } = await import("../auth/storeDeviceService");
      const res = await fetch(`${baseUrl}/api/settings?store_id=${activeStore}`, {
        headers: {
          Accept: "application/json",
          "X-Store-Id": activeStore,
          "Store-Id": activeStore,
          ...(await storeDeviceService.getDeviceAuthHeaders()),
        },
      });

      if (res.ok) {
        const remoteData = await res.json();
        return await this.updateLocalFromRemote(remoteData);
      }
    } catch (_) {
      // Server unreachable or offline: fallback to local database
    }

    return this.getSettings();
  }

  async syncSettingsWithServer(storeId?: string): Promise<CompanySettings> {
    return await this.fetchRemoteSettings(storeId);
  }

  /**
   * Ingests remote settings payload received from database (via staff login, delta sync, or /api/settings),
   * merges with local defaults, and updates SQLite store_settings table.
   */
  async updateLocalFromRemote(remotePayload: any): Promise<CompanySettings> {
    if (!remotePayload || typeof remotePayload !== "object") {
      return { ...this.currentSettings };
    }

    const payload = remotePayload.settings || remotePayload;

    // Handle nested or flat billing configurations
    const billing = payload.billing || {};
    const taxMode = payload.tax_mode || billing.tax_mode || this.currentSettings.tax_mode;
    const purchaseTaxMode = payload.purchase_tax_mode || billing.purchase_tax_mode || this.currentSettings.purchase_tax_mode;
    const remoteChargePolicy = payload.purchase_charges || billing.purchase_charges || {};
    const purchaseCharges: PurchaseChargePolicyConfig = {
      ...DEFAULT_PURCHASE_CHARGE_POLICY,
      ...(this.currentSettings.purchase_charges || {}),
      ...(remoteChargePolicy.reverse_on_return === "sunk" || remoteChargePolicy.reverse_on_return === "proportional"
        ? { reverse_on_return: remoteChargePolicy.reverse_on_return }
        : {}),
      // A settings form that has never shown the switch sends nothing; a legacy payload can
      // carry it as "1"/"true", so only those spellings turn the payable inclusion on.
      ...(remoteChargePolicy.separately_paid_in_payable === undefined
        ? {}
        : {
            separately_paid_in_payable:
              remoteChargePolicy.separately_paid_in_payable === true ||
              remoteChargePolicy.separately_paid_in_payable === 1 ||
              remoteChargePolicy.separately_paid_in_payable === "1" ||
              remoteChargePolicy.separately_paid_in_payable === "true",
          }),
    };
    const gstType = payload.gst_type || billing.gst_type || this.currentSettings.gst_type;
    const allowTaxOverride = payload.allow_tax_override_per_bill !== undefined
      ? Boolean(payload.allow_tax_override_per_bill)
      : (billing.allow_tax_override_per_bill !== undefined ? Boolean(billing.allow_tax_override_per_bill) : this.currentSettings.allow_tax_override_per_bill);
    const defaultHsn = payload.default_hsn_code || billing.default_hsn_code || this.currentSettings.default_hsn_code;
    const creditPeriodDays = payload.credit_period_days !== undefined
      ? Number(payload.credit_period_days)
      : (billing.credit_period_days !== undefined ? Number(billing.credit_period_days) : this.currentSettings.credit_period_days);
    const defaultDiscount = payload.default_discount_percent !== undefined
      ? Number(payload.default_discount_percent)
      : (billing.default_discount_percent !== undefined ? Number(billing.default_discount_percent) : this.currentSettings.default_discount_percent);
    const defaultPaymentMode = payload.default_payment_mode || billing.default_payment_mode || this.currentSettings.default_payment_mode;
    const roundOffEnabled = payload.round_off_enabled !== undefined
      ? Boolean(payload.round_off_enabled)
      : (billing.round_off_enabled !== undefined ? Boolean(billing.round_off_enabled) : this.currentSettings.round_off_enabled);
    const defaultRateBasis = payload.default_rate_basis || billing.default_rate_basis || this.currentSettings.default_rate_basis;

    // Sequences (monotonically non-decreasing to prevent duplicate document numbers)
    const sequences = payload.sequences || {};
    const invoicePrefix = sequences.invoicePrefix || sequences.invoice_prefix || payload.invoice_prefix || this.currentSettings.invoice_prefix;
    const remoteNextInv = Number(sequences.nextInvoiceNumber || sequences.next_invoice_number || payload.next_invoice_number || 0);
    const localNextInv = Number(this.currentSettings.sequences?.nextInvoiceNumber || this.currentSettings.next_invoice_number || 1001);
    const resolvedNextInvoiceNumber = Math.max(localNextInv, remoteNextInv);

    const mergedSequences = {
      ...this.currentSettings.sequences,
      ...sequences,
      invoicePrefix,
      nextInvoiceNumber: resolvedNextInvoiceNumber,
      returnPrefix: sequences.returnPrefix || sequences.return_prefix || this.currentSettings.sequences?.returnPrefix || "SR",
      nextReturnNumber: Math.max(
        Number(this.currentSettings.sequences?.nextReturnNumber || 1),
        Number(sequences.nextReturnNumber || sequences.next_return_number || 0)
      ),
      purchasePrefix: sequences.purchasePrefix || sequences.purchase_prefix || this.currentSettings.sequences?.purchasePrefix || "PUR",
      nextPurchaseNumber: Math.max(
        Number(this.currentSettings.sequences?.nextPurchaseNumber || 201),
        Number(sequences.nextPurchaseNumber || sequences.next_purchase_number || 0)
      ),
      quotationPrefix: sequences.quotationPrefix || sequences.quotation_prefix || this.currentSettings.sequences?.quotationPrefix || "QUO",
      nextQuotationNumber: Math.max(
        Number(this.currentSettings.sequences?.nextQuotationNumber || 101),
        Number(sequences.nextQuotationNumber || sequences.next_quotation_number || 0)
      ),
      adjustmentPrefix: sequences.adjustmentPrefix || sequences.adjustment_prefix || this.currentSettings.sequences?.adjustmentPrefix || "ADJ",
      nextAdjustmentNumber: Math.max(
        Number(this.currentSettings.sequences?.nextAdjustmentNumber || 401),
        Number(sequences.nextAdjustmentNumber || sequences.next_adjustment_number || 0)
      ),
      transferPrefix: sequences.transferPrefix || sequences.transfer_prefix || this.currentSettings.sequences?.transferPrefix || "TRF",
      nextTransferNumber: Math.max(
        Number(this.currentSettings.sequences?.nextTransferNumber || 501),
        Number(sequences.nextTransferNumber || sequences.next_transfer_number || 0)
      ),
      // A panel rule wins for the series it configures; a series it never mentions keeps the rule
      // this till saved, because `sequences` is written back whole.
      numbering: mergeNumberingRules(
        this.currentSettings.sequences?.numbering,
        sequences.numbering || sequences.numbering_rules
      ),
    };

    this.currentSettings = {
      ...this.currentSettings,
      store_id: String(payload.store_id || this.currentSettings.store_id),
      settings_version:
        payload.settings_version !== undefined && payload.settings_version !== null
          ? Number(payload.settings_version)
          : this.currentSettings.settings_version,
      store_name: payload.store_name || payload.name || this.currentSettings.store_name,
      display_name: payload.display_name || this.currentSettings.display_name,
      phone: payload.phone !== undefined ? payload.phone : this.currentSettings.phone,
      email: payload.email !== undefined ? payload.email : this.currentSettings.email,
      address: payload.address !== undefined ? payload.address : this.currentSettings.address,
      state_code: payload.state_code || this.currentSettings.state_code,
      gstin: payload.gstin !== undefined ? payload.gstin : this.currentSettings.gstin,
      drug_license_numbers: Array.isArray(payload.drug_license_numbers) ? payload.drug_license_numbers : this.currentSettings.drug_license_numbers,
      fssai_no: payload.fssai_no !== undefined ? payload.fssai_no : this.currentSettings.fssai_no,
      currency_symbol: payload.currency_symbol || this.currentSettings.currency_symbol,

      store_type: payload.store_type || this.currentSettings.store_type,
      enforce_mrp_capping:
        typeof billing.enforce_mrp_capping === "boolean"
          ? billing.enforce_mrp_capping
          : typeof payload.feature_flags?.enforce_mrp_capping === "boolean"
          ? payload.feature_flags.enforce_mrp_capping
          : this.currentSettings.enforce_mrp_capping,
      // MIG-02: Menu & Feature Control keeps its switches on the store row, so the
      // till learns the migration switch with the rest of its configuration.
      allow_data_migration:
        typeof payload.feature_flags?.allow_data_migration === "boolean"
          ? payload.feature_flags.allow_data_migration
          : this.currentSettings.allow_data_migration,
      // SYNC-111 / T6.5: the owner's offline policy rides the same document, so a
      // till learns it without a restart or a reinstall.
      allow_offline_billing:
        typeof payload.feature_flags?.allow_offline_billing === "boolean"
          ? payload.feature_flags.allow_offline_billing
          : typeof payload.allow_offline_billing === "boolean"
          ? payload.allow_offline_billing
          : this.currentSettings.allow_offline_billing,
      // Unset means off, so a till that never received the flag behaves like a store
      // where the owner has not switched it on.
      allow_pos_stock_edit:
        typeof payload.feature_flags?.allow_pos_stock_edit === "boolean"
          ? payload.feature_flags.allow_pos_stock_edit
          : typeof payload.allow_pos_stock_edit === "boolean"
          ? payload.allow_pos_stock_edit
          : this.currentSettings.allow_pos_stock_edit,
      offline_permissions: mergeOfflinePermissions(
        this.currentSettings.offline_permissions,
        payload.offline_permissions ?? payload.offline_policy?.permissions
      ),
      gst_type: gstType,
      allow_tax_override_per_bill: allowTaxOverride,
      tax_mode: taxMode,
      purchase_tax_mode: purchaseTaxMode,
      purchase_charges: purchaseCharges,
      default_hsn_code: defaultHsn,
      credit_period_days: creditPeriodDays,
      default_discount_percent: defaultDiscount,
      default_payment_mode: defaultPaymentMode,
      round_off_enabled: roundOffEnabled,
      default_rate_basis: defaultRateBasis,

      sequences: mergedSequences,
      invoice_prefix: invoicePrefix,
      next_invoice_number: resolvedNextInvoiceNumber,

      printing: { ...this.currentSettings.printing, ...(payload.printing || {}) },
      workspace: { ...this.currentSettings.workspace, ...(payload.workspace || {}) },
      security: { ...this.currentSettings.security, ...(payload.security || {}) },
      inventory: { ...this.currentSettings.inventory, ...(payload.inventory || {}) },
      wallet: { ...this.currentSettings.wallet, ...(payload.wallet || {}) },
      smtp: { ...this.currentSettings.smtp, ...(payload.smtp || {}) },
      whatsapp: { ...this.currentSettings.whatsapp, ...(payload.whatsapp || {}) },
      keyboard: { ...this.currentSettings.keyboard, ...(payload.keyboard || {}) },
      payments: {
        ...this.currentSettings.payments,
        ...(payload.payments || {}),
        modes: payload.payments?.modes?.length ? payload.payments.modes : this.currentSettings.payments.modes,
      },

      invoice_columns: Array.isArray(payload.invoice_columns) && payload.invoice_columns.length > 0
        ? payload.invoice_columns
        : this.currentSettings.invoice_columns,
      header_fields: Array.isArray(payload.header_fields) && payload.header_fields.length > 0
        ? payload.header_fields
        : this.currentSettings.header_fields,
      active_billing_preset: payload.active_billing_preset || this.currentSettings.active_billing_preset,
      saved_billing_presets: Array.isArray(payload.saved_billing_presets) && payload.saved_billing_presets.length > 0
        ? payload.saved_billing_presets
        : this.currentSettings.saved_billing_presets,

      purchase_columns: Array.isArray(payload.purchase_columns) && payload.purchase_columns.length > 0
        ? payload.purchase_columns
        : this.currentSettings.purchase_columns,
      purchase_header_fields: Array.isArray(payload.purchase_header_fields) && payload.purchase_header_fields.length > 0
        ? payload.purchase_header_fields
        : this.currentSettings.purchase_header_fields,
      active_purchase_preset: payload.active_purchase_preset || this.currentSettings.active_purchase_preset,
      saved_purchase_presets: Array.isArray(payload.saved_purchase_presets) && payload.saved_purchase_presets.length > 0
        ? payload.saved_purchase_presets
        : this.currentSettings.saved_purchase_presets,

      enable_pts: payload.enable_pts !== undefined ? Boolean(payload.enable_pts) : this.currentSettings.enable_pts,
      enable_ptss: payload.enable_ptss !== undefined ? Boolean(payload.enable_ptss) : this.currentSettings.enable_ptss,
      freight_is_taxable: payload.freight_is_taxable !== undefined ? Boolean(payload.freight_is_taxable) : this.currentSettings.freight_is_taxable,
      batch_required: payload.batch_required !== undefined ? Boolean(payload.batch_required) : this.currentSettings.batch_required,
      salesperson_on_bill: payload.salesperson_on_bill !== undefined ? payload.salesperson_on_bill : this.currentSettings.salesperson_on_bill,
      enabled_menu_items: Array.isArray(payload.enabled_menu_items) && payload.enabled_menu_items.length > 0
        ? payload.enabled_menu_items
        : this.currentSettings.enabled_menu_items,
      is_active: payload.is_active !== undefined ? Boolean(payload.is_active) : this.currentSettings.is_active,
    };

    await sqliteStorage.insertRecord(
      "store_settings",
      "active_config",
      this.currentSettings as unknown as Record<string, unknown>
    );

    return { ...this.currentSettings };
  }

  /** The prefix, upcoming serial and rendering rule of one store series. */
  getNumbering(series: DocumentSeries): { prefix: string; next: number; rule: NumberingRule } {
    return readSeries(this.currentSettings.sequences, series);
  }

  previewNextInvoiceNumber(): string {
    // CNT-014: a counter bills from its own series, so two counters of one
    // store never print the same invoice number.
    const counterNumber = counterSequenceService.previewForActive("invoice");
    if (counterNumber) return counterNumber;

    const { prefix, next, rule } = readSeries(this.currentSettings.sequences, "invoice");
    return formatDocumentNumber({ ...rule, prefix }, next);
  }

  async generateNextInvoiceNumber(): Promise<string> {
    const counterNumber = await counterSequenceService.numberFromActiveCounter("invoice", true);
    if (counterNumber) return counterNumber;

    await this.loadSettings();
    const seq = { ...this.currentSettings.sequences };
    const { prefix, next, rule } = readSeries(seq, "invoice");
    const invoiceNumber = formatDocumentNumber({ ...rule, prefix }, next);

    // Increment and persist next number
    seq.invoicePrefix = prefix;
    seq.nextInvoiceNumber = next + 1;
    await this.saveLocalSettings(
      {
        invoice_prefix: prefix,
        next_invoice_number: next + 1,
        sequences: seq,
      });
    return invoiceNumber;
  }

  async syncNextInvoiceSequence(assignedInvoiceNumber: string): Promise<void> {
    if (!assignedInvoiceNumber) return;
    await counterSequenceService.stepOverForActiveCounter(assignedInvoiceNumber);
    await this.loadSettings();
    const seq = { ...this.currentSettings.sequences };
    const { next, rule } = readSeries(seq, "invoice");
    const currentNext = seq.nextInvoiceNumber ?? this.currentSettings.next_invoice_number ?? 1001;
    const issued = parseSerialNumber(assignedInvoiceNumber, rule.suffix);
    if (issued !== null && issued >= (Number(currentNext) || next)) {
      seq.nextInvoiceNumber = issued + 1;
      await this.saveLocalSettings(
        {
          next_invoice_number: issued + 1,
          sequences: seq,
        });
    }
  }

  private seriesForType(
    type: "return" | "purchase" | "quotation" | "adjustment" | "transfer"
  ): DocumentSeries {
    return type === "return" ? "sales_return" : type;
  }

  previewNextDocumentNumber(type: "return" | "purchase" | "quotation" | "adjustment" | "transfer"): string {
    const counterNumber = counterSequenceService.previewForActive(type);
    if (counterNumber) return counterNumber;

    const { prefix, next, rule } = readSeries(
      this.currentSettings.sequences,
      this.seriesForType(type)
    );
    return formatDocumentNumber({ ...rule, prefix }, next);
  }

  async generateNextDocumentNumber(type: "return" | "purchase" | "quotation" | "adjustment" | "transfer"): Promise<string> {
    const counterNumber = await counterSequenceService.numberFromActiveCounter(type, true);
    if (counterNumber) return counterNumber;

    await this.loadSettings();
    const seq = { ...this.currentSettings.sequences } as DocumentSequenceConfig & Record<string, any>;
    const series = this.seriesForType(type);
    const { prefix, next, rule } = readSeries(seq, series);

    seq[NUMBERING_SERIES[series].nextKey] = next + 1;
    await this.saveLocalSettings({ sequences: seq as DocumentSequenceConfig });
    return formatDocumentNumber({ ...rule, prefix }, next);
  }

  async syncNextDocumentSequence(
    type: "return" | "purchase" | "quotation" | "adjustment" | "transfer",
    assignedNumber: string
  ): Promise<void> {
    if (!assignedNumber) return;
    await counterSequenceService.stepOverForActiveCounter(assignedNumber);
    await this.loadSettings();
    const seq = { ...this.currentSettings.sequences } as DocumentSequenceConfig & Record<string, any>;
    const series = this.seriesForType(type);
    const { next, rule } = readSeries(seq, series);
    const issued = parseSerialNumber(assignedNumber, rule.suffix);
    if (issued === null || issued < next) return;

    seq[NUMBERING_SERIES[series].nextKey] = issued + 1;
    await this.saveLocalSettings({ sequences: seq });
  }

  isMenuEnabled(menuKey: string): boolean {
    return this.currentSettings.enabled_menu_items.includes(menuKey);
  }

  /**
   * MIG-02: whether this branch may run the migration wizard. Only an explicit "off"
   * closes it — a till that has never received the flag behaves as it did before the
   * switch existed. The server enforces the same rule on every write step; this only
   * decides what the till offers.
   */
  isMigrationAllowed(): boolean {
    return this.currentSettings.allow_data_migration !== false;
  }

  /**
   * Whether the Alt+E product editor may rewrite batch stock. Only an explicit "on"
   * opens it — see the field comment for why the default is the closed side.
   */
  isPosStockEditAllowed(): boolean {
    return this.currentSettings.allow_pos_stock_edit === true;
  }

  setEnabledMenuItems(menuKeys: string[]): void {
    this.currentSettings.enabled_menu_items = [...menuKeys];
  }

  async resetLocalData(
    scope: "transactions_only" | "full_factory_reset",
    force = false
  ): Promise<{
    success: boolean;
    clearedTables: string[];
  }> {
    if (!force) {
      const { countUnsyncedOfflineRecords } = await import("../sync/unsyncedGuard");
      const unsyncedCount = await countUnsyncedOfflineRecords();
      if (unsyncedCount > 0) {
        throw new Error(
          `Cannot clear local data: ${unsyncedCount} offline transaction(s) have not synced with the server yet.`
        );
      }
    }

    const cleared: string[] = [];

    const transactionTables = [
      "invoices",
      "invoice_items",
      "stock_transactions",
      "sync_queue",
    ];

    const masterTables = [
      "products",
      "product_batches",
      "customers",
      "suppliers",
      "doctors",
      "patients",
      "store_settings",
    ];

    const tablesToClear = scope === "transactions_only" ? transactionTables : [...transactionTables, ...masterTables];

    for (const table of tablesToClear) {
      await sqliteStorage.executeSql(`DELETE FROM ${table}`);
      cleared.push(table);
    }

    if (scope === "full_factory_reset") {
      this.currentSettings = { ...DEFAULT_SETTINGS };
      await sqliteStorage.insertRecord(
        "store_settings",
        "active_config",
        this.currentSettings as unknown as Record<string, unknown>
      );
    }

    return { success: true, clearedTables: cleared };
  }
}

export const companySettingsService = new CompanySettingsService();
