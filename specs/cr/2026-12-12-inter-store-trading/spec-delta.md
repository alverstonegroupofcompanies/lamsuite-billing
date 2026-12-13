# Spec Delta — Inter-Store Trading (Sales Invoice → Purchase Entry)

**CR:** 2026-12-12 · **Status:** APPROVED (owner approved plan 2026-12-12)
**Modules Touched:** `IST` (new — Inter-Store Trading) · `PUR` (purchase posting hook) · `STK` (mapping reuse) · `MST` (party auto-creation) · `PRF` (counter profile controls) · `Constitution` (`P-STORE-SCOPE` respected, no delta)

---

## 1. What & Why

### Goal
A store (seller) sends one of its normal B2B sales invoices to a linked store (buyer). The buyer reviews it in a POS inbox, maps each line to its own products, accepts all/some/none, and posts a normal purchase entry prefilled from the invoice. Stock, batches, input tax and ledgers move only when the buyer posts. The owner links stores, tunes the pair, manages mappings, and monitors every document from the admin panel.

### Why
The two stores have different GSTINs and independent catalogs (`P-STORE-SCOPE`). Today the buyer retypes the seller's bill by hand — rates, batches and GST drift, and the two books never reconcile. This CR makes the seller's invoice the single source of truth for the buyer's purchase while keeping both documents ordinary documents in their own books.

### Definitions (Normative)
- **Trading link:** an ordered pair (seller store, buyer store) with settings. Each side gets an auto-created party: the buyer as a customer of the seller, the seller as a supplier of the buyer, carrying GSTIN, address and state.
- **Inter-store document:** the server-side link record between one source sales invoice and (at most) one target purchase. Statuses: `sent`, `received`, `in_review`, `accepted`, `partially_accepted`, `rejected`, `posted`, `returned`, `cancelled`.
- **Return request:** an inter-store document of kind `return_request` created when either side returns/cancels a posted linked document; it references the original document and the return document on its own side.
- **Mapping:** a `transfer_product_mappings` row (seller product → buyer product) for the pair — the same rows stock transfers use.
- **Mismatch:** `abs(buyer grand_total − seller grand_total)` in rupees; tolerance is stored in paise (default 0).

---

## 2. Constitution

No new principle. `P-STORE-SCOPE` is respected: products, batches and parties stay store-local; only mappings and document snapshots cross the pair, and every read/write is tenant-scoped. `P-SYNC-DELTA R7` (idempotent writes) applies to every new write route.

---

## 3. Requirement Specifications & Acceptance Criteria

### 3.1 Linking & settings (admin)

#### [IST-001] / FR-IST-01 — Store-pair linking
- **Story:** As an owner, I link a seller store and a buyer store so each sees the other as a trading party.
- **AC:**
  - **Given** two active stores with GSTINs, **when** the owner creates a link, **then** a customer party is created in the seller store and a supplier party in the buyer store, each with the other store's name, GSTIN, address and state code, and the link stores both party ids.
  - **Given** a link already exists for the ordered pair, **when** it is created again, **then** the server refuses with a clear message (unique pair).
  - **Given** a link with any document in a non-terminal status (`sent`, `received`, `in_review`, `accepted`, `partially_accepted`), **when** unlink is attempted, **then** it is refused listing the pending count. Terminal documents (`posted`, `rejected`, `cancelled`, `returned`) do not block.
  - **Given** a linked party, **when** the other store's GSTIN/address changes, **then** the party is refreshed on link save (not silently stale).

#### [IST-002] / FR-IST-02 — Pair settings
- **Story:** As an owner, I control each pair: on/off, who may send/accept, auto-accept, buyer rate rule, tolerance, notifications.
- **AC:**
  - **Given** a link with `enabled=false`, **when** a send or accept is attempted, **then** the server refuses (`IST_LINK_DISABLED`).
  - **Given** counter profiles, **when** a counter without `inter_store.send` sends, or without `inter_store.accept` accepts/posts, **then** the server refuses (`counter_action_not_permitted`); the inbox needs the `inter_store` module.
  - **Given** `auto_accept=true` (default false), **when** an invoice is sent and every line resolves to a buyer product, **then** the document lands `accepted`; any unresolved line leaves it `in_review`.
  - **Given** `buyer_rate_rule` (`seller_rate` default, or `buyer_mrp`), **when** the purchase payload is built, **then** the purchase rate follows the rule; the seller's after-discount rate is always shown for reference.
  - **Given** `mismatch_tolerance_paise` (default 0), **when** a purchase whose total differs beyond tolerance is posted without a reason, **then** the server refuses (`IST_MISMATCH_REASON_REQUIRED`).
  - Notification preferences (`notify_on_send`, `notify_on_post`, `notify_on_return`, default true) gate the notification rows, never the audit.

### 3.2 Mapping manager (admin)

#### [IST-003] / FR-IST-03 — Product mapping manager
- **AC:**
  - **Given** a link, **when** the owner lists mappings, **then** they are the pair's `transfer_product_mappings` rows (seller product → buyer product) with names, barcodes and `matched_by`.
  - **When** the owner adds/edits/deletes a mapping, **then** both products are validated to belong to their respective stores; a foreign product id is refused by name.
  - **Given** a CSV/Excel file with `seller_product` (id, barcode or name) and `buyer_product` columns, **when** imported with `dry_run=true`, **then** a preview reports valid/error rows and nothing is written; with `dry_run=false` valid rows are upserted (manual wins) and errors reported per row.
  - **Given** recent documents with unmapped lines, **when** the unmapped view is opened, **then** it lists seller products that appeared in the last N documents without a mapping or buyer match.

### 3.3 Monitoring, reconciliation, report (admin)

#### [IST-004] / FR-IST-04 — Monitoring & owner actions
- **AC:**
  - **Given** documents across pairs, **when** the owner lists them, **then** each shows status, age, seller/buyer amounts, mismatch, and filters (pair, status, date range, search) work server-side; CSV export honours the same filters.
  - **When** a document is opened, **then** its audit trail (every transition: who, when, what) is shown.
  - **When** the owner resends, **then** the buyer is re-notified (no new document). **When** the owner cancels a document that is not `posted`/`returned`, **then** status becomes `cancelled` and both sides see it; a posted document cannot be cancelled here. **When** the owner reassigns, **then** the document moves to another link whose seller store is the same source store (buyer changes), mappings re-resolve, and the old buyer is notified.
  - **Given** the reconciliation view, **when** a pair+period is chosen, **then** seller sent totals and buyer posted totals are shown side by side with the exact difference and the list of pending/mismatched documents.

#### [IST-005] / FR-IST-05 — Inter-store report
- **AC:** **Given** a pair (or all pairs) and a period, **when** the report runs, **then** it lists per-document seller invoice no/date/total and buyer purchase no/date/total/status/mismatch, with period totals per store; exportable as CSV.

### 3.4 Seller POS

#### [IST-006] / FR-IST-06 — Send to store
- **AC:**
  - **Given** a posted sales invoice whose customer is a linked buyer store (or an explicit linked-store choice), **when** "Send to store" is invoked (button or keyboard), **then** an inter-store document is created with a snapshot of every line (product, batch, expiry, MRP, qty, free qty, discount, GST, rates, totals) and the invoice is marked sent (`inter_store_status` on the read payload).
  - **Given** an invoice already sent, **when** send is attempted again, **then** the server returns the existing document (send-once; unique `source_invoice_id` per kind).
  - **Given** a cancelled invoice, **when** it was sent but not posted, **then** the linked document becomes `cancelled`; if posted, a return request is created instead.
  - **Given** a sales return against a sent invoice, **then** a return request document is created for the buyer referencing both documents.
  - The invoice keeps the seller's own numbering; nothing about the sale changes.

### 3.5 Buyer POS

#### [IST-007] / FR-IST-07 — Incoming inbox
- **AC:**
  - **Given** documents sent to my store, **when** the inbox opens, **then** they list with sender, invoice no, date, amount, status; a badge shows the pending count and a notification arrives on send (per pair prefs).
  - **When** a document is opened, **then** full line detail is shown (items, batch, expiry, MRP, rates, qty, free qty, discount, GST, totals) and status moves `sent → received` (audited).
  - Empty and loading states are explicit; a store with no links sees an instruction, not an error.

#### [IST-008] / FR-IST-08 — Review & mapping
- **AC:**
  - **Given** a received document, **when** review opens, **then** each line is auto-matched in order: saved mapping → barcode → HSN+name; the match source is shown per line.
  - **Given** an unmatched line, **when** the mapping popup opens, **then** the buyer can pick an existing product or create one from the seller's data (name, HSN, GST %, units, barcode, schedule flag) via the normal product-creation path.
  - **When** a mapping is chosen, **then** it is saved for the pair (manual wins over machine) and the same line auto-matches next time.
  - **Given** seller and buyer units differ, **then** a conversion note shows the factor and the converted quantity; free quantity converts with the same factor.

#### [IST-009] / FR-IST-09 — Approval & purchase prefill
- **AC:**
  - **When** the buyer decides, **then** they may accept all, accept some (per-line accepted qty ≤ sent qty) or reject with a reason; status becomes `accepted`, `partially_accepted` or `rejected` (reason stored).
  - **When** "Create purchase" is invoked on an accepted document, **then** the normal purchase entry screen opens prefilled: supplier = the link's supplier party, supplier bill no = seller invoice number, bill date = invoice date, payment type carried; every field stays editable.
  - **Given** a buyer batch with the same batch number exists, **when** posted, **then** stock merges into it; otherwise a batch is created with the seller's batch no, expiry, MRP and mfg date.
  - Purchase rate = seller's selling rate after discount (per `buyer_rate_rule`); a negative margin (rate > buyer selling rate/MRP) shows a warning.
  - **Given** a purchase already exists for the document, **when** "Create purchase" is invoked, **then** the existing purchase opens instead.

#### [IST-010] / FR-IST-10 — Tax & totals
- **AC:**
  - **Given** the two stores' state codes, **when** the purchase is priced, **then** the shared `TaxEngine` decides CGST+SGST (same state) or IGST (different), using the seller GSTIN as supplier GSTIN.
  - **Given** an unedited converted purchase, **then** its grand total equals the seller invoice grand total to the paisa, and the screen shows "Matches the sales invoice".
  - **Given** an edited purchase, **then** the exact difference is shown; posting beyond tolerance requires a reason (server-enforced, IST-002).

#### [IST-011] / FR-IST-11 — Posting
- **AC:**
  - **When** the buyer posts, **then** the normal purchase posting runs in one transaction (batches, stock ledger, supplier payable, input tax, charges) and the document becomes `posted` with `target_purchase_id` inside the same transaction.
  - **Then** both stores' document views update and the seller gets a notification (per prefs).
  - **Given** the admin panel with `trading.post` permission, **when** the owner posts with the same payload, **then** the same service path runs and the same rules apply.

#### [IST-012] / FR-IST-12 — Permissions
- **AC:**
  - Counter profile controls: `inter_store` module (inbox visibility), `inter_store.send`, `inter_store.map`, `inter_store.accept` — all server-enforced via the fail-closed action registry.
  - **Given** a restricted-drug (schedule) line, **when** the purchase posts, **then** the existing restricted-drug approval rule applies unchanged.
  - A counter without `purchase_entry` cannot post the converted purchase even with `inter_store.accept`.

### 3.6 Integrity, returns, payments

#### [IST-013] / FR-IST-13 — One conversion, idempotent
- **AC:**
  - **Given** a document, **when** two posts race (double click, retry), **then** exactly one purchase exists: unique `target_purchase_id`, unique `source_invoice_id` per kind, and the `idempotency` middleware replays the first answer.
  - **Given** a posted document, **when** the buyer retries the conversion, **then** the existing purchase is returned/opened, never a second one.

#### [IST-014] / FR-IST-14 — Returns & cancellations
- **AC:**
  - **Given** a posted linked pair, **when** the seller books a sales return, **then** a `return_request` document appears in the buyer's inbox referencing the original documents; when the buyer books a purchase return, the seller gets the matching request.
  - **When** a return request is posted on the receiving side, **then** it uses the normal return posting (`postReturn` / sales-return path) and reverses stock and ledgers; both documents become `returned` (fully) or stay `posted` with a partial-return marker.
  - Posted documents are never deleted; cancellation of an unposted document reverses nothing (nothing moved).

#### [IST-015] / FR-IST-15 — Payments
- **AC:**
  - **Given** a credit purchase, **then** the buyer's supplier payable and the seller's customer receivable arise from the normal posting on each side (no new ledger logic).
  - **Given** a payment recorded on one side against a linked document, **when** it is saved, **then** the other side gets a "please confirm" notification; no payment row is ever auto-created on the other side.

#### [IST-016] / FR-IST-16 — Audit, parity, isolation
- **AC:**
  - Every transition (link, settings, send, receive, map, decide, post, return, cancel, resend, reassign, payment notice) writes an `AuditLog` row with actor, store, before/after.
  - Every action exists in the backend API and the MCP server with the same payload shape.
  - **Given** store C is not part of a pair, **when** it requests the pair's documents/mappings/links, **then** it sees nothing (404/empty); a buyer never reads the seller's other invoices, and vice versa.

#### [IST-017] / FR-IST-17 — Keyboard-first UX
- **AC:**
  - Inbox → review → mapping popup → accept → create purchase → post is completable without a mouse; shortcuts live in the central key map with no conflicts (published-map drift test passes).
  - Every screen has explicit loading, empty and error states; server refusals surface their message verbatim.

### 3.7 Completion amendments (added 2026-12-12, plan approved)

#### [IST-018] / FR-IST-18 — Seller send status
- **AC:**
  - **Given** an invoice sent to a linked store, **when** the invoice is read (list or detail), **then** the payload carries `inter_store_status`, `inter_store_document_id` and the target store name, and the POS shows "Sent to <store>" with the document status.
  - **Given** an invoice never sent, **then** those fields are null; send stays once-only (IST-006).

#### [IST-019] / FR-IST-19 — Buyer restricted-drug rule
- **AC:**
  - **Given** a converted purchase containing a restricted (scheduled) line, **when** it posts, **then** the same approval rule used for scheduled drugs elsewhere is enforced on the server; without it the post is refused with a named reason and nothing is written.

#### [IST-020] / FR-IST-20 — Return request posting
- **AC:**
  - **Given** an open `return_request` on the receiving side, **when** the user with `inter_store.accept` posts it, **then** the normal return path runs (buyer: purchase return; seller: sales return), stock and ledgers reverse, the request becomes `posted`, and the original document becomes `returned` when fully returned (else keeps `posted`).
  - Nothing is posted automatically; the receiving side must act.

#### [IST-021] / FR-IST-21 — Payment confirm notice
- **AC:**
  - **Given** a supplier/customer payment saved against a party that is a trading partner, **then** the other store gets a "please confirm" notification (audited); no payment row is created on the other side.

#### [IST-022] / FR-IST-22 — Batch snapshot completeness
- **AC:**
  - **Given** a sent invoice line, **then** the snapshot carries batch number, expiry, MRP and manufacturing date from the seller's batch; a missing expiry is never silently replaced by a made-up date (the buyer must enter it).
  - Posting merges into a buyer batch of the same number, else creates one with the snapshot values (IST-009).

#### [IST-023] / FR-IST-23 — Admin monitoring UI
- **AC:**
  - **Given** `trading.view`, **then** the admin panel offers mappings (CRUD, CSV/Excel dry-run import, unmapped), documents (server filters, export, audit trail, resend/cancel/reassign/post), reconciliation and the "Inter-store sales and purchases" report, all through the IST-003/004/005 endpoints.

#### [IST-024] / FR-IST-24 — MCP parity
- **AC:**
  - **Given** the MCP server, **then** each IST action (links, settings, mappings, documents, send, map, decide, purchase-payload, cancel/resend/reassign/post, return post, reconciliation, report) has a tool using the same path and payload as the API; write tools exist only in write mode.

*Note (IST-012):* counter profile controls are `inter_store.send|map|accept`; the server action-registry keys are `ist.view|send|map|accept` — one maps to the other, no behaviour change.

---

## 4. Non-functional

- **NFR-IST-01 (paisa exactness):** conversion totals reconcile to the paisa for CGST/SGST and IGST, verified against `specs/gst_tax_test_vectors.json` conventions.
- **NFR-IST-02 (parity):** POS, admin panel and MCP use one payload per action (constitution parity rule, NFR-CRD-04 precedent).
- **NFR-IST-03 (isolation):** every new route is tenant-scoped; `RouteAuthAllowlistTest` and the counter action registry stay complete (fail-closed).

## 5. API surface (normative shapes)

Till (counter.auth + counter.profile; writes add billing.allowed + idempotency):
- `GET /inter-store/links` — my pairs (either leg), with party ids and settings.
- `GET /inter-store/documents?direction=incoming|outgoing&status=` — list.
- `GET /inter-store/documents/{id}` — detail + lines + match results; marks `received`.
- `POST /invoices/{id}/send-to-store` — `{ to_store_id? }` → document (send-once).
- `POST /inter-store/documents/{id}/map` — `{ lines: [{ line_id, buyer_product_id? , create_product? {...} }] }`.
- `POST /inter-store/documents/{id}/decide` — `{ decision: accept_all|partial|reject, lines?: [{ line_id, accepted_qty, reject_reason? }], reason? }`.
- `GET /inter-store/documents/{id}/purchase-payload` — server-built prefill for the purchase screen.
- `POST /purchases` — existing payload + `inter_store_document_id?`, `mismatch_reason?`.
- `POST /inter-store/documents/{id}/cancel` — `{ reason }` (unposted only).
- `POST /inter-store/documents/{id}/resend`.

Admin (rbac `trading` view/create/edit/delete/post/export; report under `reports`):
- `GET/POST /admin/trading/links`, `GET/PUT/DELETE /admin/trading/links/{id}` (settings inside PUT).
- `GET/POST /admin/trading/mappings`, `PUT/DELETE /admin/trading/mappings/{id}`, `POST /admin/trading/mappings/import` (`dry_run`), `GET /admin/trading/mappings/unmapped`.
- `GET /admin/trading/documents` (filters, `export=true`), `GET /admin/trading/documents/{id}` (audit trail).
- `POST /admin/trading/documents/{id}/resend|cancel|reassign|post`.
- `GET /admin/trading/reconciliation`, `GET /admin/reports/inter-store`.

## 6. Data model

- `store_trading_links`: seller_store_id, buyer_store_id (unique ordered pair), seller_party_id, buyer_party_id, enabled, auto_accept, buyer_rate_rule, mismatch_tolerance_paise (default 0), notify_on_send/post/return, status, version, timestamps.
- `inter_store_documents`: link_id, kind (invoice|return_request), source_invoice_id (unique per kind), source_purchase_id (return requests from buyer), target_purchase_id (nullable unique), target_return_id, original_document_id, status, seller/buyer totals, mismatch_paise, mismatch_reason, reject_reason, idempotency_key, sent/received/decided/posted by+at, version, timestamps.
- `inter_store_document_lines`: document_id, source_invoice_item_id, seller product snapshot (name, barcode, hsn, batch_no, expiry, mfg, mrp, qty, free_qty, loose/free loose, units_per_pack, unit names, rate, discount, gst, cess, amounts), buyer_product_id, mapping_source, accepted_qty, rejected_qty, reject_reason, conversion_note.
- Mappings reuse `transfer_product_mappings` unchanged.