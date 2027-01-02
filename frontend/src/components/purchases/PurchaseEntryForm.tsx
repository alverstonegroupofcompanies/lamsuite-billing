import { storeToday } from "../../lib/dateTimeUtils";
import React, { useState, useEffect, useRef, useMemo, useCallback } from "react";
import { Button } from "../ui/Button";
import { Kbd } from "../ui/Kbd";
import { MenuButton } from "../ui/MenuButton";
import { formatINR } from "../ui/format";
import { createPortal } from "react-dom";
import {
  Truck,
  Plus,
  Trash2,
  CheckCircle,
  AlertCircle,
  AlertTriangle,
  FileSpreadsheet,
  ScanText,
  Save,
  FileClock,
  Building2,
  Calendar,
  X,
  Search,
  Sliders,
  FileText,
  PauseCircle,
  PlayCircle,
  CreditCard,
  Printer,
  Barcode,
  ArrowUpRight,
  ArrowDownRight,
  RotateCcw,
  Sparkles,
} from "lucide-react";
import {
  purchaseService,
  type PurchaseLineItemInput,
  type PurchaseDocumentInput,
  type PurchaseDocumentRecord,
} from "../../lib/purchases/purchaseService";
import { supplierLedgerService, type SupplierMaster } from "../../lib/purchases/supplierLedgerService";
import { purchaseDraftService, type PurchaseDraftItem } from "../../lib/purchases/purchaseDraftService";
import { productsStore, type ProductItem, type ProductBatch } from "../../lib/masters/productsStore";
import { saveProduct, updateBatch, listLookups, resolveScannedBarcode, masterWriteKey } from "../../lib/data/serverMasters";
import { unitsStore } from "../../lib/masters/unitsStore";
import { companySettingsService, type ColumnSetting, type HeaderFieldSetting } from "../../lib/settings/companySettingsService";
import { parseQuantityPrefix } from "../../pages/PosBillingPage";
import { parseQuantityEntry, parseExpiryInput, calculateLineMargin, setLineField } from "../../lib/purchases/purchaseEntryUtils";
import { SupplierCombobox } from "./SupplierCombobox";
import { PurchaseGridRow } from "./PurchaseGridRow";
import { PurchaseShortcutHintBar, type PurchaseFocusContext } from "./PurchaseShortcutHintBar";
import { PurchasePostSummaryModal, type PostValidationCheckSummary } from "./PurchasePostSummaryModal";
import { PurchasePostSuccessModal } from "./PurchasePostSuccessModal";
import { BillingColumnsModal } from "../BillingColumnsModal";
import { KeyboardShortcutsModal } from "../KeyboardShortcutsModal";
import { ProductQuickAddModal } from "./ProductQuickAddModal";
import { BatchFormModal, type BatchFormSubmitData } from "../BatchFormModal";
import { BarcodeNotFoundModal } from "../BarcodeNotFoundModal";
import { PurchaseDraftsModal } from "./PurchaseDraftsModal";
import { BarcodePrintModal } from "./BarcodePrintModal";
import { PrintPreviewModal } from "../PrintPreviewModal";
import { ConversionModal } from "../ConversionModal";
import { BillDiscountModal } from "../BillDiscountModal";
import { RoundOffModal } from "../RoundOffModal";
import { SupplierPaymentModal } from "./SupplierPaymentModal";
import { PurchaseChargesModal } from "./PurchaseChargesModal";
import { chargeHeadsStore, type ChargeHeadMaster } from "../../lib/masters/chargeHeadsStore";
import { resolveChargesWith, type ResolvedCharge } from "../../lib/purchases/chargePosting";
import type { PurchaseChargeRecord } from "../../lib/reports/purchaseChargeRegister";
import {
  blankChargeRow,
  chargeRowToDraft,
  draftsToInputs,
  legacyFreightRow,
  type ChargeDraftRow,
} from "../../lib/purchases/chargesGrid";
import { findShortcut, matchesChord, type ShortcutAction } from "../../lib/keyboard/centralKeyMap";
import { shortcutDispatcher, type ShortcutHandler } from "../../lib/keyboard/shortcutDispatcher";
import { registerNavigationGuard } from "../../lib/keyboard/navigationGuard";
import { useModalEscape } from "../../lib/ui/modalEscapeManager";
import { purchaseImportService } from "../../lib/purchases/purchaseImportService";
import { getPurchasePayload, refreshPendingIncomingCount } from "../../lib/sales/interStoreInboxService";
import {
  applySellRateChoice,
  checkInterStoreTotals,
  seedFromPayload,
  type InterStoreEntrySeed,
  type InterStoreSellRateChoice,
} from "../../lib/purchases/interStorePrefill";
import { Dialog } from "../ui/Dialog";
import { PharmacistConfirmationDialog } from "../PharmacistConfirmationDialog";
import {
  PharmacistConfirmationRequiredError,
  pharmacistFields,
  type PharmacistCredential,
} from "../../lib/billing/pharmacistGate";
import { DEFAULT_GST } from "../../lib/gstSlabs";
import { formatStock } from "../../lib/units/formatStock";

interface PurchaseEntryFormProps {
  onClose: () => void;
  onSuccess: () => void;
  initialPoData?: {
    po_id: string;
    supplier_id: string;
    supplier_name: string;
    lines: PurchaseLineItemInput[];
  } | null;
  editPurchaseId?: string | null;
  /** IST-009: open prefilled from a sent inter-store invoice (the server builds the payload). */
  interStoreDocumentId?: number | null;
  /** IST-013: the document already has its purchase — the page opens that instead. */
  onInterStoreAlreadyPosted?: (purchaseId: number) => void;
}

/**
 * PUR-017: the rows a saved bill opens its charges section with. Its own posted rows first, so an
 * edit keeps the ids the bill synced on; a bill keyed before CR-C has none, and its single freight
 * scalar arrives as the same 0% Freight row the post path would derive from it.
 */
const recallChargeRows = (
  charges: PurchaseChargeRecord[] | undefined,
  freightCharges: number | undefined
): ChargeDraftRow[] => {
  if (charges?.length) return charges.map(chargeRowToDraft);
  const legacy = legacyFreightRow(freightCharges || 0);
  return legacy ? [legacy] : [];
};

export const PurchaseEntryForm: React.FC<PurchaseEntryFormProps> = ({
  onClose,
  onSuccess,
  initialPoData,
  editPurchaseId,
  interStoreDocumentId,
  onInterStoreAlreadyPosted,
}) => {
  useModalEscape(true, () => {
    if (isEditingCell) {
      cancelCellEdit();
      return;
    }
    if (focusContext === "grid") {
      setSelectedRowIndex(null);
      setFocusContext("entry_row");
      entryProductInputRef.current?.focus();
      return;
    }
    // This capture-phase listener eats Escape before the entry row's own onKeyDown
    // can, so dismissing a half-typed product or draft line has to happen here —
    // otherwise every Escape in a live bill raises the discard confirm.
    if (searchQuery || draftLine) {
      clearDraftLine();
      return;
    }
    if (confirm("Close purchase bill entry? Any unsaved line items will be lost.")) {
      onClose();
    }
  });

  // Settings & Columns
  const [appSettings, setAppSettings] = useState(() => companySettingsService.getSettings());
  const batchRequired = useMemo(
    () => appSettings.batch_required ?? (appSettings.store_type || "pharmacy") === "pharmacy",
    [appSettings.batch_required, appSettings.store_type]
  );
  const [purchaseColumns, setPurchaseColumns] = useState<ColumnSetting[]>(() => companySettingsService.getPurchaseColumns());
  const [purchaseHeaders, setPurchaseHeaders] = useState<HeaderFieldSetting[]>(() => companySettingsService.getPurchaseHeaderFields());
  const [isColumnsModalOpen, setIsColumnsModalOpen] = useState(false);
  const [isShortcutsModalOpen, setIsShortcutsModalOpen] = useState(false);
  const [manufacturerMap, setManufacturerMap] = useState<Record<string, string>>({});
  const [brandMap, setBrandMap] = useState<Record<string, string>>({});

  useEffect(() => {
    Promise.all([
      listLookups("manufacturer").catch(() => []),
      listLookups("brand").catch(() => []),
    ]).then(([mRows, bRows]) => {
      const mMap: Record<string, string> = {};
      for (const r of mRows) mMap[String(r.id)] = r.name;
      const bMap: Record<string, string> = {};
      for (const r of bRows) bMap[String(r.id)] = r.name;
      setManufacturerMap(mMap);
      setBrandMap(bMap);
    });
  }, []);

  // Bill Document Identification
  const [entryNumber, setEntryNumber] = useState("Loading...");
  const [editingDoc, setEditingDoc] = useState<PurchaseDocumentRecord | null>(null);

  // Supplier & Header Meta
  const [selectedSupplier, setSelectedSupplier] = useState<SupplierMaster | null>(null);
  const [supplierInvoiceNo, setSupplierInvoiceNo] = useState("");
  const [purchaseDate, setPurchaseDate] = useState(storeToday());
  const [receivedDate, setReceivedDate] = useState(storeToday());
  const [purchaseType, setPurchaseType] = useState<"cash" | "credit">("credit");
  const [dueDate, setDueDate] = useState("");
  const [placeOfSupply, setPlaceOfSupply] = useState("32-Kerala");
  const [isInterstate, setIsInterstate] = useState(false);
  const [poGrnLink, setPoGrnLink] = useState(initialPoData?.po_id || "");
  const [remarks, setRemarks] = useState("");

  // IST-009/010: the seller's invoice this bill converts, the reason a differing total needs,
  // and the pharmacist prompt a scheduled drug raises. The PIN lives for one retry only.
  const [interStoreSeed, setInterStoreSeed] = useState<InterStoreEntrySeed | null>(null);
  const [mismatchReason, setMismatchReason] = useState("");
  const mismatchReasonRef = useRef<HTMLInputElement | null>(null);
  const [sellRatePromptOpen, setSellRatePromptOpen] = useState(false);
  const [sellRateChoice, setSellRateChoice] = useState<InterStoreSellRateChoice>("own");
  const ownSellRateButtonRef = useRef<HTMLButtonElement>(null);

  const chooseSellRate = (choice: InterStoreSellRateChoice) => {
    const ownRates = interStoreSeed?.lines.map((l) => l.selling_rate || 0) ?? [];
    setLines((prev) => applySellRateChoice(prev, choice, ownRates));
    setSellRateChoice(choice);
    setSellRatePromptOpen(false);
  };
  const [pharmacistPrompt, setPharmacistPrompt] = useState<PharmacistConfirmationRequiredError | null>(null);
  const pharmacistCredentialRef = useRef<PharmacistCredential | null>(null);

  // Grid Lines & Draft Inline Entry Row
  const [lines, setLines] = useState<PurchaseLineItemInput[]>(initialPoData?.lines || []);
  const [selectedRowIndex, setSelectedRowIndex] = useState<number | null>(null);
  const [selectedCellCol, setSelectedCellCol] = useState<string>("qty");
  const [isEditingCell, setIsEditingCell] = useState(false);
  const cellEditBackupRef = useRef<PurchaseLineItemInput | null>(null);
  const [focusContext, setFocusContext] = useState<PurchaseFocusContext>("entry_row");
  const [undoDeleteBuffer, setUndoDeleteBuffer] = useState<{ line: PurchaseLineItemInput; index: number } | null>(null);

  const EDITABLE_PURCHASE_COLS = useMemo(
    () => [
      "product_name",
      "batch_no",
      "mfg_date",
      "expiry_date",
      "qty",
      "free_qty",
      "mrp",
      "ptr",
      "pts",
      "ptss",
      "purchase_rate",
      "discount",
      "gst",
      "hsn",
      "selling_rate",
    ],
    []
  );

  const getNavigableCols = useCallback(() => {
    return purchaseColumns
      .filter((c) => c.visible !== false)
      .sort((a, b) => (a.order || 0) - (b.order || 0))
      .map((c) => c.id)
      .filter((id) => EDITABLE_PURCHASE_COLS.includes(id))
      .filter((id) => (id === "pts" ? appSettings.enable_pts : id === "ptss" ? appSettings.enable_ptss : true));
  }, [purchaseColumns, EDITABLE_PURCHASE_COLS, appSettings.enable_pts, appSettings.enable_ptss]);

  // True when Enter brought the cursor here, as against the user opening the cell.
  const [walkedIntoCell, setWalkedIntoCell] = useState(false);

  const startCellEdit = (rowIndex: number, colId: string) => {
    if (!lines[rowIndex]) return;
    if (colId === "product_name") {
      setSelectedLineForConversion(lines[rowIndex]);
      setIsConversionModalOpen(true);
      return;
    }
    cellEditBackupRef.current = { ...lines[rowIndex] };
    setWalkedIntoCell(false);
    setSelectedRowIndex(rowIndex);
    setSelectedCellCol(colId);
    setIsEditingCell(true);
    setFocusContext("cell_edit");
  };

  /** The batch dialog has closed: carry on along the entry row, at the quantity. */
  const focusDraftQuantity = () => {
    setTimeout(() => {
      const box = document.getElementById(`purchase-qty-${lines.length}-pack`) as HTMLInputElement | null;
      box?.focus();
      box?.select();
    }, 40);
  };

  /** Enter saves the box and opens the next one on the line, then the next line. */
  const saveCellEdit = (step: 1 | -1 = 1) => {
    // Product opens a dialog and a few columns have no box; Enter passes over both.
    const cols = getNavigableCols().filter((id) => id !== "product_name");
    let row = selectedRowIndex ?? -1;
    let col = cols.indexOf(selectedCellCol) + step;
    if (col >= cols.length) {
      row += 1;
      col = 0;
    } else if (col < 0) {
      row -= 1;
      col = cols.length - 1;
    }
    if (row >= 0 && row < lines.length && cols[col]) {
      startCellEdit(row, cols[col]);
      setWalkedIntoCell(true);
      return;
    }
    setIsEditingCell(false);
    setFocusContext("grid");
    cellEditBackupRef.current = null;
    if (step === 1) {
      setFocusContext("entry_row");
      setTimeout(() => entryProductInputRef.current?.focus(), 20);
    }
  };

  const cancelCellEdit = () => {
    if (cellEditBackupRef.current && selectedRowIndex !== null) {
      const backup = cellEditBackupRef.current;
      setLines((prev) => {
        const next = [...prev];
        next[selectedRowIndex] = backup;
        return next;
      });
    }
    setIsEditingCell(false);
    setFocusContext("grid");
    cellEditBackupRef.current = null;
  };

  // "Enter manually" on a converted bill asks for a blank sell rate; MRP must not fill it.
  const setSellingAwareField = (line: PurchaseLineItemInput, field: keyof PurchaseLineItemInput, value: any) =>
    interStoreSeed && sellRateChoice === "manual"
      ? { ...line, [field]: value }
      : setLineField(line, field, value);

  const updateCommittedLineField = (rowIndex: number, field: keyof PurchaseLineItemInput, value: any) => {
    setLines((prev) => {
      const next = [...prev];
      if (next[rowIndex]) {
        next[rowIndex] = setSellingAwareField(next[rowIndex], field, value);
      }
      return next;
    });
  };

  // Permanent Entry Row (Draft line state)
  const [entryDraftProduct, setEntryDraftProduct] = useState<ProductItem | null>(null);
  const [draftLine, setDraftLine] = useState<PurchaseLineItemInput | null>(null);

  // Autocomplete / Search Popover for Entry Row
  const [searchQuery, setSearchQuery] = useState("");
  const [searchResults, setSearchResults] = useState<ProductItem[]>([]);
  const [selectedSearchIndex, setSelectedSearchIndex] = useState(0);
  const [isProductDropdownDismissed, setIsProductDropdownDismissed] = useState(false);
  const [dropdownPosition, setDropdownPosition] = useState<{ top: number; left: number; width: number } | null>(null);
  const dropdownRef = useRef<HTMLDivElement | null>(null);
  const entryProductInputRef = useRef<HTMLInputElement | null>(null);

  // Header input refs for keyboard flow
  const supplierInputRef = useRef<HTMLInputElement | null>(null);
  const billNoInputRef = useRef<HTMLInputElement | null>(null);
  const billDateInputRef = useRef<HTMLInputElement | null>(null);
  const purchaseTypeSelectRef = useRef<HTMLSelectElement | null>(null);

  // Totals & Physical Invoice Verification
  const [supplierInvoiceTotal, setSupplierInvoiceTotal] = useState<number | "">("");
  const [manualRoundOff, setManualRoundOff] = useState<number | null>(null);
  const [billDiscountType, setBillDiscountType] = useState<"percent" | "amount">("amount");
  const [billDiscountValue, setBillDiscountValue] = useState<number>(0);

  // CR-C / PUR-007: the charges section keyed with Alt+F. One Freight scalar used to carry every
  // extra cost on a supplier bill; each one is now a row priced by the engine with the goods, and
  // the bill posts `charges[]` instead of that scalar (PUR-017).
  const [chargeHeads, setChargeHeads] = useState<ChargeHeadMaster[]>([]);
  const [chargeRows, setChargeRows] = useState<ChargeDraftRow[]>([]);
  const [isChargesModalOpen, setIsChargesModalOpen] = useState(false);
  // The recall of an open bill is what puts its charge rows on the screen, so Alt+F must not raise
  // an empty grid while that read is still in flight — Apply over it would post the bill without a
  // rupee of its charges (PUR-017).
  const [isRecallingBill, setIsRecallingBill] = useState(Boolean(editPurchaseId));

  // Cache for last purchase rates to show hints and warnings
  const [lastPurchaseMap, setLastPurchaseMap] = useState<Record<string, any>>({});
  const [duplicateWarning, setDuplicateWarning] = useState<string | null>(null);

  // Modals & Action Dialogs
  const [isProductQuickAddOpen, setIsProductQuickAddOpen] = useState(false);
  const [quickAddInitialBarcode, setQuickAddInitialBarcode] = useState("");
  const [notFoundBarcode, setNotFoundBarcode] = useState<string | null>(null);
  const [batchModalState, setBatchModalState] = useState<{
    isOpen: boolean;
    target: "draft" | number;
    product: ProductItem | null;
    batches: ProductBatch[];
    editingBatch: ProductBatch | null;
    initialBatchNo: string;
  }>({
    isOpen: false,
    target: "draft",
    product: null,
    batches: [],
    editingBatch: null,
    initialBatchNo: "",
  });
  const [isDraftsModalOpen, setIsDraftsModalOpen] = useState(false);
  const [isRoundOffModalOpen, setIsRoundOffModalOpen] = useState(false);
  const [isBillDiscountModalOpen, setIsBillDiscountModalOpen] = useState(false);
  const [isConversionModalOpen, setIsConversionModalOpen] = useState(false);
  const [selectedLineForConversion, setSelectedLineForConversion] = useState<PurchaseLineItemInput | null>(null);
  const [isPostSummaryModalOpen, setIsPostSummaryModalOpen] = useState(false);
  const [postValidationSummary, setPostValidationSummary] = useState<PostValidationCheckSummary | null>(null);
  const [isPosting, setIsPosting] = useState(false);
  const [postSuccessData, setPostSuccessData] = useState<{
    id: string;
    number: string;
    total: number;
    supplierName: string;
    syncState?: "synced" | "pending";
    syncMessage?: string;
  } | null>(null);
  const [isBarcodePrintModalOpen, setIsBarcodePrintModalOpen] = useState(false);
  const [isPrintPreviewModalOpen, setIsPrintPreviewModalOpen] = useState(false);
  const [isSupplierPaymentModalOpen, setIsSupplierPaymentModalOpen] = useState(false);
  const [isImportModalOpen, setIsImportModalOpen] = useState(false);
  const [importText, setImportText] = useState("");
  const [notification, setNotification] = useState<{ message: string; type: "success" | "error" | "info" } | null>(null);

  // Initial Load: Document Number & Masters
  useEffect(() => {
    setIsRecallingBill(Boolean(editPurchaseId));
    loadInitialData().finally(() => setIsRecallingBill(false));
  }, [editPurchaseId]);

  // Rule R12: the grid offers this store's own charge heads and no others, so they are read before
  // Alt+F can be pressed and refreshed each time the section opens.
  const loadChargeHeads = useCallback(() => {
    chargeHeadsStore
      .getAllHeads()
      .then(setChargeHeads)
      .catch(() => setChargeHeads([]));
  }, []);

  useEffect(() => {
    loadChargeHeads();
  }, [loadChargeHeads]);

  const showNotification = (message: string, type: "success" | "error" | "info" = "info") => {
    setNotification({ message, type });
    setTimeout(() => setNotification(null), 6000);
  };

  const loadInitialData = async () => {
    try {
      if (editPurchaseId) {
        const existing = await purchaseService.getPurchaseBillById(editPurchaseId);
        if (existing) {
          setEditingDoc(existing.document);
          setEntryNumber(existing.document.purchase_number);
          setSupplierInvoiceNo(existing.document.supplier_invoice_no);
          setPurchaseDate(existing.document.purchase_date);
          setDueDate(existing.document.due_date || "");
          setPurchaseType(existing.document.payment_type === "cash" ? "cash" : "credit");
          setPlaceOfSupply(existing.document.place_of_supply || "32-Kerala");
          setIsInterstate(Boolean(existing.document.is_interstate));
          setRemarks(existing.document.notes || "");
          setManualRoundOff(existing.document.round_off);
          setChargeRows(recallChargeRows(existing.charges, existing.document.freight_charges));
          setBillDiscountType(existing.document.bill_discount_type || "amount");
          setBillDiscountValue(existing.document.bill_discount || 0);

          // The supplier on a recalled bill is the store's directory row. A directory that will not
          // answer must not take the bill's lines down with it — the read of the bill already stands.
          try {
            const sups = await supplierLedgerService.getAllSuppliers();
            setSelectedSupplier(sups.find((s) => s.id === existing.document.supplier_id) || null);
          } catch (err) {
            setSelectedSupplier(null);
            showNotification(err instanceof Error ? err.message : "The supplier book could not be read", "error");
          }

          // Lines
          const mappedLines: PurchaseLineItemInput[] = existing.items.map((it) => ({
            product_id: it.product_id,
            product_name: it.product_name,
            hsn_code: it.hsn_code,
            batch_no: it.batch_no,
            mfg_date: it.mfg_date,
            expiry_date: it.expiry_date,
            pack_qty: it.pack_qty,
            loose_qty: it.loose_qty,
            free_qty: it.free_qty,
            free_loose_qty: it.free_loose_qty,
            units_per_pack: it.units_per_pack,
            unit_name: (it as any).unit_name || undefined,
            sub_unit_name: (it as any).sub_unit_name || undefined,
            purchase_rate: it.purchase_rate,
            ptr: it.ptr,
            pts: it.pts,
            ptss: it.ptss,
            discount_type: it.discount_type || "percent",
            discount_percent: it.discount_percent,
            discount_amount: it.discount_amount,
            mrp: it.mrp,
            selling_rate: it.selling_rate,
            gst_percent: it.gst_percent,
          }));
          setLines(mappedLines);
          return;
        }
      }

      // If converting from PO
      if (initialPoData) {
        if (initialPoData.supplier_id) {
          // The order was filed against the store's party, so the converted bill is named by that row.
          // A directory which cannot produce it is said, rather than silently opening an unaddressed bill.
          try {
            const sups = await supplierLedgerService.getAllSuppliers();
            const sup = sups.find((s) => s.id === initialPoData.supplier_id) || null;
            if (sup) handleSupplierSelection(sup, false);
            else showNotification("The supplier on that order is not in the store's book.", "error");
          } catch (err) {
            showNotification(err instanceof Error ? err.message : "The supplier book could not be read", "error");
          }
        }
        setLines(initialPoData.lines || []);
      }

      // IST-009: converting a sent invoice. The server priced every line; this only seats them.
      if (interStoreDocumentId) {
        try {
          const payload = await getPurchasePayload(interStoreDocumentId);
          if (payload.target_purchase_id) {
            onInterStoreAlreadyPosted?.(payload.target_purchase_id);
            return;
          }
          const seed = seedFromPayload(payload);
          setInterStoreSeed(seed);
          setSupplierInvoiceNo(seed.invoiceNumber);
          if (seed.invoiceDate) setPurchaseDate(seed.invoiceDate.slice(0, 10));
          setPurchaseType(payload.payment_type === "credit" ? "credit" : "cash");
          setIsInterstate(seed.isInterstate);
          if (seed.placeOfSupply) setPlaceOfSupply(seed.placeOfSupply);
          setLines(seed.lines);
          setSellRatePromptOpen(seed.lines.length > 0);
          setChargeRows(seed.charges.map((c) => chargeRowToDraft(c as Parameters<typeof chargeRowToDraft>[0])));
          try {
            const sups = await supplierLedgerService.getAllSuppliers();
            const sup = sups.find((x) => String(x.id) === seed.supplierId) || null;
            if (sup) handleSupplierSelection(sup, false);
            else showNotification("The selling store is not in this store's supplier book. Ask the owner to re-link the stores.", "error");
          } catch (err) {
            showNotification(err instanceof Error ? err.message : "The supplier book could not be read", "error");
          }
          if (seed.unmappedCount > 0) {
            showNotification(`${seed.unmappedCount} line(s) are not mapped to a product of this store yet. Map them in the inbox review first.`, "error");
          } else if (seed.missingChargeHeads.length > 0) {
            showNotification(`Create the charge head(s) ${seed.missingChargeHeads.join(", ")} before posting this bill.`, "error");
          }
        } catch (err) {
          showNotification(err instanceof Error ? err.message : "The inter-store invoice could not be opened", "error");
        }
      }

      // Warm up and ensure master catalog is loaded
      productsStore.getAllProducts().catch(() => {});

      // Preview next purchase number from settings
      const nextNum = await purchaseService.previewNextPurchaseNumber();
      setEntryNumber(nextNum);
    } catch {
      setEntryNumber("PB-NEW");
    }
  };

  // Check duplicate vendor invoice when supplier or bill no changes. The number arrives a
  // character at a time and every ask is now a read of the store, so it is asked once the
  // operator pauses — and a late answer for a number that has since changed is discarded.
  useEffect(() => {
    if (!selectedSupplier || !supplierInvoiceNo.trim()) {
      setDuplicateWarning(null);
      return;
    }

    let stale = false;
    const timer = setTimeout(async () => {
      try {
        const dup = await purchaseService.checkDuplicateInvoice(
          selectedSupplier.id,
          supplierInvoiceNo.trim(),
          editPurchaseId || undefined
        );
        if (stale) return;
        if (dup) {
          setDuplicateWarning(
            `Invoice #${supplierInvoiceNo} was already recorded as ${dup.purchase_number} on ${dup.purchase_date}!`
          );
        } else {
          setDuplicateWarning(null);
        }
      } catch (err) {
        if (stale) return;
        // A guard that could not ask must not read as a bill that is not a duplicate.
        const reason = err instanceof Error ? err.message : "the store did not answer";
        setDuplicateWarning(
          `Invoice #${supplierInvoiceNo.trim()} could not be checked against the store: ${reason}. The duplicate guard did not run.`
        );
      }
    }, 350);

    return () => {
      stale = true;
      clearTimeout(timer);
    };
  }, [selectedSupplier, supplierInvoiceNo, editPurchaseId]);

  // Handle supplier change with auto-tax and credit days calculation
  const handleSupplierSelection = (sup: SupplierMaster | null, autoAdvance = true) => {
    setSelectedSupplier(sup);
    if (!sup) return;

    // Detect state & interstate from GSTIN or place of supply
    const homeState = (appSettings.state_code || "32").trim();
    const gstinState = sup.gstin && sup.gstin.length >= 2 ? sup.gstin.slice(0, 2) : "";
    const placeState = sup.place_of_supply && sup.place_of_supply.slice(0, 2).match(/^\d{2}$/)
      ? sup.place_of_supply.slice(0, 2)
      : "";
    const supState = gstinState || placeState || homeState;

    const isInter = supState !== "" && supState !== homeState;
    setIsInterstate(isInter);
    setPlaceOfSupply(sup.place_of_supply || `${supState}-State`);

    // Calculate due date from credit period
    if (sup.credit_period_days) {
      const d = new Date(purchaseDate);
      d.setDate(d.getDate() + sup.credit_period_days);
      setDueDate(d.toISOString().slice(0, 10));
    }

    if (autoAdvance) {
      billNoInputRef.current?.focus();
      billNoInputRef.current?.select();
    }
  };

  // Search position updates
  const updateDropdownPosition = useCallback(() => {
    if (entryProductInputRef.current) {
      const rect = entryProductInputRef.current.getBoundingClientRect();
      const minDropdownWidth = Math.max(rect.width, 480);
      let left = rect.left;
      if (left + minDropdownWidth > window.innerWidth - 16) {
        left = Math.max(16, window.innerWidth - minDropdownWidth - 16);
      }
      setDropdownPosition({
        top: rect.bottom + 4,
        left,
        width: minDropdownWidth,
      });
    }
  }, []);

  // Update draftLine when entryDraftProduct changes
  useEffect(() => {
    if (!entryDraftProduct) {
      setDraftLine(null);
      return;
    }

    // Check if we have last purchase details cached
    const cached = lastPurchaseMap[entryDraftProduct.id];

    const initialRate = cached?.rate || entryDraftProduct.ptr || 0;
    const initialMrp = cached?.mrp || entryDraftProduct.mrp || 0;
    const initialUnitsPerPack = cached?.units_per_pack || entryDraftProduct.units_per_pack || 1;
        const initialDiscount = cached?.discount_percent || 0;
    const initialGst = cached?.gst_percent ?? entryDraftProduct.gst_percent ?? DEFAULT_GST;

    const newDraft: PurchaseLineItemInput = {
      product_id: entryDraftProduct.id,
      product_name: entryDraftProduct.name,
      hsn_code: entryDraftProduct.hsn_sac_code || "",
      unit_name: entryDraftProduct.unit_name || "STRIP",
      sub_unit_name: entryDraftProduct.sub_unit_name || "",
      manufacturer_name: manufacturerMap[entryDraftProduct.manufacturer_id || ""] || "",
      brand_name: brandMap[entryDraftProduct.brand_id || ""] || "",
      batch_no: "",
      expiry_date: "",
      pack_qty: 1,
      loose_qty: 0,
      free_qty: 0,
      free_loose_qty: 0,
      units_per_pack: initialUnitsPerPack,
      purchase_rate: initialRate,
      ptr: entryDraftProduct.ptr || initialRate,
      pts: entryDraftProduct.pts,
      discount_type: "percent",
      discount_percent: initialDiscount,
      discount_amount: 0,
      mrp: initialMrp,
      selling_rate: initialMrp,
      gst_percent: initialGst,
    };

    setDraftLine(newDraft);

    // Fetch latest purchase details if not yet in cache
    if (!cached) {
      purchaseService.getLastPurchaseForItem(entryDraftProduct.id, selectedSupplier?.id).then((last) => {
        if (last) {
          setLastPurchaseMap((prev) => ({ ...prev, [entryDraftProduct.id]: last }));
          setDraftLine((prev) =>
            prev
              ? setLineField(
                  {
                    ...prev,
                    purchase_rate: prev.purchase_rate || last.rate,
                    units_per_pack: last.units_per_pack || prev.units_per_pack,
                    discount_percent: prev.discount_percent || last.discount_percent || 0,
                  },
                  "mrp",
                  prev.mrp || last.mrp || 0
                )
              : null
          );
        }
      });
    }
  }, [entryDraftProduct]);

  /**
   * The grid's rows through the one resolver the post path uses, so the bar, the vendor-total check
   * and the posted bill can never price a charge differently (PUR-014). A row this store's heads
   * refuse prices nothing and names itself: the grid would have blocked Apply, so this is a head
   * changed or switched off between applying and posting, and F12 refuses to post on it.
   */
  const pricedCharges = useMemo(() => {
    const inputs = draftsToInputs(chargeRows, placeOfSupply);
    if (!inputs.length) return { charges: [] as ResolvedCharge[], problem: null as string | null };

    try {
      return {
        charges: resolveChargesWith(chargeHeads, inputs, placeOfSupply),
        problem: null as string | null,
      };
    } catch (err) {
      return {
        charges: [] as ResolvedCharge[],
        problem: err instanceof Error ? err.message : String(err),
      };
    }
  }, [chargeRows, chargeHeads, placeOfSupply]);

  // A product picked into the entry row counts in the bill's figures at once, so the totals bar and
  // the supplier-total check move as the operator keys the line. It still has to be added with Enter
  // (batch and expiry checked) before F12 will post (PUR-03).
  const billLines = useMemo(
    () => (draftLine && draftLine.product_name ? [...lines, draftLine] : lines),
    [lines, draftLine]
  );

  const computedTotals = useMemo(() => {
    const totals = purchaseService.calculateDocumentTotals(billLines, isInterstate, {
      bill_discount_type: billDiscountType,
      bill_discount_value: billDiscountValue,
      round_off: manualRoundOff,
      charges: pricedCharges.charges,
    });

    return {
      subtotal: totals.subtotal,
      discountTotal: totals.discountTotal,
      taxTotal: totals.taxTotal,
      cgstTotal: totals.cgstTotal,
      sgstTotal: totals.sgstTotal,
      igstTotal: totals.igstTotal,
      billDiscountAmount: totals.billDiscountAmount,
      roundOff: totals.roundOff,
      grandTotal: totals.grandTotal,
      itemCount: billLines.length,
      totalUnits: totals.totalUnits,
      // What the engine put into the payable, what it left outside, and the rupees it landed on
      // stock — the same three figures the grid's footer shows (CR-C-11).
      chargeTotal: totals.engine.charge_total,
      separateChargeTotal: totals.engine.separate_charge_total,
      landedCostAddition: totals.landedCostAddition,
      expenseChargeTotal: totals.expenseChargeTotal,
      chargeCount: pricedCharges.charges.length,
      charges: pricedCharges.charges,
      // The grid's footer reads the engine's own totals rather than re-pricing anything.
      engine: totals.engine,
    };
  }, [
    billLines,
    isInterstate,
    manualRoundOff,
    billDiscountType,
    billDiscountValue,
    pricedCharges,
  ]);

  // Live difference with physical Supplier Invoice Total
  const invoiceDiff = useMemo(() => {
    if (supplierInvoiceTotal === "" || isNaN(Number(supplierInvoiceTotal))) {
      return null;
    }
    const entered = Number(supplierInvoiceTotal);
    const diff = Math.round((entered - computedTotals.grandTotal) * 100) / 100;
    return {
      entered,
      diff,
      isMatch: Math.abs(diff) < 0.05,
      isOver: diff > 0.05,
      isShort: diff < -0.05,
    };
  }, [supplierInvoiceTotal, computedTotals.grandTotal]);

  // IST-010: the converted bill against the seller's invoice, to the paisa.
  const interStoreCheck = useMemo(
    () =>
      interStoreSeed
        ? checkInterStoreTotals(interStoreSeed.sellerGrandTotal, computedTotals.grandTotal, interStoreSeed.tolerancePaise)
        : null,
    [interStoreSeed, computedTotals.grandTotal]
  );

  // Commit Entry Row into lines
  const commitEntryRow = () => {
    if (!draftLine || !draftLine.product_name) {
      entryProductInputRef.current?.focus();
      return;
    }

    if (batchRequired && !draftLine.batch_no.trim()) {
      showNotification("Please specify batch number", "error");
      return;
    }

    const exp = draftLine.expiry_date.trim()
      ? parseExpiryInput(draftLine.expiry_date)
      : { isoDate: "", isValid: true, isExpired: false, isNearExpiry: false, display: "" };
    if (!exp.isValid) {
      showNotification("Invalid expiry date format (use MM/YY)", "error");
      return;
    }

    if (exp.isExpired) {
      showNotification("Cannot inward expired batch!", "error");
      return;
    }

    if (draftLine.mfg_date && exp.isoDate && draftLine.mfg_date >= exp.isoDate) {
      showNotification("Manufacturing date must be before expiry date", "error");
      return;
    }

    // Add draftLine to committed lines
    const finalLine: PurchaseLineItemInput = {
      ...draftLine,
      expiry_date: exp.isoDate,
    };

    setLines((prev) => [...prev, finalLine]);

    // Reset draft and return focus to product search
    setEntryDraftProduct(null);
    setDraftLine(null);
    setSearchQuery("");
    setSearchResults([]);

    setTimeout(() => {
      entryProductInputRef.current?.focus();
    }, 40);
  };

  // Clear draft line / reset entry row
  const clearDraftLine = () => {
    setEntryDraftProduct(null);
    setDraftLine(null);
    setSearchQuery("");
    setSearchResults([]);
    setTimeout(() => {
      entryProductInputRef.current?.focus();
    }, 40);
  };

  // Remove committed line with Undo buffer (Ctrl+Z)
  const removeCommittedLine = (index: number) => {
    const target = lines[index];
    if (!target) return;
    setUndoDeleteBuffer({ line: target, index });
    setLines((prev) => prev.filter((_, i) => i !== index));
    showNotification(`Deleted ${target.product_name}. Press Ctrl+Z to undo.`);
  };

  // Undo line deletion
  const undoLineDelete = () => {
    if (!undoDeleteBuffer) return;
    const updated = [...lines];
    updated.splice(undoDeleteBuffer.index, 0, undoDeleteBuffer.line);
    setLines(updated);
    setSelectedRowIndex(undoDeleteBuffer.index);
    const navCols = getNavigableCols();
    setSelectedCellCol(navCols.includes("qty") ? "qty" : navCols[0] || "product_name");
    setFocusContext("grid");
    const restoredName = undoDeleteBuffer.line.product_name;
    setUndoDeleteBuffer(null);
    showNotification(`Restored ${restoredName}`);
  };

  // Product Search & Barcode input handler
  const showProductQuickAddOption = useMemo(() => {
    const trimmed = searchQuery.trim().toLowerCase();
    if (!trimmed) return false;
    return !searchResults.some((p) => p.name.trim().toLowerCase() === trimmed);
  }, [searchQuery, searchResults]);

  const productOptionCount = searchResults.length + (showProductQuickAddOption ? 1 : 0);

  const handleProductSearchKeyDown = async (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "ArrowDown") {
      e.preventDefault();
      if (productOptionCount > 0) {
        setSelectedSearchIndex((prev) => (prev + 1 >= productOptionCount ? 0 : prev + 1));
      } else if (lines.length > 0) {
        setSelectedRowIndex(0);
        const navCols = getNavigableCols();
        setSelectedCellCol(navCols.includes("qty") ? "qty" : navCols[0] || "product_name");
        setFocusContext("grid");
      }
      return;
    }

    if (e.key === "ArrowUp") {
      e.preventDefault();
      if (productOptionCount > 0) {
        setSelectedSearchIndex((prev) => (prev - 1 < 0 ? productOptionCount - 1 : prev - 1));
      } else if (lines.length > 0) {
        setSelectedRowIndex(lines.length - 1);
        const navCols = getNavigableCols();
        setSelectedCellCol(navCols.includes("qty") ? "qty" : navCols[0] || "product_name");
        setFocusContext("grid");
      } else {
        supplierInputRef.current?.focus();
        setFocusContext("header");
      }
      return;
    }

    if (e.key === "Enter") {
      e.preventDefault();
      const trimmed = searchQuery.trim();
      if (!trimmed) {
        // If entry row is already filled with a product, advance to batch
        if (draftLine) {
          commitEntryRow();
        }
        return;
      }

      const { qty, query } = parseQuantityPrefix(trimmed);

      // "+ Add new product" row sits after the real results and opens quick add.
      // With zero results we still run barcode/exact lookup first so scanners win.
      if (searchResults.length > 0 && showProductQuickAddOption && selectedSearchIndex >= searchResults.length) {
        setIsProductQuickAddOpen(true);
        return;
      }

      // If dropdown has highlighted item
      if (searchResults.length > 0 && selectedSearchIndex < searchResults.length) {
        const prod = searchResults[selectedSearchIndex];
        selectProductForEntry(prod, qty);
        return;
      }

      // Barcode lookup (product primary/secondary + optional batch barcode)
      const resolved = await resolveScannedBarcode(query, Boolean(appSettings.enable_batch_barcodes));
      if (resolved.found && resolved.product) {
        const prod = await productsStore.getProductById(String(resolved.product.id));
        if (prod) {
          selectProductForEntry(prod, qty);
          if (resolved.unit_name) {
            setDraftLine((prev) => (prev ? { ...prev, unit_name: resolved.unit_name || prev.unit_name } : prev));
          }
          if (resolved.batch) {
            const b = resolved.batch;
            setDraftLine((prev) =>
              prev
                ? {
                    ...setLineField(prev, "mrp", b.mrp != null ? Number(b.mrp) : prev.mrp),
                    batch_no: String(b.batch_no ?? prev.batch_no),
                    expiry_date: b.expiry_date ? String(b.expiry_date).slice(0, 10) : prev.expiry_date,
                    purchase_rate: b.purchase_rate != null ? Number(b.purchase_rate) : prev.purchase_rate,
                    ...(Number(b.selling_rate) > 0 && { selling_rate: Number(b.selling_rate) }),
                    units_per_pack: Number(b.units_per_pack) > 1 ? Number(b.units_per_pack) : prev.units_per_pack,
                  }
                : prev
            );
          }
          return;
        }
      }

      const barcodeMatch = await productsStore.findProductByBarcode(query);
      if (barcodeMatch) {
        selectProductForEntry(barcodeMatch, qty);
      } else {
        const matches = await productsStore.searchProducts(query);
        if (matches.length > 0) {
          selectProductForEntry(matches[0], qty);
        } else if (/^[0-9A-Za-z_-]{4,}$/.test(query) && /\d/.test(query)) {
          setNotFoundBarcode(query);
        } else {
          setQuickAddInitialBarcode("");
          setIsProductQuickAddOpen(true);
        }
      }
      return;
    }

    if (e.key === "Escape") {
      e.preventDefault();
      if (searchQuery) {
        setSearchQuery("");
        setSearchResults([]);
      } else if (draftLine) {
        clearDraftLine();
      }
    }
  };

  const selectProductForEntry = (product: ProductItem, prefixQty = 1) => {
    setEntryDraftProduct(product);
    setSearchQuery("");
    setSearchResults([]);
    setFocusContext("entry_row");
  };

  /**
   * Alt+F (PUR-007). The heads are re-read on the way in, because a head this store added a moment
   * ago must be keyable on the next bill without restarting the till.
   */
  const toggleChargesSection = useCallback(() => {
    if (!isChargesModalOpen) {
      if (isRecallingBill) {
        showNotification("This bill is still opening — press Alt+F again in a moment.", "info");
        return;
      }
      loadChargeHeads();
    }
    setIsChargesModalOpen((open) => !open);
  }, [isChargesModalOpen, isRecallingBill, loadChargeHeads]);

  /**
   * What Apply means for the bill: the grid's rows become the document's charges and the freight
   * scalar they replace stops pricing anything, so the same rupee is never counted twice (PUR-017).
   */
  const applyCharges = (rows: ChargeDraftRow[]) => {
    setChargeRows(rows);
    setIsChargesModalOpen(false);
  };

  /**
   * The inline "Additional Charges / Ledgers" block below the items. A purchase bills expense
   * ledgers only (an income ledger on a supplier bill would be money coming in), and each row
   * keeps the ledger's own GST rate and assessable rule exactly as the Alt+F grid does — both
   * edit the same `chargeRows`, so the two screens can never disagree about the bill.
   */
  const expenseLedgers = useMemo(
    () =>
      chargeHeads.filter(
        (head) => head.is_active && (head.ledger_type ?? "expense") === "expense"
      ),
    [chargeHeads]
  );

  /** The goods value a ledger percentage is taken from: item value net of line discounts. */
  const chargePercentBase = Math.max(
    0,
    Math.round((computedTotals.subtotal - computedTotals.discountTotal) * 100) / 100
  );

  const chargeFiguresByLedger = useMemo(() => {
    const map = new Map<string, (typeof computedTotals.engine.charges)[number]>();
    for (const charge of computedTotals.engine.charges) {
      map.set(String(charge.charge_id), charge);
    }
    return map;
  }, [computedTotals]);

  const patchChargeRow = (index: number, patch: Partial<ChargeDraftRow>) => {
    setChargeRows((rows) => rows.map((row, i) => (i === index ? { ...row, ...patch } : row)));
  };

  const chooseInlineLedger = (index: number, code: string) => {
    const head = expenseLedgers.find((h) => h.code === code) || null;
    if (!head) return;
    setChargeRows((rows) =>
      rows.map((row, i) => {
        if (i !== index) return row;
        // Same presets the grid applies on Space, so picking a ledger here prices the row the
        // way the ledger master says — GST rate, assessable rule, treatment, spread and ITC.
        const fresh = blankChargeRow(head, row.external_id);
        return {
          ...fresh,
          amount: row.amount,
          paid_separately: row.paid_separately,
          paid_to_label: row.paid_to_label,
          note: row.note,
          touched: Array.from(new Set([...row.touched, "head_code" as const])),
        };
      })
    );
  };

  const addInlineChargeRow = () => {
    if (!expenseLedgers.length) {
      showNotification("No expense ledger is available — add one in Masters first.", "error");
      return;
    }
    const head = expenseLedgers[0];
    setChargeRows((rows) => [...rows, blankChargeRow(head)]);
  };

  // Global Keyboard Navigation Listener
  useEffect(() => {
    const handleGlobalKeyDown = (e: KeyboardEvent) => {
      const isCmdOrCtrl = e.ctrlKey || e.metaKey;
      const key = e.key.toLowerCase();
      const chargesChords = findShortcut("toggleCharges", "purchase")?.keys || [];
      const isToggleCharges = chargesChords.some((chord) => matchesChord(e, chord));

      // PUR-007: with the charges section open it owns every key that moves a caret or a row, so
      // the bill behind it answers only the chords the spec keeps alive over it — hold, recall,
      // post — plus Alt+F itself, which closes it again.
      if (isChargesModalOpen && !(isToggleCharges || e.key === "F8" || e.key === "F9" || e.key === "F12")) {
        return;
      }

      // ? : Keyboard shortcuts cheatsheet modal
      if (e.key === "?" && !isCmdOrCtrl) {
        const activeTag = (document.activeElement?.tagName || "").toLowerCase();
        if (activeTag !== "input" && activeTag !== "textarea") {
          e.preventDefault();
          setIsShortcutsModalOpen(true);
          return;
        }
      }

      // F1 or / : Jump focus to entry row product cell
      if (e.key === "F1" || (e.key === "/" && (document.activeElement?.tagName || "").toLowerCase() !== "input")) {
        e.preventDefault();
        entryProductInputRef.current?.focus();
        entryProductInputRef.current?.select();
        setFocusContext("entry_row");
        return;
      }

      // --- Grid Line & Cell Traversal Mode ---
      if (focusContext === "grid" && !isEditingCell) {
        // ArrowUp: move to previous line
        if (e.key === "ArrowUp") {
          e.preventDefault();
          if (selectedRowIndex !== null && selectedRowIndex > 0) {
            setSelectedRowIndex(selectedRowIndex - 1);
          }
          return;
        }

        // ArrowDown: move to next line, or return to entry row from last line
        if (e.key === "ArrowDown") {
          e.preventDefault();
          if (selectedRowIndex !== null) {
            if (selectedRowIndex >= lines.length - 1) {
              // Return to entry row at bottom!
              setSelectedRowIndex(null);
              setFocusContext("entry_row");
              setTimeout(() => {
                entryProductInputRef.current?.focus();
                entryProductInputRef.current?.select();
              }, 20);
            } else {
              setSelectedRowIndex(selectedRowIndex + 1);
            }
          }
          return;
        }

        // ArrowLeft: move to previous cell in row
        if (e.key === "ArrowLeft") {
          e.preventDefault();
          const navCols = getNavigableCols();
          const curIdx = navCols.indexOf(selectedCellCol);
          if (curIdx > 0) {
            setSelectedCellCol(navCols[curIdx - 1]);
          }
          return;
        }

        // ArrowRight: move to next cell in row
        if (e.key === "ArrowRight") {
          e.preventDefault();
          const navCols = getNavigableCols();
          const curIdx = navCols.indexOf(selectedCellCol);
          if (curIdx >= 0 && curIdx < navCols.length - 1) {
            setSelectedCellCol(navCols[curIdx + 1]);
          }
          return;
        }

        // Enter: start inline editing for selected cell
        if (e.key === "Enter") {
          e.preventDefault();
          if (selectedRowIndex !== null && lines[selectedRowIndex]) {
            startCellEdit(selectedRowIndex, selectedCellCol);
          }
          return;
        }

        // Delete or Backspace: remove line with undo buffer
        if (e.key === "Delete" || (e.key === "Backspace" && (document.activeElement?.tagName || "").toLowerCase() !== "input")) {
          e.preventDefault();
          if (selectedRowIndex !== null) {
            const idxToRemove = selectedRowIndex;
            removeCommittedLine(idxToRemove);
            if (lines.length <= 1) {
              setSelectedRowIndex(null);
              setFocusContext("entry_row");
              setTimeout(() => entryProductInputRef.current?.focus(), 20);
            } else {
              setSelectedRowIndex(Math.min(idxToRemove, lines.length - 2));
            }
          }
          return;
        }

        // Esc: exit grid line selection and return to entry row
        if (e.key === "Escape") {
          e.preventDefault();
          setSelectedRowIndex(null);
          setFocusContext("entry_row");
          setTimeout(() => entryProductInputRef.current?.focus(), 20);
          return;
        }
      }

      // Alt+S : Focus Supplier (Ctrl+Alt+S stays reserved for Switch Store)
      if (e.altKey && !isCmdOrCtrl && key === "s") {
        e.preventDefault();
        supplierInputRef.current?.focus();
        setFocusContext("header");
        return;
      }

      // Alt+B : Focus Supplier Bill Number
      if (e.altKey && key === "b") {
        e.preventDefault();
        billNoInputRef.current?.focus();
        billNoInputRef.current?.select();
        setFocusContext("header");
        return;
      }

      // Alt+D : Focus Bill Date
      if (e.altKey && key === "d") {
        e.preventDefault();
        billDateInputRef.current?.focus();
        setFocusContext("header");
        return;
      }

      // Alt+T : Focus Purchase Type (Cash/Credit)
      if (e.altKey && key === "t") {
        e.preventDefault();
        purchaseTypeSelectRef.current?.focus();
        setFocusContext("header");
        return;
      }

      // Alt+F : the charges section (PUR-007). The chord comes from the central key map, so the
      // screen, the cheatsheet and the published key map can never disagree about what opens it.
      if (isToggleCharges) {
        e.preventDefault();
        toggleChargesSection();
        return;
      }

      // Alt+I : Focus Supplier Invoice Total
      if (e.altKey && key === "i") {
        e.preventDefault();
        const invTotalEl = document.getElementById("supplier-invoice-total-input");
        invTotalEl?.focus();
        return;
      }

      // Alt+M : jump to the reason for a total that differs from the seller's invoice (IST-010)
      if (e.altKey && !isCmdOrCtrl && key === "m" && mismatchReasonRef.current) {
        e.preventDefault();
        mismatchReasonRef.current.focus();
        return;
      }

      // Alt+R : Open Round-off Modal
      if (e.altKey && key === "r") {
        e.preventDefault();
        setIsRoundOffModalOpen(true);
        return;
      }

      // Alt+Y : Toggle discount type (% / amount) on the active line, else the bill
      if (e.altKey && !isCmdOrCtrl && key === "y") {
        e.preventDefault();
        const nextType = (current?: "percent" | "amount") => (current === "amount" ? "percent" : "amount");
        if (selectedRowIndex !== null && lines[selectedRowIndex]) {
          updateCommittedLineField(
            selectedRowIndex,
            "discount_type",
            nextType(lines[selectedRowIndex].discount_type)
          );
        } else if (draftLine) {
          setDraftLine({ ...draftLine, discount_type: nextType(draftLine.discount_type) });
        } else {
          setBillDiscountType((prev) => (prev === "amount" ? "percent" : "amount"));
        }
        return;
      }

      // Alt+F2 / Ctrl+F2 : Overall Bill Discount Modal
      if ((isCmdOrCtrl || e.altKey) && e.key === "F2") {
        e.preventDefault();
        setIsBillDiscountModalOpen(true);
        return;
      }

      // Ctrl+Shift+C : Configure Columns
      if (isCmdOrCtrl && e.shiftKey && key === "c") {
        e.preventDefault();
        setIsColumnsModalOpen(true);
        return;
      }

      // Ctrl+N : Quick Add New Product inline
      if (isCmdOrCtrl && !e.shiftKey && key === "n") {
        e.preventDefault();
        setIsProductQuickAddOpen(true);
        return;
      }

      // Ctrl+Shift+N : Start New Bill
      if (isCmdOrCtrl && e.shiftKey && key === "n") {
        e.preventDefault();
        resetToNewBill();
        return;
      }

      // Ctrl+Z : Undo Line Delete
      if (isCmdOrCtrl && key === "z" && undoDeleteBuffer) {
        e.preventDefault();
        undoLineDelete();
        return;
      }

      // F6 : Find Past Bills
      if (e.key === "F6") {
        e.preventDefault();
        onClose();
        return;
      }

      // F8 : Save as Draft
      if (e.key === "F8") {
        e.preventDefault();
        handleSaveDraft();
        return;
      }

      // F9 : Recall Draft
      if (e.key === "F9") {
        e.preventDefault();
        setIsDraftsModalOpen(true);
        return;
      }

      // F12 : Open Post Validation & Summary
      if (e.key === "F12" && !e.shiftKey) {
        e.preventDefault();
        openPostSummary();
        return;
      }

      // Shift+F12 : Post & Print Labels
      if (e.key === "F12" && e.shiftKey) {
        e.preventDefault();
        openPostSummary(true);
        return;
      }
    };

    window.addEventListener("keydown", handleGlobalKeyDown);
    return () => window.removeEventListener("keydown", handleGlobalKeyDown);
  }, [
    lines,
    draftLine,
    selectedSupplier,
    supplierInvoiceNo,
    undoDeleteBuffer,
    chargeRows,
    chargeHeads,
    placeOfSupply,
    isChargesModalOpen,
    toggleChargesSection,
    manualRoundOff,
    focusContext,
    isEditingCell,
    selectedRowIndex,
    selectedCellCol,
    getNavigableCols,
  ]);

  // The bill's own chords register in the purchase scope. The global shell answers F1/F2/F6/F8/F9
  // in the capture phase, so the bill has to claim them before that walk starts — otherwise the key
  // leaves the screen and takes the unsaved lines with it (KB-02).
  const unconfirmedBill =
    lines.length > 0 ||
    Boolean(draftLine?.product_name) ||
    supplierInvoiceNo.trim().length > 0 ||
    chargeRows.some((row) => Number(row.amount) > 0);

  const focusEntryRow = () => {
    setFocusContext("entry_row");
    entryProductInputRef.current?.focus();
    entryProductInputRef.current?.select();
  };

  const leaveBill = () => {
    if (
      unconfirmedBill &&
      !window.confirm("Close purchase bill entry? Any unsaved line items will be lost.")
    ) {
      return;
    }
    onClose();
  };

  const startFreshBill = () => {
    if (
      unconfirmedBill &&
      !window.confirm("Start a new purchase bill? Any unsaved line items will be lost.")
    ) {
      return;
    }
    resetToNewBill();
  };

  const purchaseShortcutHandlersRef = useRef<Record<string, () => boolean>>({});
  purchaseShortcutHandlersRef.current = {
    // PUR-007: over the charges grid these keys stay claimed but inert, so they cannot fall
    // through to the global shell while the grid owns the screen.
    purchaseFocusEntry: () => {
      if (!isChargesModalOpen) focusEntryRow();
      return true;
    },
    newPurchase: () => {
      if (!isChargesModalOpen) startFreshBill();
      return true;
    },
    findPurchase: () => {
      if (!isChargesModalOpen) leaveBill();
      return true;
    },
    saveDraft: () => {
      handleSaveDraft();
      return true;
    },
    recallDraft: () => {
      setIsDraftsModalOpen(true);
      return true;
    },
    postPurchase: () => {
      openPostSummary(false);
      return true;
    },
    postPurchasePrint: () => {
      openPostSummary(true);
      return true;
    },
    addBatchModal: () => {
      if (draftLine) {
        openBatchModalForTarget("draft", draftLine.batch_no);
      } else if (selectedRowIndex !== null && lines[selectedRowIndex]) {
        openBatchModalForTarget(selectedRowIndex, lines[selectedRowIndex].batch_no);
      }
      return true;
    },
  };

  const openBatchModalForTarget = async (target: "draft" | number, initialBatchNo = "") => {
    const line = target === "draft" ? draftLine : lines[target];
    if (!line) return;
    const prod = await productsStore.getProductById(line.product_id);
    const batches = await productsStore.getBatchesForProduct(line.product_id, true).catch(() => []);
    const existingMatch =
      target !== "draft" && line.batch_no
        ? batches.find((b) => b.batch_no.trim().toLowerCase() === line.batch_no.trim().toLowerCase()) || null
        : null;
    setBatchModalState({
      isOpen: true,
      target,
      product: prod,
      batches,
      editingBatch: existingMatch,
      initialBatchNo: initialBatchNo || line.batch_no || "",
    });
  };

  useEffect(() => {
    const handlers: Partial<Record<ShortcutAction, ShortcutHandler>> = {};
    for (const action of Object.keys(purchaseShortcutHandlersRef.current) as ShortcutAction[]) {
      handlers[action] = () => purchaseShortcutHandlersRef.current[action]?.() ?? false;
    }
    const uninstall = shortcutDispatcher.install();
    const unregister = shortcutDispatcher.register({
      id: "purchase-entry",
      scope: "purchase",
      priority: 65,
      handlers,
    });
    return () => {
      unregister();
      uninstall();
    };
  }, []);

  // Every global navigation chord asks this bill before it leaves the screen.
  useEffect(() => {
    if (!unconfirmedBill) return;
    return registerNavigationGuard(() =>
      window.confirm("Discard the unsaved purchase bill and leave? Any line items will be lost.")
    );
  }, [unconfirmedBill]);

  // Open Post Summary Modal and run verification checks
  const openPostSummary = (autoPrintLabels = false) => {
    if (!selectedSupplier) {
      showNotification("Please select a supplier (Alt+S)", "error");
      supplierInputRef.current?.focus();
      return;
    }

    if (!supplierInvoiceNo.trim()) {
      showNotification("Please enter supplier bill number (Alt+B)", "error");
      billNoInputRef.current?.focus();
      return;
    }

    if (interStoreCheck?.reasonRequired && !mismatchReason.trim()) {
      showNotification(`${interStoreCheck.message}. Enter the reason for the difference (Alt+M) before posting.`, "error");
      mismatchReasonRef.current?.focus();
      return;
    }

    // The entry row is a line being typed, not a line on the bill. Posting around it would drop
    // it silently; posting it without the operator's Enter would put an unconfirmed line on the
    // bill. Either way the posted total stops matching the screen, so ask (PUR-03).
    if (draftLine && draftLine.product_name) {
      showNotification(
        `${draftLine.product_name} is still in the entry row. Press Enter to add the line in the entry row, or Esc to clear it.`,
        "error"
      );
      return;
    }

    const allLinesToPost = lines;

    if (sellRatePromptOpen) return;

    // Manual was asked for: a blank rate would silently bill at the product's old rate.
    if (interStoreSeed && sellRateChoice === "manual") {
      const unrated = allLinesToPost.find((l) => !l.selling_rate);
      if (unrated) {
        showNotification(`Enter the sell rate for ${unrated.product_name}`, "error");
        return;
      }
    }

    if (allLinesToPost.length === 0) {
      showNotification("Cannot post empty purchase bill. Add at least one item [F1].", "error");
      entryProductInputRef.current?.focus();
      return;
    }

    if (batchRequired) {
      const missingBatch = allLinesToPost.find((l) => !l.batch_no?.trim());
      if (missingBatch) {
        showNotification(`Batch number missing for ${missingBatch.product_name}`, "error");
        return;
      }
    }

    const invalidMfgLine = allLinesToPost.find(
      (l) => l.mfg_date && l.expiry_date && l.mfg_date >= l.expiry_date
    );
    if (invalidMfgLine) {
      showNotification(`Manufacturing date must be before expiry for ${invalidMfgLine.product_name}`, "error");
      return;
    }

    // Run verification checks
    const expiredBatches: { product_name: string; batch_no: string; expiry_date: string }[] = [];
    const nearExpiryBatches: { product_name: string; batch_no: string; expiry_date: string }[] = [];
    const negativeMarginItems: { product_name: string; margin: number; purchase_rate: number; selling_rate: number }[] = [];
    const missingHsnGstItems: { product_name: string }[] = [];

    for (const l of allLinesToPost) {
      const exp = parseExpiryInput(l.expiry_date);
      if (exp.isExpired) {
        expiredBatches.push({ product_name: l.product_name, batch_no: l.batch_no, expiry_date: l.expiry_date });
      } else if (exp.isNearExpiry) {
        nearExpiryBatches.push({ product_name: l.product_name, batch_no: l.batch_no, expiry_date: l.expiry_date });
      }

      const margin = calculateLineMargin(
        l.purchase_rate,
        l.selling_rate || 0,
        (l.gst_percent || 0) + (l.cess_percent || 0),
        appSettings.tax_mode !== "exclusive"
      );
      if (margin.isNegative) {
        negativeMarginItems.push({
          product_name: l.product_name,
          margin: margin.marginPercent,
          purchase_rate: l.purchase_rate,
          selling_rate: l.selling_rate || 0,
        });
      }

      if (!l.hsn_code || l.hsn_code.trim().length === 0) {
        missingHsnGstItems.push({ product_name: l.product_name });
      }
    }

    // A row this store's own heads cannot post stops the bill rather than pricing it silently
    // without its charges (rule R12, PUR-014).
    if (pricedCharges.problem) {
      showNotification(pricedCharges.problem, "error");
      return;
    }

    const hasBlockers = expiredBatches.length > 0;
    const diff = supplierInvoiceTotal !== "" ? Number(supplierInvoiceTotal) - computedTotals.grandTotal : 0;

    setPostValidationSummary({
      supplierName: selectedSupplier.name,
      supplierInvoiceNo: supplierInvoiceNo.trim(),
      purchaseDate,
      itemCount: allLinesToPost.length,
      totalUnits: computedTotals.totalUnits,
      netPayable: computedTotals.grandTotal,
      paymentType: purchaseType,
      supplierInvoiceTotal: supplierInvoiceTotal !== "" ? Number(supplierInvoiceTotal) : undefined,
      difference: diff,
      duplicateWarning: duplicateWarning || undefined,
      expiredBatches,
      nearExpiryBatches,
      negativeMarginItems,
      missingHsnGstItems,
      zeroRateItems: allLinesToPost
        .filter((l) => !(Number(l.purchase_rate) > 0) && (l.pack_qty || 0) + (l.loose_qty || 0) > 0)
        .map((l) => ({ product_name: l.product_name, batch_no: l.batch_no })),
      charges: computedTotals.charges.map((charge) => ({
        head_name: charge.head_name,
        amount: charge.amount,
        gst_percent: charge.gst_percent,
        treatment: charge.treatment || "add_to_cost",
        paid_separately: Boolean(charge.paid_separately),
      })),
      chargeTotal: computedTotals.chargeTotal,
      separateChargeTotal: computedTotals.separateChargeTotal,
      hasBlockers,
    });

    setIsPostSummaryModalOpen(true);
  };

  // Perform Final Post Transaction
  const handleConfirmPost = async () => {
    if (!selectedSupplier) return;

    try {
      setIsPosting(true);

      const docInput: PurchaseDocumentInput = {
        purchase_number: entryNumber && entryNumber !== "Loading..." && entryNumber !== "PB-NEW" ? entryNumber.trim() : undefined,
        supplier_id: selectedSupplier.id,
        supplier_name: selectedSupplier.name,
        supplier_gstin: selectedSupplier.gstin,
        supplier_invoice_no: supplierInvoiceNo.trim(),
        purchase_date: purchaseDate,
        due_date: dueDate || undefined,
        place_of_supply: placeOfSupply,
        is_interstate: isInterstate,
        lines,
        round_off: computedTotals.roundOff,
        // PUR-017: the bill posts its charge rows, never the freight scalar they replaced, so the
        // engine prices each rupee exactly once.
        charges: draftsToInputs(chargeRows, placeOfSupply),
        bill_discount_type: billDiscountType,
        bill_discount: billDiscountValue,
        notes: remarks.trim() || undefined,
        po_id: poGrnLink || undefined,
        payment_type: purchaseType,
        ...(interStoreSeed
          ? {
              inter_store_document_id: interStoreSeed.documentId,
              mismatch_reason: mismatchReason.trim() || undefined,
              ...pharmacistFields(pharmacistCredentialRef.current),
            }
          : {}),
      };
      pharmacistCredentialRef.current = null;

      let result;
      if (editingDoc) {
        result = await purchaseService.updatePurchaseBill(editingDoc.id, docInput, "Revised via Purchase Inward Screen");
      } else {
        result = await purchaseService.recordInwardPurchaseBill(docInput);
      }

      if (result.success) {
        setIsPostSummaryModalOpen(false);
        setPostSuccessData({
          id: result.purchaseId,
          number: result.purchaseNumber,
          total: computedTotals.grandTotal,
          supplierName: selectedSupplier.name,
          syncState: result.syncState,
          syncMessage: result.syncMessage,
        });

        // Only a server-accepted bill is reported as posted. A bill still on the queue — or
        // one the server refused — says so at the counter instead of claiming success (PUR-01).
        if (interStoreSeed) void refreshPendingIncomingCount().catch(() => {});
        if (result.syncState === "synced") {
          showNotification(`Purchase bill ${result.purchaseNumber} posted to the server`, "success");
        } else if (result.syncMessage) {
          showNotification(
            `Saved on this till, but the server has not accepted it yet: ${result.syncMessage}`,
            "error"
          );
        } else {
          showNotification("Saved on this till — it will be posted when the server is reachable", "info");
        }
      }
    } catch (err) {
      // IST-019: a scheduled drug waits for the pharmacist; the dialog hands one credential back.
      if (err instanceof PharmacistConfirmationRequiredError) {
        setIsPostSummaryModalOpen(false);
        setPharmacistPrompt(err);
      } else {
        showNotification(err instanceof Error ? err.message : "Failed to post purchase bill", "error");
      }
    } finally {
      setIsPosting(false);
    }
  };

  // Save Draft
  const handleSaveDraft = async () => {
    if (!selectedSupplier && lines.length === 0) {
      showNotification("Nothing to save in draft", "error");
      return;
    }

    try {
      const docInput: PurchaseDocumentInput = {
        supplier_id: selectedSupplier?.id || "",
        supplier_name: selectedSupplier?.name || "Untitled Supplier",
        supplier_invoice_no: supplierInvoiceNo,
        purchase_date: purchaseDate,
        due_date: dueDate,
        place_of_supply: placeOfSupply,
        is_interstate: isInterstate,
        lines,
        round_off: manualRoundOff ?? undefined,
        bill_discount_type: billDiscountType,
        bill_discount: billDiscountValue,
        charges: draftsToInputs(chargeRows, placeOfSupply),
        notes: remarks,
        po_id: poGrnLink || undefined,
        payment_type: purchaseType,
      };

      await purchaseDraftService.saveDraft({ document: docInput });
      showNotification("Draft held successfully! Press F9 to recall.");
    } catch (err) {
      showNotification(err instanceof Error ? err.message : "Failed to save draft", "error");
    }
  };

  // Load Draft
  const handleRecallDraft = (draft: PurchaseDraftItem) => {
    if (draft.payload) {
      if (draft.payload.supplier_invoice_no) setSupplierInvoiceNo(draft.payload.supplier_invoice_no);
      if (draft.payload.purchase_date) setPurchaseDate(draft.payload.purchase_date);
      if (draft.payload.due_date) setDueDate(draft.payload.due_date);
      setPurchaseType(draft.payload.payment_type === "cash" ? "cash" : "credit");
      setPoGrnLink(draft.payload.po_id || "");
      if (draft.payload.lines && draft.payload.lines.length > 0) {
        setLines(draft.payload.lines);
      }
      // A held bill keeps the rows it was keyed with, so recalling it cannot drop a charge.
      setChargeRows((draft.payload.charges || []).map(chargeRowToDraft));
      setManualRoundOff(draft.payload.round_off ?? null);
      if (draft.payload.bill_discount_type) setBillDiscountType(draft.payload.bill_discount_type);
      setBillDiscountValue(draft.payload.bill_discount || 0);
      if (draft.payload.notes) setRemarks(draft.payload.notes);
      showNotification(`Recalled draft for ${draft.payload.supplier_name}`);
    }
    setIsDraftsModalOpen(false);
  };

  // Reset to New Bill
  const resetToNewBill = () => {
    setEditingDoc(null);
    setSelectedSupplier(null);
    setPoGrnLink("");
    setPurchaseType("credit");
    setSupplierInvoiceNo("");
    setLines([]);
    setDraftLine(null);
    setEntryDraftProduct(null);
    setSearchQuery("");
    setSearchResults([]);
    setSupplierInvoiceTotal("");
    setChargeRows([]);
    setManualRoundOff(null);
    setBillDiscountType("amount");
    setBillDiscountValue(0);
    setPostSuccessData(null);
    purchaseService.previewNextPurchaseNumber().then((n) => setEntryNumber(n));
    setTimeout(() => {
      supplierInputRef.current?.focus();
    }, 40);
  };

  const visibleColumns = purchaseColumns
    .filter((c) => c.visible !== false)
    .filter((c) => (c.id === "pts" ? appSettings.enable_pts : c.id === "ptss" ? appSettings.enable_ptss : true))
    .sort((a, b) => (a.order || 0) - (b.order || 0));

  return (
    <div className="fixed inset-0 z-40 flex flex-col bg-canvas text-ink font-sans select-none overflow-hidden duration-100">
      {/* Toast Notification */}
      {notification && (
        <div
          className={`fixed bottom-32 right-4 z-[9999] flex items-center gap-2 rounded p-3 text-xs font-semibold shadow-dialog border ${
            notification.type === "success"
              ? "bg-surface text-ok border-ok-line"
              : notification.type === "error"
              ? "bg-danger-bg text-danger border-danger-line"
              : "bg-surface text-accent border-line"
          }`}
        >
          {notification.type === "success" ? <CheckCircle className="h-4 w-4" /> : <AlertCircle className="h-4 w-4" />}
          <span>{notification.message}</span>
        </div>
      )}

      {/* Editing Mode Banner */}
      {editingDoc && (
        <div className="flex flex-wrap items-center justify-between gap-3 bg-warn-bg border-b border-warn-line px-4 py-2 text-xs text-warn">
          <div className="flex items-center gap-2">
            <span className="flex h-2.5 w-2.5 rounded-full bg-warn" />
            <span className="font-semibold">Editing Inward Bill: {editingDoc.purchase_number}</span>
            <span className="opacity-80">
              (Original Total: {formatINR(editingDoc.grand_total)} • Billed on {editingDoc.purchase_date})
            </span>
          </div>
          <div className="flex items-center gap-3">
            <span className="text-xs text-warn font-medium hidden sm:inline">
              Changes will atomically reverse previous stock &amp; ledger effects upon Save (F12)
            </span>
            <button
              onClick={() => {
                setEditingDoc(null);
                resetToNewBill();
              }}
              className="rounded bg-warn-bg px-2.5 py-0.5 text-xs font-semibold text-warn hover:opacity-90 cursor-pointer"
            >
              Cancel Editing
            </button>
          </div>
        </div>
      )}

      {/* Top Header Strip: Supplier & Bill Meta (POS layout language) */}
      <div className="m-2 mb-0 flex shrink-0 flex-wrap items-end gap-x-2 gap-y-1.5 rounded border border-line bg-surface p-2">
        <div className="contents">
          {/* Entry Number */}
          <div className="shrink-0 w-32">
            <span className="text-xs text-ink-3 block whitespace-nowrap">
              Inward Entry No
            </span>
            <input
              type="text"
              aria-label="Inward Entry No"
              title="The server assigns this number when the bill saves"
              value={entryNumber === "PB-NEW" ? "Assigned on save" : entryNumber}
              readOnly
              className="w-full font-mono font-semibold text-xs rounded border border-line bg-surface px-2.5 h-8 text-accent focus:border-accent focus:outline-none"
            />
          </div>

          <div className="h-6 w-px bg-line hidden sm:block" />

          {/* Supplier Combobox with type-ahead & quick add */}
          <div className="w-64 sm:w-72 [&_input]:h-8">
            <span className="text-xs text-ink-3 block whitespace-nowrap">
              Supplier * (Alt+S)
            </span>
            <SupplierCombobox
              value={selectedSupplier?.name || ""}
              selectedSupplier={selectedSupplier}
              inputRef={supplierInputRef}
              onChange={handleSupplierSelection}
              onEnterAdvance={() => {
                billNoInputRef.current?.focus();
                billNoInputRef.current?.select();
              }}
            />
          </div>

          {/* Supplier Physical Invoice Number */}
          <div className="w-36">
            <span className="text-xs text-ink-3 block whitespace-nowrap">
              Vendor Bill No * (Alt+B)
            </span>
            <input
              ref={billNoInputRef}
              type="text"
              value={supplierInvoiceNo}
              onChange={(e) => setSupplierInvoiceNo(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  e.preventDefault();
                  billDateInputRef.current?.focus();
                }
              }}
              placeholder="INV-001"
              className="w-full font-mono font-semibold text-xs rounded border border-line bg-surface h-8 px-2.5 text-ink placeholder-ink-2 focus:border-accent focus:outline-none"
            />
          </div>

          {/* Bill Date */}
          <div className="w-28">
            <span className="text-xs text-ink-3 block whitespace-nowrap">
              Bill Date (Alt+D)
            </span>
            <input
              ref={billDateInputRef}
              type="date"
              value={purchaseDate}
              onChange={(e) => setPurchaseDate(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  e.preventDefault();
                  purchaseTypeSelectRef.current?.focus();
                }
              }}
              className="w-full font-mono text-xs rounded border border-line bg-surface h-8 px-2 text-ink focus:border-accent focus:outline-none"
            />
          </div>

          {/* IST-010: the converted bill against the seller's invoice */}
          {interStoreSeed && interStoreCheck && (
            <div
              role="status"
              aria-live="polite"
              className={`min-w-[15rem] flex-1 rounded border px-2 py-1 text-xs ${
                interStoreCheck.matches
                  ? "border-ok-line bg-ok-bg text-ok"
                  : "border-warn-line bg-warn-bg text-warn"
              }`}
            >
              <div className="font-semibold">
                From invoice {interStoreSeed.invoiceNumber} · {interStoreCheck.matches ? "✓ " : ""}
                {interStoreCheck.message}
              </div>
              <button
                type="button"
                onClick={() => setSellRatePromptOpen(true)}
                className="underline underline-offset-2"
              >
                Sell rate: {sellRateChoice === "mrp" ? "MRP" : sellRateChoice === "manual" ? "manual" : "my sell rate"} (change)
              </button>
              {!interStoreCheck.matches && (
                <input
                  ref={mismatchReasonRef}
                  value={mismatchReason}
                  onChange={(e) => setMismatchReason(e.target.value)}
                  placeholder={interStoreCheck.reasonRequired ? "Reason for the difference (Alt+M) — required to post" : "Reason for the difference (optional)"}
                  aria-label="Reason for the difference from the sales invoice"
                  className="mt-1 w-full rounded border border-warn-line bg-surface px-1.5 py-0.5 text-xs text-ink focus:outline-none"
                />
              )}
            </div>
          )}

          {/* Purchase Type (Cash/Credit) */}
          <div className="w-28">
            <span className="text-xs text-ink-3 block whitespace-nowrap">
              Type (Alt+T)
            </span>
            <select
              ref={purchaseTypeSelectRef}
              value={purchaseType}
              onChange={(e) => setPurchaseType(e.target.value as "cash" | "credit")}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  e.preventDefault();
                  entryProductInputRef.current?.focus();
                  setFocusContext("entry_row");
                }
              }}
              className="w-full text-xs font-semibold rounded border border-line bg-surface h-8 px-2 text-ink focus:border-accent focus:outline-none"
            >
              <option value="credit">Credit</option>
              <option value="cash">Cash</option>
            </select>
          </div>

          {/* Place of Supply / GST Badge */}
          <div className="hidden lg:block">
            <span className="text-xs text-ink-3 block whitespace-nowrap">
              GST Tax Mode
            </span>
            <span
              className={`inline-flex items-center gap-1 h-8 px-2 rounded text-xs font-semibold border ${
                isInterstate
                  ? "bg-warn-bg text-warn border-warn-line"
                  : "bg-accent-soft text-accent border-accent-soft"
              }`}
            >
              {isInterstate ? "IGST (Inter-state)" : "CGST + SGST (Intra-state)"}
            </span>
          </div>

          {/* Remarks */}
          <div className="w-32 hidden xl:block">
            <span className="text-xs text-ink-3 block whitespace-nowrap">
              Remarks
            </span>
            <input
              type="text"
              value={remarks}
              onChange={(e) => setRemarks(e.target.value)}
              placeholder="Inward Notes"
              className="w-full text-xs rounded border border-line bg-surface h-8 px-2 text-ink placeholder-ink-2 focus:border-accent focus:outline-none"
            />
          </div>
        </div>

        {/* Bill actions — same order, keys and look as POS. */}
        <div className="ml-auto flex shrink-0 items-center gap-1.5">
          <Button size="sm" icon={PauseCircle} onClick={handleSaveDraft} shortcut="F8" title="Save as Inward Draft (F8)" aria-label="Hold (F8)">
            Hold
          </Button>
          <Button size="sm" icon={PlayCircle} onClick={() => setIsDraftsModalOpen(true)} shortcut="F9" title="Recall Saved Drafts (F9)" aria-label="Recall (F9)">
            Recall
          </Button>
          <Button
            size="sm"
            icon={FileText}
            onClick={onClose}
            shortcut="F6"
            title="Find Past Inward Bills / Purchase Register (F6)"
            className="hidden lg:inline-flex"
          >
            Find bill
          </Button>
          <MenuButton
            label="More"
            align="right"
            items={[
              { id: "find-bill", label: "Find past inward bill", icon: FileText, shortcut: "F6", onSelect: onClose },
              { id: "columns", label: "Columns and layout", icon: Sliders, shortcut: "Ctrl+Shift+C", onSelect: () => setIsColumnsModalOpen(true) },
            ]}
          />
          <button
            type="button"
            onClick={onClose}
            aria-label="Close (Esc)"
            className="ui-focus flex h-7 w-7 items-center justify-center rounded text-ink-2 hover:bg-surface-hover hover:text-ink"
            title="Close (Esc)"
          >
            <X aria-hidden="true" className="h-4 w-4" />
          </button>
        </div>
      </div>

      {/* Main Grid Workspace */}
      <div className="m-2 flex min-h-0 flex-1 flex-col overflow-hidden rounded border border-line bg-surface">
        <div className="min-h-0 flex-1 overflow-auto">
          <table role="grid" aria-label="Purchase Inward Items" className="pos-sheet w-full border-separate border-spacing-0 text-left text-sm tabular">
            <thead className="sticky top-0 z-10 bg-surface-subtle text-ink-2 shadow-[inset_0_-1px_0_var(--line)]">
              <tr>
                {visibleColumns.map((col) => {
                  let alignClass = "text-left";
                  if (["idx", "qty", "free_qty", "discount", "gst", "actions", "margin", "hsn", "scheme"].includes(col.id)) {
                    alignClass = "text-center";
                  } else if (["mrp", "ptr", "pts", "ptss", "purchase_rate", "selling_rate", "taxable_value", "tax", "total", "discount_amount"].includes(col.id)) {
                    alignClass = "text-right";
                  }
                  return (
                    <th
                      key={col.id}
                      style={col.width ? { width: `${col.width}px` } : undefined}
                      scope="col"
                      className={`h-8 px-2 whitespace-nowrap ${col.id === "actions" ? "sticky right-0 bg-surface-subtle" : ""} ${alignClass} text-xs font-medium text-ink-2`}
                    >
                      {col.id === "gst" && isInterstate ? "IGST %" : col.label}
                    </th>
                  );
                })}
              </tr>
            </thead>
            <tbody className="divide-y divide-line-soft">
              {lines.length === 0 && !draftLine ? (
                <tr>
                  <td colSpan={visibleColumns.length} className="text-xs text-ink-3">
                    <span className="sticky left-2">
                      <span className="font-semibold text-ink-2">Inward bill items list is empty</span> · Scan product barcode or type product name in the row below [F1]
                    </span>
                  </td>
                </tr>
              ) : (
                lines.map((line, idx) => (
                  <PurchaseGridRow
                    key={`${line.product_id}_${idx}`}
                    idx={idx}
                    line={line}
                    isSelected={selectedRowIndex === idx && (focusContext === "grid" || focusContext === "cell_edit")}
                    selectedCellCol={selectedCellCol}
                    isEditingCell={isEditingCell && selectedRowIndex === idx}
                    visibleCols={visibleColumns}
                    isInterstate={isInterstate}
                    batchRequired={batchRequired}
                    lastPurchaseDetails={lastPurchaseMap[line.product_id]}
                    onSelectRow={() => {
                      setSelectedRowIndex(idx);
                      setFocusContext("grid");
                    }}
                    onCellClick={(colId) => {
                      setSelectedRowIndex(idx);
                      setSelectedCellCol(colId);
                      setFocusContext("grid");
                    }}
                    onCellDoubleClick={(colId) => {
                      startCellEdit(idx, colId);
                    }}
                    onCellEditSave={saveCellEdit}
                    walkedIntoCell={walkedIntoCell}
                    onCellEditCancel={cancelCellEdit}
                    onFieldChange={(field, val) => updateCommittedLineField(idx, field, val)}
                    onRemoveLine={() => removeCommittedLine(idx)}
                    onEditConversion={() => {
                      setSelectedLineForConversion(line);
                      setIsConversionModalOpen(true);
                    }}
                    onOpenBatchModal={(batchNo) => openBatchModalForTarget(idx, batchNo)}
                  />
                ))
              )}
            </tbody>

            {/* Permanent '+' Inline Entry Row at Bottom (Identical to POS design) */}
            <tfoot className="sticky bottom-0 z-10 bg-surface shadow-[inset_0_2px_0_var(--accent)]">
              <PurchaseGridRow
                idx={lines.length}
                line={draftLine}
                isDraft={true}
                isSelected={selectedRowIndex === null && focusContext === "entry_row"}
                visibleCols={visibleColumns}
                isInterstate={isInterstate}
                batchRequired={batchRequired}
                lastPurchaseDetails={draftLine ? lastPurchaseMap[draftLine.product_id] : null}
                searchQuery={searchQuery}
                onSearchChange={(val) => {
                  setSearchQuery(val);
                  setIsProductDropdownDismissed(false);
                  updateDropdownPosition();
                  if (val.trim()) {
                    const { query } = parseQuantityPrefix(val);
                    productsStore.searchProducts(query).then((res) => {
                      setSearchResults(res);
                      setSelectedSearchIndex(0);
                      updateDropdownPosition();
                    });
                  } else {
                    setSearchResults([]);
                  }
                }}
                onSearchFocus={() => {
                  setFocusContext("entry_row");
                  setSelectedRowIndex(null);
                  setIsProductDropdownDismissed(false);
                  updateDropdownPosition();
                }}
                onSearchBlur={(e) => {
                  const related = e.relatedTarget as Node | null;
                  if (dropdownRef.current && related && dropdownRef.current.contains(related)) {
                    return;
                  }
                  setTimeout(() => {
                    setSearchResults([]);
                    setIsProductDropdownDismissed(true);
                  }, 180);
                }}
                onSearchKeyDown={handleProductSearchKeyDown}
                searchInputRef={entryProductInputRef}
                isDropdownOpen={!isProductDropdownDismissed && (searchResults.length > 0 || showProductQuickAddOption)}
                onFieldChange={(field, val) => {
                  // Functional update: one batch pick writes batch_no + expiry + mfg + MRP +
                  // both rates in a single event, so each field must build on the previous one.
                  setDraftLine((prev) => (prev ? setSellingAwareField(prev, field, val) : prev));
                }}
                onCommitDraft={commitEntryRow}
                onClearDraft={clearDraftLine}
                onEditConversion={() => {
                  if (draftLine) {
                    setSelectedLineForConversion(draftLine);
                    setIsConversionModalOpen(true);
                  }
                }}
                onOpenBatchModal={(batchNo) => openBatchModalForTarget("draft", batchNo)}
              />
            </tfoot>
          </table>
        </div>

        {/* Additional Charges / Ledgers — expense ledgers only, never stock lines. The same rows
            Alt+F edits, priced by the same engine, so the bill totals below always include them. */}
        <div
          className="border-t border-line bg-surface-subtle"
          data-inline-charges="true"
          onMouseDown={() => setFocusContext("entry_row")}
        >
          <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-1.5">
            <div className="flex flex-wrap items-center gap-3">
              <span className="text-xs font-semibold text-ink-2">
                Additional Charges / Ledgers
              </span>
              <span className="text-xs font-mono text-ink-2">
                Alt+F opens the keyboard grid
              </span>
              {computedTotals.chargeCount > 0 && (
                <span className="rounded border border-line bg-surface px-1.5 py-0.5 text-xs font-mono text-ink">
                  {computedTotals.chargeCount} ledger{computedTotals.chargeCount === 1 ? "" : "s"} · ₹{" "}
                  {computedTotals.chargeTotal.toFixed(2)}
                </span>
              )}
            </div>
            <button
              type="button"
              tabIndex={-1}
              onClick={addInlineChargeRow}
              className="inline-flex items-center gap-1 rounded border border-line bg-surface px-2 py-0.5 text-xs font-semibold text-ink hover:bg-surface-hover"
            >
              <Plus className="h-3 w-3" /> Add ledger
            </button>
          </div>

          {chargeRows.length > 0 && (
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
                  {chargeRows.map((row, index) => {
                    const figure = chargeFiguresByLedger.get(row.external_id);
                    const known = expenseLedgers.some((h) => h.code === row.head_code);
                    const percent =
                      chargePercentBase > 0 && row.amount !== null
                        ? Math.round(((Number(row.amount) || 0) / chargePercentBase) * 10000) / 100
                        : "";

                    return (
                      <tr key={row.external_id} className="text-ink">
                        <td className="px-4 py-1">
                          <select
                            aria-label={`Charge ledger row ${index + 1}`}
                            tabIndex={-1}
                            value={row.head_code}
                            onChange={(e) => chooseInlineLedger(index, e.target.value)}
                            className="w-full max-w-[220px] rounded border border-line bg-surface px-1.5 py-0.5 text-xs text-ink focus:border-accent focus:outline-none"
                          >
                            {!known && <option value={row.head_code}>{row.head_code || "— pick a ledger —"}</option>}
                            {expenseLedgers.map((head) => (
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
                              patchChargeRow(index, {
                                amount: next === null || !Number.isFinite(next) ? null : Math.round(next * 100) / 100,
                                touched: Array.from(new Set([...row.touched, "amount" as const])),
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
                            disabled={chargePercentBase <= 0}
                            onChange={(e) => {
                              const p = Number(e.target.value);
                              if (e.target.value === "" || !Number.isFinite(p)) {
                                patchChargeRow(index, { amount: null });
                                return;
                              }
                              patchChargeRow(index, {
                                amount: Math.round(chargePercentBase * p) / 100,
                                touched: Array.from(new Set([...row.touched, "amount" as const])),
                              });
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
                            isInterstate ? (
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
                            onClick={() => setChargeRows((rows) => rows.filter((_, i) => i !== index))}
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

        {/* Product Autocomplete Dropdown in React Portal */}
        {!isProductDropdownDismissed &&
          (searchResults.length > 0 || showProductQuickAddOption) &&
          dropdownPosition &&
          createPortal(
            <div
              ref={dropdownRef}
              style={{
                position: "fixed",
                top: `${dropdownPosition.top}px`,
                left: `${dropdownPosition.left}px`,
                width: `${dropdownPosition.width}px`,
                zIndex: 9999,
              }}
              className="max-h-72 overflow-y-auto rounded border border-line bg-surface shadow-dropdown divide-y divide-line-soft text-xs duration-75"
            >
              {searchResults.map((prod, index) => {
                const isSelected = index === selectedSearchIndex;
                const cached = lastPurchaseMap[prod.id];
                return (
                  <div
                    key={prod.id}
                    onMouseEnter={() => setSelectedSearchIndex(index)}
                    onClick={() => selectProductForEntry(prod)}
                    className={`flex cursor-pointer items-center justify-between px-4 py-2.5 transition-colors ${
                      isSelected
                        ? "bg-accent-soft text-ink border-l-4 border-l-accent pl-3"
                        : "hover:bg-surface-hover text-ink"
                    }`}
                  >
                    <div>
                      <div className="flex items-center gap-2 flex-wrap">
                        <p className={`font-semibold ${isSelected ? "text-accent font-semibold" : "text-ink"}`}>
                          {prod.name}
                        </p>
                        {prod.generic_name && (
                          <span className="rounded bg-surface-subtle px-1.5 py-0.5 text-xs text-ink-2 font-normal border border-line">
                            {prod.generic_name}
                          </span>
                        )}
                        {(prod.units_per_pack || 1) > 1 && (
                          <span className="rounded bg-accent-soft px-1.5 py-0.5 text-xs text-accent font-medium">
                            Pack of {prod.units_per_pack} {prod.sub_unit_name || "pcs"}
                          </span>
                        )}
                      </div>
                      <p className="text-xs text-ink-2 mt-0.5 font-mono">
                        Barcode: <span>{prod.barcode || "—"}</span> | HSN: {prod.hsn_sac_code || "—"} | GST: {prod.gst_percent}%
                      </p>
                    </div>

                    <div className="text-right shrink-0 ml-4 font-mono">
                      <p className="font-semibold text-ink text-sm tabular-nums">
                        PTR: {formatINR((prod.ptr || prod.sel_rate * 0.7))}
                      </p>
                      <p className="text-xs text-ink-2">
                        MRP: {formatINR((prod.mrp || 0))}
                      </p>
                      <p className="text-xs text-ink-2">
                        Current Stock: {formatStock(prod.current_stock, prod.units_per_pack)}
                      </p>
                    </div>
                  </div>
                );
              })}

              {showProductQuickAddOption && (
                <div
                  data-index={searchResults.length}
                  role="option"
                  aria-selected={selectedSearchIndex === searchResults.length}
                  onMouseEnter={() => setSelectedSearchIndex(searchResults.length)}
                  onClick={() => setIsProductQuickAddOpen(true)}
                  className={`flex cursor-pointer items-center gap-2 px-4 py-2.5 text-xs font-semibold text-accent border-t border-line ${
                    selectedSearchIndex === searchResults.length
                      ? "bg-accent-soft"
                      : "hover:bg-surface-hover"
                  }`}
                >
                  <Plus className="h-4 w-4" />
                  <span className="truncate">Add new product &quot;{searchQuery.trim()}&quot;</span>
                  <span className="ml-auto font-mono text-xs font-normal text-ink-2">
                    Enter
                  </span>
                </div>
              )}
            </div>,
            document.body
          )}

        {/* Totals and posting — the same bar as POS. Net payable is the largest figure. */}
        <div className="flex shrink-0 flex-wrap items-end justify-between gap-x-6 gap-y-2 border-t border-line bg-surface-subtle px-4 py-2">
          <dl className="flex flex-wrap items-end gap-x-5 gap-y-1 text-sm">
            <div className="flex flex-col">
              <dt className="text-xs text-ink-3">Items</dt>
              <dd className="font-medium tabular text-ink">
                {computedTotals.itemCount} <span className="text-xs text-ink-3">({computedTotals.totalUnits} units)</span>
              </dd>
            </div>
            <div className="flex flex-col">
              <dt className="text-xs text-ink-3">Subtotal</dt>
              <dd className="font-medium tabular text-ink">{formatINR(computedTotals.subtotal)}</dd>
            </div>
            {computedTotals.discountTotal > 0 && (
              <div className="flex flex-col">
                <dt className="text-xs text-ink-3">Line discount</dt>
                <dd className="font-medium tabular text-ink">-{formatINR(computedTotals.discountTotal)}</dd>
              </div>
            )}
            <div className="flex flex-col">
              <dt className="text-xs text-ink-3">Bill discount</dt>
              <dd>
                <button
                  type="button"
                  tabIndex={-1}
                  onClick={() => setIsBillDiscountModalOpen(true)}
                  className="-mx-1 inline-flex items-center gap-1.5 rounded px-1 font-medium tabular text-ink hover:bg-surface-hover"
                  title={`${computedTotals.billDiscountAmount > 0 ? "Edit" : "Add"} Overall Bill Discount (Alt+F2 / Ctrl+F2)`}
                >
                  {computedTotals.billDiscountAmount > 0 ? (
                    <span>Bill Disc: -{formatINR(computedTotals.billDiscountAmount)}</span>
                  ) : (
                    <span className="text-ink-2">+ Bill Disc</span>
                  )}
                  <Kbd keys="Alt+F2" />
                </button>
              </dd>
            </div>
            <div className="flex flex-col">
              <dt className="text-xs text-ink-3">{isInterstate ? "IGST" : "GST"}</dt>
              <dd className="font-medium tabular text-ink">{formatINR(computedTotals.taxTotal)}</dd>
            </div>
            <div className="flex flex-col" data-charge-total="true" title="Alt+F — key the bill's extra cost lines">
              <dt className="flex items-center gap-1 text-xs text-ink-3">
                Charges <Kbd keys="Alt+F" />
              </dt>
              <dd className="font-medium tabular text-ink">
                {formatINR(computedTotals.chargeTotal)}
                {computedTotals.separateChargeTotal > 0.004 && (
                  <span className="ml-1 text-xs text-ink-3">+{formatINR(computedTotals.separateChargeTotal)} out</span>
                )}
              </dd>
            </div>
            <div className="flex flex-col">
              <dt className="text-xs text-ink-3">
                Round-off{manualRoundOff !== null && <span className="ml-1 text-accent">(edited)</span>}
              </dt>
              <dd>
                <button
                  type="button"
                  tabIndex={-1}
                  onClick={() => setIsRoundOffModalOpen(true)}
                  className="-mx-1 inline-flex items-center gap-1.5 rounded px-1 font-medium tabular text-ink hover:bg-surface-hover"
                  title="Adjust Round-Off / Net Payable (Alt+R)"
                >
                  <span>
                    {computedTotals.roundOff >= 0 ? "+" : "-"}
                    {formatINR(Math.abs(computedTotals.roundOff))}
                  </span>
                  <Kbd keys="Alt+R" />
                </button>
              </dd>
            </div>
          </dl>

          <div className="flex items-end gap-5">
            {/* Supplier's printed bill total, checked against ours: match / over / short. */}
            <div className="text-right">
              <label htmlFor="supplier-invoice-total-input" className="flex items-center justify-end gap-1 text-xs text-ink-3">
                Supplier bill total <Kbd keys="Alt+I" />
              </label>
              <div className="mt-0.5 flex items-center justify-end gap-2">
                {invoiceDiff && (
                  <span
                    className={`inline-flex items-center gap-1 rounded border px-1.5 text-xs font-medium tabular ${
                      invoiceDiff.isMatch
                        ? "border-ok-line bg-ok-bg text-ok"
                        : invoiceDiff.isOver
                        ? "border-warn-line bg-warn-bg text-warn"
                        : "border-danger-line bg-danger-bg text-danger"
                    }`}
                  >
                    {invoiceDiff.isMatch ? "✓ Match" : invoiceDiff.isOver ? `+${formatINR(invoiceDiff.diff)} Over` : `-${formatINR(Math.abs(invoiceDiff.diff))} Short`}
                  </span>
                )}
                <input
                  id="supplier-invoice-total-input"
                  type="number"
                  step="0.01"
                  value={supplierInvoiceTotal}
                  onChange={(e) => setSupplierInvoiceTotal(e.target.value === "" ? "" : parseFloat(e.target.value) || 0)}
                  placeholder="Physical Bill Total"
                  className="ui-field h-8 w-32 rounded border border-line bg-surface px-2 text-right text-sm tabular text-ink focus:outline-none"
                />
              </div>
            </div>

            <button
              type="button"
              tabIndex={-1}
              className="group text-right"
              onClick={() => setIsRoundOffModalOpen(true)}
              title="Click to adjust round-off / net payable (Alt+R)"
            >
              <span className="block text-sm text-ink-2 group-hover:text-ink">Net payable</span>
              <span className="block text-display font-semibold leading-none tabular text-ink">{formatINR(computedTotals.grandTotal)}</span>
            </button>

            <Button
              variant="primary"
              size="lg"
              icon={Truck}
              shortcut="F12"
              onClick={() => openPostSummary()}
              disabled={lines.length === 0 && !draftLine}
              aria-label="Post Purchase (F12)"
            >
              Post purchase
            </Button>
          </div>
        </div>

        {/* Bottom Contextual Hint Strip & Shortcuts trigger (?) */}
        <PurchaseShortcutHintBar
          context={focusContext}
          onOpenShortcutsModal={() => setIsShortcutsModalOpen(true)}
          onFocusEntryRow={() => {
            entryProductInputRef.current?.focus();
            setFocusContext("entry_row");
          }}
          onPost={() => openPostSummary()}
          onHold={handleSaveDraft}
          onRecall={() => setIsDraftsModalOpen(true)}
          onNewBill={resetToNewBill}
          onColumnsConfig={() => setIsColumnsModalOpen(true)}
        />
      </div>

      {/* Columns & Presets Configuration Modal */}
      <BillingColumnsModal
        isOpen={isColumnsModalOpen}
        onClose={() => setIsColumnsModalOpen(false)}
        target="purchase"
        onLayoutChange={(cols, headers) => {
          setPurchaseColumns(cols);
          setPurchaseHeaders(headers);
        }}
      />

      {/* Keyboard Shortcuts Reference Modal */}
      <KeyboardShortcutsModal
        isOpen={isShortcutsModalOpen}
        onClose={() => setIsShortcutsModalOpen(false)}
      />

      {/* Quick Add Product Inline Modal (Ctrl+N) */}
      <ProductQuickAddModal
        isOpen={isProductQuickAddOpen}
        onClose={() => {
          setIsProductQuickAddOpen(false);
          setQuickAddInitialBarcode("");
        }}
        initialName={quickAddInitialBarcode ? "" : searchQuery}
        initialBarcode={quickAddInitialBarcode}
        onProductCreated={(newProd) => {
          selectProductForEntry(newProd);
          showNotification(`Created product: ${newProd.name}`, "success");
        }}
      />

      {/* Scan-Not-Found Barcode Modal */}
      <BarcodeNotFoundModal
        isOpen={Boolean(notFoundBarcode)}
        scannedBarcode={notFoundBarcode || ""}
        onClose={() => setNotFoundBarcode(null)}
        onAttachedToProduct={(prod, unitName) => {
          selectProductForEntry(prod);
          if (unitName) {
            setDraftLine((prev) => (prev ? { ...prev, unit_name: unitName } : prev));
          }
          showNotification(`Attached barcode to ${prod.name}`, "success");
        }}
        onCreateNewProduct={(code) => {
          setQuickAddInitialBarcode(code);
          setIsProductQuickAddOpen(true);
        }}
      />

      {/* Shared Batch Form Modal (Alt+N or unknown batch) */}
      <BatchFormModal
        isOpen={batchModalState.isOpen}
        mode="purchase"
        product={batchModalState.product}
        existingBatches={batchModalState.batches}
        editingBatch={batchModalState.editingBatch}
        initialLine={batchModalState.target === "draft" ? draftLine : lines[batchModalState.target]}
        initialBatchNo={batchModalState.initialBatchNo}
        manufacturerName={
          batchModalState.product?.manufacturer_id
            ? manufacturerMap[batchModalState.product.manufacturer_id] || ""
            : ""
        }
        purchaseContext={{
          supplier_name: selectedSupplier?.name,
          supplier_invoice_no: supplierInvoiceNo || undefined,
          purchase_entry_no: entryNumber !== "PB-NEW" ? entryNumber : undefined,
          purchase_date: purchaseDate,
        }}
        onClose={() => {
          setBatchModalState((prev) => ({ ...prev, isOpen: false }));
          setTimeout(() => {
            if (batchModalState.target === "draft") {
              entryProductInputRef.current?.focus();
            }
          }, 20);
        }}
        onUseExistingBatch={(existing) => {
          const applyExisting = (l: PurchaseLineItemInput): PurchaseLineItemInput => ({
            ...l,
            batch_no: existing.batch_no,
            expiry_date: String(existing.expiry_date).slice(0, 10),
            mfg_date: existing.mfg_date ? String(existing.mfg_date).slice(0, 10) : l.mfg_date,
            mrp: existing.mrp ?? l.mrp,
            purchase_rate: existing.purchase_rate ?? l.purchase_rate,
            selling_rate: existing.selling_rate ?? l.selling_rate,
            units_per_pack: Number(existing.units_per_pack) > 1 ? Number(existing.units_per_pack) : l.units_per_pack,
            scheme_rule: existing.scheme_rule ?? l.scheme_rule,
            mrp_includes_tax: existing.mrp_includes_tax ?? l.mrp_includes_tax,
            rack_location: existing.rack_location ?? l.rack_location,
            shelf_location: existing.shelf_location ?? l.shelf_location,
            batch_barcode: existing.barcode ?? l.batch_barcode,
            batch_status: existing.status ?? l.batch_status,
          });
          if (batchModalState.target === "draft") {
            setDraftLine((prev) => (prev ? applyExisting(prev) : prev));
          } else {
            const idx = batchModalState.target;
            setLines((prev) => prev.map((l, i) => (i === idx ? applyExisting(l) : l)));
          }
          setBatchModalState((prev) => ({ ...prev, isOpen: false }));
          if (batchModalState.target === "draft") focusDraftQuantity();
        }}
        onSubmit={(data: BatchFormSubmitData) => {
          const applyData = (l: PurchaseLineItemInput): PurchaseLineItemInput => ({
            ...l,
            batch_no: data.batch_no,
            expiry_date: data.expiry_date,
            mfg_date: data.mfg_date,
            mrp: data.mrp,
            mrp_includes_tax: data.mrp_includes_tax,
            purchase_rate: data.purchase_rate,
            ptr: data.ptr,
            pts: data.pts,
            ptss: data.ptss,
            selling_rate: data.selling_rate,
            pack_qty: data.pack_qty,
            free_qty: data.free_qty,
            unit_name: data.unit_name,
            units_per_pack: data.units_per_pack,
            scheme_rule: data.scheme_rule,
            discount_percent: data.discount_percent,
            gst_percent: data.gst_percent,
            hsn_code: data.hsn_code,
            manufacturer_name: data.manufacturer_name,
            rack_location: data.rack_location,
            shelf_location: data.shelf_location,
            batch_status: data.status,
            batch_barcode: data.barcode,
          });
          if (batchModalState.target === "draft") {
            setDraftLine((prev) => (prev ? applyData(prev) : prev));
            setTimeout(() => entryProductInputRef.current?.focus(), 60);
          } else {
            const idx = batchModalState.target;
            setLines((prev) => prev.map((l, i) => (i === idx ? applyData(l) : l)));
          }
          setBatchModalState((prev) => ({ ...prev, isOpen: false }));
          if (batchModalState.target === "draft") focusDraftQuantity();
        }}
      />

      {/* Hold & Recall Drafts Modal (F9) */}
      <PurchaseDraftsModal
        isOpen={isDraftsModalOpen}
        onClose={() => setIsDraftsModalOpen(false)}
        onSelectDraft={handleRecallDraft}
      />

      {/* Round-Off Modal (Alt+R) */}
      <RoundOffModal
        isOpen={isRoundOffModalOpen}
        onClose={() => setIsRoundOffModalOpen(false)}
        netBeforeRound={computedTotals.grandTotal - computedTotals.roundOff}
        currentRoundOff={computedTotals.roundOff}
        isManual={manualRoundOff !== null}
        onApplyRoundOff={(adj: number | null) => {
          setManualRoundOff(adj);
          setIsRoundOffModalOpen(false);
        }}
      />

      {/* Which sell rate the converted lines start from */}
      <Dialog
        open={sellRatePromptOpen}
        onClose={() => setSellRatePromptOpen(false)}
        title="Which sell rate for these items?"
        description="Applies to every line. You can still change a line afterwards."
        size="sm"
        initialFocusRef={ownSellRateButtonRef}
      >
        <div className="flex flex-col gap-2">
          <Button ref={ownSellRateButtonRef} variant="primary" onClick={() => chooseSellRate("own")}>
            My sell rate
          </Button>
          <Button onClick={() => chooseSellRate("mrp")}>MRP</Button>
          <Button onClick={() => chooseSellRate("manual")}>Enter manually</Button>
        </div>
      </Dialog>

      {/* Bill Discount Modal (Ctrl+F2) */}
      <BillDiscountModal
        isOpen={isBillDiscountModalOpen}
        onClose={() => setIsBillDiscountModalOpen(false)}
        taxableSubtotal={computedTotals.subtotal}
        totalTax={computedTotals.taxTotal}
        currentDiscount={{ type: billDiscountType, value: billDiscountValue }}
        onApplyDiscount={(type: "percent" | "amount", value: number) => {
          setBillDiscountType(type);
          setBillDiscountValue(value);
          setIsBillDiscountModalOpen(false);
        }}
      />

      {/* Packaging & Unit Conversion Modal (F4) */}
      {selectedLineForConversion && (
        <ConversionModal
          isOpen={isConversionModalOpen}
          defaultPersistMaster={false}
          onClose={() => {
            setIsConversionModalOpen(false);
            setSelectedLineForConversion(null);
          }}
          line={
            {
              id: selectedLineForConversion.product_id,
              product: {
                id: selectedLineForConversion.product_id,
                name: selectedLineForConversion.product_name,
                units_per_pack: selectedLineForConversion.units_per_pack || 1,
                unit_name: selectedLineForConversion.unit_name || "STRIP",
                sub_unit_name: selectedLineForConversion.sub_unit_name || "TABLET",
              } as any,
              qty: selectedLineForConversion.pack_qty,
              loose_qty: selectedLineForConversion.loose_qty,
              unit_price: selectedLineForConversion.purchase_rate,
            } as any
          }
          onSave={async (
            lineId: string,
            unitsPerPack: number,
            packName: string,
            looseName: string,
            persistMaster: boolean,
            allowLoose: boolean
          ) => {
            const targetBatchNo = selectedLineForConversion.batch_no;
            const cleanPackName = packName.trim().toUpperCase();
            const cleanLooseName = looseName.trim().toUpperCase();
            if (draftLine && selectedLineForConversion === draftLine) {
              setDraftLine({
                ...draftLine,
                units_per_pack: unitsPerPack,
                unit_name: cleanPackName,
                sub_unit_name: cleanLooseName,
              });
            } else {
              setLines((prev) =>
                prev.map((l) =>
                  l === selectedLineForConversion ||
                  (l.product_id === lineId && l.batch_no === targetBatchNo)
                    ? {
                        ...l,
                        units_per_pack: unitsPerPack,
                        unit_name: cleanPackName,
                        sub_unit_name: cleanLooseName,
                      }
                    : l
                )
              );
            }

            if (persistMaster) {
              try {
                if (packName.trim()) await unitsStore.ensureUnitExists(packName.trim());
                if (looseName.trim()) await unitsStore.ensureUnitExists(looseName.trim());
              } catch (err) {
                console.warn("Could not ensure unit in master:", err);
              }

              try {
                const existingBatches = await productsStore.getBatchesForProduct(lineId, true);
                const matchingBatch = targetBatchNo
                  ? existingBatches.find(
                      (b) => b.batch_no.trim().toLowerCase() === targetBatchNo.trim().toLowerCase()
                    )
                  : undefined;

                if (matchingBatch?.id) {
                  await updateBatch(
                    lineId,
                    matchingBatch.id,
                    { units_per_pack: unitsPerPack },
                    { key: masterWriteKey("batch") }
                  );
                  await productsStore.upsertBatch({
                    ...matchingBatch,
                    units_per_pack: unitsPerPack,
                  });
                }

                const existing = await productsStore.getProductById(lineId);
                if (existing) {
                  const unitPayload: Record<string, unknown> = {
                    unit_name: packName,
                    sub_unit_name: looseName,
                    units_per_pack: unitsPerPack,
                    allow_loose_sale: allowLoose,
                  };
                  await saveProduct(unitPayload, { id: existing.id, key: masterWriteKey("product") });
                  await productsStore.upsertProduct({
                    ...existing,
                    units_per_pack: unitsPerPack,
                    allow_loose_sale: allowLoose,
                    unit_name: packName,
                    sub_unit_name: looseName,
                  });
                }
                showNotification(
                  matchingBatch
                    ? `Updated batch ${matchingBatch.batch_no} pack size: 1 ${packName} = ${unitsPerPack} ${looseName} (Saved to Batch & Product)`
                    : `Updated conversion: 1 ${packName} = ${unitsPerPack} ${looseName} (Saved to Master)`,
                  "success"
                );
              } catch (err) {
                console.warn("Could not save conversion to master:", err);
                showNotification("Failed to save conversion to master DB.", "error");
                throw err;
              }
            } else {
              showNotification(
                `Updated conversion: 1 ${packName} = ${unitsPerPack} ${looseName} (This Bill)`,
                "success"
              );
            }

            setIsConversionModalOpen(false);
            setSelectedLineForConversion(null);
          }}
        />
      )}

      {/* Supplier bill charges grid (Alt+F, PUR-007) */}
      <PurchaseChargesModal
        isOpen={isChargesModalOpen}
        heads={chargeHeads}
        rows={chargeRows}
        placeOfSupply={placeOfSupply}
        totals={computedTotals.engine}
        onApply={applyCharges}
        onClose={() => setIsChargesModalOpen(false)}
      />

      {/* IST-019: a scheduled drug waits for the pharmacist who holds a registration. */}
      <PharmacistConfirmationDialog
        open={pharmacistPrompt !== null}
        refusal={pharmacistPrompt}
        onClose={() => setPharmacistPrompt(null)}
        onConfirmed={(credential) => {
          setPharmacistPrompt(null);
          pharmacistCredentialRef.current = credential;
          void handleConfirmPost();
        }}
      />

      {/* Post Purchase Summary & Verification Modal (F12) */}
      {postValidationSummary && (
        <PurchasePostSummaryModal
          isOpen={isPostSummaryModalOpen}
          onClose={() => setIsPostSummaryModalOpen(false)}
          onConfirmPost={handleConfirmPost}
          checks={postValidationSummary}
          isPosting={isPosting}
        />
      )}

      {/* Post Success Action Choices Modal */}
      {postSuccessData && (
        <PurchasePostSuccessModal
          isOpen={Boolean(postSuccessData)}
          onClose={() => {
            setPostSuccessData(null);
            onSuccess();
          }}
          purchaseNumber={postSuccessData.number}
          purchaseId={postSuccessData.id}
          grandTotal={postSuccessData.total}
          itemCount={lines.length}
          supplierName={postSuccessData.supplierName}
          onPrintLabels={() => setIsBarcodePrintModalOpen(true)}
          onPrintVoucher={() => setIsPrintPreviewModalOpen(true)}
          onPaySupplier={() => setIsSupplierPaymentModalOpen(true)}
          onNewBill={resetToNewBill}
          syncState={postSuccessData.syncState}
          syncMessage={postSuccessData.syncMessage}
        />
      )}

      {/* Barcode & Shelf Label Print Modal */}
      {postSuccessData && isBarcodePrintModalOpen && (
        <BarcodePrintModal
          isOpen={isBarcodePrintModalOpen}
          onClose={() => setIsBarcodePrintModalOpen(false)}
          items={lines.map((l) => ({
            product_id: l.product_id,
            product_name: l.product_name,
            batch_no: l.batch_no,
            expiry_date: l.expiry_date,
            total_units: (l.pack_qty ?? 1) * (l.units_per_pack || 1) + (l.loose_qty || 0),
            units_per_pack: l.units_per_pack,
            mrp: l.mrp,
            selling_rate: l.selling_rate,
          }))}
        />
      )}

      {/* Print Preview Modal for Inward Voucher */}
      {postSuccessData && isPrintPreviewModalOpen && (
        <PrintPreviewModal
          isOpen={isPrintPreviewModalOpen}
          onClose={() => setIsPrintPreviewModalOpen(false)}
          docType="purchase_bill"
          title={`Purchase Inward Voucher - ${postSuccessData.number}`}
          data={{
            purchase_number: postSuccessData.number,
            supplier_name: selectedSupplier?.name || postSuccessData.supplierName,
            supplier_gstin: selectedSupplier?.gstin,
            supplier_invoice_no: supplierInvoiceNo,
            purchase_date: purchaseDate,
            subtotal: computedTotals.subtotal,
            tax_total: computedTotals.taxTotal,
            round_off: computedTotals.roundOff,
            grand_total: postSuccessData.total,
            payment_status: purchaseType === "cash" ? "Cash" : "Credit",
            // CR-C: the voucher names the money the supplier billed besides the goods, because
            // grand_total above already contains it — without these rows the paper does not foot.
            charges: computedTotals.engine.charges,
            items: lines,
          }}
        />
      )}

      {/* Supplier Payment / Split Settlement Modal */}
      {postSuccessData && selectedSupplier && isSupplierPaymentModalOpen && (
        <SupplierPaymentModal
          isOpen={isSupplierPaymentModalOpen}
          onClose={() => setIsSupplierPaymentModalOpen(false)}
          defaultSupplierId={selectedSupplier.id}
          onPaymentRecorded={() => {
            setIsSupplierPaymentModalOpen(false);
            showNotification("Supplier payment recorded!");
          }}
        />
      )}
    </div>
  );
};
