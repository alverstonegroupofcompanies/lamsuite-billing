# Impact Analysis — Inter-Store Trading (CR 2026-12-12)

## Touched existing code
- `PurchaseController::store` — body extracted to `App\Services\Purchase\PurchaseBillService::file()`; validation/resolution unchanged in behaviour; new optional `inter_store_document_id` + `mismatch_reason` fields. All existing purchase tests must stay green.
- `CounterProfile` — new module id `inter_store`, new object control `inter_store` (`send`, `map`, `accept` booleans, default true). Existing profiles normalize complete (defaults), so no stored document changes meaning.
- `CounterActionRegistry` — new actions/routes; fail-closed completeness tests cover them.
- `PermissionMap` + admin `permissionModules.ts` + POS `accessControl.ts` — new `trading` admin module, `inter_store` POS menu.
- `Store::DEFAULT_MENUS` — `inter_store` appended (existing stores' saved menu lists unaffected; the inbox is reachable when the owner enables it).
- `AdminTransactionController::storeSalesReturn` / `storePurchaseReturn` — after-commit hook creates return requests for linked originals (no change to return maths).
- Payment store methods — after-commit "please confirm" notification for linked documents only.
- `InvoiceCancellationService` — after-commit hook cancels/returns linked documents.

## Not touched
- `TaxEngine`, `NumberAllocator`, `PurchasePostingService`, `PurchaseChargeService`, `InterStoreTransferService`, `StoreCatalogCopyService` — reused as-is.
- The in-progress purchase-typing frontend work (uncommitted `PurchaseGridRow`/`PurchaseEntryForm` changes) — the prefill prop is additive.

## Risks
- Purchase extraction regression → mitigated by running the full backend purchase suite before/after.
- Profile vocabulary drift (admin editor vs registry) → single constants source; completeness tests.
- Double posting → unique `target_purchase_id` + idempotency middleware + replay answer.
- Cross-store leakage → every query filtered by the caller's store via link legs; isolation tests.