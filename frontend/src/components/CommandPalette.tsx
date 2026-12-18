import React, { useState, useEffect } from "react";
import { useNavigate } from "react-router-dom";
import {
  Search,
  LayoutDashboard,
  ShoppingCart,
  Truck,
  Package,
  FileBarChart,
  Database,
  Settings,
  PlusCircle,
  Maximize2,
  Minimize2,
  RefreshCw,
  X,
  ArrowRight,
  Shield,
  FileText,
  Undo2,
  ReceiptText,
  ArrowUpFromLine,
  ArrowRightLeft,
  Building2,
  UploadCloud,
  FileSpreadsheet,
  Layers,
} from "lucide-react";
import { reportRegistry } from "../reports/registry";
import { ModalLayer } from "../lib/modal/CentralModalManager";
import { Kbd } from "./ui/Kbd";
import { companySettingsService } from "../lib/settings/companySettingsService";
import { counterSessionService } from "../lib/auth/counterSessionService";
import { storeRegistryService } from "../lib/auth/storeRegistryService";

interface CommandPaletteProps {
  isOpen: boolean;
  onClose: () => void;
}

interface CommandItem {
  id: string;
  category: "Navigation" | "Billing & POS" | "Inventory" | "Reports" | "System" | "Multi-Store Workspace" | "Registered Stores" | string;
  title: string;
  subtitle: string;
  shortcut?: string;
  icon: React.ComponentType<{ className?: string }>;
  action: () => void;
}

export const CommandPalette: React.FC<CommandPaletteProps> = ({ isOpen, onClose }) => {
  const [query, setQuery] = useState("");
  const [selectedIndex, setSelectedIndex] = useState(0);
  const navigate = useNavigate();

  useEffect(() => {
    setSelectedIndex(0);
  }, [query]);

  // Handle ESC key to close modal safely without exiting fullscreen

  if (!isOpen) return null;

  const toggleFullscreen = () => {
    const docEl = document.documentElement as any;
    const doc = document as any;

    const requestFs =
      docEl.requestFullscreen ||
      docEl.webkitRequestFullscreen ||
      docEl.mozRequestFullScreen ||
      docEl.msRequestFullscreen;

    const exitFs =
      doc.exitFullscreen ||
      doc.webkitExitFullscreen ||
      doc.mozCancelFullScreen ||
      doc.msExitFullscreen;

    const isFs =
      doc.fullscreenElement ||
      doc.webkitFullscreenElement ||
      doc.mozFullScreenElement ||
      doc.msFullscreenElement;

    if (!isFs) {
      if (typeof requestFs === "function") {
        try {
          const res = requestFs.call(docEl);
          if (res && typeof res.catch === "function") res.catch(() => {});
        } catch {}
      }
    } else {
      if (typeof exitFs === "function") {
        try {
          const res = exitFs.call(doc);
          if (res && typeof res.catch === "function") res.catch(() => {});
        } catch {}
      }
    }
  };

  // PRF-001/003: this counter's document decides what the palette may offer —
  // no signed-in person is involved.
  const enabledMenus = companySettingsService.getSettings()?.enabled_menu_items || ["reports"];
  const isReportsAllowed =
    enabledMenus.includes("reports") && counterSessionService.allowsModule("reports");
  const accessibleReports = isReportsAllowed
    ? reportRegistry.getAll().filter((r) => counterSessionService.allowsReport(r.id))
    : [];

  const registeredStores = storeRegistryService.getStores();
  const activeStoreId = storeRegistryService.getActiveStore()?.id;

  const commands: CommandItem[] = [
    {
      id: "action_switch_store_dialog",
      category: "Multi-Store Workspace",
      title: "Switch Company / Store...",
      subtitle: "Open Tally-style company switcher to select another store or branch",
      shortcut: "Ctrl+Alt+S",
      icon: Building2,
      action: () => {
        onClose();
        // Trigger key event for Alt+S to open modal
        window.dispatchEvent(new KeyboardEvent("keydown", { key: "s", ctrlKey: true, altKey: true }));
      },
    },
    ...registeredStores.map((s) => ({
      id: `switch_store_${s.id}`,
      category: "Registered Stores",
      title: `Switch to: ${s.alias || s.name}`,
      subtitle: `${s.code} • ${s.counter_name}${s.id === activeStoreId ? " (Currently Active)" : ""}`,
      shortcut: s.id === activeStoreId ? "Active" : "Ctrl+Alt+S",
      icon: Building2,
      action: async () => {
        onClose();
        if (s.id !== activeStoreId) {
          try {
            await storeRegistryService.switchActiveStore(s.id);
            window.location.reload();
          } catch (e: any) {
            alert(e?.message || "Failed to switch store");
          }
        }
      },
    })),
    {
      id: "nav_dashboard",
      category: "Navigation",
      title: "Go to Dashboard",
      subtitle: "View live sales metrics, daily collection breakdown, and store health",
      shortcut: "Home",
      icon: LayoutDashboard,
      action: () => { navigate("/dashboard"); onClose(); },
    },
    {
      id: "nav_pos",
      category: "Billing & POS",
      title: "New Retail Sale (POS)",
      subtitle: "Open keyboard-first sales counter and barcode billing",
      shortcut: "F1",
      icon: ShoppingCart,
      action: () => { navigate("/pos"); onClose(); },
    },
    {
      id: "nav_bills",
      category: "Billing & POS",
      title: "Find & Manage Past Bills",
      subtitle: "Search, reprint, edit, or cancel customer invoices",
      shortcut: "F6",
      icon: FileText,
      action: () => { navigate("/bills"); onClose(); },
    },
    {
      id: "nav_sales_returns",
      category: "Billing & POS",
      title: "Sales Returns / Credit Notes",
      subtitle: "Process customer returns, issue credit notes, restore batch stock",
      shortcut: "F7",
      icon: Undo2,
      action: () => { navigate("/returns/sales"); onClose(); },
    },
    {
      id: "nav_customer_debit_notes",
      category: "Billing & POS",
      title: "Customer Debit Notes (B2B Multi-Invoice)",
      subtitle: "Reconcile received customer debit notes, auto-match invoices, and issue GST Credit Notes",
      shortcut: "Shift+F7",
      icon: Building2,
      action: () => { navigate("/returns/debit-notes"); onClose(); },
    },
    {
      id: "nav_expenses",
      category: "Billing & POS",
      title: "Go to Expenses",
      subtitle: "Record cash, bank and digital expenses paid from this counter's drawer",
      icon: ReceiptText,
      action: () => { navigate("/expenses"); onClose(); },
    },
    {
      id: "nav_purchase_returns",
      category: "Navigation",
      title: "Purchase Returns / Debit Notes",
      subtitle: "Return stock to supplier, issue debit notes, reverse input GST",
      shortcut: "Shift+F2",
      icon: ArrowUpFromLine,
      action: () => { navigate("/returns/purchases"); onClose(); },
    },
    {
      id: "nav_purchases",
      category: "Navigation",
      title: "Inward Purchase Register",
      subtitle: "Record supplier inward invoices and batch stocks",
      shortcut: "F2",
      icon: Truck,
      action: () => { navigate("/purchases"); onClose(); },
    },
    {
      id: "nav_stock",
      category: "Inventory",
      title: "Stock & Inventory Ledger",
      subtitle: "Audit double-entry movement, adjustments, and expiry",
      shortcut: "F3",
      icon: Package,
      action: () => { navigate("/stock"); onClose(); },
    },
    {
      id: "nav_inter_store_transfers",
      category: "Inventory",
      title: "Inter-Store Stock Transfers",
      subtitle: "Multi-product branch dispatch, in-transit tracking, and delivery challans",
      shortcut: "Shift+F3",
      icon: ArrowRightLeft,
      action: () => { navigate("/stock/transfers"); onClose(); },
    },
    ...(isReportsAllowed
      ? [
          {
            id: "nav_reports",
            category: "Reports" as const,
            title: "Statutory Reports & GSTR-1 Hub",
            subtitle: "Browse all accessible financial, GST, and stock reports",
            shortcut: "F4",
            icon: FileBarChart,
            action: () => { navigate("/reports"); onClose(); },
          },
          ...accessibleReports.map((r) => ({
            id: `nav_rep_${r.id}`,
            category: "Reports" as const,
            title: r.title,
            subtitle: r.description,
            icon: FileBarChart,
            action: () => { navigate(`/reports?report=${r.id}`); onClose(); },
          })),
        ]
      : []),
    {
      id: "nav_masters",
      category: "Navigation",
      title: "Master Data Management",
      subtitle: "Manage products, barcodes, parties, and discount schemas",
      shortcut: "F5",
      icon: Database,
      action: () => { navigate("/masters"); onClose(); },
    },
    {
      id: "nav_import_export",
      category: "Navigation",
      title: "Universal Import & Export Hub",
      subtitle: "Pluggable Excel/CSV data exchange, templates, and full store backup",
      shortcut: "F9",
      icon: Layers,
      action: () => { navigate("/import-export"); onClose(); },
    },
    {
      id: "nav_counters",
      category: "Navigation",
      title: "Store Counters & Fleet Topology",
      subtitle: "Monitor active cash counters, shifts, drawer balances, and failover status",
      shortcut: "F8",
      icon: Settings,
      action: () => { navigate("/counters"); onClose(); },
    },
    {
      id: "action_import_wizard_items",
      category: "Navigation",
      title: "Import Wizard: Products & Items",
      subtitle: "Upload Excel/CSV product catalog with Marg/Busy/Tally column auto-mapping",
      icon: UploadCloud,
      action: () => { navigate("/import-export?type=items"); onClose(); },
    },
    {
      id: "action_import_wizard_batches",
      category: "Navigation",
      title: "Import Wizard: Batches & Opening Stock",
      subtitle: "Upload batch numbers, expiry dates, and opening inventory balances",
      icon: UploadCloud,
      action: () => { navigate("/import-export?type=batches"); onClose(); },
    },
    {
      id: "action_import_wizard_parties",
      category: "Navigation",
      title: "Import Wizard: Customers & Suppliers",
      subtitle: "Bulk upload parties with GSTIN validation and contact details",
      icon: UploadCloud,
      action: () => { navigate("/import-export?type=customers"); onClose(); },
    },
    {
      id: "pos_columns_config",
      category: "Billing & POS",
      title: "Configure Billing Columns & Header Fields",
      subtitle: "Show/hide table columns, metadata, and adjust counter layout",
      shortcut: "Ctrl+Shift+C",
      icon: Settings,
      action: () => {
        navigate("/pos?openColumns=true");
        window.dispatchEvent(new CustomEvent("open-billing-columns-modal"));
        onClose();
      },
    },
    {
      id: "pos_preset_pharmacy",
      category: "Billing & POS",
      title: "Switch Billing Preset: Pharmacy",
      subtitle: "Show Batch, Expiry, Pack+Loose units, Doctor and Patient details",
      icon: Settings,
      action: () => {
        window.dispatchEvent(new CustomEvent("apply-billing-preset", { detail: { presetId: "pharmacy" } }));
        onClose();
      },
    },
    {
      id: "pos_preset_retail",
      category: "Billing & POS",
      title: "Switch Billing Preset: Retail",
      subtitle: "Streamlined retail layout with Product, Qty, MRP, Rate, and Discount",
      icon: Settings,
      action: () => {
        window.dispatchEvent(new CustomEvent("apply-billing-preset", { detail: { presetId: "retail" } }));
        onClose();
      },
    },
    {
      id: "pos_preset_fast_counter",
      category: "Billing & POS",
      title: "Switch Billing Preset: Fast Counter (Minimal)",
      subtitle: "Ultra-fast minimalist counter showing only Product, Qty, Rate, and Total",
      icon: Settings,
      action: () => {
        window.dispatchEvent(new CustomEvent("apply-billing-preset", { detail: { presetId: "fast_counter" } }));
        onClose();
      },
    },
    {
      id: "nav_settings",
      category: "System",
      title: "Terminal & Store Settings",
      subtitle: "Configure GSTIN, printer profiles, drug licenses, and logged-in devices",
      shortcut: "F10",
      icon: Settings,
      action: () => { navigate("/settings"); onClose(); },
    },
    {
      id: "action_fullscreen",
      category: "System",
      title: "Toggle Full-Screen Mode",
      subtitle: "Maximize POS terminal for distraction-free billing",
      shortcut: "F11",
      icon: Maximize2,
      action: () => { toggleFullscreen(); onClose(); },
    },
  ];

  const COMMAND_MENU_GUARDS: Record<string, string> = {
    nav_dashboard: "dashboard",
    nav_pos: "pos",
    nav_bills: "bills",
    nav_sales_returns: "sales_returns",
    nav_customer_debit_notes: "customer_debit_notes",
    nav_purchases: "purchases",
    nav_purchase_returns: "purchase_returns",
    nav_stock: "stock",
    nav_inter_store_transfers: "stock_transfers",
    nav_reports: "reports",
    nav_expenses: "expenses",
    nav_masters: "masters",
    nav_import_export: "import_export",
    action_import_wizard_items: "import_export",
    action_import_wizard_batches: "import_export",
    action_import_wizard_parties: "import_export",
    pos_columns_config: "pos",
    pos_preset_pharmacy: "pos",
    pos_preset_retail: "pos",
    pos_preset_fast_counter: "pos",
    nav_settings: "settings",
    nav_counters: "counters",
  };

  const visibleCommands = commands.filter((cmd) => {
    const menuId = COMMAND_MENU_GUARDS[cmd.id];
    if (!menuId) return true;
    return counterSessionService.allowsModule(menuId);
  });

  const filtered = visibleCommands.filter((cmd) => {
    if (!query.trim()) return true;
    const q = query.toLowerCase();
    return (
      cmd.title.toLowerCase().includes(q) ||
      cmd.subtitle.toLowerCase().includes(q) ||
      cmd.category.toLowerCase().includes(q)
    );
  });

  const handleKeyDownInInput = (e: React.KeyboardEvent) => {
    if (e.key === "ArrowDown") {
      e.preventDefault();
      setSelectedIndex((prev) => (prev + 1) % (filtered.length || 1));
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      setSelectedIndex((prev) => (prev - 1 + filtered.length) % (filtered.length || 1));
    } else if (e.key === "Enter") {
      e.preventDefault();
      if (filtered[selectedIndex]) {
        filtered[selectedIndex].action();
      }
    }
  };

  return (
    <ModalLayer
      isOpen={isOpen}
      onClose={onClose}
      ariaLabel="Quick jump"
      className="fixed inset-0 flex items-start justify-center bg-[rgba(21,26,34,0.45)] p-4 pt-[12vh]"
    >
      <div className="flex max-h-full w-full max-w-[600px] flex-col overflow-hidden rounded border border-line bg-surface text-ink shadow-dialog">
        <div className="flex shrink-0 items-center gap-2 border-b border-line-soft px-3">
          <Search aria-hidden="true" className="h-4 w-4 text-ink-3" />
          <input
            type="text"
            autoFocus
            role="combobox"
            aria-expanded="true"
            aria-controls="quick-jump-list"
            aria-activedescendant={filtered[selectedIndex] ? `qj-${filtered[selectedIndex].id}` : undefined}
            aria-label="Search screens, reports and actions"
            placeholder="Type to jump: sale, gst, stock…"
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              setSelectedIndex(0);
            }}
            onKeyDown={handleKeyDownInInput}
            className="h-11 w-full bg-transparent text-base text-ink placeholder:text-ink-3 focus:outline-none"
          />
          <button
            type="button"
            data-modal-close
            aria-label="Close"
            onClick={onClose}
            className="ui-focus flex h-7 w-7 items-center justify-center rounded text-ink-3 hover:bg-surface-hover hover:text-ink"
          >
            <X aria-hidden="true" className="h-4 w-4" />
          </button>
        </div>

        <div id="quick-jump-list" role="listbox" aria-label="Results" className="min-h-0 max-h-[400px] flex-1 overflow-y-auto py-1">
          {filtered.length === 0 ? (
            <div className="px-4 py-8 text-center text-sm text-ink-2">No screens or actions match “{query}”.</div>
          ) : (
            filtered.map((cmd, idx) => {
              const isSelected = idx === selectedIndex;
              const Icon = cmd.icon;
              const prev = filtered[idx - 1];
              return (
                <React.Fragment key={cmd.id}>
                  {(!prev || prev.category !== cmd.category) && (
                    <div className="px-3 pb-1 pt-2 text-xs font-medium text-ink-3">{cmd.category}</div>
                  )}
                  <div
                    id={`qj-${cmd.id}`}
                    role="option"
                    aria-selected={isSelected}
                    onClick={cmd.action}
                    onMouseMove={() => !isSelected && setSelectedIndex(idx)}
                    ref={(el) => {
                      if (isSelected && el) el.scrollIntoView({ block: "nearest" });
                    }}
                    className={`relative flex cursor-pointer items-center gap-3 px-3 py-1.5 ${isSelected ? "bg-accent-soft" : "hover:bg-surface-hover"}`}
                  >
                    {isSelected && <span aria-hidden="true" className="absolute inset-y-0 left-0 w-[3px] bg-accent" />}
                    <Icon aria-hidden="true" className="h-4 w-4 shrink-0 text-ink-2" />
                    <div className="min-w-0 flex-1">
                      <div className="truncate text-sm text-ink">{cmd.title}</div>
                      <div className="truncate text-xs text-ink-3">{cmd.subtitle}</div>
                    </div>
                    {cmd.shortcut && <Kbd keys={cmd.shortcut} />}
                  </div>
                </React.Fragment>
              );
            })
          )}
        </div>

        <div className="flex shrink-0 items-center gap-3 border-t border-line-soft bg-surface-subtle px-3 py-2 text-xs text-ink-3">
          <span className="flex items-center gap-1"><Kbd keys="↑" /><Kbd keys="↓" /> move</span>
          <span className="flex items-center gap-1"><Kbd keys="Enter" /> open</span>
          <span className="flex items-center gap-1"><Kbd keys="Esc" /> close</span>
        </div>
      </div>
    </ModalLayer>
  );
};
