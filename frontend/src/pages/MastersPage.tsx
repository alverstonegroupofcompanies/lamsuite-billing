import React, { useState, useEffect, useRef, useCallback } from "react";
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
import { saveProduct, saveBatch, deleteProduct, saveParty, masterWriteKey, countMasters } from "../lib/data/serverMasters";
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
        <div role="status" className="flex flex-col items-center gap-2 text-text-muted">
          <Loader2 className="h-6 w-6 animate-spin text-accent" aria-hidden="true" />
          <span className="text-sm font-medium">Loading {noun}…</span>
        </div>
      ) : (
        <div className="flex flex-col items-center gap-3">
          <p className="text-sm font-medium text-text-main">
            {filtered ? `No ${noun} match your search or filter.` : message}
          </p>
          {!filtered && addLabel && onAdd && (
            <button
              type="button"
              onClick={onAdd}
              className="flex items-center gap-1.5 rounded-btn bg-accent px-4 py-2 text-[13px] font-semibold text-white shadow-xs transition-colors hover:bg-accent-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-offset-2 cursor-pointer"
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
  const [isSyncing, setIsSyncing] = useState<boolean>(false);

  // Products state
  const [products, setProducts] = useState<ProductItem[]>([]);
  const [isProductModalOpen, setIsProductModalOpen] = useState(false);
  useModalEscape(isProductModalOpen, () => setIsProductModalOpen(false));
  const [editingProduct, setEditingProduct] = useState<ProductItem | null>(null);

  // Batches state
  const [batches, setBatches] = useState<ProductBatch[]>([]);
  const [selectedProductIdForBatches, setSelectedProductIdForBatches] = useState<string>("");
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
    gst_percent: 12,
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
    try {
      // T3.1 / ONL-013: the catalogue, its batches and the party directory are the
      // doors' answers held for this visit. A save re-reads with `force`, so a
      // product edited in the panel is on this screen before the next bill.
      let prods = await productsStore.getAllProducts(forceSync);
      if (prods.length === 0) {
        setIsSyncing(true);
        await productsStore.ensureCatalogPopulated();
        prods = await productsStore.getAllProducts(true);
        setIsSyncing(false);
      }
      setProducts(prods);

      setBatches(await productsStore.getAllBatches(forceSync));

      setParties(await partiesStore.getAllParties(forceSync));

      const rules = await discountSchemaEngine.loadRules();
      setDiscountRules(rules);

      const allUnits = await unitsStore.getAllUnits(true);
      setUnits(allUnits);

      setChargeHeads(await chargeHeadsStore.getAllHeads(true));
    } catch (err) {
      console.error("Error loading master data:", err);
      setIsSyncing(false);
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
  const filteredProducts = products.filter((p) => {
    if (!searchQuery) return true;
    const q = searchQuery.toLowerCase();
    return (
      (p.name ? String(p.name).toLowerCase().includes(q) : false) ||
      (p.barcode ? String(p.barcode).toLowerCase().includes(q) : false) ||
      (p.secondary_barcodes?.some((b) => b ? String(b).toLowerCase().includes(q) : false) ?? false) ||
      (p.generic_name ? String(p.generic_name).toLowerCase().includes(q) : false) ||
      (p.hsn_sac_code ? String(p.hsn_sac_code).toLowerCase().includes(q) : false)
    );
  });

  const filteredBatches = batches.filter((b) => {
    if (selectedProductIdForBatches && b.product_id !== selectedProductIdForBatches) return false;
    if (!searchQuery) return true;
    return b.batch_no?.toLowerCase().includes(searchQuery.toLowerCase()) ?? false;
  });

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

  // Save Product
  const handleSaveProduct = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!prodForm.name?.trim() || !prodForm.barcode?.trim()) {
      showNotification("Product name and Barcode are required", "error");
      return;
    }

    if (prodForm.unit_name?.trim()) {
      await unitsStore.ensureUnitExists(prodForm.unit_name.trim());
    }
    if (prodForm.sub_unit_name?.trim()) {
      await unitsStore.ensureUnitExists(prodForm.sub_unit_name.trim());
    }

    let reply: Awaited<ReturnType<typeof saveProduct>>;
    try {
      reply = await saveProduct(
        {
          name: prodForm.name,
          print_name: prodForm.print_name || prodForm.name,
          barcode: prodForm.barcode.trim(),
          hsn_sac_code: prodForm.hsn_sac_code || "30049099",
          mrp: Number(prodForm.mrp) || 0,
          sel_rate: Number(prodForm.sel_rate) || 0,
          ptr: Number(prodForm.ptr) || 0,
          pts: Number(prodForm.pts) || 0,
          ptss: Number(prodForm.ptss) || 0,
          gst_percent: Number(prodForm.gst_percent) || 0,
          units_per_pack: Number(prodForm.units_per_pack) || 1,
          generic_name: prodForm.generic_name || "",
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
      barcode: prodForm.barcode.trim(),
      secondary_barcodes: prodForm.secondary_barcodes || [],
      hsn_sac_code: prodForm.hsn_sac_code || "30049099",
      mrp: Number(prodForm.mrp) || 0,
      sel_rate: Number(prodForm.sel_rate) || 0,
      ptr: Number(prodForm.ptr) || 0,
      pts: Number(prodForm.pts) || 0,
      ptss: Number(prodForm.ptss) || 0,
      gst_percent: Number(prodForm.gst_percent) || 0,
      units_per_pack: Number(prodForm.units_per_pack) || 1,
      unit_name: prodForm.unit_name?.trim() || undefined,
      sub_unit_name: prodForm.sub_unit_name?.trim() || undefined,
      generic_name: prodForm.generic_name || "",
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
    showNotification(`Product "${item.name}" saved successfully`);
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
  const canDeleteProducts = counterSessionService.allowsModule("masters");
  const handleDeactivateProduct = async (product: ProductItem) => {
    if (!confirm(`Deactivate "${product.name}"? It will no longer appear in billing or this list.`)) return;
    try {
      await deleteProduct(product.id, { key: masterWriteKey("product_delete") });
      await productsStore.deactivateProduct(product.id);
      showNotification(`Product "${product.name}" deactivated`);
      setProducts(await productsStore.getAllProducts(false));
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
        products: serverTotals.products ?? products.length,
        batches: serverTotals.batches ?? batches.length,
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
    setEditingProduct(null);
    setProdForm({
      name: "",
      barcode: String(Math.floor(100000000000 + Math.random() * 900000000000)),
      hsn_sac_code: "30049099",
      mrp: 0,
      sel_rate: 0,
      ptr: 0,
      pts: 0,
      gst_percent: 12,
      units_per_pack: 1,
      generic_name: "",
      rack_location: "R1",
      shelf_location: "S1",
      reorder_level: 10,
      current_stock: 0,
      is_active: true,
    });
    setIsProductModalOpen(true);
  };

  const openAddBatch = () => {
    setEditingBatch(null);
    setBatchForm({
      product_id: products[0]?.id || "",
      batch_no: `B${Math.floor(1000 + Math.random() * 9000)}`,
      expiry_date: "2027-12",
      stock_qty: 100,
      mrp: 120,
      purchase_rate: 80,
      selling_rate: 110,
      rack_location: "R1",
      shelf_location: "S1",
    });
    setIsBatchModalOpen(true);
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
    "flex items-center gap-1.5 rounded-btn border border-border-main bg-surface px-3 py-2 text-[13px] font-semibold text-text-main shadow-xs hover:bg-canvas focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent cursor-pointer transition-colors";

  return (
    <div className="flex h-full flex-col gap-4">
      {/* Toast Alert */}
      {notification && (
        <div
          className={`fixed right-6 top-16 z-[100] flex items-center gap-2 rounded-lg border px-4 py-2.5 shadow-lg text-sm transition-all ${
            notification.type === "success"
              ? "border-emerald-200 bg-emerald-50 text-emerald-800"
              : "border-red-200 bg-red-50 text-red-800"
          }`}
        >
          {notification.type === "success" ? <CheckCircle className="h-4 w-4 text-emerald-600" /> : <AlertCircle className="h-4 w-4 text-red-600" />}
          <span className="font-medium">{notification.message}</span>
        </div>
      )}

      {/* Header: what this screen is, and the import/export menu */}
      <div className="flex items-center justify-between gap-4 rounded-card border border-border-main bg-surface px-5 py-4 shadow-xs">
        <div className="flex min-w-0 items-center gap-3">
          <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-btn bg-accent-soft text-accent">
            <Database className="h-5 w-5" aria-hidden="true" />
          </div>
          <div className="min-w-0">
            <h1 className="truncate text-[26px] font-bold tracking-tight text-text-main">Master Data Management</h1>
            <p className="mt-0.5 text-xs text-text-muted">Products, barcodes, batches, parties, and discount schemas</p>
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
      <div className="flex min-h-0 flex-1 flex-col overflow-hidden rounded-card border border-border-main bg-surface shadow-xs">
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
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-border-main px-4 py-3">
          <div className="flex min-w-0 flex-1 items-center gap-3">
            <div className="relative w-full max-w-md flex-1">
              <Search className="absolute left-3 top-2.5 h-4 w-4 text-text-muted" aria-hidden="true" />
              <input
                type="search"
                aria-label={`Search ${meta.searchNoun}`}
                placeholder={`Search ${meta.searchNoun}...`}
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                className="w-full rounded-input border border-border-main bg-surface py-2 pl-9 pr-3 text-[13px] text-text-main placeholder-text-muted shadow-2xs focus:border-accent focus:outline-none focus:ring-1 focus:ring-accent"
              />
            </div>

            {activeTab === "batches" && (
              <select
                aria-label="Filter batches by product"
                value={selectedProductIdForBatches}
                onChange={(e) => setSelectedProductIdForBatches(e.target.value)}
                className="rounded-input border border-border-main bg-surface px-3 py-2 text-[13px] text-text-main shadow-2xs focus:border-accent focus:outline-none"
              >
                <option value="">All Products</option>
                {products.map((p) => (
                  <option key={p.id} value={p.id}>{p.name}</option>
                ))}
              </select>
            )}

            {activeTab === "parties" && (
              <div role="group" aria-label="Filter parties by type" className="flex rounded-btn border border-border-main bg-canvas p-0.5 text-xs">
                {partyFilterOptions.map((t) => (
                  <button
                    key={t}
                    type="button"
                    aria-pressed={partyTypeFilter === t}
                    onClick={() => setPartyTypeFilter(t)}
                    className={`rounded-btn px-2.5 py-1 capitalize transition-colors font-semibold focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent ${
                      partyTypeFilter === t ? "bg-surface text-accent shadow-xs border border-border-main" : "text-text-muted hover:text-text-main"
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
            <button
              type="button"
              onClick={addActions[activeTab]}
              className="flex items-center gap-1.5 rounded-btn bg-accent px-4 py-2 text-[13px] font-semibold text-white shadow-xs transition-colors hover:bg-accent-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-offset-2 cursor-pointer"
            >
              <Plus className="h-4 w-4" aria-hidden="true" />
              <span>{meta.addLabel}</span>
            </button>
          </div>
        </div>

      {/* Main Content Tables */}
      <div {...tabPanelProps("masters", activeTab)} tabIndex={-1} className="min-h-0 flex-1 overflow-auto focus:outline-none">
        {activeTab === "products" && (
          <table className="w-full text-left text-xs text-text-muted">
            <thead className="sticky top-0 bg-canvas text-[11px] font-semibold uppercase tracking-wider text-text-muted border-b border-border-main">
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
            <tbody className="divide-y divide-border-main/50 font-sans">
              {!isLoaded || filteredProducts.length === 0 ? (
                <StateRow
                  colSpan={9}
                  loading={!isLoaded}
                  noun={tabMeta("products").searchNoun}
                  message={tabMeta("products").emptyMessage}
                  filtered={searchQuery !== ""}
                  addLabel={tabMeta("products").addLabel}
                  onAdd={addActions.products}
                />
              ) : (
                filteredProducts.map((p) => (
                  <tr key={p.id} className="hover:bg-canvas/50 transition-colors">
                    <td className="px-4 py-2.5 font-medium text-text-main">
                      <div className="flex items-center gap-1.5">
                        {p.name}
                        {p.sync_state === "pending" && (
                          <span
                            className="inline-flex shrink-0 items-center rounded-full bg-amber-100 px-1.5 py-0.5 text-[9px] font-semibold text-amber-700"
                            title="Created offline — waiting to sync to the server"
                          >
                            Waiting to sync
                          </span>
                        )}
                      </div>
                      {p.generic_name && (
                        <div className="text-[10px] text-text-muted italic">{p.generic_name}</div>
                      )}
                    </td>
                    <td className="px-4 py-2.5 font-mono tabular-nums text-text-muted">{p.barcode || "—"}</td>
                    <td className="px-4 py-2.5 font-mono tabular-nums text-text-muted">{p.hsn_sac_code || "—"}</td>
                    <td className="px-4 py-2.5 text-right font-mono tabular-nums font-medium text-text-main">₹{(p.mrp ?? 0).toFixed(2)}</td>
                    <td className="px-4 py-2.5 text-right font-mono tabular-nums font-semibold text-accent">₹{(p.sel_rate ?? 0).toFixed(2)}</td>
                    <td className="px-4 py-2.5 text-right font-mono tabular-nums text-text-muted">{p.gst_percent ?? 0}%</td>
                    <td className="px-4 py-2.5 text-text-muted">
                      {p.rack_location ? `${p.rack_location} / ${p.shelf_location || ""}` : "—"}
                    </td>
                    <td className="px-4 py-2.5 text-center">
                      <span
                        className={`inline-flex rounded-full px-2 py-0.5 text-[10px] font-semibold ${
                          p.is_active ? "bg-accent-soft text-accent" : "bg-canvas text-text-muted"
                        }`}
                      >
                        {p.is_active ? "Active" : "Inactive"}
                      </span>
                    </td>
                    <td className="px-4 py-2.5 text-center">
                      <button
                        onClick={() => {
                          setEditingProduct(p);
                          setProdForm({ ...p });
                          setIsProductModalOpen(true);
                        }}
                        className="rounded-btn p-1 text-text-muted hover:bg-canvas hover:text-accent transition-colors"
                        title="Edit Product"
                      >
                        <Edit2 className="h-4 w-4" />
                      </button>
                      {canDeleteProducts && (
                        <button
                          onClick={() => handleDeactivateProduct(p)}
                          className="rounded-btn p-1 text-text-muted hover:bg-rose-50 hover:text-rose-600 transition-colors"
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

        {activeTab === "batches" && (
          <table className="w-full text-left text-xs text-text-muted">
            <thead className="sticky top-0 bg-canvas text-[11px] font-semibold uppercase tracking-wider text-text-muted border-b border-border-main">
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
            <tbody className="divide-y divide-border-main/50 font-sans">
              {!isLoaded || filteredBatches.length === 0 ? (
                <StateRow
                  colSpan={8}
                  loading={!isLoaded}
                  noun={tabMeta("batches").searchNoun}
                  message={tabMeta("batches").emptyMessage}
                  filtered={searchQuery !== "" || selectedProductIdForBatches !== ""}
                  addLabel={tabMeta("batches").addLabel}
                  onAdd={addActions.batches}
                />
              ) : (
                filteredBatches.map((b) => {
                  const product = products.find((p) => p.id === b.product_id);
                  const expired = isBatchExpired(b.expiry_date);
                  const expiringSoon = !expired && isBatchExpiringSoon(b.expiry_date);
                  const negativeStock = Number(b.stock_qty) < 0;
                  return (
                    <tr key={b.id} className="hover:bg-canvas/50 transition-colors">
                      <td className="px-4 py-2.5 font-medium text-text-main">
                        {product ? product.name : b.product_id}
                      </td>
                      <td className="px-4 py-2.5 font-mono font-bold text-text-main">{b.batch_no}</td>
                      <td className="px-4 py-2.5 font-mono tabular-nums">
                        <span
                          title={b.expiry_date}
                          className={`inline-block rounded-full px-2 py-0.5 text-[10px] font-semibold ${
                            expired
                              ? "bg-rose-100 text-rose-800"
                              : expiringSoon
                              ? "bg-amber-100 text-amber-800"
                              : "bg-canvas text-text-muted"
                          }`}
                        >
                          {formatExpiryDisplay(b.expiry_date)}
                          {expired ? " · expired" : ""}
                        </span>
                      </td>
                      <td
                        className={`px-4 py-2.5 text-right font-mono tabular-nums font-bold ${
                          negativeStock ? "text-rose-600" : "text-text-main"
                        }`}
                      >
                        {b.stock_qty}
                        {negativeStock ? " ↓" : ""}
                      </td>
                      <td className="px-4 py-2.5 text-right font-mono tabular-nums text-text-muted">
                        {b.purchase_rate ? `₹${b.purchase_rate.toFixed(2)}` : "—"}
                      </td>
                      <td className="px-4 py-2.5 text-right font-mono tabular-nums font-medium text-accent">
                        {b.selling_rate ? `₹${b.selling_rate.toFixed(2)}` : "—"}
                      </td>
                      <td className="px-4 py-2.5 text-right font-mono tabular-nums text-text-main">
                        {b.mrp ? `₹${b.mrp.toFixed(2)}` : "—"}
                      </td>
                      <td className="px-4 py-2.5 text-center">
                        <button
                          onClick={() =>
                            setLabelBatch({ batch: b, productName: product ? product.name : b.product_id })
                          }
                          className="rounded-btn p-1 text-text-muted hover:bg-canvas hover:text-accent transition-colors"
                          title="Print Barcode Labels"
                        >
                          <Printer className="h-4 w-4" />
                        </button>
                        <button
                          onClick={() => {
                            setEditingBatch(b);
                            setBatchForm({ ...b });
                            setIsBatchModalOpen(true);
                          }}
                          className="rounded-btn p-1 text-text-muted hover:bg-canvas hover:text-accent transition-colors"
                        >
                          <Edit2 className="h-4 w-4" />
                        </button>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        )}

        {activeTab === "parties" && (
          <table className="w-full text-left text-xs text-text-muted">
            <thead className="sticky top-0 bg-canvas text-[11px] font-semibold uppercase tracking-wider text-text-muted border-b border-border-main">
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
            <tbody className="divide-y divide-border-main/50 font-sans">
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
                filteredParties.map((pty) => {
                  const hasLedger = pty.type === "customer" || pty.type === "supplier";
                  return (
                  <tr
                    key={pty.id}
                    onClick={() => hasLedger && setLedgerParty(pty)}
                    title={hasLedger ? "Open ledger statement" : undefined}
                    className={`transition-colors hover:bg-canvas/50 ${hasLedger ? "cursor-pointer" : ""}`}
                  >
                    <td className="px-4 py-2.5 font-medium text-text-main">
                      <div>{pty.name}</div>
                      {pty.address && <div className="text-[10px] text-text-muted truncate max-w-xs">{pty.address}</div>}
                    </td>
                    <td className="px-4 py-2.5">
                      <span className="inline-block rounded-full bg-accent-soft px-2 py-0.5 text-[10px] font-semibold uppercase text-accent">
                        {pty.type}
                      </span>
                    </td>
                    <td className="px-4 py-2.5 font-mono tabular-nums text-text-muted">{pty.phone || "—"}</td>
                    <td className="px-4 py-2.5 font-mono tabular-nums text-text-muted">
                      {pty.gstin || pty.medical_reg_no || "—"}
                    </td>
                    <td className="px-4 py-2.5 text-right font-mono tabular-nums font-semibold text-danger">
                      {pty.outstanding_balance ? `₹${pty.outstanding_balance.toFixed(2)}` : "₹0.00"}
                    </td>
                    <td className="px-4 py-2.5 text-right font-mono tabular-nums text-text-muted">
                      {pty.credit_limit ? `₹${pty.credit_limit.toFixed(2)}` : "—"}
                    </td>
                    <td className="px-4 py-2.5 text-center">
                      <span
                        className={`inline-flex rounded-full px-2 py-0.5 text-[10px] font-semibold ${
                          pty.is_active !== false ? "bg-accent-soft text-accent" : "bg-canvas text-text-muted"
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
                            className="rounded-btn p-1 text-text-muted hover:bg-canvas hover:text-accent transition-colors"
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
                          className="rounded-btn p-1 text-text-muted hover:bg-canvas hover:text-accent transition-colors"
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
          <table className="w-full text-left text-xs text-text-muted">
            <thead className="sticky top-0 bg-canvas text-[11px] font-semibold uppercase tracking-wider text-text-muted border-b border-border-main">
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
            <tbody className="divide-y divide-border-main/50 font-sans">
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
                  <tr key={rule.rule_id} className="hover:bg-canvas/50 transition-colors">
                    <td className="px-4 py-2.5 font-medium text-text-main">{rule.name}</td>
                    <td className="px-4 py-2.5 capitalize text-text-muted">{rule.rule_type.replace(/_/g, " ")}</td>
                    <td className="px-4 py-2.5 text-right font-mono tabular-nums font-bold text-accent">{rule.discount_percent}%</td>
                    <td className="px-4 py-2.5 text-right font-mono tabular-nums text-text-muted">{rule.min_quantity || "1"}</td>
                    <td className="px-4 py-2.5 text-right font-mono tabular-nums text-text-muted">{rule.free_quantity || "—"}</td>
                    <td className="px-4 py-2.5 text-center">
                      <span
                        className={`inline-flex rounded-full px-2 py-0.5 text-[10px] font-semibold ${
                          rule.is_active ? "bg-accent-soft text-accent" : "bg-canvas text-text-muted"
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
                          className="rounded-btn p-1 text-text-muted hover:bg-canvas hover:text-accent cursor-pointer transition-colors"
                          title="Edit Rule"
                        >
                          <Edit2 className="h-3.5 w-3.5" />
                        </button>
                        <button
                          onClick={() => handleToggleDiscountRule(rule)}
                          className={`rounded-btn p-1 text-text-muted hover:bg-canvas cursor-pointer transition-colors ${
                            rule.is_active ? "hover:text-amber-600" : "hover:text-accent"
                          }`}
                          title={rule.is_active ? "Disable Rule" : "Enable Rule"}
                        >
                          <PowerOff className="h-3.5 w-3.5" />
                        </button>
                        <button
                          onClick={() => handleDeleteDiscountRule(rule)}
                          className="rounded-btn p-1 text-text-muted hover:bg-canvas hover:text-red-500 cursor-pointer transition-colors"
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
          <table className="w-full text-left text-xs text-text-muted">
            <thead className="sticky top-0 bg-canvas text-[11px] font-semibold uppercase tracking-wider text-text-muted border-b border-border-main">
              <tr>
                <th className="px-4 py-3">Unit Name</th>
                <th className="px-4 py-3">GST UQC / Symbol</th>
                <th className="px-4 py-3">Decimal Precision</th>
                <th className="px-4 py-3 text-center">Status</th>
                <th className="px-4 py-3 text-center">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border-main/50 font-sans">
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
                  <tr key={u.id} className="hover:bg-canvas/50 transition-colors">
                    <td className="px-4 py-2.5 font-semibold text-text-main">
                      <div className="flex items-center gap-2">
                        <div className="rounded-btn bg-accent-soft/70 p-1 text-accent">
                          <Scale className="h-3.5 w-3.5" />
                        </div>
                        <span>{u.name}</span>
                      </div>
                    </td>
                    <td className="px-4 py-2.5 font-mono font-bold text-accent">
                      <span className="rounded bg-accent-soft px-2 py-0.5 text-[11px]">
                        {u.symbol}
                      </span>
                    </td>
                    <td className="px-4 py-2.5 text-text-main font-mono">
                      {!u.precision || u.precision === 0 ? (
                        <span className="text-text-muted">0 (Discrete / Count)</span>
                      ) : (
                        <span>{u.precision} decimal{(u.precision || 0) > 1 ? "s" : ""}</span>
                      )}
                    </td>
                    <td className="px-4 py-2.5 text-center">
                      <span
                        className={`inline-flex rounded-full px-2 py-0.5 text-[10px] font-semibold ${
                          u.is_active ? "bg-accent-soft text-accent" : "bg-canvas text-text-muted"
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
                          className="rounded-btn p-1 text-text-muted hover:bg-canvas hover:text-accent cursor-pointer transition-colors"
                          title="Edit Unit"
                        >
                          <Edit2 className="h-3.5 w-3.5" />
                        </button>
                        <button
                          onClick={() => handleDeleteUnit(u)}
                          className="rounded-btn p-1 text-text-muted hover:bg-canvas hover:text-red-500 cursor-pointer transition-colors"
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
          <table className="w-full text-left text-xs text-text-muted">
            <thead className="sticky top-0 bg-canvas text-[11px] font-semibold uppercase tracking-wider text-text-muted border-b border-border-main">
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
            <tbody className="divide-y divide-border-main/50 font-sans">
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
                  <tr key={h.id} className="hover:bg-canvas/50 transition-colors">
                    <td className="px-4 py-2.5 font-semibold text-text-main">
                      <div className="flex items-center gap-2">
                        <div className="rounded-btn bg-accent-soft/70 p-1 text-accent">
                          <Receipt className="h-3.5 w-3.5" />
                        </div>
                        <span>{h.name}</span>
                        <span className="rounded bg-canvas px-1.5 py-0.5 font-mono text-[10px] text-text-muted">
                          {h.code}
                        </span>
                      </div>
                    </td>
                    <td className="px-4 py-2.5">
                      <span
                        className={`inline-flex rounded-full px-2 py-0.5 text-[10px] font-semibold ${
                          h.ledger_type === "income"
                            ? "bg-emerald-50 text-emerald-700"
                            : "bg-amber-50 text-amber-700"
                        }`}
                      >
                        {CHARGE_LEDGER_LABELS[h.ledger_type] || h.ledger_type}
                      </span>
                    </td>
                    <td className="px-4 py-2.5 font-mono text-text-main">
                      {h.sac_code || <span className="text-text-muted">996799 (default)</span>}
                    </td>
                    <td className="px-4 py-2.5 text-right text-text-main">
                      {h.gst_percent ? `${h.gst_percent}%` : "—"}
                      {h.include_in_assessable && (
                        <div className="text-[10px] font-medium text-accent">In assessable value</div>
                      )}
                    </td>
                    <td className="px-4 py-2.5 text-text-main">
                      {CHARGE_TREATMENT_LABELS[h.default_treatment] || h.default_treatment}
                    </td>
                    <td className="px-4 py-2.5 text-text-main">
                      {CHARGE_SPREAD_LABELS[h.default_spread_method] || h.default_spread_method}
                    </td>
                    <td className="px-4 py-2.5 text-text-main">
                      {CHARGE_ITC_LABELS[h.default_itc_eligibility] || h.default_itc_eligibility}
                    </td>
                    <td className="px-4 py-2.5 text-text-main">
                      {CHARGE_SIGN_LABELS[h.allowed_sign] || h.allowed_sign}
                    </td>
                    <td className="px-4 py-2.5 text-center">
                      <span
                        className={`inline-flex rounded-full px-2 py-0.5 text-[10px] font-semibold ${
                          h.is_active ? "bg-accent-soft text-accent" : "bg-canvas text-text-muted"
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
                          className="rounded-btn p-1 text-text-muted hover:bg-canvas hover:text-accent cursor-pointer transition-colors"
                          title="Edit Charge Head"
                        >
                          <Edit2 className="h-3.5 w-3.5" />
                        </button>
                        <button
                          onClick={() => handleDeleteChargeHead(h)}
                          className="rounded-btn p-1 text-text-muted hover:bg-canvas hover:text-red-500 cursor-pointer transition-colors"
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
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4">
          <div className="w-full max-w-2xl rounded-card bg-surface p-6 shadow-2xl border border-border-main max-h-[90vh] overflow-y-auto">
            <div className="flex items-center justify-between border-b border-border-main pb-3">
              <h2 className="text-base font-bold text-text-main">
                {editingProduct ? "Edit Product" : "Add New Product"}
              </h2>
              <button
                onClick={() => setIsProductModalOpen(false)}
                className="text-text-muted hover:text-text-main transition-colors"
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            <form onSubmit={handleSaveProduct} className="mt-4 space-y-4">
              <div className="grid grid-cols-2 gap-4">
                <div>
                  <label className="block text-[11px] font-semibold uppercase tracking-wider text-text-muted">Product Name *</label>
                  <input
                    type="text"
                    required
                    value={prodForm.name || ""}
                    onChange={(e) => setProdForm({ ...prodForm, name: e.target.value })}
                    className="mt-1 w-full rounded-input border border-border-main bg-surface p-2 text-xs text-text-main shadow-2xs focus:border-accent focus:outline-none focus:ring-1 focus:ring-accent"
                    placeholder="e.g. Paracetamol 650mg"
                  />
                </div>
                <div>
                  <label className="block text-[11px] font-semibold uppercase tracking-wider text-text-muted">Barcode *</label>
                  <input
                    type="text"
                    required
                    value={prodForm.barcode || ""}
                    onChange={(e) => setProdForm({ ...prodForm, barcode: e.target.value })}
                    className="mt-1 w-full rounded-input border border-border-main bg-surface p-2 text-xs font-mono tabular-nums text-text-main shadow-2xs focus:border-accent focus:outline-none focus:ring-1 focus:ring-accent"
                    placeholder="8901234567890"
                  />
                </div>
              </div>

              <div className="grid grid-cols-2 gap-4">
                <div>
                  <label className="block text-[11px] font-semibold uppercase tracking-wider text-text-muted">HSN / SAC Code</label>
                  <input
                    type="text"
                    value={prodForm.hsn_sac_code || ""}
                    onChange={(e) => setProdForm({ ...prodForm, hsn_sac_code: e.target.value })}
                    className="mt-1 w-full rounded-input border border-border-main bg-surface p-2 text-xs font-mono tabular-nums text-text-main shadow-2xs focus:border-accent focus:outline-none focus:ring-1 focus:ring-accent"
                    placeholder="30049099"
                  />
                </div>
                <div>
                  <label className="block text-[11px] font-semibold uppercase tracking-wider text-text-muted">GST Rate (%)</label>
                  <select
                    value={prodForm.gst_percent ?? 12}
                    onChange={(e) => setProdForm({ ...prodForm, gst_percent: Number(e.target.value) })}
                    className="mt-1 w-full rounded-input border border-border-main bg-surface p-2 text-xs text-text-main shadow-2xs focus:border-accent focus:outline-none"
                  >
                    <option value={0}>0% (Exempt)</option>
                    <option value={5}>5%</option>
                    <option value={12}>12%</option>
                    <option value={18}>18%</option>
                    <option value={28}>28%</option>
                  </select>
                </div>
              </div>

              {/* Packaging Ratio & Units */}
              <div className="rounded-card border border-border-main bg-canvas/40 p-3.5">
                <div className="text-[11px] font-bold text-text-main uppercase tracking-wider mb-2 flex items-center justify-between">
                  <div className="flex items-center gap-1.5">
                    <Scale className="h-3.5 w-3.5 text-accent" />
                    <span>Packaging Ratio & Unit of Measure</span>
                  </div>
                  <span className="text-[10px] text-text-muted font-normal lowercase">
                    (Auto-creates units in Master if new)
                  </span>
                </div>
                <div className="flex items-center gap-2">
                  <div className="flex-1">
                    <span className="text-[10px] text-text-muted font-semibold block mb-0.5">1 Parent Unit (Pack / Box)</span>
                    <UnitAutocompleteInput
                      value={prodForm.unit_name || ""}
                      onChange={(val) => setProdForm({ ...prodForm, unit_name: val })}
                      units={units}
                      placeholder="e.g. Strip, Box, Bottle"
                      className="w-full rounded-input border border-border-main bg-surface p-2 text-xs font-semibold text-text-main shadow-2xs focus:border-accent focus:outline-none focus:ring-1 focus:ring-accent"
                    />
                  </div>
                  <span className="text-sm font-black text-text-muted mt-4">=</span>
                  <div className="w-24">
                    <span className="text-[10px] text-accent font-bold block mb-0.5">Contains Qty</span>
                    <input
                      type="number"
                      min="1"
                      value={prodForm.units_per_pack || 1}
                      onChange={(e) => setProdForm({ ...prodForm, units_per_pack: Math.max(1, Number(e.target.value) || 1) })}
                      className="w-full rounded-input border border-accent bg-surface p-2 text-xs font-mono font-bold text-accent text-center shadow-2xs focus:border-accent focus:outline-none focus:ring-1 focus:ring-accent"
                    />
                  </div>
                  <div className="flex-1">
                    <span className="text-[10px] text-text-muted font-semibold block mb-0.5">Base Unit (Loose / Sub-unit)</span>
                    <UnitAutocompleteInput
                      value={prodForm.sub_unit_name || ""}
                      onChange={(val) => setProdForm({ ...prodForm, sub_unit_name: val })}
                      units={units}
                      placeholder="e.g. Tabs, Piece, ml, g"
                      className="w-full rounded-input border border-border-main bg-surface p-2 text-xs font-semibold text-text-main shadow-2xs focus:border-accent focus:outline-none focus:ring-1 focus:ring-accent"
                    />
                  </div>
                </div>
              </div>

              <div className="grid grid-cols-5 gap-4">
                <div>
                  <label className="block text-[11px] font-semibold uppercase tracking-wider text-text-muted">MRP (₹)</label>
                  <input
                    type="number"
                    step="0.01"
                    value={prodForm.mrp || ""}
                    onChange={(e) => setProdForm({ ...prodForm, mrp: Number(e.target.value) })}
                    className="mt-1 w-full rounded-input border border-border-main bg-surface p-2 text-xs font-mono tabular-nums font-medium text-text-main shadow-2xs focus:border-accent focus:outline-none focus:ring-1 focus:ring-accent"
                  />
                </div>
                <div>
                  <label className="block text-[11px] font-semibold uppercase tracking-wider text-text-muted">Selling Rate (₹)</label>
                  <input
                    type="number"
                    step="0.01"
                    value={prodForm.sel_rate || ""}
                    onChange={(e) => setProdForm({ ...prodForm, sel_rate: Number(e.target.value) })}
                    className="mt-1 w-full rounded-input border border-border-main bg-surface p-2 text-xs font-mono tabular-nums font-semibold text-accent shadow-2xs focus:border-accent focus:outline-none focus:ring-1 focus:ring-accent"
                  />
                </div>
                <div>
                  <label className="block text-[11px] font-semibold uppercase tracking-wider text-text-muted">PTR (₹)</label>
                  <input
                    type="number"
                    step="0.01"
                    value={prodForm.ptr || ""}
                    onChange={(e) => setProdForm({ ...prodForm, ptr: Number(e.target.value) })}
                    className="mt-1 w-full rounded-input border border-border-main bg-surface p-2 text-xs font-mono tabular-nums text-text-muted shadow-2xs focus:border-accent focus:outline-none focus:ring-1 focus:ring-accent"
                  />
                </div>
                <div>
                  <label className="block text-[11px] font-semibold uppercase tracking-wider text-text-muted">PTS (₹)</label>
                  <input
                    type="number"
                    step="0.01"
                    value={prodForm.pts || ""}
                    onChange={(e) => setProdForm({ ...prodForm, pts: Number(e.target.value) })}
                    className="mt-1 w-full rounded-input border border-border-main bg-surface p-2 text-xs font-mono tabular-nums text-text-muted shadow-2xs focus:border-accent focus:outline-none focus:ring-1 focus:ring-accent"
                  />
                </div>
                <div>
                  <label className="block text-[11px] font-semibold uppercase tracking-wider text-text-muted">PTSS (₹)</label>
                  <input
                    type="number"
                    step="0.01"
                    value={prodForm.ptss || ""}
                    onChange={(e) => setProdForm({ ...prodForm, ptss: Number(e.target.value) })}
                    className="mt-1 w-full rounded-input border border-border-main bg-surface p-2 text-xs font-mono tabular-nums text-text-muted shadow-2xs focus:border-accent focus:outline-none focus:ring-1 focus:ring-accent"
                  />
                </div>
              </div>

              <div className="grid grid-cols-3 gap-4">
                <div>
                  <label className="block text-[11px] font-semibold uppercase tracking-wider text-text-muted">Generic Composition</label>
                  <input
                    type="text"
                    value={prodForm.generic_name || ""}
                    onChange={(e) => setProdForm({ ...prodForm, generic_name: e.target.value })}
                    className="mt-1 w-full rounded-input border border-border-main bg-surface p-2 text-xs text-text-main shadow-2xs focus:border-accent focus:outline-none focus:ring-1 focus:ring-accent"
                    placeholder="e.g. Paracetamol IP"
                  />
                </div>
                <div>
                  <label className="block text-[11px] font-semibold uppercase tracking-wider text-text-muted">Rack / Shelf</label>
                  <div className="flex gap-2 mt-1">
                    <input
                      type="text"
                      placeholder="Rack"
                      value={prodForm.rack_location || ""}
                      onChange={(e) => setProdForm({ ...prodForm, rack_location: e.target.value })}
                      className="w-1/2 rounded-input border border-border-main bg-surface p-2 text-xs text-text-main shadow-2xs focus:border-accent focus:outline-none focus:ring-1 focus:ring-accent"
                    />
                    <input
                      type="text"
                      placeholder="Shelf"
                      value={prodForm.shelf_location || ""}
                      onChange={(e) => setProdForm({ ...prodForm, shelf_location: e.target.value })}
                      className="w-1/2 rounded-input border border-border-main bg-surface p-2 text-xs text-text-main shadow-2xs focus:border-accent focus:outline-none focus:ring-1 focus:ring-accent"
                    />
                  </div>
                </div>
                <div>
                  <label className="block text-[11px] font-semibold uppercase tracking-wider text-text-muted">Reorder Level</label>
                  <input
                    type="number"
                    value={prodForm.reorder_level || 10}
                    onChange={(e) => setProdForm({ ...prodForm, reorder_level: Number(e.target.value) })}
                    className="mt-1 w-full rounded-input border border-border-main bg-surface p-2 text-xs font-mono tabular-nums text-text-main shadow-2xs focus:border-accent focus:outline-none focus:ring-1 focus:ring-accent"
                  />
                </div>
              </div>

              <div className="flex justify-end gap-3 pt-3 border-t border-border-main">
                <button
                  type="button"
                  onClick={() => setIsProductModalOpen(false)}
                  className="rounded-btn px-4 py-2 text-xs font-semibold text-text-muted hover:bg-canvas transition-colors"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className="rounded-btn bg-accent px-4 py-2 text-xs font-semibold text-white hover:bg-accent/90 shadow-xs cursor-pointer transition-colors"
                >
                  Save Product
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Batch Modal */}
      {isBatchModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4">
          <div className="w-full max-w-lg rounded-card bg-surface p-6 shadow-2xl border border-border-main">
            <div className="flex items-center justify-between border-b border-border-main pb-3">
              <h2 className="text-base font-bold text-text-main">
                {editingBatch ? "Edit Batch" : "Add Product Batch"}
              </h2>
              <button
                onClick={() => setIsBatchModalOpen(false)}
                className="text-text-muted hover:text-text-main transition-colors"
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            <form onSubmit={handleSaveBatch} className="mt-4 space-y-4">
              <div>
                <label className="block text-[11px] font-semibold uppercase tracking-wider text-text-muted">Product *</label>
                <select
                  required
                  value={batchForm.product_id || ""}
                  onChange={(e) => setBatchForm({ ...batchForm, product_id: e.target.value })}
                  className="mt-1 w-full rounded-input border border-border-main bg-surface p-2 text-xs text-text-main shadow-2xs focus:border-accent focus:outline-none"
                >
                  <option value="">Select Product...</option>
                  {products.map((p) => (
                    <option key={p.id} value={p.id}>{p.name} ({p.barcode || "No barcode"})</option>
                  ))}
                </select>
              </div>

              <div className="grid grid-cols-2 gap-4">
                <div>
                  <label className="block text-[11px] font-semibold uppercase tracking-wider text-text-muted">Batch No *</label>
                  <input
                    type="text"
                    required
                    value={batchForm.batch_no || ""}
                    onChange={(e) => setBatchForm({ ...batchForm, batch_no: e.target.value })}
                    className="mt-1 w-full rounded-input border border-border-main bg-surface p-2 text-xs font-mono tabular-nums font-bold uppercase text-text-main shadow-2xs focus:border-accent focus:outline-none focus:ring-1 focus:ring-accent"
                    placeholder="BATCH-123"
                  />
                </div>
                <div>
                  <label className="block text-[11px] font-semibold uppercase tracking-wider text-text-muted">Expiry Date (YYYY-MM) *</label>
                  <input
                    type="text"
                    required
                    pattern="^\d{4}-(0[1-9]|1[0-2])$"
                    value={batchForm.expiry_date || ""}
                    onChange={(e) => setBatchForm({ ...batchForm, expiry_date: e.target.value })}
                    className="mt-1 w-full rounded-input border border-border-main bg-surface p-2 text-xs font-mono tabular-nums text-text-main shadow-2xs focus:border-accent focus:outline-none focus:ring-1 focus:ring-accent"
                    placeholder="2027-12"
                  />
                </div>
              </div>

              <div className="grid grid-cols-3 gap-4">
                <div>
                  <label className="block text-[11px] font-semibold uppercase tracking-wider text-text-muted">Initial Stock Qty</label>
                  <input
                    type="number"
                    min="0"
                    value={batchForm.stock_qty || 0}
                    onChange={(e) => setBatchForm({ ...batchForm, stock_qty: Number(e.target.value) })}
                    className="mt-1 w-full rounded-input border border-border-main bg-surface p-2 text-xs font-mono tabular-nums font-bold text-text-main shadow-2xs focus:border-accent focus:outline-none focus:ring-1 focus:ring-accent"
                  />
                </div>
                <div>
                  <label className="block text-[11px] font-semibold uppercase tracking-wider text-text-muted">Purchase Rate (₹)</label>
                  <input
                    type="number"
                    step="0.01"
                    value={batchForm.purchase_rate || 0}
                    onChange={(e) => setBatchForm({ ...batchForm, purchase_rate: Number(e.target.value) })}
                    className="mt-1 w-full rounded-input border border-border-main bg-surface p-2 text-xs font-mono tabular-nums text-text-muted shadow-2xs focus:border-accent focus:outline-none focus:ring-1 focus:ring-accent"
                  />
                </div>
                <div>
                  <label className="block text-[11px] font-semibold uppercase tracking-wider text-text-muted">Selling Rate (₹)</label>
                  <input
                    type="number"
                    step="0.01"
                    value={batchForm.selling_rate || 0}
                    onChange={(e) => setBatchForm({ ...batchForm, selling_rate: Number(e.target.value) })}
                    className="mt-1 w-full rounded-input border border-border-main bg-surface p-2 text-xs font-mono tabular-nums font-bold text-accent shadow-2xs focus:border-accent focus:outline-none focus:ring-1 focus:ring-accent"
                  />
                </div>
              </div>

              <div className="flex justify-end gap-3 pt-3 border-t border-border-main">
                <button
                  type="button"
                  onClick={() => setIsBatchModalOpen(false)}
                  className="rounded-btn px-4 py-2 text-xs font-semibold text-text-muted hover:bg-canvas transition-colors"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className="rounded-btn bg-accent px-4 py-2 text-xs font-semibold text-white hover:bg-accent/90 shadow-xs cursor-pointer transition-colors"
                >
                  Save Batch
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Party Modal */}
      {isPartyModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4">
          <div className="w-full max-w-lg rounded-card bg-surface p-6 shadow-2xl border border-border-main">
            <div className="flex items-center justify-between border-b border-border-main pb-3">
              <h2 className="text-base font-bold text-text-main">
                {editingParty ? "Edit Party" : "Add Master Party"}
              </h2>
              <button
                onClick={() => setIsPartyModalOpen(false)}
                className="text-text-muted hover:text-text-main transition-colors"
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            <form onSubmit={handleSaveParty} className="mt-4 space-y-4">
              <div className="grid grid-cols-2 gap-4">
                <div>
                  <label className="block text-[11px] font-semibold uppercase tracking-wider text-text-muted">Party Type *</label>
                  <select
                    value={partyForm.type || "customer"}
                    onChange={(e) => setPartyForm({ ...partyForm, type: e.target.value as any })}
                    className="mt-1 w-full rounded-input border border-border-main bg-surface p-2 text-xs text-text-main shadow-2xs focus:border-accent focus:outline-none"
                  >
                    <option value="customer">Customer</option>
                    <option value="supplier">Supplier</option>
                    <option value="doctor">Doctor</option>
                    <option value="patient">Patient</option>
                  </select>
                </div>
                <div>
                  <label className="block text-[11px] font-semibold uppercase tracking-wider text-text-muted">Name *</label>
                  <input
                    type="text"
                    required
                    value={partyForm.name || ""}
                    onChange={(e) => setPartyForm({ ...partyForm, name: e.target.value })}
                    className="mt-1 w-full rounded-input border border-border-main bg-surface p-2 text-xs font-medium text-text-main shadow-2xs focus:border-accent focus:outline-none focus:ring-1 focus:ring-accent"
                    placeholder="Party Name"
                  />
                </div>
              </div>

              <div className="grid grid-cols-2 gap-4">
                <div>
                  <label className="block text-[11px] font-semibold uppercase tracking-wider text-text-muted">Mobile Phone (10 digits)</label>
                  <input
                    type="text"
                    value={partyForm.phone || ""}
                    onChange={(e) => setPartyForm({ ...partyForm, phone: e.target.value })}
                    className="mt-1 w-full rounded-input border border-border-main bg-surface p-2 text-xs font-mono tabular-nums text-text-main shadow-2xs focus:border-accent focus:outline-none focus:ring-1 focus:ring-accent"
                    placeholder="9876543210"
                  />
                </div>
                <div>
                  <label className="block text-[11px] font-semibold uppercase tracking-wider text-text-muted">GSTIN (15 characters)</label>
                  <input
                    type="text"
                    value={partyForm.gstin || ""}
                    onChange={(e) => setPartyForm({ ...partyForm, gstin: e.target.value.toUpperCase() })}
                    className="mt-1 w-full rounded-input border border-border-main bg-surface p-2 text-xs font-mono tabular-nums uppercase text-text-main shadow-2xs focus:border-accent focus:outline-none focus:ring-1 focus:ring-accent"
                    placeholder="32AAAAA0000A1Z5"
                  />
                </div>
              </div>

              {partyForm.type === "doctor" && (
                <div>
                  <label className="block text-[11px] font-semibold uppercase tracking-wider text-text-muted">Medical Reg No</label>
                  <input
                    type="text"
                    value={partyForm.medical_reg_no || ""}
                    onChange={(e) => setPartyForm({ ...partyForm, medical_reg_no: e.target.value })}
                    className="mt-1 w-full rounded-input border border-border-main bg-surface p-2 text-xs font-mono tabular-nums text-text-main shadow-2xs focus:border-accent focus:outline-none focus:ring-1 focus:ring-accent"
                    placeholder="KMC-98765"
                  />
                </div>
              )}

              <div>
                <label className="block text-[11px] font-semibold uppercase tracking-wider text-text-muted">Address / City</label>
                <textarea
                  rows={2}
                  value={partyForm.address || ""}
                  onChange={(e) => setPartyForm({ ...partyForm, address: e.target.value })}
                  className="mt-1 w-full rounded-input border border-border-main bg-surface p-2 text-xs text-text-main shadow-2xs focus:border-accent focus:outline-none focus:ring-1 focus:ring-accent"
                  placeholder="Street address, City, PIN"
                />
              </div>

              {partyForm.type === "customer" && (
                <div className="grid grid-cols-2 gap-4">
                  <div>
                    <label className="block text-[11px] font-semibold uppercase tracking-wider text-text-muted">Credit Limit (₹)</label>
                    <input
                      type="number"
                      value={partyForm.credit_limit || 0}
                      onChange={(e) => setPartyForm({ ...partyForm, credit_limit: Number(e.target.value) })}
                      className="mt-1 w-full rounded-input border border-border-main bg-surface p-2 text-xs font-mono tabular-nums text-text-main shadow-2xs focus:border-accent focus:outline-none focus:ring-1 focus:ring-accent"
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] font-semibold uppercase tracking-wider text-text-muted">Opening Balance (₹)</label>
                    <input
                      type="number"
                      value={partyForm.outstanding_balance || 0}
                      onChange={(e) => setPartyForm({ ...partyForm, outstanding_balance: Number(e.target.value) })}
                      className="mt-1 w-full rounded-input border border-border-main bg-surface p-2 text-xs font-mono tabular-nums text-text-main shadow-2xs focus:border-accent focus:outline-none focus:ring-1 focus:ring-accent"
                    />
                  </div>
                </div>
              )}

              <div className="flex justify-end gap-3 pt-3 border-t border-border-main">
                <button
                  type="button"
                  onClick={() => setIsPartyModalOpen(false)}
                  className="rounded-btn px-4 py-2 text-xs font-semibold text-text-muted hover:bg-canvas transition-colors"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className="rounded-btn bg-accent px-4 py-2 text-xs font-semibold text-white hover:bg-accent/90 shadow-xs cursor-pointer transition-colors"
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
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4">
          <div className="w-full max-w-md rounded-card bg-surface p-6 shadow-2xl border border-border-main">
            <div className="flex items-center justify-between border-b border-border-main pb-3">
              <h2 className="text-base font-bold text-text-main">
                {discForm.rule_id ? "Edit Discount Schema" : "Add Discount Schema"}
              </h2>
              <button
                onClick={() => setIsDiscountModalOpen(false)}
                className="text-text-muted hover:text-text-main transition-colors"
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            <form onSubmit={handleSaveDiscountRule} className="mt-4 space-y-4">
              <div>
                <label className="block text-[11px] font-semibold uppercase tracking-wider text-text-muted">Rule Name *</label>
                <input
                  type="text"
                  required
                  value={discForm.name || ""}
                  onChange={(e) => setDiscForm({ ...discForm, name: e.target.value })}
                  className="mt-1 w-full rounded-input border border-border-main bg-surface p-2 text-xs text-text-main shadow-2xs focus:border-accent focus:outline-none focus:ring-1 focus:ring-accent"
                  placeholder="e.g. Festival 5% Off"
                />
              </div>

              <div>
                <label className="block text-[11px] font-semibold uppercase tracking-wider text-text-muted">Rule Type</label>
                <select
                  value={discForm.rule_type || "percentage"}
                  onChange={(e) => setDiscForm({ ...discForm, rule_type: e.target.value as any })}
                  className="mt-1 w-full rounded-input border border-border-main bg-surface p-2 text-xs text-text-main shadow-2xs focus:border-accent focus:outline-none"
                >
                  <option value="percentage">Percentage Discount</option>
                  <option value="buy_x_get_y">Buy X Get Y Free</option>
                  <option value="customer_type">Customer Type Tier</option>
                </select>
              </div>

              {discForm.rule_type === "percentage" && (
                <div className="grid grid-cols-2 gap-4">
                  <div>
                    <label className="block text-[11px] font-semibold uppercase tracking-wider text-text-muted">Discount %</label>
                    <input
                      type="number"
                      min="0"
                      max="100"
                      value={discForm.discount_percent ?? 0}
                      onChange={(e) => setDiscForm({ ...discForm, discount_percent: Number(e.target.value) })}
                      className="mt-1 w-full rounded-input border border-border-main bg-surface p-2 text-xs font-mono tabular-nums font-bold text-accent shadow-2xs focus:border-accent focus:outline-none focus:ring-1 focus:ring-accent"
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] font-semibold uppercase tracking-wider text-text-muted">Min Quantity</label>
                    <input
                      type="number"
                      min="1"
                      value={discForm.min_quantity ?? 1}
                      onChange={(e) => setDiscForm({ ...discForm, min_quantity: Number(e.target.value) })}
                      className="mt-1 w-full rounded-input border border-border-main bg-surface p-2 text-xs font-mono tabular-nums text-text-main shadow-2xs focus:border-accent focus:outline-none focus:ring-1 focus:ring-accent"
                    />
                  </div>
                </div>
              )}

              {discForm.rule_type === "buy_x_get_y" && (
                <div className="grid grid-cols-2 gap-4">
                  <div>
                    <label className="block text-[11px] font-semibold uppercase tracking-wider text-text-muted">Buy Qty (X) *</label>
                    <input
                      type="number"
                      min="1"
                      required
                      value={discForm.min_quantity ?? 1}
                      onChange={(e) => setDiscForm({ ...discForm, min_quantity: Number(e.target.value) })}
                      className="mt-1 w-full rounded-input border border-border-main bg-surface p-2 text-xs font-mono tabular-nums font-bold text-text-main shadow-2xs focus:border-accent focus:outline-none focus:ring-1 focus:ring-accent"
                      placeholder="e.g. 3"
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] font-semibold uppercase tracking-wider text-text-muted">Get Free Qty (Y) *</label>
                    <input
                      type="number"
                      min="1"
                      required
                      value={discForm.free_quantity ?? 1}
                      onChange={(e) => setDiscForm({ ...discForm, free_quantity: Number(e.target.value) })}
                      className="mt-1 w-full rounded-input border border-border-main bg-surface p-2 text-xs font-mono tabular-nums font-bold text-accent shadow-2xs focus:border-accent focus:outline-none focus:ring-1 focus:ring-accent"
                      placeholder="e.g. 1"
                    />
                  </div>
                </div>
              )}

              {discForm.rule_type === "customer_type" && (
                <div className="space-y-4">
                  <div>
                    <label className="block text-[11px] font-semibold uppercase tracking-wider text-text-muted">Tier Discount %</label>
                    <input
                      type="number"
                      min="0"
                      max="100"
                      value={discForm.discount_percent ?? 0}
                      onChange={(e) => setDiscForm({ ...discForm, discount_percent: Number(e.target.value) })}
                      className="mt-1 w-full rounded-input border border-border-main bg-surface p-2 text-xs font-mono tabular-nums font-bold text-accent shadow-2xs focus:border-accent focus:outline-none focus:ring-1 focus:ring-accent"
                      placeholder="e.g. 10"
                    />
                  </div>
                </div>
              )}

              <div className="flex justify-end gap-3 pt-3 border-t border-border-main">
                <button
                  type="button"
                  onClick={() => setIsDiscountModalOpen(false)}
                  className="rounded-btn px-4 py-2 text-xs font-semibold text-text-muted hover:bg-canvas transition-colors"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className="rounded-btn bg-accent px-4 py-2 text-xs font-semibold text-white hover:bg-accent/90 shadow-xs cursor-pointer transition-colors"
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
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4">
          <div className="w-full max-w-md rounded-card bg-surface p-6 shadow-2xl border border-border-main">
            <div className="flex items-center justify-between border-b border-border-main pb-3">
              <div className="flex items-center gap-2">
                <div className="rounded-btn bg-accent-soft p-1.5 text-accent">
                  <Scale className="h-4 w-4" />
                </div>
                <h2 className="text-base font-bold text-text-main">
                  {editingUnit ? "Edit Unit of Measure" : "Add New Unit of Measure"}
                </h2>
              </div>
              <button
                onClick={() => setIsUnitModalOpen(false)}
                className="text-text-muted hover:text-text-main transition-colors cursor-pointer"
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            <form onSubmit={handleSaveUnit} className="mt-4 space-y-4">
              <div>
                <label className="block text-[11px] font-semibold uppercase tracking-wider text-text-muted">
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
                  className="mt-1 w-full rounded-input border border-border-main bg-surface p-2 text-xs text-text-main shadow-2xs focus:border-accent focus:outline-none focus:ring-1 focus:ring-accent"
                />
              </div>

              <div>
                <label className="block text-[11px] font-semibold uppercase tracking-wider text-text-muted">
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
                  className="mt-1 w-full rounded-input border border-border-main bg-surface p-2 text-xs font-mono font-bold text-accent uppercase shadow-2xs focus:border-accent focus:outline-none focus:ring-1 focus:ring-accent"
                />
              </div>

              <div>
                <label className="block text-[11px] font-semibold uppercase tracking-wider text-text-muted">
                  Decimal Precision
                </label>
                <select
                  value={unitForm.precision ?? 0}
                  onChange={(e) =>
                    setUnitForm({ ...unitForm, precision: Number(e.target.value) })
                  }
                  className="mt-1 w-full rounded-input border border-border-main bg-surface p-2 text-xs text-text-main shadow-2xs focus:border-accent focus:outline-none"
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
                  className="rounded border-border-main text-accent focus:ring-accent h-4 w-4"
                />
                <label
                  htmlFor="unit_active"
                  className="text-xs font-medium text-text-main cursor-pointer"
                >
                  Is Active for Inventory and Billing
                </label>
              </div>

              <div className="flex justify-end gap-2 border-t border-border-main pt-4">
                <button
                  type="button"
                  onClick={() => setIsUnitModalOpen(false)}
                  className="rounded-btn border border-border-main px-4 py-2 text-xs font-semibold text-text-muted hover:bg-canvas cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className="rounded-btn bg-accent px-4 py-2 text-xs font-semibold text-white shadow-xs hover:bg-accent/90 cursor-pointer"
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
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4">
          <div className="w-full max-w-md rounded-card bg-surface p-6 shadow-2xl border border-border-main">
            <div className="flex items-center justify-between border-b border-border-main pb-3">
              <h2 className="text-base font-bold text-text-main">Reassign products before deleting</h2>
              <button
                onClick={() => setUnitReassign(null)}
                className="text-text-muted hover:text-text-main transition-colors cursor-pointer"
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            <div className="mt-4 space-y-3 text-xs text-text-main">
              <p>
                Unit <strong>"{unitReassign.unit.name}" ({unitReassign.unit.symbol})</strong> is
                assigned to {unitReassign.references.length} product{unitReassign.references.length === 1 ? "" : "s"}.
                Choose a replacement unit to move them onto, then the unit can be deleted.
              </p>
              <ul className="max-h-32 overflow-y-auto rounded-btn border border-border-main bg-canvas p-2 space-y-1">
                {unitReassign.references.map((name) => (
                  <li key={name} className="truncate">• {name}</li>
                ))}
              </ul>
              <div>
                <label className="block text-[11px] font-semibold uppercase tracking-wider text-text-muted">
                  Replacement unit *
                </label>
                <select
                  value={unitReassignTarget}
                  onChange={(e) => setUnitReassignTarget(e.target.value)}
                  className="mt-1 w-full rounded-input border border-border-main bg-surface p-2 text-xs text-text-main shadow-2xs focus:border-accent focus:outline-none focus:ring-1 focus:ring-accent"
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

            <div className="flex justify-end gap-2 border-t border-border-main pt-4 mt-4">
              <button
                onClick={() => setUnitReassign(null)}
                className="rounded-btn border border-border-main px-4 py-2 text-xs font-semibold text-text-muted hover:bg-canvas cursor-pointer"
              >
                Cancel
              </button>
              <button
                onClick={handleConfirmUnitReassign}
                disabled={!unitReassignTarget}
                className="rounded-btn bg-red-500 px-4 py-2 text-xs font-semibold text-white shadow-xs hover:bg-red-600 cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
              >
                Reassign &amp; Delete Unit
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Add / edit a per-store charge head */}
      {isChargeHeadModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4">
          <div className="w-full max-w-md rounded-card bg-surface p-6 shadow-2xl border border-border-main">
            <div className="flex items-center justify-between border-b border-border-main pb-3">
              <div className="flex items-center gap-2">
                <div className="rounded-btn bg-accent-soft p-1.5 text-accent">
                  <Receipt className="h-4 w-4" />
                </div>
                <h2 className="text-base font-bold text-text-main">
                  {editingChargeHead ? "Edit Charge Head" : "Add Charge Head"}
                </h2>
              </div>
              <button
                onClick={() => setIsChargeHeadModalOpen(false)}
                className="text-text-muted hover:text-text-main transition-colors cursor-pointer"
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            <form onSubmit={handleSaveChargeHead} className="mt-4 space-y-4">
              <div>
                <label className="block text-[11px] font-semibold uppercase tracking-wider text-text-muted">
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
                  className="mt-1 w-full rounded-input border border-border-main bg-surface p-2 text-xs text-text-main shadow-2xs focus:border-accent focus:outline-none focus:ring-1 focus:ring-accent"
                />
              </div>

              <div className="grid grid-cols-2 gap-4">
                <div>
                  <label className="block text-[11px] font-semibold uppercase tracking-wider text-text-muted">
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
                    className="mt-1 w-full rounded-input border border-border-main bg-surface p-2 text-xs font-mono font-bold text-accent uppercase shadow-2xs focus:border-accent focus:outline-none focus:ring-1 focus:ring-accent"
                  />
                </div>
                <div>
                  <label className="block text-[11px] font-semibold uppercase tracking-wider text-text-muted">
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
                    className="mt-1 w-full rounded-input border border-border-main bg-surface p-2 text-xs font-mono text-text-main shadow-2xs focus:border-accent focus:outline-none focus:ring-1 focus:ring-accent"
                  />
                  <p className="mt-1 text-[10px] text-text-muted">
                    Blank posts the charge under the default service code 996799.
                  </p>
                </div>
              </div>

              <div className="grid grid-cols-2 gap-4">
                <div>
                  <label className="block text-[11px] font-semibold uppercase tracking-wider text-text-muted">
                    Ledger Type
                  </label>
                  <select
                    value={chargeHeadForm.ledger_type || "expense"}
                    onChange={(e) =>
                      setChargeHeadForm({ ...chargeHeadForm, ledger_type: e.target.value as ChargeHeadMaster["ledger_type"] })
                    }
                    className="mt-1 w-full rounded-input border border-border-main bg-surface p-2 text-xs text-text-main shadow-2xs focus:border-accent focus:outline-none"
                  >
                    <option value="expense">Expense — purchase side</option>
                    <option value="income">Income — sales side</option>
                  </select>
                </div>
                <div>
                  <label className="block text-[11px] font-semibold uppercase tracking-wider text-text-muted">
                    Applicable GST %
                  </label>
                  <input
                    type="number"
                    min={0}
                    max={100}
                    step={0.01}
                    value={chargeHeadForm.gst_percent ?? 0}
                    onChange={(e) =>
                      setChargeHeadForm({ ...chargeHeadForm, gst_percent: e.target.value === "" ? 0 : Number(e.target.value) })
                    }
                    disabled={chargeHeadForm.include_in_assessable === true}
                    className="mt-1 w-full rounded-input border border-border-main bg-surface p-2 text-xs font-mono text-text-main shadow-2xs focus:border-accent focus:outline-none focus:ring-1 focus:ring-accent disabled:bg-canvas disabled:text-text-muted"
                  />
                  <p className="mt-1 text-[10px] text-text-muted">
                    The charge line's own tax rate (0, 5, 12, 18, 28…).
                  </p>
                </div>
              </div>

              <div className="flex items-start gap-2 rounded-input border border-border-main bg-canvas/40 p-2.5">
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
                  className="mt-0.5 rounded border-border-main text-accent focus:ring-accent h-4 w-4"
                />
                <label htmlFor="charge_head_assessable" className="cursor-pointer">
                  <span className="block text-xs font-medium text-text-main">
                    Include in assessable value
                  </span>
                  <span className="block text-[10px] text-text-muted">
                    Yes: the charge is spread across the items and taxed at each item's rate.
                    No: the charge is taxed at its own GST % above.
                  </span>
                </label>
              </div>

              <div className="grid grid-cols-2 gap-4">
                <div>
                  <label className="block text-[11px] font-semibold uppercase tracking-wider text-text-muted">
                    Default Treatment
                  </label>
                  <select
                    value={chargeHeadForm.include_in_assessable ? "add_to_cost" : chargeHeadForm.default_treatment || "add_to_cost"}
                    onChange={(e) =>
                      setChargeHeadForm({ ...chargeHeadForm, default_treatment: e.target.value as ChargeHeadMaster["default_treatment"] })
                    }
                    disabled={chargeHeadForm.include_in_assessable === true}
                    className="mt-1 w-full rounded-input border border-border-main bg-surface p-2 text-xs text-text-main shadow-2xs focus:border-accent focus:outline-none disabled:bg-canvas disabled:text-text-muted"
                  >
                    <option value="add_to_cost">Add to item cost</option>
                    <option value="expense">Book as expense</option>
                  </select>
                </div>
                <div>
                  <label className="block text-[11px] font-semibold uppercase tracking-wider text-text-muted">
                    Spread By
                  </label>
                  <select
                    value={chargeHeadForm.default_spread_method || "value"}
                    onChange={(e) =>
                      setChargeHeadForm({ ...chargeHeadForm, default_spread_method: e.target.value as ChargeHeadMaster["default_spread_method"] })
                    }
                    className="mt-1 w-full rounded-input border border-border-main bg-surface p-2 text-xs text-text-main shadow-2xs focus:border-accent focus:outline-none"
                  >
                    <option value="value">Item value</option>
                    <option value="quantity">Item quantity</option>
                    <option value="weight">Item weight</option>
                  </select>
                </div>
              </div>

              <div className="grid grid-cols-2 gap-4">
                <div>
                  <label className="block text-[11px] font-semibold uppercase tracking-wider text-text-muted">
                    Default ITC Eligibility
                  </label>
                  <select
                    value={chargeHeadForm.default_itc_eligibility || "eligible"}
                    onChange={(e) =>
                      setChargeHeadForm({ ...chargeHeadForm, default_itc_eligibility: e.target.value as ChargeHeadMaster["default_itc_eligibility"] })
                    }
                    className="mt-1 w-full rounded-input border border-border-main bg-surface p-2 text-xs text-text-main shadow-2xs focus:border-accent focus:outline-none"
                  >
                    <option value="eligible">Creditable</option>
                    <option value="blocked">Blocked (Sec 17(5))</option>
                    <option value="ineligible">Ineligible</option>
                    <option value="partial">Partial (50%)</option>
                  </select>
                </div>
                <div>
                  <label className="block text-[11px] font-semibold uppercase tracking-wider text-text-muted">
                    Allowed Sign
                  </label>
                  <select
                    value={chargeHeadForm.allowed_sign || "positive"}
                    onChange={(e) =>
                      setChargeHeadForm({ ...chargeHeadForm, allowed_sign: e.target.value as ChargeHeadMaster["allowed_sign"] })
                    }
                    className="mt-1 w-full rounded-input border border-border-main bg-surface p-2 text-xs text-text-main shadow-2xs focus:border-accent focus:outline-none"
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
                  className="rounded border-border-main text-accent focus:ring-accent h-4 w-4"
                />
                <label
                  htmlFor="charge_head_active"
                  className="text-xs font-medium text-text-main cursor-pointer"
                >
                  Available in {chargeHeadForm.ledger_type === "income" ? "sales invoice" : "purchase bill"} charges
                </label>
              </div>

              <div className="flex justify-end gap-2 border-t border-border-main pt-4">
                <button
                  type="button"
                  onClick={() => setIsChargeHeadModalOpen(false)}
                  className="rounded-btn border border-border-main px-4 py-2 text-xs font-semibold text-text-muted hover:bg-canvas cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className="rounded-btn bg-accent px-4 py-2 text-xs font-semibold text-white shadow-xs hover:bg-accent/90 cursor-pointer"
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
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4">
          <div className="w-full max-w-md rounded-card bg-surface p-6 shadow-2xl border border-border-main">
            <div className="flex items-center justify-between border-b border-border-main pb-3">
              <h2 className="text-base font-bold text-text-main">Reassign charge lines before deleting</h2>
              <button
                onClick={() => setChargeHeadReassign(null)}
                className="text-text-muted hover:text-text-main transition-colors cursor-pointer"
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            <div className="mt-4 space-y-3 text-xs text-text-main">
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
              <ul className="max-h-32 overflow-y-auto rounded-btn border border-border-main bg-canvas p-2 space-y-1">
                {chargeHeadReassign.references.map((ref) => (
                  <li key={ref.purchase_id} className="flex items-center justify-between gap-2">
                    <span className="truncate">• {ref.invoice_number}</span>
                    <span className="font-mono tabular-nums">₹{ref.amount.toFixed(2)}</span>
                  </li>
                ))}
              </ul>
              <div>
                <label className="block text-[11px] font-semibold uppercase tracking-wider text-text-muted">
                  Replacement charge head *
                </label>
                <select
                  value={chargeHeadReassignTarget}
                  onChange={(e) => setChargeHeadReassignTarget(e.target.value)}
                  className="mt-1 w-full rounded-input border border-border-main bg-surface p-2 text-xs text-text-main shadow-2xs focus:border-accent focus:outline-none focus:ring-1 focus:ring-accent"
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

            <div className="flex justify-end gap-2 border-t border-border-main pt-4 mt-4">
              <button
                onClick={() => setChargeHeadReassign(null)}
                className="rounded-btn border border-border-main px-4 py-2 text-xs font-semibold text-text-muted hover:bg-canvas cursor-pointer"
              >
                Cancel
              </button>
              <button
                onClick={handleConfirmChargeHeadReassign}
                disabled={!chargeHeadReassignTarget}
                className="rounded-btn bg-red-500 px-4 py-2 text-xs font-semibold text-white shadow-xs hover:bg-red-600 cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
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
