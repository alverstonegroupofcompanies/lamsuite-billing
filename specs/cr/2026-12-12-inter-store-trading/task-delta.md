# Task Delta — Inter-Store Trading (CR 2026-12-12)

| Task | Wave | Requirement | Verification |
|---|---|---|---|
| T1 CR spec/plan/task deltas + module spec + traceability | W1 | IST-001..017 | review |
| T2 Migrations: store_trading_links, inter_store_documents, inter_store_document_lines | W1 | IST-001/006/013 | `InterStoreTradingSchemaTest` |
| T3 Models + `StoreTradingLinkService` (link/unlink/settings/party refresh) | W1 | IST-001/002 | `StoreTradingLinkTest` |
| T4 Profile/registry/PermissionMap/menu additions | W1 | IST-012/016 | `InterStorePermissionTest`, registry completeness tests |
| T5 Admin trading links/settings API + admin page | W1 | IST-001/002 | `StoreTradingLinkTest`, `TradingLinksPage.dom.test.tsx` |
| T6 `InterStoreDocumentService::send` + till routes + seller POS action | W2 | IST-006 | `InterStoreSendTest`, `BillsPage.sendToStore.dom.test.tsx` |
| T7 Notifications + dual-store notice + badge count | W2 | IST-007/011 | `InterStoreSendTest` |
| T8 Buyer inbox page + detail (received transition) | W3 | IST-007/017 | `InterStoreInbox.dom.test.tsx` |
| T9 `InterStoreMappingService` + map endpoint + mapping popup | W3 | IST-008 | `InterStoreMappingTest`, `InterStoreReview.dom.test.tsx` |
| T10 Admin mapping manager + CSV/Excel import + unmapped view | W3 | IST-003 | `InterStoreMappingImportTest`, `TradingMappingsPage.dom.test.tsx` |
| T11 Decide endpoint (accept/partial/reject) + review UI | W4 | IST-009 | `InterStoreDecideTest` |
| T12 `PurchaseBillService` extraction (behaviour-preserving) | W4 | IST-011/013 | existing purchase suites stay green |
| T13 purchase-payload endpoint + POS prefill + totals banner + mismatch reason | W4 | IST-009/010 | `InterStoreConversionTotalsTest`, `PurchaseEntryInterStore.dom.test.tsx` |
| T14 Posting hook + idempotency + admin post | W4 | IST-011/013 | `InterStorePostingTest` (double-post, retry opens existing) |
| T15 Return requests both directions + cancel propagation | W5 | IST-014 | `InterStoreReturnTest` |
| T16 Payment "please confirm" notices | W5 | IST-015 | `InterStorePaymentNoticeTest` |
| T17 Monitoring + reconciliation + report + resend/cancel/reassign | W5 | IST-004/005 | `InterStoreMonitoringTest`, `TradingDocumentsPage.dom.test.tsx` |
| T18 MCP tools + permissions + parity tests | W6 | IST-016 | mcp schemas/permissions/apiParity suites |
| T19 Keyboard map + publish + keyboard-only flow test | W6 | IST-017 | `publishedKeyMap.test`, `InterStoreKeyboardFlow.dom.test.tsx` |
| T20 Full 4-suite pass + live two-store verification + CHANGELOG | W6 | DONE WHEN | test-reports (not committed) |