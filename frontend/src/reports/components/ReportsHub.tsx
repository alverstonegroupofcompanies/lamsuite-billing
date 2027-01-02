import React, { useState, useEffect, useMemo } from "react";
import { useSearchParams, useNavigate } from "react-router-dom";
import {
  FileBarChart,
  Search,
  Star,
  Clock,
  X,
  Plus,
  Receipt,
  Building,
  Package,
  Truck,
  Users,
  ShieldAlert,
  ChevronRight,
  Shield,
  Layers,
  ArrowRight,
  Briefcase,
  TrendingUp,
} from "lucide-react";
import { reportRegistry, REPORT_CATEGORIES } from "../registry";
import type { ReportModule, ReportCategory } from "../types";
import { ReportViewContainer } from "./ReportViewContainer";
import { counterSessionService, type CounterSessionState } from "../../lib/auth/counterSessionService";
import { companySettingsService } from "../../lib/settings/companySettingsService";

export const ReportsHub: React.FC = () => {
  const [searchParams, setSearchParams] = useSearchParams();
  const navigate = useNavigate();

  // Active category filter on the left sidebar
  const [selectedCategory, setSelectedCategory] = useState<ReportCategory | "all">("all");
  const [searchQuery, setSearchQuery] = useState("");

  // Counter permission document and store menu configuration
  const [counterDocument, setCounterDocument] = useState<CounterSessionState>(() =>
    counterSessionService.state()
  );
  const [enabledMenus, setEnabledMenus] = useState<string[]>(["reports"]);

  // Open tabs
  const [openTabIds, setOpenTabIds] = useState<string[]>(["daily-collection"]);
  const [activeTabId, setActiveTabId] = useState<string>("daily-collection");

  // Favorites & Recents in localStorage
  const [favorites, setFavorites] = useState<string[]>(() => {
    try {
      const saved = localStorage.getItem("lamsuite_report_favorites");
      return saved ? JSON.parse(saved) : ["daily-collection", "sales-register", "gstr1-summary"];
    } catch {
      return ["daily-collection", "sales-register"];
    }
  });

  const [recents, setRecents] = useState<string[]>(() => {
    try {
      const saved = localStorage.getItem("lamsuite_report_recents");
      return saved ? JSON.parse(saved) : ["daily-collection"];
    } catch {
      return ["daily-collection"];
    }
  });

  // Load the counter's document & store menu configuration
  useEffect(() => {
    setCounterDocument(counterSessionService.state());
    const unsubscribe = counterSessionService.subscribe(setCounterDocument);

    companySettingsService.loadSettings().then((cfg) => {
      if (cfg?.enabled_menu_items) {
        setEnabledMenus(cfg.enabled_menu_items);
      }
    });

    return unsubscribe;
  }, []);

  // Sync URL ?report=xxx parameter
  useEffect(() => {
    const reportParam = searchParams.get("report") || searchParams.get("tab");
    if (reportParam) {
      openReport(reportParam);
    }
  }, [searchParams]);

  // Compute accessible reports: the store's shelf, narrowed by this counter's document
  const accessibleReports = useMemo(() => {
    if (!counterSessionService.allowsModule("reports")) return [];
    return reportRegistry.getAll().filter(
      (r) =>
        (enabledMenus.includes("reports") || enabledMenus.includes(r.menuVisibilityKey)) &&
        counterSessionService.allowsReport(r.id)
    );
  }, [enabledMenus, counterDocument]);

  // Filter reports by category and search
  const displayedReports = useMemo(() => {
    let list = accessibleReports;
    if (selectedCategory !== "all") {
      list = list.filter((r) => r.category === selectedCategory);
    }
    if (searchQuery.trim()) {
      const q = searchQuery.toLowerCase().trim();
      list = list.filter(
        (r) =>
          r.title.toLowerCase().includes(q) ||
          r.description.toLowerCase().includes(q) ||
          r.id.toLowerCase().includes(q) ||
          (r.keywords && r.keywords.some((k) => k.toLowerCase().includes(q)))
      );
    }
    return list;
  }, [accessibleReports, selectedCategory, searchQuery]);

  const toggleFavorite = (reportId: string, e: React.MouseEvent) => {
    e.stopPropagation();
    let next: string[];
    if (favorites.includes(reportId)) {
      next = favorites.filter((id) => id !== reportId);
    } else {
      next = [...favorites, reportId];
    }
    setFavorites(next);
    try {
      localStorage.setItem("lamsuite_report_favorites", JSON.stringify(next));
    } catch {}
  };

  const openReport = (reportId: string) => {
    const report = reportRegistry.get(reportId);
    if (!report) return;

    // Verify permission
    const isAllowed = accessibleReports.some((r) => r.id === reportId);
    if (!isAllowed) {
      const counterLabel =
        counterDocument.counterName || counterDocument.counterCode || "This counter";
      alert(`Access Restricted: ${counterLabel} is not allowed to open '${report.title}'. The store owner sets this in Admin Panel → Counters.`);
      return;
    }

    if (!openTabIds.includes(reportId)) {
      setOpenTabIds((prev) => [...prev, reportId]);
    }
    setActiveTabId(reportId);

    // Track recents
    const nextRecents = [reportId, ...recents.filter((id) => id !== reportId)].slice(0, 5);
    setRecents(nextRecents);
    try {
      localStorage.setItem("lamsuite_report_recents", JSON.stringify(nextRecents));
    } catch {}

    setSearchParams({ report: reportId });
  };

  const closeTab = (reportId: string, e?: React.MouseEvent) => {
    if (e) e.stopPropagation();
    const remaining = openTabIds.filter((id) => id !== reportId);
    setOpenTabIds(remaining);

    if (activeTabId === reportId) {
      const nextActive = remaining[remaining.length - 1] || "";
      setActiveTabId(nextActive);
      if (nextActive) {
        setSearchParams({ report: nextActive });
      } else {
        setSearchParams({});
      }
    }
  };

  /** The category list and search bring the directory back; open tabs stay in the bar. */
  const showDirectory = () => {
    if (!activeTabId) return;
    setActiveTabId("");
    setSearchParams({});
  };

  // Keyboard shortcut listener (Ctrl+W, Ctrl+Tab)
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "w" && activeTabId) {
        e.preventDefault();
        closeTab(activeTabId);
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [activeTabId, openTabIds]);

  // A restored tab the counter's document does not allow falls back to the directory.
  const activeReport = useMemo(() => {
    return accessibleReports.find((r) => r.id === activeTabId);
  }, [accessibleReports, activeTabId]);

  const getCategoryIcon = (catId: string) => {
    switch (catId) {
      case "sales": return <Receipt className="w-4 h-4 text-accent" />;
      case "gst": return <Building className="w-4 h-4 text-accent" />;
      case "inventory": return <Package className="w-4 h-4 text-warn" />;
      case "purchase": return <Truck className="w-4 h-4 text-ok" />;
      case "supplier": return <Briefcase className="w-4 h-4 text-accent" />;
      case "customer": return <Users className="w-4 h-4 text-accent" />;
      case "profit": return <TrendingUp className="w-4 h-4 text-ok" />;
      case "pharmacy": return <ShieldAlert className="w-4 h-4 text-danger" />;
      default: return <FileBarChart className="w-4 h-4 text-ink-2" />;
    }
  };

  return (
    <div className="flex h-[calc(100vh-4rem)] bg-canvas overflow-hidden select-none font-sans">
      {/* Left Sidebar: Categories & Navigation */}
      <div className="w-64 bg-surface border-r border-line flex flex-col shrink-0">
        <div className="p-4 border-b border-line bg-canvas">
          <div className="flex items-center gap-2">
            <FileBarChart className="w-5 h-5 text-accent" />
            <div>
              <h1 className="font-semibold text-ink text-sm">Reports & Analytics</h1>
              <p className="text-xs text-ink-2">LamSuite Pluggable Intelligence</p>
            </div>
          </div>

          {/* Quick Search */}
          <div className="mt-3 relative">
            <Search className="w-3.5 h-3.5 absolute left-2.5 top-1/2 -translate-y-1/2 text-ink-2" />
            <input
              type="text"
              placeholder="Search reports (Ctrl+K)..."
              value={searchQuery}
              onChange={(e) => {
                setSearchQuery(e.target.value);
                showDirectory();
              }}
              className="w-full text-xs pl-8 pr-2.5 py-1.5 border border-line rounded bg-surface focus:border-accent focus:outline-none text-ink placeholder-ink-3/60"
            />
          </div>
        </div>

        {/* Categories List */}
        <div className="flex-1 overflow-y-auto p-2 space-y-0.5">
          <button
            type="button"
            onClick={() => {
              setSelectedCategory("all");
              showDirectory();
            }}
            className={`w-full flex items-center justify-between px-3 py-2 rounded text-xs font-medium transition-colors ${
              selectedCategory === "all"
                ? "bg-accent-soft text-accent font-semibold"
                : "text-ink-2 hover:bg-canvas hover:text-ink"
            }`}
          >
            <div className="flex items-center gap-2.5">
              <Layers className="w-4 h-4 text-ink-2" />
              <span>All Reports</span>
            </div>
            <span className="text-xs bg-canvas border border-line px-1.5 py-0.5 rounded text-ink-2 font-mono tabular-nums">
              {accessibleReports.length}
            </span>
          </button>

          <div className="pt-2 pb-1 px-3 text-xs font-semibold text-ink-2 ">
            Categories
          </div>

          {REPORT_CATEGORIES.map((cat) => {
            const count = accessibleReports.filter((r) => r.category === cat.id).length;
            if (count === 0) return null; // hide empty categories

            return (
              <button
                key={cat.id}
                type="button"
                onClick={() => {
                  setSelectedCategory(cat.id);
                  showDirectory();
                }}
                className={`w-full flex items-center justify-between px-3 py-2 rounded text-xs font-medium transition-colors ${
                  selectedCategory === cat.id
                    ? "bg-accent-soft text-accent font-semibold"
                    : "text-ink-2 hover:bg-canvas hover:text-ink"
                }`}
              >
                <div className="flex items-center gap-2.5">
                  {getCategoryIcon(cat.id)}
                  <span>{cat.label}</span>
                </div>
                <span className="text-xs bg-canvas border border-line px-1.5 py-0.5 rounded text-ink-2 font-mono tabular-nums">
                  {count}
                </span>
              </button>
            );
          })}
        </div>

        {/* Counter permission-document badge */}
        <div className="p-3 border-t border-line bg-canvas flex items-center justify-between text-xs text-ink-2">
          <div className="flex items-center gap-1.5">
            <Shield className="w-3.5 h-3.5 text-accent" />
            <span>
              Counter:{" "}
              <strong className="text-ink font-semibold">
                {counterDocument.counterName || counterDocument.counterCode || "Unclaimed"}
              </strong>
            </span>
          </div>
          <span className="text-xs text-accent bg-accent-soft px-2 py-0.5 rounded-full border border-accent font-semibold">
            Zero Drift
          </span>
        </div>
      </div>

      {/* Main Workspace Area */}
      <div className="flex-1 flex flex-col overflow-hidden">
        {/* Tab Header Bar */}
        <div className="bg-surface border-b border-line flex items-center justify-between px-2 pt-1.5 shrink-0 shadow-2xs">
          <div className="flex items-center gap-1 overflow-x-auto flex-1 no-scrollbar">
            {openTabIds.map((tabId) => {
              const rep = reportRegistry.get(tabId);
              if (!rep || !accessibleReports.some((r) => r.id === tabId)) return null;
              const isActive = activeTabId === tabId;

              return (
                <div
                  key={tabId}
                  onClick={() => {
                    setActiveTabId(tabId);
                    setSearchParams({ report: tabId });
                  }}
                  className={`group flex items-center gap-2 px-3 py-2 rounded-t-btn text-xs font-medium cursor-pointer border-t-2 transition-colors ${
                    isActive
                      ? "bg-canvas border-accent text-accent font-semibold shadow-xs"
                      : "bg-transparent border-transparent text-ink-2 hover:bg-canvas hover:text-ink"
                  }`}
                >
                  {getCategoryIcon(rep.category)}
                  <span className="truncate max-w-[150px]">{rep.title}</span>
                  <button
                    type="button"
                    onClick={(e) => closeTab(tabId, e)}
                    className="p-0.5 rounded hover:bg-line text-ink-2 hover:text-ink transition-colors"
                  >
                    <X className="w-3 h-3" />
                  </button>
                </div>
              );
            })}

            {/* Quick Add Tab / Open Report Browser */}
            <button
              type="button"
              onClick={showDirectory}
              title="Browse all available reports"
              className={`p-1.5 rounded hover:bg-canvas text-ink-2 hover:text-ink transition-colors ml-1 ${
                activeTabId === "" ? "bg-accent-soft text-accent" : ""
              }`}
            >
              <Plus className="w-4 h-4" />
            </button>
          </div>

          {/* Quick Recents / Favorites Chips */}
          <div className="hidden lg:flex items-center gap-2 px-3 py-1">
            <span className="text-xs text-ink-2 font-medium flex items-center gap-1">
              <Star className="w-3 h-3 text-warn fill-status-warning" /> Pinned:
            </span>
            {favorites.slice(0, 3).map((fId) => {
              const rep = reportRegistry.get(fId);
              if (!rep || !accessibleReports.some((r) => r.id === fId)) return null;
              return (
                <button
                  key={fId}
                  type="button"
                  onClick={() => openReport(fId)}
                  className="text-xs bg-canvas border border-line hover:bg-line text-ink px-2 py-0.5 rounded transition-colors truncate max-w-[120px]"
                >
                  {rep.title.split("(")[0].trim()}
                </button>
              );
            })}
          </div>
        </div>

        {/* Workspace Content: Active Report OR Report Browser Catalog */}
        <div className="flex-1 overflow-hidden bg-canvas flex flex-col">
          {activeReport ? (
            <ReportViewContainer key={activeReport.id} report={activeReport} />
          ) : (
            /* Catalog / Reports Directory when no tab or '+' clicked */
            <div className="flex-1 overflow-y-auto p-6 max-w-6xl mx-auto w-full">
              <div className="mb-6">
                <h2 className="text-lg font-semibold text-ink ">Reports Directory</h2>
                <p className="text-xs text-ink-2 mt-1">
                  Select a report to open it in a dedicated tab. All calculations are synchronized with your store dashboard.
                </p>
              </div>

              {/* Grid of Report Cards */}
              <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
                {displayedReports.map((rep) => {
                  const isFav = favorites.includes(rep.id);
                  return (
                    <div
                      key={rep.id}
                      onClick={() => openReport(rep.id)}
                      className="bg-surface border border-line rounded p-4 shadow-xs hover:border-accent cursor-pointer transition-colors flex flex-col justify-between group"
                    >
                      <div>
                        <div className="flex items-center justify-between mb-2">
                          <div className="p-2 bg-canvas rounded group-hover:bg-accent-soft transition-colors">
                            {getCategoryIcon(rep.category)}
                          </div>
                          <button
                            type="button"
                            onClick={(e) => toggleFavorite(rep.id, e)}
                            className="p-1 rounded hover:bg-canvas text-ink-2 transition-colors"
                          >
                            <Star
                              className={`w-4 h-4 ${
                                isFav ? "text-warn fill-status-warning" : "text-line hover:text-warn"
                              }`}
                            />
                          </button>
                        </div>

                        <h3 className="font-semibold text-ink text-sm group-hover:text-accent transition-colors">
                          {rep.title}
                        </h3>
                        <p className="text-xs text-ink-2 mt-1 line-clamp-2">
                          {rep.description}
                        </p>
                      </div>

                      <div className="mt-4 pt-3 border-t border-line flex items-center justify-between text-xs text-ink-2">
                        <span className="capitalize text-xs font-medium bg-canvas border border-line px-2 py-0.5 rounded-full text-ink-2">
                          {rep.category}
                        </span>
                        <span className="flex items-center gap-1 text-accent font-semibold group-hover:translate-x-1 transition-transform">
                          Open <ArrowRight className="w-3.5 h-3.5" />
                        </span>
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
