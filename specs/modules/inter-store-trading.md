# Module — Inter-Store Trading (IST)

Canonical requirements: `specs/cr/2026-12-12-inter-store-trading/spec-delta.md` (IST-001..017, FR-IST-01..17, NFR-IST-01..03).

## Summary
Linked store pairs trade as normal B2B counterparties. The seller's sales invoice is sent once to the buyer, who reviews, maps products (shared pair mappings with stock transfers), accepts all/some/none, and posts a normal purchase through the one purchase posting path. The server holds the link (source invoice ↔ target purchase), enforces send-once/post-once, totals tolerance, permissions and tenant isolation, and audits every transition. Returns and cancellations propagate as linked return-request documents; payments never auto-create rows on the other side.

## Surfaces
- Admin panel: Store Trading group — Links & Settings, Product Mappings (CSV/Excel import), Documents (monitoring, reconciliation, resend/cancel/reassign), Inter-store report.
- POS seller: "Send to store" on the invoice (keyboard).
- POS buyer: Incoming-from-stores inbox (badge), review & mapping screen, accept/partial/reject, prefilled purchase entry with totals-match banner.
- MCP: `lamsuite_*` tools mirroring every API action.

## Key tables
`store_trading_links`, `inter_store_documents`, `inter_store_document_lines`; mappings reuse `transfer_product_mappings`.

## Key services
`StoreTradingLinkService`, `InterStoreDocumentService`, `InterStoreMappingService`, `PurchaseBillService` (extracted purchase filing path).