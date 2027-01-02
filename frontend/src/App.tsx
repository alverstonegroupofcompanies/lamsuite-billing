import React, { Suspense, lazy, useEffect, useState } from "react";
import { BrowserRouter, Routes, Route, Navigate } from "react-router-dom";
import { Layout } from "./components/Layout";
import { AccessGate } from "./components/AccessGate";
import { DashboardPage } from "./pages/DashboardPage";
import { PosBillingPage } from "./pages/PosBillingPage";
import { UncertainSavesPanel } from "./components/UncertainSavesPanel";
import { StoreSetupPage } from "./pages/StoreSetupPage";
import { companySettingsService } from "./lib/settings/companySettingsService";
import { initWorkspaceSettings, applyWorkspaceSettings } from "./lib/settings/workspaceThemeService";
import { applyDisplaySize } from "./lib/settings/displayScaleService";
import { storeDeviceService } from "./lib/auth/storeDeviceService";
import { staffAuthService } from "./lib/auth/staffAuthService";
import { counterSessionService } from "./lib/auth/counterSessionService";
import "./lib/ui/modalEscapeManager";

import { StoreGatewayPage } from "./pages/StoreGatewayPage";
import { storeRegistryService, shellSelection, type RegisteredStoreRecord } from "./lib/auth/storeRegistryService";
import { autoUpdateService, type UpdateInfo } from "./lib/settings/autoUpdateService";
import { UpdateNotificationModal } from "./components/UpdateNotificationModal";
import { windows7PrereqService, type Windows7PrereqStatus } from "./lib/platform/windows7PrereqService";
import { Windows7PrereqModal } from "./components/Windows7PrereqModal";
import { API_BASE_URL } from "./config/env";
import { deviceSessionService } from "./lib/devices/deviceSessionService";
import { productsStore } from "./lib/masters/productsStore";
import { masterReplica, replicaScope } from "./lib/data/masterReplica";
import { unitsStore } from "./lib/masters/unitsStore";
import { ModalStackProvider } from "./lib/modal/CentralModalManager";
import { DesktopMenuBridge } from "./components/DesktopMenuBridge";
import { ScreenErrorBoundary } from "./components/ScreenErrorBoundary";
import { LoadingState } from "./components/ui/States";
// Heavy screens load on first visit, so the till starts faster. POS and Home stay in the main bundle.
const PurchasesPage = lazy(() => import("./pages/PurchasesPage").then((m) => ({ default: m.PurchasesPage })));
const StockLedgerPage = lazy(() => import("./pages/StockLedgerPage").then((m) => ({ default: m.StockLedgerPage })));
const ReportsPage = lazy(() => import("./pages/ReportsPage").then((m) => ({ default: m.ReportsPage })));
const MastersPage = lazy(() => import("./pages/MastersPage").then((m) => ({ default: m.MastersPage })));
const SettingsPage = lazy(() => import("./pages/SettingsPage").then((m) => ({ default: m.SettingsPage })));
const BillsPage = lazy(() => import("./pages/BillsPage").then((m) => ({ default: m.BillsPage })));
const SalesReturnPage = lazy(() => import("./pages/SalesReturnPage").then((m) => ({ default: m.SalesReturnPage })));
const PurchaseReturnPage = lazy(() => import("./pages/PurchaseReturnPage").then((m) => ({ default: m.PurchaseReturnPage })));
const CustomerDebitNotePage = lazy(() => import("./pages/CustomerDebitNotePage").then((m) => ({ default: m.CustomerDebitNotePage })));
const ExpensesPage = lazy(() => import("./pages/ExpensesPage").then((m) => ({ default: m.ExpensesPage })));
const InterStoreTransferPage = lazy(() => import("./pages/InterStoreTransferPage").then((m) => ({ default: m.InterStoreTransferPage })));
const InterStoreInboxPage = lazy(() => import("./pages/InterStoreInboxPage").then((m) => ({ default: m.InterStoreInboxPage })));
const InterStoreReviewPage = lazy(() => import("./pages/InterStoreReviewPage").then((m) => ({ default: m.InterStoreReviewPage })));
const CounterStatusPage = lazy(() => import("./pages/CounterStatusPage").then((m) => ({ default: m.CounterStatusPage })));
const ImportExportHubPage = lazy(() => import("./pages/ImportExportHubPage").then((m) => ({ default: m.ImportExportHubPage })));
const DataMigrationPage = lazy(() => import("./pages/DataMigrationPage").then((m) => ({ default: m.DataMigrationPage })));


const LandingRedirect: React.FC = () => {
  const [target, setTarget] = useState<string>("/dashboard");

  useEffect(() => {
    companySettingsService.loadSettings().then((cfg) => {
      if (cfg?.workspace) {
        applyWorkspaceSettings(cfg.workspace);
      }
      const page = cfg?.workspace?.defaultLandingPage;
      if (page === "pos") {
        setTarget("/pos");
      } else if (page === "bills") {
        setTarget("/bills");
      } else if (page === "stock") {
        setTarget("/stock");
      } else if (page === "purchases") {
        setTarget("/purchases");
      } else {
        setTarget("/dashboard");
      }
    });
  }, []);

  return <Navigate to={target} replace />;
};

export const App: React.FC = () => {
  const [isInitializing, setIsInitializing] = useState<boolean>(true);
  const [registeredStores, setRegisteredStores] = useState<RegisteredStoreRecord[]>([]);
  const [activeStore, setActiveStore] = useState<RegisteredStoreRecord | null>(null);
  const [showGateway, setShowGateway] = useState<boolean>(false);
  const [isAddingStore, setIsAddingStore] = useState<boolean>(false);
  const [availableUpdate, setAvailableUpdate] = useState<UpdateInfo | null>(null);
  const [win7Status, setWin7Status] = useState<Windows7PrereqStatus | null>(null);
  const [showWin7Modal, setShowWin7Modal] = useState<boolean>(false);

  // The till's own copy of products, batches and parties, for whichever store is open.
  useEffect(() => {
    masterReplica.start({
      scope: () => {
        const id = storeRegistryService.getActiveStore()?.id;
        return id ? replicaScope(API_BASE_URL, id) : null;
      },
    });
    return () => masterReplica.stop();
  }, []);

  useEffect(() => {
    initWorkspaceSettings();
    applyDisplaySize();

    // Check Windows 7 / 8.1 runtime prerequisites
    const { isLegacy } = windows7PrereqService.detectLegacyWindows();
    if (isLegacy) {
      windows7PrereqService.runDiagnostics().then((status) => {
        setWin7Status(status);
        if (!status.httpsProbePassed || status.certStoreIssueDetected || status.tls12IssueDetected) {
          setShowWin7Modal(true);
        }
      });
    }

    // Check for updates in desktop mode
    const updateCfg = autoUpdateService.getConfig();
    if (updateCfg.autoCheckOnStartup) {
      autoUpdateService.checkForUpdates().then((res) => {
        if (res.shouldUpdate) {
          setAvailableUpdate(res);
        }
      }).catch(() => {
        // Silent catch on background check
      });
    }

    let cancelled = false;
    const bootGuard = setTimeout(() => {
      if (!cancelled) {
        console.warn("[Boot] Initialization timed out after 5s; continuing.");
        setIsInitializing(false);
      }
    }, 5000);

    // Initialize Store Registry
    storeRegistryService.loadRegistry().then(async (registry) => {
      if (!registry.stores || registry.stores.length === 0) {
        // Fallback check legacy store
        const isLegacyReg = await storeDeviceService.isDeviceRegistered();
        if (isLegacyReg) {
          const updated = await storeRegistryService.loadRegistry();
          setRegisteredStores(updated.stores);
          setActiveStore(storeRegistryService.getActiveStore());
          const legacyActiveId = storeRegistryService.getActiveStore()?.id;
          if (legacyActiveId) {
            productsStore.ensureCatalogPopulated(String(legacyActiveId)).catch(() => {});
          }
          unitsStore.seedDefaultsIfEmpty().catch(() => {});
        } else {
          setRegisteredStores([]);
        }
      } else {
        // Online token re-validation with cloud backend on boot
        const validation = await storeDeviceService.validateDeviceSession().catch(() => ({ valid: true, locked: false } as { valid: boolean; locked?: boolean; reason?: string }));
        if (validation.locked) {
          // "locked" also covers a spent offline window or an empty vault read.
          // Only a counter the registry now records as retired leaves the shell.
          console.warn("Workstation validation locked:", validation.reason);
          const updated = await storeRegistryService.loadRegistry();
          const next = shellSelection(updated.stores, storeRegistryService.getActiveStore());
          setRegisteredStores(next.stores);
          setActiveStore(next.active);
        } else {
          setRegisteredStores(registry.stores);
          const currentActive = storeRegistryService.getActiveStore() || registry.stores[0];
          setActiveStore(currentActive);

          // If auto_open_last is false, present gateway screen on boot
          if (!registry.auto_open_last) {
            setShowGateway(true);
          } else if (currentActive) {
            await storeRegistryService.switchActiveStore(currentActive.id, true).catch(() => {});
          }

          // registry.stores is non-empty here, so currentActive is a claimed store;
          // never fall back to naming store 1.
          const activeStoreId = String(currentActive.id);
          productsStore.ensureCatalogPopulated(activeStoreId).catch(() => {});
          unitsStore.seedDefaultsIfEmpty().catch(() => {});

          // Fast online verification of store status and remote reset events.
          // Check every registered store so a reset clears the local DB of
          // inactive stores too, not only the currently open one.
          registry.stores.forEach((registeredStore) => {
            const storeId = String(registeredStore.id);
            fetch(`${API_BASE_URL}/api/license/check?store_id=${encodeURIComponent(storeId)}`)
              .then((r) => (r.ok ? r.json() : null))
              .then(async (lic) => {
                if (!lic) return;
                if (
                  storeId === activeStoreId &&
                  lic.is_active !== undefined &&
                  currentActive.is_active !== Boolean(lic.is_active)
                ) {
                  await storeRegistryService.setStoreActiveStatus(currentActive.id, Boolean(lic.is_active));
                  const { companySettingsService } = await import("./lib/settings/companySettingsService");
                  await companySettingsService.updateLocalFromRemote({ is_active: Boolean(lic.is_active) });
                }
                if (lic.last_reset_at) {
                  await storeRegistryService.applyRemoteResetOnce(
                    storeId,
                    lic.last_reset_at,
                    lic.last_reset_options || undefined
                  );
                }
              })
              .catch(() => {});
          });
        }
      }
      // PRF-001: the counter's own document is in hand before the first screen
      // draws, so a till never paints a surface the owner closed.
      await counterSessionService.hydrate().catch(() => {});
    }).catch((err) => {
      console.error("[Boot] Failed to initialize store registry:", err);
    }).finally(() => {
      clearTimeout(bootGuard);
      if (!cancelled) setIsInitializing(false);
    });

    // Periodic heartbeat token re-validation while online (every 5 minutes).
    // A genuine revocation marks the registry record "revoked", which the
    // registry listener below already turns into leaving the shell. Anything
    // else "locked" reports (server unreachable past the offline window, an
    // empty vault read) must not throw an operator mid-bill onto Select Store.
    const heartbeatTimer = setInterval(() => {
      storeDeviceService.validateDeviceSession().then((val) => {
        if (val.locked) {
          console.warn("Workstation validation locked:", val.reason);
          storeRegistryService.loadRegistry().then((updated) => {
            const next = shellSelection(updated.stores, storeRegistryService.getActiveStore());
            setRegisteredStores(next.stores);
            setActiveStore(next.active);
          });
        }
      }).catch(() => {});
    }, 5 * 60 * 1000);

    // Continuous device session presence heartbeat for logged-in devices tracking
    const stopDeviceHeartbeat = deviceSessionService.startHeartbeatTimer(45000);

    // PRF-004: an attached till is inside the surface its owner just saved
    // within about five seconds, so this poll is on the app's own clock rather
    // than on the 45-second beat.
    counterSessionService.startWatermarkWatch();

    const unsubReg = storeRegistryService.onRegistryChange((reg) => {
      // SYNC-02: a retired counter is marked "revoked" in the registry. Dropping
      // it here is what takes the shell away; keeping it selected left a retired
      // till drawing the POS with its header falling back to "C01". A store
      // that is merely inactive stays selected — Layout shows its disabled
      // screen — instead of bouncing the operator to Select Store.
      const next = shellSelection(reg.stores, storeRegistryService.getActiveStore());
      setRegisteredStores(next.stores);
      setActiveStore(next.active);
    });

    return () => {
      cancelled = true;
      clearTimeout(bootGuard);
      clearInterval(heartbeatTimer);
      stopDeviceHeartbeat();
      counterSessionService.stopWatermarkWatch();
      unsubReg();
    };
  }, []);

  if (isInitializing) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-canvas font-sans">
        <LoadingState label="Starting LamSuite Billing…" />
      </div>
    );
  }

  // The update prompt is drawn on every screen — setup/claim and the store
  // gateway as well as the signed-in shell — so a till sitting on the login
  // screen still learns a new release is out.
  const updateModal = availableUpdate ? (
    <UpdateNotificationModal
      updateInfo={availableUpdate}
      onClose={() => setAvailableUpdate(null)}
    />
  ) : null;

  // If no stores are registered at all, or user clicked "Add Store"
  if (registeredStores.length === 0 || isAddingStore) {
    return (
      <>
        {updateModal}
        <StoreSetupPage
          onSetupComplete={async (profile) => {
            setIsAddingStore(false);
            const reg = storeRegistryService.getRegistry();
            const stores = reg.stores.length > 0 ? reg.stores : (await storeRegistryService.loadRegistry()).stores;
            setRegisteredStores(stores);
            const active = storeRegistryService.getActiveStore() || stores[stores.length - 1];
            setActiveStore(active);
            setShowGateway(false);
            productsStore.ensureCatalogPopulated(active?.id || profile.store_id).catch(() => {});
          }}
          onCancel={registeredStores.length > 0 ? () => setIsAddingStore(false) : undefined}
        />
      </>
    );
  }

  // Tally-style Store Gateway Selection Screen
  if (showGateway || !activeStore) {
    return (
      <>
        <StoreGatewayPage
          onSelectStore={(selected) => {
            setActiveStore(selected);
            setShowGateway(false);
            productsStore.ensureCatalogPopulated(selected.id).catch(() => {});
          }}
          onAddNewStore={() => setIsAddingStore(true)}
        />
        {updateModal}
      </>
    );
  }

  // The claimed counter is the workstation's identity — there is no sign-in
  // screen between opening a store and drawing the POS.
  return (
    <ModalStackProvider>
      <BrowserRouter>
      <DesktopMenuBridge />
      <Layout
        onOpenGateway={() => setShowGateway(true)}
        onAddNewStore={() => setIsAddingStore(true)}
      >
        <ScreenErrorBoundary>
        <Suspense fallback={<LoadingState label="Opening screen…" />}>
        <Routes>
          <Route path="/" element={<LandingRedirect />} />
          <Route path="/dashboard" element={<AccessGate menu="dashboard"><DashboardPage /></AccessGate>} />
          <Route path="/pos" element={<AccessGate menu="pos"><PosBillingPage /></AccessGate>} />
          <Route path="/bills" element={<AccessGate menu="bills"><BillsPage /></AccessGate>} />
          <Route path="/purchases" element={<AccessGate menu="purchases"><PurchasesPage /></AccessGate>} />
          <Route path="/stock" element={<AccessGate menu="stock"><StockLedgerPage /></AccessGate>} />
          <Route path="/stock/transfers" element={<AccessGate menu="stock_transfers"><InterStoreTransferPage /></AccessGate>} />
          <Route path="/inter-store" element={<AccessGate menu="inter_store"><InterStoreInboxPage /></AccessGate>} />
          <Route path="/inter-store/:id" element={<AccessGate menu="inter_store"><InterStoreReviewPage /></AccessGate>} />
          <Route path="/reports" element={<AccessGate menu="reports"><ReportsPage /></AccessGate>} />
          <Route path="/masters/:tab?" element={<AccessGate menu="masters"><MastersPage /></AccessGate>} />
          <Route path="/settings" element={<AccessGate menu="settings"><SettingsPage /></AccessGate>} />
          <Route path="/counters" element={<AccessGate menu="counters"><CounterStatusPage /></AccessGate>} />
          <Route path="/writes" element={<AccessGate menu="settings"><UncertainSavesPanel /></AccessGate>} />
          <Route path="/returns/sales" element={<AccessGate menu="sales_returns"><SalesReturnPage /></AccessGate>} />
          <Route path="/returns/purchases" element={<AccessGate menu="purchase_returns"><PurchaseReturnPage /></AccessGate>} />
          <Route path="/returns/debit-notes" element={<AccessGate menu="customer_debit_notes"><CustomerDebitNotePage /></AccessGate>} />
          <Route path="/expenses" element={<AccessGate menu="expenses"><ExpensesPage /></AccessGate>} />
          <Route path="/import-export" element={<AccessGate menu="import_export"><ImportExportHubPage /></AccessGate>} />
          <Route path="/migration" element={<AccessGate menu="migration"><DataMigrationPage /></AccessGate>} />
        </Routes>
        </Suspense>
        </ScreenErrorBoundary>
      </Layout>
      {updateModal}
      {showWin7Modal && win7Status && (
        <Windows7PrereqModal
          status={win7Status}
          onClose={() => setShowWin7Modal(false)}
          onRefresh={() => {
            const updated = windows7PrereqService.getCachedStatus();
            if (updated) {
              setWin7Status(updated);
              if (updated.httpsProbePassed && !updated.certStoreIssueDetected) {
                setShowWin7Modal(false);
              }
            }
          }}
        />
      )}
      </BrowserRouter>
    </ModalStackProvider>
  );
};

export default App;
