import React, { useState, useEffect, useRef, useCallback } from "react";
import { formatINR } from "../components/ui/format";
import { useNavigate, useParams } from "react-router-dom";
import {
  Database,
  Plus,
  Search,
  Package,
  Users,
  Percent,
  CheckCircle,
  AlertCircle,
  X,
  Edit2,
  Trash2,
  Tag,
  ShieldCheck,
  Building2,
  Layers,
  Upload,
  Download,
  Scale,
  RefreshCw,
  PowerOff,
  Printer,
  Receipt,
  BookOpen,
  Loader2,
  ArrowDownUp,
  TableProperties,
  type LucideIcon,
} from "lucide-react";
import {
  productsStore,
  formatExpiryDisplay,
  isBatchExpired,
  parseExpiryDateParts,
  type ProductItem,
  type ProductBatch,
} from "../lib/masters/productsStore";
import { useRenderWindow } from "../components/ui/useRenderWindow";
import { useBatchPages, useProductPages } from "../lib/masters/useProductPages";
import { productCellChange, type ProductCellField } from "../lib/masters/productCell";
import { InlineCell } from "../components/InlineCell";
import { handleGridArrowKey } from "../lib/billing/gridArrowNav";
import { BatchProductFilter } from "../components/BatchProductFilter";
import { saveProduct, saveBatch, updateBatch, deleteProduct, saveParty, masterWriteKey, countMasters } from "../lib/data/serverMasters";
import { BatchFormModal, type BatchFormSubmitData } from "../components/BatchFormModal";
import { EMPTY_OPENING_BATCH, openingBatchRate, readOpeningBatch } from "../lib/masters/openingBatch";
import { counterSessionService } from "../lib/auth/counterSessionService";
import { useModalEscape } from "../lib/ui/modalEscapeManager";
import {
  partiesStore,
  type Customer,
  type Supplier,
  type Doctor,
  type Patient,
  type PartyMaster,
  isValidGstin,
  isValidIndianPhone,
  normalizeIndianPhone,
} from "../lib/masters/partiesStore";
import { discountSchemaEngine, type DiscountRule } from "../lib/masters/discountSchemaEngine";
import { unitsStore, type UnitMaster } from "../lib/masters/unitsStore";
import {
  chargeHeadsStore,
  type ChargeHeadMaster,
  type ChargeHeadReference,
} from "../lib/masters/chargeHeadsStore";
import { ImportWizardModal } from "../lib/data-exchange/ui/ImportWizardModal";
import { ExportDialogModal } from "../lib/data-exchange/ui/ExportDialogModal";
import { UnitAutocompleteInput } from "../components/UnitAutocompleteInput";
import { BarcodePrintModal } from "../components/purchases/BarcodePrintModal";
import { PartyLedgerModal } from "../components/PartyLedgerModal";
import { TabBar, tabPanelProps, type TabItem } from "../components/ui/TabBar";
import { MenuButton } from "../components/ui/MenuButton";
import { prefs } from "../lib/prefs";
import { isClinicalSupported } from "../lib/settings/storeTypePresets";
import { companySettingsService } from "../lib/settings/companySettingsService";
import { shortcutDispatcher } from "../lib/keyboard/shortcutDispatcher";
import { shortcutLabel, type ShortcutAction } from "../lib/keyboard/centralKeyMap";
import { GstSelect } from "../components/ui/GstSelect";
import { DEFAULT_GST } from "../lib/gstSlabs";
import { formatStock } from "../lib/units/formatStock";

const generateBarcode = () => String(Math.floor(100000000000 + Math.random() * 900000000000));

export type MastersTab = "products" | "batches" | "parties" | "discounts" | "units" | "charge_heads";

interface MastersTabMeta {
  id: MastersTab;
  /** The route segment: /masters/<slug>. */
  slug: string;
  label: string;
  icon: LucideIcon;
  /** What the search box and the empty state call one row. */
  searchNoun: string;
  addLabel: string;
  emptyMessage: string;
  shortcut: ShortcutAction;
}

export const MASTERS_TABS: MastersTabMeta[] = [
  { id: "products", slug: "products", label: "Products", icon: Package, searchNoun: "products", addLabel: "Add Product", emptyMessage: "No products yet. Add your first item to start billing it.", shortcut: "mastersTab1" },
  { id: "batches", slug: "batches", label: "Batches", icon: Layers, searchNoun: "batches", addLabel: "Add Batch", emptyMessage: "No batches yet. Add a batch to track its expiry and stock.", shortcut: "mastersTab2" },
  { id: "parties", slug: "parties", label: "Parties", icon: Users, searchNoun: "parties", addLabel: "Add Party", emptyMessage: "No parties yet. Add a customer or supplier.", shortcut: "mastersTab3" },
  { id: "discounts", slug: "discounts", label: "Discounts", icon: Percent, searchNoun: "discount schemas", addLabel: "Add Schema", emptyMessage: "No discount schemas yet. Add one to apply discounts automatically.", shortcut: "mastersTab4" },
  { id: "units", slug: "units", label: "Units", icon: Scale, searchNoun: "units", addLabel: "Add Unit", emptyMessage: "No units of measure yet. Add a unit to sell or buy in it.", shortcut: "mastersTab5" },
  { id: "charge_heads", slug: "charge-heads", label: "Charge Heads", icon: Receipt, searchNoun: "charge heads", addLabel: "Add Charge Head", emptyMessage: "No charge heads yet. Add one to post freight or other charges on purchases.", shortcut: "mastersTab6" },
];

const tabBySlug = (slug?: string) => MASTERS_TABS.find((t) => t.slug === slug);
const tabMeta = (id: MastersTab) => MASTERS_TABS.find((t) => t.id === id) ?? MASTERS_TABS[0];

/** The last tab is a preference of this counter, so each till opens where its operator left off. */
function lastTabPref(): string {
  const counter = String(counterSessionService.state().counterId ?? "default")
    .toLowerCase()
    .replace(/[^a-z0-9_.:-]/g, "-");
  return `masters_tab.${counter || "default"}`;
}

function readLastTab(): MastersTab {
  try {
    const stored = prefs.get(lastTabPref());
    return MASTERS_TABS.find((t) => t.id === stored)?.id ?? "products";
  } catch {
    return "products";
  }
}

/** A table row that stands in for an empty or still-loading list. */
const StateRow: React.FC<{
  colSpan: number;
  loading: boolean;
  noun: string;
  message: string;
  filtered: boolean;
  addLabel?: string;
  onAdd?: () => void;
}> = ({ colSpan, loading, noun, message, filtered, addLabel, onAdd }) => (
  <tr>
    <td colSpan={colSpan} className="py-14 text-center">
      {loading ? (
        <div role="status" className="flex flex-col items-center gap-2 text-ink-2">
          <Loader2 className="h-6 w-6 animate-spin text-accent" aria-hidden="true" />
          <span className="text-sm font-medium">Loading {noun}…</span>
        </div>
      ) : (
        <div className="flex flex-col items-center gap-3">
          <p className="text-sm font-medium text-ink">
            {filtered ? `No ${noun} match your search or filter.` : message}
          </p>
          {!filtered && addLabel && onAdd && (
            <button
              type="button"
              onClick={onAdd}
              className="flex items-center gap-1.5 rounded bg-accent px-4 py-2 text-sm font-semibold text-accent-ink shadow-xs transition-colors hover:bg-accent-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-offset-2 cursor-pointer"
            >
              <Plus className="h-4 w-4" aria-hidden="true" />
              <span>{addLabel}</span>
            </button>
          )}
        </div>
      )}
    </td>
  </tr>
);

const BATCH_EXPIRY_PATTERN = /^\d{4}-(0[1-9]|1[0-2])(-\d{2})?$/;

// How the per-store charge head presets read in the masters table and the POS charges grid.
const CHARGE_TREATMENT_LABELS: Record<string, string> = {
  add_to_cost: "Add to item cost",
  expense: "Book as expense",
};
const CHARGE_SPREAD_LABELS: Record<string, string> = {
  value: "Value",
  quantity: "Quantity",
  weight: "Weight",
};
const CHARGE_ITC_LABELS: Record<string, string> = {
  eligible: "Creditable",
  blocked: "Blocked",
  ineligible: "Ineligible",
  partial: "Partial",
};
const CHARGE_SIGN_LABELS: Record<string, string> = {
  positive: "Charge only",
  negative: "Credit only",
  both: "Charge or credit",
};
const CHARGE_LEDGER_LABELS: Record<string, string> = {
  expense: "Expense",
  income: "Income",
};

const isBatchExpiringSoon = (expiryDate: string, months = 6): boolean => {
  if (!expiryDate || isBatchExpired(expiryDate)) return false;
  const boundary = new Date();
  boundary.setMonth(boundary.getMonth() + months);
  const cutoff = `${boundary.getFullYear()}-${String(boundary.getMonth() + 1).padStart(2, "0")}`;
  return expiryDate.slice(0, 7).localeCompare(cutoff) <= 0;
};

export const MastersPage: React.FC = () => {
  // The tab lives in the route (/masters/<tab>), so reload, back and forward keep it.
  const navigate = useNavigate();
  const { tab: tabSlug } = useParams<{ tab?: string }>();
  const routedTab = tabBySlug(tabSlug)?.id;
  const [fallbackTab] = useState<MastersTab>(() => readLastTab());
  const activeTab: MastersTab = routedTab ?? fallbackTab;
  const setActiveTab = useCallback(
    (next: MastersTab) => {
      if (next === activeTab) return;
      navigate(`/masters/${tabMeta(next).slug}`);
    },
    [activeTab, navigate]
  );
  const [searchQuery, setSearchQuery] = useState("");
  const [isLoaded, setIsLoaded] = useState(false);
  const [serverTotals, setServerTotals] = useState<{ products?: number; batches?: number; parties?: number }>({});
  const [notification, setNotification] = useState<{ message: string; type: "success" | "error" } | null>(null);
  const [importEntityId, setImportEntityId] = useState<string | null>(null);
  const [exportEntityId, setExportEntityId] = useState<string | null>(null);

  // Products state
  const [products, setProducts] = useState<ProductItem[]>([]);
  const [isProductModalOpen, setIsProductModalOpen] = useState(false);
  useModalEscape(isProductModalOpen, () => setIsProductModalOpen(false));
  const [editingProduct, setEditingProduct] = useState<ProductItem | null>(null);
  // The optional batch typed alongside the product, and the ones it already has.
  const [openingBatch, setOpeningBatch] = useState(EMPTY_OPENING_BATCH);
  const [productBatches, setProductBatches] = useState<ProductBatch[]>([]);
  useEffect(() => {
    setOpeningBatch(EMPTY_OPENING_BATCH);
    setProductBatches([]);
  }, [isProductModalOpen]);
  useEffect(() => {
    if (!isProductModalOpen || !editingProduct) return;
    let current = true;
    void productsStore.getBatchesForProduct(editingProduct.id, false).then((rows) => {
      if (current) setProductBatches(rows);
    });
    return () => {
      current = false;
    };
  }, [isProductModalOpen, editingProduct?.id]);

  // The table pages through the whole catalogue; `products` above is only the
  // list the batch form picks from, read when that form is opened.
  const productPages = useProductPages(searchQuery);
  const tablePanelRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (tablePanelRef.current) tablePanelRef.current.scrollTop = 0;
  }, [productPages.term]);
  // Batches state
  // Only the batch form needs every batch (it warns of a number already used).
  const [batches, setBatches] = useState<ProductBatch[]>([]);
  const [selectedProductIdForBatches, setSelectedProductIdForBatches] = useState<string>("");
  const batchPages = useBatchPages(searchQuery, selectedProductIdForBatches, activeTab === "batches");
  const handleTableScroll = (e: React.UIEvent<HTMLDivElement>) => {
    if (activeTab !== "products" && activeTab !== "batches") return tableWindow.onScroll(e);
    const pages = activeTab === "batches" ? batchPages : productPages;
    if (pages.error) return;
    const el = e.currentTarget;
    if (el.scrollHeight - el.scrollTop - el.clientHeight < 400) pages.loadMore();
  };
  const [isBatchModalOpen, setIsBatchModalOpen] = useState(false);
  useModalEscape(isBatchModalOpen, () => setIsBatchModalOpen(false));
  const [editingBatch, setEditingBatch] = useState<ProductBatch | null>(null);
  const [labelBatch, setLabelBatch] = useState<{ batch: ProductBatch; productName: string } | null>(null);

  // Parties state
  const [partyTypeFilter, setPartyTypeFilter] = useState<"all" | "customer" | "supplier" | "doctor" | "patient">("all");
  const [parties, setParties] = useState<PartyMaster[]>([]);
  const [isPartyModalOpen, setIsPartyModalOpen] = useState(false);
  useModalEscape(isPartyModalOpen, () => setIsPartyModalOpen(false));
  const [editingParty, setEditingParty] = useState<PartyMaster | null>(null);
  const [ledgerParty, setLedgerParty] = useState<PartyMaster | null>(null);

  // Discount rules state
  const [discountRules, setDiscountRules] = useState<DiscountRule[]>([]);
  const [isDiscountModalOpen, setIsDiscountModalOpen] = useState(false);
  useModalEscape(isDiscountModalOpen, () => setIsDiscountModalOpen(false));

  // Units state
  const [units, setUnits] = useState<UnitMaster[]>([]);
  const [isUnitModalOpen, setIsUnitModalOpen] = useState(false);
  useModalEscape(isUnitModalOpen, () => setIsUnitModalOpen(false));
  const [editingUnit, setEditingUnit] = useState<UnitMaster | null>(null);
  const [unitForm, setUnitForm] = useState<Partial<UnitMaster>>({
    name: "",
    symbol: "",
    precision: 0,
    is_active: true,
  });
  const [unitReassign, setUnitReassign] = useState<{ unit: UnitMaster; references: string[] } | null>(null);
  const [unitReassignTarget, setUnitReassignTarget] = useState("");

  // Charge heads state (CR-C, rule R12: per-store supplier bill charge heads)
  const [chargeHeads, setChargeHeads] = useState<ChargeHeadMaster[]>([]);
  const [isChargeHeadModalOpen, setIsChargeHeadModalOpen] = useState(false);
  useModalEscape(isChargeHeadModalOpen, () => setIsChargeHeadModalOpen(false));
  const [editingChargeHead, setEditingChargeHead] = useState<ChargeHeadMaster | null>(null);
  const [chargeHeadForm, setChargeHeadForm] = useState<Partial<ChargeHeadMaster>>({
    name: "",
    code: "",
    sac_code: "",
    ledger_type: "expense",
    gst_percent: 0,
    include_in_assessable: false,
    default_treatment: "add_to_cost",
    default_spread_method: "value",
    default_itc_eligibility: "eligible",
    allowed_sign: "positive",
    is_active: true,
  });
  const [chargeHeadReassign, setChargeHeadReassign] = useState<{
    head: ChargeHeadMaster;
    references: ChargeHeadReference[];
  } | null>(null);
  const [chargeHeadReassignTarget, setChargeHeadReassignTarget] = useState("");

  // Product Form state
  const [prodForm, setProdForm] = useState<Partial<ProductItem>>({
    name: "",
    barcode: "",
    hsn_sac_code: "30049099",
    unit_name: "Strip",
    sub_unit_name: "Tabs",
    mrp: 0,
    sel_rate: 0,
    ptr: 0,
    pts: 0,
    ptss: 0,
    gst_percent: DEFAULT_GST,
    units_per_pack: 1,
    generic_name: "",
    rack_location: "",
    shelf_location: "",
    reorder_level: 10,
    current_stock: 0,
    is_active: true,
  });

  // Batch Form state
  const [batchForm, setBatchForm] = useState<Partial<ProductBatch>>({
    product_id: "",
    batch_no: "",
    expiry_date: "",
    stock_qty: 0,
    mrp: 0,
    purchase_rate: 0,
    selling_rate: 0,
    rack_location: "",
    shelf_location: "",
  });

  // Party Form state
  const [partyForm, setPartyForm] = useState<Partial<PartyMaster>>({
    type: "customer",
    name: "",
    phone: "",
    gstin: "",
    address: "",
    credit_limit: 5000,
    credit_period_days: 30,
    is_active: true,
  });

  // Discount Form state
  const [discForm, setDiscForm] = useState<Partial<DiscountRule>>({
    rule_id: "",
    name: "",
    rule_type: "percentage",
    discount_percent: 5,
    min_quantity: 1,
    is_active: true,
  });

  const showNotification = (message: string, type: "success" | "error" = "success") => {
    setNotification({ message, type });
    setTimeout(() => setNotification(null), 3500);
  };

  const loadData = async (forceSync = false) => {
    productPages.refresh();
    // On the first visit the tab reads itself; after a save it reads again.
    if (isLoaded) batchPages.refresh();
    try {
      setParties(await partiesStore.getAllParties(forceSync));

      const rules = await discountSchemaEngine.loadRules();
      setDiscountRules(rules);

      const allUnits = await unitsStore.getAllUnits(true);
      setUnits(allUnits);

      setChargeHeads(await chargeHeadsStore.getAllHeads(true));
    } catch (err) {
      console.error("Error loading master data:", err);
    } finally {
      setIsLoaded(true);
    }
    refreshCounts();
  };

  // The tab badges are the store's totals, not the length of the page this till holds.
  const refreshCounts = () => {
    const read = (entity: "product" | "batch" | "party") => countMasters(entity).catch(() => undefined);
    void Promise.all([read("product"), read("batch"), read("party")]).then(([products, batches, parties]) => {
      setServerTotals({ products, batches, parties });
    });
  };

  useEffect(() => {
    loadData();
  }, []);

  // Filtered lists
  const filteredParties = parties.filter((p) => {
    if (partyTypeFilter !== "all" && p.type !== partyTypeFilter) return false;
    if (!searchQuery) return true;
    const q = searchQuery.toLowerCase();
    return (
      (p.name?.toLowerCase().includes(q) ?? false) ||
      (p.phone?.toLowerCase().includes(q) ?? false) ||
      (p.gstin?.toLowerCase().includes(q) ?? false)
    );
  });

  const pagedTable = activeTab === "products" ? productPages : activeTab === "batches" ? batchPages : null;

  // Parties are held whole; only the rows drawn grow with the scroll.
  const tableRows = activeTab === "parties" ? filteredParties.length : 0;
  const tableWindow = useRenderWindow(tableRows, `${activeTab}|${searchQuery}|${partyTypeFilter}|${selectedProductIdForBatches}`);

  const filteredUnits = units.filter((u) => {
    if (!searchQuery) return true;
    const q = searchQuery.toLowerCase();
    return (
      (u.name?.toLowerCase().includes(q) ?? false) ||
      (u.symbol?.toLowerCase().includes(q) ?? false)
    );
  });

  const filteredChargeHeads = chargeHeads.filter((h) => {
    if (!searchQuery) return true;
    const q = searchQuery.toLowerCase();
    return (
      (h.name?.toLowerCase().includes(q) ?? false) ||
      (h.code?.toLowerCase().includes(q) ?? false)
    );
  });

  const openingBatchPricing = () => {
    const settings = companySettingsService.getSettings();
    return {
      defaultMargin: Number(settings.default_margin_percent) || 0,
      mrpIncludesTax: settings.default_mrp_includes_tax ?? settings.tax_mode !== "exclusive",
    };
  };

  // Save Product
  // Off each time the screen opens, so a price is never changed by a stray key.
  const [sheetOn, setSheetOn] = useState(false);

  /** One cell of the products sheet: shown at once, put back if the server refuses it. */
  const saveProductCell = async (product: ProductItem, field: ProductCellField, text: string) => {
    const change = productCellChange(product, field, text);
    if ("error" in change) {
      showNotification(change.error, "error");
      return;
    }
    const keys = Object.keys(change.changes) as (keyof ProductItem)[];
    const before = Object.fromEntries(keys.map((key) => [key, product[key]])) as Partial<ProductItem>;
    productPages.patch(product.id, change.changes);
    try {
      await saveProduct({ ...change.changes }, { id: product.id, key: masterWriteKey("product") });
      await productsStore.upsertProduct({ ...product, ...change.changes });
    } catch (err: any) {
      productPages.patch(product.id, before);
      showNotification(err?.message || "The server refused the change", "error");
    }
  };

  /** Spreadsheet keys: Enter goes down the column, arrows move between cells. */
  const handleSheetKey = (e: React.KeyboardEvent<HTMLTableElement>) => {
    const from = e.target as HTMLElement;
    if (from instanceof HTMLTableRowElement && (e.key === "Enter" || e.key === "F2")) {
      e.preventDefault();
      from.querySelector<HTMLElement>("td input")?.focus();
      return;
    }
    if (e.key !== "Enter" || !from.matches("input, select") || e.altKey || e.ctrlKey || e.metaKey) {
      handleGridArrowKey(e);
      return;
    }
    handleGridArrowKey({
      key: e.shiftKey ? "ArrowUp" : "ArrowDown",
      altKey: false,
      ctrlKey: false,
      metaKey: false,
      shiftKey: false,
      target: from,
      currentTarget: e.currentTarget,
      preventDefault: () => e.preventDefault(),
      stopPropagation: () => e.stopPropagation(),
    });
    // At the last line there is nowhere to go; leaving the box still saves it.
    if (document.activeElement === from) from.blur();
  };

  const handleSaveProduct = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!prodForm.name?.trim()) {
      showNotification("Product name is required", "error");
      return;
    }
    if (Number(prodForm.mrp) > 0 && Number(prodForm.sel_rate) > Number(prodForm.mrp)) {
      showNotification("Selling rate cannot be above the MRP", "error");
      return;
    }

    // Checked before anything is saved, so a typing slip does not leave half the entry done.
    const batchEntry = counterSessionService.allowsMaster("add_batch")
      ? readOpeningBatch(openingBatch, prodForm, productBatches.map((b) => b.batch_no), openingBatchPricing())
      : null;
    if (batchEntry && "error" in batchEntry) {
      showNotification(batchEntry.error, "error");
      return;
    }

    if (prodForm.unit_name?.trim()) {
      await unitsStore.ensureUnitExists(prodForm.unit_name.trim());
    }
    if (prodForm.sub_unit_name?.trim()) {
      await unitsStore.ensureUnitExists(prodForm.sub_unit_name.trim());
    }

    // A blank barcode gets one generated, so the product can still be scanned and labelled.
    const barcode = prodForm.barcode?.trim() || generateBarcode();

    let reply: Awaited<ReturnType<typeof saveProduct>>;
    try {
      reply = await saveProduct(
        {
          name: prodForm.name,
          print_name: prodForm.print_name || prodForm.name,
          barcode,
          hsn_sac_code: prodForm.hsn_sac_code || "30049099",
          mrp: Number(prodForm.mrp) || 0,
          sel_rate: Number(prodForm.sel_rate) || 0,
          ptr: Number(prodForm.ptr) || 0,
          pts: Number(prodForm.pts) || 0,
          ptss: Number(prodForm.ptss) || 0,
          gst_percent: Number(prodForm.gst_percent) || 0,
          units_per_pack: Number(prodForm.units_per_pack) || 1,
          allow_loose_sale:
            prodForm.allow_loose_sale ?? (Number(prodForm.units_per_pack) || 1) > 1,
          loose_only: prodForm.loose_only ?? null,
          generic_name: prodForm.generic_name || "",
          schedule_code: prodForm.schedule_type || "NONE",
          // The labels the bill prints and the scanner reads: a pack saved without
          // its unit cannot be sold in packs, and an extra code left off the row
          // cannot be found by the barcode that came off the strip.
          unit_name: prodForm.unit_name?.trim() || undefined,
          sub_unit_name: prodForm.sub_unit_name?.trim() || undefined,
          secondary_barcodes: prodForm.secondary_barcodes || [],
          rack_location: prodForm.rack_location || "",
          shelf_location: prodForm.shelf_location || "",
          reorder_level: Number(prodForm.reorder_level) || 0,
        },
        { id: editingProduct?.id ?? undefined, key: masterWriteKey("product") }
      );
    } catch (err: any) {
      showNotification(err?.message || "The server refused the product", "error");
      return;
    }

    const server = reply.raw ?? {};
    const item: ProductItem = {
      id: String(reply.id),
      name: prodForm.name,
      print_name: prodForm.print_name || prodForm.name,
      barcode,
      secondary_barcodes: prodForm.secondary_barcodes || [],
      hsn_sac_code: prodForm.hsn_sac_code || "30049099",
      mrp: Number(prodForm.mrp) || 0,
      sel_rate: Number(prodForm.sel_rate) || 0,
      ptr: Number(prodForm.ptr) || 0,
      pts: Number(prodForm.pts) || 0,
      ptss: Number(prodForm.ptss) || 0,
      gst_percent: Number(prodForm.gst_percent) || 0,
      units_per_pack: Number(prodForm.units_per_pack) || 1,
      allow_loose_sale:
        prodForm.allow_loose_sale ?? (Number(prodForm.units_per_pack) || 1) > 1,
      loose_only: prodForm.loose_only ?? null,
      unit_name: prodForm.unit_name?.trim() || undefined,
      sub_unit_name: prodForm.sub_unit_name?.trim() || undefined,
      generic_name: prodForm.generic_name || "",
      schedule_type: prodForm.schedule_type === "NONE" ? undefined : prodForm.schedule_type,
      rack_location: prodForm.rack_location || "",
      shelf_location: prodForm.shelf_location || "",
      reorder_level: Number(prodForm.reorder_level) || 0,
      // Stock is the server's books (batches, purchases, adjustments), never the form.
      current_stock:
        server.current_stock !== undefined && server.current_stock !== null
          ? Number(server.current_stock)
          : editingProduct?.current_stock ?? 0,
      is_active: server.is_active !== false,
    };

    await productsStore.upsertProduct(item);

    if (batchEntry) {
      try {
        const saved = await saveBatch(item.id, { ...batchEntry.payload }, { key: masterWriteKey("batch") });
        await productsStore.upsertBatch({
          ...batchEntry.payload,
          id: String(saved.id),
          product_id: item.id,
          purchase_rate: batchEntry.payload.purchase_rate ?? 0,
        });
        item.current_stock = (item.current_stock ?? 0) + batchEntry.payload.stock_qty;
        await productsStore.upsertProduct(item);
      } catch (err: any) {
        // The product is in. Stay on it, so pressing Save again retries the batch
        // instead of creating a second product.
        setEditingProduct(item);
        setProdForm((form) => ({ ...form, barcode }));
        showNotification(
          `Product saved, but the batch was not: ${err?.message || "the server refused it"}`,
          "error"
        );
        loadData();
        return;
      }
    }

    showNotification(
      batchEntry
        ? `Product "${item.name}" and batch ${batchEntry.payload.batch_no} saved`
        : `Product "${item.name}" saved successfully`
    );
    setIsProductModalOpen(false);
    setEditingProduct(null);
    loadData();
  };

  // Save Unit
  const handleSaveUnit = async (e: React.FormEvent) => {
    e.preventDefault();
    const name = unitForm.name?.trim();
    if (!name) {
      showNotification("Unit name is required", "error");
      return;
    }

    try {
      const symbol = (unitForm.symbol?.trim() || name.replace(/[^a-zA-Z0-9]/g, "").slice(0, 4)).toUpperCase();
      await unitsStore.upsertUnit({
        id: editingUnit ? editingUnit.id : undefined,
        name,
        symbol,
        precision: Math.max(0, Number(unitForm.precision) || 0),
        is_active: unitForm.is_active ?? true,
      });

      showNotification(editingUnit ? `Unit "${name}" updated successfully` : `Unit "${name}" created successfully`);
      setIsUnitModalOpen(false);
      setEditingUnit(null);
      await loadData();
    } catch (err: any) {
      showNotification(err.message || "Failed to save unit", "error");
    }
  };

  // Delete Unit — an assigned unit must have its products reassigned first
  const handleDeleteUnit = async (unit: UnitMaster) => {
    const references = await unitsStore.getUnitReferences(unit.id);
    if (references.length > 0) {
      setUnitReassignTarget("");
      setUnitReassign({ unit, references });
      return;
    }
    if (confirm(`Are you sure you want to delete unit "${unit.name}" (${unit.symbol})?`)) {
      try {
        await unitsStore.deleteUnit(unit.id);
        showNotification(`Unit "${unit.name}" deleted successfully`);
        await loadData();
      } catch (err: any) {
        showNotification("Failed to delete unit", "error");
      }
    }
  };

  const handleConfirmUnitReassign = async () => {
    if (!unitReassign || !unitReassignTarget) return;
    try {
      const moved = await unitsStore.reassignUnit(unitReassign.unit.id, unitReassignTarget);
      showNotification(`Unit "${unitReassign.unit.name}" deleted — ${moved} product(s) moved to the replacement unit`);
      setUnitReassign(null);
      await loadData();
    } catch (err: any) {
      showNotification(err.message || "Failed to reassign products", "error");
    }
  };

  // Reset units back to the default set
  const handleResetUnits = async () => {
    try {
      const summary = await unitsStore.resetToDefaults();
      const parts = [
        summary.seeded.length ? `${summary.seeded.length} default unit(s) restored` : "",
        summary.removed.length ? `${summary.removed.length} unused custom unit(s) removed` : "",
        summary.kept.length ? `${summary.kept.length} assigned custom unit(s) kept` : "",
      ].filter(Boolean);
      showNotification(parts.length ? `Units reset — ${parts.join("; ")}` : "Units already match the default set");
      await loadData();
    } catch (err: any) {
      showNotification(err.message || "Failed to reset units", "error");
    }
  };

  // Save Charge Head — the presets prefill the purchase-entry charges grid (Alt+F)
  const handleSaveChargeHead = async (e: React.FormEvent) => {
    e.preventDefault();
    const name = chargeHeadForm.name?.trim();
    if (!name) {
      showNotification("Charge head name is required", "error");
      return;
    }

    try {
      const code = (chargeHeadForm.code?.trim() || name.replace(/[^a-zA-Z0-9]/g, "").slice(0, 4)).toUpperCase();
      await chargeHeadsStore.upsertHead({
        id: editingChargeHead ? editingChargeHead.id : undefined,
        name,
        code,
        sac_code: chargeHeadForm.sac_code?.trim() || undefined,
        ledger_type: chargeHeadForm.ledger_type ?? "expense",
        gst_percent: Number(chargeHeadForm.gst_percent ?? 0),
        include_in_assessable: chargeHeadForm.include_in_assessable ?? false,
        default_treatment: chargeHeadForm.default_treatment ?? "add_to_cost",
        default_spread_method: chargeHeadForm.default_spread_method ?? "value",
        default_itc_eligibility: chargeHeadForm.default_itc_eligibility ?? "eligible",
        allowed_sign: chargeHeadForm.allowed_sign ?? "positive",
        is_active: chargeHeadForm.is_active ?? true,
      });

      showNotification(editingChargeHead ? `Charge head "${name}" updated` : `Charge head "${name}" created`);
      setIsChargeHeadModalOpen(false);
      setEditingChargeHead(null);
      await loadData();
    } catch (err: any) {
      showNotification(err.message || "Failed to save charge head", "error");
    }
  };

  // Delete Charge Head — R12: a head used by posted bills must be reassigned first
  const handleDeleteChargeHead = async (head: ChargeHeadMaster) => {
    const references = await chargeHeadsStore.getHeadReferences(head.id);
    if (references.length > 0) {
      setChargeHeadReassignTarget("");
      setChargeHeadReassign({ head, references });
      return;
    }
    if (confirm(`Are you sure you want to delete charge head "${head.name}" (${head.code})?`)) {
      try {
        await chargeHeadsStore.deleteHead(head.id);
        showNotification(`Charge head "${head.name}" deleted successfully`);
        await loadData();
      } catch (err: any) {
        showNotification(err.message || "Failed to delete charge head", "error");
      }
    }
  };

  const handleConfirmChargeHeadReassign = async () => {
    if (!chargeHeadReassign || !chargeHeadReassignTarget) return;
    try {
      const moved = await chargeHeadsStore.reassignHead(
        chargeHeadReassign.head.id,
        chargeHeadReassignTarget
      );
      showNotification(
        `Charge head "${chargeHeadReassign.head.name}" deleted — ${moved} charge line(s) moved to the replacement head`
      );
      setChargeHeadReassign(null);
      await loadData();
    } catch (err: any) {
      showNotification(err.message || "Failed to reassign charge lines", "error");
    }
  };

  const handleResetChargeHeads = async () => {
    try {
      const summary = await chargeHeadsStore.resetToDefaults();
      const parts = [
        summary.seeded.length ? `${summary.seeded.length} default head(s) restored` : "",
        summary.removed.length ? `${summary.removed.length} unused custom head(s) removed` : "",
        summary.kept.length ? `${summary.kept.length} referenced custom head(s) kept` : "",
      ].filter(Boolean);
      showNotification(parts.length ? `Charge heads reset — ${parts.join("; ")}` : "Charge heads already match the default set");
      await loadData();
    } catch (err: any) {
      showNotification(err.message || "Failed to reset charge heads", "error");
    }
  };

  // Deactivate Product (soft delete — hidden from billing, kept for history)
  const canDeleteProducts = counterSessionService.allowsMaster("delete_product");
  const canEditProducts = counterSessionService.allowsMaster("edit_product");
  const sheet = canEditProducts && sheetOn;
  const cell = (product: ProductItem, field: ProductCellField, value: string, label: string, width: string) => (
    <InlineCell
      label={label}
      value={value}
      allowEmpty={field === "hsn_sac_code" || field === "location"}
      className={width}
      inputMode={field === "mrp" || field === "sel_rate" ? "decimal" : "text"}
      onCommit={(text) => void saveProductCell(product, field, text)}
    />
  );
  const canEditBatches = counterSessionService.allowsMaster("edit_batch");
  const canAdd =
    activeTab === "products"
      ? counterSessionService.allowsMaster("add_product")
      : activeTab === "batches"
      ? counterSessionService.allowsMaster("add_batch")
      : true;
  const handleDeactivateProduct = async (product: ProductItem) => {
    if (!confirm(`Deactivate "${product.name}"? It will no longer appear in billing or this list.`)) return;
    try {
      await deleteProduct(product.id, { key: masterWriteKey("product_delete") });
      await productsStore.deactivateProduct(product.id);
      productPages.remove(product.id);
      refreshCounts();
      showNotification(`Product "${product.name}" deactivated`);
    } catch (err: any) {
      showNotification(err.message || "Failed to deactivate product", "error");
    }
  };

  // Save Batch
  const handleSaveBatch = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!batchForm.product_id || !batchForm.batch_no?.trim() || !batchForm.expiry_date?.trim()) {
      showNotification("Product, Batch Number, and Expiry Date (YYYY-MM) are required", "error");
      return;
    }
    if (!BATCH_EXPIRY_PATTERN.test(batchForm.expiry_date.trim())) {
      showNotification("Expiry Date must be YYYY-MM or YYYY-MM-DD (e.g. 2027-12)", "error");
      return;
    }

    const batch: ProductBatch = {
      id: editingBatch ? editingBatch.id : `batch_${Date.now()}_${Math.random().toString(16).slice(2, 6)}`,
      product_id: batchForm.product_id,
      batch_no: batchForm.batch_no.trim().toUpperCase(),
      expiry_date: batchForm.expiry_date.trim(),
      stock_qty: Number(batchForm.stock_qty) || 0,
      mrp: Number(batchForm.mrp) || 0,
      purchase_rate: Number(batchForm.purchase_rate) || 0,
      selling_rate: Number(batchForm.selling_rate) || 0,
      rack_location: batchForm.rack_location || "",
      shelf_location: batchForm.shelf_location || "",
    };

    if (!editingBatch) {
      // A new batch is a server row (its opening stock posts with it). Editing an
      // existing batch has no till door, so the edit stays on this device's cache.
      try {
        const expiry = parseExpiryDateParts(batch.expiry_date);
        const reply = await saveBatch(
          batch.product_id,
          {
            batch_no: batch.batch_no,
            expiry_date: expiry?.fullDateStr ?? batch.expiry_date,
            stock_qty: batch.stock_qty,
            mrp: batch.mrp,
            purchase_rate: batch.purchase_rate,
            selling_rate: batch.selling_rate,
          },
          { key: masterWriteKey("batch") }
        );
        batch.id = String(reply.id);
      } catch (err: any) {
        showNotification(err?.message || "The server refused the batch", "error");
        return;
      }
    }

    await productsStore.upsertBatch(batch);
    showNotification(`Batch "${batch.batch_no}" saved successfully`);
    setIsBatchModalOpen(false);
    setEditingBatch(null);
    loadData();
  };

  const handleSubmitSharedBatch = async (data: BatchFormSubmitData) => {
    const batch: ProductBatch = {
      id: editingBatch ? editingBatch.id : `batch_${Date.now()}_${Math.random().toString(16).slice(2, 6)}`,
      product_id: data.product_id,
      batch_no: data.batch_no,
      mfg_date: data.mfg_date,
      expiry_date: data.expiry_date,
      stock_qty: data.stock_qty,
      mrp: data.mrp,
      purchase_rate: data.purchase_rate,
      selling_rate: data.selling_rate,
      units_per_pack: data.units_per_pack,
      scheme_rule: data.scheme_rule,
      mrp_includes_tax: data.mrp_includes_tax,
      manufacturer_name: data.manufacturer_name,
      status: data.status,
      status_reason: data.status_reason,
      barcode: data.barcode,
      rack_location: data.rack_location,
      shelf_location: data.shelf_location,
    };

    const payload: Record<string, unknown> = {
      batch_no: data.batch_no,
      mfg_date: data.mfg_date,
      expiry_date: data.expiry_date,
      stock_qty: data.stock_qty,
      mrp: data.mrp,
      purchase_rate: data.purchase_rate,
      selling_rate: data.selling_rate,
      units_per_pack: data.units_per_pack,
      scheme_rule: data.scheme_rule,
      mrp_includes_tax: data.mrp_includes_tax,
      manufacturer_name: data.manufacturer_name,
      status: data.status,
      status_reason: data.status_reason,
      barcode: data.barcode,
      rack_location: data.rack_location,
      shelf_location: data.shelf_location,
    };

    if (!editingBatch) {
      const reply = await saveBatch(data.product_id, payload, { key: masterWriteKey("batch") });
      batch.id = String(reply.id);
    } else {
      // Quantity is not edited here (it moves through stock adjustments), so a
      // stale figure from this screen must not be sent back over later sales.
      const { stock_qty: _stock, ...changes } = payload;
      batch.stock_qty = editingBatch.stock_qty;
      await updateBatch(
        data.product_id,
        editingBatch.id,
        { ...changes, mfg_date: data.mfg_date ?? null },
        { key: masterWriteKey("batch") }
      );
    }

    await productsStore.upsertBatch(batch);
    showNotification(`Batch "${batch.batch_no}" saved successfully`);
    setIsBatchModalOpen(false);
    setEditingBatch(null);
    loadData();
  };

  // Save Party
  const handleSaveParty = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!partyForm.name) {
      showNotification("Party Name is required", "error");
      return;
    }

    if (partyForm.phone && !isValidIndianPhone(partyForm.phone)) {
      showNotification("Invalid Indian 10-digit mobile phone number", "error");
      return;
    }

    if (partyForm.gstin && !isValidGstin(partyForm.gstin)) {
      showNotification("Invalid 15-character GSTIN format", "error");
      return;
    }

    const partyType = partyForm.type || "customer";
    const party: PartyMaster = {
      id: editingParty ? editingParty.id : `party_${Date.now()}_${Math.random().toString(16).slice(2, 6)}`,
      type: partyType,
      name: partyForm.name.trim(),
      phone: partyForm.phone ? normalizeIndianPhone(partyForm.phone) : "",
      gstin: partyForm.gstin ? partyForm.gstin.trim().toUpperCase() : undefined,
      address: partyForm.address || "",
      outstanding_balance: Number(partyForm.outstanding_balance) || 0,
      credit_limit: Number(partyForm.credit_limit) || 0,
      // The form has no field for it yet, so an edit carries whatever the row had.
      default_discount_percent: Number(partyForm.default_discount_percent ?? 0),
      credit_period_days: Number(partyForm.credit_period_days) || 0,
      medical_reg_no: partyForm.medical_reg_no || "",
      clinic_name: partyForm.clinic_name || "",
      age: partyForm.age,
      gender: partyForm.gender,
      is_active: partyForm.is_active ?? true,
    };

    // T3.1 / ONL-013: a party of any kind is the server's row and this device keeps
    // only the reply it got back. A refusal — a clinical type at a store that sells
    // no medicines, a GSTIN that disagrees with its state — now leaves the operator
    // with the reason instead of a party that exists on this till alone.
    try {
      const reply = await saveParty(
        {
          type: partyType,
          name: party.name,
          phone: party.phone || undefined,
          gstin: party.gstin,
          address: party.address || undefined,
          state_code: partyForm.state_code || undefined,
          credit_limit: party.credit_limit,
          default_discount_percent: party.default_discount_percent,
          opening_balance: party.outstanding_balance,
          reg_no: party.medical_reg_no || undefined,
          is_active: party.is_active ?? true,
          meta: {
            credit_period_days: party.credit_period_days,
            clinic_name: party.clinic_name,
            age: party.age,
            gender: party.gender,
          },
        },
        { id: editingParty?.id ?? undefined, key: masterWriteKey("party") }
      );
      const server = reply.raw ?? {};
      party.id = String(reply.id);
      if (typeof server.name === "string") party.name = server.name;
      if (typeof server.phone === "string") party.phone = server.phone;
      if (typeof server.gstin === "string") party.gstin = server.gstin;
      if (typeof server.address === "string") party.address = server.address;
      if (typeof server.state_code === "string") party.state_code = server.state_code;
      if (typeof server.reg_no === "string") party.medical_reg_no = server.reg_no;
      if (server.credit_limit !== undefined && server.credit_limit !== null) {
        party.credit_limit = Number(server.credit_limit);
      }
      if (server.default_discount_percent !== undefined && server.default_discount_percent !== null) {
        party.default_discount_percent = Number(server.default_discount_percent);
      }
      if (server.current_balance !== undefined && server.current_balance !== null) {
        party.outstanding_balance = Number(server.current_balance);
      }
      party.is_active = server.is_active !== false;
    } catch (err: any) {
      showNotification(err?.message || "The server refused the party", "error");
      return;
    }

    await partiesStore.upsertParty(party);
    showNotification(`Party "${party.name}" saved successfully`);
    setIsPartyModalOpen(false);
    setEditingParty(null);
    loadData();
  };

  // Save Discount Rule
  const handleSaveDiscountRule = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!discForm.name || !discForm.rule_type) {
      showNotification("Rule Name is required", "error");
      return;
    }

    const isEditing = Boolean(discForm.rule_id);
    const rule: DiscountRule = {
      rule_id: discForm.rule_id || `disc_${Date.now()}`,
      name: discForm.name,
      rule_type: discForm.rule_type as "percentage" | "buy_x_get_y" | "customer_type",
      discount_percent: Number(discForm.discount_percent) || 0,
      min_quantity: Number(discForm.min_quantity) || 1,
      free_quantity: Number(discForm.free_quantity) || 0,
      is_active: discForm.is_active ?? true,
    };

    try {
      await discountSchemaEngine.registerRule(rule);
    } catch (err) {
      showNotification(err instanceof Error ? err.message : "Failed to save discount schema", "error");
      return;
    }
    showNotification(`Discount schema "${rule.name}" ${isEditing ? "updated" : "added"}`);
    setIsDiscountModalOpen(false);
    loadData();
  };

  const handleToggleDiscountRule = async (rule: DiscountRule) => {
    try {
      await discountSchemaEngine.registerRule({ ...rule, is_active: !rule.is_active });
    } catch (err) {
      showNotification(err instanceof Error ? err.message : "Failed to change discount schema", "error");
      return;
    }
    showNotification(`Discount schema "${rule.name}" ${rule.is_active ? "disabled" : "enabled"}`);
    loadData();
  };

  const handleDeleteDiscountRule = async (rule: DiscountRule) => {
    if (confirm(`Are you sure you want to delete discount schema "${rule.name}"?`)) {
      try {
        await discountSchemaEngine.deleteRule(rule.rule_id);
        showNotification(`Discount schema "${rule.name}" deleted successfully`);
        await loadData();
      } catch {
        showNotification("Failed to delete discount schema", "error");
      }
    }
  };

  const meta = tabMeta(activeTab);

  // The search box and the type filter speak about one tab at a time.
  const previousTab = useRef(activeTab);
  useEffect(() => {
    if (previousTab.current !== activeTab) {
      previousTab.current = activeTab;
      setSearchQuery("");
    }
    try {
      prefs.set(lastTabPref(), activeTab);
    } catch {
      // A locked-down webview can refuse storage; the URL still carries the tab.
    }
  }, [activeTab]);

  // /masters on its own, or a slug that names no tab, opens the counter's last tab.
  useEffect(() => {
    if (!routedTab) navigate(`/masters/${tabMeta(fallbackTab).slug}`, { replace: true });
  }, [routedTab, fallbackTab, navigate]);

  // Doctor and patient are pharmacy parties; other stores never see those filters.
  const clinical = isClinicalSupported(companySettingsService.getSettings()?.store_type);
  const partyFilterOptions = clinical
    ? (["all", "customer", "supplier", "doctor", "patient"] as const)
    : (["all", "customer", "supplier"] as const);
  useEffect(() => {
    if (!clinical && (partyTypeFilter === "doctor" || partyTypeFilter === "patient")) setPartyTypeFilter("all");
  }, [clinical, partyTypeFilter]);

  const counts: Record<MastersTab, number | null> = isLoaded
    ? {
        products: serverTotals.products ?? productPages.total,
        batches: serverTotals.batches ?? batchPages.total,
        parties: serverTotals.parties ?? parties.length,
        discounts: discountRules.length,
        units: units.length,
        charge_heads: chargeHeads.length,
      }
    : { products: null, batches: null, parties: null, discounts: null, units: null, charge_heads: null };

  const tabItems: TabItem<MastersTab>[] = MASTERS_TABS.map((t) => ({
    id: t.id,
    label: t.label,
    icon: t.icon,
    count: counts[t.id],
    hint: shortcutLabel(t.shortcut, "masters"),
  }));

  const importEntityForTab = () =>
    activeTab === "products"
      ? "items"
      : activeTab === "batches"
      ? "batches"
      : activeTab === "parties"
      ? "customers"
      : activeTab === "units"
      ? "units"
      : "discount_schemas";

  const exportEntityForTab = () =>
    activeTab === "products"
      ? "items"
      : activeTab === "batches"
      ? "batches"
      : activeTab === "parties"
      ? "customers"
      : activeTab === "units"
      ? "units"
      : "discount_schemas";

  const openAddProduct = () => {
    if (!counterSessionService.allowsMaster("add_product")) {
      showNotification("This counter is not allowed to add products", "error");
      return;
    }
    setEditingProduct(null);
    setProdForm({
      name: "",
      barcode: generateBarcode(),
      hsn_sac_code: "30049099",
      mrp: 0,
      sel_rate: 0,
      ptr: 0,
      pts: 0,
      gst_percent: DEFAULT_GST,
      units_per_pack: 1,
      generic_name: "",
      rack_location: "",
      shelf_location: "",
      reorder_level: 10,
      current_stock: 0,
      is_active: true,
    });
    setIsProductModalOpen(true);
  };

  const holdForBatchForm = async (): Promise<boolean> => {
    try {
      const [allProducts, allBatches] = await Promise.all([
        productsStore.getAllProducts(),
        productsStore.getAllBatches(),
      ]);
      setProducts(allProducts);
      setBatches(allBatches);
      return true;
    } catch (err: any) {
      showNotification(err?.message || "The product list could not be read", "error");
      return false;
    }
  };

  const openEditBatch = async (batch: ProductBatch) => {
    if (!(await holdForBatchForm())) return;
    setEditingBatch(batch);
    setBatchForm({ ...batch });
    setIsBatchModalOpen(true);
  };

  const openAddBatch = async () => {
    if (!counterSessionService.allowsMaster("add_batch")) {
      showNotification("This counter is not allowed to add batches", "error");
      return;
    }
    setEditingBatch(null);
    setBatchForm({
      product_id: selectedProductIdForBatches || "",
      batch_no: "",
      expiry_date: "",
      stock_qty: 0,
      mrp: 0,
      purchase_rate: 0,
      selling_rate: 0,
      rack_location: "",
      shelf_location: "",
    });
    if (await holdForBatchForm()) setIsBatchModalOpen(true);
  };

  const openAddParty = () => {
    setEditingParty(null);
    setPartyForm({
      type: partyTypeFilter === "all" ? "customer" : partyTypeFilter,
      name: "",
      phone: "",
      gstin: "",
      address: "",
      credit_limit: 5000,
      credit_period_days: 30,
      is_active: true,
    });
    setIsPartyModalOpen(true);
  };

  const openAddDiscount = () => {
    setDiscForm({
      name: "Bulk Tablet 10% Off",
      rule_type: "percentage",
      discount_percent: 10,
      min_quantity: 5,
      is_active: true,
    });
    setIsDiscountModalOpen(true);
  };

  const openAddUnit = () => {
    setEditingUnit(null);
    setUnitForm({
      name: "",
      symbol: "",
      precision: 0,
      is_active: true,
    });
    setIsUnitModalOpen(true);
  };

  const openAddChargeHead = () => {
    setEditingChargeHead(null);
    setChargeHeadForm({
      name: "",
      code: "",
      sac_code: "",
      ledger_type: "expense",
      gst_percent: 0,
      include_in_assessable: false,
      default_treatment: "add_to_cost",
      default_spread_method: "value",
      default_itc_eligibility: "eligible",
      allowed_sign: "positive",
      is_active: true,
    });
    setIsChargeHeadModalOpen(true);
  };

  const addActions: Record<MastersTab, () => void> = {
    products: openAddProduct,
    batches: openAddBatch,
    parties: openAddParty,
    discounts: openAddDiscount,
    units: openAddUnit,
    charge_heads: openAddChargeHead,
  };

  // Alt+1..6 jump to a tab, Ctrl+] / Ctrl+[ step through them — only while no dialog owns the keys.
  const anyDialogOpen =
    isProductModalOpen ||
    isBatchModalOpen ||
    isPartyModalOpen ||
    isDiscountModalOpen ||
    isUnitModalOpen ||
    isChargeHeadModalOpen ||
    Boolean(unitReassign) ||
    Boolean(chargeHeadReassign) ||
    Boolean(labelBatch) ||
    Boolean(importEntityId) ||
    Boolean(exportEntityId) ||
    Boolean(ledgerParty);
  const dialogOpenRef = useRef(anyDialogOpen);
  dialogOpenRef.current = anyDialogOpen;
  const activeTabRef = useRef(activeTab);
  activeTabRef.current = activeTab;
  const setActiveTabRef = useRef(setActiveTab);
  setActiveTabRef.current = setActiveTab;

  useEffect(() => {
    const go = (index: number) => () => {
      const tab = MASTERS_TABS[(index + MASTERS_TABS.length) % MASTERS_TABS.length];
      setActiveTabRef.current(tab.id);
      return true;
    };
    const step = (delta: number) => () => {
      const current = MASTERS_TABS.findIndex((t) => t.id === activeTabRef.current);
      return go(current + delta)();
    };
    const uninstall = shortcutDispatcher.install();
    const unregister = shortcutDispatcher.register({
      id: "masters-tabs",
      scope: "masters",
      isActive: () => !dialogOpenRef.current,
      handlers: {
        mastersTab1: go(0),
        mastersTab2: go(1),
        mastersTab3: go(2),
        mastersTab4: go(3),
        mastersTab5: go(4),
        mastersTab6: go(5),
        mastersTabNext: step(1),
        mastersTabPrev: step(-1),
      },
    });
    return () => {
      unregister();
      uninstall();
    };
  }, []);

  const secondaryBtn =
    "flex items-center gap-1.5 rounded border border-line bg-surface px-3 py-2 text-sm font-semibold text-ink shadow-xs hover:bg-canvas focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent cursor-pointer transition-colors";

  return (
    <div className="flex h-full flex-col gap-4">
      {/* Toast Alert */}
      {notification && (
        <div
          className={`fixed bottom-32 right-4 z-[100] flex items-center gap-2 rounded-lg border px-4 py-2.5 shadow-lg text-sm transition-colors ${
            notification.type === "success"
              ? "border-ok-line bg-ok-bg text-ok"
              : "border-danger-line bg-danger-bg text-danger"
          }`}
        >
          {notification.type === "success" ? <CheckCircle className="h-4 w-4 text-ok" /> : <AlertCircle className="h-4 w-4 text-danger" />}
          <span className="font-medium">{notification.message}</span>
        </div>
      )}

      {/* Header: what this screen is, and the import/export menu */}
      <div className="page-bar flex items-center justify-between gap-4">
        <div className="flex min-w-0 items-center gap-3">
          <div className="flex h-7 w-7 shrink-0 items-center justify-center rounded bg-accent-soft text-accent">
            <Database className="h-5 w-5" aria-hidden="true" />
          </div>
          <div className="min-w-0">
            <h1 className="truncate text-lg font-semibold text-ink">Master Data Management</h1>
            <p className="mt-0.5 text-xs text-ink-2">Products, barcodes, batches, parties, and discount schemas</p>
          </div>
        </div>
        <MenuButton
          label="Import / Export"
          icon={ArrowDownUp}
          items={[
            { id: "import", label: "Import Wizard (Excel/CSV)", icon: Upload, onSelect: () => setImportEntityId(importEntityForTab()) },
            { id: "export", label: "Export", icon: Download, onSelect: () => setExportEntityId(exportEntityForTab()) },
          ]}
        />
      </div>

      {/* Tabs, toolbar and table share one card so the tabs read as the table's sections */}
      <div className="flex min-h-0 flex-1 flex-col overflow-hidden rounded border border-line bg-surface shadow-xs">
        <TabBar
          idPrefix="masters"
          ariaLabel="Master data"
          tabs={tabItems}
          activeId={activeTab}
          onChange={setActiveTab}
          sticky
          className="rounded-t-card"
        />

        {/* Toolbar: search and filters on the left, this tab's actions on the right */}
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-line px-4 py-3">
          <div className="flex min-w-0 flex-1 items-center gap-3">
            <div className="relative w-full max-w-md flex-1">
              <Search className="absolute left-3 top-2.5 h-4 w-4 text-ink-2" aria-hidden="true" />
              <input
                type="search"
                aria-label={`Search ${meta.searchNoun}`}
                placeholder={`Search ${meta.searchNoun}...`}
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                className="w-full rounded-input border border-line bg-surface py-2 pl-9 pr-3 text-sm text-ink placeholder-ink-3 shadow-2xs focus:border-accent focus:outline-none focus:ring-1 focus:ring-accent"
              />
            </div>

            {activeTab === "batches" && (
              <BatchProductFilter value={selectedProductIdForBatches} onChange={setSelectedProductIdForBatches} />
            )}

            {activeTab === "parties" && (
              <div role="group" aria-label="Filter parties by type" className="flex rounded border border-line bg-canvas p-0.5 text-xs">
                {partyFilterOptions.map((t) => (
                  <button
                    key={t}
                    type="button"
                    aria-pressed={partyTypeFilter === t}
                    onClick={() => setPartyTypeFilter(t)}
                    className={`rounded px-2.5 py-1 capitalize transition-colors font-semibold focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent ${
                      partyTypeFilter === t ? "bg-surface text-accent shadow-xs border border-line" : "text-ink-2 hover:text-ink"
                    }`}
                  >
                    {t}
                  </button>
                ))}
              </div>
            )}
          </div>

          <div className="flex shrink-0 items-center gap-2">
            {activeTab === "products" && (
              <button type="button" onClick={() => setImportEntityId("items")} className={secondaryBtn}>
                <Upload className="h-3.5 w-3.5 text-accent" aria-hidden="true" />
                <span>Import Products</span>
              </button>
            )}
            {activeTab === "products" && canEditProducts && (
              <button
                type="button"
                aria-pressed={sheetOn}
                onClick={() => setSheetOn((on) => !on)}
                className={`${secondaryBtn} ${sheetOn ? "!border-accent !bg-accent-soft !text-accent" : ""}`}
                title="Type straight into the table; each cell saves as you leave it"
              >
                <TableProperties className="h-3.5 w-3.5" aria-hidden="true" />
                <span>Edit in table</span>
              </button>
            )}
            {activeTab === "batches" && (
              <button type="button" onClick={() => setImportEntityId("batches")} className={secondaryBtn}>
                <Upload className="h-3.5 w-3.5 text-accent" aria-hidden="true" />
                <span>Import Batches</span>
              </button>
            )}
            {activeTab === "parties" && (
              <button
                type="button"
                onClick={() =>
                  setImportEntityId(
                    partyTypeFilter === "supplier"
                      ? "suppliers"
                      : partyTypeFilter === "doctor"
                      ? "doctors"
                      : partyTypeFilter === "patient"
                      ? "patients"
                      : "customers"
                  )
                }
                className={secondaryBtn}
              >
                <Upload className="h-3.5 w-3.5 text-accent" aria-hidden="true" />
                <span>Import Parties</span>
              </button>
            )}
            {activeTab === "units" && (
              <>
                <button type="button" onClick={() => setImportEntityId("units")} className={secondaryBtn}>
                  <Upload className="h-3.5 w-3.5 text-accent" aria-hidden="true" />
                  <span>Import Units</span>
                </button>
                <button
                  type="button"
                  onClick={handleResetUnits}
                  className={secondaryBtn}
                  title="Restore missing default units and remove unused custom units"
                >
                  <RefreshCw className="h-3.5 w-3.5 text-accent" aria-hidden="true" />
                  <span>Reset to Defaults</span>
                </button>
              </>
            )}
            {activeTab === "charge_heads" && (
              <button
                type="button"
                onClick={handleResetChargeHeads}
                className={secondaryBtn}
                title="Restore missing default charge heads and remove unused custom heads"
              >
                <RefreshCw className="h-3.5 w-3.5 text-accent" aria-hidden="true" />
                <span>Reset to Defaults</span>
              </button>
            )}
            {canAdd && (
              <button
                type="button"
                onClick={addActions[activeTab]}
                className="flex items-center gap-1.5 rounded bg-accent px-4 py-2 text-sm font-semibold text-accent-ink shadow-xs transition-colors hover:bg-accent-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-offset-2 cursor-pointer"
              >
                <Plus className="h-4 w-4" aria-hidden="true" />
                <span>{meta.addLabel}</span>
              </button>
            )}
          </div>
        </div>

      {/* Main Content Tables */}
      <div {...tabPanelProps("masters", activeTab)} ref={tablePanelRef} onScroll={handleTableScroll} tabIndex={-1} className="min-h-0 flex-1 overflow-auto focus:outline-none">
        {activeTab === "products" && (
          <table
            className="app-sheet w-full text-left text-xs text-ink-2"
            onKeyDownCapture={sheet ? handleSheetKey : undefined}
          >
            <thead className="sticky top-0 bg-canvas text-xs font-semibold text-ink-2 border-b border-line">
              <tr>
                <th className="px-4 py-3">Product Name</th>
                <th className="px-4 py-3">Barcode</th>
                <th className="px-4 py-3">HSN Code</th>
                <th className="px-4 py-3 text-right">MRP (₹)</th>
                <th className="px-4 py-3 text-right">Sel Rate (₹)</th>
                <th className="px-4 py-3 text-right">GST %</th>
                <th className="px-4 py-3">Location</th>
                <th className="px-4 py-3 text-center">Status</th>
                <th className="px-4 py-3 text-center">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-line/50 font-sans">
              {productPages.rows.length === 0 && !productPages.error ? (
                <StateRow
                  colSpan={9}
                  loading={productPages.loading}
                  noun={tabMeta("products").searchNoun}
                  message={tabMeta("products").emptyMessage}
                  filtered={searchQuery !== ""}
                  addLabel={canAdd ? tabMeta("products").addLabel : undefined}
                  onAdd={addActions.products}
                />
              ) : (
                productPages.rows.map((p) => (
                  <tr key={p.id} className="hover:bg-canvas transition-colors">
                    <td className="px-4 py-2.5 font-medium text-ink">
                      <div className="flex items-center gap-1.5">
                        {sheet ? cell(p, "name", p.name, "Product name", "w-full min-w-48 font-sans") : p.name}
                        {p.sync_state === "pending" && (
                          <span
                            className="inline-flex shrink-0 items-center rounded-full bg-warn-bg px-1.5 py-0.5 text-xs font-semibold text-warn"
                            title="Created offline — waiting to sync to the server"
                          >
                            Waiting to sync
                          </span>
                        )}
                      </div>
                      {p.generic_name && (
                        <div className="text-xs text-ink-2 italic">{p.generic_name}</div>
                      )}
                    </td>
                    <td className="px-4 py-2.5 font-mono tabular-nums text-ink-2">{sheet ? cell(p, "barcode", p.barcode || "", "Barcode", "w-36") : p.barcode || "—"}</td>
                    <td className="px-4 py-2.5 font-mono tabular-nums text-ink-2">{sheet ? cell(p, "hsn_sac_code", p.hsn_sac_code || "", "HSN code", "w-24") : p.hsn_sac_code || "—"}</td>
                    <td className="px-4 py-2.5 text-right font-mono tabular-nums font-medium text-ink">{sheet ? cell(p, "mrp", (p.mrp ?? 0).toFixed(2), "MRP", "w-24 text-right") : formatINR((p.mrp ?? 0))}</td>
                    <td className="px-4 py-2.5 text-right font-mono tabular-nums font-semibold text-accent">{sheet ? cell(p, "sel_rate", (p.sel_rate ?? 0).toFixed(2), "Selling rate", "w-24 text-right") : formatINR((p.sel_rate ?? 0))}</td>
                    <td className="px-4 py-2.5 text-right font-mono tabular-nums text-ink-2">
                      {sheet ? (
                        <GstSelect
                          data-enter-cell=""
                          aria-label={`GST % for ${p.name}`}
                          value={p.gst_percent ?? 0}
                          onChange={(rate) => void saveProductCell(p, "gst_percent", String(rate))}
                          className="rounded border border-line bg-surface px-1 py-1 font-mono text-xs text-ink focus:border-accent focus:outline-none focus:ring-2 focus:ring-accent"
                        />
                      ) : (
                        `${p.gst_percent ?? 0}%`
                      )}
                    </td>
                    <td className="px-4 py-2.5 text-ink-2">
                      {sheet
                        ? cell(p, "location", [p.rack_location, p.shelf_location].filter(Boolean).join(" / "), "Location (rack / shelf)", "w-28")
                        : p.rack_location ? `${p.rack_location} / ${p.shelf_location || ""}` : "—"}
                    </td>
                    <td className="px-4 py-2.5 text-center">
                      <span
                        className={`inline-flex rounded-full px-2 py-0.5 text-xs font-semibold ${
                          p.is_active ? "bg-accent-soft text-accent" : "bg-canvas text-ink-2"
                        }`}
                      >
                        {p.is_active ? "Active" : "Inactive"}
                      </span>
                    </td>
                    <td className="px-4 py-2.5 text-center">
                      {canEditProducts && (
                        <button
                          onClick={() => {
                            setEditingProduct(p);
                            setProdForm({ ...p });
                            setIsProductModalOpen(true);
                          }}
                          className="rounded p-1 text-ink-2 hover:bg-canvas hover:text-accent transition-colors"
                          title="Edit Product"
                        >
                          <Edit2 className="h-4 w-4" />
                        </button>
                      )}
                      {canDeleteProducts && (
                        <button
                          onClick={() => handleDeactivateProduct(p)}
                          className="rounded p-1 text-ink-2 hover:bg-danger-bg hover:text-danger transition-colors"
                          title="Deactivate Product"
                        >
                          <Trash2 className="h-4 w-4" />
                        </button>
                      )}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        )}

        {tableRows > 0 && (
          <div className="flex items-center justify-center gap-3 border-t border-line px-4 py-3 text-xs text-ink-2">
            <span className="tabular-nums">
              Showing {tableWindow.count.toLocaleString("en-IN")} of {tableRows.toLocaleString("en-IN")}
            </span>
            {tableWindow.hasMore && (
              <button type="button" onClick={tableWindow.showMore} className={secondaryBtn}>Load more</button>
            )}
          </div>
        )}

        {activeTab === "batches" && (
          <table className="app-sheet w-full text-left text-xs text-ink-2">
            <thead className="sticky top-0 bg-canvas text-xs font-semibold text-ink-2 border-b border-line">
              <tr>
                <th className="px-4 py-3">Product</th>
                <th className="px-4 py-3">Batch No</th>
                <th className="px-4 py-3">Expiry Date</th>
                <th className="px-4 py-3 text-right">Stock Qty</th>
                <th className="px-4 py-3 text-right">Cost Rate (₹)</th>
                <th className="px-4 py-3 text-right">Selling Rate (₹)</th>
                <th className="px-4 py-3 text-right">MRP (₹)</th>
                <th className="px-4 py-3 text-center">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-line/50 font-sans">
              {batchPages.rows.length === 0 && !batchPages.error ? (
                <StateRow
                  colSpan={8}
                  loading={batchPages.loading}
                  noun={tabMeta("batches").searchNoun}
                  message={tabMeta("batches").emptyMessage}
                  filtered={searchQuery !== "" || selectedProductIdForBatches !== ""}
                  addLabel={canAdd ? tabMeta("batches").addLabel : undefined}
                  onAdd={addActions.batches}
                />
              ) : (
                batchPages.rows.map((b) => {
                  const expired = isBatchExpired(b.expiry_date);
                  const expiringSoon = !expired && isBatchExpiringSoon(b.expiry_date);
                  const negativeStock = Number(b.stock_qty) < 0;
                  return (
                    <tr key={b.id} className="hover:bg-canvas transition-colors">
                      <td className="px-4 py-2.5 font-medium text-ink">
                        {b.product_name || b.product_id}
                      </td>
                      <td className="px-4 py-2.5 font-mono font-semibold text-ink">{b.batch_no}</td>
                      <td className="px-4 py-2.5 font-mono tabular-nums">
                        <span
                          title={b.expiry_date}
                          className={`inline-block rounded-full px-2 py-0.5 text-xs font-semibold ${
                            expired
                              ? "bg-danger-bg text-danger"
                              : expiringSoon
                              ? "bg-warn-bg text-warn"
                              : "bg-canvas text-ink-2"
                          }`}
                        >
                          {formatExpiryDisplay(b.expiry_date)}
                          {expired ? " · expired" : ""}
                        </span>
                      </td>
                      <td
                        className={`px-4 py-2.5 text-right font-mono tabular-nums font-semibold ${
                          negativeStock ? "text-danger" : "text-ink"
                        }`}
                      >
                        {formatStock(b.stock_qty, b.units_per_pack || b.product_units_per_pack)}
                        {negativeStock ? " ↓" : ""}
                      </td>
                      <td className="px-4 py-2.5 text-right font-mono tabular-nums text-ink-2">
                        {b.purchase_rate ? `₹${b.purchase_rate.toFixed(2)}` : "—"}
                      </td>
                      <td className="px-4 py-2.5 text-right font-mono tabular-nums font-medium text-accent">
                        {b.selling_rate ? `₹${b.selling_rate.toFixed(2)}` : "—"}
                      </td>
                      <td className="px-4 py-2.5 text-right font-mono tabular-nums text-ink">
                        {b.mrp ? `₹${b.mrp.toFixed(2)}` : "—"}
                      </td>
                      <td className="px-4 py-2.5 text-center">
                        <button
                          onClick={() =>
                            setLabelBatch({ batch: b, productName: b.product_name || b.product_id })
                          }
                          className="rounded p-1 text-ink-2 hover:bg-canvas hover:text-accent transition-colors"
                          title="Print Barcode Labels"
                        >
                          <Printer className="h-4 w-4" />
                        </button>
                        {canEditBatches && (
                          <button
                            onClick={() => void openEditBatch(b)}
                            className="rounded p-1 text-ink-2 hover:bg-canvas hover:text-accent transition-colors"
                          >
                            <Edit2 className="h-4 w-4" />
                          </button>
                        )}
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        )}

        {pagedTable && (pagedTable.rows.length > 0 || pagedTable.error) && (
          <div className="flex items-center justify-center gap-3 border-t border-line px-4 py-3 text-xs text-ink-2">
            {pagedTable.error ? (
              <>
                <span role="alert" className="text-danger">{pagedTable.error}</span>
                <button type="button" onClick={pagedTable.refresh} className={secondaryBtn}>Retry</button>
              </>
            ) : (
              <>
                <span className="tabular-nums">
                  Showing {pagedTable.rows.length.toLocaleString("en-IN")} of {pagedTable.total.toLocaleString("en-IN")}
                </span>
                {pagedTable.hasMore && (
                  <button type="button" onClick={pagedTable.loadMore} disabled={pagedTable.loading} className={secondaryBtn}>
                    {pagedTable.loading ? "Loading…" : "Load more"}
                  </button>
                )}
              </>
            )}
          </div>
        )}

        {activeTab === "parties" && (
          <table className="app-sheet w-full text-left text-xs text-ink-2">
            <thead className="sticky top-0 bg-canvas text-xs font-semibold text-ink-2 border-b border-line">
              <tr>
                <th className="px-4 py-3">Party Name</th>
                <th className="px-4 py-3">Type</th>
                <th className="px-4 py-3">Phone</th>
                <th className="px-4 py-3">GSTIN / Reg No</th>
                <th className="px-4 py-3 text-right">Outstanding (₹)</th>
                <th className="px-4 py-3 text-right">Credit Limit (₹)</th>
                <th className="px-4 py-3 text-center">Status</th>
                <th className="px-4 py-3 text-center">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-line/50 font-sans">
              {!isLoaded || filteredParties.length === 0 ? (
                <StateRow
                  colSpan={8}
                  loading={!isLoaded}
                  noun={tabMeta("parties").searchNoun}
                  message={tabMeta("parties").emptyMessage}
                  filtered={searchQuery !== "" || partyTypeFilter !== "all"}
                  addLabel={tabMeta("parties").addLabel}
                  onAdd={addActions.parties}
                />
              ) : (
                filteredParties.slice(0, tableWindow.count).map((pty) => {
                  const hasLedger = pty.type === "customer" || pty.type === "supplier";
                  return (
                  <tr
                    key={pty.id}
                    onClick={() => hasLedger && setLedgerParty(pty)}
                    title={hasLedger ? "Open ledger statement" : undefined}
                    className={`transition-colors hover:bg-canvas ${hasLedger ? "cursor-pointer" : ""}`}
                  >
                    <td className="px-4 py-2.5 font-medium text-ink">
                      <div>{pty.name}</div>
                      {pty.address && <div className="text-xs text-ink-2 truncate max-w-xs">{pty.address}</div>}
                    </td>
                    <td className="px-4 py-2.5">
                      <span className="inline-block rounded-full bg-accent-soft px-2 py-0.5 text-xs font-semibold uppercase text-accent">
                        {pty.type}
                      </span>
                    </td>
                    <td className="px-4 py-2.5 font-mono tabular-nums text-ink-2">{pty.phone || "—"}</td>
                    <td className="px-4 py-2.5 font-mono tabular-nums text-ink-2">
                      {pty.gstin || pty.medical_reg_no || "—"}
                    </td>
                    <td className="px-4 py-2.5 text-right font-mono tabular-nums font-semibold text-danger">
                      {pty.outstanding_balance ? `₹${pty.outstanding_balance.toFixed(2)}` : "₹0.00"}
                    </td>
                    <td className="px-4 py-2.5 text-right font-mono tabular-nums text-ink-2">
                      {pty.credit_limit ? `₹${pty.credit_limit.toFixed(2)}` : "—"}
                    </td>
                    <td className="px-4 py-2.5 text-center">
                      <span
                        className={`inline-flex rounded-full px-2 py-0.5 text-xs font-semibold ${
                          pty.is_active !== false ? "bg-accent-soft text-accent" : "bg-canvas text-ink-2"
                        }`}
                      >
                        {pty.is_active !== false ? "Active" : "Inactive"}
                      </span>
                    </td>
                    <td className="px-4 py-2.5 text-center">
                      <div className="flex items-center justify-center gap-1">
                        {hasLedger && (
                          <button
                            onClick={(e) => {
                              e.stopPropagation();
                              setLedgerParty(pty);
                            }}
                            className="rounded p-1 text-ink-2 hover:bg-canvas hover:text-accent transition-colors"
                            title="View Ledger Statement"
                          >
                            <BookOpen className="h-4 w-4" />
                          </button>
                        )}
                        <button
                          onClick={(e) => {
                            e.stopPropagation();
                            setEditingParty(pty);
                            setPartyForm({ ...pty });
                            setIsPartyModalOpen(true);
                          }}
                          className="rounded p-1 text-ink-2 hover:bg-canvas hover:text-accent transition-colors"
                          title="Edit Party"
                        >
                          <Edit2 className="h-4 w-4" />
                        </button>
                      </div>
                    </td>
                  </tr>
                  );
                })
              )}
            </tbody>
          </table>
        )}

        {activeTab === "discounts" && (
          <table className="app-sheet w-full text-left text-xs text-ink-2">
            <thead className="sticky top-0 bg-canvas text-xs font-semibold text-ink-2 border-b border-line">
              <tr>
                <th className="px-4 py-3">Rule Name</th>
                <th className="px-4 py-3">Rule Type</th>
                <th className="px-4 py-3 text-right">Discount %</th>
                <th className="px-4 py-3 text-right">Min Qty</th>
                <th className="px-4 py-3 text-right">Free Qty</th>
                <th className="px-4 py-3 text-center">Status</th>
                <th className="px-4 py-3 text-center">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-line/50 font-sans">
              {!isLoaded || discountRules.length === 0 ? (
                <StateRow
                  colSpan={7}
                  loading={!isLoaded}
                  noun={tabMeta("discounts").searchNoun}
                  message={tabMeta("discounts").emptyMessage}
                  filtered={false}
                  addLabel={tabMeta("discounts").addLabel}
                  onAdd={addActions.discounts}
                />
              ) : (
                discountRules.map((rule) => (
                  <tr key={rule.rule_id} className="hover:bg-canvas transition-colors">
                    <td className="px-4 py-2.5 font-medium text-ink">{rule.name}</td>
                    <td className="px-4 py-2.5 capitalize text-ink-2">{rule.rule_type.replace(/_/g, " ")}</td>
                    <td className="px-4 py-2.5 text-right font-mono tabular-nums font-semibold text-accent">{rule.discount_percent}%</td>
                    <td className="px-4 py-2.5 text-right font-mono tabular-nums text-ink-2">{rule.min_quantity || "1"}</td>
                    <td className="px-4 py-2.5 text-right font-mono tabular-nums text-ink-2">{rule.free_quantity || "—"}</td>
                    <td className="px-4 py-2.5 text-center">
                      <span
                        className={`inline-flex rounded-full px-2 py-0.5 text-xs font-semibold ${
                          rule.is_active ? "bg-accent-soft text-accent" : "bg-canvas text-ink-2"
                        }`}
                      >
                        {rule.is_active ? "Active" : "Disabled"}
                      </span>
                    </td>
                    <td className="px-4 py-2.5 text-center">
                      <div className="flex items-center justify-center gap-1.5">
                        <button
                          onClick={() => {
                            setDiscForm({ ...rule });
                            setIsDiscountModalOpen(true);
                          }}
                          className="rounded p-1 text-ink-2 hover:bg-canvas hover:text-accent cursor-pointer transition-colors"
                          title="Edit Rule"
                        >
                          <Edit2 className="h-3.5 w-3.5" />
                        </button>
                        <button
                          onClick={() => handleToggleDiscountRule(rule)}
                          className={`rounded p-1 text-ink-2 hover:bg-canvas cursor-pointer transition-colors ${
                            rule.is_active ? "hover:text-warn" : "hover:text-accent"
                          }`}
                          title={rule.is_active ? "Disable Rule" : "Enable Rule"}
                        >
                          <PowerOff className="h-3.5 w-3.5" />
                        </button>
                        <button
                          onClick={() => handleDeleteDiscountRule(rule)}
                          className="rounded p-1 text-ink-2 hover:bg-canvas hover:text-danger cursor-pointer transition-colors"
                          title="Delete Rule"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        )}

        {activeTab === "units" && (
          <table className="app-sheet w-full text-left text-xs text-ink-2">
            <thead className="sticky top-0 bg-canvas text-xs font-semibold text-ink-2 border-b border-line">
              <tr>
                <th className="px-4 py-3">Unit Name</th>
                <th className="px-4 py-3">GST UQC / Symbol</th>
                <th className="px-4 py-3">Decimal Precision</th>
                <th className="px-4 py-3 text-center">Status</th>
                <th className="px-4 py-3 text-center">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-line/50 font-sans">
              {!isLoaded || filteredUnits.length === 0 ? (
                <StateRow
                  colSpan={5}
                  loading={!isLoaded}
                  noun={tabMeta("units").searchNoun}
                  message={tabMeta("units").emptyMessage}
                  filtered={searchQuery !== ""}
                  addLabel={tabMeta("units").addLabel}
                  onAdd={addActions.units}
                />
              ) : (
                filteredUnits.map((u) => (
                  <tr key={u.id} className="hover:bg-canvas transition-colors">
                    <td className="px-4 py-2.5 font-semibold text-ink">
                      <div className="flex items-center gap-2">
                        <div className="rounded bg-accent-soft/70 p-1 text-accent">
                          <Scale className="h-3.5 w-3.5" />
                        </div>
                        <span>{u.name}</span>
                      </div>
                    </td>
                    <td className="px-4 py-2.5 font-mono font-semibold text-accent">
                      <span className="rounded bg-accent-soft px-2 py-0.5 text-xs">
                        {u.symbol}
                      </span>
                    </td>
                    <td className="px-4 py-2.5 text-ink font-mono">
                      {!u.precision || u.precision === 0 ? (
                        <span className="text-ink-2">0 (Discrete / Count)</span>
                      ) : (
                        <span>{u.precision} decimal{(u.precision || 0) > 1 ? "s" : ""}</span>
                      )}
                    </td>
                    <td className="px-4 py-2.5 text-center">
                      <span
                        className={`inline-flex rounded-full px-2 py-0.5 text-xs font-semibold ${
                          u.is_active ? "bg-accent-soft text-accent" : "bg-canvas text-ink-2"
                        }`}
                      >
                        {u.is_active ? "Active" : "Inactive"}
                      </span>
                    </td>
                    <td className="px-4 py-2.5 text-center">
                      <div className="flex items-center justify-center gap-1.5">
                        <button
                          onClick={() => {
                            setEditingUnit(u);
                            setUnitForm({
                              name: u.name,
                              symbol: u.symbol,
                              precision: u.precision ?? 0,
                              is_active: u.is_active,
                            });
                            setIsUnitModalOpen(true);
                          }}
                          className="rounded p-1 text-ink-2 hover:bg-canvas hover:text-accent cursor-pointer transition-colors"
                          title="Edit Unit"
                        >
                          <Edit2 className="h-3.5 w-3.5" />
                        </button>
                        <button
                          onClick={() => handleDeleteUnit(u)}
                          className="rounded p-1 text-ink-2 hover:bg-canvas hover:text-danger cursor-pointer transition-colors"
                          title="Delete Unit"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        )}
        {activeTab === "charge_heads" && (
          <table className="app-sheet w-full text-left text-xs text-ink-2">
            <thead className="sticky top-0 bg-canvas text-xs font-semibold text-ink-2 border-b border-line">
              <tr>
                <th className="px-4 py-3">Charge Head</th>
                <th className="px-4 py-3">Ledger</th>
                <th className="px-4 py-3">SAC / HSN</th>
                <th className="px-4 py-3 text-right">GST %</th>
                <th className="px-4 py-3">Treatment</th>
                <th className="px-4 py-3">Spread By</th>
                <th className="px-4 py-3">ITC</th>
                <th className="px-4 py-3">Allowed Sign</th>
                <th className="px-4 py-3 text-center">Status</th>
                <th className="px-4 py-3 text-center">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-line/50 font-sans">
              {!isLoaded || filteredChargeHeads.length === 0 ? (
                <StateRow
                  colSpan={10}
                  loading={!isLoaded}
                  noun={tabMeta("charge_heads").searchNoun}
                  message={tabMeta("charge_heads").emptyMessage}
                  filtered={searchQuery !== ""}
                  addLabel={tabMeta("charge_heads").addLabel}
                  onAdd={addActions.charge_heads}
                />
              ) : (
                filteredChargeHeads.map((h) => (
                  <tr key={h.id} className="hover:bg-canvas transition-colors">
                    <td className="px-4 py-2.5 font-semibold text-ink">
                      <div className="flex items-center gap-2">
                        <div className="rounded bg-accent-soft/70 p-1 text-accent">
                          <Receipt className="h-3.5 w-3.5" />
                        </div>
                        <span>{h.name}</span>
                        <span className="rounded bg-canvas px-1.5 py-0.5 font-mono text-xs text-ink-2">
                          {h.code}
                        </span>
                      </div>
                    </td>
                    <td className="px-4 py-2.5">
                      <span
                        className={`inline-flex rounded-full px-2 py-0.5 text-xs font-semibold ${
                          h.ledger_type === "income"
                            ? "bg-ok-bg text-ok"
                            : "bg-warn-bg text-warn"
                        }`}
                      >
                        {CHARGE_LEDGER_LABELS[h.ledger_type] || h.ledger_type}
                      </span>
                    </td>
                    <td className="px-4 py-2.5 font-mono text-ink">
                      {h.sac_code || <span className="text-ink-2">996799 (default)</span>}
                    </td>
                    <td className="px-4 py-2.5 text-right text-ink">
                      {h.gst_percent ? `${h.gst_percent}%` : "—"}
                      {h.include_in_assessable && (
                        <div className="text-xs font-medium text-accent">In assessable value</div>
                      )}
                    </td>
                    <td className="px-4 py-2.5 text-ink">
                      {CHARGE_TREATMENT_LABELS[h.default_treatment] || h.default_treatment}
                    </td>
                    <td className="px-4 py-2.5 text-ink">
                      {CHARGE_SPREAD_LABELS[h.default_spread_method] || h.default_spread_method}
                    </td>
                    <td className="px-4 py-2.5 text-ink">
                      {CHARGE_ITC_LABELS[h.default_itc_eligibility] || h.default_itc_eligibility}
                    </td>
                    <td className="px-4 py-2.5 text-ink">
                      {CHARGE_SIGN_LABELS[h.allowed_sign] || h.allowed_sign}
                    </td>
                    <td className="px-4 py-2.5 text-center">
                      <span
                        className={`inline-flex rounded-full px-2 py-0.5 text-xs font-semibold ${
                          h.is_active ? "bg-accent-soft text-accent" : "bg-canvas text-ink-2"
                        }`}
                      >
                        {h.is_active ? "Active" : "Inactive"}
                      </span>
                    </td>
                    <td className="px-4 py-2.5 text-center">
                      <div className="flex items-center justify-center gap-1.5">
                        <button
                          onClick={() => {
                            setEditingChargeHead(h);
                            setChargeHeadForm({
                              name: h.name,
                              code: h.code,
                              sac_code: h.sac_code || "",
                              ledger_type: h.ledger_type,
                              gst_percent: h.gst_percent,
                              include_in_assessable: h.include_in_assessable,
                              default_treatment: h.default_treatment,
                              default_spread_method: h.default_spread_method,
                              default_itc_eligibility: h.default_itc_eligibility,
                              allowed_sign: h.allowed_sign,
                              is_active: h.is_active,
                            });
                            setIsChargeHeadModalOpen(true);
                          }}
                          className="rounded p-1 text-ink-2 hover:bg-canvas hover:text-accent cursor-pointer transition-colors"
                          title="Edit Charge Head"
                        >
                          <Edit2 className="h-3.5 w-3.5" />
                        </button>
                        <button
                          onClick={() => handleDeleteChargeHead(h)}
                          className="rounded p-1 text-ink-2 hover:bg-canvas hover:text-danger cursor-pointer transition-colors"
                          title="Delete Charge Head"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        )}
      </div>
      </div>

      {/* Product Modal */}
      {isProductModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-scrim p-4">
          <div className="w-full max-w-2xl rounded bg-surface p-6 shadow-2xl border border-line max-h-[90vh] overflow-y-auto">
            <div className="flex items-center justify-between border-b border-line pb-3">
              <h2 className="text-base font-semibold text-ink">
                {editingProduct ? "Edit Product" : "Add New Product"}
              </h2>
              <button
                onClick={() => setIsProductModalOpen(false)}
                className="text-ink-2 hover:text-ink transition-colors"
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            <form onSubmit={handleSaveProduct} className="mt-4 space-y-4">
              <div className="grid grid-cols-2 gap-4">
                <div>
                  <label className="block text-xs font-semibold text-ink-2">Product Name *</label>
                  <input
                    type="text"
                    required
                    value={prodForm.name || ""}
                    onChange={(e) => setProdForm({ ...prodForm, name: e.target.value })}
                    className="mt-1 w-full rounded-input border border-line bg-surface p-2 text-xs text-ink shadow-2xs focus:border-accent focus:outline-none focus:ring-1 focus:ring-accent"
                    placeholder="e.g. Paracetamol 650mg"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-ink-2">Barcode</label>
                  <input
                    type="text"
                    value={prodForm.barcode || ""}
                    onChange={(e) => setProdForm({ ...prodForm, barcode: e.target.value })}
                    className="mt-1 w-full rounded-input border border-line bg-surface p-2 text-xs font-mono tabular-nums text-ink shadow-2xs focus:border-accent focus:outline-none focus:ring-1 focus:ring-accent"
                    placeholder="Auto-generated if left empty"
                  />
                </div>
              </div>

              <div className="grid grid-cols-2 gap-4">
                <div>
                  <label className="block text-xs font-semibold text-ink-2">HSN / SAC Code</label>
                  <input
                    type="text"
                    value={prodForm.hsn_sac_code || ""}
                    onChange={(e) => setProdForm({ ...prodForm, hsn_sac_code: e.target.value })}
                    className="mt-1 w-full rounded-input border border-line bg-surface p-2 text-xs font-mono tabular-nums text-ink shadow-2xs focus:border-accent focus:outline-none focus:ring-1 focus:ring-accent"
                    placeholder="30049099"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-ink-2">GST Rate (%)</label>
                  <GstSelect
                    value={prodForm.gst_percent ?? DEFAULT_GST}
                    onChange={(rate) => setProdForm({ ...prodForm, gst_percent: rate })}
                    className="mt-1 w-full rounded-input border border-line bg-surface p-2 text-xs text-ink shadow-2xs focus:border-accent focus:outline-none"
                  />
                </div>
              </div>

              {/* Packaging Ratio & Units */}
              <div className="rounded border border-line bg-canvas p-3.5">
                <div className="text-xs font-semibold text-ink mb-2 flex items-center justify-between">
                  <div className="flex items-center gap-1.5">
                    <Scale className="h-3.5 w-3.5 text-accent" />
                    <span>Packaging Ratio & Unit of Measure</span>
                  </div>
                  <span className="text-xs text-ink-2 font-normal lowercase">
                    (Auto-creates units in Master if new)
                  </span>
                </div>
                <div className="flex items-center gap-2">
                  <div className="flex-1">
                    <span className="text-xs text-ink-2 font-semibold block mb-0.5">1 Parent Unit (Pack / Box)</span>
                    <UnitAutocompleteInput
                      value={prodForm.unit_name || ""}
                      onChange={(val) => setProdForm({ ...prodForm, unit_name: val })}
                      units={units}
                      placeholder="e.g. Strip, Box, Bottle"
                      className="w-full rounded-input border border-line bg-surface p-2 text-xs font-semibold text-ink shadow-2xs focus:border-accent focus:outline-none focus:ring-1 focus:ring-accent"
                    />
                  </div>
                  <span className="text-sm font-semibold text-ink-2 mt-4">=</span>
                  <div className="w-24">
                    <span className="text-xs text-accent font-semibold block mb-0.5">Contains Qty</span>
                    <input
                      type="number"
                      min="1"
                      value={prodForm.units_per_pack || 1}
                      onChange={(e) => setProdForm({ ...prodForm, units_per_pack: Math.max(1, Number(e.target.value) || 1) })}
                      className="w-full rounded-input border border-accent bg-surface p-2 text-xs font-mono font-semibold text-accent text-center shadow-2xs focus:border-accent focus:outline-none focus:ring-1 focus:ring-accent"
                    />
                  </div>
                  <div className="flex-1">
                    <span className="text-xs text-ink-2 font-semibold block mb-0.5">Base Unit (Loose / Sub-unit)</span>
                    <UnitAutocompleteInput
                      value={prodForm.sub_unit_name || ""}
                      onChange={(val) => setProdForm({ ...prodForm, sub_unit_name: val })}
                      units={units}
                      placeholder="e.g. Tabs, Piece, ml, g"
                      className="w-full rounded-input border border-line bg-surface p-2 text-xs font-semibold text-ink shadow-2xs focus:border-accent focus:outline-none focus:ring-1 focus:ring-accent"
                    />
                  </div>
                </div>
                <label className="mt-3 flex items-center gap-2 text-xs cursor-pointer select-none">
                  <input
                    type="checkbox"
                    checked={(prodForm.allow_loose_sale ?? ((prodForm.units_per_pack || 1) > 1)) && (prodForm.units_per_pack || 1) > 1}
                    disabled={(prodForm.units_per_pack || 1) <= 1}
                    onChange={(e) => setProdForm({ ...prodForm, allow_loose_sale: e.target.checked })}
                    className="h-3.5 w-3.5 rounded border-line text-accent focus:ring-accent"
                  />
                  <span className="font-semibold text-ink">Allow loose sale</span>
                  <span className="text-ink-2">
                    {(prodForm.units_per_pack || 1) <= 1
                      ? "Only whole packs can be sold when 1 pack = 1 unit"
                      : `Sell individual ${prodForm.sub_unit_name?.trim() || "units"} from an opened ${prodForm.unit_name?.trim() || "pack"}`}
                  </span>
                </label>
                <div className="mt-2 flex items-center gap-2 text-xs">
                  <label htmlFor="product-billing-unit" className="font-semibold text-ink">Billing unit</label>
                  <select
                    id="product-billing-unit"
                    value={prodForm.loose_only == null ? "" : prodForm.loose_only ? "loose" : "packs"}
                    disabled={(prodForm.units_per_pack || 1) <= 1 || prodForm.allow_loose_sale === false}
                    onChange={(e) =>
                      setProdForm({ ...prodForm, loose_only: e.target.value === "" ? null : e.target.value === "loose" })
                    }
                    className="rounded-input border border-line bg-surface p-1.5 text-xs text-ink shadow-2xs focus:border-accent focus:outline-none focus:ring-1 focus:ring-accent disabled:opacity-50"
                  >
                    <option value="">Store default</option>
                    <option value="loose">Loose only</option>
                    <option value="packs">Packs + loose</option>
                  </select>
                </div>
              </div>

              <div className="grid grid-cols-5 gap-4">
                <div>
                  <label className="block text-xs font-semibold text-ink-2">MRP (₹)</label>
                  <input
                    type="number"
                    step="0.01"
                    value={prodForm.mrp || ""}
                    onChange={(e) => setProdForm({ ...prodForm, mrp: Number(e.target.value) })}
                    className="mt-1 w-full rounded-input border border-line bg-surface p-2 text-xs font-mono tabular-nums font-medium text-ink shadow-2xs focus:border-accent focus:outline-none focus:ring-1 focus:ring-accent"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-ink-2">Selling Rate (₹)</label>
                  <input
                    type="number"
                    step="0.01"
                    value={prodForm.sel_rate || ""}
                    onChange={(e) => setProdForm({ ...prodForm, sel_rate: Number(e.target.value) })}
                    className="mt-1 w-full rounded-input border border-line bg-surface p-2 text-xs font-mono tabular-nums font-semibold text-accent shadow-2xs focus:border-accent focus:outline-none focus:ring-1 focus:ring-accent"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-ink-2">PTR (₹)</label>
                  <input
                    type="number"
                    step="0.01"
                    value={prodForm.ptr || ""}
                    onChange={(e) => setProdForm({ ...prodForm, ptr: Number(e.target.value) })}
                    className="mt-1 w-full rounded-input border border-line bg-surface p-2 text-xs font-mono tabular-nums text-ink-2 shadow-2xs focus:border-accent focus:outline-none focus:ring-1 focus:ring-accent"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-ink-2">PTS (₹)</label>
                  <input
                    type="number"
                    step="0.01"
                    value={prodForm.pts || ""}
                    onChange={(e) => setProdForm({ ...prodForm, pts: Number(e.target.value) })}
                    className="mt-1 w-full rounded-input border border-line bg-surface p-2 text-xs font-mono tabular-nums text-ink-2 shadow-2xs focus:border-accent focus:outline-none focus:ring-1 focus:ring-accent"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-ink-2">PTSS (₹)</label>
                  <input
                    type="number"
                    step="0.01"
                    value={prodForm.ptss || ""}
                    onChange={(e) => setProdForm({ ...prodForm, ptss: Number(e.target.value) })}
                    className="mt-1 w-full rounded-input border border-line bg-surface p-2 text-xs font-mono tabular-nums text-ink-2 shadow-2xs focus:border-accent focus:outline-none focus:ring-1 focus:ring-accent"
                  />
                </div>
              </div>

              <div className="grid grid-cols-3 gap-4">
                <div>
                  <label className="block text-xs font-semibold text-ink-2">Generic Composition</label>
                  <input
                    type="text"
                    value={prodForm.generic_name || ""}
                    onChange={(e) => setProdForm({ ...prodForm, generic_name: e.target.value })}
                    className="mt-1 w-full rounded-input border border-line bg-surface p-2 text-xs text-ink shadow-2xs focus:border-accent focus:outline-none focus:ring-1 focus:ring-accent"
                    placeholder="e.g. Paracetamol IP"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-ink-2" htmlFor="product-schedule">Drug Schedule</label>
                  <select
                    id="product-schedule"
                    value={prodForm.schedule_type || "NONE"}
                    onChange={(e) => setProdForm({ ...prodForm, schedule_type: e.target.value as ProductItem["schedule_type"] })}
                    className="mt-1 w-full rounded-input border border-line bg-surface p-2 text-xs text-ink shadow-2xs focus:border-accent focus:outline-none focus:ring-1 focus:ring-accent"
                  >
                    <option value="NONE">Not scheduled</option>
                    <option value="H">Schedule H</option>
                    <option value="H1">Schedule H1</option>
                    <option value="X">Schedule X</option>
                    <option value="G">Schedule G</option>
                  </select>
                </div>
                <div>
                  <label className="block text-xs font-semibold text-ink-2">Rack / Shelf</label>
                  <div className="flex gap-2 mt-1">
                    <input
                      type="text"
                      placeholder="Rack"
                      value={prodForm.rack_location || ""}
                      onChange={(e) => setProdForm({ ...prodForm, rack_location: e.target.value })}
                      className="w-1/2 rounded-input border border-line bg-surface p-2 text-xs text-ink shadow-2xs focus:border-accent focus:outline-none focus:ring-1 focus:ring-accent"
                    />
                    <input
                      type="text"
                      placeholder="Shelf"
                      value={prodForm.shelf_location || ""}
                      onChange={(e) => setProdForm({ ...prodForm, shelf_location: e.target.value })}
                      className="w-1/2 rounded-input border border-line bg-surface p-2 text-xs text-ink shadow-2xs focus:border-accent focus:outline-none focus:ring-1 focus:ring-accent"
                    />
                  </div>
                </div>
                <div>
                  <label className="block text-xs font-semibold text-ink-2">Reorder Level</label>
                  <input
                    type="number"
                    value={prodForm.reorder_level || 10}
                    onChange={(e) => setProdForm({ ...prodForm, reorder_level: Number(e.target.value) })}
                    className="mt-1 w-full rounded-input border border-line bg-surface p-2 text-xs font-mono tabular-nums text-ink shadow-2xs focus:border-accent focus:outline-none focus:ring-1 focus:ring-accent"
                  />
                </div>
              </div>

              {counterSessionService.allowsMaster("add_batch") && (
                <fieldset className="rounded border border-line bg-canvas p-3.5">
                  <legend className="px-1 text-xs font-semibold text-ink">
                    {editingProduct ? "Add a batch (optional)" : "Batch and stock (optional)"}
                  </legend>
                  {productBatches.length > 0 && (
                    <p className="mb-2 max-h-16 overflow-y-auto text-xs text-ink-2">
                      Already has:{" "}
                      <span className="font-mono">
                        {productBatches
                          .map((b) => `${b.batch_no} (${formatExpiryDisplay(b.expiry_date)}, ${formatStock(b.stock_qty, b.units_per_pack || prodForm.units_per_pack)})`)
                          .join(" · ")}
                      </span>
                    </p>
                  )}
                  <div className="grid grid-cols-3 gap-3">
                    {(
                      [
                        ["batchNo", "Batch number", "e.g. AB123"],
                        ["expiry", "Expiry (MM/YY)", "MM/YY"],
                        ["packs", "Packs in stock", "0"],
                        ...((prodForm.units_per_pack || 1) > 1
                          ? ([["loose", `Loose ${prodForm.sub_unit_name?.trim() || "units"}`, "0"]] as const)
                          : []),
                      ] as const
                    ).map(([key, label, placeholder]) => (
                      <label key={key} className="block text-xs font-semibold text-ink-2">
                        {label}
                        <input
                          type="text"
                          inputMode={key === "packs" ? "decimal" : key === "loose" ? "numeric" : "text"}
                          value={openingBatch[key]}
                          placeholder={placeholder}
                          onChange={(e) => setOpeningBatch({ ...openingBatch, [key]: e.target.value })}
                          className={`mt-1 w-full rounded-input border border-line bg-surface p-2 text-xs font-mono tabular-nums text-ink shadow-2xs focus:border-accent focus:outline-none focus:ring-1 focus:ring-accent ${key === "batchNo" ? "uppercase" : ""}`}
                        />
                      </label>
                    ))}
                    {(
                      [
                        ["purchaseRate", "Purchase rate (₹)", "rate"],
                        ["margin", "Margin (%)", "margin"],
                      ] as const
                    ).map(([key, label, shown]) => (
                      <label key={key} className="block text-xs font-semibold text-ink-2">
                        {label}
                        <input
                          type="number"
                          step="any"
                          min="0"
                          value={openingBatchRate(openingBatch, prodForm, openingBatchPricing())[shown]}
                          onChange={(e) =>
                            setOpeningBatch({
                              ...openingBatch,
                              // One drives the other: typing either lets go of what was typed in the other.
                              purchaseRate: key === "purchaseRate" ? e.target.value : null,
                              // Clearing the margin hands the rate back to the product's cost or default.
                              margin: key === "margin" && e.target.value !== "" ? e.target.value : null,
                            })
                          }
                          className="mt-1 w-full rounded-input border border-line bg-surface p-2 text-xs font-mono tabular-nums text-ink shadow-2xs focus:border-accent focus:outline-none focus:ring-1 focus:ring-accent"
                        />
                      </label>
                    ))}
                  </div>
                  <p className="mt-2 text-xs text-ink-2">
                    MRP and selling rate are taken from above. This adds stock now, so do not enter the same packs again as a
                    purchase.
                  </p>
                </fieldset>
              )}

              <div className="flex justify-end gap-3 pt-3 border-t border-line">
                <button
                  type="button"
                  onClick={() => setIsProductModalOpen(false)}
                  className="rounded px-4 py-2 text-xs font-semibold text-ink-2 hover:bg-canvas transition-colors"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className="rounded bg-accent px-4 py-2 text-xs font-semibold text-accent-ink hover:bg-accent-hover shadow-xs cursor-pointer transition-colors"
                >
                  Save Product
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Shared Batch Modal */}
      <BatchFormModal
        isOpen={isBatchModalOpen}
        mode="masters"
        product={
          batchForm.product_id
            ? products.find((p) => String(p.id) === String(batchForm.product_id)) || null
            : null
        }
        products={products}
        existingBatches={batches}
        editingBatch={editingBatch}
        onClose={() => {
          setIsBatchModalOpen(false);
          setEditingBatch(null);
        }}
        onSubmit={handleSubmitSharedBatch}
      />

      {/* Party Modal */}
      {isPartyModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-scrim p-4">
          <div className="w-full max-w-lg rounded bg-surface p-6 shadow-2xl border border-line">
            <div className="flex items-center justify-between border-b border-line pb-3">
              <h2 className="text-base font-semibold text-ink">
                {editingParty ? "Edit Party" : "Add Master Party"}
              </h2>
              <button
                onClick={() => setIsPartyModalOpen(false)}
                className="text-ink-2 hover:text-ink transition-colors"
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            <form onSubmit={handleSaveParty} className="mt-4 space-y-4">
              <div className="grid grid-cols-2 gap-4">
                <div>
                  <label className="block text-xs font-semibold text-ink-2">Party Type *</label>
                  <select
                    value={partyForm.type || "customer"}
                    onChange={(e) => setPartyForm({ ...partyForm, type: e.target.value as any })}
                    className="mt-1 w-full rounded-input border border-line bg-surface p-2 text-xs text-ink shadow-2xs focus:border-accent focus:outline-none"
                  >
                    <option value="customer">Customer</option>
                    <option value="supplier">Supplier</option>
                    <option value="doctor">Doctor</option>
                    <option value="patient">Patient</option>
                  </select>
                </div>
                <div>
                  <label className="block text-xs font-semibold text-ink-2">Name *</label>
                  <input
                    type="text"
                    required
                    value={partyForm.name || ""}
                    onChange={(e) => setPartyForm({ ...partyForm, name: e.target.value })}
                    className="mt-1 w-full rounded-input border border-line bg-surface p-2 text-xs font-medium text-ink shadow-2xs focus:border-accent focus:outline-none focus:ring-1 focus:ring-accent"
                    placeholder="Party Name"
                  />
                </div>
              </div>

              <div className="grid grid-cols-2 gap-4">
                <div>
                  <label className="block text-xs font-semibold text-ink-2">Mobile Phone (10 digits)</label>
                  <input
                    type="text"
                    value={partyForm.phone || ""}
                    onChange={(e) => setPartyForm({ ...partyForm, phone: e.target.value })}
                    className="mt-1 w-full rounded-input border border-line bg-surface p-2 text-xs font-mono tabular-nums text-ink shadow-2xs focus:border-accent focus:outline-none focus:ring-1 focus:ring-accent"
                    placeholder="9876543210"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-ink-2">GSTIN (15 characters)</label>
                  <input
                    type="text"
                    value={partyForm.gstin || ""}
                    onChange={(e) => setPartyForm({ ...partyForm, gstin: e.target.value.toUpperCase() })}
                    className="mt-1 w-full rounded-input border border-line bg-surface p-2 text-xs font-mono tabular-nums uppercase text-ink shadow-2xs focus:border-accent focus:outline-none focus:ring-1 focus:ring-accent"
                    placeholder="32AAAAA0000A1Z5"
                  />
                </div>
              </div>

              {partyForm.type === "doctor" && (
                <div>
                  <label className="block text-xs font-semibold text-ink-2">Medical Reg No</label>
                  <input
                    type="text"
                    value={partyForm.medical_reg_no || ""}
                    onChange={(e) => setPartyForm({ ...partyForm, medical_reg_no: e.target.value })}
                    className="mt-1 w-full rounded-input border border-line bg-surface p-2 text-xs font-mono tabular-nums text-ink shadow-2xs focus:border-accent focus:outline-none focus:ring-1 focus:ring-accent"
                    placeholder="KMC-98765"
                  />
                </div>
              )}

              <div>
                <label className="block text-xs font-semibold text-ink-2">Address / City</label>
                <textarea
                  rows={2}
                  value={partyForm.address || ""}
                  onChange={(e) => setPartyForm({ ...partyForm, address: e.target.value })}
                  className="mt-1 w-full rounded-input border border-line bg-surface p-2 text-xs text-ink shadow-2xs focus:border-accent focus:outline-none focus:ring-1 focus:ring-accent"
                  placeholder="Street address, City, PIN"
                />
              </div>

              {partyForm.type === "customer" && (
                <div className="grid grid-cols-2 gap-4">
                  <div>
                    <label className="block text-xs font-semibold text-ink-2">Credit Limit (₹)</label>
                    <input
                      type="number"
                      value={partyForm.credit_limit || 0}
                      onChange={(e) => setPartyForm({ ...partyForm, credit_limit: Number(e.target.value) })}
                      className="mt-1 w-full rounded-input border border-line bg-surface p-2 text-xs font-mono tabular-nums text-ink shadow-2xs focus:border-accent focus:outline-none focus:ring-1 focus:ring-accent"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-semibold text-ink-2">Opening Balance (₹)</label>
                    <input
                      type="number"
                      value={partyForm.outstanding_balance || 0}
                      onChange={(e) => setPartyForm({ ...partyForm, outstanding_balance: Number(e.target.value) })}
                      className="mt-1 w-full rounded-input border border-line bg-surface p-2 text-xs font-mono tabular-nums text-ink shadow-2xs focus:border-accent focus:outline-none focus:ring-1 focus:ring-accent"
                    />
                  </div>
                </div>
              )}

              <div className="flex justify-end gap-3 pt-3 border-t border-line">
                <button
                  type="button"
                  onClick={() => setIsPartyModalOpen(false)}
                  className="rounded px-4 py-2 text-xs font-semibold text-ink-2 hover:bg-canvas transition-colors"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className="rounded bg-accent px-4 py-2 text-xs font-semibold text-accent-ink hover:bg-accent-hover shadow-xs cursor-pointer transition-colors"
                >
                  Save Party
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Discount Modal */}
      {isDiscountModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-scrim p-4">
          <div className="w-full max-w-md rounded bg-surface p-6 shadow-2xl border border-line">
            <div className="flex items-center justify-between border-b border-line pb-3">
              <h2 className="text-base font-semibold text-ink">
                {discForm.rule_id ? "Edit Discount Schema" : "Add Discount Schema"}
              </h2>
              <button
                onClick={() => setIsDiscountModalOpen(false)}
                className="text-ink-2 hover:text-ink transition-colors"
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            <form onSubmit={handleSaveDiscountRule} className="mt-4 space-y-4">
              <div>
                <label className="block text-xs font-semibold text-ink-2">Rule Name *</label>
                <input
                  type="text"
                  required
                  value={discForm.name || ""}
                  onChange={(e) => setDiscForm({ ...discForm, name: e.target.value })}
                  className="mt-1 w-full rounded-input border border-line bg-surface p-2 text-xs text-ink shadow-2xs focus:border-accent focus:outline-none focus:ring-1 focus:ring-accent"
                  placeholder="e.g. Festival 5% Off"
                />
              </div>

              <div>
                <label className="block text-xs font-semibold text-ink-2">Rule Type</label>
                <select
                  value={discForm.rule_type || "percentage"}
                  onChange={(e) => setDiscForm({ ...discForm, rule_type: e.target.value as any })}
                  className="mt-1 w-full rounded-input border border-line bg-surface p-2 text-xs text-ink shadow-2xs focus:border-accent focus:outline-none"
                >
                  <option value="percentage">Percentage Discount</option>
                  <option value="buy_x_get_y">Buy X Get Y Free</option>
                  <option value="customer_type">Customer Type Tier</option>
                </select>
              </div>

              {discForm.rule_type === "percentage" && (
                <div className="grid grid-cols-2 gap-4">
                  <div>
                    <label className="block text-xs font-semibold text-ink-2">Discount %</label>
                    <input
                      type="number"
                      min="0"
                      max="100"
                      value={discForm.discount_percent ?? 0}
                      onChange={(e) => setDiscForm({ ...discForm, discount_percent: Number(e.target.value) })}
                      className="mt-1 w-full rounded-input border border-line bg-surface p-2 text-xs font-mono tabular-nums font-semibold text-accent shadow-2xs focus:border-accent focus:outline-none focus:ring-1 focus:ring-accent"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-semibold text-ink-2">Min Quantity</label>
                    <input
                      type="number"
                      min="1"
                      value={discForm.min_quantity ?? 1}
                      onChange={(e) => setDiscForm({ ...discForm, min_quantity: Number(e.target.value) })}
                      className="mt-1 w-full rounded-input border border-line bg-surface p-2 text-xs font-mono tabular-nums text-ink shadow-2xs focus:border-accent focus:outline-none focus:ring-1 focus:ring-accent"
                    />
                  </div>
                </div>
              )}

              {discForm.rule_type === "buy_x_get_y" && (
                <div className="grid grid-cols-2 gap-4">
                  <div>
                    <label className="block text-xs font-semibold text-ink-2">Buy Qty (X) *</label>
                    <input
                      type="number"
                      min="1"
                      required
                      value={discForm.min_quantity ?? 1}
                      onChange={(e) => setDiscForm({ ...discForm, min_quantity: Number(e.target.value) })}
                      className="mt-1 w-full rounded-input border border-line bg-surface p-2 text-xs font-mono tabular-nums font-semibold text-ink shadow-2xs focus:border-accent focus:outline-none focus:ring-1 focus:ring-accent"
                      placeholder="e.g. 3"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-semibold text-ink-2">Get Free Qty (Y) *</label>
                    <input
                      type="number"
                      min="1"
                      required
                      value={discForm.free_quantity ?? 1}
                      onChange={(e) => setDiscForm({ ...discForm, free_quantity: Number(e.target.value) })}
                      className="mt-1 w-full rounded-input border border-line bg-surface p-2 text-xs font-mono tabular-nums font-semibold text-accent shadow-2xs focus:border-accent focus:outline-none focus:ring-1 focus:ring-accent"
                      placeholder="e.g. 1"
                    />
                  </div>
                </div>
              )}

              {discForm.rule_type === "customer_type" && (
                <div className="space-y-4">
                  <div>
                    <label className="block text-xs font-semibold text-ink-2">Tier Discount %</label>
                    <input
                      type="number"
                      min="0"
                      max="100"
                      value={discForm.discount_percent ?? 0}
                      onChange={(e) => setDiscForm({ ...discForm, discount_percent: Number(e.target.value) })}
                      className="mt-1 w-full rounded-input border border-line bg-surface p-2 text-xs font-mono tabular-nums font-semibold text-accent shadow-2xs focus:border-accent focus:outline-none focus:ring-1 focus:ring-accent"
                      placeholder="e.g. 10"
                    />
                  </div>
                </div>
              )}

              <div className="flex justify-end gap-3 pt-3 border-t border-line">
                <button
                  type="button"
                  onClick={() => setIsDiscountModalOpen(false)}
                  className="rounded px-4 py-2 text-xs font-semibold text-ink-2 hover:bg-canvas transition-colors"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className="rounded bg-accent px-4 py-2 text-xs font-semibold text-accent-ink hover:bg-accent-hover shadow-xs cursor-pointer transition-colors"
                >
                  Save Rule
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Unit Modal */}
      {isUnitModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-scrim p-4">
          <div className="w-full max-w-md rounded bg-surface p-6 shadow-2xl border border-line">
            <div className="flex items-center justify-between border-b border-line pb-3">
              <div className="flex items-center gap-2">
                <div className="rounded bg-accent-soft p-1.5 text-accent">
                  <Scale className="h-4 w-4" />
                </div>
                <h2 className="text-base font-semibold text-ink">
                  {editingUnit ? "Edit Unit of Measure" : "Add New Unit of Measure"}
                </h2>
              </div>
              <button
                onClick={() => setIsUnitModalOpen(false)}
                className="text-ink-2 hover:text-ink transition-colors cursor-pointer"
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            <form onSubmit={handleSaveUnit} className="mt-4 space-y-4">
              <div>
                <label className="block text-xs font-semibold text-ink-2">
                  Unit Name *
                </label>
                <input
                  type="text"
                  required
                  placeholder="e.g. Strip, Box, Tablet, Litre"
                  value={unitForm.name || ""}
                  onChange={(e) => {
                    const name = e.target.value;
                    const autoSymbol =
                      !editingUnit &&
                      (!unitForm.symbol ||
                        unitForm.symbol === unitForm.name?.slice(0, 4).toUpperCase())
                        ? name.replace(/[^a-zA-Z0-9]/g, "").slice(0, 4).toUpperCase()
                        : unitForm.symbol;
                    setUnitForm({ ...unitForm, name, symbol: autoSymbol });
                  }}
                  className="mt-1 w-full rounded-input border border-line bg-surface p-2 text-xs text-ink shadow-2xs focus:border-accent focus:outline-none focus:ring-1 focus:ring-accent"
                />
              </div>

              <div>
                <label className="block text-xs font-semibold text-ink-2">
                  UQC / Symbol Code (Statutory GST) *
                </label>
                <input
                  type="text"
                  required
                  placeholder="e.g. STP, BOX, TAB, LTR, KGS, PCS"
                  value={unitForm.symbol || ""}
                  onChange={(e) =>
                    setUnitForm({ ...unitForm, symbol: e.target.value.toUpperCase() })
                  }
                  className="mt-1 w-full rounded-input border border-line bg-surface p-2 text-xs font-mono font-semibold text-accent uppercase shadow-2xs focus:border-accent focus:outline-none focus:ring-1 focus:ring-accent"
                />
              </div>

              <div>
                <label className="block text-xs font-semibold text-ink-2">
                  Decimal Precision
                </label>
                <select
                  value={unitForm.precision ?? 0}
                  onChange={(e) =>
                    setUnitForm({ ...unitForm, precision: Number(e.target.value) })
                  }
                  className="mt-1 w-full rounded-input border border-line bg-surface p-2 text-xs text-ink shadow-2xs focus:border-accent focus:outline-none"
                >
                  <option value={0}>0 - Discrete / Whole units (e.g. Strip, Box, Tab)</option>
                  <option value={1}>1 decimal place (0.1)</option>
                  <option value={2}>2 decimal places (0.01 - e.g. Litre, Metre)</option>
                  <option value={3}>3 decimal places (0.001 - e.g. Kilogram, Gram)</option>
                  <option value={4}>4 decimal places</option>
                </select>
              </div>

              <div className="flex items-center gap-2 pt-2">
                <input
                  type="checkbox"
                  id="unit_active"
                  checked={unitForm.is_active ?? true}
                  onChange={(e) =>
                    setUnitForm({ ...unitForm, is_active: e.target.checked })
                  }
                  className="rounded border-line text-accent focus:ring-accent h-4 w-4"
                />
                <label
                  htmlFor="unit_active"
                  className="text-xs font-medium text-ink cursor-pointer"
                >
                  Is Active for Inventory and Billing
                </label>
              </div>

              <div className="flex justify-end gap-2 border-t border-line pt-4">
                <button
                  type="button"
                  onClick={() => setIsUnitModalOpen(false)}
                  className="rounded border border-line px-4 py-2 text-xs font-semibold text-ink-2 hover:bg-canvas cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className="rounded bg-accent px-4 py-2 text-xs font-semibold text-accent-ink shadow-xs hover:bg-accent-hover cursor-pointer"
                >
                  {editingUnit ? "Update Unit" : "Save Unit"}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Reassign-before-delete dialog for an assigned unit */}
      {unitReassign && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-scrim p-4">
          <div className="w-full max-w-md rounded bg-surface p-6 shadow-2xl border border-line">
            <div className="flex items-center justify-between border-b border-line pb-3">
              <h2 className="text-base font-semibold text-ink">Reassign products before deleting</h2>
              <button
                onClick={() => setUnitReassign(null)}
                className="text-ink-2 hover:text-ink transition-colors cursor-pointer"
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            <div className="mt-4 space-y-3 text-xs text-ink">
              <p>
                Unit <strong>"{unitReassign.unit.name}" ({unitReassign.unit.symbol})</strong> is
                assigned to {unitReassign.references.length} product{unitReassign.references.length === 1 ? "" : "s"}.
                Choose a replacement unit to move them onto, then the unit can be deleted.
              </p>
              <ul className="max-h-32 overflow-y-auto rounded border border-line bg-canvas p-2 space-y-1">
                {unitReassign.references.map((name) => (
                  <li key={name} className="truncate">• {name}</li>
                ))}
              </ul>
              <div>
                <label className="block text-xs font-semibold text-ink-2">
                  Replacement unit *
                </label>
                <select
                  value={unitReassignTarget}
                  onChange={(e) => setUnitReassignTarget(e.target.value)}
                  className="mt-1 w-full rounded-input border border-line bg-surface p-2 text-xs text-ink shadow-2xs focus:border-accent focus:outline-none focus:ring-1 focus:ring-accent"
                >
                  <option value="">Select replacement unit...</option>
                  {units
                    .filter((u) => u.id !== unitReassign.unit.id)
                    .map((u) => (
                      <option key={u.id} value={u.id}>
                        {u.name} ({u.symbol})
                      </option>
                    ))}
                </select>
              </div>
            </div>

            <div className="flex justify-end gap-2 border-t border-line pt-4 mt-4">
              <button
                onClick={() => setUnitReassign(null)}
                className="rounded border border-line px-4 py-2 text-xs font-semibold text-ink-2 hover:bg-canvas cursor-pointer"
              >
                Cancel
              </button>
              <button
                onClick={handleConfirmUnitReassign}
                disabled={!unitReassignTarget}
                className="rounded bg-danger px-4 py-2 text-xs font-semibold text-accent-ink shadow-xs hover:bg-danger cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
              >
                Reassign &amp; Delete Unit
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Add / edit a per-store charge head */}
      {isChargeHeadModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-scrim p-4">
          <div className="w-full max-w-md rounded bg-surface p-6 shadow-2xl border border-line">
            <div className="flex items-center justify-between border-b border-line pb-3">
              <div className="flex items-center gap-2">
                <div className="rounded bg-accent-soft p-1.5 text-accent">
                  <Receipt className="h-4 w-4" />
                </div>
                <h2 className="text-base font-semibold text-ink">
                  {editingChargeHead ? "Edit Charge Head" : "Add Charge Head"}
                </h2>
              </div>
              <button
                onClick={() => setIsChargeHeadModalOpen(false)}
                className="text-ink-2 hover:text-ink transition-colors cursor-pointer"
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            <form onSubmit={handleSaveChargeHead} className="mt-4 space-y-4">
              <div>
                <label className="block text-xs font-semibold text-ink-2">
                  Head Name *
                </label>
                <input
                  type="text"
                  required
                  placeholder="e.g. Freight, Cold Chain, Loading/Unloading"
                  value={chargeHeadForm.name || ""}
                  onChange={(e) => {
                    const name = e.target.value;
                    const autoCode =
                      !editingChargeHead &&
                      (!chargeHeadForm.code ||
                        chargeHeadForm.code === chargeHeadForm.name?.replace(/[^a-zA-Z0-9]/g, "").slice(0, 4).toUpperCase())
                        ? name.replace(/[^a-zA-Z0-9]/g, "").slice(0, 4).toUpperCase()
                        : chargeHeadForm.code;
                    setChargeHeadForm({ ...chargeHeadForm, name, code: autoCode });
                  }}
                  className="mt-1 w-full rounded-input border border-line bg-surface p-2 text-xs text-ink shadow-2xs focus:border-accent focus:outline-none focus:ring-1 focus:ring-accent"
                />
              </div>

              <div className="grid grid-cols-2 gap-4">
                <div>
                  <label className="block text-xs font-semibold text-ink-2">
                    Head Code *
                  </label>
                  <input
                    type="text"
                    required
                    placeholder="e.g. FREIGHT"
                    value={chargeHeadForm.code || ""}
                    onChange={(e) =>
                      setChargeHeadForm({ ...chargeHeadForm, code: e.target.value.toUpperCase() })
                    }
                    className="mt-1 w-full rounded-input border border-line bg-surface p-2 text-xs font-mono font-semibold text-accent uppercase shadow-2xs focus:border-accent focus:outline-none focus:ring-1 focus:ring-accent"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-ink-2">
                    SAC / HSN
                  </label>
                  <input
                    type="text"
                    inputMode="numeric"
                    placeholder="6 or 8 digits"
                    value={chargeHeadForm.sac_code || ""}
                    onChange={(e) =>
                      setChargeHeadForm({ ...chargeHeadForm, sac_code: e.target.value })
                    }
                    className="mt-1 w-full rounded-input border border-line bg-surface p-2 text-xs font-mono text-ink shadow-2xs focus:border-accent focus:outline-none focus:ring-1 focus:ring-accent"
                  />
                  <p className="mt-1 text-xs text-ink-2">
                    Blank posts the charge under the default service code 996799.
                  </p>
                </div>
              </div>

              <div className="grid grid-cols-2 gap-4">
                <div>
                  <label className="block text-xs font-semibold text-ink-2">
                    Ledger Type
                  </label>
                  <select
                    value={chargeHeadForm.ledger_type || "expense"}
                    onChange={(e) =>
                      setChargeHeadForm({ ...chargeHeadForm, ledger_type: e.target.value as ChargeHeadMaster["ledger_type"] })
                    }
                    className="mt-1 w-full rounded-input border border-line bg-surface p-2 text-xs text-ink shadow-2xs focus:border-accent focus:outline-none"
                  >
                    <option value="expense">Expense — purchase side</option>
                    <option value="income">Income — sales side</option>
                  </select>
                </div>
                <div>
                  <label className="block text-xs font-semibold text-ink-2">
                    Applicable GST %
                  </label>
                  <GstSelect
                    value={chargeHeadForm.gst_percent ?? 0}
                    onChange={(rate) => setChargeHeadForm({ ...chargeHeadForm, gst_percent: rate })}
                    disabled={chargeHeadForm.include_in_assessable === true}
                    className="mt-1 w-full rounded-input border border-line bg-surface p-2 text-xs font-mono text-ink shadow-2xs focus:border-accent focus:outline-none focus:ring-1 focus:ring-accent disabled:bg-canvas disabled:text-ink-2"
                  />
                  <p className="mt-1 text-xs text-ink-2">
                    The charge line's own tax rate.
                  </p>
                </div>
              </div>

              <div className="flex items-start gap-2 rounded-input border border-line bg-canvas p-2.5">
                <input
                  type="checkbox"
                  id="charge_head_assessable"
                  checked={chargeHeadForm.include_in_assessable ?? false}
                  onChange={(e) =>
                    setChargeHeadForm({
                      ...chargeHeadForm,
                      include_in_assessable: e.target.checked,
                      default_treatment: e.target.checked ? "add_to_cost" : chargeHeadForm.default_treatment,
                    })
                  }
                  className="mt-0.5 rounded border-line text-accent focus:ring-accent h-4 w-4"
                />
                <label htmlFor="charge_head_assessable" className="cursor-pointer">
                  <span className="block text-xs font-medium text-ink">
                    Include in assessable value
                  </span>
                  <span className="block text-xs text-ink-2">
                    Yes: the charge is spread across the items and taxed at each item's rate.
                    No: the charge is taxed at its own GST % above.
                  </span>
                </label>
              </div>

              <div className="grid grid-cols-2 gap-4">
                <div>
                  <label className="block text-xs font-semibold text-ink-2">
                    Default Treatment
                  </label>
                  <select
                    value={chargeHeadForm.include_in_assessable ? "add_to_cost" : chargeHeadForm.default_treatment || "add_to_cost"}
                    onChange={(e) =>
                      setChargeHeadForm({ ...chargeHeadForm, default_treatment: e.target.value as ChargeHeadMaster["default_treatment"] })
                    }
                    disabled={chargeHeadForm.include_in_assessable === true}
                    className="mt-1 w-full rounded-input border border-line bg-surface p-2 text-xs text-ink shadow-2xs focus:border-accent focus:outline-none disabled:bg-canvas disabled:text-ink-2"
                  >
                    <option value="add_to_cost">Add to item cost</option>
                    <option value="expense">Book as expense</option>
                  </select>
                </div>
                <div>
                  <label className="block text-xs font-semibold text-ink-2">
                    Spread By
                  </label>
                  <select
                    value={chargeHeadForm.default_spread_method || "value"}
                    onChange={(e) =>
                      setChargeHeadForm({ ...chargeHeadForm, default_spread_method: e.target.value as ChargeHeadMaster["default_spread_method"] })
                    }
                    className="mt-1 w-full rounded-input border border-line bg-surface p-2 text-xs text-ink shadow-2xs focus:border-accent focus:outline-none"
                  >
                    <option value="value">Item value</option>
                    <option value="quantity">Item quantity</option>
                    <option value="weight">Item weight</option>
                  </select>
                </div>
              </div>

              <div className="grid grid-cols-2 gap-4">
                <div>
                  <label className="block text-xs font-semibold text-ink-2">
                    Default ITC Eligibility
                  </label>
                  <select
                    value={chargeHeadForm.default_itc_eligibility || "eligible"}
                    onChange={(e) =>
                      setChargeHeadForm({ ...chargeHeadForm, default_itc_eligibility: e.target.value as ChargeHeadMaster["default_itc_eligibility"] })
                    }
                    className="mt-1 w-full rounded-input border border-line bg-surface p-2 text-xs text-ink shadow-2xs focus:border-accent focus:outline-none"
                  >
                    <option value="eligible">Creditable</option>
                    <option value="blocked">Blocked (Sec 17(5))</option>
                    <option value="ineligible">Ineligible</option>
                    <option value="partial">Partial (50%)</option>
                  </select>
                </div>
                <div>
                  <label className="block text-xs font-semibold text-ink-2">
                    Allowed Sign
                  </label>
                  <select
                    value={chargeHeadForm.allowed_sign || "positive"}
                    onChange={(e) =>
                      setChargeHeadForm({ ...chargeHeadForm, allowed_sign: e.target.value as ChargeHeadMaster["allowed_sign"] })
                    }
                    className="mt-1 w-full rounded-input border border-line bg-surface p-2 text-xs text-ink shadow-2xs focus:border-accent focus:outline-none"
                  >
                    <option value="positive">Charge only</option>
                    <option value="negative">Credit / rebate only</option>
                    <option value="both">Charge or credit</option>
                  </select>
                </div>
              </div>

              <div className="flex items-center gap-2 pt-2">
                <input
                  type="checkbox"
                  id="charge_head_active"
                  checked={chargeHeadForm.is_active ?? true}
                  onChange={(e) =>
                    setChargeHeadForm({ ...chargeHeadForm, is_active: e.target.checked })
                  }
                  className="rounded border-line text-accent focus:ring-accent h-4 w-4"
                />
                <label
                  htmlFor="charge_head_active"
                  className="text-xs font-medium text-ink cursor-pointer"
                >
                  Available in {chargeHeadForm.ledger_type === "income" ? "sales invoice" : "purchase bill"} charges
                </label>
              </div>

              <div className="flex justify-end gap-2 border-t border-line pt-4">
                <button
                  type="button"
                  onClick={() => setIsChargeHeadModalOpen(false)}
                  className="rounded border border-line px-4 py-2 text-xs font-semibold text-ink-2 hover:bg-canvas cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className="rounded bg-accent px-4 py-2 text-xs font-semibold text-accent-ink shadow-xs hover:bg-accent-hover cursor-pointer"
                >
                  {editingChargeHead ? "Update Charge Head" : "Save Charge Head"}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Reassign-before-delete dialog for a referenced charge head (R12) */}
      {chargeHeadReassign && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-scrim p-4">
          <div className="w-full max-w-md rounded bg-surface p-6 shadow-2xl border border-line">
            <div className="flex items-center justify-between border-b border-line pb-3">
              <h2 className="text-base font-semibold text-ink">Reassign charge lines before deleting</h2>
              <button
                onClick={() => setChargeHeadReassign(null)}
                className="text-ink-2 hover:text-ink transition-colors cursor-pointer"
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            <div className="mt-4 space-y-3 text-xs text-ink">
              <p>
                Charge head{" "}
                <strong>
                  "{chargeHeadReassign.head.name}" ({chargeHeadReassign.head.code})
                </strong>{" "}
                is used by {chargeHeadReassign.references.length} supplier bill
                {chargeHeadReassign.references.length === 1 ? "" : "s"}. Choose a replacement head to
                move those charge lines onto, then the head can be deleted. Posted amounts do not
                change.
              </p>
              <ul className="max-h-32 overflow-y-auto rounded border border-line bg-canvas p-2 space-y-1">
                {chargeHeadReassign.references.map((ref) => (
                  <li key={ref.purchase_id} className="flex items-center justify-between gap-2">
                    <span className="truncate">• {ref.invoice_number}</span>
                    <span className="font-mono tabular-nums">{formatINR(ref.amount)}</span>
                  </li>
                ))}
              </ul>
              <div>
                <label className="block text-xs font-semibold text-ink-2">
                  Replacement charge head *
                </label>
                <select
                  value={chargeHeadReassignTarget}
                  onChange={(e) => setChargeHeadReassignTarget(e.target.value)}
                  className="mt-1 w-full rounded-input border border-line bg-surface p-2 text-xs text-ink shadow-2xs focus:border-accent focus:outline-none focus:ring-1 focus:ring-accent"
                >
                  <option value="">Select replacement head...</option>
                  {chargeHeads
                    .filter((h) => h.id !== chargeHeadReassign.head.id)
                    .map((h) => (
                      <option key={h.id} value={h.id}>
                        {h.name} ({h.code})
                      </option>
                    ))}
                </select>
              </div>
            </div>

            <div className="flex justify-end gap-2 border-t border-line pt-4 mt-4">
              <button
                onClick={() => setChargeHeadReassign(null)}
                className="rounded border border-line px-4 py-2 text-xs font-semibold text-ink-2 hover:bg-canvas cursor-pointer"
              >
                Cancel
              </button>
              <button
                onClick={handleConfirmChargeHeadReassign}
                disabled={!chargeHeadReassignTarget}
                className="rounded bg-danger px-4 py-2 text-xs font-semibold text-accent-ink shadow-xs hover:bg-danger cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
              >
                Reassign &amp; Delete Head
              </button>
            </div>
          </div>
        </div>
      )}

      {importEntityId && (
        <ImportWizardModal
          isOpen={Boolean(importEntityId)}
          initialEntityId={importEntityId}
          onClose={() => {
            setImportEntityId(null);
            // An import writes rows on the server; read the lists and totals again.
            loadData(true);
          }}
        />
      )}

      {labelBatch && (
        <BarcodePrintModal
          isOpen={Boolean(labelBatch)}
          onClose={() => setLabelBatch(null)}
          items={[
            {
              product_id: labelBatch.batch.product_id,
              product_name: labelBatch.productName,
              batch_no: labelBatch.batch.batch_no,
              expiry_date: labelBatch.batch.expiry_date,
              total_units: Math.max(1, Math.floor(Number(labelBatch.batch.stock_qty) || 1)),
              mrp: labelBatch.batch.mrp,
              selling_rate: labelBatch.batch.selling_rate,
            },
          ]}
        />
      )}

      {exportEntityId && (
        <ExportDialogModal
          isOpen={Boolean(exportEntityId)}
          initialEntityId={exportEntityId}
          onClose={() => setExportEntityId(null)}
        />
      )}

      {ledgerParty && <PartyLedgerModal party={ledgerParty} onClose={() => setLedgerParty(null)} />}
    </div>
  );
};
