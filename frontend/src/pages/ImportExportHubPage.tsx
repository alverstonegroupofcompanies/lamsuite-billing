import React, { useState, useEffect } from "react";
import { useSearchParams } from "react-router-dom";
import {
  Upload,
  Download,
  History,
  FileSpreadsheet,
  FileText,
  Package,
  Users,
  Building,
  Truck,
  CreditCard,
  Layers,
  ArrowRight,
  ShieldCheck,
  CheckCircle,
  FileCheck,
  Sparkles,
} from "lucide-react";
import { entityRegistry } from "../lib/data-exchange/registry/entityRegistry";
import type { EntityCategory } from "../lib/data-exchange/registry/types";
import { ImportWizardModal } from "../lib/data-exchange/ui/ImportWizardModal";
import { ExportDialogModal } from "../lib/data-exchange/ui/ExportDialogModal";
import { ImportHistoryModal } from "../lib/data-exchange/ui/ImportHistoryModal";
import { SalesSheetImportModal } from "../lib/data-exchange/ui/SalesSheetImportModal";
import { gstStatutoryExporter } from "../lib/data-exchange/engine/gstExporter";
import { companySettingsService } from "../lib/settings/companySettingsService";

export const ImportExportHubPage: React.FC = () => {
  const [searchParams, setSearchParams] = useSearchParams();
  const typeParam = searchParams.get("type");
  const wizardParam = searchParams.get("wizard");

  const [activeCategory, setActiveCategory] = useState<EntityCategory | "all">("all");
  const [importEntityId, setImportEntityId] = useState<string | null>(
    typeParam && typeParam !== "sales_sheets" ? typeParam : wizardParam ? "items" : null
  );
  const [exportEntityId, setExportEntityId] = useState<string | null>(null);
  const [isHistoryOpen, setIsHistoryOpen] = useState(false);
  const [isSalesSheetOpen, setIsSalesSheetOpen] = useState(typeParam === "sales_sheets");
  const [isExportingGst, setIsExportingGst] = useState(false);
  const [hubNotice, setHubNotice] = useState<string | null>(null);

  useEffect(() => {
    if (typeParam === "sales_sheets") {
      setIsSalesSheetOpen(true);
    } else if (typeParam) {
      setImportEntityId(typeParam);
    } else if (wizardParam) {
      setImportEntityId("items");
    }
  }, [typeParam, wizardParam]);

  const categories: Array<{ id: EntityCategory | "all"; label: string; icon: any }> = [
    { id: "all", label: "All Data Types", icon: Layers },
    { id: "masters", label: "Catalog & Masters", icon: Package },
    { id: "transactions", label: "Invoices & Purchases", icon: FileText },
    { id: "finance", label: "Accounts & Balances", icon: CreditCard },
    { id: "stock", label: "Inventory Movements", icon: Truck },
    { id: "clinical", label: "Doctors & Patients", icon: Users },
  ];

  const entities =
    activeCategory === "all"
      ? entityRegistry.getAll()
      : entityRegistry.getByCategory(activeCategory);

  const handleExportGstr1 = async () => {
    setIsExportingGst(true);
    try {
      const today = new Date().toISOString().slice(0, 10);
      const startOfMonth = `${today.slice(0, 7)}-01`;
      await gstStatutoryExporter.exportGstr1(startOfMonth, today, "excel");
    } catch (err: any) {
      alert(`GSTR-1 export error: ${err?.message || err}`);
    } finally {
      setIsExportingGst(false);
    }
  };

  const handleExportPurchaseRegister = async () => {
    setIsExportingGst(true);
    try {
      const today = new Date().toISOString().slice(0, 10);
      const startOfMonth = `${today.slice(0, 7)}-01`;
      await gstStatutoryExporter.exportPurchaseRegister(startOfMonth, today, "excel");
    } catch (err: any) {
      alert(`Purchase register error: ${err?.message || err}`);
    } finally {
      setIsExportingGst(false);
    }
  };

  return (
    <div className="flex-1 flex flex-col p-6 bg-surface-subtle min-h-screen overflow-auto">
      {hubNotice && (
        <div className="mb-4 flex items-center justify-between rounded-xl border border-ok-line bg-ok-bg px-4 py-3 text-xs font-semibold text-ok shadow-2xs">
          <div className="flex items-center gap-2">
            <CheckCircle className="h-4 w-4 text-ok shrink-0" />
            <span>{hubNotice}</span>
          </div>
          <button
            onClick={() => setHubNotice(null)}
            className="text-ok hover:underline text-xs"
          >
            Dismiss
          </button>
        </div>
      )}

      {/* Page Header */}
      <div className="flex items-center justify-between pb-6 border-b border-line">
        <div>
          <h1 className="text-lg font-semibold text-ink flex items-center gap-2.5">
            <Layers className="h-6 w-6 text-accent" />
            <span>Universal Import & Export Hub</span>
          </h1>
          <p className="text-xs text-ink-3 mt-1">
            Reads a spreadsheet, maps its columns and previews the batch — the store server files the rows
          </p>
        </div>

        <div className="flex gap-2.5">
          <button
            onClick={() => setImportEntityId("items")}
            className="flex items-center gap-1.5 px-4 py-2 rounded-xl bg-accent text-accent-ink text-xs font-semibold hover:bg-accent-hover shadow-sm transition-colors cursor-pointer"
          >
            <Upload className="h-4 w-4" />
            <span>Launch Import Wizard</span>
          </button>

          {companySettingsService.isMigrationAllowed() && (
            <a
              href="/migration"
              className="flex items-center gap-1.5 px-4 py-2 rounded-xl bg-accent text-accent-ink text-xs font-semibold hover:bg-accent-hover shadow-sm transition-colors cursor-pointer"
            >
              <Sparkles className="h-4 w-4" />
              <span>Store Data Migration Wizard</span>
            </a>
          )}

          <button
            onClick={() => setIsHistoryOpen(true)}
            className="flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-surface border border-line text-ink text-xs font-semibold hover:bg-surface-subtle shadow-2xs transition-colors cursor-pointer"
          >
            <History className="h-4 w-4 text-ink-3" />
            <span>Import History & Rollback</span>
          </button>
        </div>
      </div>

      {/* Statutory GST Quick Actions Banner */}
      <div className="mt-5 p-4 rounded-2xl text-accent-ink shadow-sm flex flex-col sm:flex-row items-center justify-between gap-4">
        <div>
          <div className="flex items-center gap-2">
            <span className="px-2 py-0.5 rounded text-xs font-medium bg-accent-soft text-accent ">
              Statutory GST Compliance
            </span>
            <span className="text-xs font-semibold">One-Click Government Filing Reports</span>
          </div>
          <p className="text-xs text-accent-ink mt-1">
            Export GSTR-1, HSN Outward Supply Summary, and GSTR-2 Purchase Registers in statutory Excel format.
          </p>
        </div>

        <div className="flex gap-2">
          <button
            onClick={handleExportGstr1}
            disabled={isExportingGst}
            className="flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg bg-white/10 hover:bg-white/20 text-accent-ink text-xs font-semibold border border-white/20 transition-colors"
          >
            <FileSpreadsheet className="h-4 w-4 text-ok" />
            <span>Export GSTR-1</span>
          </button>
          <button
            onClick={handleExportPurchaseRegister}
            disabled={isExportingGst}
            className="flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg bg-white/10 hover:bg-white/20 text-accent-ink text-xs font-semibold border border-white/20 transition-colors"
          >
            <FileCheck className="h-4 w-4 text-accent" />
            <span>Purchase Register</span>
          </button>
        </div>
      </div>

      {/* Category Filter Tabs */}
      <div className="flex gap-2 mt-6 overflow-x-auto pb-1">
        {categories.map((cat) => {
          const Icon = cat.icon;
          const isActive = activeCategory === cat.id;
          return (
            <button
              key={cat.id}
              onClick={() => setActiveCategory(cat.id)}
              className={`flex items-center gap-2 px-3.5 py-2 rounded-xl text-xs font-semibold transition-colors whitespace-nowrap border ${
                isActive
                  ? "bg-accent text-accent-ink border-accent shadow-xs"
                  : "bg-surface text-ink-2 border-line hover:bg-canvas"
              }`}
            >
              <Icon className="h-3.5 w-3.5" />
              <span>{cat.label}</span>
            </button>
          );
        })}
      </div>

      {(activeCategory === "all" || activeCategory === "transactions") && (
        <div className="mt-4 flex items-center justify-between gap-4 rounded-2xl border border-line bg-surface p-5 shadow-2xs">
          <div>
            <span className="rounded-full bg-accent-soft px-2 py-0.5 text-xs font-semibold text-accent">transactions</span>
            <h3 className="mt-1.5 text-sm font-semibold text-ink">Sales from Excel / CSV (any layout)</h3>
            <p className="mt-1 text-xs leading-relaxed text-ink-3">
              Upload invoice sheets from another system or a hand-made workbook. Each sheet is read as one invoice, columns are matched by their headings, and you
              confirm products and customers before the store files the bills and deducts stock.
            </p>
          </div>
          <button
            onClick={() => setIsSalesSheetOpen(true)}
            className="flex shrink-0 items-center gap-1.5 rounded-lg bg-accent px-4 py-2 text-xs font-semibold text-accent-ink shadow-2xs hover:bg-accent-hover"
          >
            <Upload className="h-3.5 w-3.5" />
            <span>Import sales sheets</span>
          </button>
        </div>
      )}

      {/* Grid of Pluggable Entity Cards */}
      <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4 mt-4">
        {entities.map((def) => {
          const fieldCount = Object.keys(def.fields).length;
          return (
            <div
              key={def.id}
              className="p-5 rounded-2xl bg-surface border border-line shadow-2xs hover:shadow-xs transition-shadow flex flex-col justify-between"
            >
              <div>
                <div className="flex items-start justify-between">
                  <div>
                    <span className="text-xs font-semibold text-accent bg-accent-soft px-2 py-0.5 rounded-full ">
                      {def.category}
                    </span>
                    <h3 className="text-sm font-semibold text-ink mt-1.5">{def.label}</h3>
                  </div>
                  <span className="text-xs text-ink-3 font-medium">
                    {fieldCount} fields
                  </span>
                </div>
                <p className="text-xs text-ink-3 mt-2 leading-relaxed">
                  {def.description}
                </p>
              </div>

              <div className="mt-5 pt-4 border-t border-line-soft flex items-center justify-between gap-2">
                <button
                  onClick={() => setExportEntityId(def.id)}
                  className="flex-1 flex items-center justify-center gap-1.5 px-3 py-1.5 rounded-lg border border-line hover:bg-surface-subtle text-ink text-xs font-semibold transition-colors"
                >
                  <Download className="h-3.5 w-3.5 text-accent" />
                  <span>Export</span>
                </button>

                {def.category !== "reports" && (
                  <button
                    onClick={() => setImportEntityId(def.id)}
                    className="flex-1 flex items-center justify-center gap-1.5 px-3 py-1.5 rounded-lg bg-accent hover:bg-accent-hover text-accent-ink text-xs font-semibold transition-colors shadow-2xs"
                  >
                    <Upload className="h-3.5 w-3.5 text-accent-ink" />
                    <span>Import Wizard</span>
                  </button>
                )}
              </div>
            </div>
          );
        })}
      </div>

      {/* Modals */}
      {importEntityId && (
        <ImportWizardModal
          isOpen={Boolean(importEntityId)}
          initialEntityId={importEntityId}
          onClose={() => {
            setImportEntityId(null);
            setSearchParams({});
          }}
        />
      )}

      {isSalesSheetOpen && (
        <SalesSheetImportModal
          isOpen={isSalesSheetOpen}
          onClose={() => {
            setIsSalesSheetOpen(false);
            setSearchParams({});
          }}
        />
      )}

      {exportEntityId && (
        <ExportDialogModal
          isOpen={Boolean(exportEntityId)}
          initialEntityId={exportEntityId}
          onClose={() => setExportEntityId(null)}
        />
      )}

      {isHistoryOpen && (
        <ImportHistoryModal
          isOpen={isHistoryOpen}
          onClose={() => setIsHistoryOpen(false)}
        />
      )}
    </div>
  );
};
