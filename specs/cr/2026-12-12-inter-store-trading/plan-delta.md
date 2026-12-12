# Plan Delta — Inter-Store Trading (CR 2026-12-12)

## Reuse map (no duplicated logic)

| Concern | Existing piece | New work |
|---|---|---|
| Tax to the paisa | `TaxEngine::calculateDocumentTaxes`, `PlaceOfSupply` | none — invoked with buyer state + seller GSTIN |
| Purchase posting | `PurchaseController::store` transaction | extract body to `PurchaseBillService::file()`; add `inter_store_document_id` hook inside the same transaction |
| Numbering | `NumberAllocator` (`purchase_bill`) | none |
| Mappings | `transfer_product_mappings`, `InterStoreTransferService::rememberMapping` semantics | `InterStoreMappingService` (saved → barcode → HSN+name), same manual-wins rule |
| Parties | `Party` model | auto-create/refresh on link save |
| Idempotency | `idempotency` middleware + `writeResolver` | unique source/target columns |
| Permissions | `CounterActionRegistry` / `CounterProfilePolicy` / `CounterProfile` | `inter_store` module + `inter_store.{send,map,accept}` object control; admin `trading` rbac module |
| Restricted drugs | existing purchase-path rules | none |
| Audit/notify | `AuditLog::log`, `Notification`, `StoreNotice` | per-transition rows; dual-store notice like `StockTransfer` |
| POS prefill | `PurchaseEntryForm initialPoData` | additive `initialInterStoreData` prop |
| POS product create | `ProductQuickAddModal` | prefill from seller line |
| Inbox precedent | `InterStoreTransferPage` incoming tab | new `InterStoreInboxPage` |

## Waves

- **W1** Spec CR; migrations + models; `StoreTradingLinkService`; profile/registry/PermissionMap additions; admin links & settings API + page.
- **W2** `InterStoreDocumentService::send` + seller POS action + notifications; send-once; cancel propagation.
- **W3** Buyer inbox + review/mapping UI; `InterStoreMappingService`; admin mapping manager + import.
- **W4** Decide (accept/partial/reject); `PurchaseBillService` extraction; purchase-payload endpoint; POS prefill + totals banner + mismatch reason; posting hook + idempotency; permissions enforced end-to-end.
- **W5** Return requests both directions; payment "please confirm"; reconciliation + monitoring + report + owner actions (resend/cancel/reassign).
- **W6** MCP tools + permissions; keyboard map publish; full test pass; docs/CHANGELOG.

## Key decisions

1. Posting stays on the one purchase path: the POS posts `purchase.create` with `inter_store_document_id`; the admin `post` endpoint calls the same `PurchaseBillService::file()` with the same payload. No second posting implementation.
2. Mappings are the existing pair-scoped transfer mappings — one table, one manager, shared by transfers and trading.
3. Document snapshots freeze the seller's lines at send time; later seller edits do not silently rewrite a received document (a cancel+resend is explicit).
4. Return requests are documents, not silent reversals: the receiving side posts its own normal return; stock/ledgers move only there.
5. New till module id `inter_store`; new admin rbac module `trading` (view/create/edit/delete/post/export).