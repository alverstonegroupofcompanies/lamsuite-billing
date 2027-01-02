import React, { useState, useEffect, useRef } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import {
  AlertTriangle,
  Info,
  Keyboard,
  Languages,
  LayoutGrid,
  Lock,
  Maximize,
  Minimize,
  MoreHorizontal,
  Search,
  Monitor,
} from "lucide-react";
import { companySettingsService } from "../lib/settings/companySettingsService";
import { uncertainSavesStore } from "../lib/data/uncertainSavesStore";
import { CommandPalette } from "./CommandPalette";
import { TopNav } from "./TopNav";
import { QuickActionBar } from "./QuickActionBar";
import { prefs } from "../lib/prefs";
import { DISPLAY_SIZE_OPTIONS, getDisplaySize, setDisplaySize, type DisplaySize } from "../lib/settings/displayScaleService";
import { KeyboardShortcutsModal } from "./KeyboardShortcutsModal";
import { counterLockingService } from "../lib/auth/counterLockingService";
import { LockOverlay } from "./LockOverlay";
import { counterSessionService, type CounterSessionState } from "../lib/auth/counterSessionService";
import { StoreSwitcherModal } from "./StoreSwitcherModal";
import { storeRegistryService, type RegisteredStoreRecord } from "../lib/auth/storeRegistryService";
import { CounterIdentityChip } from "./CounterIdentityChip";
import { APP_FULL_VERSION } from "../config/version";
import { shortcutDispatcher } from "../lib/keyboard/shortcutDispatcher";
import { requestKeyboardNavigation } from "../lib/keyboard/navigationGuard";
import { useI18n } from "../lib/i18n/I18nContext";
import { ConnectionBanner } from "./ConnectionBanner";
import { ConnectionIndicator } from "./ConnectionIndicator";
import { RefreshDataButton } from "./RefreshDataButton";
import { ConnectionMonitor } from "../lib/data/connectionBackoff";
import { probeServer } from "../lib/data/serverHealth";
import { Button, IconButton } from "./ui/Button";
import { Kbd } from "./ui/Kbd";
import { MenuButton } from "./ui/MenuButton";

interface LayoutProps {
  children: React.ReactNode;
  onOpenGateway?: () => void;
  onAddNewStore?: () => void;
}

const lockByHand = () => {
  if (!counterLockingService.lock("manual")) {
    window.alert("This counter has no unlock PIN, so it cannot be locked. Set one in Admin Panel → Counters.");
  }
};

export const Layout: React.FC<LayoutProps> = ({ children, onOpenGateway, onAddNewStore }) => {
  const { t, locale, toggleLocale } = useI18n();
  const location = useLocation();
  const navigate = useNavigate();
  const clockText = () => new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  const [time, setTime] = useState<string>(clockText);
  const [isOnline, setIsOnline] = useState<boolean>(navigator.onLine);
  const [isCmdPaletteOpen, setIsCmdPaletteOpen] = useState(false);
  const [isShortcutsModalOpen, setIsShortcutsModalOpen] = useState(false);
  const [isStoreSwitcherOpen, setIsStoreSwitcherOpen] = useState(false);
  const [activeStore, setActiveStore] = useState<RegisteredStoreRecord | null>(storeRegistryService.getActiveStore());
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [displaySize, setDisplaySizeState] = useState<DisplaySize>(getDisplaySize);
  const [isStoreDisabled, setIsStoreDisabled] = useState(false);
  const [showQuickBar, setShowQuickBar] = useState(() => prefs.get("quick_bar") !== "off");
  const [counter, setCounter] = useState<CounterSessionState>(() => counterSessionService.state());
  const [enabledMenus, setEnabledMenus] = useState<string[]>([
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
    "inter_store",
    "reports",
    "masters",
    "import_export",
    "migration",
    "settings",
    "counters",
  ]);

  const enabledMenusRef = useRef(enabledMenus);
  enabledMenusRef.current = enabledMenus;

  useEffect(() => {
    const unsubCounter = counterSessionService.subscribe(setCounter);
    const unsubReg = storeRegistryService.onRegistryChange((reg) => {
      const cur = storeRegistryService.getActiveStore();
      setActiveStore(cur);
      if (cur && cur.is_active === false) {
        setIsStoreDisabled(true);
      } else if (cur && cur.is_active) {
        setIsStoreDisabled(false);
      }
    });
    const handleBeforeUnload = (e: BeforeUnloadEvent) => {
      if (uncertainSavesStore.list().length > 0) {
        e.preventDefault();
        e.returnValue =
          "A save has no answer from the store server yet. Exiting leaves it in Failed saves to retry.";
        return e.returnValue;
      }
    };
    window.addEventListener("beforeunload", handleBeforeUnload);

    return () => {
      unsubCounter();
      unsubReg();
      window.removeEventListener("beforeunload", handleBeforeUnload);
    };
  }, []);

  // ONL-002: the shell owns the connection probe (1 s → 30 s backoff); every
  // screen reads the one store, so the banner and the save buttons agree.
  useEffect(() => {
    const monitor = new ConnectionMonitor({ probe: () => probeServer() });
    monitor.start();
    return () => monitor.stop();
  }, []);

  useEffect(() => {
    const timer = setInterval(() => setTime(clockText()), 1000);
    const handleOnline = () => setIsOnline(true);
    const handleOffline = () => setIsOnline(false);

    window.addEventListener("online", handleOnline);
    window.addEventListener("offline", handleOffline);

    const isTyping = (event: KeyboardEvent) =>
      event.target instanceof HTMLInputElement ||
      event.target instanceof HTMLTextAreaElement ||
      event.target instanceof HTMLSelectElement;

    const nav = (path: string) => (_event?: unknown) => {
      if (requestKeyboardNavigation(path)) navigate(path);
      return true;
    };

    const uninstallDispatcher = shortcutDispatcher.install();
    const unregisterGlobal = shortcutDispatcher.register({
      id: "global-shell",
      scope: "global",
      handlers: {
        switchStore: () => {
          setIsStoreSwitcherOpen((prev) => !prev);
          return true;
        },
        lockTerminal: () => {
          lockByHand();
          return true;
        },
        commandPalette: () => {
          setIsCmdPaletteOpen((prev) => !prev);
          return true;
        },
        navPos: nav("/pos"),
        navPurchases: nav("/purchases"),
        navPurchaseReturns: nav("/returns/purchases"),
        navStock: nav("/stock"),
        navTransfers: nav("/stock/transfers"),
        navInterStore: nav("/inter-store"),
        navReports: nav("/reports"),
        navMasters: nav("/masters"),
        navBills: nav("/bills"),
        navSalesReturns: nav("/returns/sales"),
        navDebitNotes: nav("/returns/debit-notes"),
        navCounters: nav("/counters"),
        navImportExport: nav("/import-export"),
        navSettings: nav("/settings"),
        // Shift+F9 was shown in the nav but never wired (audit A-K2).
        navMigration: (event) => {
          if (!enabledMenusRef.current.includes("migration")) return false;
          return nav("/migration")(event);
        },
        // "?" opens the shortcuts list on every screen. POS and Purchase inward
        // keep their own richer panel, so the shell steps aside there.
        openHelp: (event) => {
          if (isTyping(event as KeyboardEvent)) return false;
          const path = location.pathname;
          if (path.startsWith("/pos") || path === "/purchases") return false;
          setIsShortcutsModalOpen(true);
          return true;
        },
        toggleFullscreen: () => {
          toggleFullscreen();
          return true;
        },
        navDashboard: (event) => {
          if (isTyping(event as KeyboardEvent)) return false;
          if (requestKeyboardNavigation("/dashboard")) navigate("/dashboard");
          return true;
        },
      },
    });

    return () => {
      clearInterval(timer);
      unregisterGlobal();
      uninstallDispatcher();
      window.removeEventListener("online", handleOnline);
      window.removeEventListener("offline", handleOffline);
    };
  }, [navigate, location.pathname]);

  // The counter's idle lock: the owner's minutes for this counter, counted here.
  useEffect(() => {
    let stop: (() => void) | null = null;
    let cancelled = false;

    // Every launch or reload of the till starts locked behind the counter PIN.
    counterLockingService.lockOnLaunch();

    // What this counter's owner set is read back before anything is counted, so
    // a till that rebooted while the store server was out of reach still locks
    // on its owner's clock rather than the till's own default.
    counterLockingService
      .hydrate()
      .catch(() => null)
      .finally(() => {
        if (cancelled) return;
        stop = counterLockingService.startIdleWatch();
        counterLockingService.refresh().catch(() => {});
      });

    return () => {
      cancelled = true;
      if (stop) stop();
    };
  }, []);

  // The store profile is held in memory only, so every start has to fetch it
  // again or bills print as "Retail Store" with no address or GSTIN.
  useEffect(() => {
    void companySettingsService
      .syncSettingsWithServer(storeRegistryService.getActiveStore()?.id?.toString())
      .catch(() => undefined);
  }, []);

  useEffect(() => {
    companySettingsService.loadSettings().then((cfg) => {
      if (cfg) {
        if (cfg.enabled_menu_items) {
          // MIG-02: the wizard answers to a store switch rather than a menu row, so
          // the flag decides whether it joins the list. TopNav then filters every tab
          // the same way instead of carrying an exception.
          setEnabledMenus([
            ...new Set([
              ...cfg.enabled_menu_items,
              // Inter-store trading has no store menu switch; the counter's
              // permission document and AccessGate decide who opens it.
              "inter_store",
              ...(cfg.allow_data_migration === false ? [] : ["migration"]),
            ]),
          ]);
        }
      }
      const curStore = storeRegistryService.getActiveStore();
      if ((curStore && curStore.is_active === false) || (cfg && cfg.is_active === false)) {
        setIsStoreDisabled(true);
      } else {
        setIsStoreDisabled(false);
      }
    });
  }, [location.pathname]);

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
          if (res && typeof res.then === "function") {
            res.then(() => setIsFullscreen(true)).catch(() => {});
          } else {
            setIsFullscreen(true);
          }
        } catch {
          // ignore fullscreen error if unsupported or blocked
        }
      }
    } else {
      if (typeof exitFs === "function") {
        try {
          const res = exitFs.call(doc);
          if (res && typeof res.then === "function") {
            res.then(() => setIsFullscreen(false)).catch(() => {});
          } else {
            setIsFullscreen(false);
          }
        } catch {
          // ignore exit fullscreen error
        }
      }
    }
  };

  if (isStoreDisabled || (activeStore && activeStore.is_active === false)) {
    return (
      <div className="flex h-screen items-center justify-center bg-canvas p-6 font-sans">
        <div role="alert" className="w-full max-w-[440px] rounded border border-line bg-surface p-6 shadow-dialog">
          <div className="flex items-center gap-2 text-danger">
            <AlertTriangle aria-hidden="true" className="h-5 w-5" />
            <h2 className="text-lg font-semibold">Store disabled</h2>
          </div>
          <p className="mt-2 text-sm text-ink">
            {activeStore ? `Store "${activeStore.name}" (${activeStore.code})` : "This store"} has been disabled in the central Admin Panel. Connected workstations and billing terminals cannot process transactions while the store is disabled.
          </p>
          <p className="mt-3 rounded border border-line-soft bg-surface-subtle px-3 py-2 text-xs text-ink-2">
            Status: Store disabled | Contact your system administrator.
          </p>
          {onOpenGateway && (
            <Button className="mt-4" onClick={onOpenGateway} shortcut="Ctrl+Alt+S">
              Switch Store
            </Button>
          )}
        </div>
      </div>
    );
  }

  const storeColorHex = activeStore?.color || "#059669";
  const storeName = activeStore?.alias || activeStore?.name || "Main Store";
  const storeCode = activeStore?.code || `STORE-${String(activeStore?.id || "01").padStart(2, "0")}`;

  return (
    <div className="flex h-screen flex-col overflow-hidden bg-canvas font-sans select-none">
      {/* The store's colour tag, so a multi-store till always shows which store is open. */}
      <div aria-hidden="true" className="h-[2px] w-full shrink-0" style={{ backgroundColor: storeColorHex }} />

      <header className="flex h-10 shrink-0 items-center gap-2 border-b border-line bg-surface px-2">
        {/* Store chip: opens the store switcher (Ctrl+Alt+S). */}
        <button
          type="button"
          onClick={() => setIsStoreSwitcherOpen(true)}
          aria-keyshortcuts="Control+Alt+S"
          title={`Active store: ${activeStore?.name || "Main Store"} (Store ID: ${activeStore?.id || "1"}, Code: ${storeCode}). Press Ctrl+Alt+S to switch.`}
          className="ui-focus flex h-8 min-w-0 max-w-[220px] compact-narrow shrink-0 items-center gap-2 rounded border border-line bg-surface-subtle px-2 text-sm hover:bg-surface-hover"
        >
          <img src="/app-icon.png" alt="" className="h-5 w-5 shrink-0 rounded" />
          <span aria-hidden="true" className="h-2 w-2 shrink-0 rounded-full" style={{ backgroundColor: storeColorHex }} />
          <span className="truncate font-medium text-ink">{storeName}</span>
          <span className="compact-hide hidden shrink-0 text-xs text-ink-3 xl:inline">{storeCode}</span>
          <span className="sr-only">Switch store</span>
        </button>

        <TopNav enabledMenus={enabledMenus} className="min-w-0 flex-1 overflow-hidden" />

        {/* Status cluster */}
        <div className="flex shrink-0 items-center gap-1 text-sm text-ink-2">
          <button
            type="button"
            onClick={() => setIsCmdPaletteOpen(true)}
            aria-keyshortcuts="Control+K"
            aria-label={`${t("layout.jump")} (Ctrl+K)`}
            title={`${t("layout.search_placeholder")} (Ctrl+K)`}
            className="ui-focus flex h-8 items-center gap-2 rounded border border-line bg-surface px-2 text-ink-2 hover:bg-surface-hover hover:text-ink"
          >
            <Search aria-hidden="true" className="h-4 w-4" />
            <span className="hidden 2xl:inline">{t("layout.jump")}</span>
            <span className="compact-hide hidden xl:inline-flex"><Kbd keys="Ctrl+K" /></span>
          </button>
          <ConnectionIndicator />
          <RefreshDataButton />
          {/* The counter is the identity here — no person signs in at the till. */}
          <span className="hidden lg:flex">
            <CounterIdentityChip
              counterName={counter.counterName}
              counterCode={counter.counterCode}
              fallbackName={t("layout.counter")}
            />
          </span>
          <span className="hidden w-[52px] text-right text-sm tabular text-ink-2 2xl:inline" aria-label="Time">
            {time}
          </span>
          {/* An admin sign-in has no counter PIN, so there is nothing to lock behind. */}
          {counter.counterCode !== "ADMIN" && (
            <IconButton icon={Lock} label={t("layout.lock")} shortcut="Ctrl+L" onClick={lockByHand} />
          )}
          <IconButton
            icon={Keyboard}
            label={t("layout.shortcuts_title")}
            shortcut="?"
            onClick={() => setIsShortcutsModalOpen(true)}
          />
          <MenuButton
            label={t("layout.options")}
            icon={MoreHorizontal}
            align="right"
            items={[
              {
                id: "fullscreen",
                label: isFullscreen ? t("layout.exit_fullscreen") : t("layout.fullscreen"),
                icon: isFullscreen ? Minimize : Maximize,
                shortcut: "F11",
                onSelect: toggleFullscreen,
              },
              {
                id: "quick_actions",
                label: `${showQuickBar ? "✓ " : ""}${t("layout.quick_actions")}`,
                icon: LayoutGrid,
                onSelect: () => {
                  prefs.set("quick_bar", showQuickBar ? "off" : "on");
                  setShowQuickBar(!showQuickBar);
                },
              },
              {
                id: "language",
                label: `${t("layout.language")}: ${locale === "en" ? "English → മലയാളം" : "മലയാളം → English"}`,
                icon: Languages,
                onSelect: toggleLocale,
              },
              ...DISPLAY_SIZE_OPTIONS.map((option) => ({
                id: `screen-size-${option.value}`,
                label: `${option.value === displaySize ? "✓ " : ""}Screen size: ${option.label.split(" (")[0]}`,
                icon: Monitor,
                onSelect: () => {
                  setDisplaySizeState(option.value);
                  setDisplaySize(option.value);
                },
              })),
              {
                id: "about",
                label: t("layout.about", { version: APP_FULL_VERSION }),
                icon: Info,
                onSelect: () => navigate("/settings"),
              },
            ]}
          />
        </div>
      </header>

      {showQuickBar && <QuickActionBar enabledMenus={enabledMenus} />}

      <ConnectionBanner />

      {/* Main content: screens own their padding so the POS grid can use the full width. */}
      <main className="min-h-0 flex-1 overflow-auto p-3">{children}</main>

      {/* MARG-Style Command Palette Modal */}
      <CommandPalette isOpen={isCmdPaletteOpen} onClose={() => setIsCmdPaletteOpen(false)} />

      {/* Keyboard Shortcuts Cheatsheet Modal */}
      <KeyboardShortcutsModal
        isOpen={isShortcutsModalOpen}
        onClose={() => setIsShortcutsModalOpen(false)}
      />

      {/* The counter's idle lock sits over the screens, which stay mounted. */}
      <LockOverlay />

      {/* Tally-Style Store Switcher Modal */}
      <StoreSwitcherModal
        isOpen={isStoreSwitcherOpen}
        onClose={() => setIsStoreSwitcherOpen(false)}
        onStoreSwitched={(switched) => setActiveStore(switched)}
        onAddNewStore={onAddNewStore}
        onOpenGateway={onOpenGateway}
      />
    </div>
  );
};
