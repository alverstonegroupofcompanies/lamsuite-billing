<?php

use Illuminate\Support\Facades\Route;
use App\Http\Controllers\Api\AuthController;
use App\Http\Controllers\Api\AdminAuthController;
use App\Http\Controllers\Api\PasswordResetController;
use App\Http\Controllers\Api\AdminDashboardController;
use App\Http\Controllers\Api\AdminStoreController;
use App\Http\Controllers\Api\AdminDeviceController;
use App\Http\Controllers\Api\AdminFeatureController;
use App\Http\Controllers\Api\AdminUserController;
use App\Http\Controllers\Api\AdminWritesController;
use App\Http\Controllers\Api\AdminMasterController;
use App\Http\Controllers\Api\AdminSalespersonController;
use App\Http\Controllers\Api\SalespersonController;
use App\Http\Controllers\Api\AdminCatalogController;
use App\Http\Controllers\Api\AdminTransactionController;
use App\Http\Controllers\Api\AdminDayCloseController;
use App\Http\Controllers\Api\ApprovalGrantController;
use App\Http\Controllers\Api\InvoiceApprovalController;
use App\Http\Controllers\Api\AdminInventoryController;
use App\Http\Controllers\Api\AdminReportController;
use App\Http\Controllers\Api\AdminSettingController;
use App\Http\Controllers\Api\AdminBackupController;
use App\Http\Controllers\Api\AdminWebhookController;
use App\Http\Controllers\Api\AdminGiftCardController;
use App\Http\Controllers\Api\AdminSettlementController;
use App\Http\Controllers\Api\AdminComplianceController;
use App\Http\Controllers\Api\AdminCreditControlController;
use App\Http\Controllers\Api\AdminPriceListController;
use App\Http\Controllers\Api\AdminSalesOrderController;
use App\Http\Controllers\Api\AdminLoyaltyController;
use App\Http\Controllers\Api\AdminAccountingExportController;
use App\Http\Controllers\Api\AdminGstWorkingPaperController;
use App\Http\Controllers\Api\AdminPortalController;
use App\Http\Controllers\Api\AdminPurchaseChargeController;
use App\Http\Controllers\Api\PortalController;
use App\Http\Controllers\Api\PaymentIntentController;
use App\Http\Controllers\Api\PaymentReferenceController;
use App\Http\Controllers\Api\AdminAuditController;
use App\Http\Controllers\Api\AdminNotificationController;
use App\Http\Controllers\Api\StoreController;
use App\Http\Controllers\Api\ProductController;
use App\Http\Controllers\Api\SearchController;
use App\Http\Controllers\Api\CustomerController;
use App\Http\Controllers\Api\CustomerDebitNoteController;
use App\Http\Controllers\Api\InvoiceController;
use App\Http\Controllers\Api\PurchaseController;
use App\Http\Controllers\Api\TillPurchaseOrderController;
use App\Http\Controllers\Api\TillMasterController;
use App\Http\Controllers\Api\QuotationController;
use App\Http\Controllers\Api\StockController;
use App\Http\Controllers\Api\SyncController;
use App\Http\Controllers\Api\SyncPushV2Controller;
use App\Http\Controllers\Api\ReportController;
use App\Http\Controllers\Api\PrintController;
use App\Http\Controllers\Api\DataExchangeController;
use App\Http\Controllers\Api\MigrationController;
use App\Http\Controllers\Api\CounterController;
use App\Http\Controllers\Api\AdminCounterController;
use App\Http\Controllers\Api\AdminPermissionProfileTemplateController;
use App\Http\Controllers\Api\CounterClaimController;
use App\Http\Controllers\Api\CounterContextController;
use App\Http\Controllers\Api\CounterShiftController;
use App\Http\Controllers\Api\CounterUnlockController;
use App\Http\Controllers\Api\CreditControlController;
use App\Http\Controllers\Api\TillExpenseController;
use App\Http\Controllers\Api\RetiredRouteController;
use App\Http\Controllers\Api\DesktopUpdateController;
use App\Http\Controllers\Api\HeldBillController;
use App\Http\Controllers\Api\StaffAuthController;
use App\Http\Controllers\Api\DeviceSessionController;
use App\Http\Controllers\Api\WhatsAppController;
use App\Http\Controllers\Api\UserPreferenceController;
use App\Http\Controllers\Api\AdminTradingController;
use App\Http\Controllers\Api\AdminTradingDocumentController;
use App\Http\Controllers\Api\AdminTradingMappingController;
use App\Http\Controllers\Api\InterStoreController;

/*
|--------------------------------------------------------------------------
| Public Authentication & Device Onboarding
|--------------------------------------------------------------------------
*/
Route::post('/login', [AdminAuthController::class, 'login']);
Route::post('/auth/login', [AdminAuthController::class, 'login']);
Route::post('/auth/forgot-password', [PasswordResetController::class, 'forgot'])->middleware('throttle:6,1');
Route::post('/auth/reset-password', [PasswordResetController::class, 'reset'])->middleware('throttle:6,1');

// CNT-013 — retired registration paths. A shared store key, an owner password and
// a pairing code no longer bring a workstation onto a till, so those doors answer
// with one instruction instead of disappearing into a 404 an old build cannot read.
Route::any('/devices/register', RetiredRouteController::class);
Route::any('/devices/register-owner', RetiredRouteController::class);
Route::any('/counters/enroll', RetiredRouteController::class);
Route::any('/counters/enrollment-status/{device_uuid}', RetiredRouteController::class);
Route::any('/counters/approve-pairing', RetiredRouteController::class);
Route::match(['get', 'post'], '/devices/validate', [AuthController::class, 'validateToken']);
Route::post('/counters/claim', [CounterClaimController::class, 'claim']);
Route::get('/counters/{id}/watch', [CounterController::class, 'watch']);
Route::get('/license/check', [AuthController::class, 'checkLicense']);

// SYNC-02 / CR Q1: a till the owner retired while it was offline sends the
// bills it saved before then. Only a recently revoked device token opens this,
// only new documents dated before the revocation pass, and each is flagged.
Route::post('/sync/push/stranded', [\App\Http\Controllers\Api\StrandedSyncController::class, 'push'])
    ->middleware(['retired.device', 'throttle:30,1,sync-stranded']);

// Staff Terminal Authentication & Offline Hash Cache
Route::post('/staff/login', [StaffAuthController::class, 'login'])->middleware('throttle:30,1,staff-login');

// Workstation-scoped endpoints: the paired device token decides which store
// the request may read credentials from or write tenant data to.
Route::middleware(['device.auth', 'counter.profile', 'app.version'])->group(function () {
    Route::get('/counter/context', [CounterContextController::class, 'show']);
    // ONL-004: what happened to the write that timed out. Store-scoped by the
    // device token, answered before the till is allowed to retry.
    Route::get('/writes/{key}', [\App\Http\Controllers\Api\WriteStatusController::class, 'show']);
    // ONL-003: the open cart as a server record. No number is drawn for a draft.
    // T3.2 (ONL-004): an autosave fires from a timer, so it is the write most
    // likely to be sent twice; each one carries the till's command id.
    Route::get('/drafts', [\App\Http\Controllers\Api\DraftController::class, 'index']);
    Route::get('/drafts/{id}', [\App\Http\Controllers\Api\DraftController::class, 'show']);
    Route::put('/drafts/{id}', [\App\Http\Controllers\Api\DraftController::class, 'update'])
        ->middleware(['billing.allowed', 'idempotency']);
    Route::delete('/drafts/{id}', [\App\Http\Controllers\Api\DraftController::class, 'destroy'])
        ->middleware(['billing.allowed', 'idempotency']);
    // PRF-004: the watermark alone, cheap enough for a till to ask often.
    Route::get('/counter/profile-version', [CounterContextController::class, 'version']);
    // DOC-001 / DOC-012: the store's series, display only. Every counter sees the
    // same series; the number is assigned when the server commits the document.
    Route::get('/numbering/series', [\App\Http\Controllers\Api\NumberingSeriesController::class, 'index']);
    // The till's Document Sequences screen: the one counter write that moves the store's series.
    Route::post('/numbering/series', [\App\Http\Controllers\Api\NumberingSeriesController::class, 'update'])
        ->middleware(['billing.allowed', 'idempotency']);
    // ONL-012: a counter joins its own store's private notice channel.
    Route::post('/broadcasting/auth', [\App\Http\Controllers\Api\DeviceBroadcastAuthController::class, 'auth']);
    // PRF-007: this counter's own drawer. The device token says which counter,
    // the PIN says a person stood at it, and no parameter names either.
    Route::get('/counter/shift', [CounterShiftController::class, 'show']);
    // R3: a drawer write carries the till's command id — a retry replays the same
    // answer instead of taking the float twice or closing a closed shift again.
    Route::post('/counter/shift/open', [CounterShiftController::class, 'open'])->middleware(['billing.allowed', 'idempotency', 'throttle:20,1,counter-shift']);
    Route::post('/counter/shift/close', [CounterShiftController::class, 'close'])->middleware(['billing.allowed', 'idempotency', 'throttle:20,1,counter-shift']);
    // T3.2: the drawer's own cash in and drops live on the server's shift row, so
    // the figure the panel shows and the figure the close settles are the same one.
    Route::post('/counter/shift/movement', [CounterShiftController::class, 'movement'])->middleware(['billing.allowed', 'idempotency', 'throttle:30,1,counter-shift']);
    // EXP-01: money out of this counter's drawer, recorded by the drawer itself.
    Route::post('/expenses', [TillExpenseController::class, 'store'])->middleware(['billing.allowed', 'idempotency']);
    Route::post('/staff/admin-unlock', [StaffAuthController::class, 'adminUnlock'])->middleware('throttle:6,1,staff-admin-unlock');

    // A16b: the Staff panel at the till is opened by the counter that owns the
    // store, not by a person. Same controller the admin panel uses, so the
    // terminal rules (own branch only, no Super Admin, no multi-branch grant)
    // are enforced in one place; the audit names the counter.
    //
    // T3.2 (ONL-004): an account, an unlock and a PIN reset are writes, so each
    // carries the till's command id. A create whose answer was lost would
    // otherwise leave a second cashier, or a duplicate-email refusal standing
    // over an account the till is no longer sure exists.
    Route::get('/till/staff', [AdminUserController::class, 'index']);
    Route::post('/till/staff', [AdminUserController::class, 'store'])->middleware(['billing.allowed', 'idempotency']);
    Route::put('/till/staff/{id}', [AdminUserController::class, 'update'])->middleware(['billing.allowed', 'idempotency']);
    Route::delete('/till/staff/{id}', [AdminUserController::class, 'destroy'])->middleware(['billing.allowed', 'idempotency']);
    Route::post('/till/staff/{id}/unlock', [AdminUserController::class, 'unlock'])->middleware(['billing.allowed', 'idempotency']);
    Route::post('/till/staff/{id}/reset-pin', [AdminUserController::class, 'resetPin'])->middleware(['billing.allowed', 'idempotency']);

    // MIG-01: the wizard at the till drives the server-side pipeline — the one that
    // writes to the store's real database. Until now it only wrote to that till's own
    // SQLite and stamped the rows "synced", so nothing ever reached the new system.
    // The device token decides the branch, counter.profile decides whether this
    // counter may migrate (migration.run), and the store's Menu & Feature Control
    // decides whether migration is open here at all.
    Route::post('/till/migrations/bundle', [MigrationController::class, 'upload'])->middleware('billing.allowed');
    Route::post('/till/migrations/precheck', [MigrationController::class, 'precheck'])->middleware('billing.allowed');
    Route::post('/till/migrations/start', [MigrationController::class, 'start'])->middleware(['billing.allowed', 'throttle:6,1,migration-start']);
    Route::get('/till/migrations', [MigrationController::class, 'index']);
    Route::get('/till/migrations/{uuid}', [MigrationController::class, 'show']);
    Route::post('/till/migrations/{uuid}/reconcile', [MigrationController::class, 'reconcile'])->middleware('billing.allowed');
    Route::post('/till/migrations/{uuid}/rollback', [MigrationController::class, 'rollback'])->middleware(['billing.allowed', 'throttle:6,1,migration-rollback']);
    Route::post('/till/migrations/{uuid}/cutover', [MigrationController::class, 'cutover'])->middleware('billing.allowed');

    // PRF-006 / T4.3: the counter's own unlock PIN, verified here and nowhere
    // else. No credential hash leaves the server in phase 1.
    Route::post('/counter/unlock', [CounterUnlockController::class, 'unlock'])->middleware('throttle:10,1,counter-unlock');
    // v2 single-item push (D4): keyed, versioned, one verdict per request.
    Route::post('/sync/push', [SyncPushV2Controller::class, 'push'])->middleware(['billing.allowed', 'throttle:300,1,sync-push']);
    Route::post('/sync/push/batch', [SyncController::class, 'pushBatch'])->middleware(['billing.allowed', 'throttle:60,1,sync-push-batch', 'legacy.doors']);
    Route::post('/sync/push/invoices', [SyncController::class, 'pushInvoices'])->middleware(['billing.allowed', 'legacy.doors']);
    Route::post('/sync/push/stock-events', [SyncController::class, 'pushStockEvents'])->middleware(['billing.allowed', 'legacy.doors']);
    Route::post('/sync/push/purchases', [SyncController::class, 'pushPurchases'])->middleware(['billing.allowed', 'legacy.doors']);
    Route::post('/sync/push/parties', [SyncController::class, 'pushParties'])->middleware('billing.allowed');
    Route::post('/sync/push/products', [SyncController::class, 'pushProducts'])->middleware('billing.allowed');
    Route::post('/sync/push/adjustments', [SyncController::class, 'pushAdjustments'])->middleware(['billing.allowed', 'legacy.doors']);
    Route::post('/sync/push/transfers', [SyncController::class, 'pushTransfers'])->middleware(['billing.allowed', 'legacy.doors']);
    Route::post('/sync/push/staff', [SyncController::class, 'pushStaff'])->middleware('billing.allowed');
    Route::post('/sync/push/security-audit', [SyncController::class, 'pushSecurityAudit'])->middleware('billing.allowed');
});

// Customer B2B Portal (bearer portal link issued by an admin)
Route::middleware('portal.auth')->prefix('portal')->group(function () {
    Route::get('/me', [PortalController::class, 'me']);
    Route::get('/invoices', [PortalController::class, 'invoices']);
    Route::get('/invoices/{id}', [PortalController::class, 'showInvoice'])->whereNumber('id');
    Route::get('/statement', [PortalController::class, 'statement']);
    Route::get('/catalog', [PortalController::class, 'catalog']);
    Route::get('/sales-orders', [PortalController::class, 'orders']);
    Route::post('/sales-orders', [PortalController::class, 'createOrder']);
    Route::post('/logout', [PortalController::class, 'logout']);
});

Route::get('/public-ip', [DeviceSessionController::class, 'publicIp']);
Route::get('/network/public-ip', [DeviceSessionController::class, 'publicIp']);

/*
|--------------------------------------------------------------------------
| Till routes that used to answer anyone (G1-SEC, QA round 3 SEC-01..03)
|--------------------------------------------------------------------------
| Each of these now needs the counter's device token (or a person's token
| scoped to a store they may reach). The store and the counter come from the
| token, never from the request; tests/Feature/RouteAuthAllowlistTest keeps a
| new route from slipping back out of a group.
*/
Route::middleware(['counter.auth', 'counter.profile', 'app.version'])->group(function () {
    // Central store configuration for the till (the panel uses /admin/settings).
    Route::get('/settings', [AdminSettingController::class, 'index']);
    Route::post('/settings', [AdminSettingController::class, 'update'])->middleware('billing.allowed');
    Route::put('/settings', [AdminSettingController::class, 'update'])->middleware('billing.allowed');

    // Workstation presence and the till's logged-in devices table.
    Route::get('/device-sessions', [DeviceSessionController::class, 'index']);
    Route::get('/devices/logged-in', [DeviceSessionController::class, 'index']);
    Route::get('/devices/connected', [DeviceSessionController::class, 'index']);
    Route::post('/device-sessions/heartbeat', [DeviceSessionController::class, 'heartbeat']);
    Route::post('/devices/heartbeat', [DeviceSessionController::class, 'heartbeat']);
    Route::post('/device-sessions/logout', [DeviceSessionController::class, 'logout']);
    Route::post('/devices/logout', [DeviceSessionController::class, 'logout']);
    Route::post('/device-sessions/{id}/rename', [DeviceSessionController::class, 'rename']);
    Route::post('/device-sessions/{id}/lock', [DeviceSessionController::class, 'lock']);
    Route::post('/device-sessions/{id}/unlock', [DeviceSessionController::class, 'unlock']);
    Route::post('/device-sessions/{id}/revoke', [DeviceSessionController::class, 'revoke']);
    Route::post('/device-sessions/{id}/force-logout', [DeviceSessionController::class, 'forceLogout']);
    Route::post('/devices/sessions/{id}/expire', [DeviceSessionController::class, 'expireSession']);
    Route::post('/devices/sessions/{id}/logout', [DeviceSessionController::class, 'expireSession']);
    Route::post('/staff/logout', [StaffAuthController::class, 'logout']);

    Route::post('/invoices/{id}/lock', [SyncController::class, 'lockInvoice']);
    Route::post('/invoices/{id}/unlock', [SyncController::class, 'unlockInvoice']);
    Route::get('/invoices', [InvoiceController::class, 'index']);
    Route::post('/invoices', [InvoiceController::class, 'store'])->middleware(['billing.allowed', 'idempotency']);
    Route::get('/invoices/{id}', [InvoiceController::class, 'show']);
    // ONL-001: a revision is applied by the server, which re-prices the lines it is
    // given, moves the stock that differs and keeps the number it issued.
    Route::put('/invoices/{id}', [InvoiceController::class, 'update'])->middleware(['billing.allowed', 'idempotency']);
    Route::post('/invoices/{id}/cancel', [InvoiceController::class, 'cancel'])->middleware(['billing.allowed', 'idempotency']);
    Route::post('/invoices/{id}/approvals/verify', [InvoiceApprovalController::class, 'verify']);

    // APR-003..010: an approver PIN is exchanged here for a single-use grant
    // bound to the bill the counter is about to save.
    Route::post('/approvals/grant', [ApprovalGrantController::class, 'grant'])->middleware('billing.allowed');

    // GAP-01 / SPR-002: the salespeople this counter may name on a bill.
    Route::get('/salespeople/eligible', [SalespersonController::class, 'eligible']);

    // Customer-specific price list resolution for POS terminals
    Route::get('/price-lists/resolve', [AdminPriceListController::class, 'resolve']);

    // Electronic Dispatch & WhatsApp Gateway (OpenWA)
    Route::post('/whatsapp/send-invoice', [WhatsAppController::class, 'sendInvoice'])->middleware('billing.allowed');
    Route::post('/whatsapp/test-connection', [WhatsAppController::class, 'testConnection']);
    Route::get('/whatsapp/sessions', [WhatsAppController::class, 'sessions']);
    Route::get('/whatsapp/config', [WhatsAppController::class, 'getConfig']);

    // Distributed Live Held Bills across all counters. R3: a hold, a claim and a
    // drop are writes, so each carries the till's command id — a cashier who
    // pressed Hold twice gets one cart, not two.
    Route::get('/held-bills', [HeldBillController::class, 'index']);
    Route::post('/held-bills', [HeldBillController::class, 'store'])->middleware(['billing.allowed', 'idempotency']);
    Route::post('/held-bills/{id}/claim', [HeldBillController::class, 'claim'])->middleware(['billing.allowed', 'idempotency']);
    Route::delete('/held-bills/{id}', [HeldBillController::class, 'destroy'])->middleware(['billing.allowed', 'idempotency']);

    // T3.2: whether an instrument's reference was already taken in is the store's fact.
    Route::get('/payments/reference-usage', [PaymentReferenceController::class, 'usage']);

    // Sibling branches for the till's store switcher and transfers (was public: listed every store's GSTIN, phone, licences).
    Route::get('/branches', [AuthController::class, 'branches']);

    // Counters of this store the till's switcher lists. The series lease that used
    // to hang off this group is retired with the offline counter (ONL-001).
    Route::get('/counters', [CounterController::class, 'index']);
    Route::post('/stores/day-close', [CounterController::class, 'closeStoreDay'])->middleware(['billing.allowed', 'idempotency']);

    Route::get('/inventory/negative-stock-report', [SyncController::class, 'getNegativeStockReport']);
});
// B9 / PRF-007: a drawer is opened by the counter that holds it or by a person
// who can see it in the panel — never by an anonymous caller naming a counter
// id in the URL. A till with a device token uses /api/counter/shift/*.
Route::middleware(['auth:sanctum', 'ip.allowlist', 'scope.store'])->group(function () {
    Route::post('/counters/{id}/shifts/open', [CounterController::class, 'openShift'])->middleware('rbac:devices,edit');
    Route::post('/counters/{id}/shifts/close', [CounterController::class, 'closeShift'])->middleware('rbac:devices,edit');
});
Route::any('/counters/{id}/status', RetiredRouteController::class);

// Desktop Tauri Updater Manifest Endpoints
Route::get('/app/update/latest.json', [DesktopUpdateController::class, 'getLatestManifest']);
Route::get('/app/update/latest-legacy-win7.json', [DesktopUpdateController::class, 'getLegacyManifest']);
Route::get('/app/update/download/{filename}', [DesktopUpdateController::class, 'downloadUpdateBinary'])->where('filename', '[A-Za-z0-9._-]+');
Route::get('/app/update/{target}/{current_version}', [DesktopUpdateController::class, 'checkDynamicUpdate']);

/*
|--------------------------------------------------------------------------
| Desktop Client Protected Store Operations
|--------------------------------------------------------------------------
| A person's bearer token or the counter's device token opens these: the CR
| makes the counter the tenant principal, so a till with nobody signed in is
| still authorised for its own store.
*/
Route::middleware(['counter.auth', 'counter.profile', 'app.version'])->group(function () {
    Route::get('/store', [StoreController::class, 'show']);
    Route::put('/store', [StoreController::class, 'update'])->middleware('billing.allowed');

    Route::get('/customers', [CustomerController::class, 'index']);
    Route::post('/customers', [CustomerController::class, 'store'])->middleware(['billing.allowed', 'idempotency']);
    Route::get('/customers/{id}', [CustomerController::class, 'show']);
    Route::put('/customers/{id}', [CustomerController::class, 'update'])->middleware(['billing.allowed', 'idempotency']);

    Route::get('/products', [ProductController::class, 'index']);
    Route::post('/products', [ProductController::class, 'store'])->middleware(['billing.allowed', 'idempotency']);
    Route::get('/products/{id}', [ProductController::class, 'show']);
    Route::put('/products/{id}', [ProductController::class, 'update'])->middleware(['billing.allowed', 'idempotency']);
    Route::delete('/products/{id}', [ProductController::class, 'destroy'])->middleware(['billing.allowed', 'idempotency']);
    Route::post('/products/{id}/batches', [ProductController::class, 'addBatch'])->middleware(['billing.allowed', 'idempotency']);
    Route::put('/products/{id}/batches/{batchId}', [ProductController::class, 'updateBatch'])->middleware(['billing.allowed', 'idempotency']);
    Route::post('/products/{id}/barcodes', [ProductController::class, 'attachBarcode'])->middleware(['billing.allowed', 'idempotency']);
    Route::get('/till/barcodes/resolve', [ProductController::class, 'resolveBarcode']);

    // ONL-006 — the POS type-ahead, timed so ADR 0004 can decide the cache.
    Route::get('/search/products', [SearchController::class, 'products']);
    Route::get('/search/parties', [SearchController::class, 'parties']);
    Route::get('/search/salespeople', [SearchController::class, 'salespeople']);

    // T3.1 / ONL-013 — the masters a counter reads, and the lookup rules it applies.
    // One door for the list and the type-ahead: the screens page it, typing narrows it.
    Route::get('/till/masters/products', [TillMasterController::class, 'products']);
    // The till's own copy of products, batches and parties: what changed since its cursor.
    Route::get('/till/masters/changes', [TillMasterController::class, 'changes']);
    Route::get('/till/masters/parties', [TillMasterController::class, 'parties']);
    // T3.1: the party directory a till keeps — customers, suppliers, doctors,
    // patients — is the server's table, written through the panel's own rules.
    Route::post('/till/masters/parties', [TillMasterController::class, 'storeParty'])->middleware(['billing.allowed', 'idempotency']);
    Route::put('/till/masters/parties/{id}', [TillMasterController::class, 'updateParty'])->middleware(['billing.allowed', 'idempotency']);
    Route::delete('/till/masters/parties/{id}', [TillMasterController::class, 'deleteParty'])->middleware(['billing.allowed', 'idempotency']);
    // T3.3: the party ledger the counter opens is the store's statement, not a book the till keeps.
    Route::get('/till/masters/parties/{id}/ledger', [TillMasterController::class, 'partyLedger']);
    Route::get('/till/customers/{id}/credit-status', [CreditControlController::class, 'customerCreditStatus']);
    Route::post('/till/credit-overrides', [CreditControlController::class, 'grantOverride'])->middleware(['billing.allowed', 'idempotency']);
    Route::get('/till/notifications', [CreditControlController::class, 'tillNotifications']);
    Route::post('/till/notifications/{id}/acknowledge', [CreditControlController::class, 'acknowledgeNotification']);
    Route::get('/till/masters/batches', [TillMasterController::class, 'batches']);
    Route::get('/till/masters/salespeople', [TillMasterController::class, 'salespeople']);
    Route::get('/till/masters/lookups', [TillMasterController::class, 'lookups']);
    Route::get('/till/masters/lookups/{id}/references', [TillMasterController::class, 'lookupReferences']);
    Route::post('/till/masters/lookups', [TillMasterController::class, 'storeLookup'])->middleware(['billing.allowed', 'idempotency']);
    Route::put('/till/masters/lookups/{id}', [TillMasterController::class, 'updateLookup'])->middleware(['billing.allowed', 'idempotency']);
    Route::delete('/till/masters/lookups/{id}', [TillMasterController::class, 'deleteLookup'])->middleware(['billing.allowed', 'idempotency']);
    Route::post('/till/masters/lookups/reset-units', [TillMasterController::class, 'resetUnits'])->middleware(['billing.allowed', 'idempotency']);
    Route::post('/till/masters/lookups/reset-charge-heads', [TillMasterController::class, 'resetChargeHeads'])->middleware(['billing.allowed', 'idempotency']);

    Route::get('/purchases', [PurchaseController::class, 'index']);
    Route::post('/purchases', [PurchaseController::class, 'store'])->middleware(['billing.allowed', 'idempotency']);
    Route::get('/purchases/{id}', [PurchaseController::class, 'show']);
    // ONL-001: a revise and a void from the till reach the server by name, not through
    // the sync queue. The number the bill was filed under never changes.
    Route::put('/purchases/{id}', [PurchaseController::class, 'update'])->middleware(['billing.allowed', 'idempotency']);
    Route::post('/purchases/{id}/cancel', [PurchaseController::class, 'cancel'])->middleware(['billing.allowed', 'idempotency']);

    // ONL-001: a purchase order raised at the till is filed and numbered by the server;
    // the till caches the row it gets back instead of queueing one for later.
    Route::get('/purchase-orders', [TillPurchaseOrderController::class, 'index']);
    Route::post('/purchase-orders', [TillPurchaseOrderController::class, 'store'])->middleware(['billing.allowed', 'idempotency']);

    // T3.4: the rate hint on a purchase line is the store's last inward price, not the bills this
    // machine remembers typing.
    Route::get('/till/purchases/last-inward', [PurchaseController::class, 'lastInward']);

    // T2.5: quotations at the counter draw their number on the server; the till
    // caches the row it gets back instead of queueing one for later.
    Route::post('/quotations', [QuotationController::class, 'store'])->middleware(['billing.allowed', 'idempotency']);
    Route::put('/quotations/{id}', [QuotationController::class, 'update'])->middleware(['billing.allowed', 'idempotency']);
    Route::post('/quotations/{id}/convert', [QuotationController::class, 'convert'])->middleware(['billing.allowed', 'idempotency']);

    // ONL-001: the B2B customer debit note register is the server's, not the till's.
    Route::get('/customer-debit-notes', [CustomerDebitNoteController::class, 'index']);
    Route::get('/customer-debit-notes/{id}', [CustomerDebitNoteController::class, 'show']);
    Route::post('/customer-debit-notes', [CustomerDebitNoteController::class, 'store'])->middleware(['billing.allowed', 'idempotency']);
    Route::put('/customer-debit-notes/{id}', [CustomerDebitNoteController::class, 'update'])->middleware(['billing.allowed', 'idempotency']);

    // Sales orders taken at the counter (phone orders / delivery later)
    Route::get('/sales-orders', [AdminSalesOrderController::class, 'index']);
    Route::post('/sales-orders', [AdminSalesOrderController::class, 'store'])->middleware(['billing.allowed', 'idempotency']);
    Route::get('/sales-orders/{id}', [AdminSalesOrderController::class, 'show'])->whereNumber('id');

    // Loyalty points & coupons at the counter
    Route::get('/loyalty/balance', [AdminLoyaltyController::class, 'balance']);
    Route::post('/loyalty/earn', [AdminLoyaltyController::class, 'earnPoints'])->middleware('billing.allowed');
    Route::post('/loyalty/redeem', [AdminLoyaltyController::class, 'redeemPoints'])->middleware('billing.allowed');
    Route::post('/coupons/validate', [AdminLoyaltyController::class, 'validateCoupon']);
    Route::post('/coupons/redeem', [AdminLoyaltyController::class, 'redeemCoupon'])->middleware('billing.allowed');

    Route::post('/stock/adjustments', [StockController::class, 'recordAdjustment'])->middleware(['billing.allowed', 'idempotency']);
    Route::get('/stock/transfers', [StockController::class, 'listTransfers']);
    Route::post('/stock/transfers', [StockController::class, 'dispatchTransfer'])->middleware(['billing.allowed', 'idempotency']);
    Route::post('/stock/transfers/{id}/receive', [StockController::class, 'receiveTransfer'])->middleware(['billing.allowed', 'idempotency']);
    Route::post('/stock/transfers/{id}/cancel', [StockController::class, 'cancelTransfer'])->middleware(['billing.allowed', 'idempotency']);
    Route::get('/stock/batches/near-expiry', [StockController::class, 'nearExpiry']);
    Route::get('/stock/products/low-stock', [StockController::class, 'lowStock']);

    // IST (CR 2026-12-12): inter-store trading — the counter's pairs, inbox,
    // review and send. Writes carry the till's command id like every other door.
    Route::get('/inter-store/links', [InterStoreController::class, 'links']);
    Route::get('/inter-store/documents', [InterStoreController::class, 'documents']);
    Route::get('/inter-store/documents/{id}', [InterStoreController::class, 'showDocument']);
    Route::post('/invoices/{id}/send-to-store', [InterStoreController::class, 'sendInvoice'])->middleware(['billing.allowed', 'idempotency']);
    Route::post('/inter-store/documents/{id}/map', [InterStoreController::class, 'mapLines'])->middleware(['billing.allowed', 'idempotency']);
    Route::post('/inter-store/documents/{id}/decide', [InterStoreController::class, 'decide'])->middleware(['billing.allowed', 'idempotency']);
    Route::get('/inter-store/documents/{id}/purchase-payload', [InterStoreController::class, 'purchasePayload']);
    Route::post('/inter-store/documents/{id}/cancel', [InterStoreController::class, 'cancelDocument'])->middleware(['billing.allowed', 'idempotency']);
    Route::post('/inter-store/documents/{id}/post-return', [InterStoreController::class, 'postReturn'])->middleware(['billing.allowed', 'idempotency']);
    Route::post('/inter-store/documents/{id}/resend', [InterStoreController::class, 'resend'])->middleware(['billing.allowed', 'idempotency']);



    // T1.8: the counter's reports, from the server's book.
    Route::get('/till-reports/{key}', [\App\Http\Controllers\Api\TillReportController::class, 'show'])->where('key', '[a-z0-9-]+');
    Route::get('/reports/daily-collection', [ReportController::class, 'dailyCollection']);
    Route::get('/reports/top-selling', [ReportController::class, 'topSelling']);
    Route::get('/reports/cash-book', [ReportController::class, 'cashBook']);
    Route::get('/reports/daily-summary', [ReportController::class, 'dailySummary']);
    Route::get('/reports/profit', [ReportController::class, 'profit']);
    Route::get('/reports/stock-ledger', [ReportController::class, 'stockLedger']);
    Route::get('/reports/gstr-1', [ReportController::class, 'gstr1']);
    Route::get('/reports/hsn-summary', [ReportController::class, 'hsnSummary']);
    Route::get('/reports/customer-aging', [ReportController::class, 'customerAging']);
    Route::get('/reports/expense-register', [ReportController::class, 'expenseRegister']);
    Route::get('/reports/tax-reconciliation', [ReportController::class, 'taxReconciliation']);
    Route::get('/dashboard/metrics', [ReportController::class, 'dashboardMetrics']);

    // Data Exchange (Universal Import / Export)
    Route::post('/data-exchange/preview', [DataExchangeController::class, 'preview']);
    Route::post('/data-exchange/commit', [DataExchangeController::class, 'commit'])->middleware('billing.allowed');
    Route::get('/data-exchange/templates/{type}', [DataExchangeController::class, 'template']);
    Route::get('/data-exchange/export/{type}', [DataExchangeController::class, 'export']);
    Route::get('/data-exchange/history', [DataExchangeController::class, 'history']);

    // Payments & Returns API (MCP client parity)
    Route::post('/payments/customer', [AdminTransactionController::class, 'storeCustomerPayment'])->middleware(['billing.allowed', 'idempotency']);
    Route::post('/payments/supplier', [AdminTransactionController::class, 'storeSupplierPayment'])->middleware(['billing.allowed', 'idempotency']);
    Route::get('/payments/upi-intent', [PaymentIntentController::class, 'upiIntent']);
    Route::get('/gift-cards/lookup', [AdminGiftCardController::class, 'lookup']);
    Route::post('/returns/sales', [AdminTransactionController::class, 'storeSalesReturn'])->middleware(['billing.allowed', 'idempotency']);
    Route::post('/returns/purchase', [AdminTransactionController::class, 'storePurchaseReturn'])->middleware(['billing.allowed', 'idempotency']);
    // ONL-001: voiding a debit note gives its units and its charge credit back exactly once,
    // and keeps the note's number — the same door the inward bill uses.
    Route::post('/returns/purchase/{id}/cancel', [PurchaseController::class, 'cancel'])->middleware(['billing.allowed', 'idempotency']);
});

/*
|--------------------------------------------------------------------------
| Endpoints that only a person can answer for
|--------------------------------------------------------------------------
| Whose keyboard shortcuts and whose password are not things a counter owns, so
| the device token deliberately buys nothing here.
*/
Route::middleware('auth:sanctum')->group(function () {
    Route::get('/me/preferences', [UserPreferenceController::class, 'show']);
    Route::put('/me/preferences', [UserPreferenceController::class, 'update']);
    Route::post('/staff/change-password', [StaffAuthController::class, 'changePassword']);
});

/*
|--------------------------------------------------------------------------
| Web Admin Panel API (Sanctum + Tenant Scoping + RBAC + IP Allowlist)
|--------------------------------------------------------------------------
*/
// Alias for backwards compatibility / un-prefixed store operations
Route::middleware(['auth:sanctum', 'ip.allowlist', 'scope.store'])
    ->post('/stores/{id}/regenerate-key', RetiredRouteController::class)
    ->middleware('rbac:stores,edit');

Route::middleware(['auth:sanctum', 'ip.allowlist', 'scope.store'])->prefix('admin')->group(function () {
    // Auth, 2FA, Sessions & Impersonation
    Route::get('/me', [AdminAuthController::class, 'me']);
    Route::get('/me/preferences', [UserPreferenceController::class, 'show']);
    Route::put('/me/preferences', [UserPreferenceController::class, 'update']);
    Route::post('/logout', [AdminAuthController::class, 'logout']);
    Route::post('/2fa/setup', [AdminAuthController::class, 'setup2fa']);
    Route::post('/2fa/enable', [AdminAuthController::class, 'enable2fa']);
    Route::post('/2fa/disable', [AdminAuthController::class, 'disable2fa']);
    Route::post('/impersonate', [AdminAuthController::class, 'impersonate']);
    Route::post('/stop-impersonate', [AdminAuthController::class, 'stopImpersonate']);
    Route::post('/switch-store', [AdminAuthController::class, 'switchStore']);
    Route::post('/password-reset', [AdminAuthController::class, 'resetPassword']);
    Route::get('/sessions', [AdminAuthController::class, 'activeSessions']);
    Route::post('/sessions/{id}/logout', [AdminAuthController::class, 'forceLogoutSession']);

    // Module 1: Dashboard
    Route::get('/dashboard', [AdminDashboardController::class, 'index'])->middleware('rbac:dashboard,view');

    // Module 2: Stores
    Route::get('/stores', [AdminStoreController::class, 'index'])->middleware('rbac:stores,view');
    Route::post('/stores', [AdminStoreController::class, 'store'])->middleware('rbac:stores,create');
    Route::get('/stores/{id}', [AdminStoreController::class, 'show'])->middleware('rbac:stores,view');
    Route::put('/stores/{id}', [AdminStoreController::class, 'update'])->middleware('rbac:stores,edit');
    Route::post('/stores/{id}/toggle-status', [AdminStoreController::class, 'toggleStatus'])->middleware('rbac:stores,edit');
    Route::post('/stores/{id}/regenerate-key', RetiredRouteController::class)->middleware('rbac:stores,edit');
    Route::post('/stores/{id}/reset', [AdminStoreController::class, 'resetStore'])->middleware('rbac:stores,delete');

    // Module 3: Devices / Counters
    Route::get('/devices', [AdminDeviceController::class, 'index'])->middleware('rbac:devices,view');
    Route::get('/devices/audit/rogue', [AdminDeviceController::class, 'auditRogueRegistrations'])->middleware('rbac:devices,view');
    Route::post('/devices/audit/purge/{id}', [AdminDeviceController::class, 'purgeRogueDevice'])->middleware('rbac:devices,edit');
    Route::post('/devices/{id}/status', [AdminDeviceController::class, 'updateStatus'])->middleware('rbac:devices,edit');
    Route::get('/counters', [CounterController::class, 'index'])->middleware('rbac:devices,view');
    Route::post('/counters', [AdminCounterController::class, 'store'])->middleware('rbac:devices,create');
    // One-time keys that open the web POS on a store without creating a counter.
    Route::get('/web-access', [\App\Http\Controllers\Api\AdminWebAccessController::class, 'index'])->middleware('rbac:devices,view');
    Route::post('/web-access/keys', [\App\Http\Controllers\Api\AdminWebAccessController::class, 'store'])->middleware('rbac:devices,create');
    Route::post('/web-access/keys/{id}/revoke', [\App\Http\Controllers\Api\AdminWebAccessController::class, 'revokeKey'])->middleware('rbac:devices,edit');
    Route::post('/web-access/sessions/{id}/revoke', [\App\Http\Controllers\Api\AdminWebAccessController::class, 'revokeSession'])->middleware('rbac:devices,edit');
    Route::put('/counters/{id}', [AdminCounterController::class, 'update'])->middleware('rbac:devices,edit');
    // ONL-001: the per-counter series rule is retired — the door answers, and the
    // frozen table keeps the historic rule for the migration survey.
    Route::delete('/counters/{id}', [AdminCounterController::class, 'destroy'])->middleware('rbac:devices,delete');
    Route::post('/counters/{id}/lock', [AdminCounterController::class, 'lock'])->middleware('rbac:devices,edit');
    Route::post('/counters/{id}/unlock', [AdminCounterController::class, 'unlock'])->middleware('rbac:devices,edit');
    // PRF-006: an owner sets the counter's unlock PIN; nothing ever reads it back.
    Route::post('/counters/{id}/unlock-pin/reset', [AdminCounterController::class, 'resetUnlockPin'])->middleware('rbac:devices,edit');
    // PRF-001: the permission document a counter works inside. Saving it is the
    // only thing that changes what a till may do.
    Route::get('/counters/{id}/profile', [AdminCounterController::class, 'profile'])->middleware('rbac:devices,view');
    Route::put('/counters/{id}/profile', [AdminCounterController::class, 'updateProfile'])->middleware('rbac:devices,edit');
    // PRF-002: a document an owner hands to more than one counter — from a stored
    // template or copied off another counter. Both are ordinary profile saves.
    Route::post('/counters/{id}/profile/template', [AdminCounterController::class, 'applyProfileTemplate'])->middleware('rbac:devices,edit');
    Route::post('/counters/{id}/profile/copy-from-counter', [AdminCounterController::class, 'copyProfileFromCounter'])->middleware('rbac:devices,edit');
    // PRF-008: what moved, who moved it and when, read back from the audit trail.
    Route::get('/counters/{id}/profile/history', [AdminCounterController::class, 'profileHistory'])->middleware('rbac:devices,view');
    // Q1 (b): offline documents the counter was not holding, accepted and filed
    // for the owner to review.
    Route::get('/counters/{id}/profile/exceptions', [AdminCounterController::class, 'profileExceptions'])->middleware('rbac:devices,view');
    Route::post('/counters/{id}/profile/exceptions/{exceptionId}/review', [AdminCounterController::class, 'reviewProfileException'])->middleware('rbac:devices,edit');
    // The same register across every counter in the store, newest first — an
    // owner with several tills reads one backlog instead of four screens.
    Route::get('/profile-exceptions', [AdminCounterController::class, 'storeProfileExceptions'])->middleware('rbac:devices,view');
    Route::get('/permission-profiles', [AdminPermissionProfileTemplateController::class, 'index'])->middleware('rbac:devices,view');
    Route::post('/permission-profiles', [AdminPermissionProfileTemplateController::class, 'store'])->middleware('rbac:devices,create');
    Route::get('/permission-profiles/{id}', [AdminPermissionProfileTemplateController::class, 'show'])->middleware('rbac:devices,view');
    Route::put('/permission-profiles/{id}', [AdminPermissionProfileTemplateController::class, 'update'])->middleware('rbac:devices,edit');
    Route::post('/permission-profiles/{id}/apply', [AdminPermissionProfileTemplateController::class, 'apply'])->middleware('rbac:devices,edit');
    Route::delete('/permission-profiles/{id}', [AdminPermissionProfileTemplateController::class, 'destroy'])->middleware('rbac:devices,delete');
    Route::post('/counters/{id}/activation-code', [AdminCounterController::class, 'activationCode'])->middleware('rbac:devices,edit');
    Route::get('/counters/{id}/activation-codes', [AdminCounterController::class, 'activationCodes'])->middleware('rbac:devices,view');
    Route::post('/counters/{id}/activation-codes/{code}/revoke', [AdminCounterController::class, 'revokeCode'])->middleware('rbac:devices,edit');
    Route::post('/counters/{id}/reissue', [AdminCounterController::class, 'reissue'])->middleware('rbac:devices,edit');
    Route::put('/counters/{id}/token-expiry', [AdminCounterController::class, 'updateTokenExpiry'])->middleware('rbac:devices,edit');
    Route::post('/counters/{id}/token-rotate', [AdminCounterController::class, 'rotateToken'])->middleware('rbac:devices,edit');
    Route::put('/settings/counter-token-expiry', [AdminCounterController::class, 'updateDefaultTokenExpiry'])->middleware('rbac:settings,edit');
    Route::get('/device-sessions', [DeviceSessionController::class, 'index'])->middleware('rbac:devices,view');
    Route::post('/device-sessions/{id}/rename', [DeviceSessionController::class, 'rename'])->middleware('rbac:devices,edit');
    Route::post('/device-sessions/{id}/lock', [DeviceSessionController::class, 'lock'])->middleware('rbac:devices,edit');
    Route::post('/device-sessions/{id}/unlock', [DeviceSessionController::class, 'unlock'])->middleware('rbac:devices,edit');
    Route::post('/device-sessions/{id}/revoke', [DeviceSessionController::class, 'revoke'])->middleware('rbac:devices,edit');
    Route::post('/device-sessions/{id}/force-logout', [DeviceSessionController::class, 'forceLogout'])->middleware('rbac:devices,edit');
    Route::get('/inventory/negative-stock', [SyncController::class, 'getNegativeStockReport'])->middleware('rbac:inventory,view');
    // CNT-013: the owner-side pairing approval is retired too — an owner hands out
    // a counter activation code, they do not approve a code typed on a till.
    Route::any('/counters/approve-pairing', RetiredRouteController::class);
    Route::post('/counters/{id}/status', [CounterController::class, 'updateStatus'])->middleware('rbac:devices,edit');
    Route::post('/counters/{id}/settings', [CounterController::class, 'updateSettings'])->middleware('rbac:devices,edit');

    // SYN-006 / SYN-007 / DEV-001: failed & uncertain saves, connection health, upgrade readiness
    Route::get('/writes', [AdminWritesController::class, 'index'])->middleware('rbac:devices,view');
    Route::get('/connection-health', [AdminWritesController::class, 'connectionHealth'])->middleware('rbac:devices,view');
    Route::get('/upgrade-status', [AdminWritesController::class, 'upgradeStatus'])->middleware('rbac:devices,view');

    // Module 4: Menu & Feature Control
    Route::get('/stores/{id}/features', [AdminFeatureController::class, 'show'])->middleware('rbac:features,view');
    Route::put('/stores/{id}/features', [AdminFeatureController::class, 'update'])->middleware('rbac:features,edit');

    // Module 5: Users & Roles
    Route::get('/users', [AdminUserController::class, 'index'])->middleware('rbac:users,view');
    Route::post('/users', [AdminUserController::class, 'store'])->middleware('rbac:users,create');
    Route::get('/users/login-diagnostics', [AdminUserController::class, 'loginDiagnostics'])->middleware('rbac:users,view');
    Route::get('/users/{id}', [AdminUserController::class, 'show'])->middleware('rbac:users,view');
    Route::put('/users/{id}', [AdminUserController::class, 'update'])->middleware('rbac:users,edit');
    Route::delete('/users/{id}', [AdminUserController::class, 'destroy'])->middleware('rbac:users,delete');
    Route::post('/users/{id}/toggle-biometric', [AdminUserController::class, 'toggleBiometric'])->middleware('rbac:users,edit');
    Route::post('/users/{id}/force-logout', [AdminUserController::class, 'forceLogout'])->middleware('rbac:users,edit');
    Route::post('/users/{id}/unlock', [AdminUserController::class, 'unlock'])->middleware('rbac:users,edit');
    Route::post('/users/{id}/lock', [AdminUserController::class, 'lock'])->middleware('rbac:users,edit');
    Route::post('/users/{id}/reset-pin', [AdminUserController::class, 'resetPin'])->middleware('rbac:users,edit');

    // Module 6: Master Data
    Route::get('/products', [AdminMasterController::class, 'products'])->middleware('rbac:masters,view');
    Route::post('/products', [AdminMasterController::class, 'storeProduct'])->middleware('rbac:masters,create');
    Route::put('/products/{id}', [AdminMasterController::class, 'updateProduct'])->middleware('rbac:masters,edit');
    Route::delete('/products/{id}', [AdminMasterController::class, 'deleteProduct'])->middleware('rbac:masters,delete');
    Route::post('/products/{id}/batches', [AdminMasterController::class, 'addBatch'])->middleware('rbac:masters,create');
    Route::post('/products/bulk-edit', [AdminMasterController::class, 'bulkEditProducts'])->middleware('rbac:masters,edit');

    // One-time audited "Copy products to another store" tool (P-STORE-SCOPE)
    Route::post('/catalog/copy', [AdminCatalogController::class, 'copy'])->middleware('rbac:masters,create');
    Route::get('/catalog/copy-runs', [AdminCatalogController::class, 'copyRuns'])->middleware('rbac:masters,view');
    Route::post('/catalog/copy-runs/{id}/revert', [AdminCatalogController::class, 'revertCopyRun'])->middleware('rbac:masters,edit');

    Route::get('/batches', [AdminMasterController::class, 'batches'])->middleware('rbac:masters,view');
    Route::put('/batches/{id}', [AdminMasterController::class, 'updateBatch'])->middleware('rbac:masters,edit');
    Route::get('/batches/{id}/opening-stock', [AdminMasterController::class, 'openingStock'])->middleware('rbac:masters,view');
    Route::put('/batches/{id}/opening-stock', [AdminMasterController::class, 'correctOpeningStock'])->middleware('rbac:masters,edit');
    Route::delete('/batches/{id}', [AdminMasterController::class, 'deleteBatch'])->middleware('rbac:masters,delete');

    Route::get('/lookups', [AdminMasterController::class, 'lookups'])->middleware('rbac:masters,view');
    Route::post('/lookups', [AdminMasterController::class, 'storeLookup'])->middleware('rbac:masters,create');
    Route::post('/lookups/reset-units', [AdminMasterController::class, 'resetUnits'])->middleware('rbac:masters,edit');
    Route::post('/lookups/reset-charge-heads', [AdminMasterController::class, 'resetChargeHeads'])->middleware('rbac:masters,edit');
    Route::put('/lookups/{id}', [AdminMasterController::class, 'updateLookup'])->middleware('rbac:masters,edit');
    Route::delete('/lookups/{id}', [AdminMasterController::class, 'deleteLookup'])->middleware('rbac:masters,delete');

    Route::get('/parties', [AdminMasterController::class, 'parties'])->middleware('rbac:masters,view');
    Route::post('/parties', [AdminMasterController::class, 'storeParty'])->middleware('rbac:masters,create');
    Route::put('/parties/{id}', [AdminMasterController::class, 'updateParty'])->middleware('rbac:masters,edit');
    Route::delete('/parties/{id}', [AdminMasterController::class, 'deleteParty'])->middleware('rbac:masters,delete');

    // SPR-001..005: the salespeople a bill names (GAP-01).
    Route::get('/salespeople', [AdminSalespersonController::class, 'index'])->middleware('rbac:masters,view');
    Route::post('/salespeople', [AdminSalespersonController::class, 'store'])->middleware('rbac:masters,create');
    Route::put('/salespeople/{id}', [AdminSalespersonController::class, 'update'])->middleware('rbac:masters,edit');
    Route::delete('/salespeople/{id}', [AdminSalespersonController::class, 'destroy'])->middleware('rbac:masters,delete');

    Route::get('/parties/{id}/portal-status', [AdminPortalController::class, 'status'])->middleware('rbac:masters,view')->whereNumber('id');
    Route::post('/parties/{id}/portal-link', [AdminPortalController::class, 'issue'])->middleware('rbac:masters,edit')->whereNumber('id');
    Route::delete('/parties/{id}/portal-link', [AdminPortalController::class, 'revoke'])->middleware('rbac:masters,edit')->whereNumber('id');

    Route::post('/masters/merge', [AdminMasterController::class, 'mergeDuplicates'])->middleware('rbac:masters,edit');
    Route::post('/masters/import', [AdminMasterController::class, 'import'])->middleware('rbac:masters,create');

    // Module 7: Transactions
    Route::get('/invoices', [AdminTransactionController::class, 'invoices'])->middleware('rbac:transactions,view');
    Route::get('/invoices/{id}', [AdminTransactionController::class, 'showInvoice'])->middleware('rbac:transactions,view');
    Route::post('/invoices/{id}/cancel', [AdminTransactionController::class, 'cancelInvoice'])->middleware('rbac:transactions,edit');
    Route::put('/invoices/{id}', [AdminTransactionController::class, 'updateInvoice'])->middleware('rbac:transactions,edit');
    Route::get('/invoices/{id}/edit-approvals', [InvoiceApprovalController::class, 'index'])->middleware('rbac:transactions,view');
    Route::post('/invoices/{id}/edit-approvals', [InvoiceApprovalController::class, 'issue'])->middleware('rbac:transactions,edit');
    Route::post('/invoices/{id}/edit-approvals/{approvalId}/revoke', [InvoiceApprovalController::class, 'revoke'])->middleware('rbac:transactions,edit');
    Route::post('/approvals/one-time-pins', [ApprovalGrantController::class, 'issueOneTimePin'])->middleware('rbac:transactions,edit');

    Route::get('/returns', [AdminTransactionController::class, 'returns'])->middleware('rbac:transactions,view');
    Route::get('/quotations', [AdminTransactionController::class, 'quotations'])->middleware('rbac:transactions,view');
    Route::post('/quotations', [AdminTransactionController::class, 'storeQuotation'])->middleware('rbac:transactions,create');
    Route::put('/quotations/{id}', [AdminTransactionController::class, 'updateQuotation'])->middleware('rbac:transactions,edit');
    Route::delete('/quotations/{id}', [AdminTransactionController::class, 'destroyQuotation'])->middleware('rbac:transactions,edit');
    Route::post('/quotations/{id}/convert', [AdminTransactionController::class, 'convertQuotation'])->middleware('rbac:transactions,edit');

    Route::get('/purchases', [AdminTransactionController::class, 'purchases'])->middleware('rbac:transactions,view');
    Route::get('/purchase-charges', [AdminPurchaseChargeController::class, 'index'])->middleware('rbac:transactions,view');
    Route::get('/purchases/{id}', [AdminTransactionController::class, 'showPurchase'])->middleware('rbac:transactions,view');
    Route::get('/purchase-returns', [AdminTransactionController::class, 'purchaseReturns'])->middleware('rbac:transactions,view');
    Route::get('/purchase-orders', [AdminTransactionController::class, 'purchaseOrders'])->middleware('rbac:transactions,view');
    Route::post('/purchase-orders', [AdminTransactionController::class, 'storePurchaseOrder'])->middleware('rbac:transactions,create');
    Route::put('/purchase-orders/{id}', [AdminTransactionController::class, 'updatePurchaseOrder'])->middleware('rbac:transactions,edit');
    Route::delete('/purchase-orders/{id}', [AdminTransactionController::class, 'destroyPurchaseOrder'])->middleware('rbac:transactions,edit');
    Route::post('/purchase-orders/{id}/receive', [AdminTransactionController::class, 'receivePurchaseOrder'])->middleware('rbac:transactions,edit');

    Route::get('/held-bills', [AdminTransactionController::class, 'heldBills'])->middleware('rbac:transactions,view');
    Route::get('/held-bills/{id}', [AdminTransactionController::class, 'showHeldBill'])->middleware('rbac:transactions,view');

    Route::get('/shifts', [AdminTransactionController::class, 'shifts'])->middleware('rbac:transactions,view');

    // Day close & cash reconciliation
    Route::get('/day-close', [AdminDayCloseController::class, 'show'])->middleware('rbac:transactions,view');
    Route::get('/day-close/history', [AdminDayCloseController::class, 'history'])->middleware('rbac:transactions,view');
    Route::post('/day-close/close', [AdminDayCloseController::class, 'close'])->middleware('rbac:transactions,edit');
    Route::post('/day-close/reconcile', [AdminDayCloseController::class, 'reconcile'])->middleware('rbac:transactions,edit');
    Route::post('/day-close/reopen', [AdminDayCloseController::class, 'reopen'])->middleware('rbac:transactions,edit');

    Route::get('/stock/adjustments', [AdminTransactionController::class, 'stockAdjustments'])->middleware('rbac:transactions,view');
    Route::get('/stock/transfers', [AdminTransactionController::class, 'stockTransfers'])->middleware('rbac:transactions,view');
    Route::get('/expenses', [AdminTransactionController::class, 'expenses'])->middleware('rbac:transactions,view');
    Route::post('/expenses', [AdminTransactionController::class, 'storeExpense'])->middleware('rbac:transactions,create');
    Route::put('/expenses/{id}', [AdminTransactionController::class, 'updateExpense'])->middleware('rbac:transactions,edit');
    Route::delete('/expenses/{id}', [AdminTransactionController::class, 'destroyExpense'])->middleware('rbac:transactions,edit');
    Route::get('/customer-payments', [AdminTransactionController::class, 'customerPayments'])->middleware('rbac:transactions,view');
    Route::post('/payments/customer', [AdminTransactionController::class, 'storeCustomerPayment'])->middleware(['rbac:transactions,create']);
    Route::get('/supplier-payments', [AdminTransactionController::class, 'supplierPayments'])->middleware('rbac:transactions,view');
    Route::post('/supplier-payments', [AdminTransactionController::class, 'storeSupplierPayment'])->middleware('rbac:transactions,create');
    // PAY-05: what a receipt may be tied to, before the operator records it.
    Route::get('/outstanding-documents', [AdminTransactionController::class, 'outstandingDocuments'])->middleware('rbac:transactions,view');

    Route::get('/customers/{id}/ledger', [AdminTransactionController::class, 'customerLedger'])->middleware('rbac:transactions,view');
    Route::get('/suppliers/{id}/ledger', [AdminTransactionController::class, 'supplierLedger'])->middleware('rbac:transactions,view');

    // Module 7b: Gift cards & store credit
    Route::get('/gift-cards', [AdminGiftCardController::class, 'index'])->middleware('rbac:transactions,view');
    Route::post('/gift-cards', [AdminGiftCardController::class, 'store'])->middleware('rbac:transactions,create');
    Route::post('/gift-cards/lookup', [AdminGiftCardController::class, 'lookup'])->middleware('rbac:transactions,view');
    Route::get('/gift-cards/{id}', [AdminGiftCardController::class, 'show'])->middleware('rbac:transactions,view');
    Route::post('/gift-cards/{id}/status', [AdminGiftCardController::class, 'updateStatus'])->middleware('rbac:transactions,edit');
    Route::post('/gift-cards/{id}/adjust', [AdminGiftCardController::class, 'adjust'])->middleware('rbac:transactions,edit');

    // Module 7c: Settlement import & reconciliation
    Route::get('/settlements', [AdminSettlementController::class, 'index'])->middleware('rbac:transactions,view');
    Route::post('/settlements/preview', [AdminSettlementController::class, 'preview'])->middleware('rbac:transactions,create');
    Route::post('/settlements', [AdminSettlementController::class, 'store'])->middleware('rbac:transactions,create');
    Route::get('/settlements/{id}', [AdminSettlementController::class, 'show'])->middleware('rbac:transactions,view');
    Route::post('/settlements/{id}/rematch', [AdminSettlementController::class, 'rematch'])->middleware('rbac:transactions,edit');
    Route::post('/settlements/lines/{id}/resolve', [AdminSettlementController::class, 'resolveLine'])->middleware('rbac:transactions,edit');

    // Provider-agnostic payment intents (UPI)
    Route::get('/payments/upi-intent', [PaymentIntentController::class, 'upiIntent'])->middleware('rbac:transactions,view');

    // Module 7d: Statutory compliance (provider-agnostic e-invoice / e-way bill registry)
    Route::get('/compliance', [AdminComplianceController::class, 'index'])->middleware('rbac:compliance,view');
    Route::get('/compliance/summary', [AdminComplianceController::class, 'summary'])->middleware('rbac:compliance,view');
    Route::get('/compliance/settings', [AdminComplianceController::class, 'settings'])->middleware('rbac:compliance,view');
    Route::post('/compliance/settings', [AdminComplianceController::class, 'updateSettings'])->middleware('rbac:compliance,edit');
    Route::get('/compliance/export-pending', [AdminComplianceController::class, 'exportPending'])->middleware('rbac:compliance,export');
    Route::get('/compliance/backfill/preview', [AdminComplianceController::class, 'backfillPreview'])->middleware('rbac:compliance,view');
    Route::post('/compliance/import', [AdminComplianceController::class, 'import'])->middleware('rbac:compliance,edit');
    Route::get('/compliance/{id}', [AdminComplianceController::class, 'show'])->middleware('rbac:compliance,view')->whereNumber('id');
    Route::post('/compliance/{id}/irn', [AdminComplianceController::class, 'recordIrn'])->middleware('rbac:compliance,edit')->whereNumber('id');
    Route::post('/compliance/{id}/irn/cancel', [AdminComplianceController::class, 'cancelIrn'])->middleware('rbac:compliance,edit')->whereNumber('id');
    Route::post('/compliance/{id}/eway-bill', [AdminComplianceController::class, 'recordEwb'])->middleware('rbac:compliance,edit')->whereNumber('id');
    Route::put('/compliance/{id}/eway-bill', [AdminComplianceController::class, 'updateEwb'])->middleware('rbac:compliance,edit')->whereNumber('id');
    Route::post('/compliance/{id}/eway-bill/cancel', [AdminComplianceController::class, 'cancelEwb'])->middleware('rbac:compliance,edit')->whereNumber('id');

    // Module 7e: Price lists & customer-specific pricing
    Route::get('/price-lists', [AdminPriceListController::class, 'index'])->middleware('rbac:pricing,view');
    Route::post('/price-lists', [AdminPriceListController::class, 'store'])->middleware('rbac:pricing,edit');
    Route::get('/price-lists/customers', [AdminPriceListController::class, 'customers'])->middleware('rbac:pricing,view');
    Route::get('/price-lists/products', [AdminPriceListController::class, 'products'])->middleware('rbac:pricing,view');
    Route::get('/price-lists/{id}', [AdminPriceListController::class, 'show'])->middleware('rbac:pricing,view')->whereNumber('id');
    Route::put('/price-lists/{id}', [AdminPriceListController::class, 'update'])->middleware('rbac:pricing,edit')->whereNumber('id');
    Route::delete('/price-lists/{id}', [AdminPriceListController::class, 'destroy'])->middleware('rbac:pricing,edit')->whereNumber('id');
    Route::put('/price-lists/{id}/items', [AdminPriceListController::class, 'saveItems'])->middleware('rbac:pricing,edit')->whereNumber('id');
    Route::post('/price-lists/{id}/assign', [AdminPriceListController::class, 'assign'])->middleware('rbac:pricing,edit')->whereNumber('id');

    // Module 7f: Sales orders & delivery challans
    Route::get('/sales-orders', [AdminSalesOrderController::class, 'index'])->middleware('rbac:sales_orders,view');
    Route::post('/sales-orders', [AdminSalesOrderController::class, 'store'])->middleware('rbac:sales_orders,edit');
    Route::get('/sales-orders/{id}', [AdminSalesOrderController::class, 'show'])->middleware('rbac:sales_orders,view')->whereNumber('id');
    Route::put('/sales-orders/{id}', [AdminSalesOrderController::class, 'update'])->middleware('rbac:sales_orders,edit')->whereNumber('id');
    Route::delete('/sales-orders/{id}', [AdminSalesOrderController::class, 'destroy'])->middleware('rbac:sales_orders,edit')->whereNumber('id');
    Route::post('/sales-orders/{id}/status', [AdminSalesOrderController::class, 'updateStatus'])->middleware('rbac:sales_orders,edit')->whereNumber('id');
    Route::post('/sales-orders/{id}/challans', [AdminSalesOrderController::class, 'storeChallan'])->middleware('rbac:sales_orders,edit')->whereNumber('id');
    Route::get('/delivery-challans', [AdminSalesOrderController::class, 'challans'])->middleware('rbac:sales_orders,view');
    Route::get('/delivery-challans/{id}', [AdminSalesOrderController::class, 'showChallan'])->middleware('rbac:sales_orders,view')->whereNumber('id');
    Route::post('/delivery-challans/{id}/status', [AdminSalesOrderController::class, 'updateChallanStatus'])->middleware('rbac:sales_orders,edit')->whereNumber('id');

    // Module 7g: Loyalty points & coupons
    Route::get('/loyalty/program', [AdminLoyaltyController::class, 'program'])->middleware('rbac:loyalty,view');
    Route::put('/loyalty/program', [AdminLoyaltyController::class, 'updateProgram'])->middleware('rbac:loyalty,edit');
    Route::get('/loyalty/coupons', [AdminLoyaltyController::class, 'coupons'])->middleware('rbac:loyalty,view');
    Route::post('/loyalty/coupons', [AdminLoyaltyController::class, 'storeCoupon'])->middleware('rbac:loyalty,edit');
    Route::put('/loyalty/coupons/{id}', [AdminLoyaltyController::class, 'updateCoupon'])->middleware('rbac:loyalty,edit')->whereNumber('id');
    Route::delete('/loyalty/coupons/{id}', [AdminLoyaltyController::class, 'destroyCoupon'])->middleware('rbac:loyalty,edit')->whereNumber('id');
    Route::get('/loyalty/ledger', [AdminLoyaltyController::class, 'ledger'])->middleware('rbac:loyalty,view');
    Route::post('/loyalty/points/adjust', [AdminLoyaltyController::class, 'adjustPoints'])->middleware('rbac:loyalty,edit');

    // Module 7h: Accounting Exports (Tally XML / Busy XML / CSV)
    Route::get('/accounting/exports', [AdminAccountingExportController::class, 'catalog'])->middleware('rbac:reports,view');
    Route::get('/accounting/export-parties', [AdminAccountingExportController::class, 'parties'])->middleware('rbac:reports,view');
    Route::get('/accounting/exports/{type}/{format}', [AdminAccountingExportController::class, 'download'])->middleware('rbac:reports,export');

    // Module 8: Inventory
    Route::get('/inventory/batches', [AdminInventoryController::class, 'batchInventory'])->middleware('rbac:inventory,view');
    Route::get('/inventory/ledger', [AdminInventoryController::class, 'stockLedger'])->middleware('rbac:inventory,view');
    Route::get('/inventory/near-expiry', [AdminInventoryController::class, 'nearExpiry'])->middleware('rbac:inventory,view');
    Route::post('/inventory/transfers/dispatch', [AdminInventoryController::class, 'dispatchTransfer'])->middleware('rbac:inventory,create');
    Route::post('/inventory/transfers/{id}/receive', [AdminInventoryController::class, 'receiveTransfer'])->middleware('rbac:inventory,edit');
    Route::post('/inventory/reconcile', [AdminInventoryController::class, 'reconcileStock'])->middleware('rbac:inventory,edit');

    // Stock adjustment policy + multi-line documents (items 27 & 28)
    Route::get('/stock-adjustments/policy', [AdminInventoryController::class, 'getAdjustmentPolicy'])->middleware('rbac:inventory,view');
    Route::put('/stock-adjustments/policy', [AdminInventoryController::class, 'updateAdjustmentPolicy'])->middleware('rbac:inventory,edit');
    Route::get('/stock-adjustments', [AdminInventoryController::class, 'listAdjustments'])->middleware('rbac:inventory,view');
    Route::get('/stock-adjustments/{id}', [AdminInventoryController::class, 'showAdjustment'])->middleware('rbac:inventory,view');
    Route::post('/stock-adjustments/{id}/approve', [AdminInventoryController::class, 'approveAdjustment'])->middleware('rbac:inventory,edit');
    Route::post('/stock-adjustments/{id}/reject', [AdminInventoryController::class, 'rejectAdjustment'])->middleware('rbac:inventory,edit');

    // Module 9: Reports (Accessible to Accountant & Managers)
    Route::get('/reports/sales', [AdminReportController::class, 'salesSummary'])->middleware('rbac:reports,view');
    Route::get('/reports/consolidated-sales', [AdminReportController::class, 'consolidatedSales'])->middleware('rbac:reports,view');
    Route::get('/reports/gstr1', [AdminReportController::class, 'gstr1'])->middleware('rbac:reports,view');
    Route::get('/reports/gstr3b', [AdminGstWorkingPaperController::class, 'gstr3b'])->middleware('rbac:reports,view');
    Route::get('/reports/gstr3b/export', [AdminGstWorkingPaperController::class, 'gstr3bExport'])->middleware('rbac:reports,export');
    Route::get('/reports/gstr9', [AdminGstWorkingPaperController::class, 'gstr9'])->middleware('rbac:reports,view');
    Route::get('/reports/gstr9/export', [AdminGstWorkingPaperController::class, 'gstr9Export'])->middleware('rbac:reports,export');
    Route::get('/reports/gstr2b/imports', [AdminGstWorkingPaperController::class, 'gstr2bImports'])->middleware('rbac:reports,view');
    Route::post('/reports/gstr2b/import', [AdminGstWorkingPaperController::class, 'importGstr2b'])->middleware('rbac:reports,edit');
    Route::get('/reports/gstr2b/imports/{id}', [AdminGstWorkingPaperController::class, 'gstr2bReport'])->middleware('rbac:reports,view')->whereNumber('id');
    Route::get('/reports/gstr2b/imports/{id}/export', [AdminGstWorkingPaperController::class, 'gstr2bExport'])->middleware('rbac:reports,export')->whereNumber('id');
    Route::delete('/reports/gstr2b/imports/{id}', [AdminGstWorkingPaperController::class, 'destroyGstr2bImport'])->middleware('rbac:reports,edit')->whereNumber('id');
    Route::get('/reports/customer-aging', [AdminReportController::class, 'customerAging'])->middleware('rbac:reports,view');
    Route::get('/reports/pharmacy', [AdminReportController::class, 'pharmacyReport'])->middleware('rbac:reports,view');
    Route::get('/reports/salesperson', [AdminReportController::class, 'salesperson'])->middleware('rbac:reports,view');
    Route::get('/reports/scheduled', [AdminReportController::class, 'scheduledReports'])->middleware('rbac:reports,view');
    Route::post('/reports/scheduled', [AdminReportController::class, 'storeScheduledReport'])->middleware('rbac:reports,edit');
    Route::put('/reports/scheduled/{id}', [AdminReportController::class, 'updateScheduledReport'])->middleware('rbac:reports,edit');
    Route::delete('/reports/scheduled/{id}', [AdminReportController::class, 'destroyScheduledReport'])->middleware('rbac:reports,edit');
    Route::post('/reports/scheduled/{id}/run-now', [AdminReportController::class, 'runScheduledReport'])->middleware('rbac:reports,edit');
    Route::get('/reports/daily-collection', [ReportController::class, 'dailyCollection'])->middleware('rbac:reports,view');
    Route::get('/reports/top-selling', [ReportController::class, 'topSelling'])->middleware('rbac:reports,view');
    Route::get('/reports/cash-book', [ReportController::class, 'cashBook'])->middleware('rbac:reports,view');
    Route::get('/reports/daily-summary', [ReportController::class, 'dailySummary'])->middleware('rbac:reports,view');
    Route::get('/reports/profit', [ReportController::class, 'profit'])->middleware('rbac:reports,view');
    Route::get('/reports/stock-ledger', [ReportController::class, 'stockLedger'])->middleware('rbac:reports,view');
    Route::get('/reports/tax-reconciliation', [ReportController::class, 'taxReconciliation'])->middleware('rbac:reports,view');
    Route::get('/reports/expense-register', [ReportController::class, 'expenseRegister'])->middleware('rbac:reports,view');

    // Module 11: Settings
    Route::get('/settings', [AdminSettingController::class, 'index'])->middleware('rbac:settings,view');
    Route::post('/settings', [AdminSettingController::class, 'update'])->middleware('rbac:settings,edit');
    Route::post('/settings/rotate-secret', [AdminSettingController::class, 'rotateSecret'])->middleware('rbac:settings,edit');
    Route::get('/settings/financial-years', [AdminSettingController::class, 'financialYears'])->middleware('rbac:settings,view');
    Route::post('/settings/financial-years/{id}/toggle-lock', [AdminSettingController::class, 'toggleFinancialYearLock'])->middleware('rbac:settings,edit');
    Route::get('/settings/gst-periods', [AdminSettingController::class, 'gstPeriods'])->middleware('rbac:settings,view');
    Route::post('/settings/gst-periods/toggle-lock', [AdminSettingController::class, 'toggleGstPeriodLock'])->middleware('rbac:settings,edit');
    Route::get('/settings/backups', [AdminBackupController::class, 'index'])->middleware('rbac:settings,view');
    Route::post('/settings/backups', [AdminBackupController::class, 'store'])->middleware('rbac:settings,edit');
    Route::get('/settings/backups/{id}/download', [AdminBackupController::class, 'download'])->middleware('rbac:settings,view');
    Route::post('/settings/backups/{id}/restore', [AdminBackupController::class, 'restore'])->middleware('rbac:settings,edit');
    Route::delete('/settings/backups/{id}', [AdminBackupController::class, 'destroy'])->middleware('rbac:settings,edit');
    Route::get('/webhooks', [AdminWebhookController::class, 'index'])->middleware('rbac:settings,view');
    Route::post('/webhooks/test', [AdminWebhookController::class, 'test'])->middleware('rbac:settings,edit');
    Route::post('/webhooks/{id}/retry', [AdminWebhookController::class, 'retry'])->middleware('rbac:settings,edit');
    Route::get('/settings/whatsapp/sessions', [WhatsAppController::class, 'sessions'])->middleware('rbac:settings,view');
    Route::post('/settings/whatsapp/test', [WhatsAppController::class, 'testConnection'])->middleware('rbac:settings,view');
    Route::get('/settings/min-app-version', [DesktopUpdateController::class, 'getMinVersion'])->middleware('rbac:settings,view');
    Route::post('/settings/min-app-version', [DesktopUpdateController::class, 'setMinVersion'])->middleware('rbac:settings,edit');

    // Credit Period Control (ACC, SET, NTF)
    Route::get('/credit-control/settings', [AdminCreditControlController::class, 'getSettings'])->middleware('rbac:settings,view');
    Route::put('/credit-control/settings', [AdminCreditControlController::class, 'updateSettings'])->middleware('rbac:settings,edit');
    Route::post('/credit-control/settings/preview', [AdminCreditControlController::class, 'previewSettings'])->middleware('rbac:settings,view');
    Route::get('/credit-control/org-settings', [AdminCreditControlController::class, 'getOrgSettings'])->middleware('rbac:settings,view');
    Route::put('/credit-control/org-settings', [AdminCreditControlController::class, 'updateOrgSettings'])->middleware('rbac:settings,edit');
    Route::get('/credit-control/dashboard', [AdminCreditControlController::class, 'dashboard'])->middleware('rbac:reports,view');
    Route::get('/credit-control/customers/{id}', [AdminCreditControlController::class, 'customerProfile'])->middleware('rbac:masters,view');
    Route::put('/credit-control/customers/{id}/credit-profile', [AdminCreditControlController::class, 'updateCustomerProfile'])->middleware('rbac:masters,edit');
    Route::post('/credit-control/customers/{id}/hold', [AdminCreditControlController::class, 'holdCustomer'])->middleware('rbac:masters,edit');
    Route::post('/credit-control/customers/{id}/unhold', [AdminCreditControlController::class, 'unholdCustomer'])->middleware('rbac:masters,edit');
    Route::post('/credit-control/overrides/{id}/revoke', [AdminCreditControlController::class, 'revokeOverride'])->middleware('rbac:transactions,edit');
    Route::get('/credit-control/reports/{type}', [AdminCreditControlController::class, 'reports'])->middleware('rbac:reports,view');
    Route::post('/credit-control/sweep', [AdminCreditControlController::class, 'runSweep'])->middleware('rbac:settings,edit');
    Route::post('/notifications/{id}/acknowledge', [CreditControlController::class, 'acknowledgeNotification']);

    // Module 12: Audit Log (Read-only)
    Route::get('/audit-logs', [AdminAuditController::class, 'index'])->middleware('rbac:audit,view');

    // Module 13: Notifications
    Route::get('/notifications', [AdminNotificationController::class, 'index'])->middleware('rbac:notifications,view');
    Route::post('/notifications/{id}/read', [AdminNotificationController::class, 'markAsRead'])->middleware('rbac:notifications,view');
    Route::post('/notifications/mark-all-read', [AdminNotificationController::class, 'markAllAsRead'])->middleware('rbac:notifications,view');
    Route::post('/notifications/check-alerts', [AdminNotificationController::class, 'checkAlerts'])->middleware('rbac:notifications,view');

    // Module 14: Print & Vector PDF Parity
    Route::post('/print/render-pdf', [PrintController::class, 'renderPdf']);
    Route::get('/print/templates', [PrintController::class, 'syncTemplates']);
    Route::post('/print/history', [PrintController::class, 'recordHistory']);

    // Module 15: Universal Data Exchange
    Route::post('/data-exchange/preview', [DataExchangeController::class, 'preview'])->middleware('rbac:masters,create');
    Route::post('/data-exchange/commit', [DataExchangeController::class, 'commit'])->middleware(['rbac:masters,create']);
    Route::get('/data-exchange/templates/{type}', [DataExchangeController::class, 'template'])->middleware('rbac:masters,view');
    Route::get('/data-exchange/export/{type}', [DataExchangeController::class, 'export'])->middleware('rbac:masters,view');
    Route::get('/data-exchange/history', [DataExchangeController::class, 'history'])->middleware('rbac:audit,view');

    // Module 17: Inter-Store Trading (IST, CR 2026-12-12)
    Route::get('/trading/links', [AdminTradingController::class, 'index'])->middleware('rbac:trading,view');
    Route::post('/trading/links', [AdminTradingController::class, 'store'])->middleware('rbac:trading,create');
    Route::get('/trading/links/{id}', [AdminTradingController::class, 'show'])->middleware('rbac:trading,view');
    Route::put('/trading/links/{id}', [AdminTradingController::class, 'update'])->middleware('rbac:trading,edit');
    Route::delete('/trading/links/{id}', [AdminTradingController::class, 'destroy'])->middleware('rbac:trading,delete');

    Route::get('/trading/mappings', [AdminTradingMappingController::class, 'index'])->middleware('rbac:trading,view');
    Route::post('/trading/mappings', [AdminTradingMappingController::class, 'store'])->middleware('rbac:trading,edit');
    Route::post('/trading/mappings/import', [AdminTradingMappingController::class, 'import'])->middleware('rbac:trading,edit');
    Route::get('/trading/mappings/unmapped', [AdminTradingMappingController::class, 'unmapped'])->middleware('rbac:trading,view');
    Route::put('/trading/mappings/{id}', [AdminTradingMappingController::class, 'update'])->middleware('rbac:trading,edit');
    Route::delete('/trading/mappings/{id}', [AdminTradingMappingController::class, 'destroy'])->middleware('rbac:trading,delete');

    Route::get('/trading/documents', [AdminTradingDocumentController::class, 'index'])->middleware('rbac:trading,view');
    Route::get('/trading/reconciliation', [AdminTradingDocumentController::class, 'reconciliation'])->middleware('rbac:trading,view');
    Route::get('/reports/inter-store', [AdminTradingDocumentController::class, 'report'])->middleware('rbac:trading,export');
    Route::get('/trading/documents/{id}', [AdminTradingDocumentController::class, 'show'])->middleware('rbac:trading,view');
    Route::get('/trading/invoices/{id}/targets', [AdminTradingDocumentController::class, 'invoiceTargets'])->middleware('rbac:trading,view');
    Route::get('/trading/invoices/{id}/preview', [AdminTradingDocumentController::class, 'invoicePreview'])->middleware('rbac:trading,view');
    Route::get('/trading/invoices/{id}/buyer-products', [AdminTradingDocumentController::class, 'buyerProducts'])->middleware('rbac:trading,view');
    Route::post('/trading/invoices/{id}/send', [AdminTradingDocumentController::class, 'sendInvoice'])->middleware(['rbac:trading,create', 'idempotency']);
    Route::post('/trading/documents/{id}/resend', [AdminTradingDocumentController::class, 'resend'])->middleware('rbac:trading,edit');
    Route::post('/trading/documents/{id}/cancel', [AdminTradingDocumentController::class, 'cancel'])->middleware('rbac:trading,delete');
    Route::post('/trading/documents/{id}/decide', [AdminTradingDocumentController::class, 'decide'])->middleware('rbac:trading,post');
    Route::post('/trading/documents/{id}/reassign', [AdminTradingDocumentController::class, 'reassign'])->middleware('rbac:trading,edit');
    Route::post('/trading/documents/{id}/post', [AdminTradingDocumentController::class, 'post'])->middleware(['rbac:trading,post', 'idempotency']);

    // Module 16: Data Migration Engine
    // MIG-01: a bundle is uploaded and referenced, never named by server path, so no
    // caller can point the reader at a file already sitting on this machine.
    Route::post('/migrations/bundle', [MigrationController::class, 'upload']);
    Route::post('/migrations/stock-sheet', [MigrationController::class, 'stockSheet']);
    Route::get('/migrations', [MigrationController::class, 'index']);
    Route::post('/migrations/precheck', [MigrationController::class, 'precheck']);
    Route::post('/migrations/start', [MigrationController::class, 'start']);
    Route::post('/migrations/record/preview', [MigrationController::class, 'recordPreview']);
    Route::post('/migrations/record/start', [MigrationController::class, 'recordStart'])->middleware('throttle:12,1,migration-record');
    Route::get('/migrations/{uuid}', [MigrationController::class, 'show']);
    Route::post('/migrations/{uuid}/reconcile', [MigrationController::class, 'reconcile']);
    Route::post('/migrations/{uuid}/rollback', [MigrationController::class, 'rollback']);
    Route::post('/migrations/{uuid}/cutover', [MigrationController::class, 'cutover']);
});
