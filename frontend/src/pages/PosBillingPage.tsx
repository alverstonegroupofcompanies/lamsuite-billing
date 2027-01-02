import React, { useState, useEffect, useRef, useMemo } from "react";
import { storeToday } from "../lib/dateTimeUtils";
import { createPortal } from "react-dom";
import { useNavigate, useSearchParams } from "react-router-dom";
import {
  Barcode,
  Search,
  Trash2,
  PauseCircle,
  PlayCircle,
  Printer,
  Plus,
  Minus,
  CheckCircle,
  Clock,
  AlertCircle,
  AlertTriangle,
  X,
  UserCheck,
  MessageCircle,
  Mail,
  Download,
  FileText,
  Sliders,
  History,
  Check,
  FolderOpen,
  ExternalLink,
  Save,
  ChevronDown,
  ChevronUp,
  QrCode,
  RefreshCw,
  Receipt,
  BadgeIndianRupee,
  ClipboardList,
  Gift,
} from "lucide-react";
import { posCartService, lineGst, type PosCartLine } from "../lib/billing/posCartService";
import { posDraftService } from "../lib/billing/posDraftService";
import { priceListService } from "../lib/billing/priceListService";
import { salesOrderService, type SalesOrderDetail } from "../lib/sales/salesOrderService";
import { loyaltyService, type LoyaltyProgramInfo } from "../lib/loyalty/loyaltyService";
import { combineBillDiscount, computePointsDiscount, netBaseAmount } from "../lib/loyalty/promotionMath";
import {
  productsStore,
  resolveBatchUnitsPerPack,
  isBatchExpired,
  isBatchSelectable,
  type ProductItem,
  type ProductBatch,
} from "../lib/masters/productsStore";
import { parseExpiryInput } from "../lib/purchases/purchaseEntryUtils";
import { billingTenderService, type PaymentTenderLine, cashSuggestions } from "../lib/billing/billingTenderService";
import {
  printingEngine,
  generateWhatsAppShareUrl,
  generateEmailShareUrl,
  generateQrCodeSvg,
  type InvoicePrintData,
  printedRate,
} from "../lib/printing/printingEngine";
import { whatsappService } from "../lib/integrations/whatsappService";
import { isTauri } from "../lib/ipc/ipcBridge";
import { isClinicalSupported } from "../lib/settings/storeTypePresets";
import { shortcutDispatcher, type ShortcutHandler } from "../lib/keyboard/shortcutDispatcher";
import { shortcutLabel, type ShortcutAction } from "../lib/keyboard/centralKeyMap";
import { ModalLayer } from "../lib/modal/CentralModalManager";
import { Button } from "../components/ui/Button";
import { Kbd } from "../components/ui/Kbd";
import { MenuButton } from "../components/ui/MenuButton";
import { formatINR } from "../components/ui/format";
import { WhatsAppDispatchDialog } from "../components/WhatsAppDispatchDialog";
import { counterSessionService } from "../lib/auth/counterSessionService";
import { companySettingsService, DEFAULT_COLUMNS, DEFAULT_PAYMENT_MODES, type ColumnSetting, type HeaderFieldSetting, type PaymentModeConfig } from "../lib/settings/companySettingsService";
import { enabledTenderModes, resolveTenderMode } from "../lib/billing/tenderModeKeys";
import { BAR_TENDER_MODES, PosPaymentBar } from "../components/PosPaymentBar";
import type { InvoiceTotals } from "../lib/billing/billingCalculations";
import {
  invoiceManagementService,
  type InvoiceRecord,
  type InvoiceItemRecord,
  type InvoiceDiffResult,
} from "../lib/billing/invoiceManagementService";
import { invoiceApprovalService } from "../lib/billing/invoiceApprovalService";
import { ApprovalRequiredError } from "../lib/billing/approvalGateService";
import { ApprovalDialog } from "../components/ApprovalDialog";
import {
  PharmacistConfirmationRequiredError,
  type PharmacistCredential,
} from "../lib/billing/pharmacistGate";
import { PharmacistConfirmationDialog } from "../components/PharmacistConfirmationDialog";
import { PrintPreviewModal } from "../components/PrintPreviewModal";
import { TaxOverrideModal } from "../components/TaxOverrideModal";
import { CustomerCombobox } from "../components/CustomerCombobox";
import { SalespersonCombobox } from "../components/SalespersonCombobox";
import { SmartQtyInput } from "../components/SmartQtyInput";
import { PosGridRow, type PosRateBasis } from "../components/PosGridRow";
import { handleGridArrowKey, handleGridEnterKey, moveGridCell } from "../lib/billing/gridArrowNav";
import { ProductSearchDropdown } from "../components/pos/ProductSearchDropdown";
import { ProductQuickAddModal } from "../components/purchases/ProductQuickAddModal";
import { BillingColumnsModal } from "../components/BillingColumnsModal";
import { ConversionModal } from "../components/ConversionModal";
import { PosShortcutHintBar, type PosFocusContext } from "../components/PosShortcutHintBar";
import { QuickLineEditModal } from "../components/QuickLineEditModal";
import { AddBatchModal, type NewBatchValues } from "../components/AddBatchModal";
import { similarBatches } from "../lib/billing/similarBatches";
import { invalidateMasters, saveBatch } from "../lib/data/serverMasters";
import { QuickProductBatchEditModal } from "../components/QuickProductBatchEditModal";
import { ProductPickerModal } from "../components/pos/ProductPickerModal";
import { KeyboardShortcutsModal } from "../components/KeyboardShortcutsModal";
import { storeRegistryService, type RegisteredStoreRecord } from "../lib/auth/storeRegistryService";
import { BillDiscountModal } from "../components/BillDiscountModal";
import { RoundOffModal } from "../components/RoundOffModal";
import { SalesOrderRecallModal } from "../components/SalesOrderRecallModal";
import { DocumentNumberBadge } from "../components/DocumentNumberBadge";
import { calculateDerivedLooseRate, formatQuantityDisplay, formatExpiryDisplay } from "../lib/billing/unitConversion";
import { stateLabel } from "../lib/gst/stateCodes";
import { partiesStore, type Customer, normalizeIndianPhone, isValidGstin, isValidIndianPhone } from "../lib/masters/partiesStore";
import { salespersonStore, type SalespersonMaster } from "../lib/masters/salespersonStore";
import { chargeHeadsStore, type ChargeHeadMaster } from "../lib/masters/chargeHeadsStore";
import {
  chargeDraftsFromResolved,
  chargeInputsFromDrafts,
  chargesFromPayload,
  newChargeExternalId,
  resolveInvoiceChargesWith,
  type InvoiceChargeDraft,
} from "../lib/billing/invoiceCharges";
import { saveParty, masterWriteKey } from "../lib/data/serverMasters";
import { newCommandKey } from "../lib/data/commands";

import {
  claimHeldBill,
  holdBill as holdBillOnServer,
  listHeldBills as fetchHeldBills,
  type HeldBill,
} from "../lib/data/serverHeldBills";
import { posSalesReturnService } from "../lib/billing/posSalesReturnService";
import { unitsStore } from "../lib/masters/unitsStore";
import { parseBillingEntry, billQuantity, canSellLoose, isLooseOnly, quantityText } from "../lib/billing/quantityPrefix";
import { useModalEscape } from "../lib/ui/modalEscapeManager";
import { formatStock } from "../lib/units/formatStock";

/**
 * Parses prefix multiplier for quantity entry e.g. "3*890123" or "5*Augmentin"
 */
export function parseQuantityPrefix(input: string): { qty: number; query: string } {
  const trimmed = input.trim();
  const match = trimmed.match(/^(\d+(?:\.\d+)?)\s*[*xX]\s*(.+)$/);
  if (match) {
    const qty = parseFloat(match[1]);
    const query = match[2].trim();
    if (!isNaN(qty) && qty > 0 && query.length > 0) {
      return { qty, query };
    }
  }
  return { qty: 1, query: trimmed };
}

const GIFT_CARD_TENDER_MODES = new Set([
  "GIFT VOUCHER",
  "GIFT VOUCHER CARD",
  "GIFT VOUCHERS",
  "GIFT CARD",
  "GIFTCARD",
  "GIFT_CARD",
  "GIFT_CARD_VOUCHER",
]);

type CartSourceDocument = {
  module_key?: string | null;
  customer_id?: string | number | null;
  customer_name?: string | null;
  customer_phone?: string | null;
  customer_gstin?: string | null;
  place_of_supply?: string | null;
  bill_discount_percent?: number | null;
  bill_discount_amount?: number | null;
  discount_total: number;
  salesperson_id?: string | number | null;
  salesperson_name?: string | null;
};

type CartSourceItem = {
  product_id?: string | number | null;
  product_name: string;
  hsn_code?: string | null;
  hsn_sac_code?: string | null;
  batch_no?: string | null;
  expiry_date?: string | null;
  qty: number;
  loose_qty?: number | null;
  free_qty?: number | null;
  free_loose_qty?: number | null;
  units_per_pack?: number | null;
  unit_price: number;
  mrp?: number | null;
  discount_percent?: number | null;
  discount_amount?: number | null;
  gst_percent?: number | null;
};

export const PosBillingPage: React.FC = () => {
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const editInvoiceParam = searchParams.get("edit");
  const convertQuotationParam = searchParams.get("convertQuotation");

  // Cart & Invoice State
  const [lines, setLines] = useState<PosCartLine[]>([]);
  const [totals, setTotals] = useState<InvoiceTotals>(posCartService.getTotals());
  // EXP-02: income ledgers billed below the goods. The rows live in the cart, so a hold,
  // a new bill or a checkout clears them with everything else.
  const [incomeLedgers, setIncomeLedgers] = useState<ChargeHeadMaster[]>([]);
  const [salesChargeRows, setSalesChargeRows] = useState<InvoiceChargeDraft[]>(posCartService.getChargeDrafts());
  const [salesChargeError, setSalesChargeError] = useState<string | null>(null);
  const [customerName, setCustomerName] = useState("Walk-in Customer");
  const [customerPhone, setCustomerPhone] = useState("");
  const [customerGstin, setCustomerGstin] = useState("");
  const [selectedCustomer, setSelectedCustomer] = useState<Customer | null>(null);
  // GAP-01 / SPR-010: the person this bill credits, and who this counter may name.
  const [salespersonName, setSalespersonName] = useState("");
  const [selectedSalesperson, setSelectedSalesperson] = useState<SalespersonMaster | null>(null);
  const [salespeopleEligible, setSalespeopleEligible] = useState<SalespersonMaster[]>([]);
  const [activePriceList, setActivePriceList] = useState<string | null>(null);
  const [doctorName, setDoctorName] = useState("");
  const [patientName, setPatientName] = useState("");
  const [billNotes, setBillNotes] = useState("");
  const [invoiceNumber, setInvoiceNumber] = useState<string>(() => companySettingsService.previewNextInvoiceNumber());
  const [lastIssuedNumber, setLastIssuedNumber] = useState<string | null>(null);

  // Keyboard-first Grid & Focus State
  const [selectedRowIndex, setSelectedRowIndex] = useState<number | null>(null);
  const [focusContext, setFocusContext] = useState<PosFocusContext>("search");
  const [undoDeleteBuffer, setUndoDeleteBuffer] = useState<{ line: PosCartLine; index: number } | null>(null);
  const [quickEditModal, setQuickEditModal] = useState<{
    isOpen: boolean;
    type: "discount" | "rate";
    line: PosCartLine | null;
  }>({
    isOpen: false,
    type: "discount",
    line: null,
  });
  const [isBillDiscountModalOpen, setIsBillDiscountModalOpen] = useState(false);
  const [isRoundOffModalOpen, setIsRoundOffModalOpen] = useState(false);
  const [isShortcutsModalOpen, setIsShortcutsModalOpen] = useState(false);
  const [isTaxOverrideModalOpen, setIsTaxOverrideModalOpen] = useState(false);
  const [ariaAnnouncement, setAriaAnnouncement] = useState("");

  // Editing Past Invoice State
  const [editingInvoice, setEditingInvoice] = useState<InvoiceRecord | null>(null);
  const [originalInvoiceItems, setOriginalInvoiceItems] = useState<InvoiceItemRecord[]>([]);
  const [isDiffModalOpen, setIsDiffModalOpen] = useState(false);
  const [editDiff, setEditDiff] = useState<InvoiceDiffResult | null>(null);
  const [editReason, setEditReason] = useState("");

  // Quotation state (created from cart or loaded for conversion)
  const [sourceQuotation, setSourceQuotation] = useState<InvoiceRecord | null>(null);
  const [isSavingQuotation, setIsSavingQuotation] = useState(false);
  const [isSavingOrder, setIsSavingOrder] = useState(false);
  const [isOrderRecallOpen, setIsOrderRecallOpen] = useState(false);

  // Search & Auto-complete
  const [searchQuery, setSearchQuery] = useState("");
  const [searchResults, setSearchResults] = useState<ProductItem[]>([]);
  const [searchOpen, setSearchOpen] = useState(false);
  const [quickAddProductName, setQuickAddProductName] = useState<string | null>(null);
  const [selectedSearchIndex, setSelectedSearchIndex] = useState(0);
  const [dropdownPosition, setDropdownPosition] = useState<{ top: number; left: number; width: number } | null>(null);
  const [selectedProductForBatch, setSelectedProductForBatch] = useState<ProductItem | null>(null);
  const [productBatches, setProductBatches] = useState<ProductBatch[]>([]);
  const [selectedBatchIndex, setSelectedBatchIndex] = useState(0);
  const [pendingPrefixQty, setPendingPrefixQty] = useState<number>(1);
  const [pendingPrefixLoose, setPendingPrefixLoose] = useState<number>(0);
  // The bill line an open picker is changing. Null keeps the classic behaviour of
  // adding a new line, which is what scanning and Ctrl+B still do.
  const [batchPickerLineId, setBatchPickerLineId] = useState<string | null>(null);
  const [productPickerLineId, setProductPickerLineId] = useState<string | null>(null);

  // Product Entry Style & Inline Entry Row State
  const [appSettingsState, setAppSettingsState] = useState(() => companySettingsService.getSettings());

  // SPR-006: the switch says a bill must name someone. A store that has named
  // nobody yet is never stranded by its own default, and the server reads that
  // same pair of facts before it refuses the upload.
  const salespersonRequired =
    appSettingsState.salesperson_on_bill === "required" && salespeopleEligible.length > 0;

  useEffect(() => {
    companySettingsService.loadSettings().then((fresh) => {
      setAppSettingsState(fresh);
      // A late settings load must not renumber a bill that is already open.
      if (!editInvoiceParam && posCartService.getLines().length === 0) {
        setInvoiceNumber(companySettingsService.previewNextInvoiceNumber());
      }
    });
  }, [editInvoiceParam]);

  useEffect(() => {
    posCartService.setStoreTaxSettings({
      taxMode: appSettingsState.tax_mode,
      storeState: appSettingsState.state_code,
      gstType: appSettingsState.gst_type,
      allowTaxOverride: appSettingsState.allow_tax_override_per_bill,
    });
    setTotals(posCartService.getTotals());
    setLines(posCartService.getLines());
  }, [appSettingsState]);
  const productEntryStyle = appSettingsState.keyboard?.productEntryStyle || "inline_row";
  const entryRowPosition = appSettingsState.keyboard?.entryRowPosition || "bottom";
  const addLineMode = appSettingsState.keyboard?.addLineMode || "immediate";
  const [justAddedLineId, setJustAddedLineId] = useState<string | null>(null);

  const [entryDraftProduct, setEntryDraftProduct] = useState<ProductItem | null>(null);
  const [entryDraftBatch, setEntryDraftBatch] = useState<ProductBatch | null>(null);
  const [entryPacks, setEntryPacks] = useState<number | string>(1);
  const [entryLoose, setEntryLoose] = useState<number | string>(0);
  const [entryFreePacks, setEntryFreePacks] = useState<number | string>(0);
  const [entryFreeLoose, setEntryFreeLoose] = useState<number | string>(0);
  const [entryRate, setEntryRate] = useState<number | string>("");
  const [entryDiscount, setEntryDiscount] = useState<number | string>("");
  const [entryRateBasis, setEntryRateBasis] = useState<PosRateBasis>("sel_rate");

  const draftLine: PosCartLine | null = useMemo(() => {
    if (!entryDraftProduct || !entryDraftBatch) return null;
    const packs = Math.max(0, Number(entryPacks) || 0);
    const loose = Math.max(0, Number(entryLoose) || 0);
    const freePacks = Math.max(0, Number(entryFreePacks) || 0);
    const freeLoose = Math.max(0, Number(entryFreeLoose) || 0);
    const price = entryRate !== "" && !isNaN(Number(entryRate))
      ? Number(entryRate)
      : (entryDraftBatch.selling_rate || entryDraftProduct.sel_rate || entryDraftProduct.mrp);

    const discountVal = Number(entryDiscount) || 0;
    const draftUpp = Math.max(1, Number(entryDraftProduct.units_per_pack) || 1);
    const draftRequestedUnits = (packs + freePacks) * draftUpp + loose + freeLoose;
    const draftAvailable = entryDraftBatch.stock_qty || 0;

    const baseLine = {
      id: "draft_preview",
      product: entryDraftProduct,
      selectedBatch: entryDraftBatch,
      qty: packs,
      loose_qty: loose,
      free_qty: freePacks,
      free_loose_qty: freeLoose,
      unit_price: price,
      rate_basis: entryRateBasis,
      discount_percent: discountVal,
      discount_amount: 0,
      discount_manual: discountVal > 0,
      isNegativeStock: draftRequestedUnits > draftAvailable || draftAvailable <= 0,
      shortageQty: Math.max(0, draftRequestedUnits - Math.max(0, draftAvailable)),
      availableStockSnapshot: draftAvailable,
    };

    const calculated = posCartService.calculateLine(baseLine);

    return {
      ...baseLine,
      calculated,
    };
  }, [entryDraftProduct, entryDraftBatch, entryPacks, entryLoose, entryFreePacks, entryFreeLoose, entryRate, entryDiscount, entryRateBasis]);

  const displayTotals = useMemo(() => {
    if (addLineMode === "after_enter" && draftLine) {
      const pendingTaxable = totals.taxable_subtotal + draftLine.calculated.taxable_amount;
      const pendingTax = totals.total_tax + draftLine.calculated.total_tax;
      const netBeforeRound =
        (totals.net_before_round ||
          totals.taxable_subtotal + totals.total_tax - totals.bill_discount_amount) +
        draftLine.calculated.total_amount;
      const grandTotal = Math.round(netBeforeRound);
      const roundOff = Number((grandTotal - netBeforeRound).toFixed(2));
      return {
        ...totals,
        taxable_subtotal: pendingTaxable,
        total_tax: pendingTax,
        grand_total: grandTotal,
        round_off: roundOff,
        pendingLineCount: 1,
      };
    }
    return { ...totals, pendingLineCount: 0 };
  }, [totals, addLineMode, draftLine]);

  /**
   * EXP-02: hand the keyed ledger rows to the cart, priced by the store's own income heads.
   * A row the store's ledgers cannot bill (say, an expense head in a stale hold) is shown
   * as an error and is not priced, rather than silently charging money the bill cannot post.
   */
  const applySalesCharges = (rows: InvoiceChargeDraft[]) => {
    posCartService.setChargeDrafts(rows);
    setSalesChargeRows(rows);
    if (incomeLedgers.length === 0) return;
    try {
      const resolved = resolveInvoiceChargesWith(
        incomeLedgers,
        chargeInputsFromDrafts(rows),
        posCartService.getPlaceOfSupply() || undefined
      );
      posCartService.setCharges(resolved);
      setSalesChargeError(null);
    } catch (err) {
      // The refused row must not leave the previous ledger's money priced in the cart.
      posCartService.setCharges([]);
      setSalesChargeError(err instanceof Error ? err.message : "This ledger cannot be billed on this sale.");
    }
    setTotals(posCartService.getTotals());
  };

  const addSalesLedgerRow = () => {
    const used = new Set(salesChargeRows.map((row) => row.head_code));
    const head = incomeLedgers.find((h) => !used.has(h.code)) || incomeLedgers[0] || null;
    applySalesCharges([
      ...salesChargeRows,
      {
        external_id: newChargeExternalId(),
        head_code: head?.code || "",
        amount: null,
        include_in_assessable: head?.include_in_assessable === true,
        gst_percent: head?.gst_percent ?? 0,
        spread_method: head?.default_spread_method ?? "value",
      },
    ]);
  };

  const patchSalesChargeRow = (index: number, patch: Partial<InvoiceChargeDraft>) => {
    applySalesCharges(salesChargeRows.map((row, i) => (i === index ? { ...row, ...patch } : row)));
  };

  const chooseSalesLedger = (index: number, code: string) => {
    const head = incomeLedgers.find((h) => h.code === code);
    patchSalesChargeRow(index, {
      head_code: code,
      include_in_assessable: head?.include_in_assessable === true,
      gst_percent: head?.gst_percent ?? 0,
      spread_method: head?.default_spread_method ?? "value",
    });
  };

  const removeSalesChargeRow = (index: number) => {
    applySalesCharges(salesChargeRows.filter((_, i) => i !== index));
  };

  useEffect(() => {
    let cancelled = false;
    chargeHeadsStore
      .getHeadsForDirection("income")
      .then((heads) => {
        if (!cancelled) setIncomeLedgers(heads);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, []);

  // A recalled bill can arrive before the ledgers do; once they load, its rows are priced.
  useEffect(() => {
    if (incomeLedgers.length === 0) return;
    const drafts = posCartService.getChargeDrafts();
    if (drafts.length > 0) applySalesCharges(drafts);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [incomeLedgers]);

  /** The goods value a ledger percentage is taken from: item value net of line discounts. */
  const salesChargePercentBase = useMemo(() => {
    const lineBase = lines.reduce((acc, line) => acc + (Number(line.calculated.taxable_amount) || 0), 0);
    const draftBase = addLineMode === "after_enter" && draftLine ? draftLine.calculated.taxable_amount : 0;
    return Math.max(0, Math.round((lineBase + draftBase) * 100) / 100);
  }, [lines, addLineMode, draftLine]);

  // Inline entry row refs
  const entryProductInputRef = useRef<HTMLInputElement>(null);
  const entryPackInputRef = useRef<HTMLInputElement>(null);
  const entryLooseInputRef = useRef<HTMLInputElement>(null);
  const entryRateInputRef = useRef<HTMLInputElement>(null);
  const entryDiscInputRef = useRef<HTMLInputElement>(null);
  const entryRowRef = useRef<HTMLTableRowElement>(null);

  // Billing Layout & Columns Modal
  const [posColumns, setPosColumns] = useState<ColumnSetting[]>(() => companySettingsService.getBillingColumns());
  const [posHeaders, setPosHeaders] = useState<HeaderFieldSetting[]>(() => companySettingsService.getHeaderFields());
  const [isColumnsModalOpen, setIsColumnsModalOpen] = useState(false);
  const [selectedLineForConversion, setSelectedLineForConversion] = useState<PosCartLine | null>(null);
  const [newBatch, setNewBatch] = useState<{
    line: PosCartLine;
    batchNo: string;
    batches: ProductBatch[];
    writeKey: string;
  } | null>(null);
  const [selectedLineForProductBatchEdit, setSelectedLineForProductBatchEdit] = useState<PosCartLine | null>(null);

  // Modals & Popups
  const [isTenderModalOpen, setIsTenderModalOpen] = useState(false);
  const [isRecallModalOpen, setIsRecallModalOpen] = useState(() => searchParams.get("held") === "1");
  const [recallIndex, setRecallIndex] = useState(0);
  const recallListRef = useRef<HTMLDivElement>(null);
  const [heldBills, setHeldBills] = useState<HeldBill[]>([]);
  interface NotificationAction {
    label: string;
    icon?: "open" | "folder";
    onClick: () => void;
  }
  const [notification, setNotification] = useState<{
    message: string;
    type: "success" | "error" | "info" | "warning";
    actions?: NotificationAction[];
  } | null>(null);

  const [activeStore, setActiveStore] = useState<RegisteredStoreRecord | null>(() => storeRegistryService.getActiveStore());

  useEffect(() => {
    const unsub = storeRegistryService.onRegistryChange(() => {
      setActiveStore(storeRegistryService.getActiveStore());
    });
    return unsub;
  }, []);

  // Tender form state
  type PosPrintFormat = "thermal" | "a4" | "pdf" | "none" | "ask";
  const [tenders, setTenders] = useState<PaymentTenderLine[]>([
    { id: "pay_1", mode: "Cash", amount: 0, status: "received" },
  ]);
  const [activeTenderIndex, setActiveTenderIndex] = useState<number>(0);
  // Until a payment is typed or picked the whole bill is cash, whatever the total becomes.
  const [paymentTouched, setPaymentTouchedState] = useState(false);
  const paymentTouchedRef = useRef(false);
  const setPaymentTouched = (touched: boolean) => {
    paymentTouchedRef.current = touched;
    setPaymentTouchedState(touched);
  };
  const lastCheckoutRef = useRef(0);
  const [expandedTenderExtras, setExpandedTenderExtras] = useState<Record<number, boolean>>({});

  // Coupons & loyalty redemption (applied as bill discount before settlement)
  const [manualBillDiscount, setManualBillDiscount] = useState<{ type: "percent" | "amount"; value: number }>({
    type: "amount",
    value: 0,
  });
  const [appliedCoupon, setAppliedCoupon] = useState<{
    code: string;
    description?: string | null;
    discount_amount: number;
  } | null>(null);
  const [couponCodeInput, setCouponCodeInput] = useState("");
  const [couponBusy, setCouponBusy] = useState(false);
  const [loyaltyBalance, setLoyaltyBalance] = useState<number>(0);
  const [loyaltyProgram, setLoyaltyProgram] = useState<LoyaltyProgramInfo | null>(null);
  const [pointsToRedeem, setPointsToRedeem] = useState("");
  const [pointsRedemption, setPointsRedemption] = useState<{ points: number; discount_amount: number } | null>(null);
  const [printFormat, setPrintFormatState] = useState<PosPrintFormat>(() => {
    try {
      const activeStore = storeRegistryService.getActiveStore();
      const storeKey = activeStore?.id || "default";
      return (localStorage.getItem(`lamsuite_print_fmt_${storeKey}`) as PosPrintFormat) || "thermal";
    } catch {
      return "thermal";
    }
  });

  const setPrintFormat = (fmt: PosPrintFormat) => {
    setPrintFormatState(fmt);
    try {
      const activeStore = storeRegistryService.getActiveStore();
      const storeKey = activeStore?.id || "default";
      localStorage.setItem(`lamsuite_print_fmt_${storeKey}`, fmt);
    } catch {
      // ignore
    }
  };

  const tenderCalc = useMemo(() => {
    return billingTenderService.calculateTenderBalance(totals.grand_total, tenders);
  }, [totals.grand_total, tenders]);

  const [isFinalizing, setIsFinalizing] = useState(false);
  const isFinalizingRef = useRef(false);
  const [isWhatsAppDialogOpen, setIsWhatsAppDialogOpen] = useState(false);

  // APR-003..010: a bill the server deferred above a threshold. The grant is
  // bound to the bill's external id, so the retry sends the same identity.
  const [approvalPrompt, setApprovalPrompt] = useState<{
    actions: string[];
    reasons: Record<string, string>;
    externalId: string;
    shouldPrint: boolean;
  } | null>(null);
  const approvalGrantRef = useRef<{ token: string; externalId: string } | null>(null);

  // PHR-004: a bill held by a restricted drug. The credential is typed for one
  // request — the ref is emptied before the save runs and never touches disk.
  const [pharmacistPrompt, setPharmacistPrompt] = useState<{
    refusal: PharmacistConfirmationRequiredError;
    shouldPrint: boolean;
  } | null>(null);
  const pharmacistCredentialRef = useRef<{ credential: PharmacistCredential; externalId: string } | null>(null);

  // Print Preview Modal State
  const [previewModalState, setPreviewModalState] = useState<{
    isOpen: boolean;
    data: InvoicePrintData | null;
    initialFormat?: "a4" | "half_a4" | "thermal_80mm" | "thermal_58mm";
    title?: string;
  }>({
    isOpen: false,
    data: null,
  });

  // References for focus control
  const searchInputRef = useRef<HTMLInputElement>(null);
  const customerInputRef = useRef<HTMLInputElement>(null);
  const salespersonInputRef = useRef<HTMLInputElement>(null);
  const customerPhoneInputRef = useRef<HTMLInputElement>(null);
  const doctorInputRef = useRef<HTMLInputElement>(null);
  const patientInputRef = useRef<HTMLInputElement>(null);
  const tenderCashInputRef = useRef<HTMLInputElement>(null);
  const tenderAmountInputRefs = useRef<(HTMLInputElement | null)[]>([]);

  const handleAddPaymentLine = (mode: string = "Cash") => {
    setPaymentTouched(true);
    const currentRemaining = billingTenderService.calculateTenderBalance(totals.grand_total, tenders).balanceDue;
    const remaining = currentRemaining > 0 ? currentRemaining : 0;
    const newLine: PaymentTenderLine = {
      id: `pay_${Date.now()}_${tenders.length}`,
      mode,
      amount: remaining,
      status: mode === "Cheque" || mode === "Bank Transfer" ? "pending_clearance" : "received",
    };
    const nextTenders = [...tenders, newLine];
    setTenders(nextTenders);
    const newIdx = nextTenders.length - 1;
    setActiveTenderIndex(newIdx);
    setTimeout(() => {
      tenderAmountInputRefs.current[newIdx]?.focus();
      tenderAmountInputRefs.current[newIdx]?.select();
    }, 50);
  };

  const handleRemovePaymentLine = (index: number) => {
    if (tenders.length <= 1) return;
    setPaymentTouched(true);
    setTenders((prev) => prev.filter((_, i) => i !== index));
    setActiveTenderIndex((prev) => Math.max(0, prev - 1));
  };

  const handleUpdatePaymentLine = (index: number, updates: Partial<PaymentTenderLine>) => {
    setPaymentTouched(true);
    setTenders((prev) => {
      const next = [...prev];
      let current: PaymentTenderLine = next[index] || { mode: "Cash", amount: 0 };
      // A reference belongs to the mode it was typed for, so changing the mode drops it.
      if (updates.mode !== undefined && updates.mode !== current.mode) {
        current = { id: current.id, mode: current.mode, amount: current.amount, status: current.status };
      }
      const updatedRef = updates.reference !== undefined ? updates.reference : updates.reference_no !== undefined ? updates.reference_no : current.reference_no;
      const resolvedMode = updates.mode !== undefined ? updates.mode : current.mode;
      const isGiftCard = GIFT_CARD_TENDER_MODES.has((resolvedMode || "").trim().toUpperCase());
      next[index] = {
        ...current,
        ...updates,
        reference_no: updatedRef,
        reference: updatedRef,
        extra_fields: {
          ...current.extra_fields,
          card_last_four: updates.card_last_four !== undefined ? updates.card_last_four : current.card_last_four,
          card_network: updates.card_network !== undefined ? updates.card_network : current.card_network,
          bank_name: updates.bank_name !== undefined ? updates.bank_name : current.bank_name,
          cheque_date: updates.cheque_date !== undefined ? updates.cheque_date : current.cheque_date,
          payer_vpa: updates.payer_vpa !== undefined ? updates.payer_vpa : current.payer_vpa,
          notes: updates.notes !== undefined ? updates.notes : current.notes,
          gift_card_code: isGiftCard ? (updatedRef || "").trim().toUpperCase() || undefined : undefined,
          ...updates.extra_fields,
        },
      };
      return next;
    });
  };

  const handleFillRemainder = (index: number) => {
    const remainder = billingTenderService.calculateRemainderForLine(totals.grand_total, tenders, index);
    handleUpdatePaymentLine(index, { amount: remainder });
  };

  const handleSplitHalf = () => {
    const split = billingTenderService.splitEvenly(totals.grand_total, ["Cash", "UPI"]);
    setPaymentTouched(true);
    setTenders(split);
    setActiveTenderIndex(0);
  };

  const cashTender = (amount: number): PaymentTenderLine => ({
    id: `pay_${Date.now()}_0`,
    mode: "Cash",
    amount: Math.round((amount + Number.EPSILON) * 100) / 100,
    status: "received",
  });

  const resetPayment = () => {
    setPaymentTouched(false);
    setTenders([cashTender(posCartService.getTotals().grand_total || 0)]);
    setActiveTenderIndex(0);
    setExpandedTenderExtras({});
  };

  /** An amount typed into the totals bar. A mode holds one line there; zero removes it. */
  const handleBarAmount = (mode: string, amount: number) => {
    const typed = paymentTouchedRef.current;
    setPaymentTouched(true);
    setTenders((prev) => {
      const base = typed ? prev : [];
      const existing = base.find((t) => t.mode === mode);
      const line: PaymentTenderLine = existing
        ? { ...existing, amount }
        : { id: `pay_${Date.now()}_${mode}`, mode, amount, status: "received" };
      const next = !existing
        ? [...base, line]
        : base.flatMap((t) => (t === existing ? [line] : t.mode === mode ? [] : [t]));
      const kept = next.filter((t) => t.amount > 0);
      if (kept.length > 0) return kept;
      // Everything cleared: back to the whole bill in cash.
      setPaymentTouched(false);
      return [cashTender(totals.grand_total)];
    });
    setActiveTenderIndex(0);
  };

  /** Ctrl+1..3: the whole bill on one of the bar's modes. */
  const payWholeBillBy = (mode: string) => {
    const due = cashTender(posCartService.getTotals().grand_total || 0).amount;
    setPaymentTouched(mode !== "Cash");
    setTenders([{ id: `pay_${Date.now()}_0`, mode, amount: due, status: "received" }]);
    setActiveTenderIndex(0);
    setTimeout(() => (document.getElementById(`pay-${mode}`) as HTMLInputElement | null)?.focus(), 0);
  };

  const dropdownRef = useRef<HTMLDivElement>(null);
  const batchListRef = useRef<HTMLDivElement>(null);
  const lastKeyTimeRef = useRef<number>(0);
  const scanBufferRef = useRef<string>("");

  /**
   * Load an existing document's customer, discounts and line items into the POS cart.
   * Shared by invoice editing, quotation-to-bill conversion and sales-order recall.
   */
  const hydrateCartFromDocument = async (
    invoice: CartSourceDocument,
    items: CartSourceItem[],
    matchedCust: Customer | null
  ) => {
    // ONL-003: this cart belongs to a document that already has a number. Filing it
    // as a draft would resurrect half an edit as a fresh bill after a reload.
    posDraftService.numberedCartLoaded();

    const resolvedPhone = invoice.customer_phone || matchedCust?.phone || "";

    setCustomerName(invoice.customer_name || "Walk-in Customer");
    setCustomerPhone(resolvedPhone);
    setCustomerGstin(invoice.customer_gstin || matchedCust?.gstin || "");
    setSelectedCustomer(matchedCust);

    posCartService.setCustomer(
      String(matchedCust?.id || invoice.customer_id || ""),
      invoice.customer_name || "Walk-in Customer",
      invoice.customer_gstin || matchedCust?.gstin || "",
      invoice.place_of_supply || matchedCust?.place_of_supply || stateLabel(appSettingsState.state_code),
      resolvedPhone
    );

    // Everything is read first and the cart filled in one go: two loads that overlap
    // (the effect can run twice) must not add each line twice over.
    const masters = await Promise.all(
      items.map(async (it) => ({
        existingProd: await productsStore.getProductById(String(it.product_id)),
        batches: (await productsStore.getBatchesForProduct(String(it.product_id), false)) as ProductBatch[],
      }))
    );

    posCartService.clearCart();

    if (invoice.bill_discount_percent && Number(invoice.bill_discount_percent) > 0) {
      posCartService.setBillDiscount("percent", Number(invoice.bill_discount_percent));
    } else if (invoice.bill_discount_amount && Number(invoice.bill_discount_amount) > 0) {
      posCartService.setBillDiscount("amount", Number(invoice.bill_discount_amount));
    } else if (invoice.module_key === "quotation") {
      // A quotation stores one total; what its lines do not account for was off the whole bill.
      const onLines = items.reduce((sum, i) => sum + Number(i.discount_amount || 0), 0);
      const onBill = Math.round((Number(invoice.discount_total || 0) - onLines) * 100) / 100;
      if (onBill > 0) posCartService.setBillDiscount("amount", onBill);
    } else if (Number(invoice.discount_total) > 0 && !items.some((i) => Number(i.discount_amount) > 0)) {
      posCartService.setBillDiscount("amount", Number(invoice.discount_total));
    }

    for (const [index, it] of items.entries()) {
      const prodId = String(it.product_id);
      const { existingProd, batches } = masters[index];
      // A quotation or order names no batch: take the one the server would, first to expire with stock.
      const named = it.batch_no && it.batch_no !== "NO_BATCH";
      const today = storeToday();
      const matchedBatch = named
        ? batches.find((b: ProductBatch) => b.batch_no === it.batch_no)
        : batches
            .filter((b: ProductBatch) => Number(b.stock_qty) > 0 && String(b.expiry_date || "9999") >= today)
            .sort((a, b) => String(a.expiry_date || "9999").localeCompare(String(b.expiry_date || "9999")))[0];
      const batch: ProductBatch = matchedBatch || {
        id: `batch_${prodId}_${it.batch_no || "NO_BATCH"}`,
        product_id: prodId,
        batch_no: it.batch_no || "NO_BATCH",
        expiry_date: it.expiry_date || "",
        stock_qty: 100,
        mrp: Number(it.mrp) || existingProd?.mrp || Number(it.unit_price) || 0,
        selling_rate: Number(it.unit_price) || 0,
      };

      const prodItem: ProductItem = existingProd
        ? {
            ...existingProd,
            mrp: Number(it.mrp) || matchedBatch?.mrp || existingProd.mrp || Number(it.unit_price) || 0,
            sel_rate: Number(it.unit_price) || existingProd.sel_rate || 0,
          }
        : {
            id: prodId,
            name: it.product_name,
            barcode: "",
            mrp: Number(it.mrp) || Number(it.unit_price) || 0,
            sel_rate: Number(it.unit_price) || 0,
            gst_percent: Number(it.gst_percent) || 0,
            hsn_sac_code: (it as any).hsn_sac_code || it.hsn_code || "",
            units_per_pack: Number(it.units_per_pack) || 1,
            is_active: true,
          };

      const { line } = posCartService.addProductToCart(
        prodItem,
        batch,
        Number(it.qty) || 0,
        Number(it.loose_qty) || 0
      );

      if (line) {
        if (it.free_qty || it.free_loose_qty) {
          posCartService.updateLineFreeQuantity(line.id, Number(it.free_qty) || 0, Number(it.free_loose_qty) || 0);
        }
        if (it.unit_price !== undefined) {
          posCartService.updateLinePrice(line.id, Number(it.unit_price));
        }
        // A revised bill keeps the rate it was billed at.
        if (it.gst_percent != null && Number(it.gst_percent) !== Number(prodItem.gst_percent)) {
          posCartService.updateLineGst(line.id, Number(it.gst_percent));
        }
        if (Number(it.discount_percent) > 0 || Number(it.discount_amount) > 0) {
          posCartService.updateLineDiscount(
            line.id,
            Number(it.discount_percent) || 0,
            Number(it.discount_amount) || 0
          );
        }
      }
    }

    refreshCartState();
  };

  // Load invoice if 'edit' query param is provided
  useEffect(() => {
    if (!editInvoiceParam) {
      return;
    }

    const loadForEdit = async () => {
      let details: Awaited<ReturnType<typeof invoiceManagementService.getInvoiceWithDetails>>;
      try {
        details = await invoiceManagementService.getInvoiceWithDetails(editInvoiceParam);
      } catch (err) {
        showNotification(err instanceof Error ? err.message : "The store could not answer", "error");
        setSearchParams({});
        return;
      }
      if (!details) {
        showNotification(`Invoice ${editInvoiceParam} not found`, "error");
        setSearchParams({});
        return;
      }

      const lock = invoiceManagementService.checkInvoiceLockStatus(details.invoice);
      if (lock.isLocked) {
        showNotification(lock.lockReason || "Invoice is locked from editing", "error");
        setSearchParams({});
        return;
      }

      setEditingInvoice(details.invoice);
      setOriginalInvoiceItems(details.items);
      setInvoiceNumber(details.invoice.invoice_number);

      let matchedCust: Customer | null = null;
      if (details.invoice.customer_id) {
        matchedCust = await partiesStore.getCustomerById(details.invoice.customer_id);
      } else if (
        details.invoice.customer_name &&
        details.invoice.customer_name.toLowerCase() !== "walk-in" &&
        details.invoice.customer_name.toLowerCase() !== "walk-in customer"
      ) {
        const matches = await partiesStore.searchCustomers(details.invoice.customer_name, 5);
        matchedCust = matches.find((m) => m.name.toLowerCase() === details.invoice.customer_name?.toLowerCase()) || matches[0] || null;
      }

      await hydrateCartFromDocument(details.invoice, details.items, matchedCust);

      // EXP-02: the bill's income-ledger rows are part of what is being revised; they come back
      // from the store that priced them, in the same read as the bill, so the screen re-bills the
      // money the customer was actually charged.
      const draftRows = chargeDraftsFromResolved(chargesFromPayload(details.charges));
      posCartService.setChargeDrafts(draftRows);
      setSalesChargeRows(draftRows);
      if (draftRows.length > 0) {
        applySalesCharges(draftRows);
      }

      showNotification(`Editing ${details.invoice.invoice_number}`);
    };

    loadForEdit();
  }, [editInvoiceParam]);

  // Load a quotation into the cart for conversion into a bill
  useEffect(() => {
    if (!convertQuotationParam) {
      return;
    }

    const loadForConversion = async () => {
      let details: Awaited<ReturnType<typeof invoiceManagementService.getInvoiceWithDetails>>;
      try {
        details = await invoiceManagementService.getInvoiceWithDetails(convertQuotationParam);
      } catch (err) {
        showNotification(err instanceof Error ? err.message : "The store could not answer", "error");
        setSearchParams({});
        return;
      }
      if (!details || details.invoice.module_key !== "quotation") {
        showNotification("Quotation not found", "error");
        setSearchParams({});
        return;
      }

      if (details.invoice.status === "converted") {
        showNotification(`Quotation ${details.invoice.invoice_number} has already been converted.`, "error");
        setSearchParams({});
        return;
      }

      let matchedCust: Customer | null = null;
      if (details.invoice.customer_id) {
        matchedCust = await partiesStore.getCustomerById(details.invoice.customer_id);
      } else if (
        details.invoice.customer_name &&
        details.invoice.customer_name.toLowerCase() !== "walk-in" &&
        details.invoice.customer_name.toLowerCase() !== "walk-in customer"
      ) {
        const matches = await partiesStore.searchCustomers(details.invoice.customer_name, 5);
        matchedCust = matches.find((m) => m.name.toLowerCase() === details.invoice.customer_name?.toLowerCase()) || matches[0] || null;
      }

      await hydrateCartFromDocument(details.invoice, details.items, matchedCust);
      setSourceQuotation(details.invoice);
      setSearchParams({});
      showNotification(`Quotation ${details.invoice.invoice_number} loaded. Review prices and save as a bill.`);
    };

    loadForConversion();
  }, [convertQuotationParam]);

  const handleSaveQuotation = async () => {
    if (editingInvoice) {
      showNotification("Finish or cancel the invoice edit before saving a quotation.", "error");
      return;
    }
    const currentLines = posCartService.getLines();
    if (currentLines.length === 0) {
      showNotification("Cannot save quotation: Cart is empty.", "error");
      return;
    }
    if (isSavingQuotation) return;

    const activeStore = storeRegistryService.getActiveStore();
    if (activeStore && (activeStore as any).is_active === false) {
      showNotification("Cannot save quotation: Store has been disabled by Admin.", "error");
      return;
    }

    setIsSavingQuotation(true);
    try {
      const taxMode = posCartService.getActiveTaxMode().taxMode;
      const res = await posSalesReturnService.createQuotation(
        undefined,
        customerName || "Walk-in Customer",
        currentLines.map((l) => ({
          product_id: l.product.id,
          product_name: l.product.name,
          batch_id: l.selectedBatch.id,
          batch_no: l.selectedBatch.batch_no,
          expiry_date: l.selectedBatch.expiry_date,
          hsn_code: l.product.hsn_sac_code,
          qty: l.qty,
          loose_qty: l.loose_qty,
          units_per_pack: resolveBatchUnitsPerPack(l.product, l.selectedBatch),
          unit_price: l.unit_price,
          discount_percent: l.discount_percent,
          discount_amount: l.discount_amount,
          gst_percent: lineGst(l),
        })),
        taxMode,
        {
          customer_id: selectedCustomer?.id,
          customer_phone: customerPhone,
          customer_gstin: customerGstin,
          place_of_supply: selectedCustomer?.place_of_supply || appSettingsState.state_code,
          store_id: activeStore?.id,
          bill_discount_amount: posCartService.getTotals().bill_discount_amount,
        }
      );

      posCartService.clearCart();
      refreshCartState();
      setInvoiceNumber(companySettingsService.previewNextInvoiceNumber());
      showNotification(`Quotation ${res.quotationNumber} saved (no stock deducted).`, "success");
    } catch (err: any) {
      showNotification(err?.message || "Failed to save quotation.", "error");
    } finally {
      setIsSavingQuotation(false);
    }
  };

  const handleSaveSalesOrder = async () => {
    if (editingInvoice) {
      showNotification("Finish or cancel the invoice edit before saving a sales order.", "error");
      return;
    }
    const currentLines = posCartService.getLines();
    if (currentLines.length === 0) {
      showNotification("Cannot save order: Cart is empty.", "error");
      return;
    }
    if (isSavingOrder) return;

    setIsSavingOrder(true);
    try {
      const res = await salesOrderService.createOrder({
        customer_id: selectedCustomer?.id || null,
        customer_name: customerName || "Walk-in Customer",
        customer_phone: customerPhone,
        customer_gstin: customerGstin,
        place_of_supply: selectedCustomer?.place_of_supply || appSettingsState.state_code,
        notes: billNotes || undefined,
        items: currentLines.map((l) => ({
          product_id: l.product.id,
          product_name: l.product.name,
          hsn_code: l.product.hsn_sac_code,
          qty: l.qty,
          loose_qty: l.loose_qty,
          units_per_pack: resolveBatchUnitsPerPack(l.product, l.selectedBatch),
          unit_price: l.unit_price,
          discount_percent: l.discount_percent,
          discount_amount: l.discount_amount,
          gst_percent: lineGst(l),
        })),
      });

      posCartService.clearCart();
      refreshCartState();
      setInvoiceNumber(companySettingsService.previewNextInvoiceNumber());
      showNotification(
        `Sales order ${res.order?.order_number || ""} saved as draft (no stock deducted). Confirm & dispatch it in Admin.`,
        "success"
      );
    } catch (err: any) {
      showNotification(err?.message || "Failed to save sales order.", "error");
    } finally {
      setIsSavingOrder(false);
    }
  };

  const handleLoadSalesOrder = async (order: SalesOrderDetail): Promise<boolean> => {
    if (editingInvoice) {
      showNotification("Finish or cancel the invoice edit before loading a sales order.", "error");
      return false;
    }

    if (
      posCartService.getLines().length > 0 &&
      !window.confirm(`Replace the current cart with sales order ${order.order_number}?`)
    ) {
      return false;
    }

    const orderItems = (order.items || []).filter((it) => it.product_id !== null && it.product_id !== undefined);
    if (orderItems.length === 0) {
      showNotification(`Sales order ${order.order_number} has no billable items.`, "error");
      return false;
    }

    let matchedCust: Customer | null = null;
    if (order.customer_id) {
      matchedCust = await partiesStore.getCustomerById(String(order.customer_id));
    } else if (
      order.customer_name &&
      order.customer_name.toLowerCase() !== "walk-in" &&
      order.customer_name.toLowerCase() !== "walk-in customer"
    ) {
      const matches = await partiesStore.searchCustomers(order.customer_name, 5);
      matchedCust =
        matches.find((m) => m.name.toLowerCase() === order.customer_name?.toLowerCase()) || matches[0] || null;
    }

    await hydrateCartFromDocument(order, orderItems, matchedCust);
    setBillNotes(order.notes || "");
    showNotification(
      `Sales order ${order.order_number} loaded into the cart. Fulfil or cancel it in Admin after billing.`
    );
    return true;
  };

  const cancelEditingMode = () => {
    if (editingInvoice) {
      void invoiceManagementService.releaseInvoiceLock(editingInvoice.id);
      invoiceApprovalService.clearGrant(editingInvoice.id);
    }
    setEditingInvoice(null);
    setOriginalInvoiceItems([]);
    setSearchParams({});
    posCartService.clearCart();
    refreshCartState();
    setSalesChargeError(null);
    setInvoiceNumber(companySettingsService.previewNextInvoiceNumber());
    setCustomerName("Walk-in Customer");
    setCustomerPhone("");
    setCustomerGstin("");
    setSelectedCustomer(null);
    posCartService.setCustomer("", "Walk-in Customer", "", "", "");
    setEditReason("");
    showNotification("Edit cancelled. Started new bill.");
  };

  const refreshCartState = () => {
    setLines(posCartService.getLines());
    setTotals(posCartService.getTotals());
    setSalesChargeRows(posCartService.getChargeDrafts());
    // ONL-003: every cart change on this screen ends here, so the store's draft is
    // written from one place and a new button cannot forget it.
    posDraftService.onCartChange();
  };

  const handleSaveLineConversion = async (
    lineId: string,
    unitsPerPack: number,
    packName: string,
    looseName: string,
    persistMaster: boolean,
    allowLoose: boolean
  ) => {
    try {
      if (packName.trim()) await unitsStore.ensureUnitExists(packName.trim());
      if (looseName.trim()) await unitsStore.ensureUnitExists(looseName.trim());
    } catch (err) {
      console.warn("Could not ensure unit in master:", err);
    }

    await posCartService.updateLineConversion(lineId, unitsPerPack, packName, looseName, persistMaster, allowLoose);
    refreshCartState();
    showNotification(
      persistMaster
        ? `Updated conversion: 1 ${packName} = ${unitsPerPack} ${looseName} (Saved to Master)`
        : `Updated conversion: 1 ${packName} = ${unitsPerPack} ${looseName} (This Bill)`,
      "success"
    );
  };

  // Values typed into a line apply to this bill only; the product master is unchanged.
  const applyLineBatchValue = async (lineId: string, batchUpdates: Partial<ProductBatch>) => {
    await posCartService.updateLineProductAndBatch(lineId, {}, batchUpdates, false);
    refreshCartState();
  };

  const handleLineBatchNo = async (line: PosCartLine, text: string) => {
    const batchNo = text.toUpperCase();
    if (batchNo === line.selectedBatch.batch_no.toUpperCase()) return;
    const batches = await productsStore.getBatchesForProduct(line.product.id, false);
    const match = batches.find((b) => b.batch_no.toUpperCase() === batchNo);
    if (match) {
      if (!isBatchSelectable(match)) {
        showNotification(`Batch ${batchNo} is expired or not available to bill.`, "error");
        return;
      }
      await posCartService.swapLineProductAndBatch(line.id, line.product, match);
      refreshCartState();
    } else {
      // A number the system lacks is added as a batch of its own, on every line: renaming
      // would sell one batch's stock under another's number, or leave it with no expiry.
      setNewBatch({ line, batchNo, batches, writeKey: masterWriteKey("batch") });
    }
  };

  const useLineBatch = async (lineId: string, product: ProductItem, batch: ProductBatch) => {
    if (!isBatchSelectable(batch)) {
      showNotification(`Batch ${batch.batch_no} is expired or not available to bill.`, "error");
      return;
    }
    await posCartService.swapLineProductAndBatch(lineId, product, batch);
    refreshCartState();
    setNewBatch(null);
  };

  const handleAddBatch = async (values: NewBatchValues) => {
    if (!newBatch) return;
    const { line, batches, writeKey } = newBatch;
    if (batches.some((b) => b.batch_no.toUpperCase() === values.batchNo)) {
      throw new Error(`${line.product.name} already has batch ${values.batchNo}.`);
    }
    const unitsPerPack = line.product.units_per_pack || 1;
    const saved = await saveBatch(
      line.product.id,
      {
        batch_no: values.batchNo,
        expiry_date: values.expiryDate,
        mrp: values.mrp,
        selling_rate: values.rate,
        units_per_pack: unitsPerPack,
        stock_qty: values.packsInHand * unitsPerPack,
      },
      { key: writeKey }
    );
    invalidateMasters("batch");
    const fresh = await productsStore.getBatchesForProduct(line.product.id, false);
    const batch = fresh.find((b) => b.id === String(saved.id));
    if (!batch) throw new Error("The batch was saved but could not be read back. Pick it from the batch list.");

    // The bill records the line's product MRP, so the line takes the new batch's.
    await useLineBatch(line.id, { ...line.product, mrp: values.mrp }, batch);
    if (line.rate_basis === "sel_rate") {
      posCartService.updateLinePrice(line.id, values.rate, "sel_rate");
      refreshCartState();
    }
    showNotification(`Batch ${values.batchNo} added to ${line.product.name}.`, "success");
  };

  const handleLineExpiry = async (line: PosCartLine, text: string) => {
    const expiry = parseExpiryInput(text);
    if (!expiry.isValid || expiry.isExpired) {
      showNotification(expiry.isValid ? `Expiry ${expiry.display} is already past.` : "Type the expiry as MM/YY.", "error");
      return;
    }
    await applyLineBatchValue(line.id, { expiry_date: expiry.isoDate });
  };

  const handleLineMrp = async (lineId: string, mrp: number) => {
    // The bill records the line's product MRP, so both copies on this line take the value.
    await posCartService.updateLineProductAndBatch(lineId, { mrp }, { mrp }, false);
    refreshCartState();
  };

  const handleLineConversion = async (line: PosCartLine, unitsPerPack: number) => {
    const hadPacks = (line.product.units_per_pack || 1) > 1;
    await posCartService.updateLineConversion(
      line.id,
      unitsPerPack,
      line.product.unit_name,
      line.product.sub_unit_name,
      false,
      hadPacks && unitsPerPack > 1 ? line.product.allow_loose_sale : undefined
    );
    refreshCartState();
  };

  const handleSaveProductBatchEdit = async (
    lineId: string,
    productUpdates: Partial<ProductItem>,
    batchUpdates: Partial<ProductBatch>,
    persistToMaster: boolean
  ) => {
    await posCartService.updateLineProductAndBatch(
      lineId,
      productUpdates,
      batchUpdates,
      persistToMaster
    );
    refreshCartState();
    showNotification(
      persistToMaster
        ? `Updated "${productUpdates.name || "Product"}" (Batch ${batchUpdates.batch_no || ""}) & saved to master database.`
        : `Updated "${productUpdates.name || "Product"}" for this bill.`,
      "success"
    );
  };

  const closeBatchModal = () => {
    setSelectedProductForBatch(null);
    setSelectedBatchIndex(0);
    setBatchPickerLineId(null);
    setTimeout(() => {
      if (productEntryStyle === "inline_row") {
        entryProductInputRef.current?.focus();
      } else {
        searchInputRef.current?.focus();
      }
    }, 50);
  };

  useEffect(() => {
    if (!isRecallModalOpen) return;
    setRecallIndex(0);
    const timer = window.setTimeout(() => recallListRef.current?.focus(), 0);
    return () => window.clearTimeout(timer);
  }, [isRecallModalOpen]);

  useModalEscape(Boolean(selectedProductForBatch), closeBatchModal);
  useModalEscape(isTenderModalOpen, () => setIsTenderModalOpen(false));
  useModalEscape(isDiffModalOpen, () => setIsDiffModalOpen(false));

  const updateDropdownPosition = () => {
    const el = productEntryStyle === "inline_row" ? entryProductInputRef.current : searchInputRef.current;
    if (el) {
      const rect = el.getBoundingClientRect();
      const dropdownHeight = 280;
      // If opening downwards overflows the viewport, anchor upwards
      const shouldOpenUp = rect.bottom + dropdownHeight > window.innerHeight && rect.top > dropdownHeight;
      setDropdownPosition({
        top: shouldOpenUp ? Math.max(10, rect.top - dropdownHeight - 6) : rect.bottom + 4,
        left: Math.max(10, rect.left),
        width: Math.max(480, Math.min(rect.width, window.innerWidth - rect.left - 20)),
      });
    }
  };

  const handleFocusSearch = () => {
    setSelectedRowIndex(null);
    setFocusContext("search");
    if (productEntryStyle === "inline_row") {
      entryProductInputRef.current?.focus();
      entryProductInputRef.current?.select();
    } else {
      searchInputRef.current?.focus();
      searchInputRef.current?.select();
    }
  };

  const handleSelectRow = (idx: number) => {
    if (idx >= 0 && idx < lines.length) {
      setSelectedRowIndex(idx);
      setFocusContext("grid");
      if (productEntryStyle === "inline_row") {
        entryProductInputRef.current?.blur();
      } else {
        searchInputRef.current?.blur();
      }
      setTimeout(() => {
        const line = lines[idx];
        if (line) {
          const rowEl = document.getElementById(`cart-row-${line.id}`);
          rowEl?.scrollIntoView({ block: "nearest", behavior: "smooth" });
        }
      }, 20);
    } else if (idx >= lines.length && productEntryStyle === "inline_row") {
      handleFocusSearch();
    }
  };

  const handleQtyEnterAdvance = (currentIdx: number) => {
    // Confirm a freshly added line.
    if (lines[currentIdx] && justAddedLineId === lines[currentIdx].id) setJustAddedLineId(null);

    // Enter walks on through the line's other boxes, new line or old.
    const box = document.activeElement;
    if (box instanceof HTMLInputElement && box.closest("table")) {
      if (!moveGridCell(box, 1)) handleFocusSearch();
      return;
    }

    if (currentIdx < lines.length - 1) {
      const nextIdx = currentIdx + 1;
      handleSelectRow(nextIdx);
      setFocusContext("cell_edit");
      setTimeout(() => {
        const nextLine = lines[nextIdx];
        if (nextLine) {
          const el = (document.getElementById(`qty-input-${nextLine.id}-pack`) ||
            document.getElementById(`qty-input-${nextLine.id}`)) as HTMLInputElement | null;
          if (el) {
            el.focus();
            el.select();
          }
        }
      }, 30);
    } else {
      handleFocusSearch();
    }
  };

  const activeHintContext: PosFocusContext = useMemo(() => {
    if (
      isTenderModalOpen ||
      isRecallModalOpen ||
      isOrderRecallOpen ||
      isDiffModalOpen ||
      isColumnsModalOpen ||
      selectedProductForBatch ||
      isShortcutsModalOpen ||
      quickEditModal.isOpen ||
      selectedLineForConversion ||
      newBatch
    ) {
      return "modal";
    }
    if (focusContext === "cell_edit") {
      return "cell_edit";
    }
    if (focusContext === "grid" && selectedRowIndex !== null && selectedRowIndex >= 0 && selectedRowIndex < lines.length) {
      return "grid";
    }
    return "search";
  }, [
    isTenderModalOpen,
    isRecallModalOpen,
    isOrderRecallOpen,
    isDiffModalOpen,
    isColumnsModalOpen,
    selectedProductForBatch,
    isShortcutsModalOpen,
    quickEditModal.isOpen,
    selectedLineForConversion,
    newBatch,
    focusContext,
    selectedRowIndex,
    lines.length,
  ]);

  const deletedLineRef = useRef<{ line: PosCartLine; index: number; generation: number } | null>(null);

  const handleDeleteSelectedLine = (indexToDelete?: number) => {
    const targetIdx = indexToDelete !== undefined ? indexToDelete : selectedRowIndex;
    if (targetIdx === null || targetIdx === undefined || targetIdx < 0 || targetIdx >= lines.length) return;

    const targetLine = lines[targetIdx];
    const { removedLine, index } = posCartService.removeLine(targetLine.id);
    if (removedLine) {
      rememberDeletedLine(removedLine, index);
      refreshCartState();
      const nextIdx = lines.length > 1 ? Math.min(targetIdx, lines.length - 2) : null;
      setSelectedRowIndex(nextIdx);
      if (nextIdx === null) {
        handleFocusSearch();
      }
      setAriaAnnouncement(`Removed ${targetLine.product.name} from bill. Press Ctrl+Z to undo.`);
      showNotification(
        `Deleted ${targetLine.product.name}`,
        "info",
        [{ label: "Undo (Ctrl+Z)", onClick: handleUndoDelete }]
      );
    }
  };

  const handleUndoDelete = () => {
    // Read from the ref: the notification's Undo button holds an older render's closure.
    const deleted = deletedLineRef.current;
    if (!deleted || deleted.generation !== posCartService.getCartGeneration()) return;
    deletedLineRef.current = null;
    posCartService.restoreLine(deleted.line, deleted.index);
    refreshCartState();
    setSelectedRowIndex(deleted.index);
    setFocusContext("grid");
    setAriaAnnouncement(`Restored ${deleted.line.product.name} to bill.`);
    showNotification(`Restored ${deleted.line.product.name}`, "success");
    setUndoDeleteBuffer(null);
  };

  const rememberDeletedLine = (line: PosCartLine, index: number) => {
    deletedLineRef.current = { line, index, generation: posCartService.getCartGeneration() };
    setUndoDeleteBuffer({ line, index });
  };

  const handleMoveLine = (direction: "up" | "down") => {
    if (selectedRowIndex === null || selectedRowIndex < 0) return;
    const targetIdx = direction === "up" ? selectedRowIndex - 1 : selectedRowIndex + 1;
    if (targetIdx < 0 || targetIdx >= lines.length) return;
    posCartService.moveLine(selectedRowIndex, targetIdx);
    refreshCartState();
    setSelectedRowIndex(targetIdx);
  };

  const handleOpenBatchForSelectedLine = () => {
    if (selectedRowIndex === null || !lines[selectedRowIndex]) return;
    const line = lines[selectedRowIndex];
    selectProductAndAddToCart(line.product);
  };

  /**
   * Opens the batch picker to change one specific line. Unlike Ctrl+B this always shows
   * the list, even for a product holding a single batch, because the cashier is
   * answering "which batch?" about a line that already exists rather than adding one.
   */
  const openBatchPickerForLine = async (
    lineId: string,
    product: ProductItem,
    currentBatchId?: string
  ) => {
    const batches = await productsStore.getBatchesForProduct(product.id, false);
    const currentIdx = currentBatchId ? batches.findIndex((b) => b.id === currentBatchId) : -1;
    const fefoIdx = batches.findIndex((b) => (b.stock_qty || 0) > 0);
    setBatchPickerLineId(lineId);
    setSelectedProductForBatch(product);
    setProductBatches(batches);
    setSelectedBatchIndex(currentIdx >= 0 ? currentIdx : fefoIdx >= 0 ? fefoIdx : 0);
    setPendingPrefixQty(1);
    setPendingPrefixLoose(0);
  };

  /** Picking a product settles which product the line is, then asks which batch of it. */
  const handleProductPickedForLine = async (product: ProductItem) => {
    const lineId = productPickerLineId;
    setProductPickerLineId(null);
    if (!lineId) return;
    await openBatchPickerForLine(lineId, product);
  };

  const handleToggleUnitRateForSelectedLine = () => {
    if (selectedRowIndex === null || !lines[selectedRowIndex]) return;
    const line = lines[selectedRowIndex];
    const upp = resolveBatchUnitsPerPack(line.product, line.selectedBatch);
    if (upp <= 1) return;
    // A loose-only line is already quoted per unit; there is no pack rate to switch to.
    if (isLooseOnly(line.product) && line.rate_basis !== "loose_rate") return;
    const nextBasis = line.rate_basis === "loose_rate" ? "sel_rate" : "loose_rate";
    const newPrice = nextBasis === "loose_rate"
      ? calculateDerivedLooseRate(line.selectedBatch.selling_rate || line.product.sel_rate, upp, line.product.loose_selling_rate)
      : (line.selectedBatch.selling_rate || line.product.sel_rate);
    posCartService.updateLinePrice(line.id, newPrice, nextBasis);
    refreshCartState();
    showNotification(`Switched ${line.product.name} to ${nextBasis === "loose_rate" ? "Unit Rate" : "Pack Rate"}`);
  };

  const handleQuickDiscount = (line?: PosCartLine) => {
    const target = line || (selectedRowIndex !== null ? lines[selectedRowIndex] : null);
    if (!target) return;
    setQuickEditModal({ isOpen: true, type: "discount", line: target });
  };

  const handleQuickRate = (line?: PosCartLine) => {
    const target = line || (selectedRowIndex !== null ? lines[selectedRowIndex] : null);
    if (!target) return;
    setQuickEditModal({ isOpen: true, type: "rate", line: target });
  };

  const handleApplyBillDiscount = (type: "percent" | "amount", value: number) => {
    setManualBillDiscount({ type, value });
    const hasPromos = Boolean(appliedCoupon) || Boolean(pointsRedemption);
    if (!hasPromos) {
      posCartService.setBillDiscount(type, value);
    } else {
      const netBase = netBaseAmount(posCartService.getTotals());
      const promoAmounts = [appliedCoupon?.discount_amount || 0, pointsRedemption?.discount_amount || 0];
      posCartService.setBillDiscount("amount", combineBillDiscount(netBase, { type, value }, promoAmounts));
    }
    refreshCartState();
    if (value > 0) {
      showNotification(`Bill discount applied: ${type === "percent" ? `${value}%` : `₹${value}`}`, "success");
    } else {
      showNotification("Bill discount cleared", "info");
    }
  };

  const promotionBaseAmount = () => netBaseAmount(posCartService.getTotals());

  const recomputeCartBillDiscount = (couponAmount: number, pointsAmount: number) => {
    const netBase = netBaseAmount(posCartService.getTotals());
    const current = posCartService.getBillDiscount();
    let manual = { ...manualBillDiscount };
    // Adopt any pre-existing discount (e.g. from a held bill) as the manual component
    if (manual.value <= 0 && current.value > 0) {
      const prevPromo = (appliedCoupon?.discount_amount || 0) + (pointsRedemption?.discount_amount || 0);
      const unexplained = current.type === "amount" ? Math.max(0, current.value - prevPromo) : 0;
      if (unexplained > 0) {
        manual = { type: "amount", value: unexplained };
      }
    }
    const combined = combineBillDiscount(netBase, manual, [couponAmount, pointsAmount]);
    posCartService.setBillDiscount("amount", combined);
    refreshCartState();
  };

  const handleApplyCoupon = async () => {
    const code = couponCodeInput.trim();
    if (!code) return;
    if (posCartService.getLines().length === 0) {
      showNotification("Add items before applying a coupon.", "error");
      return;
    }
    setCouponBusy(true);
    try {
      const base = promotionBaseAmount();
      const res = await loyaltyService.validateCoupon(code, base, selectedCustomer?.id ?? null);
      setAppliedCoupon({
        code: res.coupon.code,
        description: res.coupon.description,
        discount_amount: res.discount_amount,
      });
      setCouponCodeInput("");
      recomputeCartBillDiscount(res.discount_amount, pointsRedemption?.discount_amount || 0);
      showNotification(`Coupon ${res.coupon.code} applied: -₹${res.discount_amount.toFixed(2)}`, "success");
    } catch (err) {
      showNotification(err instanceof Error ? err.message : "Coupon could not be applied", "error");
    } finally {
      setCouponBusy(false);
    }
  };

  const handleRemoveCoupon = () => {
    setAppliedCoupon(null);
    recomputeCartBillDiscount(0, pointsRedemption?.discount_amount || 0);
    showNotification("Coupon removed", "info");
  };

  const handleApplyPoints = () => {
    if (!loyaltyProgram?.is_active) {
      showNotification("Loyalty program is not active for this store.", "error");
      return;
    }
    if (!selectedCustomer?.id) {
      showNotification("Select a customer to redeem loyalty points.", "error");
      return;
    }
    const points = Math.floor(Number(pointsToRedeem) || 0);
    if (points <= 0) {
      showNotification("Enter the number of points to redeem.", "error");
      return;
    }
    if (points < loyaltyProgram.min_redeem_points) {
      showNotification(`Minimum redeemable points is ${loyaltyProgram.min_redeem_points}.`, "error");
      return;
    }
    if (points > loyaltyBalance) {
      showNotification(`Insufficient points (available: ${loyaltyBalance}).`, "error");
      return;
    }
    const base = Math.max(0, promotionBaseAmount() - (appliedCoupon?.discount_amount || 0));
    const discount = computePointsDiscount(points, loyaltyProgram.redeem_value_per_point, base);
    if (discount <= 0) {
      showNotification("These points have no redeemable value on this bill.", "error");
      return;
    }
    setPointsRedemption({ points, discount_amount: discount });
    recomputeCartBillDiscount(appliedCoupon?.discount_amount || 0, discount);
    showNotification(`${points} points redeemed: -₹${discount.toFixed(2)}`, "success");
  };

  const handleRemovePoints = () => {
    setPointsRedemption(null);
    setPointsToRedeem("");
    recomputeCartBillDiscount(appliedCoupon?.discount_amount || 0, 0);
    showNotification("Loyalty point redemption removed", "info");
  };

  useEffect(() => {
    if (!selectedCustomer?.id) {
      setLoyaltyBalance(0);
      setLoyaltyProgram(null);
      return;
    }
    loyaltyService
      .getBalance(selectedCustomer.id)
      .then((res) => {
        setLoyaltyBalance(res.balance || 0);
        setLoyaltyProgram(res.program || null);
      })
      .catch(() => {
        setLoyaltyBalance(0);
        setLoyaltyProgram(null);
      });
  }, [selectedCustomer?.id]);

  useEffect(() => {
    if (lines.length === 0) {
      setAppliedCoupon(null);
      setPointsRedemption(null);
      setPointsToRedeem("");
      setManualBillDiscount({ type: "amount", value: 0 });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [lines.length]);

  const handleApplyManualRoundOff = (manualAmount: number | null) => {
    posCartService.setManualRoundOff(manualAmount);
    refreshCartState();
    if (manualAmount !== null) {
      showNotification(
        `Round-off adjusted to ${manualAmount >= 0 ? `+₹${manualAmount.toFixed(2)}` : `-₹${Math.abs(manualAmount).toFixed(2)}`}`,
        "success"
      );
    } else {
      showNotification("Reverted to automatic statutory round-off", "info");
    }
  };

  // Focus the entry row on initial mount only. The row moves with the product-entry layout, so
  // the landing focus has to follow it - the search_bar input is never mounted in inline_row.
  useEffect(() => {
    handleFocusSearch();
    refreshCartState();
    // Warm up and ensure product catalog is ready for billing
    productsStore.getAllProducts().catch(() => {});

    /**
     * ONL-003: a till that came back up asks its store for the cart the autosave
     * last wrote. Recovery is a read, and a till that cannot reach its store boots
     * to the empty cart it has always shown.
     */
    void posDraftService
      .restore()
      .then((recovered) => {
        if (!recovered) return;
        refreshCartState();
        const customer = posCartService.getCustomer();
        showNotification(
          `Recovered the open cart from the store (${recovered.itemsCount} item${recovered.itemsCount === 1 ? "" : "s"}${
            customer.customerId ? ` for ${customer.customerName}` : ""
          }). Check it against what you were typing.`
        );
      })
      .catch(() => null);

    // The autosave's own trouble is the operator's to see, never a silent retry.
    const unsubscribeDraft = posDraftService.subscribe((snapshot) => {
      if (snapshot.state !== "conflict") return;
      showNotification(
        snapshot.error || "This cart changed on another screen. The store's newer copy is shown for you to accept.",
        "warning"
      );
    });
    return unsubscribeDraft;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  /**
   * GAP-01 / SPR-010: the people this counter may put on a bill. Pulled to the
   * device cache so the type-ahead answers with no network, and read again
   * whenever the counter or the owner's `salesperson_on_bill` switch moves.
   */
  useEffect(() => {
    const load = async () => {
      await salespersonStore.ensureSalespeoplePopulated().catch(() => {});
      const rows = await salespersonStore
        .selectableForCounter(counterSessionService.state().counterId)
        .catch(() => [] as SalespersonMaster[]);
      setSalespeopleEligible(rows);
    };

    void load();

    return counterSessionService.subscribe(() => {
      void load();
    });
  }, [appSettingsState.salesperson_on_bill]);

  // Global POS Hotkeys Listener
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      // The WhatsApp number dialog owns its keystrokes (typing a number, Enter to send).
      if (isWhatsAppDialogOpen) return;
      const code = e.code;
      const keyLower = e.key.toLowerCase();
      const isCmdOrCtrl = e.ctrlKey || e.metaKey;

      // 1. Hardware Barcode Scanner Fast-Keystroke Interceptor (< 45ms per keystroke)
      const now = Date.now();
      const interval = now - lastKeyTimeRef.current;
      lastKeyTimeRef.current = now;

      if (e.key === "Enter" && scanBufferRef.current.length >= 3 && interval < 60) {
        const scanned = scanBufferRef.current;
        scanBufferRef.current = "";
        e.preventDefault();
        e.stopPropagation();
        const { qty, loose, query } = parseBillingEntry(scanned);
        productsStore.findProductByBarcode(query).then(async (matched) => {
          if (matched) {
            await quickScanAddToCart(matched, qty, loose);
          } else {
            setSearchQuery(query);
            if (productEntryStyle === "inline_row") {
              entryProductInputRef.current?.focus();
            } else {
              searchInputRef.current?.focus();
            }
          }
        });
        return;
      }

      if (e.key.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey) {
        if (interval < 45) {
          scanBufferRef.current += e.key;
        } else {
          scanBufferRef.current = e.key;
        }
      } else if (e.key !== "Shift" && e.key !== "Control" && e.key !== "Alt" && e.key !== "Meta") {
        scanBufferRef.current = "";
      }

      // If batch modal is open, let batch modal listeners handle navigation
      if (selectedProductForBatch) {
        if (e.key === "Escape" || e.key === "F1") {
          e.preventDefault();
          closeBatchModal();
        }
        return;
      }

      // If quick edit modal is open
      if (quickEditModal.isOpen) {
        if (e.key === "Escape") {
          e.preventDefault();
          setQuickEditModal({ isOpen: false, type: "discount", line: null });
        }
        return;
      }

      // If bill discount modal is open
      if (isBillDiscountModalOpen) {
        if (e.key === "Escape") {
          e.preventDefault();
          setIsBillDiscountModalOpen(false);
        }
        return;
      }

      // If round off modal is open
      if (isRoundOffModalOpen) {
        if (e.key === "Escape") {
          e.preventDefault();
          setIsRoundOffModalOpen(false);
        }
        return;
      }

      // If shortcuts modal is open
      if (isShortcutsModalOpen) {
        if (e.key === "Escape") {
          e.preventDefault();
          setIsShortcutsModalOpen(false);
        }
        return;
      }

      // If product & batch edit modal is open
      if (selectedLineForProductBatchEdit) {
        if (e.key === "Escape") {
          e.preventDefault();
          setSelectedLineForProductBatchEdit(null);
        }
        return;
      }

      // If diff modal is open, handle diff modal hotkeys (F12, Enter, Escape)
      if (isDiffModalOpen) {
        if (e.key === "Escape") {
          e.preventDefault();
          if (!isFinalizingRef.current) {
            setIsDiffModalOpen(false);
            searchInputRef.current?.focus();
          }
          return;
        }
        if (e.key === "F12" || e.key === "Enter") {
          e.preventDefault();
          handleSaveEditedInvoice();
          return;
        }
        return;
      }

      // If tender modal is open, handle settlement mode keys (1-8, C, U, D, B, Q, W, V, R, F, H, +, Alt+A, T, F12, Enter, Escape)
      if (isTenderModalOpen) {
        if (e.key === "Escape") {
          e.preventDefault();
          if (!isFinalizingRef.current) {
            setIsTenderModalOpen(false);
            setFocusContext("search");
            searchInputRef.current?.focus();
          }
          return;
        }
        if (e.key === "F12" || (isCmdOrCtrl && e.key === "Enter")) {
          e.preventDefault();
          handleFinalizeAndPrint(true);
          return;
        }
        if (isCmdOrCtrl && (keyLower === "s" || code === "KeyS")) {
          e.preventDefault();
          handleFinalizeAndPrint(false);
          return;
        }

        const activeTag = (document.activeElement?.tagName || "").toLowerCase();
        const isTypingField = activeTag === "input" || activeTag === "textarea";

        // The tender buttons are the mode map, and their numbers are positions among the modes
        // this store has enabled. The helper reads the physical key, so macOS Option+2 (`™`)
        // still resolves to the second button (KB-03).
        const configuredModes = companySettingsService.getSettings().payments?.modes;
        const tenderModes = enabledTenderModes(
          configuredModes?.length ? configuredModes : DEFAULT_PAYMENT_MODES
        );
        const pickMode = (evt: KeyboardEvent) => resolveTenderMode(evt, tenderModes);

        if (e.altKey) {
          if (code === "KeyA" || keyLower === "a") {
            e.preventDefault();
            handleAddPaymentLine();
            return;
          }
          if (code === "KeyF" || keyLower === "f") {
            e.preventDefault();
            handleFillRemainder(activeTenderIndex);
            return;
          }
          if (code === "KeyH" || keyLower === "h") {
            e.preventDefault();
            handleSplitHalf();
            return;
          }
          const targetMode = pickMode(e);
          if (targetMode) {
            e.preventDefault();
            if (tenders.length === 1 && tenders[0].amount >= totals.grand_total) {
              handleUpdatePaymentLine(0, { mode: targetMode });
            } else if (tenderCalc.balanceRemaining > 0) {
              handleAddPaymentLine(targetMode);
            } else {
              handleUpdatePaymentLine(activeTenderIndex, { mode: targetMode });
            }
            return;
          }
        }

        if (!isTypingField) {
          const targetMode = pickMode(e);
          if (targetMode) {
            e.preventDefault();
            if (tenders.length === 1 && tenders[0].amount >= totals.grand_total) {
              handleUpdatePaymentLine(0, { mode: targetMode });
            } else if (tenderCalc.balanceRemaining > 0) {
              handleAddPaymentLine(targetMode);
            } else {
              handleUpdatePaymentLine(activeTenderIndex, { mode: targetMode });
            }
            return;
          }
          if (keyLower === "f") {
            e.preventDefault();
            handleFillRemainder(activeTenderIndex);
            return;
          }
          if (keyLower === "h" || keyLower === "s") {
            e.preventDefault();
            handleSplitHalf();
            return;
          }
          if (e.key === "+" || keyLower === "a") {
            e.preventDefault();
            handleAddPaymentLine();
            return;
          }
          if (keyLower === "t" || code === "KeyT") {
            e.preventDefault();
            const sequence: PosPrintFormat[] = ["thermal", "a4", "pdf", "none", "ask"];
            const currentIdx = sequence.indexOf(printFormat);
            const nextFmt = sequence[(currentIdx + 1) % sequence.length];
            setPrintFormat(nextFmt);
            return;
          }
          if (e.key === "Enter") {
            e.preventDefault();
            handleFinalizeAndPrint(true);
            return;
          }
        }
        return;
      }

      // Check if user is currently inside an input/textarea
      const activeEl = document.activeElement;
      const isInputFocused = activeEl && (activeEl.tagName === "INPUT" || activeEl.tagName === "TEXTAREA");

      // --- Bill-Level Global Hotkeys ---

      // F1 or Alt+1: Focus Search/Barcode
      if ((e.key === "F1" && !e.ctrlKey && !e.altKey && !e.shiftKey) || (e.altKey && (e.key === "1" || code === "Digit1" || code === "Numpad1"))) {
        e.preventDefault();
        handleFocusSearch();
        return;
      }

      // Alt+C: Focus Customer Combobox (supports Mac Option key character mapping)
      if (e.altKey && (keyLower === "c" || code === "KeyC")) {
        e.preventDefault();
        customerInputRef.current?.focus();
        return;
      }

      // Alt+M: Focus Customer Mobile
      if (e.altKey && (keyLower === "m" || code === "KeyM")) {
        e.preventDefault();
        customerPhoneInputRef.current?.focus();
        return;
      }

      // Alt+D / Alt+P: pharmacy-only fields. Retail and nursing stores must not
      // have these keys swallowed, so the legacy fallback is gated like the
      // central POS registration.
      if (clinicalShortcutsEnabled) {
        if (e.altKey && !e.shiftKey && (keyLower === "d" || code === "KeyD")) {
          e.preventDefault();
          doctorInputRef.current?.focus();
          return;
        }
        if (e.altKey && !e.shiftKey && (keyLower === "p" || code === "KeyP")) {
          e.preventDefault();
          patientInputRef.current?.focus();
          return;
        }
      }

      // F6: Find / Manage Past Bills
      if (e.key === "F6") {
        e.preventDefault();
        navigate("/bills");
        return;
      }

      // Ctrl+1..3: the whole bill on Cash, UPI or Credit
      if (isCmdOrCtrl && !e.altKey && !e.shiftKey && /^Digit[1-3]$/.test(code) && lines.length > 0 && !editingInvoice) {
        const configured = companySettingsService.getSettings().payments?.modes;
        const enabled = enabledTenderModes(configured?.length ? configured : DEFAULT_PAYMENT_MODES);
        const mode = BAR_TENDER_MODES.filter((m) => enabled.includes(m))[Number(code.slice(-1)) - 1];
        if (mode) {
          e.preventDefault();
          payWholeBillBy(mode);
          return;
        }
      }

      // Ctrl+S: save without printing
      if (isCmdOrCtrl && !e.altKey && !e.shiftKey && code === "KeyS") {
        e.preventDefault();
        checkout(false);
        return;
      }

      // F12 or Ctrl+Enter or Cmd+Enter or Alt+Enter: Save & Print
      if (e.key === "F12" || (isCmdOrCtrl && e.key === "Enter") || (e.altKey && e.key === "Enter")) {
        e.preventDefault();
        if (!e.repeat) checkout();
        return;
      }

      // Alt+F2 / Ctrl+F2 / Cmd+F2 / Shift+F2 / Ctrl+Shift+D / Cmd+Shift+D / Alt+Shift+D / Alt+O: Open Overall Bill Discount Modal
      if (
        (isCmdOrCtrl && e.key === "F2") ||
        (e.shiftKey && e.key === "F2") ||
        (isCmdOrCtrl && e.shiftKey && (keyLower === "d" || code === "KeyD")) ||
        (e.altKey && e.shiftKey && (keyLower === "d" || code === "KeyD")) ||
        (e.altKey && (keyLower === "o" || code === "KeyO")) ||
        (e.altKey && (e.key === "F2" || code === "F2") && (lines.length === 0 || selectedRowIndex === null))
      ) {
        e.preventDefault();
        setIsBillDiscountModalOpen(true);
        return;
      }

      // Alt+R / Ctrl+Shift+R / Cmd+Shift+R / Ctrl+Alt+R: Open Round-Off / Net Payable Modal
      if (
        (e.altKey && (keyLower === "r" || code === "KeyR")) ||
        (isCmdOrCtrl && e.shiftKey && (keyLower === "r" || code === "KeyR")) ||
        (isCmdOrCtrl && e.altKey && (keyLower === "r" || code === "KeyR"))
      ) {
        e.preventDefault();
        setIsRoundOffModalOpen(true);
        return;
      }

      // Ctrl+Shift+C / Cmd+Shift+C: Open Columns Configuration Modal
      if (isCmdOrCtrl && e.shiftKey && (keyLower === "c" || code === "KeyC")) {
        e.preventDefault();
        setIsColumnsModalOpen((prev) => !prev);
        return;
      }

      // Ctrl+N / Cmd+N: Start New Bill
      if (isCmdOrCtrl && (keyLower === "n" || code === "KeyN")) {
        e.preventDefault();
        if (addLineMode === "after_enter" && draftLine) {
          const ok = window.confirm(`Add "${entryDraftProduct?.name || "product"}" to the bill before starting a new bill?`);
          if (ok) {
            commitEntryRow();
          } else {
            setEntryDraftProduct(null);
            setEntryDraftBatch(null);
          }
        }
        cancelEditingMode();
        return;
      }

      // Ctrl+Backspace / Cmd+Backspace: Clear Current Bill with Confirmation
      if (isCmdOrCtrl && e.key === "Backspace") {
        e.preventDefault();
        if (lines.length > 0) {
          const ok = window.confirm("Are you sure you want to clear all items in this bill?");
          if (ok) {
            posCartService.clearCart();
            refreshCartState();
            setSourceQuotation(null);
            showNotification("Bill cleared", "info");
            handleFocusSearch();
          }
        }
        return;
      }

      // Ctrl+Z / Cmd+Z: Undo Delete Line
      if (isCmdOrCtrl && (keyLower === "z" || code === "KeyZ")) {
        if (undoDeleteBuffer) {
          e.preventDefault();
          handleUndoDelete();
          return;
        }
      }

      // ?: Open Keyboard Shortcuts Cheatsheet
      if (e.key === "?" && !isInputFocused) {
        e.preventDefault();
        setIsShortcutsModalOpen(true);
        return;
      }

      // --- Grid Row-Level Actions ---

      // When search input is active:
      if (activeEl === searchInputRef.current) {
        if (e.key === "ArrowDown" && searchResults.length === 0 && lines.length > 0) {
          e.preventDefault();
          handleSelectRow(0);
          return;
        }
        if (isCmdOrCtrl && e.key === "ArrowDown" && lines.length > 0) {
          e.preventDefault();
          handleSelectRow(0);
          return;
        }
      }

      // If no row is selected and not in an input, ArrowDown selects row 0
      if (selectedRowIndex === null && lines.length > 0 && !isInputFocused) {
        if (e.key === "ArrowDown") {
          e.preventDefault();
          handleSelectRow(0);
          return;
        }
      }

      // Global Item-level shortcuts (Alt+F2 for item discount, F3 for item rate)
      const isItemDiscountKey =
        (e.altKey && (e.key === "F2" || code === "F2")) ||
        (e.altKey && (e.key === "2" || code === "Digit2" || code === "Numpad2")) ||
        (isCmdOrCtrl && e.shiftKey && (keyLower === "i" || code === "KeyI"));

      const isItemRateKey =
        (e.key === "F3" && !e.ctrlKey && !e.metaKey && !e.shiftKey) ||
        (e.altKey && (e.key === "3" || code === "Digit3" || code === "Numpad3")) ||
        (isCmdOrCtrl && e.shiftKey && (keyLower === "p" || code === "KeyP"));

      if (isItemDiscountKey && lines.length > 0) {
        e.preventDefault();
        const targetIdx = selectedRowIndex !== null && selectedRowIndex >= 0 && selectedRowIndex < lines.length
          ? selectedRowIndex
          : 0;
        handleSelectRow(targetIdx);
        handleQuickDiscount(lines[targetIdx]);
        return;
      }

      if (isItemRateKey && lines.length > 0) {
        e.preventDefault();
        const targetIdx = selectedRowIndex !== null && selectedRowIndex >= 0 && selectedRowIndex < lines.length
          ? selectedRowIndex
          : 0;
        handleSelectRow(targetIdx);
        handleQuickRate(lines[targetIdx]);
        return;
      }

      // When a row is selected in the grid:
      if (selectedRowIndex !== null && selectedRowIndex >= 0 && selectedRowIndex < lines.length) {
        // Alt+ArrowUp / Alt+ArrowDown: Reorder Lines
        if (e.altKey && (e.key === "ArrowUp" || code === "ArrowUp")) {
          e.preventDefault();
          handleMoveLine("up");
          return;
        }
        if (e.altKey && (e.key === "ArrowDown" || code === "ArrowDown")) {
          e.preventDefault();
          handleMoveLine("down");
          return;
        }

        // Ctrl+ArrowDown / Cmd+ArrowDown: Jump to next row's Qty field
        if (isCmdOrCtrl && e.key === "ArrowDown") {
          e.preventDefault();
          const nextIdx = Math.min(lines.length - 1, selectedRowIndex + 1);
          handleSelectRow(nextIdx);
          const nextLine = lines[nextIdx];
          const el = (document.getElementById(`qty-input-${nextLine.id}-pack`) ||
            document.getElementById(`qty-input-${nextLine.id}`)) as HTMLInputElement | null;
          el?.focus();
          el?.select();
          setFocusContext("cell_edit");
          return;
        }

        // Ctrl+ArrowUp / Cmd+ArrowUp: Jump to prev row's Qty field (or search if row 0)
        if (isCmdOrCtrl && e.key === "ArrowUp") {
          e.preventDefault();
          if (selectedRowIndex === 0) {
            handleFocusSearch();
          } else {
            const prevIdx = selectedRowIndex - 1;
            handleSelectRow(prevIdx);
            const prevLine = lines[prevIdx];
            const el = (document.getElementById(`qty-input-${prevLine.id}-pack`) ||
              document.getElementById(`qty-input-${prevLine.id}`)) as HTMLInputElement | null;
            el?.focus();
            el?.select();
            setFocusContext("cell_edit");
          }
          return;
        }

        // Delete or Ctrl+D / Cmd+D: Delete Line
        if ((isCmdOrCtrl && (keyLower === "d" || code === "KeyD")) || (e.key === "Delete" && !isInputFocused)) {
          e.preventDefault();
          handleDeleteSelectedLine();
          return;
        }

        // Ctrl+B / Cmd+B: Change Batch
        if (isCmdOrCtrl && (keyLower === "b" || code === "KeyB")) {
          e.preventDefault();
          handleOpenBatchForSelectedLine();
          return;
        }

        // Ctrl+U / Cmd+U: Toggle Unit Rate / Pack Rate
        if (isCmdOrCtrl && (keyLower === "u" || code === "KeyU")) {
          e.preventDefault();
          handleToggleUnitRateForSelectedLine();
          return;
        }

        // Ctrl+E / Cmd+E: Edit Unit Conversion
        if (isCmdOrCtrl && (keyLower === "e" || code === "KeyE")) {
          e.preventDefault();
          setSelectedLineForConversion(lines[selectedRowIndex]);
          return;
        }

        // If not typing in an input: ArrowUp / ArrowDown moves between rows
        if (!isInputFocused) {
          if (e.key === "ArrowDown") {
            e.preventDefault();
            if (selectedRowIndex === lines.length - 1 && productEntryStyle === "inline_row") {
              handleFocusSearch();
            } else {
              handleSelectRow(Math.min(lines.length - 1, selectedRowIndex + 1));
            }
            return;
          }
          if (e.key === "ArrowUp") {
            e.preventDefault();
            if (selectedRowIndex === 0) {
              handleFocusSearch();
            } else {
              handleSelectRow(selectedRowIndex - 1);
            }
            return;
          }
          if (e.key === "Enter") {
            e.preventDefault();
            const activeLine = lines[selectedRowIndex];
            const el = (document.getElementById(`qty-input-${activeLine.id}-pack`) ||
              document.getElementById(`qty-input-${activeLine.id}`)) as HTMLInputElement | null;
            el?.focus();
            el?.select();
            setFocusContext("cell_edit");
            return;
          }
        }
      } else if (lines.length > 0 && isCmdOrCtrl && (keyLower === "d" || code === "KeyD")) {
        // If user presses Ctrl+D with items in cart but no specific row selected, delete the last line
        e.preventDefault();
        handleDeleteSelectedLine(lines.length - 1);
        return;
      }

      // Escape: Close dropdowns / cancel edit safely without exiting fullscreen
      if (e.key === "Escape") {
        if (searchResults.length > 0) {
          e.preventDefault();
          setSearchResults([]);
          return;
        }
        if (justAddedLineId) {
          e.preventDefault();
          removeLine(justAddedLineId);
          setJustAddedLineId(null);
          handleFocusSearch();
          return;
        }
        if (entryDraftProduct) {
          e.preventDefault();
          setEntryDraftProduct(null);
          setEntryDraftBatch(null);
          handleFocusSearch();
          return;
        }
        if (selectedRowIndex !== null) {
          e.preventDefault();
          handleFocusSearch();
          return;
        }
      }
    };

    const handleOpenColumnsModal = () => setIsColumnsModalOpen(true);
    const handleApplyPresetEvent = (e: any) => {
      if (e.detail?.presetId) {
        companySettingsService.applyBillingPreset(e.detail.presetId).then((res) => {
          setPosColumns([...res.columns]);
          setPosHeaders([...res.headerFields]);
          showNotification(`Switched preset to ${e.detail.presetId.toUpperCase()}`);
        });
      }
    };

    window.addEventListener("keydown", handleKeyDown);
    window.addEventListener("open-billing-columns-modal", handleOpenColumnsModal);
    window.addEventListener("apply-billing-preset", handleApplyPresetEvent);

    return () => {
      window.removeEventListener("keydown", handleKeyDown);
      window.removeEventListener("open-billing-columns-modal", handleOpenColumnsModal);
      window.removeEventListener("apply-billing-preset", handleApplyPresetEvent);
    };
  }, [
    isTenderModalOpen,
    isWhatsAppDialogOpen,
    isRecallModalOpen,
    isOrderRecallOpen,
    isDiffModalOpen,
    isColumnsModalOpen,
    selectedProductForBatch,
    searchResults.length,
    lines,
    selectedRowIndex,
    undoDeleteBuffer,
    isShortcutsModalOpen,
    isBillDiscountModalOpen,
    isRoundOffModalOpen,
    quickEditModal.isOpen,
    focusContext,
    editingInvoice,
    originalInvoiceItems,
    totals.grand_total,
    // The settlement keys read the tender lines: without these the listener kept the lines from
    // when the modal opened, so Option+2 after typing cash 50 saw a fully paid bill and switched
    // the cash line to UPI instead of adding one (KB-03).
    tenders,
    tenderCalc,
    activeTenderIndex,
    printFormat,
    approvalPrompt,
    pharmacistPrompt,
  ]);

  // Central shortcut registrations for the POS screen. Screen scope wins over
  // the global shell, and the whole set is disabled while an overlay is open so
  // modals/preview/login keep their own keys.
  const shortcutBlockedRef = useRef(false);
  shortcutBlockedRef.current =
    isTenderModalOpen ||
    isRecallModalOpen ||
    isOrderRecallOpen ||
    isDiffModalOpen ||
    isColumnsModalOpen ||
    Boolean(selectedProductForBatch) ||
    isShortcutsModalOpen ||
    quickEditModal.isOpen ||
    Boolean(selectedLineForConversion) ||
    Boolean(newBatch) ||
    isBillDiscountModalOpen ||
    isRoundOffModalOpen ||
    Boolean(selectedLineForProductBatchEdit) ||
    isTaxOverrideModalOpen ||
    previewModalState.isOpen;

  const clinicalShortcutsEnabled = isClinicalSupported(appSettingsState.store_type);

  const shortcutHandlersRef = useRef<Partial<Record<ShortcutAction, ShortcutHandler>>>({});
  shortcutHandlersRef.current = {
    holdBill: () => {
      handleHoldBill();
      return true;
    },
    recallBill: () => {
      openRecallModal();
      return true;
    },
    checkout: () => {
      checkout();
      return true;
    },
    focusEntry: () => {
      handleFocusSearch();
      return true;
    },
    focusCustomer: () => {
      customerInputRef.current?.focus();
      return true;
    },
    focusMobile: () => {
      customerPhoneInputRef.current?.focus();
      return true;
    },
    focusDoctor: () => {
      if (!clinicalShortcutsEnabled) return false;
      doctorInputRef.current?.focus();
      return true;
    },
    focusPatient: () => {
      if (!clinicalShortcutsEnabled) return false;
      patientInputRef.current?.focus();
      return true;
    },
    focusSalesperson: () => {
      // `off` is the owner saying this store keeps no salesperson column, so
      // the chord belongs to whatever else wants the key.
      if (appSettingsState.salesperson_on_bill === "off") return false;
      salespersonInputRef.current?.focus();
      return true;
    },
    billDiscount: () => {
      const target = selectedRowIndex !== null ? lines[selectedRowIndex] : undefined;
      if (target) {
        handleQuickDiscount(target);
      } else {
        setIsBillDiscountModalOpen(true);
      }
      return true;
    },
    lineDiscount: () => {
      if (lines.length === 0) return false;
      const index = selectedRowIndex !== null && selectedRowIndex >= 0 && selectedRowIndex < lines.length
        ? selectedRowIndex
        : lines.length - 1;
      handleSelectRow(index);
      const cell = document.getElementById(`disc-input-${lines[index].id}`) as HTMLElement | null;
      if (cell) {
        cell.focus();
        return true;
      }
      handleQuickDiscount(lines[index]);
      return true;
    },
    roundOff: () => {
      setIsRoundOffModalOpen(true);
      return true;
    },
    batchEdit: () => {
      // Entry row first: edit the product/batch the cashier is about to add.
      if (entryDraftProduct) {
        setSelectedProductForBatch(entryDraftProduct);
        productsStore.getBatchesForProduct(entryDraftProduct.id, false).then((b) => {
          setProductBatches(b);
        });
        return true;
      }
      if (selectedRowIndex === null || selectedRowIndex < 0 || selectedRowIndex >= lines.length) {
        return false;
      }
      setSelectedLineForProductBatchEdit(lines[selectedRowIndex]);
      return true;
    },
    rateEdit: () => {
      if (lines.length === 0) return false;
      const index = selectedRowIndex !== null && selectedRowIndex >= 0 && selectedRowIndex < lines.length
        ? selectedRowIndex
        : lines.length - 1;
      handleSelectRow(index);
      handleQuickRate(lines[index]);
      return true;
    },
    columns: () => {
      setIsColumnsModalOpen((prev) => !prev);
      return true;
    },
    newBill: () => {
      if (addLineMode === "after_enter" && draftLine) {
        const ok = window.confirm(`Add "${entryDraftProduct?.name || "product"}" to the bill before starting a new bill?`);
        if (ok) {
          commitEntryRow();
        } else {
          setEntryDraftProduct(null);
          setEntryDraftBatch(null);
        }
      }
      cancelEditingMode();
      return true;
    },
    clearCart: () => {
      if (lines.length === 0) return false;
      if (window.confirm("Are you sure you want to clear all items in this bill?")) {
        posCartService.clearCart();
        refreshCartState();
        setSourceQuotation(null);
        showNotification("Bill cleared", "info");
        handleFocusSearch();
      }
      return true;
    },
    undo: () => {
      if (!undoDeleteBuffer) return false;
      handleUndoDelete();
      return true;
    },
    deleteLine: () => {
      if (selectedRowIndex === null) return false;
      handleDeleteSelectedLine();
      return true;
    },
    batchPicker: () => {
      if (selectedRowIndex === null) return false;
      handleOpenBatchForSelectedLine();
      return true;
    },
    toggleUnitRate: () => {
      if (selectedRowIndex === null) return false;
      handleToggleUnitRateForSelectedLine();
      return true;
    },
    packaging: () => {
      if (selectedRowIndex === null) return false;
      setSelectedLineForConversion(lines[selectedRowIndex]);
      return true;
    },
    moveLineUp: () => {
      if (selectedRowIndex === null) return false;
      handleMoveLine("up");
      return true;
    },
    moveLineDown: () => {
      if (selectedRowIndex === null) return false;
      handleMoveLine("down");
      return true;
    },
  };

  useEffect(() => {
    const actions = Object.keys(shortcutHandlersRef.current) as ShortcutAction[];
    const handlers: Partial<Record<ShortcutAction, ShortcutHandler>> = {};
    for (const action of actions) {
      handlers[action] = (event) => shortcutHandlersRef.current[action]?.(event) ?? false;
    }
    return shortcutDispatcher.register({
      id: "pos-main",
      scope: "pos",
      isActive: () => !shortcutBlockedRef.current,
      handlers,
    });
  }, []);

  // Invoice edit is its own scope so Ctrl+Q cannot collide with POS keys.
  useEffect(() => {
    return shortcutDispatcher.register({
      id: "pos-invoice-edit",
      scope: "edit",
      isActive: () => Boolean(editingInvoice) && !shortcutBlockedRef.current,
      handlers: {
        cancelEdit: () => {
          if (lines.length > 0 && !window.confirm("Discard changes and release the edit lock?")) {
            return true;
          }
          cancelEditingMode();
          return true;
        },
      },
    });
  }, [editingInvoice, lines.length]);

  const applyCustomerTaxJurisdiction = (gstin: string, placeOfSupply?: string) => {
    const settings = companySettingsService.getSettings();
    const homeState = (settings.state_code || "32").trim();
    const clean = gstin.trim().toUpperCase();
    const fromGstin = isValidGstin(clean) ? clean.slice(0, 2) : "";
    const fromPos = (placeOfSupply || "").slice(0, 2);
    const custState = fromGstin || (/^\d{2}$/.test(fromPos) ? fromPos : homeState);
    posCartService.setIsInterState(custState !== homeState);
  };

  const handleCustomerGstinChange = (raw: string) => {
    const value = raw.toUpperCase().replace(/\s+/g, "");
    setCustomerGstin(value);
    applyCustomerTaxJurisdiction(value, selectedCustomer?.place_of_supply);
  };

  const handleCustomerPhoneChange = async (newPhone: string) => {
    setCustomerPhone(newPhone);
    const clean = normalizeIndianPhone(newPhone);
    if (clean.length === 10) {
      const match = await partiesStore.findCustomerByPhone(clean);
      if (match) {
        setSelectedCustomer(match);
        setCustomerName(match.name);
        setCustomerGstin(match.gstin || "");
        posCartService.setCustomer(match.id, match.name, match.gstin || "", match.place_of_supply || "", match.phone);
        applyCustomerTaxJurisdiction(match.gstin || "", match.place_of_supply);
        showNotification(`Matched customer: ${match.name}`);
      }
    }
  };

  // When batch modal opens: focus inside the modal and highlight earliest expiry (row 0)
  useEffect(() => {
    if (selectedProductForBatch) {
      setSelectedBatchIndex(0);
      const timer = setTimeout(() => {
        batchListRef.current?.focus();
      }, 50);
      return () => clearTimeout(timer);
    }
  }, [selectedProductForBatch]);

  // Keep highlighted batch row scrolled into view within the modal list
  useEffect(() => {
    if (selectedProductForBatch && batchListRef.current) {
      const activeEl = batchListRef.current.children[selectedBatchIndex] as HTMLElement | undefined;
      activeEl?.scrollIntoView({ block: "nearest" });
    }
  }, [selectedBatchIndex, selectedProductForBatch]);

  // Batch modal keyboard navigation: Up/Down arrow wrap around, Enter selects, Esc closes
  useEffect(() => {
    if (!selectedProductForBatch) return;

    const handleBatchKeyDown = (e: KeyboardEvent) => {
      if (e.key === "ArrowDown") {
        e.preventDefault();
        e.stopPropagation();
        if (productBatches.length > 0) {
          setSelectedBatchIndex((prev) => (prev + 1) % productBatches.length);
        }
      } else if (e.key === "ArrowUp") {
        e.preventDefault();
        e.stopPropagation();
        if (productBatches.length > 0) {
          setSelectedBatchIndex((prev) => (prev - 1 + productBatches.length) % productBatches.length);
        }
      } else if (e.key === "Enter") {
        e.preventDefault();
        e.stopPropagation();
        const highlightedBatch = productBatches[selectedBatchIndex];
        if (highlightedBatch) {
          addBatchToCart(highlightedBatch);
        }
      } else if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        closeBatchModal();
      }
    };

    window.addEventListener("keydown", handleBatchKeyDown, true);
    return () => {
      window.removeEventListener("keydown", handleBatchKeyDown, true);
    };
  }, [selectedProductForBatch, productBatches, selectedBatchIndex]);

  // Search products when query changes
  useEffect(() => {
    const { query } = parseBillingEntry(searchQuery);
    if (!query) {
      setSearchResults([]);
      setSearchOpen(false);
      return;
    }

    const timer = setTimeout(async () => {
      const results = await productsStore.searchProducts(query);
      setSearchResults(results);
      setSelectedSearchIndex(0);
      updateDropdownPosition();
    }, 150);

    return () => clearTimeout(timer);
  }, [searchQuery]);

  // Keep dropdown positioned properly during window resize/scroll and handle outside click
  useEffect(() => {
    const handleScrollOrResize = () => {
      if (searchResults.length > 0) {
        updateDropdownPosition();
      }
    };

    window.addEventListener("resize", handleScrollOrResize);
    window.addEventListener("scroll", handleScrollOrResize, true);

    const handleClickOutside = (e: MouseEvent) => {
      const target = e.target as Node;
      if (
        searchInputRef.current &&
        !searchInputRef.current.contains(target) &&
        dropdownRef.current &&
        !dropdownRef.current.contains(target)
      ) {
        setSearchResults([]);
        setSearchOpen(false);
      }
    };

    document.addEventListener("mousedown", handleClickOutside);

    return () => {
      window.removeEventListener("resize", handleScrollOrResize);
      window.removeEventListener("scroll", handleScrollOrResize, true);
      document.removeEventListener("mousedown", handleClickOutside);
    };
  }, [searchResults.length]);

  // Resolve customer-specific negotiated pricing whenever the billed customer changes
  useEffect(() => {
    const customerId = String(selectedCustomer?.id || "");
    if (!customerId) {
      setActivePriceList(null);
      return;
    }
    let cancelled = false;
    priceListService
      .resolveForCustomer(customerId)
      .then((resolved) => {
        if (cancelled) return;
        posCartService.setPriceListPricing(resolved?.list?.name || null, resolved?.items || []);
        setActivePriceList(resolved?.list?.name || null);
        refreshCartState();
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [selectedCustomer?.id]);

  // Auto-scroll selected search result item into view
  useEffect(() => {
    if (searchResults.length > 0 && dropdownRef.current) {
      const activeEl = dropdownRef.current.children[selectedSearchIndex] as HTMLElement | undefined;
      activeEl?.scrollIntoView({ block: "nearest" });
    }
  }, [selectedSearchIndex, searchResults]);

  const notificationTimer = useRef<number | undefined>(undefined);
  const showNotification = (
    message: string,
    type: "success" | "error" | "info" | "warning" = "success",
    actions?: NotificationAction[]
  ) => {
    setNotification({ message, type, actions });
    // A newer message must not be taken down by the older one's clock.
    window.clearTimeout(notificationTimer.current);
    const needsReading = type === "error" || type === "warning" || Boolean(actions?.length);
    notificationTimer.current = window.setTimeout(() => setNotification(null), needsReading ? 8000 : 4000);
  };

  /** Arrow keys leaving the search box land in that line's quantity cell. */
  const enterLineFromSearch = (idx: number) => {
    handleSelectRow(idx);
    document.getElementById(`qty-input-${lines[idx].id}-pack`)?.focus();
  };

  const handleBarcodeOrEnter = async (e: React.KeyboardEvent<HTMLInputElement>) => {
    // Kept from the page's shortcut listener, which would move on by a second row.
    if (e.key === "ArrowDown" || e.key === "ArrowUp") e.stopPropagation();

    if (e.key === "ArrowDown") {
      e.preventDefault();
      if (searchResults.length > 0) {
        setSelectedSearchIndex((prev) => (prev < searchResults.length - 1 ? prev + 1 : prev));
      } else if (lines.length > 0 && productEntryStyle === "search_bar") {
        enterLineFromSearch(0);
      }
      return;
    }

    if (e.key === "ArrowUp") {
      e.preventDefault();
      if (searchResults.length > 0) {
        setSelectedSearchIndex((prev) => (prev > 0 ? prev - 1 : 0));
      } else if (productEntryStyle === "inline_row" && lines.length > 0) {
        enterLineFromSearch(lines.length - 1);
      }
      return;
    }

    if (e.key === "Escape") {
      e.preventDefault();
      if (searchResults.length > 0 || (searchOpen && !entryDraftProduct)) {
        setSearchResults([]);
        setSearchOpen(false);
        return;
      }
      if (entryDraftProduct) {
        setEntryDraftProduct(null);
        setEntryDraftBatch(null);
        setEntryPacks(1);
        setEntryLoose(0);
        setEntryRate("");
        setEntryDiscount("");
        return;
      }
    }

    if (e.key === "Enter") {
      e.preventDefault();
      const raw = searchQuery.trim();
      if (!raw) return;

      const { qty, loose, query } = parseBillingEntry(raw);

      // 1. First check if input matches exact barcode
      const productByBarcode = await productsStore.findProductByBarcode(query);
      if (productByBarcode) {
        if (!(await selectProductAndAddToCart(productByBarcode, qty, loose))) return;
        setSearchQuery("");
        setSearchResults([]);
        return;
      }

      // 2. Otherwise pick selected or first matching search result if available
      if (searchResults.length > 0) {
        const itemToSelect = searchResults[selectedSearchIndex] || searchResults[0];
        if (!(await selectProductAndAddToCart(itemToSelect, qty, loose))) return;
        setSearchQuery("");
        setSearchResults([]);
      } else if (query.length > 0) {
        const found = await productsStore.searchProducts(query);
        if (found.length > 0) {
          if (!(await selectProductAndAddToCart(found[0], qty, loose))) return;
          setSearchQuery("");
          setSearchResults([]);
        } else if (canQuickAddProduct) {
          // PRD-02: Enter on an unknown name opens the same quick-add the
          // purchase screen has, with what the cashier typed already filled in.
          openProductQuickAdd(query);
        } else {
          showNotification(`No product matches "${query}".`, "warning");
        }
      }
    }
  };

  /** A loose quantity is refused, not quietly billed as packs, for a product sold in packs only. */
  const refuseLoose = (product: ProductItem, loose: number) => {
    if (!loose || canSellLoose(product)) return false;
    showNotification(`${product.name} is not sold loose.`, "warning");
    return true;
  };

  const quickScanAddToCart = async (product: ProductItem, qty = 1, looseQty = 0) => {
    if (refuseLoose(product, looseQty)) return;
    const batches = await productsStore.getBatchesForProduct(product.id, false);
    const unexpired = batches.filter((b) => !isBatchExpired(b.expiry_date));
    const targetBatch = unexpired[0] || batches[0];
    let added = { packs: qty, loose: looseQty };
    if (targetBatch) {
      added = billQuantity(product, targetBatch, qty, looseQty);
      posCartService.addProductToCart(product, targetBatch, added.packs, added.loose);
    } else {
      const adhoc: ProductBatch = {
        id: `batch_adhoc_${product.id}_${Date.now()}`,
        product_id: product.id,
        batch_no: "NO_BATCH",
        expiry_date: "",
        stock_qty: 0,
        mrp: product.mrp,
        selling_rate: product.sel_rate,
        purchase_rate: product.sel_rate * 0.7,
      };
      added = billQuantity(product, adhoc, qty, looseQty);
      posCartService.addProductToCart(product, adhoc, added.packs, added.loose, { isAdhocBatch: true });
    }
    refreshCartState();
    setAriaAnnouncement(`Scanned & added ${product.name}, Quantity ${quantityText(added.packs, added.loose)}. Total: ₹${posCartService.getTotals().grand_total.toFixed(2)}`);
    setSearchQuery("");
    setSearchResults([]);
    setEntryDraftProduct(null);
    setEntryDraftBatch(null);
    setJustAddedLineId(null);
    setTimeout(() => {
      if (productEntryStyle === "inline_row") {
        entryProductInputRef.current?.focus();
      } else {
        searchInputRef.current?.focus();
      }
    }, 40);
  };

  const canQuickAddProduct = counterSessionService.allowsModule("masters");

  // PRD-02: a cashier who searched a product that does not exist yet can name it
  // and start billing straight away, without leaving the counter.
  const openProductQuickAdd = (name: string) => {
    setSearchResults([]);
    setSearchOpen(false);
    setQuickAddProductName(name);
  };

  const handleQuickProductCreated = async (product: ProductItem) => {
    await quickScanAddToCart(product, 1);
    showNotification(`${product.name} created and added to the bill.`, "success");
  };

  const handleSelectProductForEntryRow = async (product: ProductItem, prefixQty = 1, prefixLoose = 0) => {
    const batches = await productsStore.getBatchesForProduct(product.id, false);
    const allowSellingOutOfStock = companySettingsService.getSettings().inventory?.allowSellingOutOfStock || "always";

    setSearchQuery("");
    setSearchResults([]);

    if (batches.length === 0) {
      if (allowSellingOutOfStock === "never") {
        showNotification(`No stock batches available for ${product.name} (Selling out-of-stock is disabled)`, "error");
        return;
      }

      // Ad-hoc batch on the fly
      const adhocBatch: ProductBatch = {
        id: `batch_adhoc_${product.id}_${Date.now()}`,
        product_id: product.id,
        batch_no: "NO_BATCH",
        expiry_date: "",
        stock_qty: 0,
        mrp: product.mrp,
        selling_rate: product.sel_rate,
        purchase_rate: product.sel_rate * 0.7,
      };

      if (addLineMode === "immediate") {
        const { packs, loose } = billQuantity(product, adhocBatch, prefixQty, prefixLoose);
        const res = posCartService.addProductToCart(product, adhocBatch, packs, loose, {
          isAdhocBatch: true,
        });
        refreshCartState();
        setAriaAnnouncement(
          `Added ${product.name}, Quantity ${quantityText(packs, loose)}. Total: ₹${posCartService.getTotals().grand_total.toFixed(2)}`
        );
        if (res.line) {
          setJustAddedLineId(res.line.id);
          const newLines = posCartService.getLines();
          const targetIdx = newLines.findIndex((l) => l.id === res.line!.id);
          setSelectedRowIndex(targetIdx >= 0 ? targetIdx : newLines.length - 1);
          setFocusContext("cell_edit");
          setTimeout(() => {
            const el = (document.getElementById(`qty-input-${res.line!.id}-pack`) ||
              document.getElementById(`qty-input-${res.line!.id}`)) as HTMLInputElement | null;
            if (el) {
              el.focus();
              el.select();
            }
          }, 40);
        }
        return;
      }

      setEntryDraftProduct(product);
      setEntryDraftBatch(adhocBatch);
      const typed = billQuantity(product, adhocBatch, prefixQty, prefixLoose);
      setEntryPacks(typed.packs);
      setEntryLoose(typed.loose);
      setEntryRate(product.sel_rate || product.mrp);
      setEntryDiscount(0);
      setEntryRateBasis("sel_rate");
      setFocusContext("cell_edit");
      setTimeout(() => {
        entryPackInputRef.current?.focus();
        entryPackInputRef.current?.select();
      }, 50);
      return;
    }

    const unexpiredBatches = batches.filter((b) => !isBatchExpired(b.expiry_date));

    // If only 1 batch, auto-select batch and advance to Quantity
    if (batches.length === 1 && unexpiredBatches.length === 1) {
      const b = batches[0];
      const isOutOfStock = (b.stock_qty || 0) <= 0;

      if (isOutOfStock && allowSellingOutOfStock === "never") {
        showNotification(`Batch ${b.batch_no} is out of stock`, "error");
        return;
      }

      if (isOutOfStock && allowSellingOutOfStock === "ask") {
        const confirmed = window.confirm(`Batch ${b.batch_no} is out of stock (0 available). Add anyway?`);
        if (!confirmed) return;
      }

      if (addLineMode === "immediate") {
        const { packs, loose } = billQuantity(product, b, prefixQty, prefixLoose);
        const res = posCartService.addProductToCart(product, b, packs, loose);
        refreshCartState();
        setAriaAnnouncement(
          `Added ${product.name}, Quantity ${quantityText(packs, loose)}. Total: ₹${posCartService.getTotals().grand_total.toFixed(2)}`
        );
        if (res.line) {
          setJustAddedLineId(res.line.id);
          const newLines = posCartService.getLines();
          const targetIdx = newLines.findIndex((l) => l.id === res.line!.id);
          setSelectedRowIndex(targetIdx >= 0 ? targetIdx : newLines.length - 1);
          setFocusContext("cell_edit");
          setTimeout(() => {
            const el = (document.getElementById(`qty-input-${res.line!.id}-pack`) ||
              document.getElementById(`qty-input-${res.line!.id}`)) as HTMLInputElement | null;
            if (el) {
              el.focus();
              el.select();
            }
          }, 40);
        }
        return;
      }

      setEntryDraftProduct(product);
      setEntryDraftBatch(b);
      const typed = billQuantity(product, b, prefixQty, prefixLoose);
      setEntryPacks(typed.packs);
      setEntryLoose(typed.loose);
      setEntryRate(b.selling_rate || product.sel_rate || product.mrp);
      setEntryDiscount(0);
      setEntryRateBasis("sel_rate");
      setFocusContext("cell_edit");
      setTimeout(() => {
        entryPackInputRef.current?.focus();
        entryPackInputRef.current?.select();
      }, 50);
    } else {
      // Multiple batches: display FEFO batch picker
      setSelectedProductForBatch(product);
      setProductBatches(batches);
      setSelectedBatchIndex(0);
      setPendingPrefixQty(prefixQty);
      setPendingPrefixLoose(prefixLoose);
    }
  };

  const commitEntryRow = () => {
    if (!entryDraftProduct || !entryDraftBatch) return;
    const packs = Math.max(0, Number(entryPacks) || 0);
    const loose = Math.max(0, Number(entryLoose) || 0);
    if (packs === 0 && loose === 0) {
      showNotification("Quantity must be at least 1", "warning");
      entryPackInputRef.current?.focus();
      return;
    }

    const customPrice = entryRate !== "" && !isNaN(Number(entryRate)) ? Number(entryRate) : undefined;
    const res = posCartService.addProductToCart(
      entryDraftProduct,
      entryDraftBatch,
      packs,
      loose,
      {
        isAdhocBatch: entryDraftBatch.batch_no === "NO_BATCH",
      }
    );

    if (customPrice !== undefined && res.line) {
      posCartService.updateLinePrice(res.line.id, customPrice, entryRateBasis);
    }

    const freePacks = Math.max(0, Number(entryFreePacks) || 0);
    const freeLoose = Math.max(0, Number(entryFreeLoose) || 0);
    if ((freePacks > 0 || freeLoose > 0) && res.line) {
      posCartService.updateLineFreeQuantity(res.line.id, freePacks, freeLoose);
    }

    if (entryDiscount && Number(entryDiscount) > 0 && res.line) {
      posCartService.updateLineDiscount(res.line.id, Number(entryDiscount), 0);
    }

    refreshCartState();
    setAriaAnnouncement(
      `Added ${entryDraftProduct.name}, Quantity ${packs}${loose > 0 ? ` + ${loose} loose` : ""}. Total: ₹${posCartService.getTotals().grand_total.toFixed(2)}`
    );

    // Reset entry row
    setEntryDraftProduct(null);
    setEntryDraftBatch(null);
    setEntryPacks(1);
    setEntryLoose(0);
    setEntryFreePacks(0);
    setEntryFreeLoose(0);
    setEntryRate("");
    setEntryDiscount("");
    setSearchQuery("");
    setSearchResults([]);

    // Keep focus in the Product cell of the entry row!
    setTimeout(() => {
      entryProductInputRef.current?.focus();
    }, 40);
  };

  const selectProductAndAddToCart = async (product: ProductItem, prefixQty = 1, prefixLoose = 0): Promise<boolean> => {
    if (refuseLoose(product, prefixLoose)) return false;
    if (productEntryStyle === "inline_row") {
      await handleSelectProductForEntryRow(product, prefixQty, prefixLoose);
      return true;
    }

    // Retrieve all batches in FEFO order (including out-of-stock batches)
    const batches = await productsStore.getBatchesForProduct(product.id, false);
    const appSettings = companySettingsService.getSettings();
    const allowSellingOutOfStock = appSettings.inventory?.allowSellingOutOfStock || "always";

    if (batches.length === 0) {
      if (allowSellingOutOfStock === "never") {
        showNotification(`No stock batches available for ${product.name} (Selling out-of-stock is disabled)`, "error");
        return true;
      }

      // Ad-hoc batch on the fly
      const adhocBatch: ProductBatch = {
        id: `batch_adhoc_${product.id}_${Date.now()}`,
        product_id: product.id,
        batch_no: "NO_BATCH",
        expiry_date: "",
        stock_qty: 0,
        mrp: product.mrp,
        selling_rate: product.sel_rate,
        purchase_rate: product.sel_rate * 0.7,
      };

      const { packs, loose } = billQuantity(product, adhocBatch, prefixQty, prefixLoose);
      const res = posCartService.addProductToCart(product, adhocBatch, packs, loose, { isAdhocBatch: true });
      refreshCartState();
      setSearchQuery("");
      setSearchResults([]);
      if (res.line) {
        const newLines = posCartService.getLines();
        const newIdx = newLines.findIndex((l) => l.id === res.line!.id);
        const targetIdx = newIdx >= 0 ? newIdx : newLines.length - 1;
        setSelectedRowIndex(targetIdx);
        setFocusContext("cell_edit");
        searchInputRef.current?.blur();
        setTimeout(() => {
          const el = (document.getElementById(`qty-input-${res.line!.id}-pack`) ||
            document.getElementById(`qty-input-${res.line!.id}`)) as HTMLInputElement | null;
          if (el) {
            el.focus();
            el.select();
          }
        }, 50);
      }
      setAriaAnnouncement(`Added ${product.name}, Quantity ${quantityText(packs, loose)}. Total: ₹${posCartService.getTotals().grand_total.toFixed(2)}`);
      if (appSettings.inventory?.warnOnNegativeStock ?? true) {
        showNotification(`${product.name} added without existing batch (Stock 0)`, "info");
      }
      return true;
    }

    const unexpiredBatches = batches.filter((b) => !isBatchExpired(b.expiry_date));

    if (batches.length === 1 && unexpiredBatches.length === 1) {
      const b = batches[0];
      const isOutOfStock = (b.stock_qty || 0) <= 0;

      if (isOutOfStock && allowSellingOutOfStock === "never") {
        showNotification(`Batch ${b.batch_no} is out of stock`, "error");
        return true;
      }

      if (isOutOfStock && allowSellingOutOfStock === "ask") {
        const confirmed = window.confirm(`Batch ${b.batch_no} is out of stock (0 available). Add anyway?`);
        if (!confirmed) return true;
      }

      const { packs, loose } = billQuantity(product, b, prefixQty, prefixLoose);
      const res = posCartService.addProductToCart(product, b, packs, loose);
      refreshCartState();
      setSearchQuery("");
      setSearchResults([]);
      if (res.line) {
        const newLines = posCartService.getLines();
        const newIdx = newLines.findIndex((l) => l.id === res.line!.id);
        const targetIdx = newIdx >= 0 ? newIdx : newLines.length - 1;
        setSelectedRowIndex(targetIdx);
        setFocusContext("cell_edit");
        searchInputRef.current?.blur();
        setTimeout(() => {
          const el = (document.getElementById(`qty-input-${res.line!.id}-pack`) ||
            document.getElementById(`qty-input-${res.line!.id}`)) as HTMLInputElement | null;
          if (el) {
            el.focus();
            el.select();
          }
        }, 50);
      }
      setAriaAnnouncement(`Added ${product.name}, Quantity ${quantityText(packs, loose)}. Total: ₹${posCartService.getTotals().grand_total.toFixed(2)}`);
    } else {
      // Multiple batches or expired batch: display batch picker modal
      setSelectedProductForBatch(product);
      setProductBatches(batches);
      setSelectedBatchIndex(0);
      setPendingPrefixQty(prefixQty);
      setPendingPrefixLoose(prefixLoose);
    }
    return true;
  };

  const addBatchToCart = async (batch: ProductBatch) => {
    if (!selectedProductForBatch) return;
    const appSettings = companySettingsService.getSettings();
    const allowSellingOutOfStock = appSettings.inventory?.allowSellingOutOfStock || "always";
    const allowExpiredBatchSale = appSettings.inventory?.allowExpiredBatchSale || "warn_confirm";

    const isExpired = isBatchExpired(batch.expiry_date);
    const isOutOfStock = (batch.stock_qty || 0) <= 0;

    if (isExpired) {
      if (allowExpiredBatchSale === "block") {
        showNotification(
          `Batch ${batch.batch_no} is expired (${batch.expiry_date}) and cannot be billed`,
          "error"
        );
        return;
      }
      const confirmed = window.confirm(
        `COMPLIANCE WARNING: Batch ${batch.batch_no} is expired (${batch.expiry_date}). Do you explicitly confirm adding this expired batch?`
      );
      if (!confirmed) return;
    }

    if (isOutOfStock) {
      if (allowSellingOutOfStock === "never") {
        showNotification(`Batch ${batch.batch_no} is out of stock`, "error");
        return;
      }
      if (allowSellingOutOfStock === "ask") {
        const confirmed = window.confirm(
          `Batch ${batch.batch_no} has 0 stock. Do you want to sell beyond available stock?`
        );
        if (!confirmed) return;
      }
    }

    // Opened from a line's batch cell, this changes that line instead of appending.
    // The expiry and stock gates above still run first, so a replacement cannot be used
    // to dodge a compliance warning that an addition would have raised.
    if (batchPickerLineId) {
      const targetLineId = batchPickerLineId;
      await posCartService.swapLineProductAndBatch(targetLineId, selectedProductForBatch, batch, false);
      refreshCartState();
      closeBatchModal();
      const targetIdx = posCartService.getLines().findIndex((l) => l.id === targetLineId);
      if (targetIdx >= 0) setSelectedRowIndex(targetIdx);
      setAriaAnnouncement(
        `Line changed to ${selectedProductForBatch.name}, batch ${batch.batch_no}. Total: ₹${posCartService.getTotals().grand_total.toFixed(2)}`
      );
      return;
    }

    const typed = billQuantity(selectedProductForBatch, batch, pendingPrefixQty, pendingPrefixLoose);

    if (productEntryStyle === "inline_row") {
      if (addLineMode === "immediate") {
        const res = posCartService.addProductToCart(selectedProductForBatch, batch, typed.packs, typed.loose);
        refreshCartState();
        setSelectedProductForBatch(null);
        setSelectedBatchIndex(0);
        setPendingPrefixQty(1);
        setPendingPrefixLoose(0);
        setSearchQuery("");
        setSearchResults([]);
        if (res.line) {
          setJustAddedLineId(res.line.id);
          const newLines = posCartService.getLines();
          const targetIdx = newLines.findIndex((l) => l.id === res.line!.id);
          setSelectedRowIndex(targetIdx >= 0 ? targetIdx : newLines.length - 1);
          setFocusContext("cell_edit");
          setAriaAnnouncement(
            `Added ${selectedProductForBatch.name}, Quantity ${quantityText(typed.packs, typed.loose)}. Total: ₹${posCartService.getTotals().grand_total.toFixed(2)}`
          );
          setTimeout(() => {
            const el = (document.getElementById(`qty-input-${res.line!.id}-pack`) ||
              document.getElementById(`qty-input-${res.line!.id}`)) as HTMLInputElement | null;
            if (el) {
              el.focus();
              el.select();
            }
          }, 40);
        }
        return;
      }

      setEntryDraftProduct(selectedProductForBatch);
      setEntryDraftBatch(batch);
      setEntryPacks(typed.packs);
      setEntryLoose(typed.loose);
      setEntryRate(batch.selling_rate || selectedProductForBatch.sel_rate || selectedProductForBatch.mrp);
      setEntryDiscount(0);
      setEntryRateBasis("sel_rate");
      setSelectedProductForBatch(null);
      setSelectedBatchIndex(0);
      setSearchQuery("");
      setSearchResults([]);
      setFocusContext("cell_edit");
      setTimeout(() => {
        entryPackInputRef.current?.focus();
        entryPackInputRef.current?.select();
      }, 50);
      return;
    }

    const res = posCartService.addProductToCart(selectedProductForBatch, batch, typed.packs, typed.loose);
    refreshCartState();
    setSelectedProductForBatch(null);
    setSelectedBatchIndex(0);
    setPendingPrefixQty(1);
    setPendingPrefixLoose(0);
    setSearchQuery("");
    setSearchResults([]);
    if (res.line) {
      const newLines = posCartService.getLines();
      const newIdx = newLines.findIndex((l) => l.id === res.line!.id);
      const targetIdx = newIdx >= 0 ? newIdx : newLines.length - 1;
      setSelectedRowIndex(targetIdx);
      setFocusContext("cell_edit");
      searchInputRef.current?.blur();
      setTimeout(() => {
        const el = (document.getElementById(`qty-input-${res.line!.id}-pack`) ||
          document.getElementById(`qty-input-${res.line!.id}`)) as HTMLInputElement | null;
        if (el) {
          el.focus();
          el.select();
        }
      }, 50);
    }
    setAriaAnnouncement(`Added ${selectedProductForBatch.name}, Quantity 1. Total: ₹${posCartService.getTotals().grand_total.toFixed(2)}`);
  };

  const updateQuantity = (lineId: string, delta: number) => {
    const line = lines.find((l) => l.id === lineId);
    if (!line) return;
    const newQty = Math.max(1, line.qty + delta);
    posCartService.updateLineQuantity(lineId, newQty, line.loose_qty);
    refreshCartState();
  };

  const removeLine = (lineId: string) => {
    if (justAddedLineId === lineId) {
      setJustAddedLineId(null);
    }
    const { removedLine, index } = posCartService.removeLine(lineId);
    refreshCartState();
    if (removedLine) {
      rememberDeletedLine(removedLine, index);
      showNotification(`Deleted ${removedLine.product.name}`, "info", [
        { label: "Undo (Ctrl+Z)", onClick: handleUndoDelete },
      ]);
    }
  };

  /** The carts waiting at this store, as the server holds them. */
  const refreshHeldBills = async () => {
    try {
      setHeldBills(await fetchHeldBills());
    } catch (err) {
      showNotification(err instanceof Error ? err.message : "Held bills could not be read.", "error");
    }
  };

  const openRecallModal = () => {
    setIsRecallModalOpen(true);
    void refreshHeldBills();
  };

  useEffect(() => {
    void refreshHeldBills();
  }, []);

  const handleHoldBill = async () => {
    if (addLineMode === "after_enter" && draftLine) {
      commitEntryRow();
    }
    const currentLines = posCartService.getLines();
    if (currentLines.length === 0) {
      showNotification("Cart is empty. Nothing to hold.", "error");
      return;
    }

    try {
      const held = await holdBillOnServer(
        {
          customer_name: customerName || "Walk-in Customer",
          items_count: currentLines.length,
          grand_total: totals.grand_total,
          cart_payload: {
            lines: currentLines,
            customerPhone,
            customerGstin,
            selectedCustomer,
            sourceQuotation,
            chargeDrafts: posCartService.getChargeDrafts(),
            billDiscount: posCartService.getBillDiscount(),
            manualRoundOff: posCartService.getManualRoundOff(),
            prescriptionMeta: posCartService.getPrescriptionMeta(),
            salesperson: posCartService.getSalesperson(),
          },
        },
        { key: newCommandKey() }
      );
      setHeldBills((rows) => [held, ...rows.filter((row) => row.id !== held.id)]);
    } catch (err) {
      showNotification(
        err instanceof Error ? err.message : "This cart could not be put on hold.",
        "error"
      );
      return;
    }

    posCartService.clearCart();
    refreshCartState();
    showNotification("Bill placed on hold for any counter at this store.");
  };

  const handleRecallBill = async (holdId: string) => {
    let recalled: HeldBill;
    try {
      recalled = await claimHeldBill(holdId);
    } catch (err) {
      // Another counter won the hold, or it was held privately: this cart stays put.
      showNotification(err instanceof Error ? err.message : "This bill could not be recalled.", "error");
      void refreshHeldBills();
      return;
    }

    posCartService.clearCart();
    setSourceQuotation((recalled.cart_payload?.sourceQuotation as InvoiceRecord) || null);
    const payloadLines = (recalled.cart_payload.lines as PosCartLine[]) || [];
    for (const line of payloadLines) {
      // A held line comes back exactly as it was keyed: rate, discount, MRP and pack size.
      if (line.id) {
        posCartService.restoreHeldLine(line);
        continue;
      }
      const added = posCartService.addProductToCart(line.product, line.selectedBatch, line.qty, line.loose_qty);
      if (line.free_qty || line.free_loose_qty) {
        posCartService.updateLineFreeQuantity(added.line.id, line.free_qty || 0, line.free_loose_qty || 0);
      }
    }

    const payload = recalled.cart_payload || {};
    const heldDiscount = payload.billDiscount as { type: "percent" | "amount"; value: number } | undefined;
    if (heldDiscount) posCartService.setBillDiscount(heldDiscount.type, heldDiscount.value);
    posCartService.setManualRoundOff((payload.manualRoundOff as number | null) ?? null);
    const heldMeta = (payload.prescriptionMeta || {}) as { doctor_name?: string; patient_name?: string };
    posCartService.setPrescriptionMeta(heldMeta);
    setDoctorName(heldMeta.doctor_name || "");
    setPatientName(heldMeta.patient_name || "");
    const heldSalesperson = (payload.salesperson || {}) as { id?: string; name?: string };
    posCartService.setSalesperson(heldSalesperson.id || "", heldSalesperson.name || "");
    setSalespersonName(heldSalesperson.name || "");
    const recalledName = recalled.customer_name || "Walk-in Customer";
    const recalledPhone = (payload.customerPhone as string) || "";
    const recalledGstin = (payload.customerGstin as string) || "";
    const recalledCustomer = (payload.selectedCustomer as Customer) || null;

    setCustomerName(recalledName);
    setCustomerPhone(recalledPhone);
    setCustomerGstin(recalledGstin);
    setSelectedCustomer(recalledCustomer);

    posCartService.setCustomer(
      recalledCustomer?.id || "",
      recalledName,
      recalledGstin,
      recalledCustomer?.place_of_supply || "",
      recalledPhone
    );

    // EXP-02: a held bill keeps its income ledgers; they are re-priced against this store's
    // heads so a ledger renamed or deactivated while the bill was held cannot charge silently.
    const recalledDrafts = (payload.chargeDrafts as InvoiceChargeDraft[]) || [];
    posCartService.setChargeDrafts(recalledDrafts);
    if (recalledDrafts.length > 0 && incomeLedgers.length > 0) {
      applySalesCharges(recalledDrafts);
    }

    setIsRecallModalOpen(false);
    refreshCartState();
    setHeldBills((rows) => rows.filter((row) => row.id !== holdId));
    showNotification(`Recalled bill for ${recalledName}`);
  };

  const tenderTotalRef = useRef(0);
  useEffect(() => {
    const previous = tenderTotalRef.current;
    tenderTotalRef.current = totals.grand_total;
    if (!paymentTouchedRef.current) {
      setTenders([cashTender(totals.grand_total)]);
      return;
    }
    if (previous === totals.grand_total) return;
    // A whole bill put on one non-cash mode follows the total; typed cash is what was handed over.
    setTenders((rows) =>
      rows.length === 1 && rows[0].mode !== "Cash" && rows[0].amount === previous
        ? [{ ...rows[0], amount: totals.grand_total }]
        : rows
    );
  }, [totals.grand_total]);

  // A payment belongs to the bill it was typed for.
  const cartGeneration = posCartService.getCartGeneration();
  const isCartEmpty = lines.length === 0;
  useEffect(() => {
    resetPayment();
  }, [cartGeneration, isCartEmpty]);

  /** F12 and the Save & Print button: check the bill, then save it with the payment shown. */
  const checkout = (shouldPrint = true) => {
    // The key reaches here twice (screen listener and shortcut registry); one press saves once.
    if (isFinalizingRef.current || Date.now() - lastCheckoutRef.current < 400) return;
    // F12 saves at once now, so it must not reach through another open dialog.
    if (approvalPrompt || pharmacistPrompt || isWhatsAppDialogOpen || document.querySelector('[aria-modal="true"]')) {
      return;
    }
    lastCheckoutRef.current = Date.now();

    const currentActiveStore = storeRegistryService.getActiveStore();
    if (currentActiveStore && currentActiveStore.is_active === false) {
      showNotification("Cannot open checkout: Store has been disabled by Admin. Billing is prohibited.", "error");
      return;
    }

    if (addLineMode === "after_enter" && draftLine) {
      commitEntryRow();
    }

    // Validate empty cart before opening modal
    const currentLines = posCartService.getLines().length > 0 ? posCartService.getLines() : lines;
    if (currentLines.length === 0) {
      showNotification("Cannot open checkout: Cart is empty. Please add products first.", "error");
      return;
    }

    const noQuantity = currentLines.find(
      (l) => !((l.qty || 0) + (l.loose_qty || 0) + (l.free_qty || 0) + (l.free_loose_qty || 0) > 0)
    );
    if (noQuantity) {
      showNotification(`Enter a quantity for ${noQuantity.product.name}, or delete that line.`, "error");
      return;
    }

    // If editing past invoice, compute diff and open diff confirmation modal
    if (editingInvoice) {
      const diff = invoiceManagementService.computeDiff(originalInvoiceItems, currentLines);
      setEditDiff(diff);
      setIsDiffModalOpen(true);
      return;
    }

    void handleFinalizeAndPrint(shouldPrint);
  };

  const openPaymentOptions = () => {
    setActiveTenderIndex(0);
    setIsTenderModalOpen(true);
  };

  const handleSaveEditedInvoice = async () => {
    if (!editingInvoice) return;
    if (isFinalizingRef.current) return;
    isFinalizingRef.current = true;
    setIsFinalizing(true);

    try {
      const cartSnapshot = posCartService.getLines().length > 0 ? posCartService.getLines() : lines;
      if (cartSnapshot.length === 0) {
        showNotification("Cannot save invoice with 0 items. Please cancel the bill instead.", "error");
        return;
      }

      const grant = invoiceApprovalService.getGrant(editingInvoice.id);
      if (!grant && counterSessionService.needsApprover("edits")) {
        showNotification(
          "Edit authorization expired. Return to Past Bills and request manager approval again.",
          "error"
        );
        return;
      }
      const res = await invoiceManagementService.saveInvoiceEdit(editingInvoice.id, {
        lines: cartSnapshot,
        customerName,
        customerPhone,
        customerGstin,
        // No payment mode: this screen has no tender picker, so the bill keeps its own.
        reason: editReason || "Invoice revised from POS screen",
        operatorUser: "Counter 01",
        // The income-ledger rows as revised on this screen; an empty list means the
        // cashier removed them and the revision must drop them too.
        charges: posCartService.getCharges(),
        approval: grant
          ? { id: grant.id, token: grant.token, mode: grant.mode, approvedByName: grant.approvedByName }
          : undefined,
      });

      if (res.success) {
        // Trigger revised print
        // Unchanged total: the store keeps the bill's tenders. Otherwise it files one,
        // in the bill's first mode, for the new total.
        const total = posCartService.getTotals().grand_total;
        const open = (editingInvoice.payments ?? []).filter((t) => t.status !== "refunded");
        const keptTenders: PaymentTenderLine[] =
          open.length > 0 && Math.abs(total - Number(editingInvoice.grand_total)) <= 0.05
            ? open.map((t, i) => ({ id: `kept_${i}`, mode: t.payment_mode, amount: Number(t.amount), status: "received" }))
            : [{ id: "kept_0", mode: open[0]?.payment_mode || editingInvoice.payment_mode || "Cash", amount: total, status: "received" }];
        const printData = preparePrintData(cartSnapshot, undefined, editingInvoice.invoice_number, keptTenders);
        printData.invoice_number = `${editingInvoice.invoice_number} (Revised)`;

        const appSettings = companySettingsService.getSettings();
        const previewMode = appSettings.printing.previewMode || "always";
        const isThermal = printFormat === "thermal";
        const shouldDirectPrint = previewMode === "never" || (previewMode === "skip_thermal" && isThermal);

        let savedPdfPath: string | undefined;

        if (shouldDirectPrint) {
          if (printFormat === "thermal") {
            await printingEngine.printThermalReceipt(printData);
          } else if (printFormat === "a4") {
            await printingEngine.printA4TaxInvoice(printData);
          } else if (printFormat === "pdf") {
            const exportRes = await printingEngine.exportToPdf(printData);
            if (exportRes.cancelled) return;
            if (!exportRes.success) {
              showNotification(exportRes.error || "Failed to save revised PDF bill", "error");
              return;
            }
            savedPdfPath = exportRes.file_path;
          }
        } else {
          setPreviewModalState({
            isOpen: true,
            data: printData,
            title: `Revised Invoice Preview - #${editingInvoice.invoice_number}`,
          });
        }

        invoiceApprovalService.clearGrant(editingInvoice.id);
        void invoiceManagementService.releaseInvoiceLock(editingInvoice.id);
        posCartService.clearCart();
        refreshCartState();
        setIsDiffModalOpen(false);
        setEditingInvoice(null);
        setOriginalInvoiceItems([]);
        setSearchParams({});
        setInvoiceNumber(companySettingsService.previewNextInvoiceNumber());
        setCustomerName("Walk-in Customer");
        setCustomerPhone("");
        setCustomerGstin("");
        setSelectedCustomer(null);
        posCartService.setCustomer("", "Walk-in Customer", "", "", "");
        setEditReason("");
        showNotification(
          savedPdfPath
            ? `Saved to: ${savedPdfPath}`
            : `Invoice ${editingInvoice.invoice_number} revised successfully!`,
          "success",
          savedPdfPath
            ? [
                {
                  label: "Open file",
                  icon: "open",
                  onClick: () => printingEngine.openFile(savedPdfPath!),
                },
                {
                  label: "Show in folder",
                  icon: "folder",
                  onClick: () => printingEngine.revealFile(savedPdfPath!),
                },
              ]
            : undefined
        );
        setTimeout(() => {
          searchInputRef.current?.focus();
        }, 50);
      }
    } catch (err) {
      showNotification(err instanceof Error ? err.message : "Error saving revision", "error");
    } finally {
      isFinalizingRef.current = false;
      setIsFinalizing(false);
    }
  };

  const calculatedBalanceChange = useMemo(() => {
    return tenderCalc.changeDue;
  }, [tenderCalc]);

  const preparePrintData = (
    linesSource?: PosCartLine[],
    totalsSource?: InvoiceTotals,
    documentNumber?: string,
    // A revision prints the tender the bill keeps, not whatever checkout last held.
    billTenders: PaymentTenderLine[] = tenders
  ): InvoicePrintData => {
    const activeLines = linesSource || (posCartService.getLines().length > 0 ? posCartService.getLines() : lines);
    const activeTotals = totalsSource || (posCartService.getLines().length > 0 ? posCartService.getTotals() : totals);

    const settings = companySettingsService.getSettings();
    const tenderCalcSnapshot = billingTenderService.calculateTenderBalance(activeTotals.grand_total, billTenders);

    const storeHeader = companySettingsService.getStorePrintHeader();

    return {
      // The counter issues the number at save; until then this is the preview.
      invoice_number: documentNumber || invoiceNumber,
      // The store's date: the UTC one is still yesterday until 5:30 am in India.
      invoice_date: storeToday(settings),
      store_name: storeHeader.store_name,
      store_address: storeHeader.store_address,
      store_phone: storeHeader.store_phone,
      store_email: storeHeader.store_email,
      store_gstin: storeHeader.store_gstin,
      store_type: storeHeader.store_type,
      gst_type: storeHeader.gst_type,
      drug_license_numbers: storeHeader.drug_license_numbers,
      fssai_no: storeHeader.fssai_no,
      upi_vpa: storeHeader.upi_vpa,
      terms_and_conditions: storeHeader.terms_and_conditions,
      jurisdiction_note: storeHeader.jurisdiction_note,
      // A walk-in bill is supplied where the store is, not where an old till assumed.
      place_of_supply: stateLabel(
        customerGstin?.trim() || posCartService.getCustomer().placeOfSupply || selectedCustomer?.place_of_supply,
        settings.state_code
      ),
      customer_name: customerName || "Walk-in Customer",
      customer_phone: customerPhone || "",
      customer_gstin: customerGstin?.trim().toUpperCase() || undefined,
      customer_address: selectedCustomer?.address || undefined,
      doctor_name: doctorName || undefined,
      patient_name: patientName || undefined,
      payment_mode: billTenders.length > 1 ? "Split" : (billTenders[0]?.mode || "Cash"),
      payment_status: tenderCalcSnapshot.creditAmount >= activeTotals.grand_total - 0.01
        ? "Unpaid"
        : tenderCalcSnapshot.creditAmount > 0.001
        ? "Partial"
        : "Paid",
      // PAY-02: a ₹500 note on a ₹210 bill prints as ₹210 received and ₹290
      // change returned — the payment lines always sum to what the bill kept.
      payments: billingTenderService.settleTenders(activeTotals.grand_total, billTenders).lines.map((t) => ({
        mode: t.mode,
        amount: t.amount,
        reference_no: settings.payments?.printShowReferences
          ? t.reference_no
          : t.reference_no
          ? `••••${t.reference_no.slice(-4)}`
          : undefined,
      })),
      change_due: tenderCalcSnapshot.changeDue,
      balance_due: tenderCalcSnapshot.creditAmount > 0 ? tenderCalcSnapshot.creditAmount : 0,
      lines: activeLines.map((l) => ({
        description: l.product.name,
        hsn_code: l.product.hsn_sac_code || "",
        batch_no: l.selectedBatch.batch_no,
        expiry_date: l.selectedBatch.expiry_date,
        qty: l.qty,
        loose_qty: l.loose_qty,
        free_qty: l.free_qty || 0,
        free_loose_qty: l.free_loose_qty || 0,
        rate: printedRate(l, l.unit_price, resolveBatchUnitsPerPack(l.product, l.selectedBatch)),
        ptr: l.product.ptr,
        pts: l.product.pts,
        gst_percent: lineGst(l),
        ...(l.calculated.igst_amount > 0 ? { igst_amount: l.calculated.igst_amount } : {}),
        amount: l.calculated.total_amount,
      })),
      subtotal: activeTotals.taxable_subtotal,
      tax_total: activeTotals.total_tax,
      // Without the split the printer halves the tax into CGST and SGST, inter-state or not.
      cgst_total: activeTotals.cgst_total,
      sgst_total: activeTotals.sgst_total,
      igst_total: activeTotals.igst_total,
      round_off: activeTotals.round_off,
      grand_total: activeTotals.grand_total,
      // EXP-02: the income ledgers this bill charged, as the engine priced them — the grand
      // total already contains their money, so the paper names each one or does not foot.
      charges: (activeTotals.charges || []).map((charge) => ({
        head_code: charge.head_code,
        head_name: charge.head_name,
        amount: charge.amount,
        taxable_amount: charge.taxable_amount,
        total_tax: charge.total_tax,
        total_amount: charge.total_amount,
        paid_separately: charge.paid_separately,
        in_payable: charge.in_payable,
        include_in_assessable: charge.include_in_assessable,
      })),
      footer_note: settings.printing?.footerNote,
    };
  };

  const handleShareWhatsApp = () => {
    setIsWhatsAppDialogOpen(true);
  };

  const sendWhatsAppTo = async (phone: string) => {
    const data = preparePrintData();
    try {
      const res = await whatsappService.dispatchInvoice(phone, data);
      if (res.success) {
        showNotification(`Invoice #${data.invoice_number} sent to ${phone} via WhatsApp!`, "success");
        return { success: true as const };
      }
      return { success: false as const, error: res.error || "Failed to send WhatsApp message via OpenWA" };
    } catch (err: any) {
      return { success: false as const, error: err?.message || "Error sending WhatsApp invoice via OpenWA" };
    }
  };

  const handleShareEmail = () => {
    const data = preparePrintData();
    const url = generateEmailShareUrl("customer@example.com", data);
    if (isTauri()) {
      import("@tauri-apps/api/shell").then(({ open }) => open(url)).catch(() => window.open(url, "_blank"));
    } else {
      window.open(url, "_blank");
    }
    showNotification("Email invoice client opened!");
  };

  const handleFinalizeAndPrint = async (shouldPrint = true) => {
    const currentActiveStore = storeRegistryService.getActiveStore();
    if (currentActiveStore && currentActiveStore.is_active === false) {
      showNotification("Cannot process invoice: This store has been disabled in Central Admin.", "error");
      return;
    }

    // 1. Idempotency guard: ignore repeat triggers while a save is in progress
    if (isFinalizingRef.current) {
      return;
    }
    isFinalizingRef.current = true;
    setIsFinalizing(true);

    try {
      // 2. Snapshot cart state at start of finalize
      const cartSnapshot = posCartService.getLines().length > 0 ? posCartService.getLines() : lines;
      const totalsSnapshot = posCartService.getLines().length > 0 ? posCartService.getTotals() : totals;

      if (cartSnapshot.length === 0) {
        showNotification("Cannot finalize: Cart is empty", "error");
        return;
      }

      const short = cartSnapshot.filter((l) => l.isNegativeStock);
      if (
        short.length > 0 &&
        !window.confirm(
          `This bill sells more than the stock on record:\n\n${short
            .map((l) => `${l.product.name} (batch ${l.selectedBatch.batch_no}): ${Math.max(0, l.availableStockSnapshot ?? 0)} in stock`)
            .join("\n")}\n\nSave the bill anyway?`
        )
      ) {
        return;
      }

      const trimmedGstin = customerGstin?.trim().toUpperCase() || "";
      if (trimmedGstin && !isValidGstin(trimmedGstin)) {
        showNotification(
          "Invalid GSTIN: enter a valid 15-character GSTIN or clear the field for a B2C walk-in sale.",
          "error"
        );
        return;
      }

      // Auto-save and sync the customer only when a valid mobile number is on
      // the bill. A typed name alone must not create a party: a partial name
      // used to be saved as a brand-new customer instead of matching one.
      let activeCust = selectedCustomer;
      const cleanPhone = customerPhone?.trim() || "";
      const cleanName = customerName?.trim() || "";
      const isNamedCustomer = cleanName !== "" && cleanName.toLowerCase() !== "walk-in" && cleanName.toLowerCase() !== "walk-in customer";
      const hasValidPhone = isValidIndianPhone(cleanPhone);

      if (!activeCust && hasValidPhone) {
        activeCust = await partiesStore.findCustomerByPhone(cleanPhone).catch(() => null);
        if (!activeCust && isNamedCustomer) {
          const matches = await partiesStore.searchCustomers(cleanName, 5).catch(() => []);
          activeCust = matches.find((m) => m.name.toLowerCase() === cleanName.toLowerCase()) || null;
        }

        if (activeCust) {
          const cust = activeCust;
          if ((cleanPhone && cust.phone !== cleanPhone) || (customerGstin && cust.gstin !== customerGstin)) {
            cust.phone = cleanPhone || cust.phone;
            cust.gstin = customerGstin?.trim().toUpperCase() || cust.gstin;
            await saveParty(
              { name: cust.name, phone: cust.phone, gstin: cust.gstin },
              { id: cust.id, key: masterWriteKey("party") }
            )
              .then(() => partiesStore.upsertCustomer(cust))
              .catch(() => {});
          }
        } else {
          const created = await partiesStore.quickCreateCustomer({
            name: isNamedCustomer ? cleanName : `Customer ${normalizeIndianPhone(cleanPhone).slice(-4)}`,
            phone: cleanPhone,
            gstin: customerGstin?.trim().toUpperCase() || undefined,
          }).catch(() => null);
          if (created) {
            activeCust = created;
          }
        }
      } else if (activeCust) {
        const cust = activeCust;
        if ((cleanPhone && cust.phone !== cleanPhone) || (customerGstin && cust.gstin !== customerGstin)) {
          cust.phone = cleanPhone || cust.phone;
          cust.gstin = customerGstin?.trim().toUpperCase() || cust.gstin;
          await saveParty(
            { name: cust.name, phone: cust.phone, gstin: cust.gstin },
            { id: cust.id, key: masterWriteKey("party") }
          )
            .then(() => partiesStore.upsertCustomer(cust))
            .catch(() => {});
        }
      }

      if (activeCust) {
        setSelectedCustomer(activeCust);
        setCustomerName(activeCust.name);
        if (activeCust.phone) setCustomerPhone(activeCust.phone);
      }

      // Sync customer details to cart service
      posCartService.setCustomer(
        activeCust?.id || selectedCustomer?.id || "",
        activeCust?.name || customerName || "Walk-in Customer",
        customerGstin || activeCust?.gstin || "",
        activeCust?.place_of_supply ||
          selectedCustomer?.place_of_supply ||
          stateLabel(companySettingsService.getSettings().state_code),
        customerPhone || activeCust?.phone || selectedCustomer?.phone || ""
      );

      const appSettings = companySettingsService.getSettings();

      // DEF-03 Fix: Auto-commit in-progress tender inputs from focused DOM fields prior to balance calculation & validation
      let effectiveTenders = paymentTouchedRef.current ? [...tenders] : [cashTender(totalsSnapshot.grand_total)];

      // Identify focused tender input field
      const activeEl = typeof document !== "undefined" ? (document.activeElement as HTMLInputElement | null) : null;
      let targetIndex = activeTenderIndex;
      if (activeEl) {
        const matchedIdx = tenderAmountInputRefs.current.findIndex((el) => el === activeEl);
        if (matchedIdx !== -1) {
          targetIndex = matchedIdx;
        }
        activeEl.blur();
      }

      // Synchronize active in-progress typed value
      const activeInputRef = tenderAmountInputRefs.current[targetIndex];
      if (activeInputRef && activeInputRef.value !== "") {
        effectiveTenders = billingTenderService.syncInProgressTenderInput(
          effectiveTenders,
          targetIndex,
          activeInputRef.value
        );
      }

      // Synchronize any other mounted tender inputs if their DOM values diverge from state
      tenderAmountInputRefs.current.forEach((el, idx) => {
        if (el && el.value !== "" && idx < effectiveTenders.length) {
          const domVal = parseFloat(el.value);
          if (!isNaN(domVal) && domVal !== effectiveTenders[idx].amount) {
            effectiveTenders = billingTenderService.syncInProgressTenderInput(
              effectiveTenders,
              idx,
              domVal
            );
          }
        }
      });

      if (effectiveTenders.length === 0) {
        effectiveTenders = [{ id: `pay_${Date.now()}_0`, mode: "Cash", amount: totalsSnapshot.grand_total, status: "received" }];
      }
      // A short amount is left short: validation below refuses it, because saving
      // it as paid would record money the counter never received.
      setTenders(effectiveTenders);

      // Validate payment lines
      const validation = await billingTenderService.validatePaymentLines(
        totalsSnapshot.grand_total,
        effectiveTenders,
        selectedCustomer
          ? {
              id: selectedCustomer.id,
              name: selectedCustomer.name,
              credit_limit: selectedCustomer.credit_limit,
              current_balance: selectedCustomer.current_balance,
              outstanding_balance: selectedCustomer.outstanding_balance,
            }
          : customerName
          ? { name: customerName }
          : null,
        appSettings.payments
      );

      if (!validation.valid) {
        showNotification(validation.error || "Payment validation failed", "error");
        if (validation.focusIndex !== undefined) {
          setActiveTenderIndex(validation.focusIndex);
          // A missing reference is typed under More, so show it.
          const line = effectiveTenders[validation.focusIndex];
          const config = appSettings.payments?.modes?.find((m) => m.name === line?.mode);
          if (config?.referenceRequirement === "required" && !line?.reference?.trim()) {
            setIsTenderModalOpen(true);
          }
        }
        return;
      }

      if (validation.warning) {
        showNotification(validation.warning, "warning");
      }

      const tenderCalcSnapshot = billingTenderService.calculateTenderBalance(totalsSnapshot.grand_total, effectiveTenders);

      // Snapshot promotions before the cart is cleared
      const couponSnapshot = appliedCoupon;
      const pointsSnapshot = pointsRedemption;
      const loyaltyCustomerId = activeCust?.id || selectedCustomer?.id || null;
      const netPaidSnapshot = totalsSnapshot.net_before_round;

      // 4. Save invoice with payment lines. A retry after an approver's grant
      // reuses the identity the grant was minted against; the token is read
      // once and dropped whether or not the save succeeds.
      const approvalGrant = approvalGrantRef.current;
      approvalGrantRef.current = null;

      const pharmacistGrant = pharmacistCredentialRef.current;
      pharmacistCredentialRef.current = null;

      const res = await posCartService.finalizeInvoice(invoiceNumber, effectiveTenders, {
        autoClear: false,
        linesSnapshot: cartSnapshot,
        totalsSnapshot,
        cashChange: tenderCalcSnapshot.changeDue,
        payments: effectiveTenders,
        externalId: approvalGrant?.externalId || pharmacistGrant?.externalId,
        approvalToken: approvalGrant?.token,
        pharmacist: pharmacistGrant?.credential ?? null,
      });

      if (res.success) {
        // The counter's number is the one filed; the screen only previewed it.
        const billedNumber = res.invoiceNumber || invoiceNumber;
        const reissued = Boolean(res.invoiceNumber && res.invoiceNumber !== invoiceNumber);
        const printData = preparePrintData(cartSnapshot, totalsSnapshot, billedNumber);

        let savedPdfPath: string | undefined;

        // Record coupon redemption, point redemption and point accrual against the saved invoice
        if (couponSnapshot || pointsSnapshot || loyaltyCustomerId) {
          (async () => {
            try {
              if (couponSnapshot) {
                await loyaltyService.redeemCoupon({
                  code: couponSnapshot.code,
                  invoiceId: res.invoiceId,
                  billAmount:
                    netPaidSnapshot +
                    couponSnapshot.discount_amount +
                    (pointsSnapshot?.discount_amount || 0),
                  customerId: loyaltyCustomerId,
                });
              }
              if (pointsSnapshot && loyaltyCustomerId) {
                await loyaltyService.redeemPoints({
                  customerId: loyaltyCustomerId,
                  points: pointsSnapshot.points,
                  invoiceId: res.invoiceId,
                  billAmount: netPaidSnapshot + pointsSnapshot.discount_amount,
                });
              }
              if (loyaltyCustomerId) {
                const earnRes = await loyaltyService.earnPoints({
                  invoiceId: res.invoiceId,
                  customerId: loyaltyCustomerId,
                  billAmount: netPaidSnapshot,
                });
                if (earnRes.points_earned > 0) {
                  showNotification(
                    `Customer earned ${earnRes.points_earned} loyalty points (balance ${earnRes.balance}).`,
                    "success"
                  );
                }
              }
            } catch (loyaltyErr) {
              console.warn("Loyalty post-checkout sync failed:", loyaltyErr);
            }
          })();
        }

        // 5. Check if printing was requested
        if (shouldPrint && printFormat !== "none") {
          if (printFormat === "ask") {
            setPreviewModalState({
              isOpen: true,
              data: printData,
              title: `Tax Invoice Preview - #${billedNumber}`,
            });
          } else {
            const previewMode = appSettings.printing.previewMode || "always";
            const isThermal = printFormat === "thermal";
            const shouldDirectPrint = previewMode === "never" || (previewMode === "skip_thermal" && isThermal);

            if (shouldDirectPrint) {
              if (printFormat === "thermal") {
                await printingEngine.printThermalReceipt(printData);
              } else if (printFormat === "a4") {
                await printingEngine.printA4TaxInvoice(printData);
              } else if (printFormat === "pdf") {
                const exportRes = await printingEngine.exportToPdf(printData);
                if (exportRes.cancelled) return;
                if (!exportRes.success) {
                  showNotification(exportRes.error || "Failed to save PDF file", "error");
                  return;
                }
                savedPdfPath = exportRes.file_path;
              }
            } else {
              // Open Print Preview Modal with snapshot
              setPreviewModalState({
                isOpen: true,
                data: printData,
                title: `Tax Invoice Preview - #${billedNumber}`,
              });
            }
          }
        }

        // 6. Clear cart ONLY after save has succeeded
        posCartService.clearCart();
        refreshCartState();
        setIsTenderModalOpen(false);
        resetPayment();

        // Mark the source quotation (if any) as converted
        let convertedQuotationNo: string | null = null;
        if (sourceQuotation) {
          try {
            await posSalesReturnService.convertQuotationToInvoice(sourceQuotation.id);
            convertedQuotationNo = sourceQuotation.invoice_number;
          } catch (convErr) {
            console.warn("Quotation conversion marking failed:", convErr);
          }
          setSourceQuotation(null);
        }

        // Auto-send via WhatsApp if enabled
        if (appSettings.whatsapp?.enabled && appSettings.whatsapp?.autoSendOnBillSave && customerPhone && customerPhone.trim().length >= 10) {
          whatsappService.dispatchInvoice(customerPhone, printData).then((waRes) => {
            if (waRes.success) {
              showNotification(`Auto-sent invoice #${billedNumber} to customer via WhatsApp!`, "success");
            }
          }).catch((waErr) => {
            console.warn("Auto-dispatch WhatsApp error:", waErr);
          });
        }

        showNotification(
          `${
            savedPdfPath
              ? `Saved to: ${savedPdfPath}`
              : `Invoice ${billedNumber} billed successfully!`
          }${reissued ? ` The counter issued ${billedNumber} in place of ${invoiceNumber}.` : ""}${
            convertedQuotationNo ? ` Quotation ${convertedQuotationNo} converted.` : ""
          }`,
          reissued ? "warning" : "success",
          savedPdfPath
            ? [
                {
                  label: "Open file",
                  icon: "open",
                  onClick: () => printingEngine.openFile(savedPdfPath!),
                },
                {
                  label: "Show in folder",
                  icon: "folder",
                  onClick: () => printingEngine.revealFile(savedPdfPath!),
                },
              ]
            : undefined
        );
        setLastIssuedNumber(billedNumber);
        await companySettingsService.syncNextInvoiceSequence(billedNumber);
        setInvoiceNumber(companySettingsService.previewNextInvoiceNumber());
        setCustomerName("Walk-in Customer");
        setCustomerPhone("");
        setCustomerGstin("");
        setSelectedCustomer(null);
        posCartService.setCustomer("", "Walk-in Customer", "", "", "");
        setPatientName("");
        setDoctorName("");
        setTimeout(handleFocusSearch, 50);
      }
    } catch (err) {
      if (err instanceof ApprovalRequiredError) {
        // Nothing was written. Ask for an approver, then send the same bill.
        setApprovalPrompt({
          actions: err.actions,
          reasons: err.reasons,
          externalId: err.externalId,
          shouldPrint,
        });
        return;
      }

      if (err instanceof PharmacistConfirmationRequiredError) {
        // Nothing was written. Ask the pharmacist on duty, then send the same
        // bill with their PIN — and forget the PIN once it has been sent.
        setPharmacistPrompt({ refusal: err, shouldPrint });
        return;
      }

      showNotification(err instanceof Error ? err.message : "Error saving invoice", "error");
    } finally {
      isFinalizingRef.current = false;
      setIsFinalizing(false);
    }
  };

  return (
    <div className="flex h-full min-h-0 flex-col gap-2 font-sans">
      {/* Toast Notification */}
      {notification && (
        <div
          className={`fixed bottom-32 right-4 z-50 flex flex-col gap-2 rounded-xl p-3.5 text-xs font-semibold shadow-2xl transition-colors max-w-lg border ${
            notification.type === "success"
              ? "bg-ink text-accent-ink border-ok"
              : notification.type === "info"
              ? "bg-accent-hover text-accent-ink border-accent"
              : notification.type === "warning"
              ? "bg-surface text-ink border-line border border-line"
              : "bg-danger text-accent-ink border-danger"
          }`}
        >
          <div className="flex items-start gap-2.5">
            {notification.type === "success" ? (
              <CheckCircle className="h-4 w-4 text-ok shrink-0 mt-0.5" />
            ) : notification.type === "info" ? (
              <AlertCircle className="h-4 w-4 text-accent shrink-0 mt-0.5" />
            ) : (
              <AlertCircle className="h-4 w-4 text-accent-ink shrink-0 mt-0.5" />
            )}
            <div className="flex-1 overflow-hidden">
              <p className="font-medium break-all leading-relaxed">{notification.message}</p>
            </div>
            <button
              onClick={() => setNotification(null)}
              className="text-ink-3 hover:text-accent-ink p-0.5 cursor-pointer ml-1"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>

          {notification.actions && notification.actions.length > 0 && (
            <div className="flex items-center gap-2 pt-2 border-t border-ink mt-0.5">
              {notification.actions.map((act, i) => (
                <button
                  key={i}
                  onClick={act.onClick}
                  className="flex items-center gap-1.5 rounded bg-surface hover:bg-surface-hover px-2.5 py-1 text-xs font-medium text-ink border border-line cursor-pointer transition-colors"
                >
                  {act.icon === "folder" ? (
                    <FolderOpen className="h-3 w-3" />
                  ) : (
                    <ExternalLink className="h-3 w-3" />
                  )}
                  <span>{act.label}</span>
                </button>
              ))}
            </div>
          )}
        </div>
      )}

      {/* APR-003..010: approver gate for a bill above the counter's ceiling. */}
      <ApprovalDialog
        open={approvalPrompt !== null}
        actions={approvalPrompt?.actions ?? []}
        reasons={approvalPrompt?.reasons ?? {}}
        externalId={approvalPrompt?.externalId ?? ""}
        onClose={() => setApprovalPrompt(null)}
        onGranted={(token) => {
          const pending = approvalPrompt;
          setApprovalPrompt(null);
          if (!pending) return;

          approvalGrantRef.current = { token, externalId: pending.externalId };
          void handleFinalizeAndPrint(pending.shouldPrint);
        }}
      />

      {/* PHR-004: a restricted drug waits for the pharmacist who holds a registration. */}
      <PharmacistConfirmationDialog
        open={pharmacistPrompt !== null}
        refusal={pharmacistPrompt?.refusal ?? null}
        onClose={() => setPharmacistPrompt(null)}
        onConfirmed={(credential) => {
          const pending = pharmacistPrompt;
          setPharmacistPrompt(null);
          if (!pending) return;

          pharmacistCredentialRef.current = {
            credential,
            externalId: pending.refusal.externalId,
          };
          void handleFinalizeAndPrint(pending.shouldPrint);
        }}
      />

      {/* Header Strip: Customer & Bill Meta */}
      <div data-enter-scope className="flex shrink-0 flex-wrap items-center gap-x-3 gap-y-1.5 rounded border border-line bg-surface px-3 py-1.5">
        <div className="contents">
          {posHeaders.find((h) => h.id === "invoice_no")?.visible !== false && (
            <DocumentNumberBadge savedNumber={lastIssuedNumber} />
          )}

          {/* Active Tax Regime Badge */}
          <div className="flex items-center">
            <button
              type="button"
              onClick={() => {
                if (appSettingsState.allow_tax_override_per_bill) {
                  setIsTaxOverrideModalOpen(true);
                }
              }}
              className={`flex items-center gap-1.5 rounded-full px-2.5 py-1 text-xs font-semibold border transition-colors ${
                posCartService.getActiveTaxMode().isComposition
                  ? "border-warn-line bg-warn-bg text-warn"
                  : "border-ok-line bg-ok-bg text-ok"
              } ${appSettingsState.allow_tax_override_per_bill ? "cursor-pointer hover:opacity-80" : "cursor-default"}`}
              title={appSettingsState.allow_tax_override_per_bill ? "Click to override Tax Mode for this bill" : "Active Store Tax Mode"}
            >
              <Receipt className="h-3 w-3" />
              <span>
                {posCartService.getActiveTaxMode().isComposition
                  ? "Bill of Supply (0% Tax)"
                  : `GST ${posCartService.getActiveTaxMode().taxMode === "inclusive" ? "Incl" : "Excl"}`}
                {posCartService.getIsInterState() ? " • IGST" : ""}
                {posCartService.getActiveTaxMode().isOverridden ? " (Override)" : ""}
              </span>
              {appSettingsState.allow_tax_override_per_bill && (
                <ChevronDown className="h-3 w-3 opacity-70" />
              )}
            </button>
          </div>

          {posHeaders.find((h) => h.id === "customer_name")?.visible !== false && (
            <>
              <div className="h-6 w-px bg-line hidden sm:block" />
              <div className="flex items-center gap-2">
                <UserCheck className="h-4 w-4 text-ink-2" />
                <CustomerCombobox
                  value={customerName}
                  phone={customerPhone}
                  gstin={customerGstin}
                  selectedCustomer={selectedCustomer}
                  inputRef={customerInputRef}
                  onChange={(sel) => {
                    setCustomerName(sel.name);
                    if (sel.phone !== undefined) setCustomerPhone(sel.phone);
                    if (sel.gstin !== undefined) setCustomerGstin(sel.gstin);
                    setSelectedCustomer(sel.customer || null);

                    const companySettings = companySettingsService.getSettings();
                    const homeState = (companySettings.state_code || "32").trim();
                    const custGstin = sel.gstin || sel.customer?.gstin || "";
                    const custStateFromGstin = isValidGstin(custGstin) ? custGstin.trim().slice(0, 2) : "";
                    const custPlaceOfSupply = sel.customer?.place_of_supply || "";
                    const custStateCode = custStateFromGstin || (custPlaceOfSupply.slice(0, 2).match(/^\d{2}$/) ? custPlaceOfSupply.slice(0, 2) : homeState);
                    const isInterState = custStateCode !== "" && custStateCode !== homeState;

                    posCartService.setIsInterState(isInterState);
                    posCartService.setCustomer(
                      sel.customer?.id || "",
                      sel.name,
                      sel.gstin || "",
                      sel.customer?.place_of_supply || "",
                      sel.phone || ""
                    );
                    refreshCartState();
                  }}
                  onQuickAddSuccess={(cust) => {
                    showNotification(`Added new customer: ${cust.name}`);
                  }}
                />
                {activePriceList && (
                  <span
                    className="inline-flex items-center gap-1 rounded-full border border-ok-line bg-ok-bg px-2 py-0.5 text-xs font-semibold text-ok"
                    title="Customer-specific negotiated rates applied"
                  >
                    <BadgeIndianRupee className="h-3 w-3" />
                    {activePriceList}
                  </span>
                )}
              </div>
            </>
          )}

          {/* GAP-01 / SPR-006: `off` is the owner saying this store keeps no
              salesperson column — the field, not just the check, disappears. */}
          {appSettingsState.salesperson_on_bill !== "off" && (
            <>
              <div className="h-6 w-px bg-line hidden sm:block" />
              <SalespersonCombobox
                value={salespersonName}
                onChangeText={setSalespersonName}
                selected={selectedSalesperson}
                inputRef={salespersonInputRef}
                required={salespersonRequired}
                onSelect={(person) => {
                  setSelectedSalesperson(person);
                  posCartService.setSalesperson(person?.id || "", person?.name || "");
                }}
              />
            </>
          )}

          {posHeaders.find((h) => h.id === "customer_phone")?.visible !== false && (
            <input
              type="text"
              value={customerPhone}
              onChange={(e) => handleCustomerPhoneChange(e.target.value)}
              placeholder="Mobile (+91)"
              className="w-28 rounded border border-line bg-surface px-2.5 py-1 text-xs font-mono font-medium text-ink placeholder-ink-2 focus:border-accent focus:outline-none"
            />
          )}

          {posHeaders.find((h) => h.id === "customer_gstin")?.visible && (
            <input
              type="text"
              value={customerGstin}
              onChange={(e) => handleCustomerGstinChange(e.target.value)}
              placeholder="GSTIN"
              maxLength={15}
              aria-invalid={Boolean(customerGstin.trim()) && !isValidGstin(customerGstin)}
              title={
                customerGstin.trim() && !isValidGstin(customerGstin)
                  ? "Invalid GSTIN — must be 15 characters (e.g. 32AABCU9603R1ZM)"
                  : "Customer GSTIN (optional, 15 characters)"
              }
              className={`w-32 rounded border bg-surface px-2.5 py-1 text-xs font-mono text-ink placeholder-ink-2 focus:outline-none uppercase ${
                customerGstin.trim() && !isValidGstin(customerGstin)
                  ? "border-danger focus:border-danger"
                  : "border-line focus:border-accent"
              }`}
            />
          )}

          {isClinicalSupported(appSettingsState.store_type) && posHeaders.find((h) => h.id === "doctor")?.visible && (
            <input
              ref={doctorInputRef}
              type="text"
              value={doctorName}
              onChange={(e) => {
                setDoctorName(e.target.value);
                posCartService.setPrescriptionMeta({ doctor_name: e.target.value });
              }}
              placeholder="Dr. Name"
              className="w-28 rounded border border-line bg-surface px-2.5 py-1 text-xs font-medium text-ink placeholder-ink-2 focus:border-accent focus:outline-none"
            />
          )}

          {isClinicalSupported(appSettingsState.store_type) && posHeaders.find((h) => h.id === "patient")?.visible && (
            <input
              ref={patientInputRef}
              type="text"
              value={patientName}
              onChange={(e) => {
                setPatientName(e.target.value);
                posCartService.setPrescriptionMeta({ patient_name: e.target.value });
              }}
              placeholder="Patient Name"
              className="w-28 rounded border border-line bg-surface px-2.5 py-1 text-xs font-medium text-ink placeholder-ink-2 focus:border-accent focus:outline-none"
            />
          )}

          {posHeaders.find((h) => h.id === "notes")?.visible && (
            <input
              type="text"
              value={billNotes}
              onChange={(e) => setBillNotes(e.target.value)}
              placeholder="Bill Remarks"
              className="w-32 rounded border border-line bg-surface px-2.5 py-1 text-xs font-medium text-ink placeholder-ink-2 focus:border-accent focus:outline-none"
            />
          )}
        </div>

        {/* Bill actions. Hold, Recall and Find bill are used on many bills and stay one key away;
            quotation, sales order and column set-up sit in "More" with their labels. */}
        <div className="ml-auto flex shrink-0 items-center gap-1.5">
          <Button
            size="sm"
            icon={PauseCircle}
            onClick={handleHoldBill}
            shortcut={shortcutLabel("holdBill", "pos")}
            aria-label={`Hold (${shortcutLabel("holdBill", "pos")})`}
          >
            Hold
          </Button>
          <Button
            size="sm"
            icon={PlayCircle}
            onClick={openRecallModal}
            shortcut={shortcutLabel("recallBill", "pos")}
            aria-label={`Recall (${shortcutLabel("recallBill", "pos")})${heldBills.length > 0 ? `, ${heldBills.length} held` : ""}`}
          >
            Recall
            {heldBills.length > 0 && (
              <span className="rounded-full border border-accent bg-accent-soft px-1.5 text-xs font-medium leading-4 text-accent">
                {heldBills.length}
              </span>
            )}
          </Button>
          <Button
            size="sm"
            icon={FileText}
            onClick={() => navigate("/bills")}
            shortcut={shortcutLabel("navBills", "global")}
            title={`Recall / Find Past Bills (${shortcutLabel("navBills", "global")})`}
            className="hidden lg:inline-flex"
          >
            Find bill
          </Button>
          <MenuButton
            label="More"
            align="right"
            items={[
              {
                id: "save-quote",
                label: isSavingQuotation ? "Saving quote…" : "Save as quotation",
                icon: FileText,
                disabled: isSavingQuotation || Boolean(editingInvoice),
                onSelect: handleSaveQuotation,
              },
              {
                id: "save-order",
                label: isSavingOrder ? "Saving order…" : "Save as sales order",
                icon: ClipboardList,
                disabled: isSavingOrder || Boolean(editingInvoice),
                onSelect: handleSaveSalesOrder,
              },
              {
                id: "open-orders",
                label: "Open sales orders",
                icon: FolderOpen,
                disabled: Boolean(editingInvoice),
                onSelect: () => setIsOrderRecallOpen(true),
              },
              {
                id: "find-bill",
                label: "Find past bill",
                icon: FileText,
                shortcut: shortcutLabel("navBills", "global"),
                onSelect: () => navigate("/bills"),
              },
              {
                id: "columns",
                label: "Columns and bill fields",
                icon: Sliders,
                shortcut: "Ctrl+Shift+C",
                onSelect: () => setIsColumnsModalOpen(true),
              },
            ]}
          />
        </div>
      </div>

      {/* Editing Mode Banner */}
      {editingInvoice && (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-warn-line bg-warn-bg px-4 py-2.5 shadow-sm text-xs text-warn">
          <div className="flex items-center gap-2">
            <span className="flex h-2.5 w-2.5 rounded-full bg-warn" />
            <span className="font-semibold text-warn">
              Editing Invoice: {editingInvoice.invoice_number}
            </span>
            <span className="text-warn">
              (Original Total: {formatINR(editingInvoice.grand_total)} • Billed on {editingInvoice.invoice_date})
            </span>
          </div>

          <div className="flex items-center gap-3">
            <span className="text-xs text-warn font-medium hidden sm:inline">
              Changes will reverse original stock and update ledger atomically on Save (F12)
            </span>
            <button
              onClick={() => {
                if (lines.length > 0 && !window.confirm("Discard changes and release the edit lock?")) {
                  return;
                }
                cancelEditingMode();
              }}
              title={`Cancel editing and release the invoice lock (${shortcutLabel("cancelEdit", "edit")})`}
              className="rounded bg-warn-bg px-3 py-1 text-xs font-semibold text-warn hover:bg-warn transition-colors shadow-xs"
            >
              Cancel Editing ({shortcutLabel("cancelEdit", "edit")})
            </button>
          </div>
        </div>
      )}

      {/* Quotation Conversion Banner */}
      {sourceQuotation && !editingInvoice && (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-accent bg-accent-soft px-4 py-2.5 shadow-sm text-xs text-accent">
          <div className="flex items-center gap-2">
            <FileText className="h-4 w-4 text-accent" />
            <span className="font-semibold text-accent">
              Converting Quotation: {sourceQuotation.invoice_number}
            </span>
            <span className="text-accent">
              Review quantities and save as a bill. The quotation will be marked converted.
            </span>
          </div>
          <button
            onClick={() => {
              setSourceQuotation(null);
              posCartService.clearCart();
              refreshCartState();
              showNotification("Quotation conversion cancelled. Started a new bill.");
            }}
            className="rounded bg-accent-soft px-3 py-1 text-xs font-semibold text-accent hover:bg-accent transition-colors shadow-xs"
          >
            Cancel Conversion
          </button>
        </div>
      )}

      {/* Main Billing Workspace: Search & High-Speed Items Grid */}
      <div className="flex min-h-0 flex-1 flex-col overflow-hidden rounded border border-line bg-surface">
        {/* Product / Barcode Search Bar (only in search_bar mode) */}
        {productEntryStyle === "search_bar" && (
          <div className="relative border-b border-line p-3 bg-canvas">
            <div className="relative flex items-center">
              <Search className="absolute left-3.5 h-4 w-4 text-ink-3" />
              <input
                ref={searchInputRef}
                type="text"
                value={searchQuery}
                onChange={(e) => {
                  setSearchQuery(e.target.value);
                  setSearchOpen(e.target.value.trim().length > 0);
                  updateDropdownPosition();
                }}
                onKeyDown={handleBarcodeOrEnter}
                onFocus={() => {
                  setFocusContext("search");
                  setSelectedRowIndex(null);
                  if (searchQuery.trim().length > 0) {
                    setSearchOpen(true);
                  }
                  if (searchQuery.trim().length > 0 && searchResults.length === 0) {
                    const { query } = parseBillingEntry(searchQuery);
                    productsStore.searchProducts(query).then((res) => {
                      setSearchResults(res);
                      setSelectedSearchIndex(0);
                      updateDropdownPosition();
                    });
                  } else if (searchResults.length > 0) {
                    updateDropdownPosition();
                  }
                }}
                onBlur={(e) => {
                  const related = e.relatedTarget as Node | null;
                  if (dropdownRef.current && related && dropdownRef.current.contains(related)) {
                    return;
                  }
                  setTimeout(() => {
                    setSearchResults([]);
                    setSearchOpen(false);
                  }, 180);
                }}
                placeholder="Scan barcode or type item / product name (Press Enter)... [F1]"
                className="w-full rounded border border-line bg-surface pl-10 pr-24 py-2 text-xs font-medium text-ink placeholder-ink-2 focus:border-accent focus:outline-none shadow-2xs transition-colors"
              />
              <div className="absolute right-3 flex items-center gap-1.5 text-xs text-ink-2">
                <Barcode className="h-4 w-4 text-ink-3" />
                <span>Scanner Ready</span>
              </div>
            </div>
          </div>
        )}

        {/* Search Dropdown Results rendered in React Portal */}
        {searchOpen && searchQuery.trim().length > 0 && dropdownPosition && createPortal(
          <div
            ref={dropdownRef}
            style={{
              position: "fixed",
              top: `${dropdownPosition.top}px`,
              left: `${dropdownPosition.left}px`,
              width: `${dropdownPosition.width}px`,
              zIndex: 9999,
            }}
            className="max-h-72 overflow-y-auto rounded border border-line bg-surface shadow-dropdown divide-y divide-line-soft"
          >
            <ProductSearchDropdown
              results={searchResults}
              query={parseBillingEntry(searchQuery).query}
              selectedIndex={selectedSearchIndex}
              canQuickAdd={canQuickAddProduct}
              onHighlight={(index) => setSelectedSearchIndex(index)}
              onSelect={(prod) => {
                const { qty, loose } = parseBillingEntry(searchQuery);
                selectProductAndAddToCart(prod, qty, loose).then((handled) => {
                  if (!handled) return;
                  setSearchQuery("");
                  setSearchResults([]);
                });
              }}
              onQuickAdd={openProductQuickAdd}
            />
          </div>,
          document.body
        )}

        {/* Dynamic POS Grid Table */}
        {(() => {
          const visibleCols: ColumnSetting[] = (posColumns && posColumns.length > 0 ? posColumns : DEFAULT_COLUMNS)
            .filter((c: ColumnSetting) => c.visible !== false)
            .sort((a: ColumnSetting, b: ColumnSetting) => (a.order || 0) - (b.order || 0));

          // Quantity is drawn as three columns, so full-width rows span two more.
          const singleQty = Boolean(appSettingsState.sell_loose_only);
          const gridColSpan = visibleCols.length + (!singleQty && visibleCols.some((c) => c.id === "qty") ? 2 : 0);

          const renderInlineEntryRow = () => (
            <PosGridRow
              singleQty={singleQty}
              idx={lines.length}
              line={draftLine}
              isDraft={true}
              isSelected={selectedRowIndex === null && focusContext === "search"}
              visibleCols={visibleCols}
              doctorName={doctorName}
              searchQuery={searchQuery}
              onSearchChange={(val) => {
                setSearchQuery(val);
                setSearchOpen(val.trim().length > 0);
                updateDropdownPosition();
              }}
              onSearchFocus={() => {
                setFocusContext("search");
                if (searchQuery.trim().length > 0) {
                  setSearchOpen(true);
                }
                if (searchQuery.trim().length > 0 && searchResults.length === 0) {
                  const { query } = parseBillingEntry(searchQuery);
                  productsStore.searchProducts(query).then((res) => {
                    setSearchResults(res);
                    setSelectedSearchIndex(0);
                    updateDropdownPosition();
                  });
                } else if (searchResults.length > 0) {
                  updateDropdownPosition();
                }
              }}
              onSearchBlur={(e) => {
                const related = e.relatedTarget as Node | null;
                if (dropdownRef.current && related && dropdownRef.current.contains(related)) {
                  return;
                }
                setTimeout(() => {
                  setSearchResults([]);
                  setSearchOpen(false);
                }, 180);
              }}
              onSearchKeyDown={handleBarcodeOrEnter}
              searchInputRef={entryProductInputRef}
              isDropdownOpen={searchOpen && searchQuery.trim().length > 0}
              onSelectRow={() => handleFocusSearch()}
              onQtyChange={(newPacks, newLoose) => {
                setEntryPacks(newPacks);
                setEntryLoose(newLoose);
              }}
              onFreeQtyChange={(newFreePacks, newFreeLoose) => {
                setEntryFreePacks(newFreePacks);
                setEntryFreeLoose(newFreeLoose);
              }}
              onQtyEnter={() => commitEntryRow()}
              onRateChange={(newPrice, basis) => {
                setEntryRate(newPrice);
                setEntryRateBasis(basis);
              }}
              onDiscountClick={() => {
                const cur = Number(entryDiscount) || 0;
                const next = cur === 0 ? 5 : cur === 5 ? 10 : 0;
                setEntryDiscount(next);
              }}
              onEditProductBatch={() => {
                if (entryDraftProduct) {
                  setSelectedProductForBatch(entryDraftProduct);
                  productsStore.getBatchesForProduct(entryDraftProduct.id, false).then((b) => {
                    setProductBatches(b);
                  });
                }
              }}
              onEditConversion={() => {
                if (entryDraftProduct && draftLine) {
                  setSelectedLineForConversion(draftLine);
                }
              }}
              onClearDraft={() => {
                setEntryDraftProduct(null);
                setEntryDraftBatch(null);
                setSearchQuery("");
                setSearchResults([]);
                setTimeout(() => entryProductInputRef.current?.focus(), 40);
              }}
              onCommitDraft={() => commitEntryRow()}
              onRemoveLine={() => {
                setEntryDraftProduct(null);
                setEntryDraftBatch(null);
                setSearchQuery("");
                setSearchResults([]);
                setTimeout(() => entryProductInputRef.current?.focus(), 40);
              }}
            />
          );

          return (
            <div className="min-h-0 flex-1 overflow-auto">
              <table role="grid" aria-label="POS Billing Items" onKeyDownCapture={(e) => {
                handleGridArrowKey(e);
                handleGridEnterKey(e, handleFocusSearch);
              }} className="pos-sheet w-full border-separate border-spacing-0 text-left text-sm tabular">
                <thead className="sticky top-0 z-[1] bg-surface-subtle text-ink-2">
                  <tr>
                    {visibleCols.map((col: ColumnSetting) => {
                      if (col.id === "qty" && !singleQty) {
                        return (
                          <React.Fragment key="qty">
                            {([["Pack", 116], ["Conv.", 52], ["Loose", 116]] as const).map(([label, width]) => (
                              <th
                                key={label}
                                style={{ width: `${width}px` }}
                                scope="col"
                                className="h-8 px-1 text-center text-xs font-medium text-ink-2 whitespace-nowrap"
                              >
                                {label}
                              </th>
                            ))}
                          </React.Fragment>
                        );
                      }
                      let alignClass = "text-left";
                      if (["idx", "qty", "gst", "discount", "hsn", "free_qty", "actions"].includes(col.id)) {
                        alignClass = "text-center";
                      } else if (["mrp", "rate", "current_stock", "total"].includes(col.id)) {
                        alignClass = "text-right";
                      }
                      return (
                        <th
                          key={col.id}
                          style={col.width ? { width: `${col.width}px` } : undefined}
                          scope="col"
                          className={`h-8 px-2 ${alignClass} text-xs font-medium text-ink-2 whitespace-nowrap`}
                        >
                          {col.id === "gst" && (totals.igst_total > 0 || posCartService.getIsInterState())
                            ? "IGST %"
                            : col.label}
                        </th>
                      );
                    })}
                  </tr>
                </thead>
                <tbody>
                  {productEntryStyle === "inline_row" && entryRowPosition === "top" && renderInlineEntryRow()}
                  {lines.length === 0 ? (
                    productEntryStyle === "search_bar" ? (
                      <tr>
                        <td colSpan={gridColSpan} className="py-16 text-center text-ink-2">
                          <Barcode className="mx-auto h-8 w-8 text-ink-3 mb-2" />
                          <p className="font-semibold text-sm text-ink">Billing cart is empty</p>
                          <p className="text-xs text-ink-2 mt-0.5">Scan a barcode or type a product name to begin billing</p>
                        </td>
                      </tr>
                    ) : entryRowPosition === "bottom" ? (
                      <tr>
                        <td colSpan={gridColSpan} className="py-12 text-center text-ink-2">
                          <Barcode className="mx-auto h-7 w-7 text-ink-3 mb-1.5" />
                          <p className="font-medium text-xs text-ink-2">Enter products in the row below or scan barcode</p>
                        </td>
                      </tr>
                    ) : null
                  ) : (
                    lines.map((line, idx) => (
                      <PosGridRow
                        key={line.id}
                        singleQty={singleQty}
                        idx={idx}
                        line={line}
                        isJustAdded={line.id === justAddedLineId}
                        isSelected={selectedRowIndex === idx}
                        visibleCols={visibleCols}
                        doctorName={doctorName}
                        onSelectRow={() => handleSelectRow(idx)}
                        onQtyChange={(newPacks, newLoose) => {
                          posCartService.updateLineQuantity(line.id, newPacks, newLoose);
                          refreshCartState();
                        }}
                        onFreeQtyChange={(newFreePacks, newFreeLoose) => {
                          posCartService.updateLineFreeQuantity(line.id, newFreePacks, newFreeLoose);
                          refreshCartState();
                        }}
                        onQtyEnter={() => handleQtyEnterAdvance(idx)}
                        onRateChange={(newPrice, basis) => {
                          posCartService.updateLinePrice(line.id, newPrice, basis);
                          refreshCartState();
                        }}
                        onDiscountClick={() => {
                          setSelectedRowIndex(idx);
                          handleQuickDiscount(line);
                        }}
                        onEditProductBatch={() => {
                          setSelectedRowIndex(idx);
                          setSelectedLineForProductBatchEdit(line);
                        }}
                        onBatchNoCommit={(text) => void handleLineBatchNo(line, text)}
                        // A stocked batch's expiry is the server's: it records its own, not a typed one.
                        onExpiryCommit={line.isAdhocBatch ? (text) => void handleLineExpiry(line, text) : undefined}
                        onConversionCommit={(upp) => void handleLineConversion(line, upp)}
                        onMrpCommit={(mrp) => void handleLineMrp(line.id, mrp)}
                        onGstChange={(rate) => {
                          posCartService.updateLineGst(line.id, rate);
                          refreshCartState();
                        }}
                        onChangeProduct={() => {
                          setSelectedRowIndex(idx);
                          setProductPickerLineId(line.id);
                        }}
                        onChangeBatch={() => {
                          setSelectedRowIndex(idx);
                          void openBatchPickerForLine(line.id, line.product, line.selectedBatch.id);
                        }}
                        onEditConversion={() => {
                          setSelectedLineForConversion(line);
                        }}
                        onRemoveLine={() => removeLine(line.id)}
                      />
                    ))
                  )}
                </tbody>
                {productEntryStyle === "inline_row" && entryRowPosition === "bottom" && (
                  <tfoot className="sticky bottom-0 z-10 bg-surface shadow-[inset_0_2px_0_var(--accent)]">
                    {renderInlineEntryRow()}
                  </tfoot>
                )}
              </table>
            </div>
          );
        })()}

        {/* Additional Ledgers / Income — income ledgers only, never stock lines. These rows are
            priced by the same engine as the totals below, so the sale bills exactly what they show. */}
        <div
          className="border-t border-line bg-surface-subtle"
          data-inline-charges="true"
        >
          <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-1.5">
            <div className="flex flex-wrap items-center gap-3">
              <span className="text-xs font-semibold text-ink-2">
                Additional Ledgers / Income
              </span>
              {salesChargeRows.length > 0 && (
                <span className="rounded border border-line bg-surface px-1.5 py-0.5 text-xs font-mono text-ink">
                  {salesChargeRows.length} ledger{salesChargeRows.length === 1 ? "" : "s"}
                  {displayTotals.charge_total
                    ? ` · ₹ ${displayTotals.charge_total.toFixed(2)}`
                    : ""}
                </span>
              )}
              {incomeLedgers.length === 0 && (
                <span className="text-xs text-ink-2">
                  No income ledgers in this store yet — add one under Charge Heads.
                </span>
              )}
            </div>
            <button
              type="button"
              tabIndex={-1}
              onClick={addSalesLedgerRow}
              disabled={incomeLedgers.length === 0}
              className="inline-flex items-center gap-1 rounded border border-line bg-surface px-2 py-0.5 text-xs font-semibold text-ink hover:bg-surface-hover disabled:opacity-50 disabled:cursor-not-allowed"
            >
              <Plus className="h-3 w-3" /> Add ledger
            </button>
          </div>

          {salesChargeError && (
            <div className="mx-4 mb-1.5 flex items-center gap-1.5 rounded border border-danger-line bg-danger-bg px-2 py-1 text-xs font-semibold text-danger">
              <AlertCircle className="h-3.5 w-3.5 shrink-0" /> {salesChargeError}
            </div>
          )}

          {salesChargeRows.length > 0 && (
            <div className="max-h-44 overflow-y-auto">
              <table className="app-sheet w-full text-left text-xs">
                <thead className="sticky top-0 bg-surface-subtle text-xs text-ink-2">
                  <tr>
                    <th className="px-4 py-1 font-semibold">Ledger</th>
                    <th className="px-2 py-1 font-semibold text-right w-28">Amount ₹</th>
                    <th className="px-2 py-1 font-semibold text-right w-20">% of goods</th>
                    <th className="px-2 py-1 font-semibold text-right w-20">GST</th>
                    <th className="px-2 py-1 font-semibold text-right">Tax split</th>
                    <th className="px-2 py-1 w-8" />
                  </tr>
                </thead>
                <tbody className="divide-y divide-line-soft">
                  {salesChargeRows.map((row, index) => {
                    // A row still being keyed is not priced, so the engine's list is shorter;
                    // the charge id is what ties a priced line back to its row.
                    const figure = displayTotals.charges?.find(
                      (c) => String(c.charge_id) === row.external_id
                    );
                    const known = incomeLedgers.some((h) => h.code === row.head_code);
                    const percent =
                      salesChargePercentBase > 0 && row.amount !== null
                        ? Math.round(((Number(row.amount) || 0) / salesChargePercentBase) * 10000) / 100
                        : "";

                    return (
                      <tr key={row.external_id} className="text-ink">
                        <td className="px-4 py-1">
                          <select
                            aria-label={`Charge ledger row ${index + 1}`}
                            tabIndex={-1}
                            value={row.head_code}
                            onChange={(e) => chooseSalesLedger(index, e.target.value)}
                            className="w-full max-w-[220px] rounded border border-line bg-surface px-1.5 py-0.5 text-xs text-ink focus:border-accent focus:outline-none"
                          >
                            {!known && <option value={row.head_code}>{row.head_code || "— pick a ledger —"}</option>}
                            {incomeLedgers.map((head) => (
                              <option key={head.code} value={head.code}>
                                {head.name}
                              </option>
                            ))}
                          </select>
                        </td>
                        <td className="px-2 py-1 text-right">
                          <input
                            aria-label={`Charge amount row ${index + 1}`}
                            type="number"
                            step="0.01"
                            tabIndex={-1}
                            value={row.amount === null ? "" : row.amount}
                            onChange={(e) => {
                              const next = e.target.value === "" ? null : Number(e.target.value);
                              patchSalesChargeRow(index, {
                                amount: next === null || !Number.isFinite(next) ? null : Math.round(next * 100) / 100,
                              });
                            }}
                            className="w-24 text-right font-mono rounded border border-line bg-surface px-1.5 py-0.5 text-xs text-ink focus:border-accent focus:outline-none"
                          />
                        </td>
                        <td className="px-2 py-1 text-right">
                          <input
                            aria-label={`Charge percent row ${index + 1}`}
                            type="number"
                            step="0.01"
                            tabIndex={-1}
                            value={percent}
                            disabled={salesChargePercentBase <= 0}
                            onChange={(e) => {
                              const p = Number(e.target.value);
                              if (e.target.value === "" || !Number.isFinite(p)) {
                                patchSalesChargeRow(index, { amount: null });
                                return;
                              }
                              patchSalesChargeRow(index, { amount: Math.round(salesChargePercentBase * p) / 100 });
                            }}
                            placeholder="—"
                            className="w-16 text-right font-mono rounded border border-line bg-surface px-1.5 py-0.5 text-xs text-ink focus:border-accent focus:outline-none disabled:opacity-50"
                          />
                        </td>
                        <td className="px-2 py-1 text-right font-mono text-xs">
                          {row.include_in_assessable ? (
                            <span className="text-ink-2" title="Spread into each item's taxable value; GST is charged at the item's own rate">
                              at item rate
                            </span>
                          ) : (
                            <span>{row.gst_percent}%</span>
                          )}
                        </td>
                        <td className="px-2 py-1 text-right font-mono text-xs text-ink-2">
                          {row.include_in_assessable ? (
                            <span>in goods GST</span>
                          ) : figure ? (
                            posCartService.getIsInterState() ? (
                              <span>IGST {formatINR(figure.igst_amount)}</span>
                            ) : (
                              <span>
                                C {formatINR(figure.cgst_amount)} + S {formatINR(figure.sgst_amount)}
                              </span>
                            )
                          ) : (
                            <span>—</span>
                          )}
                        </td>
                        <td className="px-2 py-1 text-right">
                          <button
                            type="button"
                            tabIndex={-1}
                            aria-label={`Remove charge row ${index + 1}`}
                            onClick={() => removeSalesChargeRow(index)}
                            className="inline-flex h-5 w-5 items-center justify-center rounded text-ink-2 hover:bg-danger-bg hover:text-danger"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>

        {/* Totals and settlement. Net payable is the largest figure on the screen. */}
        <div className="flex shrink-0 flex-wrap items-end justify-between gap-x-6 gap-y-2 border-t border-line bg-surface-subtle px-4 py-2">
          <dl className="flex flex-wrap items-end gap-x-5 gap-y-1 text-sm">
            <div className="flex flex-col">
              <dt className="text-xs text-ink-3">Items</dt>
              <dd className="font-medium tabular text-ink">
                {lines.length}
                {displayTotals.pendingLineCount > 0 && (
                  <span className="ml-1 inline-flex items-center gap-1 rounded border border-warn-line bg-warn-bg px-1 text-xs font-medium text-warn">
                    Pending line (1)
                  </span>
                )}
              </dd>
            </div>
            <div className="flex flex-col">
              <dt className="text-xs text-ink-3">Subtotal</dt>
              <dd className="font-medium tabular text-ink">{formatINR(displayTotals.taxable_subtotal)}</dd>
            </div>
            {displayTotals.line_discount_total > 0 && (
              <div className="flex flex-col">
                <dt className="text-xs text-ink-3">Line discount</dt>
                <dd className="font-medium tabular text-ink">−{formatINR(displayTotals.line_discount_total)}</dd>
              </div>
            )}
            <div className="flex flex-col">
              <dt className="text-xs text-ink-3">Bill discount</dt>
              <dd>
                <button
                  type="button"
                  tabIndex={-1}
                  onClick={() => setIsBillDiscountModalOpen(true)}
                  className="inline-flex items-center gap-1.5 rounded px-1 -mx-1 font-medium tabular text-ink hover:bg-surface-hover"
                  title={`${displayTotals.bill_discount_amount > 0 ? "Edit" : "Add"} Overall Bill Discount (Alt+F2 / Ctrl+F2)`}
                >
                  {displayTotals.bill_discount_amount > 0 ? (
                    <span>Bill Disc: -{formatINR(displayTotals.bill_discount_amount)}</span>
                  ) : (
                    <span className="text-ink-2">+ Bill Disc</span>
                  )}
                  <Kbd keys="Alt+F2" />
                </button>
              </dd>
            </div>
            <div className="flex flex-col">
              <dt className="text-xs text-ink-3">
                {displayTotals.igst_total > 0 || posCartService.getIsInterState() ? "IGST" : "GST"}
              </dt>
              <dd className="font-medium tabular text-ink">{formatINR(displayTotals.total_tax)}</dd>
            </div>
            {(displayTotals.charge_total ?? 0) !== 0 && (
              <div className="flex flex-col">
                <dt className="text-xs text-ink-3">Charges</dt>
                <dd className="font-medium tabular text-ink">
                  {(displayTotals.charge_total ?? 0) >= 0 ? "+" : "−"}
                  {formatINR(Math.abs(displayTotals.charge_total ?? 0))}
                </dd>
              </div>
            )}
            <div className="flex flex-col">
              <dt className="text-xs text-ink-3">
                Round-off{posCartService.getManualRoundOff() !== null && <span className="ml-1 text-accent">(edited)</span>}
              </dt>
              <dd>
                <button
                  type="button"
                  tabIndex={-1}
                  onClick={() => setIsRoundOffModalOpen(true)}
                  className="inline-flex items-center gap-1.5 rounded px-1 -mx-1 font-medium tabular text-ink hover:bg-surface-hover"
                  title="Adjust Round-Off / Net Payable (Alt+R)"
                >
                  <span>
                    {displayTotals.round_off >= 0 ? "+" : "−"}
                    {formatINR(Math.abs(displayTotals.round_off))}
                  </span>
                  <Kbd keys="Alt+R" />
                </button>
              </dd>
            </div>
          </dl>

          <div className="flex flex-wrap items-end justify-end gap-4">
            {!editingInvoice && (() => {
              const configured = companySettingsService.getSettings().payments?.modes;
              return (
                <PosPaymentBar
                  modes={enabledTenderModes(configured?.length ? configured : DEFAULT_PAYMENT_MODES)}
                  tenders={tenders}
                  touched={paymentTouched}
                  due={displayTotals.grand_total}
                  calc={tenderCalc}
                  disabled={isFinalizing || (lines.length === 0 && !draftLine)}
                  onAmount={handleBarAmount}
                  onSubmit={() => checkout()}
                  onLeave={handleFocusSearch}
                  onShowQr={openPaymentOptions}
                />
              );
            })()}
            <button
              type="button"
              tabIndex={-1}
              className="group text-right"
              onClick={() => setIsRoundOffModalOpen(true)}
              title="Click to adjust round-off / net payable (Alt+R)"
            >
              <span className="block text-sm text-ink-2 group-hover:text-ink">Net payable</span>
              <span className="block text-display font-semibold leading-none tabular text-ink" data-testid="pos-net-payable">
                {formatINR(displayTotals.grand_total)}
              </span>
            </button>

            <Button
              variant="primary"
              size="lg"
              icon={Printer}
              shortcut="F12"
              onClick={() => checkout()}
              disabled={
                isFinalizing ||
                (lines.length === 0 && !draftLine) ||
                Boolean(activeStore && activeStore.is_active === false)
              }
              aria-label={editingInvoice ? "Review changes (F12)" : "Save & Print (F12)"}
            >
              {editingInvoice ? "Review changes" : isFinalizing ? "Saving..." : <>Save &amp; Print</>}
            </Button>
            {!editingInvoice && (
              <Button
                size="lg"
                onClick={openPaymentOptions}
                disabled={isFinalizing || lines.length === 0}
                title="Split, other modes, coupons, points, WhatsApp, email, print choice"
              >
                More
              </Button>
            )}
          </div>
        </div>

        {/* Contextual Keyboard Shortcut Hint Bar */}
        <PosShortcutHintBar
          context={activeHintContext}
          onOpenShortcutsModal={() => setIsShortcutsModalOpen(true)}
          onFocusSearch={handleFocusSearch}
          onCheckout={() => checkout()}
          onHold={handleHoldBill}
          onRecall={openRecallModal}
          onNewBill={cancelEditingMode}
          onColumnsConfig={() => setIsColumnsModalOpen(true)}
        />
      </div>

      {/* Batch Selection Modal (FEFO Order with keyboard navigation & ARIA listbox) */}
      {selectedProductForBatch && (() => {
        const appSettings = companySettingsService.getSettings();
        const allowSellingOutOfStock = appSettings.inventory?.allowSellingOutOfStock || "always";
        const allowExpiredBatchSale = appSettings.inventory?.allowExpiredBatchSale || "warn_confirm";

        return (
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="batch-modal-title"
            className="fixed inset-0 z-50 flex items-center justify-center bg-scrim p-4 select-none font-sans duration-100"
          >
            <div className="w-full max-w-lg rounded bg-surface shadow-dialog overflow-hidden border border-line">
              <div className="flex items-center justify-between border-b border-line px-4 py-3 bg-canvas">
                <div>
                  <h3 id="batch-modal-title" className="text-xs font-semibold text-ink">
                    Select Batch (FEFO Order): {selectedProductForBatch.name}
                  </h3>
                  <p className="text-xs text-ink-3 mt-0.5">
                    Use ↑/↓ arrows to navigate, Enter to select, Esc to cancel
                  </p>
                </div>
                <button
                  onClick={closeBatchModal}
                  className="text-ink-3 hover:text-ink-2 rounded p-1 transition-colors"
                  aria-label="Close batch selection"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>

              <div
                ref={batchListRef}
                role="listbox"
                id="batch-listbox"
                tabIndex={0}
                aria-label="Select Batch (FEFO Order)"
                aria-activedescendant={
                  productBatches.length > 0 ? `batch-option-${selectedBatchIndex}` : undefined
                }
                className="max-h-64 overflow-y-auto divide-y divide-line-soft outline-none focus:ring-1 focus:ring-accent"
              >
                {productBatches.map((b, idx) => {
                  const isSelected = idx === selectedBatchIndex;
                  const selectable = isBatchSelectable(
                    b,
                    undefined,
                    allowSellingOutOfStock !== "never",
                    allowExpiredBatchSale !== "block"
                  );
                  const isExpired = isBatchExpired(b.expiry_date);
                  const isOutOfStock = (b.stock_qty || 0) <= 0;

                  return (
                    <div
                      key={b.id}
                      id={`batch-option-${idx}`}
                      role="option"
                      aria-selected={isSelected}
                      aria-disabled={!selectable}
                      onMouseEnter={() => setSelectedBatchIndex(idx)}
                      onClick={() => {
                        if (selectable) {
                          addBatchToCart(b);
                        } else {
                          showNotification(
                            isExpired
                              ? "This batch has expired and cannot be billed"
                              : "This batch is out of stock",
                            "error"
                          );
                        }
                      }}
                      className={`flex items-center justify-between px-4 py-2.5 text-xs transition-colors ${
                        !selectable
                          ? isSelected
                            ? "bg-canvas text-ink-3 border-l-4 border-l-line pl-3 cursor-not-allowed"
                            : "bg-surface-subtle text-ink-3 cursor-not-allowed opacity-60"
                          : isSelected
                          ? "bg-accent-soft text-accent border-l-4 border-l-accent pl-3 ring-1 ring-accent font-medium cursor-pointer"
                          : "hover:bg-surface-subtle text-ink cursor-pointer"
                      }`}
                    >
                      <div>
                        <div className="flex items-center gap-2">
                          <span className="font-mono font-semibold text-ink">{b.batch_no}</span>
                          {idx === 0 && selectable && (
                            <span className="rounded bg-accent-soft px-1.5 py-0.2 text-xs font-semibold text-accent">
                              FEFO Recommendation
                            </span>
                          )}
                          {isExpired && (
                            <span className="rounded bg-danger-bg px-1.5 py-0.2 text-xs font-semibold text-danger">
                              Expired
                            </span>
                          )}
                          {isOutOfStock && !isExpired && (
                            <span className="rounded bg-warn-bg text-warn border border-warn-line font-semibold px-1.5 py-0.2 text-xs">
                              Out of Stock
                            </span>
                          )}
                        </div>
                        <div className="flex items-center gap-3 text-xs mt-0.5">
                          <span className={isExpired ? "text-danger font-semibold" : "text-ink-3"}>
                            Exp: {formatExpiryDisplay(b.expiry_date)}
                          </span>
                          {b.rack_location && (
                            <span className="text-ink-3">Rack: {b.rack_location}</span>
                          )}
                          {b.shelf_location && (
                            <span className="text-ink-3">Shelf: {b.shelf_location}</span>
                          )}
                        </div>
                      </div>
                      <div className="text-right shrink-0 ml-4">
                        <p className="font-semibold text-ink">
                          {formatINR((b.selling_rate || b.mrp || selectedProductForBatch.sel_rate))}
                        </p>
                        <span
                          className={`inline-block mt-0.5 rounded px-2 py-0.5 text-xs font-semibold ${
                            isExpired
                              ? "bg-danger-bg text-danger"
                              : isOutOfStock
                              ? "bg-warn-bg text-warn font-semibold border border-warn-line"
                              : "bg-ok-bg text-ok"
                          }`}
                        >
                          {formatStock(b.stock_qty, b.units_per_pack || selectedProductForBatch.units_per_pack)} in stock
                        </span>
                      </div>
                    </div>
                  );
                })}
              </div>

              <div className="border-t border-line px-4 py-2.5 bg-surface-subtle flex items-center justify-between text-xs text-ink-3">
                <span>
                  Navigate with <kbd className="font-mono bg-surface px-1 py-0.5 rounded border border-line text-ink">↑</kbd> <kbd className="font-mono bg-surface px-1 py-0.5 rounded border border-line text-ink">↓</kbd>
                </span>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={async () => {
                      if (!selectedProductForBatch) return;
                      const adhocBatch: ProductBatch = {
                        id: `batch_adhoc_${selectedProductForBatch.id}_${Date.now()}`,
                        product_id: selectedProductForBatch.id,
                        batch_no: "NO_BATCH",
                        expiry_date: "",
                        stock_qty: 0,
                        mrp: selectedProductForBatch.mrp,
                        selling_rate: selectedProductForBatch.sel_rate,
                        purchase_rate: selectedProductForBatch.sel_rate * 0.7,
                      };
                      if (batchPickerLineId) {
                        const targetLineId = batchPickerLineId;
                        await posCartService.swapLineProductAndBatch(
                          targetLineId,
                          selectedProductForBatch,
                          adhocBatch,
                          false
                        );
                        refreshCartState();
                        closeBatchModal();
                        const targetIdx = posCartService.getLines().findIndex((l) => l.id === targetLineId);
                        if (targetIdx >= 0) setSelectedRowIndex(targetIdx);
                        return;
                      }
                      posCartService.addProductToCart(selectedProductForBatch, adhocBatch, 1, 0, { isAdhocBatch: true });
                      refreshCartState();
                      closeBatchModal();
                      setSearchQuery("");
                      setSearchResults([]);
                    }}
                    className="rounded border border-accent bg-accent-soft px-2.5 py-1 text-accent hover:bg-accent-soft text-xs font-semibold"
                  >
                    + Ad-hoc Batch
                  </button>
                  <button
                    type="button"
                    onClick={closeBatchModal}
                    className="rounded px-2.5 py-1 text-ink-2 hover:bg-surface-hover text-xs"
                  >
                    Cancel (Esc)
                  </button>
                  <button
                    type="button"
                    disabled={
                      productBatches.length === 0 ||
                      !isBatchSelectable(
                        productBatches[selectedBatchIndex],
                        undefined,
                        allowSellingOutOfStock !== "never",
                        allowExpiredBatchSale !== "block"
                      )
                    }
                    onClick={() => {
                      const b = productBatches[selectedBatchIndex];
                      if (
                        b &&
                        isBatchSelectable(
                          b,
                          undefined,
                          allowSellingOutOfStock !== "never",
                          allowExpiredBatchSale !== "block"
                        )
                      ) {
                        addBatchToCart(b);
                      }
                    }}
                    className="rounded bg-accent px-3 py-1 font-semibold text-accent-ink hover:bg-accent-hover disabled:opacity-50 disabled:cursor-not-allowed text-xs transition-colors shadow-xs"
                  >
                    Select Batch (Enter)
                  </button>
                </div>
              </div>
            </div>
          </div>
        );
      })()}

      {/* Payment options (More): a panel above the totals bar */}
      {isTenderModalOpen && (() => {
        const appSettings = companySettingsService.getSettings();
        const rawModes: PaymentModeConfig[] = appSettings.payments?.modes?.length ? appSettings.payments.modes : DEFAULT_PAYMENT_MODES;
        const modeConfigs: Record<string, PaymentModeConfig> = {};
        for (const m of rawModes) {
          modeConfigs[m.name] = m;
        }
        const upiLine = tenders.find((t) => t.mode === "UPI" && t.amount > 0);
        const creditLine = tenders.find((t) => t.mode === "Credit" && t.amount > 0);
        // A recalled held bill carries its customer as stored, which may hold server decimal strings.
        const customerBalance = Number(selectedCustomer?.current_balance ?? selectedCustomer?.outstanding_balance) || 0;
        const customerCreditLimit = Number(selectedCustomer?.credit_limit) || 0;
        const hasNamedCustomer = Boolean(selectedCustomer || (customerName && customerName.trim() !== "Walk-in Customer"));
        // Same list, same order, as the settlement keys: the button numbers are positions here.
        const availableModes = enabledTenderModes(rawModes);

        return (
          <div className="fixed inset-0 z-40 select-none font-sans" onMouseDown={(e) => e.target === e.currentTarget && setIsTenderModalOpen(false)}>
            <div className="absolute bottom-28 right-3 flex w-[min(48rem,calc(100vw-1.5rem))] max-h-[calc(100vh-9rem)] flex-col rounded bg-surface shadow-dialog overflow-hidden border border-line">
              {/* Modal Header */}
              <div className="flex items-center justify-between border-b border-line-soft px-5 py-3 shrink-0">
                <div>
                  <div className="flex items-center gap-2 mb-0.5">
                    <h3 className="text-lg font-semibold text-ink">Payment options</h3>
                    {(() => {
                      const activeStore = storeRegistryService.getActiveStore();
                      if (!activeStore) return null;
                      return (
                        <span
                          className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full text-xs font-semibold border"
                          style={{
                            backgroundColor: `${activeStore.color}15`,
                            borderColor: `${activeStore.color}40`,
                            color: activeStore.color,
                          }}
                        >
                          <span className="w-1.5 h-1.5 rounded-full" style={{ backgroundColor: activeStore.color }} />
                          {activeStore.alias || activeStore.name}
                        </span>
                      );
                    })()}
                  </div>
                </div>
                <button
                  onClick={() => setIsTenderModalOpen(false)}
                  className="text-ink-2 hover:text-ink p-1.5 rounded hover:bg-surface transition-colors cursor-pointer"
                  title="Close (Esc)"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>

              {/* Totals stay in view while the tender lines scroll. */}
                {/* 1. Live totals: total due is the figure to read; status carries an icon and words. */}
              <div className="flex shrink-0 flex-wrap items-end justify-between gap-4 border-b border-line-soft px-5 py-3">
                <div>
                  <span className="block text-sm text-ink-2">Total Due</span>
                  <span className="block text-display font-semibold leading-none tabular text-ink">{formatINR(totals.grand_total)}</span>
                </div>
                <dl className="flex items-end gap-6 text-right">
                  <div>
                    <dt className="text-sm text-ink-2">Paid So Far</dt>
                    <dd className="text-lg font-medium tabular text-ink">{formatINR(tenderCalc.totalPaid)}</dd>
                  </div>
                  <div>
                    <dt className="text-sm text-ink-2">
                      {tenderCalc.nonCashOverpaid
                        ? "Non-Cash Overpaid"
                        : tenderCalc.isFullyPaid
                        ? tenderCalc.changeDue > 0
                          ? "Change Due"
                          : "Settlement Status"
                        : "Balance Remaining"}
                    </dt>
                    <dd
                      className={`inline-flex items-center gap-1.5 text-lg font-medium tabular ${
                        tenderCalc.nonCashOverpaid ? "text-danger" : tenderCalc.isFullyPaid ? "text-ok" : "text-warn"
                      }`}
                    >
                      {tenderCalc.nonCashOverpaid ? (
                        <AlertCircle aria-hidden="true" className="h-4 w-4" />
                      ) : tenderCalc.isFullyPaid ? (
                        <CheckCircle aria-hidden="true" className="h-4 w-4" />
                      ) : (
                        <Clock aria-hidden="true" className="h-4 w-4" />
                      )}
                      {tenderCalc.nonCashOverpaid
                        ? "Blocked"
                        : tenderCalc.isFullyPaid
                        ? tenderCalc.changeDue > 0
                          ? formatINR(tenderCalc.changeDue)
                          : "Fully Paid"
                        : formatINR(tenderCalc.balanceRemaining)}
                    </dd>
                  </div>
                </dl>
              </div>

              {/* Scrollable Body */}
              <div className="flex-1 overflow-y-auto p-4 sm:p-5 space-y-4">
                {/* Non-cash Overpayment Error Alert */}
                {tenderCalc.nonCashOverpaid && (
                  <div className="flex items-center gap-2 rounded-lg bg-danger-bg border border-danger-line p-2.5 text-xs text-danger">
                    <AlertCircle className="h-4 w-4 shrink-0 text-danger" />
                    <span>Non-cash tender (UPI, Card, Bank) cannot exceed the bill amount. Change is only returned for Cash tenders.</span>
                  </div>
                )}

                {/* Coupons & Loyalty Redemption */}
                <div className="rounded-lg border border-line bg-surface p-3 space-y-2">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="text-xs font-semibold text-ink flex items-center gap-1.5">
                      <Gift className="h-3.5 w-3.5 text-accent" />
                      Coupons &amp; Loyalty
                    </span>
                    <div className="flex items-center gap-1.5">
                      {appliedCoupon && (
                        <span className="inline-flex items-center gap-1 rounded bg-ok-bg border border-ok-line px-2 py-0.5 text-xs font-semibold text-ok">
                          {appliedCoupon.code} · -{formatINR(appliedCoupon.discount_amount)}
                          <button
                            type="button"
                            onClick={handleRemoveCoupon}
                            className="text-ok hover:text-ok cursor-pointer"
                            title="Remove coupon"
                          >
                            <X className="h-3 w-3" />
                          </button>
                        </span>
                      )}
                      {pointsRedemption && (
                        <span className="inline-flex items-center gap-1 rounded bg-accent-soft border border-accent px-2 py-0.5 text-xs font-semibold text-accent">
                          {pointsRedemption.points} pts · -{formatINR(pointsRedemption.discount_amount)}
                          <button
                            type="button"
                            onClick={handleRemovePoints}
                            className="text-accent hover:text-accent cursor-pointer"
                            title="Remove point redemption"
                          >
                            <X className="h-3 w-3" />
                          </button>
                        </span>
                      )}
                    </div>
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                    <div className="flex items-center gap-1.5">
                      <input
                        value={couponCodeInput}
                        onChange={(e) => setCouponCodeInput(e.target.value.toUpperCase())}
                        onKeyDown={(e) => {
                          if (e.key === "Enter") {
                            e.preventDefault();
                            if (!couponBusy) void handleApplyCoupon();
                          }
                        }}
                        placeholder="Coupon code"
                        disabled={Boolean(appliedCoupon) || couponBusy}
                        className="flex-1 min-w-0 px-2.5 py-1.5 text-xs font-mono rounded-lg border border-line bg-surface-subtle text-ink placeholder-ink-3 focus:outline-none focus:ring-2 focus:ring-accent disabled:opacity-60"
                      />
                      <button
                        type="button"
                        onClick={() => void handleApplyCoupon()}
                        disabled={Boolean(appliedCoupon) || couponBusy || !couponCodeInput.trim()}
                        className="px-3 py-1.5 text-xs font-semibold rounded-lg bg-accent hover:bg-accent-hover text-accent-ink disabled:opacity-50 cursor-pointer"
                      >
                        {couponBusy ? "Checking…" : "Apply"}
                      </button>
                    </div>
                    <div className="flex items-center gap-1.5">
                      <input
                        type="number"
                        min={0}
                        value={pointsToRedeem}
                        onChange={(e) => setPointsToRedeem(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === "Enter") {
                            e.preventDefault();
                            handleApplyPoints();
                          }
                        }}
                        placeholder={
                          selectedCustomer?.id && loyaltyProgram?.is_active
                            ? `Points (avail ${loyaltyBalance})`
                            : "Select loyalty customer"
                        }
                        disabled={Boolean(pointsRedemption) || !selectedCustomer?.id || !loyaltyProgram?.is_active}
                        className="flex-1 min-w-0 px-2.5 py-1.5 text-xs rounded-lg border border-line bg-surface-subtle text-ink placeholder-ink-3 focus:outline-none focus:ring-2 focus:ring-accent disabled:opacity-60"
                      />
                      <button
                        type="button"
                        onClick={handleApplyPoints}
                        disabled={
                          Boolean(pointsRedemption) ||
                          !selectedCustomer?.id ||
                          !loyaltyProgram?.is_active ||
                          !pointsToRedeem
                        }
                        className="px-3 py-1.5 text-xs font-semibold rounded-lg bg-surface hover:bg-surface-hover text-ink disabled:opacity-50 cursor-pointer border border-line"
                      >
                        Use
                      </button>
                    </div>
                  </div>
                  {selectedCustomer?.id && loyaltyProgram?.is_active && (
                    <p className="text-xs text-ink-3">
                      Balance {loyaltyBalance} pts · minimum {loyaltyProgram.min_redeem_points} pts · ₹
                      {loyaltyProgram.redeem_value_per_point}/point
                    </p>
                  )}
                </div>

                {/* 2. Quick Mode & Helper Actions */}
                <div>
                  <div className="flex items-center justify-between mb-1.5">
                    <label className="text-xs font-semibold text-ink">Quick Tender / Add Mode</label>
                    <div className="flex items-center gap-1.5 text-xs">
                      <button
                        type="button"
                        onClick={handleSplitHalf}
                        className="px-2 py-0.5 rounded border border-line bg-surface hover:bg-surface-subtle text-ink font-medium cursor-pointer"
                        title="Split bill 50/50 between Cash and UPI (Hotkey: H)"
                      >
                        Split 50/50 <span className="text-ink-3 font-mono">[Alt+H]</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => handleFillRemainder(activeTenderIndex)}
                        className="px-2 py-0.5 rounded border border-line bg-surface hover:bg-surface-subtle text-ink font-medium cursor-pointer"
                        title="Fill remaining balance into current line (Hotkey: F)"
                      >
                        Fill Remainder <span className="text-ink-3 font-mono">[Alt+F]</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => handleAddPaymentLine("Cash")}
                        className="px-2 py-0.5 rounded border border-accent bg-accent-soft hover:bg-accent-soft text-accent font-semibold cursor-pointer"
                        title="Add another payment line (Hotkey: Alt+A or +)"
                      >
                        + Add Payment <span className="text-accent font-mono">[Alt+A]</span>
                      </button>
                    </div>
                  </div>
                  <div className="grid grid-cols-4 sm:grid-cols-8 gap-1.5">
                    {availableModes.map((mode, idx) => {
                      const shortcutKey = idx < 8 ? idx + 1 : "";
                      return (
                        <button
                          key={mode}
                          type="button"
                          disabled={isFinalizing}
                          onClick={() => {
                            if (tenders.length === 1 && (tenders[0].amount >= totals.grand_total || tenders[0].amount === 0)) {
                              handleUpdatePaymentLine(0, { mode });
                            } else if (tenderCalc.balanceRemaining > 0) {
                              handleAddPaymentLine(mode);
                            } else {
                              handleUpdatePaymentLine(activeTenderIndex, { mode });
                            }
                          }}
                          className={`rounded-lg py-1.5 px-1 text-center border transition-colors text-xs font-semibold cursor-pointer disabled:opacity-50 ${
                            tenders[activeTenderIndex]?.mode === mode
                              ? "border-accent bg-accent text-accent-ink shadow-xs"
                              : "border-line bg-surface text-ink hover:bg-surface-subtle"
                          }`}
                        >
                          <div className="truncate">{mode}</div>
                          {shortcutKey && (
                            <div className={`text-xs font-mono ${tenders[activeTenderIndex]?.mode === mode ? "text-accent-ink" : "text-ink-3"}`}>
                              Alt+{shortcutKey}
                            </div>
                          )}
                        </button>
                      );
                    })}
                  </div>
                </div>

                {/* Cash received: each button is the whole amount handed over, so change is right. */}
                {(appSettings.payments?.enableQuickDenominations ?? true) && tenders[activeTenderIndex]?.mode === "Cash" && (() => {
                  const due = billingTenderService.calculateRemainderForLine(totals.grand_total, tenders, activeTenderIndex);
                  if (due <= 0) return null;
                  return (
                    <div className="flex items-center gap-2 rounded border border-line-soft bg-surface-subtle p-2">
                      <span className="shrink-0 text-xs text-ink-2">Cash received:</span>
                      <div className="flex flex-wrap items-center gap-1.5">
                        {cashSuggestions(due).map((amount, i) => (
                          <button
                            key={amount}
                            type="button"
                            disabled={isFinalizing}
                            onClick={() => handleUpdatePaymentLine(activeTenderIndex, { amount })}
                            className="ui-focus h-6 rounded border border-line bg-surface px-2 text-xs font-medium tabular text-ink hover:bg-surface-hover"
                          >
                            {i === 0 ? `Exact ₹${amount}` : `₹${amount}`}
                          </button>
                        ))}
                      </div>
                    </div>
                  );
                })()}

                {/* 3. Payment Lines List */}
                <div className="space-y-2">
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-semibold text-ink">
                      Payment Tender Lines ({tenders.length})
                    </span>
                    <span className="text-xs text-ink-3">
                      Enter on last line saves | Tab moves next
                    </span>
                  </div>

                  <div className="space-y-2">
                    {tenders.map((line, idx) => {
                      const modeCfg = modeConfigs[line.mode] || {
                        id: line.mode.toLowerCase(),
                        name: line.mode,
                        enabled: true,
                        referenceRequirement: "off",
                        referenceLabel: "Ref",
                        duplicateCheck: "off",
                      };
                      const isRefRequired = modeCfg.referenceRequirement === "required";
                      const showRefField = modeCfg.referenceRequirement !== "off";
                      const isGiftCardMode = GIFT_CARD_TENDER_MODES.has((line.mode || "").trim().toUpperCase());
                      const isExtrasOpen = Boolean(expandedTenderExtras[idx]);
                      const hasExtraFields =
                        Boolean(modeCfg.extraFields?.cardLastFour) ||
                        Boolean(modeCfg.extraFields?.cardNetwork) ||
                        Boolean(modeCfg.extraFields?.bankName) ||
                        Boolean(modeCfg.extraFields?.chequeDate) ||
                        Boolean(modeCfg.extraFields?.payerVpa) ||
                        Boolean(modeCfg.extraFields?.notes) ||
                        line.mode === "Cheque" ||
                        line.mode === "Bank Transfer";

                      return (
                        <div
                          key={line.id || `tender_${idx}`}
                          className={`rounded-lg border p-3 transition-colors ${
                            idx === activeTenderIndex
                              ? "border-accent bg-accent-soft shadow-xs"
                              : "border-line bg-surface"
                          }`}
                          onClick={() => setActiveTenderIndex(idx)}
                        >
                          <div className="flex items-center gap-2">
                            <span className="w-5 text-center text-xs font-mono font-semibold text-ink-3">
                              #{idx + 1}
                            </span>

                            {/* Mode Dropdown */}
                            <div className="w-32 shrink-0">
                              <select
                                value={line.mode}
                                onChange={(e) => handleUpdatePaymentLine(idx, { mode: e.target.value })}
                                className="w-full rounded border border-line bg-surface px-2 py-1.5 text-xs font-semibold text-ink focus:border-accent focus:outline-none"
                              >
                                {availableModes.map((m) => (
                                  <option key={m} value={m}>
                                    {m}
                                  </option>
                                ))}
                              </select>
                            </div>

                            {/* Amount Input */}
                            <div className="w-36 shrink-0 relative">
                              <div className="absolute left-2.5 top-1.5 text-xs font-semibold text-ink-3 pointer-events-none">
                                ₹
                              </div>
                              <input
                                ref={(el) => {
                                  tenderAmountInputRefs.current[idx] = el;
                                  if (idx === 0) tenderCashInputRef.current = el;
                                }}
                                type="number"
                                step="0.01"
                                disabled={isFinalizing}
                                value={line.amount === 0 ? "" : line.amount}
                                placeholder="0.00"
                                onFocus={() => setActiveTenderIndex(idx)}
                                onChange={(e) => {
                                  const val = parseFloat(e.target.value);
                                  handleUpdatePaymentLine(idx, { amount: isNaN(val) ? 0 : val });
                                }}
                                onKeyDown={(e) => {
                                  if (e.key === "ArrowUp") {
                                    e.preventDefault();
                                    const step = e.shiftKey ? 10 : 1;
                                    handleUpdatePaymentLine(idx, {
                                      amount: Math.round(((line.amount || 0) + step) * 100) / 100,
                                    });
                                  } else if (e.key === "ArrowDown") {
                                    e.preventDefault();
                                    const step = e.shiftKey ? 10 : 1;
                                    handleUpdatePaymentLine(idx, {
                                      amount: Math.max(0, Math.round(((line.amount || 0) - step) * 100) / 100),
                                    });
                                  } else if (e.key === "Enter") {
                                    e.preventDefault();
                                    const rem = billingTenderService.calculateRemainderForLine(totals.grand_total, tenders, idx);
                                    if (rem > 0 && idx === tenders.length - 1) {
                                      handleAddPaymentLine(line.mode === "Cash" ? "UPI" : "Cash");
                                    } else if (idx < tenders.length - 1) {
                                      tenderAmountInputRefs.current[idx + 1]?.focus();
                                      tenderAmountInputRefs.current[idx + 1]?.select();
                                    } else {
                                      handleFinalizeAndPrint(false);
                                    }
                                  }
                                }}
                                className="w-full rounded border border-line bg-surface pl-6 pr-2 py-1.5 text-sm font-semibold font-mono text-right text-ink focus:border-accent focus:outline-none [appearance:textfield] [&::-webkit-outer-spin-button]:appearance-none [&::-webkit-inner-spin-button]:appearance-none"
                              />
                            </div>

                            {/* Reference / Txn ID */}
                            {showRefField ? (
                              <div className="flex-1 relative">
                                <input
                                  type="text"
                                  disabled={isFinalizing}
                                  value={line.reference || ""}
                                  placeholder={
                                    isGiftCardMode
                                      ? "Gift card code (e.g. GCXXXXXXXXXXXX) *"
                                      : modeCfg.referencePlaceholder ||
                                        `${modeCfg.referenceLabel || "Ref ID"}${isRefRequired ? " *" : " (optional)"}`
                                  }
                                  onChange={(e) => handleUpdatePaymentLine(idx, { reference: e.target.value })}
                                  className={`w-full rounded border px-2.5 py-1.5 text-xs text-ink placeholder-ink-3 focus:outline-none ${
                                    isRefRequired && !line.reference?.trim()
                                      ? "border-warn-line bg-warn-bg focus:border-accent"
                                      : "border-line bg-surface focus:border-accent"
                                  }`}
                                />
                              </div>
                            ) : (
                              <div className="flex-1 text-xs text-ink-3 italic">No reference required</div>
                            )}

                            {/* Extras toggle button */}
                            {hasExtraFields && (
                              <button
                                type="button"
                                onClick={() =>
                                  setExpandedTenderExtras((prev) => ({
                                    ...prev,
                                    [idx]: !prev[idx],
                                  }))
                                }
                                className={`p-1.5 rounded border text-xs cursor-pointer transition-colors ${
                                  isExtrasOpen
                                    ? "border-accent bg-accent-soft text-accent"
                                    : "border-line bg-surface-subtle text-ink-2 hover:bg-canvas"
                                }`}
                                title="Extra details (Card last 4, Bank, Cheque Date, Notes)"
                              >
                                {isExtrasOpen ? <ChevronUp className="h-3.5 w-3.5" /> : <ChevronDown className="h-3.5 w-3.5" />}
                              </button>
                            )}

                            {/* Remove Line Button */}
                            <button
                              type="button"
                              disabled={tenders.length <= 1 || isFinalizing}
                              onClick={() => handleRemovePaymentLine(idx)}
                              className="p-1.5 rounded text-ink-3 hover:text-danger hover:bg-danger-bg disabled:opacity-30 disabled:cursor-not-allowed transition-colors cursor-pointer"
                              title="Delete payment line"
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                            </button>
                          </div>

                          {/* Expandable Extras Tray */}
                          {isExtrasOpen && (
                            <div className="mt-2.5 pt-2.5 border-t border-line grid grid-cols-2 sm:grid-cols-4 gap-2 text-xs duration-100">
                              {isGiftCardMode && (
                                <div className="col-span-2 sm:col-span-4 p-1.5 rounded bg-accent-soft border border-accent text-accent">
                                  Enter the gift card / voucher code in the Voucher Code field. The card balance is
                                  verified and redeemed on the server when this bill syncs; unregistered or exhausted
                                  cards will be rejected there.
                                </div>
                              )}
                              {(line.mode === "Cheque" || line.mode === "Bank Transfer") && (
                                <div className="col-span-2 sm:col-span-4 flex items-center gap-2 p-1.5 rounded bg-warn-bg border border-warn-line text-warn">
                                  <input
                                    type="checkbox"
                                    id={`pending_clear_${idx}`}
                                    checked={line.status === "pending_clearance"}
                                    onChange={(e) =>
                                      handleUpdatePaymentLine(idx, {
                                        status: e.target.checked ? "pending_clearance" : "received",
                                      })
                                    }
                                    className="rounded border-warn-line text-accent focus:ring-0 cursor-pointer"
                                  />
                                  <label htmlFor={`pending_clear_${idx}`} className="cursor-pointer font-medium">
                                    Mark as pending clearance (Receipt report will track clearance)
                                  </label>
                                </div>
                              )}

                              {Boolean(modeCfg.extraFields?.cardLastFour) && (
                                <div>
                                  <label className="text-ink-3 block mb-0.5">Card Last 4 Digits</label>
                                  <input
                                    type="text"
                                    maxLength={4}
                                    placeholder="•••• 1234"
                                    value={line.card_last_four || ""}
                                    onChange={(e) =>
                                      handleUpdatePaymentLine(idx, {
                                        card_last_four: e.target.value.replace(/\D/g, "").slice(0, 4),
                                      })
                                    }
                                    className="w-full rounded border border-line px-2 py-1 text-xs font-mono text-ink"
                                  />
                                </div>
                              )}

                              {Boolean(modeCfg.extraFields?.cardNetwork) && (
                                <div>
                                  <label className="text-ink-3 block mb-0.5">Card Network</label>
                                  <select
                                    value={line.card_network || ""}
                                    onChange={(e) => handleUpdatePaymentLine(idx, { card_network: e.target.value })}
                                    className="w-full rounded border border-line px-2 py-1 text-xs text-ink"
                                  >
                                    <option value="">Select network</option>
                                    <option value="Visa">Visa</option>
                                    <option value="Mastercard">Mastercard</option>
                                    <option value="RuPay">RuPay</option>
                                    <option value="Amex">Amex</option>
                                  </select>
                                </div>
                              )}

                              {Boolean(modeCfg.extraFields?.bankName) && (
                                <div>
                                  <label className="text-ink-3 block mb-0.5">Bank Name</label>
                                  <input
                                    type="text"
                                    placeholder="e.g. HDFC / SBI"
                                    value={line.bank_name || ""}
                                    onChange={(e) => handleUpdatePaymentLine(idx, { bank_name: e.target.value })}
                                    className="w-full rounded border border-line px-2 py-1 text-xs text-ink"
                                  />
                                </div>
                              )}

                              {Boolean(modeCfg.extraFields?.chequeDate) && (
                                <div>
                                  <label className="text-ink-3 block mb-0.5">Cheque Date</label>
                                  <input
                                    type="date"
                                    value={line.cheque_date || ""}
                                    onChange={(e) => handleUpdatePaymentLine(idx, { cheque_date: e.target.value })}
                                    className="w-full rounded border border-line px-2 py-1 text-xs text-ink"
                                  />
                                </div>
                              )}

                              {Boolean(modeCfg.extraFields?.payerVpa) && (
                                <div>
                                  <label className="text-ink-3 block mb-0.5">Customer UPI VPA</label>
                                  <input
                                    type="text"
                                    placeholder="customer@okhdfcbank"
                                    value={line.payer_vpa || ""}
                                    onChange={(e) => handleUpdatePaymentLine(idx, { payer_vpa: e.target.value })}
                                    className="w-full rounded border border-line px-2 py-1 text-xs text-ink"
                                  />
                                </div>
                              )}

                              {Boolean(modeCfg.extraFields?.notes) && (
                                <div className="col-span-2">
                                  <label className="text-ink-3 block mb-0.5">Payment Memo / Note</label>
                                  <input
                                    type="text"
                                    placeholder="Optional note"
                                    value={line.notes || ""}
                                    onChange={(e) => handleUpdatePaymentLine(idx, { notes: e.target.value })}
                                    className="w-full rounded border border-line px-2 py-1 text-xs text-ink"
                                  />
                                </div>
                              )}
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>
                </div>

                {/* 4. Dynamic UPI QR Panel */}
                {(() => {
                  const activeCounter =
                    storeRegistryService.getActiveStore()?.counter_code ||
                    counterSessionService.state().counterCode ||
                    "Counter 01";
                  const activeUpi = companySettingsService.getActiveUpi(activeCounter);

                  if (!upiLine || !activeUpi || !activeUpi.showInSettlement) return null;

                  const upiUri = `upi://pay?pa=${encodeURIComponent(
                    activeUpi.vpa
                  )}&pn=${encodeURIComponent(
                    activeUpi.payeeName
                  )}&am=${upiLine.amount.toFixed(2)}&cu=INR&tn=${encodeURIComponent(`Inv ${invoiceNumber}`)}`;
                  const svg = generateQrCodeSvg(upiUri, 110);

                  return (
                    <div className="rounded-lg border border-accent bg-accent-soft p-3 flex flex-col sm:flex-row items-center gap-4">
                      <div className="shrink-0 bg-surface p-2 rounded-lg border border-accent shadow-xs flex items-center justify-center">
                        <div dangerouslySetInnerHTML={{ __html: svg }} />
                      </div>
                      <div className="flex-1 space-y-1.5 text-xs text-ink">
                        <div className="flex items-center gap-1.5">
                          <QrCode className="h-4 w-4 text-accent" />
                          <span className="font-semibold text-accent">Dynamic UPI Payment QR</span>
                        </div>
                        <p className="text-xs text-ink-2">
                          {activeUpi.qrSubtext} for exact bill amount of{" "}
                          <strong className="text-accent font-semibold">{formatINR(upiLine.amount)}</strong>.
                        </p>
                        <div className="flex items-center gap-3 text-xs text-ink-3">
                          <span>VPA: <strong className="text-ink font-mono">{activeUpi.vpa}</strong></span>
                          <span>Payee: <strong className="text-ink font-mono">{activeUpi.payeeName}</strong></span>
                        </div>
                        <div className="pt-1">
                          <button
                            type="button"
                            onClick={() => {
                              const idx = tenders.indexOf(upiLine);
                              if (idx >= 0) handleUpdatePaymentLine(idx, { status: "received" });
                              showNotification("UPI payment marked as received!", "success");
                            }}
                            className="px-2.5 py-1 rounded bg-accent text-accent-ink text-xs font-semibold hover:bg-accent-hover transition-colors cursor-pointer inline-flex items-center gap-1.5"
                          >
                            <CheckCircle className="h-3.5 w-3.5" />
                            <span>Mark as Received</span>
                          </button>
                        </div>
                      </div>
                    </div>
                  );
                })()}

                {/* 5. Credit (Udhari) Rules Panel */}
                {creditLine && (
                  <div
                    className={`rounded-lg border p-3 text-xs space-y-2 ${
                      !hasNamedCustomer
                        ? "border-danger-line bg-danger-bg text-danger"
                        : "border-warn-line bg-warn-bg text-warn"
                    }`}
                  >
                    <div className="flex items-center gap-2 font-semibold">
                      <AlertTriangle className="h-4 w-4 shrink-0 text-warn" />
                      <span>Credit Sale (Udhari) Check</span>
                    </div>

                    {!hasNamedCustomer ? (
                      <p className="text-xs text-danger font-semibold">
                        Credit sales require a registered customer. Please select or add a customer to put ₹{" "}
                        {creditLine.amount.toFixed(2)} on credit.
                      </p>
                    ) : (
                      <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-xs pt-1">
                        <div>
                          <span className="text-ink-3 block">Customer</span>
                          <span className="font-semibold text-ink">{selectedCustomer?.name || customerName}</span>
                        </div>
                        <div>
                          <span className="text-ink-3 block">Current Balance</span>
                          <span className="font-semibold text-ink">
                            {formatINR(customerBalance)}
                          </span>
                        </div>
                        <div>
                          <span className="text-ink-3 block">Credit Limit</span>
                          <span className="font-semibold text-ink">
                            {customerCreditLimit > 0 ? `₹ ${customerCreditLimit.toFixed(2)}` : "No limit"}
                          </span>
                        </div>
                        <div>
                          <span className="text-ink-3 block">New Balance After Sale</span>
                          <span className="font-semibold text-warn">
                            {formatINR((customerBalance + creditLine.amount))}
                          </span>
                        </div>
                      </div>
                    )}
                  </div>
                )}

                {/* 6. Print Output Format Selector */}
                <div>
                  <label className="text-xs font-semibold text-ink block mb-1.5">
                    Print Action
                  </label>
                  <div className="grid grid-cols-2 gap-2">
                    {[
                      { key: "ask" as const, label: "Print Bill (Preview/Default)", icon: Printer },
                      { key: "none" as const, label: "No Print (Save Only)", icon: X },
                    ].map((item) => {
                      const Icon = item.icon;
                      const isSelected = item.key === "none" ? printFormat === "none" : printFormat !== "none";
                      return (
                        <button
                          key={item.key}
                          type="button"
                          disabled={isFinalizing}
                          onClick={() => setPrintFormat(item.key)}
                          className={`flex items-center justify-center gap-1.5 rounded-lg py-2 px-3 text-xs font-semibold border transition-colors cursor-pointer disabled:opacity-50 ${
                            isSelected
                              ? "border-accent bg-accent-soft text-accent font-semibold shadow-xs"
                              : "border-line bg-surface text-ink-2 hover:bg-surface-subtle"
                          }`}
                        >
                          <Icon className="h-3.5 w-3.5 shrink-0" />
                          <span className="truncate">{item.label}</span>
                        </button>
                      );
                    })}
                  </div>
                </div>

                {/* 7. Electronic Dispatch Actions */}
                <div className="flex items-center gap-2 pt-1">
                  <button
                    type="button"
                    disabled={isFinalizing}
                    onClick={handleShareWhatsApp}
                    title={
                      customerPhone && customerPhone.trim().length >= 10
                        ? `Send via WhatsApp — customer (${customerPhone}) or any other number`
                        : "Send this bill via WhatsApp to any number"
                    }
                    className="ui-focus flex h-8 flex-1 items-center justify-center gap-1.5 rounded border border-line bg-surface px-3 text-sm text-ink hover:bg-surface-hover disabled:opacity-40 disabled:cursor-not-allowed"
                  >
                    <MessageCircle aria-hidden="true" className="h-4 w-4 shrink-0 text-ink-2" />
                    <span>{`WhatsApp Bill ${customerPhone ? `(${customerPhone.slice(-4)})` : ""}`}</span>
                  </button>
                  <button
                    type="button"
                    disabled={isFinalizing || !selectedCustomer?.email}
                    onClick={handleShareEmail}
                    title={
                      selectedCustomer?.email
                        ? `Email invoice to ${selectedCustomer.email}`
                        : "Customer has no email address on file"
                    }
                    className="flex-1 flex items-center justify-center gap-1.5 rounded-lg border border-line bg-surface-subtle px-3 py-1.5 text-xs font-semibold text-ink hover:bg-canvas transition-colors disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer"
                  >
                    <Mail className="h-3.5 w-3.5 text-ink-3 shrink-0" />
                    <span>Email Invoice {selectedCustomer?.email ? `(${selectedCustomer.email.split("@")[0]})` : ""}</span>
                  </button>
                </div>
              </div>

              {/* Modal Footer. The buttons name their own keys; a second key legend pushed
                  "Save & Print" past the edge of the dialog. */}
              <div className="border-t border-line-soft bg-surface-subtle px-5 py-2.5 flex items-center justify-end gap-3 shrink-0">
                <div className="flex items-center gap-2 ml-auto">
                  <button
                    type="button"
                    disabled={isFinalizing}
                    onClick={() => setIsTenderModalOpen(false)}
                    className="ui-focus h-8 rounded border border-transparent px-3 text-sm text-ink-2 hover:bg-surface-hover hover:text-ink disabled:opacity-50 disabled:cursor-not-allowed whitespace-nowrap"
                  >
                    Cancel (Esc)
                  </button>
                  <button
                    type="button"
                    disabled={isFinalizing || tenderCalc.nonCashOverpaid}
                    onClick={() => handleFinalizeAndPrint(false)}
                    className="ui-focus flex h-8 items-center gap-1.5 rounded border border-line bg-surface px-3 text-sm font-medium text-ink hover:bg-surface-hover disabled:opacity-50 disabled:cursor-not-allowed whitespace-nowrap"
                    title="Save bill without printing (Ctrl+S)"
                  >
                    <Save className="h-3.5 w-3.5 text-ink-2" />
                    <span>{isFinalizing ? "Saving..." : "Save (Ctrl+S)"}</span>
                  </button>
                  <button data-enter-primary
                    type="button"
                    disabled={isFinalizing || tenderCalc.nonCashOverpaid}
                    onClick={() => handleFinalizeAndPrint(true)}
                    className="ui-focus flex h-10 items-center gap-2 rounded border border-accent bg-accent px-4 text-base font-medium text-accent-ink hover:bg-accent-hover disabled:opacity-50 disabled:cursor-not-allowed whitespace-nowrap"
                    title="Save and print bill (F12 or Enter)"
                  >
                    <Printer className="h-3.5 w-3.5" />
                    <span>
                      {isFinalizing
                        ? "Saving..."
                        : "Save & Print [F12]"}
                    </span>
                  </button>
                </div>
              </div>
            </div>
          </div>
        );
      })()}

      {/* Recall Held Bills Modal. Esc/Tab/focus come from the shared modal layer. */}
      <ModalLayer
        isOpen={isRecallModalOpen}
        onClose={() => setIsRecallModalOpen(false)}
        ariaLabel="Recall Held Bills"
        className="fixed inset-0 flex items-center justify-center bg-scrim p-4 select-none z-[60]"
      >
        <div className="w-full max-w-md rounded bg-surface shadow-dialog overflow-hidden border border-line">
          <div className="flex items-center justify-between border-b border-line px-4 py-3 bg-canvas">
            <h3 className="text-xs font-semibold text-ink">Recall Held Bills</h3>
            <span className="text-xs text-ink-2 mr-auto ml-3">
              {shortcutLabel("recallBill", "pos")} · ↑↓ to choose · Enter to recall · Esc to close
            </span>
            <button
              onClick={() => setIsRecallModalOpen(false)}
              className="text-ink-2 hover:text-ink p-1 rounded hover:bg-surface transition-colors cursor-pointer"
              aria-label="Close recall dialog"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
          {(() => {
            return (
              <div
                ref={recallListRef}
                role="listbox"
                aria-label="Held bills"
                tabIndex={0}
                className="max-h-72 overflow-y-auto divide-y divide-line focus:outline-none"
                onKeyDown={(e) => {
                  if (heldBills.length === 0) return;
                  if (e.key === "ArrowDown") {
                    e.preventDefault();
                    setRecallIndex((i) => (i + 1) % heldBills.length);
                  } else if (e.key === "ArrowUp") {
                    e.preventDefault();
                    setRecallIndex((i) => (i - 1 + heldBills.length) % heldBills.length);
                  } else if (e.key === "Enter") {
                    e.preventDefault();
                    const bill = heldBills[recallIndex] || heldBills[0];
                    if (bill) handleRecallBill(bill.id);
                  } else if (/^[1-9]$/.test(e.key)) {
                    const bill = heldBills[Number(e.key) - 1];
                    if (bill) {
                      e.preventDefault();
                      handleRecallBill(bill.id);
                    }
                  }
                }}
              >
                {heldBills.length === 0 ? (
                  <div className="py-8 text-center text-ink-2 text-xs">No bills are currently on hold.</div>
                ) : (
                  heldBills.map((b, index) => (
                    <div
                      key={b.id}
                      role="option"
                      aria-selected={index === recallIndex}
                      tabIndex={index === recallIndex ? 0 : -1}
                      onClick={() => handleRecallBill(b.id)}
                      onFocus={() => setRecallIndex(index)}
                      className={`flex cursor-pointer items-center justify-between px-4 py-3 hover:bg-surface-hover text-xs transition-colors ${
                        index === recallIndex ? "bg-surface-hover outline-none ring-2 ring-inset ring-accent" : ""
                      }`}
                    >
                      <div>
                        <p className="font-semibold text-ink">{b.customer_name}</p>
                        <p className="text-xs text-ink-2">
                          {b.items_count} items | Held: {b.held_at ? new Date(b.held_at).toLocaleTimeString() : "—"}
                        </p>
                      </div>
                      <span className="rounded bg-accent-soft px-2.5 py-1 text-xs font-semibold text-accent">
                        {index + 1}. Recall →
                      </span>
                    </div>
                  ))
                )}
              </div>
            );
          })()}
        </div>
      </ModalLayer>

      <WhatsAppDispatchDialog
        isOpen={isWhatsAppDialogOpen}
        invoiceNumber={invoiceNumber}
        customerPhone={customerPhone}
        onClose={() => setIsWhatsAppDialogOpen(false)}
        onSend={sendWhatsAppTo}
      />

      <SalesOrderRecallModal
        isOpen={isOrderRecallOpen}
        onClose={() => setIsOrderRecallOpen(false)}
        onLoad={handleLoadSalesOrder}
      />

      {/* Invoice Revision Diff Confirmation Modal */}
      {isDiffModalOpen && editingInvoice && editDiff && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-scrim p-4 select-none font-sans duration-100">
          <div className="flex max-h-[90vh] w-full max-w-2xl flex-col rounded border border-line bg-surface shadow-dialog overflow-hidden">
            {/* Header */}
            <div className="flex items-center justify-between border-b border-line bg-canvas px-5 py-3.5">
              <div className="flex items-center gap-2.5">
                <History className="h-5 w-5 text-accent" />
                <div>
                  <h3 className="text-sm font-semibold text-ink">
                    Confirm Revision: {editingInvoice.invoice_number}
                  </h3>
                  <p className="text-xs text-ink-2">
                    Review item differences before reversing stock and saving changes.
                  </p>
                </div>
              </div>
              <button
                onClick={() => setIsDiffModalOpen(false)}
                className="rounded p-1.5 text-ink-2 hover:bg-surface hover:text-ink transition-colors cursor-pointer"
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            {/* Body */}
            <div className="flex-1 overflow-y-auto p-5 space-y-4 text-xs">
              {/* Diff Summary Cards */}
              <div className="grid grid-cols-3 gap-3">
                <div className="rounded-lg border border-line bg-surface-subtle p-3">
                  <span className="text-xs font-semibold text-ink-3 uppercase">Original Total</span>
                  <p className="font-mono text-sm font-semibold text-ink">{formatINR(editDiff.oldTotal)}</p>
                </div>
                <div className="rounded-lg border border-line bg-surface-subtle p-3">
                  <span className="text-xs font-semibold text-ink-3 uppercase">Revised Total</span>
                  <p className="font-mono text-sm font-semibold text-accent">{formatINR(editDiff.newTotal)}</p>
                </div>
                <div className="rounded-lg border border-line bg-surface-subtle p-3">
                  <span className="text-xs font-semibold text-ink-3 uppercase">Net Difference</span>
                  <p
                    className={`font-mono text-sm font-semibold ${
                      editDiff.totalDiff > 0
                        ? "text-ok"
                        : editDiff.totalDiff < 0
                        ? "text-danger"
                        : "text-ink-2"
                    }`}
                  >
                    {editDiff.totalDiff >= 0 ? "+" : ""}{formatINR(editDiff.totalDiff)}
                  </p>
                </div>
              </div>

              {/* Items Changed Table */}
              <div className="rounded-lg border border-line overflow-hidden">
                <div className="bg-canvas px-3 py-2 text-xs font-semibold text-ink border-b border-line">
                  Item Modifications ({editDiff.changes.length})
                </div>
                <div className="max-h-56 overflow-y-auto divide-y divide-line-soft">
                  {editDiff.changes.length === 0 ? (
                    <div className="p-4 text-center text-ink-3">No line item modifications detected.</div>
                  ) : (
                    editDiff.changes.map((chg, idx) => (
                      <div key={idx} className="flex items-center justify-between p-3 text-xs">
                        <div className="flex items-center gap-2">
                          {chg.type === "ADDED" && (
                            <span className="rounded bg-ok-bg px-1.5 py-0.5 text-xs font-semibold text-ok">
                              + Added
                            </span>
                          )}
                          {chg.type === "REMOVED" && (
                            <span className="rounded bg-danger-bg px-1.5 py-0.5 text-xs font-semibold text-danger">
                              - Removed
                            </span>
                          )}
                          {chg.type === "MODIFIED" && (
                            <span className="rounded bg-accent-soft px-1.5 py-0.5 text-xs font-semibold text-accent">
                              • Changed
                            </span>
                          )}
                          <div>
                            <p className="font-semibold text-ink">{chg.productName}</p>
                            <p className="font-mono text-xs text-ink-3">Batch: {chg.batchNo}</p>
                          </div>
                        </div>

                        <div className="text-right font-mono">
                          {chg.type === "MODIFIED" && (
                            <p className="text-ink-2">
                              Qty: {chg.oldQty} → <strong>{chg.newQty}</strong> ({formatINR(chg.oldAmount ?? 0)} → {formatINR(chg.newAmount ?? 0)})
                            </p>
                          )}
                          {chg.type === "ADDED" && (
                            <p className="text-ok font-semibold">
                              Qty: {chg.newQty} ({formatINR(chg.newAmount ?? 0)})
                            </p>
                          )}
                          {chg.type === "REMOVED" && (
                            <p className="text-danger line-through">
                              Qty: {chg.oldQty} ({formatINR(chg.oldAmount ?? 0)})
                            </p>
                          )}
                        </div>
                      </div>
                    ))
                  )}
                </div>
              </div>

              {/* Revision Reason */}
              <div>
                <label className="text-xs font-semibold text-ink">Reason for Revision (Audit Trail):</label>
                <input
                  type="text"
                  value={editReason}
                  onChange={(e) => setEditReason(e.target.value)}
                  placeholder="e.g., Customer altered quantity, corrected item..."
                  className="w-full rounded border border-line p-2 text-xs focus:border-accent focus:outline-none mt-1"
                  autoFocus
                />
              </div>

              {/* Print Notice */}
              <div className="flex items-center justify-between border-t border-line pt-3">
                <span className="text-xs text-ink-3">
                  Print preview with your saved layout will open upon confirming revision.
                </span>
              </div>
            </div>

            {/* Footer */}
            <div className="border-t border-line bg-surface-subtle px-5 py-3 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setIsDiffModalOpen(false)}
                className="rounded-lg border border-line bg-surface px-4 py-2 text-xs font-semibold text-ink hover:bg-canvas"
              >
                Back to Editing (Esc)
              </button>
              <button data-enter-primary
                type="button"
                disabled={isFinalizing}
                onClick={handleSaveEditedInvoice}
                className="flex items-center gap-2 rounded-lg bg-accent px-5 py-2 text-xs font-semibold text-accent-ink shadow-md hover:bg-accent-hover disabled:opacity-50 transition-colors"
              >
                <Check className="h-4 w-4" />
                <span>{isFinalizing ? "Saving & Printing..." : "Confirm & Save Revision (Enter)"}</span>
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Interactive Print Preview Modal */}
      {previewModalState.isOpen && previewModalState.data && (
        <PrintPreviewModal
          isOpen={previewModalState.isOpen}
          onClose={() => {
            setPreviewModalState({ isOpen: false, data: null });
            setTimeout(() => {
              searchInputRef.current?.focus();
            }, 50);
          }}
          docType="tax_invoice"
          title={previewModalState.title || "Print Preview - Tax Invoice"}
          data={previewModalState.data}
          initialFormat={previewModalState.initialFormat}
          customerPhone={customerPhone}
        />
      )}

      {/* Dynamic Columns & Billing Layout Configuration Modal */}
      <BillingColumnsModal
        isOpen={isColumnsModalOpen}
        onClose={() => setIsColumnsModalOpen(false)}
        onLayoutChange={(cols, hdrs) => {
          setPosColumns([...cols]);
          setPosHeaders([...hdrs]);
        }}
      />

      {/* Per-Bill Tax Mode Override Modal */}
      <TaxOverrideModal
        isOpen={isTaxOverrideModalOpen}
        onClose={() => setIsTaxOverrideModalOpen(false)}
        onApplied={refreshCartState}
      />

      {/* Manual Unit Conversion Editor Modal */}
      <ConversionModal
        isOpen={Boolean(selectedLineForConversion)}
        line={selectedLineForConversion}
        onClose={() => setSelectedLineForConversion(null)}
        onSave={handleSaveLineConversion}
      />

      {newBatch && (
        <AddBatchModal
          line={newBatch.line}
          typedBatchNo={newBatch.batchNo}
          suggestions={similarBatches(newBatch.batchNo, newBatch.batches)}
          requireStock={
            appSettingsState.inventory?.allowSellingOutOfStock === "never" ||
            (counterSessionService.state().document?.sell_beyond_stock as { allowed?: boolean } | undefined)?.allowed === false
          }
          onUseBatch={(batch) => void useLineBatch(newBatch.line.id, newBatch.line.product, batch)}
          onSave={handleAddBatch}
          onClose={() => setNewBatch(null)}
        />
      )}

      {/* Quick Product & Batch Editor (Alt+E) Modal */}
      <QuickProductBatchEditModal
        isOpen={Boolean(selectedLineForProductBatchEdit)}
        line={selectedLineForProductBatchEdit}
        onClose={() => setSelectedLineForProductBatchEdit(null)}
        onSave={handleSaveProductBatchEdit}
      />

      {/* Product picker — opened by clicking a line's product name */}
      <ProductPickerModal
        isOpen={Boolean(productPickerLineId)}
        heading="Change this line's product"
        onClose={() => setProductPickerLineId(null)}
        onSelect={(product) => void handleProductPickedForLine(product)}
      />

      {/* Quick Line Edit (Alt+F2 / F3) Modal */}
      <QuickLineEditModal
        isOpen={quickEditModal.isOpen}
        type={quickEditModal.type}
        line={quickEditModal.line}
        onClose={() => setQuickEditModal({ isOpen: false, type: "discount", line: null })}
        onSaveDiscount={(lineId, percent, amount) => {
          posCartService.updateLineDiscount(lineId, percent, amount);
          refreshCartState();
          showNotification("Item discount updated!", "success");
        }}
        onSaveRate={(lineId, unitPrice) => {
          const targetLine = lines.find((l) => l.id === lineId);
          if (targetLine) {
            posCartService.updateLinePrice(lineId, unitPrice, targetLine.rate_basis);
            refreshCartState();
            showNotification("Rate updated!", "success");
          }
        }}
      />

      {/* Overall Bill Discount (Ctrl+F2) Modal */}
      <BillDiscountModal
        isOpen={isBillDiscountModalOpen}
        currentDiscount={
          appliedCoupon || pointsRedemption ? manualBillDiscount : posCartService.getBillDiscount()
        }
        taxableSubtotal={totals.taxable_subtotal}
        totalTax={totals.total_tax}
        onClose={() => setIsBillDiscountModalOpen(false)}
        onApplyDiscount={handleApplyBillDiscount}
      />

      {/* Editable Round-Off / Net Payable (Alt+R) Modal */}
      <RoundOffModal
        isOpen={isRoundOffModalOpen}
        netBeforeRound={totals.net_before_round}
        currentRoundOff={totals.round_off}
        isManual={posCartService.getManualRoundOff() !== null}
        onClose={() => setIsRoundOffModalOpen(false)}
        onApplyRoundOff={handleApplyManualRoundOff}
      />

      {/* Keyboard Shortcuts Cheatsheet Modal (?) */}
      <KeyboardShortcutsModal
        isOpen={isShortcutsModalOpen}
        onClose={() => setIsShortcutsModalOpen(false)}
      />

      {/* PRD-02: quick-add the product a search could not find */}
      <ProductQuickAddModal
        isOpen={quickAddProductName !== null}
        initialName={quickAddProductName || ""}
        onClose={() => setQuickAddProductName(null)}
        onProductCreated={handleQuickProductCreated}
      />

      {/* ARIA Live Region for Screen Readers */}
      <div className="sr-only" aria-live="polite" aria-atomic="true">
        {ariaAnnouncement}
      </div>
    </div>
  );
};
