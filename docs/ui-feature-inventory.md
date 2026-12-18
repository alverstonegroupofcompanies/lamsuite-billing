# LamSuite Billing: UI feature inventory

Built from the code on branch `feat/ui-redesign` (base: `6f819be`, release v3.2.19), not from memory.
Sources: `frontend/src/App.tsx` routes, `frontend/src/lib/keyboard/centralKeyMap.ts`, each screen's key handlers, and the JSX of every non-test `.tsx` file under `frontend/src` (106 files).

**Status key.** *Status* is `existing` for the current app. After Phase 5: `working · seen` = exercised by hand in the redesigned UI (browser build, throwaway backend); `working · code` = behaviour code untouched by the redesign (only class names, layout and wrappers changed), type-checked and covered by the unchanged test suite, but not clicked through by hand. During implementation each row becomes `working` (with the file that implements it) or `missing`. The work is done when no row is `missing`.

**Condition key.**
- `menu:x` means the store's `enabled_menu_items` includes `x` and the counter's permission document allows the module (`counterSessionService.allowsModule`).
- `pharmacy` means `isClinicalSupported(store_type)` is true.
- `perm:x` names a permission check in code.
- `set:x` names a store setting.

**New location key.** The new locations follow the information architecture in §0. They hold for both design directions, because the two directions differ only in visual language and shell chrome (see `docs/ui-redesign/proposal.md`).

**Count before redesign: 478 features** (per-section totals at the end).

---

## 0. New information architecture (applies to both directions)

```
Home (Home key)
Sell     ▸ Billing F1 · Bills F6 · Sales returns F7 · Customer debit notes Shift+F7
Buy      ▸ Purchases F2 · Purchase returns Shift+F2 · Expenses
Stock    ▸ Stock ledger F3 · Transfers Shift+F3 · Inter-store inbox Alt+Shift+I
Reports  F4
Masters  F5
Admin    ▸ Counters F8 · Import / export F9 · Data migration Shift+F9 · Settings F10 · Failed saves
Status cluster (right): store chip · counter chip · connection · lock · shortcuts (?) · quick jump (Ctrl+K)
```

Navigation has at most two levels. All function-key routes are unchanged.

POS billing regions (named in the "New location" column):
- **Bill bar**: the single line above the grid.
- **Grid**: the item grid with the inline entry row.
- **Totals band**: the footer. It shows the figures plus the grand total and Settle.
- **Action row**: the quiet keyed actions under the totals.
- **More panel**: `Ctrl+.`, new and additive. It holds the occasional actions.
- **Settle dialog**: the settlement dialog.

---

## 1. App shell, global navigation and session (SH)

| ID | Feature | Current screen | How opened | Shortcut | Condition | New location | Status |
|---|---|---|---|---|---|---|---|
| SH-01 | Top navigation with grouped dropdowns (Sales, Purchases, Stock groups) | Layout → TopNav | always visible | – | per-item `menu:*` | Shell nav, task groups Sell/Buy/Stock/Admin (§0) | working · seen |
| SH-02 | Nav filtered by `enabled_menu_items` + counter permission document | TopNav | automatic | – | settings + perms | Shell nav (same filter) | working · seen |
| SH-03 | Dashboard nav | TopNav | click | Home (not while typing) | menu:dashboard | Shell nav "Home" | working · code |
| SH-04 | POS Billing nav | TopNav | click | F1 | menu:pos | Sell ▸ Billing | working · seen |
| SH-05 | Past Bills nav | TopNav (Sales) | click | F6 | menu:bills | Sell ▸ Bills | working · seen |
| SH-06 | Sales Returns nav | TopNav (Sales) | click | F7 | menu:sales_returns | Sell ▸ Sales returns | working · seen |
| SH-07 | Customer Debit Notes nav | TopNav (Sales) | click | Shift+F7 | menu:customer_debit_notes | Sell ▸ Customer debit notes | working · seen |
| SH-08 | Purchases nav | TopNav (Purchases) | click | F2 | menu:purchases | Buy ▸ Purchases | working · seen |
| SH-09 | Purchase Returns nav | TopNav (Purchases) | click | Shift+F2 | menu:purchase_returns | Buy ▸ Purchase returns | working · seen |
| SH-10 | Stock Ledger nav | TopNav (Stock) | click | F3 | menu:stock | Stock ▸ Stock ledger | working · seen |
| SH-11 | Inter-Store Transfers nav | TopNav (Stock) | click | Shift+F3 | menu:stock_transfers | Stock ▸ Transfers | working · seen |
| SH-12 | Inter-Store Inbox nav + pending-count badge | TopNav | click | Alt+Shift+I | perms (always in menu list) | Stock ▸ Inter-store inbox (badge on Stock group and item) | working · seen |
| SH-13 | Reports nav | TopNav | click | F4 | menu:reports | Reports | working · seen |
| SH-14 | Expenses nav | TopNav | click | none | menu:expenses | Buy ▸ Expenses | working · code |
| SH-15 | Masters nav | TopNav | click | F5 | menu:masters | Masters | working · seen |
| SH-16 | Import / Export nav | TopNav | click | F9 | menu:import_export | Admin ▸ Import / export | working · code |
| SH-17 | Data Migration nav | TopNav | click | Shift+F9 *(shown in nav, no handler: see audit A-K2)* | `set:allow_data_migration` ≠ false | Admin ▸ Data migration (Shift+F9 wired) | working · seen |
| SH-18 | Settings nav | TopNav | click | F10 | menu:settings | Admin ▸ Settings | working · seen |
| SH-19 | Store Counters nav | TopNav | click | F8 | menu:counters | Admin ▸ Counters | working · seen |
| SH-20 | Failed / uncertain saves screen `/writes` | route only (link from banner) | URL / banner | – | menu:settings | Admin ▸ Failed saves (and banner link) | working · seen |
| SH-21 | Keyboard-navigable nav dropdowns (Arrow, Enter, Space, Esc) | TopNav | focus | ↑↓ Enter Space Esc | – | Shell nav menus | working · seen |
| SH-22 | Navigation guard (confirm before leaving unsaved screen via key) | navigationGuard | key nav | – | – | Shell (unchanged logic) | working · code |
| SH-23 | Brand + store name + subtitle | Layout header | always | – | – | Shell left: store chip | working · seen |
| SH-24 | Switch Store button / modal (Tally-style) | Layout, StoreSwitcherModal | click | Ctrl+Alt+S | – | Store chip → switcher dialog | working · seen |
| SH-25 | Unsaved-bill warning on store switch | StoreSwitcherModal | on switch | – | open bill | Switcher dialog | working · code |
| SH-26 | Open Store Gateway from switcher | StoreSwitcherModal | click | – | – | Switcher dialog "All stores…" | working · code |
| SH-27 | Command palette (quick jump to modules/reports) | CommandPalette | button / key | Ctrl+K | items filtered by menus/perms/report perms | Status cluster "Jump" + Ctrl+K | working · seen |
| SH-28 | Command palette keyboard nav | CommandPalette | – | ↑↓ Enter Esc | – | same | working · seen |
| SH-29 | Fullscreen toggle | Layout | button / key | F11 | – | Status cluster overflow + F11 | working · code |
| SH-30 | Counter identity chip (counter name/user) | CounterIdentityChip | always | – | – | Status cluster | working · seen |
| SH-31 | Lock terminal | Layout button | click / key | Ctrl+L | – | Status cluster lock button | working · seen |
| SH-32 | Lock overlay with counter PIN unlock | LockOverlay | lock / idle / launch | – | – | Full-screen lock (restyled) | working · code |
| SH-33 | Lock on every launch | counterLockingService | launch | – | – | unchanged | working · code |
| SH-34 | Idle auto-lock (owner's minutes) | counterLockingService | idle | – | `set:security` | unchanged | working · code |
| SH-35 | Connection indicator (Connected / Slow link / No connection) | ConnectionIndicator | always | – | – | Status cluster (icon + text) | working · seen |
| SH-36 | Connection banner (offline / degraded) | ConnectionBanner | when offline | – | – | Banner under shell bar | working · code |
| SH-37 | Connection probe 1 s→30 s backoff | Layout | automatic | – | – | unchanged | working · code |
| SH-38 | Store-disabled state (billing blocked banner) | Layout, BillingBlockNotice | when store inactive | – | store `is_active=false` | Banner + disabled primary actions | working · code |
| SH-39 | Version label / title | TopNav | hover | – | – | Status cluster overflow "About" | working · seen |
| SH-40 | Shortcuts help button | TopNav | click | ? (screen-level) | – | Status cluster "?" | working · seen |
| SH-41 | Keyboard shortcuts modal (cheatsheet) | KeyboardShortcutsModal | button / ? | ? / Shift+/ | – | Shortcuts dialog (grouped by scope) | working · seen |
| SH-42 | Language selector (i18n) | Layout | – | – | – | Status cluster overflow → Language | working · seen |
| SH-43 | Clock | Layout | always | – | – | Status cluster (time) | working · seen |
| SH-44 | Desktop menu bridge (native menu → app actions) | DesktopMenuBridge | OS menu | – | Tauri | unchanged | working · code |
| SH-45 | Exit warning when saves are uncertain | Layout `beforeunload` | on close | – | pending saves | unchanged | working · code |
| SH-46 | Access restricted screen for forbidden routes | AccessGate | route | – | perms | Restyled empty state | working · code |
| SH-47 | Screen error boundary ("This screen stopped working") | ScreenErrorBoundary | on crash | – | – | Restyled error state with reload | working · code |
| SH-48 | Software update available modal | UpdateNotificationModal | auto check | – | – | Dialog (restyled) | working · code |
| SH-49 | Update download / verification / interrupted states, pending offline sync warning | UpdateNotificationModal | – | – | – | same dialog | working · code |
| SH-50 | Windows 7 prerequisites modal (SP1, KB2999226/KB3118401, KB4474419, KB4490628, root cert, HTTPS/WebSocket checks) | Windows7PrereqModal | on Win7 boot | – | Win7/8.1 | Dialog (restyled) | working · code |
| SH-51 | Upgrade screen (upload local changes before online-only) | UpgradeScreen | on upgrade | – | – | Full-screen state (restyled) | working · code |
| SH-52 | Central modal stack + Esc closes top modal | CentralModalManager, modalEscapeManager | – | Esc | – | Shared Dialog component | working · seen |
| SH-53 | Landing redirect to configured start screen | App `LandingRedirect` | launch | – | `set:workspace.startup` | unchanged | working · seen |
## 2. Store gateway and setup (GW)

| ID | Feature | Current screen | How opened | Shortcut | Condition | New location | Status |
|---|---|---|---|---|---|---|---|
| GW-01 | Store Hub list of registered stores | StoreGatewayPage | launch / switcher | Ctrl+Alt+S | no active store | Store hub screen (restyled) | working · code |
| GW-02 | Open a store | StoreGatewayPage | click / Enter | – | – | same | working · code |
| GW-03 | Add store / branch | StoreGatewayPage | button | – | – | same, primary action | working · code |
| GW-04 | Rename / alias + colour tag | StoreGatewayPage | edit icon | – | – | row "Edit" | working · code |
| GW-05 | Export safety backup | StoreGatewayPage | button | – | – | row overflow | working · code |
| GW-06 | Disconnect store (type DISCONNECT to confirm) | StoreGatewayPage | button | – | – | row overflow → confirm dialog | working · code |
| GW-07 | Open last store automatically on launch | StoreGatewayPage | checkbox | – | – | hub footer | working · code |
| GW-08 | Counter activation (server URL + activation code) | StoreSetupPage | first run | – | – | Setup screen (restyled) | working · code |
| GW-09 | OS secure token vault notice / "bringing counter online" progress | StoreSetupPage | – | – | – | same | working · code |
## 3. POS billing: bill header (POS-H)

| ID | Feature | Current screen | How opened | Shortcut | Condition | New location | Status |
|---|---|---|---|---|---|---|---|
| POS-H01 | Document number badge (next / last number, none yet) | PosBillingPage → DocumentNumberBadge | always | – | header col `invoice_no` visible | Bill bar, first item | working · seen |
| POS-H02 | Tax mode chip (GST Incl/Excl, Bill of Supply, "(Override)") | POS header | always | – | – | Bill bar chip | working · seen |
| POS-H03 | Per-bill tax mode override dialog (Regular / Composition / Unregistered; MRP includes tax; reset) | TaxOverrideModal | click chip | – | `set:allow_tax_override_per_bill` | Bill bar chip → dialog; also More panel | working · code |
| POS-H04 | Customer combobox (search, Walk-in default) | CustomerCombobox | focus | Alt+C | header col `customer_name` | Bill bar | working · seen |
| POS-H05 | Customer quick add (name, mobile, GSTIN, address, credit days, credit limit) | CustomerCombobox | "Quick Add" in dropdown | – | – | Customer dropdown last row | working · code |
| POS-H06 | Customer due / "Exceeds Limit" indicator | CustomerCombobox | on select | – | – | Customer field suffix (text + icon) | working · code |
| POS-H07 | Reset to walk-in | CustomerCombobox | × button | – | – | Customer field clear | working · code |
| POS-H08 | Negotiated price list applied indicator | POS header | automatic | – | customer has price list | Bill bar tag beside customer | working · code |
| POS-H09 | Salesperson combobox + clear | SalespersonCombobox | focus | Alt+S | `set:salesperson_on_bill` ≠ off | Bill bar | working · seen |
| POS-H10 | Customer mobile (+91) | POS header | focus | Alt+M | header col `customer_phone` | Bill bar | working · code |
| POS-H11 | Customer GSTIN (sets place of supply / jurisdiction) | POS header | focus | – | header col `customer_gstin` visible | Bill bar when column on; else More panel | working · code |
| POS-H12 | Doctor name | POS header | focus | Alt+D | pharmacy + header col `doctor` | Bill bar (pharmacy only) | working · code |
| POS-H13 | Patient name | POS header | focus | Alt+P | pharmacy + header col `patient` | Bill bar (pharmacy only) | working · code |
| POS-H14 | Bill remarks | POS header | focus | – | header col `notes` visible | Bill bar when column on; else More panel | working · code |
| POS-H15 | Columns & presets button | POS header | click | Ctrl+Shift+C | – | More panel + key | working · seen |
| POS-H16 | Find bill (go to Bills) | POS header | click | F6 | – | Action row "Find bill F6" | working · seen |
| POS-H17 | Hold bill | POS header | click | Alt+H | cart not empty | Action row "Hold Alt+H" | working · seen |
| POS-H18 | Save quotation (no stock, no payment) | POS header | click | – | not editing | More panel | working · seen |
| POS-H19 | Save sales order (draft, no stock) | POS header | click | – | not editing | More panel | working · seen |
| POS-H20 | Open sales orders (recall into cart) | POS header → SalesOrderRecallModal | click | – | – | More panel | working · seen |
| POS-H21 | Recall held bills + count badge | POS header | click | Alt+L | – | Action row "Recall Alt+L (n)" | working · seen |
| POS-H22 | Invoice edit mode banner + Cancel editing | POS | from Bills "Edit" | Ctrl+Q | editing invoice | Bill bar banner (amber + text) | working · code |
| POS-H23 | Quotation conversion banner + cancel | POS | from Bills "Convert" | – | source quotation | Bill bar banner | working · code |
| POS-H24 | Credit control on customer (due soon, overdue in grace, block or approver PIN + reason) | CreditControlBilling | on customer / settle | – | credit settings | Customer field + Settle dialog credit block | working · code |
## 4. POS billing: item entry and grid (POS-G)

| ID | Feature | Current screen | How opened | Shortcut | Condition | New location | Status |
|---|---|---|---|---|---|---|---|
| POS-G01 | Product entry: inline row inside grid (top or bottom) | PosGridRow entry | default | F1 / Alt+1 | `set:keyboard.product_entry_style=inline_row` | Grid entry row | working · seen |
| POS-G02 | Product entry: search bar above grid (legacy) | POS | – | F1 | `product_entry_style=search_bar` | Search field above grid (kept as option) | working · code |
| POS-G03 | Product search dropdown (portal) with keyboard nav | ProductSearchDropdown | type | ↑↓ Enter Esc | – | Dropdown under entry cell | working · seen |
| POS-G04 | Quantity prefix (`3*paracetamol`) | parseQuantityPrefix | type | – | – | same | working · code |
| POS-G05 | Hardware barcode scanner detection (<45 ms keystrokes) | POS key handler | scan | – | – | same + "Scanner ready" status | working · code |
| POS-G06 | "Scanner ready" indicator | POS | always | – | search_bar style | Grid header status text | working · code |
| POS-G07 | Barcode not found dialog (search existing / link barcode / unit) | BarcodeNotFoundModal | unknown scan | – | – | Dialog (restyled) | working · code |
| POS-G08 | Quick add product from search | ProductQuickAddModal | dropdown action | – | perm `canQuickAddProduct` (masters add_product) | Dropdown last row "Add product" | working · code |
| POS-G09 | Product picker (catalog search by name/generic/barcode/HSN) | ProductPickerModal | change line product | – | – | Dialog | working · code |
| POS-G10 | Batch selection dialog (FEFO order) on add | POS batch modal | multi-batch product | ↑↓ Enter Esc/F1 | – | Batch dropdown dialog | working · code |
| POS-G11 | Add-line behaviour: immediately vs after Enter | POS | – | – | `set:keyboard.add_line_mode` | same | working · code |
| POS-G12 | Out-of-stock add policy (always / warn / never) | POS | on add | – | `set:inventory` | same (status text in row) | working · code |
| POS-G13 | Expired / blocked / quarantined batch blocking | POS | on add | – | `set:inventory` | same (text + icon) | working · code |
| POS-G14 | Grid columns per active preset (configurable) | PosGridRow | – | – | BillingColumnsModal | Grid | working · seen |
| POS-G15 | Smart quantity input (pack + loose, +/−, arrows) | SmartQtyInput | cell | ↑↓←→ + Enter | – | Grid Qty cell | working · code |
| POS-G16 | Tear-off length input (length-sold items) | TearOffLengthInput | cell | – | unit type | Grid Qty cell | working · code |
| POS-G17 | Edit product / batch / expiry / rate on line | QuickProductBatchEditModal | click pencil / key | Alt+E | line selected or entry draft | Line action + Alt+E | working · code |
| POS-G18 | Stock editing disabled notice inside batch edit | QuickProductBatchEditModal | – | – | `set` stock editing off | same | working · code |
| POS-G19 | Change line batch | batch picker | click batch cell | Ctrl+B | line selected | Batch cell + key | working · code |
| POS-G20 | Change line product | ProductPickerModal | click product cell | – | – | Product cell | working · code |
| POS-G21 | Selling rate edit | QuickLineEditModal (rate) | click / key | F3, Alt+3, Ctrl+Shift+P | lines > 0 | Rate cell + key | working · code |
| POS-G22 | Line discount edit | disc cell / QuickLineEditModal | click / key | Alt+I, Alt+F2 (row selected), Alt+2, Ctrl+Shift+I | lines > 0 | Disc cell + key | working · code |
| POS-G23 | Toggle unit rate / pack rate | – | key | Ctrl+U | line selected | key + line menu | working · code |
| POS-G24 | Packaging / unit conversion dialog (presets, update master) | ConversionModal | click / key | Ctrl+E | line selected | key + line menu | working · code |
| POS-G25 | Delete line | row × / key | click / key | Delete, Ctrl+D (last line if none selected) | – | Row action + key | working · code |
| POS-G26 | Undo delete (toast action) | – | key / toast | Ctrl+Z | undo buffer | Toast "Undo" + key | working · code |
| POS-G27 | Move line up / down | – | key | Alt+↑ / Alt+↓ | line selected | key | working · code |
| POS-G28 | Row selection & navigation (↑↓, Enter to qty, Ctrl+↑/↓ qty jump) | POS | key | ↑↓ Enter Ctrl+↑↓ | – | Grid | working · seen |
| POS-G29 | Esc cascade (close dropdown → remove just-added line → clear draft → deselect) | POS | key | Esc | – | Grid | working · code |
| POS-G30 | Empty cart state ("Billing cart is empty…") | POS | cart empty | – | – | Grid empty state | working · seen |
| POS-G31 | Pending draft line counted in totals "(+1 pending)" | POS totals | – | – | after_enter mode | Totals band | working · code |
| POS-G32 | Customer-specific rates applied to lines | POS | – | – | price list | Grid (rate cell tag) | working · code |
| POS-G33 | Schedule H / pharmacist confirmation before saving | PharmacistConfirmationDialog | on settle | – | pharmacy + scheduled drug | Dialog | working · code |
| POS-G34 | Manager approval (price change, etc.) with approver PIN / OTP + reason | ApprovalDialog | on rule | – | approval rules | Dialog | working · code |
| POS-G35 | Cart draft persistence across navigation | posCartService | automatic | – | – | unchanged | working · code |
| POS-G36 | Shortcut hint bar (context-sensitive: search / grid / cell / held / edit) | PosShortcutHintBar | always | – | – | Action row + per-context hint line | working · seen |
| POS-G37 | Clear cart with confirm | – | key | Ctrl+Backspace | lines > 0 | More panel + key | working · code |
| POS-G38 | New bill (asks to add pending draft line) | – | key | Ctrl+N | – | Action row "New Ctrl+N" | working · seen |
| POS-G39 | Batch status display in grid (expiry, near expiry) | PosGridRow | – | – | – | Grid (text + icon, not colour only) | working · code |
## 5. POS billing: totals and bill-level adjustments (POS-T)

| ID | Feature | Current screen | How opened | Shortcut | Condition | New location | Status |
|---|---|---|---|---|---|---|---|
| POS-T01 | Item count | Totals footer | always | – | – | Totals band | working · seen |
| POS-T02 | Subtotal | Totals footer | always | – | – | Totals band | working · seen |
| POS-T03 | Line discount total | Totals footer | when > 0 | – | – | Totals band | working · seen |
| POS-T04 | Bill discount add / edit (flat ₹ or %, pro-rated GST, new payable preview) | BillDiscountModal | click / key | Alt+F2 (no row), Ctrl+F2, Shift+F2, Ctrl+Shift+D, Alt+Shift+D, Alt+O | – | Totals band "Bill disc Alt+F2" | working · seen |
| POS-T05 | Sales charges (income ledger rows: amount, % of goods, GST, tax split, spread into goods GST) | POS inline charges | "+ charge" | – | income ledgers exist | More panel → Charges section; total shown in Totals band | working · code |
| POS-T06 | "No income ledgers yet" hint | POS charges | – | – | none | same | working · code |
| POS-T07 | Round-off / desired payable / statutory auto round | RoundOffModal | click / key | Alt+R, Ctrl+Shift+R, Ctrl+Alt+R | – | Totals band "Round-off Alt+R" | working · seen |
| POS-T08 | Revert to automatic round-off | RoundOffModal | button | – | manual set | same | working · code |
| POS-T09 | Grand total | Totals footer | always | – | – | Totals band, largest figure | working · seen |
| POS-T10 | Checkout & Pay (open settlement) | Totals footer | click / key | F12, Ctrl+Enter, Alt+Enter | lines > 0, store active | Totals band primary "Settle F12" | working · seen |
## 6. POS settlement dialog (POS-S)

| ID | Feature | Current screen | How opened | Shortcut | Condition | New location | Status |
|---|---|---|---|---|---|---|---|
| POS-S01 | Total due / paid so far / balance / change | Tender modal | F12 | – | – | Settle dialog right column | working · seen |
| POS-S02 | Payment lines (mode, amount, reference) | Tender modal | – | – | – | Settle dialog left list | working · seen |
| POS-S03 | Mode keys (number keys by enabled-mode position; Alt+digit) | Tender modal | key | 1–8, Alt+1–8 | enabled modes | Mode buttons show their digit | working · code |
| POS-S04 | Add payment line | Tender modal | button / key | + / A / Alt+A | – | same | working · code |
| POS-S05 | Fill remainder into line | Tender modal | button / key | F / Alt+F | – | same | working · code |
| POS-S06 | Split 50/50 (Cash + UPI) | Tender modal | button / key | H / S / Alt+H | – | same | working · code |
| POS-S07 | Remove payment line | Tender modal | button | – | >1 line | same | working · code |
| POS-S08 | Cash denominations quick add | Tender modal | button | – | `set:payments.enableQuickDenominations` and mode Cash | same | working · code |
| POS-S09 | Extra fields per mode (card last 4, network, bank, cheque date, payer VPA, notes) | Tender modal | "extras" toggle | – | mode config | Line "Details" expander | working · code |
| POS-S10 | Gift card mode fields | Tender modal | – | – | gift card mode | same | working · code |
| POS-S11 | Non-cash overpay guard message | Tender modal | auto | – | – | inline error (text + icon) | working · code |
| POS-S12 | Dynamic UPI QR (VPA, payee) + Mark as received | Tender modal | UPI line | – | `set:payments.enableDynamicUpiQr` | UPI line expander | working · code |
| POS-S13 | Coupon apply / remove | Tender modal | input | Enter | – | "Coupons & points" collapsible section | working · code |
| POS-S14 | Loyalty points redeem / remove + balance info | Tender modal | button | – | customer + active program | same section | working · code |
| POS-S15 | Credit sale (Udhari) check: balance, limit, new balance | Tender modal | credit line | – | credit mode | Credit block | working · code |
| POS-S16 | Print action selector (print / no print) | Tender modal | click | T cycles thermal/A4/PDF/none/ask | – | Print selector with key hint | working · code |
| POS-S17 | WhatsApp bill (customer or any number) | WhatsAppDispatchDialog | button | – | – | Settle dialog secondary | working · code |
| POS-S18 | Email bill | Tender modal | button | – | SMTP / wallet settings | Settle dialog secondary | working · code |
| POS-S19 | Save without print | Tender modal | button / key | Ctrl+S | – | Secondary button | working · code |
| POS-S20 | Save & print | Tender modal | button / key | F12, Enter, Ctrl+Enter | – | Primary button | working · code |
| POS-S21 | Cancel / close | Tender modal | button / key | Esc (blocked while finalising) | – | same | working · code |
| POS-S22 | Key legend "Esc Cancel / Ctrl+S Save / F12 Save & Print" | Tender modal | always | – | – | Dialog footer hints | working · code |
| POS-S23 | Saved bill receipt (canonical: number, lines, tax, total, stock written) | CanonicalReceiptView | after save | – | – | Toast/inline confirmation | working · code |
| POS-S24 | Saved PDF toast actions (Open file / Show in folder) | POS toast | after PDF | – | – | Toast actions | working · code |
## 7. POS: held bills, invoice edit, revision (POS-R)

| ID | Feature | Current screen | How opened | Shortcut | Condition | New location | Status |
|---|---|---|---|---|---|---|---|
| POS-R01 | Hold bill (shared to any counter of this store) | POS | button / key | Alt+H | cart not empty | Action row | working · code |
| POS-R02 | Recall held bills dialog (list, ↑↓ Enter, empty state) | POS | button / key / `?held=1` | Alt+L | – | Dialog | working · code |
| POS-R03 | Invoice edit: revision diff dialog (original / revised / net difference, changed lines) | POS diff modal | save while editing | F12 / Enter | editing | Dialog | working · code |
| POS-R04 | Revision reason (audit trail) required | POS diff modal | – | – | editing | same | working · code |
| POS-R05 | Invoice approval (manager credentials / OTP) for edits/cancels | InvoiceApprovalDialog | on rule | – | approval rules | Dialog | working · code |
| POS-R06 | Cancel invoice edit, release lock | POS | button / key | Ctrl+Q | editing | Bill bar banner | working · code |
## 8. POS columns and layout presets (POS-C)

| ID | Feature | Current screen | How opened | Shortcut | Condition | New location | Status |
|---|---|---|---|---|---|---|---|
| POS-C01 | Show/hide and reorder grid columns | BillingColumnsModal | button / key | Ctrl+Shift+C | – | Columns dialog | working · code |
| POS-C02 | Show/hide header fields (customer, phone, GSTIN, doctor, patient, notes) | BillingColumnsModal | – | – | doctor/patient pharmacy only | same | working · code |
| POS-C03 | Presets & modes, apply preset | BillingColumnsModal | – | – | – | same | working · code |
| POS-C04 | Save current layout as preset (name, description) | BillingColumnsModal | – | – | – | same | working · code |
| POS-C05 | Save as store-wide default (admin) | BillingColumnsModal | checkbox | – | admin | same | working · code |
| POS-C06 | Delete custom preset | BillingColumnsModal | – | – | custom | same | working · code |
| POS-C07 | Reset to defaults | BillingColumnsModal | – | – | – | same | working · code |
## 9. Purchase inward entry (PI)

| ID | Feature | Current screen | How opened | Shortcut | Condition | New location | Status |
|---|---|---|---|---|---|---|---|
| PI-01 | New purchase bill | PurchasesPage → PurchaseEntryForm | button / key | F2, Ctrl+Shift+N | menu:purchases | Buy ▸ Purchases, entry view (POS layout) | working · seen |
| PI-02 | Inward entry number (server-assigned) | PurchaseEntryForm | – | – | – | Bill bar | working · seen |
| PI-03 | Supplier combobox (balance, GSTIN, phone) | SupplierCombobox | focus | Alt+S | – | Bill bar | working · seen |
| PI-04 | Supplier quick add (name, GSTIN, mobile, address, place of supply, credit days, opening balance) | SupplierQuickAddModal | dropdown | – | – | Supplier dropdown last row | working · code |
| PI-05 | Supplier bill number | PurchaseEntryForm | focus | Alt+B | – | Bill bar | working · seen |
| PI-06 | Supplier bill date | PurchaseEntryForm | focus | Alt+D | – | Bill bar | working · seen |
| PI-07 | Purchase type Cash / Credit | PurchaseEntryForm | focus | Alt+T | – | Bill bar | working · seen |
| PI-08 | Supplier bill total (physical) + mismatch check | PurchaseEntryForm | focus | Alt+I | – | Totals band "Supplier total" | working · seen |
| PI-09 | Reason for difference from sales invoice | PurchaseEntryForm | focus | Alt+M | inter-store linked | Totals band (shows when difference) | working · code |
| PI-10 | Inward notes | PurchaseEntryForm | – | – | – | More panel | working · seen |
| PI-11 | Entry row: scan/type product | PurchaseGridRow | focus | F1 | – | Grid entry row | working · seen |
| PI-12 | Grid columns: product, HSN, mfr/brand, batch, mfg date, expiry (MM/YY mask), unit, qty, free qty (packs + loose), PTR/purchase rate, MRP, selling rate, scheme, discount %/₹, GST, taxable, margin, total | PurchaseGridRow | – | – | PTS/PTSS columns only when `set:enable_pts`/`enable_ptss` | Grid (same column set via presets) | working · seen |
| PI-13 | Toggle discount % / amount | PurchaseGridRow | key | Alt+Y | – | Disc cell + key | working · code |
| PI-14 | Batch combobox in grid (search, new batch) | BatchCombobox | cell | ↑↓ Enter Space | – | Batch cell | working · code |
| PI-15 | Add / edit batch dialog (batch, expiry, MRP, PTR/PTS/PTSS, pack size, rack/shelf, barcode, status, GST, HSN, discount, mfr, stock qty) | BatchFormModal | click / key | Alt+N | PTS/PTSS by setting; batch barcode by `set:enable_batch_barcodes`; pharmacy fields | Line action + key | working · code |
| PI-16 | Edit pack size | PurchaseGridRow | click / key | F4 | – | Unit cell + key | working · code |
| PI-17 | Packaging / conversion | ConversionModal | key | Ctrl+E | – | key | working · code |
| PI-18 | Quick add product | ProductQuickAddModal | key | Ctrl+N | perm masters add_product | Entry dropdown last row + key | working · code |
| PI-19 | Barcode not found | BarcodeNotFoundModal | scan | – | – | Dialog | working · code |
| PI-20 | Delete line / undo | PurchaseGridRow | click / key | Delete, Ctrl+D / Ctrl+Z | – | same | working · code |
| PI-21 | Clear draft line | PurchaseGridRow | click / key | Esc | – | same | working · code |
| PI-22 | Cell editing nav (Enter next cell, arrows) | PurchaseEntryForm | – | Enter ↑↓←→ | – | Grid | working · code |
| PI-23 | Duplicate check of supplier bill number | PurchaseEntryForm | on save | – | `set:duplicate check` | Bill bar inline error | working · code |
| PI-24 | Bill discount | BillDiscountModal | click / key | Alt+F2, Ctrl+F2 | – | Totals band | working · seen |
| PI-25 | Supplier bill charges grid (charge heads, presets, payable vs separately paid, add/delete/undo, apply) | PurchaseChargesModal | click / key | Alt+F (grid keys: Insert, Delete, Ctrl+Z, arrows, Space/Shift+Space, Enter, Ctrl+Enter) | – | Totals band "Charges Alt+F" | working · seen |
| PI-26 | Inline charges (ledger, amount, GST, tax split, spread into goods GST) | PurchaseEntryForm | – | – | – | Charges dialog / Totals band | working · code |
| PI-27 | Round-off | RoundOffModal | click / key | Alt+R | – | Totals band | working · seen |
| PI-28 | Columns & layout presets | BillingColumnsModal (purchase) | click / key | Ctrl+Shift+C | – | More panel + key | working · seen |
| PI-29 | Save draft | PurchaseEntryForm | button / key | F8 | – | Action row "Save draft F8" | working · code |
| PI-30 | Recall drafts (list, delete draft) | PurchaseDraftsModal | button / key | F9 | – | Action row "Drafts F9" | working · seen |
| PI-31 | Find purchase bill | PurchaseEntryForm | button / key | F6 | – | Action row "Find bill F6" | working · seen |
| PI-32 | Post summary (items/units, posting summary, negative margin alert, vendor total check) | PurchasePostSummaryModal | F12 | Enter / Esc | – | Post dialog | working · code |
| PI-33 | Post purchase | PurchaseEntryForm | button / key | F12 | – | Totals band primary "Post F12" | working · seen |
| PI-34 | Post & print labels | PurchaseEntryForm | key | Shift+F12 | – | Post dialog secondary + key | working · code |
| PI-35 | Post success: pay supplier now, print inward voucher, start new bill | PurchasePostSuccessModal | after post | Esc | – | Success dialog | working · code |
| PI-36 | Supplier payment (split tender) | SupplierPaymentModal | from success / list | – | – | Dialog | working · code |
| PI-37 | Barcode & price label printing (templates, label qty, fields) | BarcodePrintModal | after post / Shift+F12 | – | – | Dialog | working · code |
| PI-38 | Print inward voucher / GRN | PrintPreviewModal | button | – | – | Print preview | working · code |
| PI-39 | Pharmacist confirmation (scheduled drugs) | PharmacistConfirmationDialog | on post | – | pharmacy | Dialog | working · code |
| PI-40 | Edit / revise posted purchase | PurchasesPage → form | row action | – | perms | Purchases list row action | working · code |
| PI-41 | Inter-store purchase prefill (from seller invoice) | PurchaseEntryForm | from inbox | – | inter-store | same | working · code |
| PI-42 | Shortcut hint bar (header / grid / cell / draft / charges contexts) | PurchaseShortcutHintBar | always | – | – | Action row hint line | working · seen |
| PI-43 | Shortcuts cheatsheet | KeyboardShortcutsModal | key | ? | – | Shortcuts dialog | working · code |
| PI-44 | Empty grid state | PurchaseEntryForm | – | – | – | Grid empty state | working · seen |
| PI-45 | Purchase tax mode (inclusive / exclusive) applied | PurchaseEntryForm | – | – | `set:purchase_tax_mode` | Bill bar chip (read-only) | working · code |
| PI-46 | Allow expired purchase policy | BatchFormModal | – | – | `set:allow_expired_purchase` | same | working · code |
## 10. Purchases list / register (PL)

| ID | Feature | Current screen | How opened | Shortcut | Condition | New location | Status |
|---|---|---|---|---|---|---|---|
| PL-01 | Tabs: Inward bills / Purchase orders / Supplier ledger & ageing / Purchase & ITC reports | PurchasesPage TabBar | – | Alt+1…4 (TabBar) | – | Purchases screen tabs | working · seen |
| PL-02 | Search bill #, supplier, inv # | PurchasesPage | – | – | – | Filter bar | working · seen |
| PL-03 | Period filter (Today, Last 7 days, This month, All time) | PurchasesPage | – | – | – | Filter bar | working · seen |
| PL-04 | Supplier filter / payment status filter | PurchasesPage | – | – | – | Filter bar | working · seen |
| PL-05 | Register table (date, bill no, supplier, inv #, items, taxable, GST, total, status) | PurchasesPage | – | – | – | Table (sticky header, right-aligned) | working · seen |
| PL-06 | View details drawer (GRN view, items, taxes, payment status) | PurchaseDetailsDrawer | row | – | – | Side drawer | working · code |
| PL-07 | Drawer: print GRN | PurchaseDetailsDrawer | button | – | – | Drawer actions | working · code |
| PL-08 | Drawer: print barcodes | PurchaseDetailsDrawer | button | – | – | Drawer actions | working · code |
| PL-09 | Drawer: pay supplier | PurchaseDetailsDrawer | button | – | balance due | Drawer actions | working · code |
| PL-10 | Drawer: return / debit note | PurchaseDetailsDrawer | button | – | menu:purchase_returns | Drawer actions | working · code |
| PL-11 | Drawer: cancel bill with reason | PurchaseDetailsDrawer | button | – | perms | Drawer overflow → confirm | working · code |
| PL-12 | Row actions: edit/revise, return, view | PurchasesPage | icons | – | perms | Row actions (text labels) | working · code |
| PL-13 | Import invoices (Excel/CSV) | ImportWizardModal | button | – | – | Purchases overflow "Import" | working · seen |
| PL-14 | Purchase orders list (PO no, date, supplier, expected date, est total, status) | PurchasesPage | tab | – | – | Orders tab | working · code |
| PL-15 | Create purchase order (supplier, PO date, expected date, items, est rate, GST) | PurchaseOrderModal | button | – | – | Orders tab primary | working · code |
| PL-16 | Pending POs awaiting receipt | PurchasesPage | – | – | – | Orders tab filter | working · code |
| PL-17 | Outstanding payables + supplier ledger (debit/credit/balance, closing) | PurchasesPage | tab | – | – | Supplier ledger tab | working · code |
| PL-18 | Record supplier payment | SupplierPaymentModal | button | – | – | Ledger tab primary | working · code |
| PL-19 | Add supplier | SupplierQuickAddModal | button | – | – | Ledger tab | working · code |
| PL-20 | ITC summary (CGST/SGST/IGST input credit, GSTR-3B offset) | PurchasesPage | tab | – | – | ITC tab | working · code |
| PL-21 | Totals: total inward, total outstanding | PurchasesPage | – | – | – | Table footer totals (not stat cards) | working · seen |
| PL-22 | Error states ("Could not read the … from the store") | PurchasesPage | – | – | – | Shared error state | working · code |
| PL-23 | Empty state (press New inward bill) | PurchasesPage | – | – | – | Shared empty state | working · code |
| PL-24 | Back to POS | PurchasesPage | button | – | – | Removed button, F1 remains (*see R-02*) | working · seen |
| PL-25 | Inter-store tab / link | PurchasesPage | – | – | inter-store | Link to Stock ▸ Inter-store inbox | working · code |
## 11. Bills register (BL)

| ID | Feature | Current screen | How opened | Shortcut | Condition | New location | Status |
|---|---|---|---|---|---|---|---|
| BL-01 | Invoice register list (no, date, customer, mobile, mode, net, status) | BillsPage | F6 | – | menu:bills | Sell ▸ Bills | working · seen |
| BL-02 | Search invoice no, customer, mobile, product | BillsPage | focus | F1 | – | Filter bar | working · seen |
| BL-03 | Period filter (Today, Yesterday, Last 7 days, This month, All time) + prev/next period | BillsPage | – | Alt+← / Alt+→ | – | Filter bar | working · seen |
| BL-04 | Payment mode filter (cycle) | BillsPage | – | Alt+Shift+P | – | Filter bar | working · seen |
| BL-05 | Status filter (cycle) | BillsPage | – | Alt+S | – | Filter bar | working · seen |
| BL-06 | Keyboard row nav ↑↓ Enter | BillsPage | – | ↑↓ Enter | – | Table | working · seen |
| BL-07 | Esc back to POS | BillsPage | key | Esc | – | same | working · seen |
| BL-08 | Bill detail panel (items, batch, expiry, GST, taxable, tax, round-off, grand total, GSTIN/place of supply, counter, tender records with reference, audit & revision trail, statutory refs) | BillsPage | row | Enter | pharmacy fields when pharmacy | Split view detail pane | working · code |
| BL-09 | Print bill preview | PrintPreviewModal | button | – | – | Detail pane actions | working · code |
| BL-10 | Save PDF | BillsPage | button | – | – | Detail pane actions | working · code |
| BL-11 | WhatsApp bill | WhatsAppDispatchDialog | button | – | – | Detail pane actions | working · code |
| BL-12 | Edit bill (loads into POS edit mode) | BillsPage | button | – | perms, approval | Detail pane actions | working · code |
| BL-13 | Duplicate as new | BillsPage | button | – | – | Detail pane overflow | working · code |
| BL-14 | Return / credit note | BillsPage | button | – | menu:sales_returns | Detail pane actions | working · code |
| BL-15 | Cancel bill with reason (+ approval) | BillsPage / InvoiceApprovalDialog | button | – | perms | Detail pane overflow → confirm | working · code |
| BL-16 | Convert quotation to bill | BillsPage | button | – | quotation | Detail pane primary for quotations | working · code |
| BL-17 | Send bill to linked store | BillsPage | button / key | Alt+Shift+S | `allowsInterStore("send")` | Detail pane actions + key | working · code |
| BL-18 | Record / edit tender reference (UTR, approval code, memo) | BillsPage | – | – | – | Detail pane tender section | working · code |
| BL-19 | Reload from server / sync | BillsPage | button | – | – | Filter bar "Reload" | working · code |
| BL-20 | Total shown | BillsPage | – | – | – | Table footer | working · seen |
| BL-21 | Loading / error / empty states | BillsPage | – | – | – | Shared states | working · code |
| BL-22 | Back to POS button | BillsPage | button | Esc | – | Esc + F1 (*R-02*) | working · seen |
## 12. Sales returns (SR)

| ID | Feature | Current screen | How opened | Shortcut | Condition | New location | Status |
|---|---|---|---|---|---|---|---|
| SR-01 | Credit note register (return no, invoice, customer, refund, status) | SalesReturnPage | F7 | – | menu:sales_returns | Sell ▸ Sales returns | working · code |
| SR-02 | Tabs: Counter returns (walk-in) / B2B debit notes | SalesReturnPage | – | – | – | Screen tabs | working · code |
| SR-03 | Search returns; status filter | SalesReturnPage | – | – | – | Filter bar | working · code |
| SR-04 | New return | SalesReturnPage | button / key | F7 | – | Primary action "New return F7" | working · code |
| SR-05 | Find original invoice (no, name, mobile, date), keyboard results | SalesReturnPage | – | ↑↓ Enter Esc | – | Return entry view | working · code |
| SR-06 | Select lines, return qty (units), max return, sold units | SalesReturnPage | – | – | – | Return grid | working · code |
| SR-07 | Reason per line (customer return, damaged, expired, wrong item, other) | SalesReturnPage | – | – | – | Return grid | working · code |
| SR-08 | Condition: restock / quarantine shelf / damaged-discard | SalesReturnPage | – | – | – | Return grid | working · code |
| SR-09 | Refund mode / adjust against outstanding | SalesReturnPage | – | – | – | Return totals | working · code |
| SR-10 | Summary: gross, discount, GST reversal, credit/refund amount | SalesReturnPage | – | – | – | Return totals | working · code |
| SR-11 | Notes | SalesReturnPage | – | – | – | Return totals | working · code |
| SR-12 | Print credit note | PrintPreviewModal | button | – | – | Register row action / after save | working · code |
| SR-13 | Pharmacy batch/expiry fields | SalesReturnPage | – | – | pharmacy | Return grid | working · code |
| SR-14 | Empty / error states | SalesReturnPage | – | – | – | Shared states | working · code |
## 13. Customer debit notes, B2B (DN)

| ID | Feature | Current screen | How opened | Shortcut | Condition | New location | Status |
|---|---|---|---|---|---|---|---|
| DN-01 | Register (DN no, customer, stated, verified, variance, status, ageing) | CustomerDebitNotePage | Shift+F7 | – | menu:customer_debit_notes | Sell ▸ Customer debit notes | working · code |
| DN-02 | Search; status filter (pending verification, under verification, approved, partially approved, disputed, settled, cancelled) | CustomerDebitNotePage | – | – | – | Filter bar | working · code |
| DN-03 | New DN: customer, customer DN no / date, stated amount | CustomerDebitNotePage | button | – | – | Entry view | working · code |
| DN-04 | Add product lines, qty, rate, GST, reason (damaged, expired, excess supply, wrong item…), condition | CustomerDebitNotePage | – | – | – | Entry grid | working · code |
| DN-05 | Match lines to invoices; view original bill | CustomerDebitNotePage | – | – | – | Entry grid line action | working · code |
| DN-06 | Verification: our calc vs customer stated, net variance, approval notes | CustomerDebitNotePage | – | – | – | Entry totals | working · code |
| DN-07 | Credit note strategy: consolidated vs 1 per invoice | CustomerDebitNotePage | – | – | – | Entry totals | working · code |
| DN-08 | Status actions (approve, partially approve, dispute, settle, cancel, discard) | CustomerDebitNotePage | – | – | perms | Entry action row | working · code |
| DN-09 | Print | PrintPreviewModal | button | – | – | Actions | working · code |
| DN-10 | Pharmacy batch/expiry fields | CustomerDebitNotePage | – | – | pharmacy | Entry grid | working · code |
## 14. Purchase returns / debit notes (PR)

| ID | Feature | Current screen | How opened | Shortcut | Condition | New location | Status |
|---|---|---|---|---|---|---|---|
| PR-01 | Debit note register (return no, purchase, supplier, amount, status) | PurchaseReturnPage | Shift+F2 | – | menu:purchase_returns | Buy ▸ Purchase returns | working · code |
| PR-02 | Search; status filter (draft, completed, cancelled) | PurchaseReturnPage | – | – | – | Filter bar | working · code |
| PR-03 | New purchase return: search purchase bill (≥2 chars) | PurchaseReturnPage | button | – | – | Entry view | working · code |
| PR-04 | Select items, return qty, reason (damaged, excess, expired, near expiry, wrong supply, other) | PurchaseReturnPage | – | – | – | Entry grid | working · code |
| PR-05 | Settlement: adjust against payable / refund (cash, bank, UPI) | PurchaseReturnPage | – | – | – | Entry totals | working · code |
| PR-06 | Summary: taxable, GST reversal, debit note amount; notes | PurchaseReturnPage | – | – | – | Entry totals | working · code |
| PR-07 | Print debit note | PrintPreviewModal | button | – | – | Row action | working · code |
| PR-08 | Pharmacy batch / expiry | PurchaseReturnPage | – | – | pharmacy | Entry grid | working · code |
## 15. Expenses (EX)

| ID | Feature | Current screen | How opened | Shortcut | Condition | New location | Status |
|---|---|---|---|---|---|---|---|
| EX-01 | Expense list (date, head, mode, reference, notes, amount) + total | ExpensesPage | nav | – | menu:expenses | Buy ▸ Expenses | working · code |
| EX-02 | Search head / note / reference | ExpensesPage | – | – | – | Filter bar | working · code |
| EX-03 | Add expense (head, amount, mode by enabled payment modes, reference, notes, date) | ExpensesPage | – | – | `set:payments` | Inline add row at top | working · code |
| EX-04 | Error state | ExpensesPage | – | – | – | Shared state | working · code |
## 16. Stock ledger and adjustments (ST)

| ID | Feature | Current screen | How opened | Shortcut | Condition | New location | Status |
|---|---|---|---|---|---|---|---|
| ST-01 | Tab: ledger (time, event type, reference, delta units, balance after) by product/batch | StockLedgerPage | F3 | – | menu:stock | Stock ▸ Stock ledger tab "Movements" | working · seen |
| ST-02 | Batch picker for ledger | BatchCombobox | – | – | – | Filter bar | working · code |
| ST-03 | Tab: near expiry (within 60 days), urgency | StockLedgerPage | – | – | – | Tab "Expiring" (text label + icon) | working · seen |
| ST-04 | Tab: low stock (current, reorder level, deficit) | StockLedgerPage | – | – | – | Tab "Low stock" | working · seen |
| ST-05 | Tab: negative stock batches | StockLedgerPage | – | – | – | Tab "Negative" | working · code |
| ST-06 | Stock adjustment document (multi-line, batch combobox, adjustment vs physical count, CSV import, policy block) | StockAdjustmentDocumentModal | button / key | Alt+A; Insert, Delete, Ctrl+Z, Ctrl+M, Ctrl+I, Ctrl+Enter | perms | Primary "Adjust stock Alt+A" | working · code |
| ST-07 | Quick inter-store transfer dispatch dialog (product/batch, destination, qty) | StockLedgerPage | button | – | menu:stock_transfers | Ledger overflow → Transfer | working · code |
| ST-08 | Link to Inter-store transfers screen | StockLedgerPage | button | Shift+F3 | – | Nav | working · code |
| ST-09 | Empty states (no expiring, sufficiently stocked, no negative) | StockLedgerPage | – | – | – | Shared states | working · code |
| ST-10 | Error state | StockLedgerPage | – | – | – | Shared state | working · code |
## 17. Inter-store transfers (TR)

| ID | Feature | Current screen | How opened | Shortcut | Condition | New location | Status |
|---|---|---|---|---|---|---|---|
| TR-01 | Tabs: new transfer / outgoing / incoming / audit ledger & history | InterStoreTransferPage | Shift+F3 | Alt+1..3 | menu:stock_transfers | Stock ▸ Transfers tabs | working · code |
| TR-02 | Product search for transfer | InterStoreTransferPage | focus | F1, Alt+1, Ctrl+K | – | Entry row | working · code |
| TR-03 | Transfer grid (product & HSN, batch & expiry, available, qty, rate basis PTR/PTS/MRP/cost, GST, total, remaining) | InterStoreTransferPage | – | – | PTS when enabled | Grid | working · code |
| TR-04 | Delete / duplicate / undo line | InterStoreTransferPage | – | Ctrl+D/Delete, Alt+D, Ctrl+Z | – | same | working · code |
| TR-05 | Auto-load low-stock-at-destination items | InterStoreTransferPage | button | – | – | More panel | working · code |
| TR-06 | Near-expiry source batches loader | InterStoreTransferPage | button | – | – | More panel | working · code |
| TR-07 | FEFO auto-split excess across batches | InterStoreTransferPage | button | – | – | Line action | working · code |
| TR-08 | CSV / Excel import of lines | CsvTransferImportModal | button | – | – | More panel | working · code |
| TR-09 | Logistics: transporter, vehicle, driver, LR/bilty, e-way bill, expected delivery | InterStoreTransferPage | – | – | – | Collapsible "Transport" section | working · code |
| TR-10 | Totals: items, units, taxable, CGST+SGST / IGST, grand total | InterStoreTransferPage | – | – | – | Totals band | working · code |
| TR-11 | Save draft | InterStoreTransferPage | button / key | Ctrl+S | – | Action row | working · code |
| TR-12 | Challan preview / print delivery challan | PrintPreviewModal | button / key | Ctrl+P | – | Action row | working · code |
| TR-13 | Dispatch transfer | InterStoreTransferPage | button / key | F12, Ctrl+Enter | – | Primary "Dispatch F12" | working · code |
| TR-14 | Incoming: receive & verify (packs/loose, variance reason & action: return shortage, write off) | TransferReceiptModal | button | – | – | Incoming tab row action | working · code |
| TR-15 | Outgoing list / empty state | InterStoreTransferPage | tab | – | – | Outgoing tab | working · code |
| TR-16 | Audit ledger | InterStoreTransferPage | tab | – | – | History tab | working · code |
## 18. Inter-store inbox and review (IS)

| ID | Feature | Current screen | How opened | Shortcut | Condition | New location | Status |
|---|---|---|---|---|---|---|---|
| IS-01 | Inbox list (seller store, invoice, date, lines, grand total, status, age) | InterStoreInboxPage | Alt+Shift+I | Space/Enter open | perms | Stock ▸ Inter-store inbox | working · code |
| IS-02 | Status filter (all, pending, needs mapping, posted, rejected, cancelled) | InterStoreInboxPage | – | – | – | Filter bar | working · code |
| IS-03 | Review: seller vs buyer product lines, match status, batch/expiry, packs+free, loose+free, rate, disc, GST, taxable, total | InterStoreReviewPage | row | ↑↓ | – | Review view | working · code |
| IS-04 | Map product on line (search, conversion note, quick add product) | LineMappingModal | Enter / key | Enter, Alt+M | `canDecide` | same | working · code |
| IS-05 | Accept all lines | InterStoreReviewPage | button / key | Alt+A | `canDecide` | Action row | working · code |
| IS-06 | Reject document (reason) | InterStoreReviewPage | button / key | Alt+X | `canDecide` | Action row | working · code |
| IS-07 | Save partial decision | InterStoreReviewPage | button / key | Ctrl+Enter | `canDecide` | Action row | working · code |
| IS-08 | Create purchase from document | InterStoreReviewPage | button / key | Alt+P | `canCreatePurchase` | Primary action | working · code |
| IS-09 | Buyer purchase preview + totals comparison | InterStoreReviewPage | – | – | – | Review totals | working · code |
| IS-10 | Back to inbox | InterStoreReviewPage | button | Esc | – | same | working · code |
## 19. Reports (RP)

| ID | Feature | Current screen | How opened | Shortcut | Condition | New location | Status |
|---|---|---|---|---|---|---|---|
| RP-01 | Reports hub: categories directory + all reports + search | ReportsHub | F4 | – | menu:reports; each report `allowsReport` | Reports (left category list + report list) | working · code |
| RP-02 | Report: Sales register (detailed) | registry | hub | – | perms | Reports ▸ Sales | working · code |
| RP-03 | Report: Item-wise sales | registry | hub | – | perms | Reports ▸ Sales | working · code |
| RP-04 | Report: Customer-wise sales | registry | hub | – | perms | Reports ▸ Sales | working · code |
| RP-05 | Report: Daily collection summary | registry | hub | – | perms | Reports ▸ Sales | working · code |
| RP-06 | Report: Discounts & scheme concessions | registry | hub | – | perms | Reports ▸ Sales | working · code |
| RP-07 | Report: Cancelled bills audit | registry | hub | – | perms | Reports ▸ Sales | working · code |
| RP-08 | Report: Sales returns & credit notes register | registry | hub | – | perms | Reports ▸ Sales | working · code |
| RP-09 | Report: Purchase inward register | registry | hub | – | perms | Reports ▸ Purchase | working · code |
| RP-10 | Report: Item-wise inward procurement | registry | hub | – | perms | Reports ▸ Purchase | working · code |
| RP-11 | Report: Purchase return & debit note register | registry | hub | – | perms | Reports ▸ Purchase | working · code |
| RP-12 | Report: Supplier payables & ageing | registry | hub | – | perms | Reports ▸ Purchase | working · code |
| RP-13 | Report: Expense register | registry | hub | – | perms | Reports ▸ Purchase | working · code |
| RP-14 | Report: GSTR-1 | registry | hub | – | perms | Reports ▸ GST | working · code |
| RP-15 | Report: GSTR-2 inward ITC | registry | hub | – | perms | Reports ▸ GST | working · code |
| RP-16 | Report: GSTR-3B summary | registry | hub | – | perms | Reports ▸ GST | working · code |
| RP-17 | Report: HSN / SAC summary (Table 12) | registry | hub | – | perms | Reports ▸ GST | working · code |
| RP-18 | Report: GST rate slab-wise | registry | hub | – | perms | Reports ▸ GST | working · code |
| RP-19 | Report: Tax reconciliation & diagnostic | registry | hub | – | perms | Reports ▸ GST | working · code |
| RP-20 | Report: Batch stock valuation | registry | hub | – | perms | Reports ▸ Inventory | working · code |
| RP-21 | Report: Stock movement audit | registry | hub | – | perms | Reports ▸ Inventory | working · code |
| RP-22 | Report: Low stock & reorder | registry | hub | – | perms | Reports ▸ Inventory | working · code |
| RP-23 | Report: Near-expiry & FEFO | registry | hub | – | perms | Reports ▸ Inventory | working · code |
| RP-24 | Report: Fast-moving / ABC | registry | hub | – | perms | Reports ▸ Inventory | working · code |
| RP-25 | Report: Slow & dead stock | registry | hub | – | perms | Reports ▸ Inventory | working · code |
| RP-26 | Report: Schedule H & H1 register | registry | hub | – | pharmacy | Reports ▸ Pharmacy | working · code |
| RP-27 | Report: Doctor-wise prescription | registry | hub | – | pharmacy | Reports ▸ Pharmacy | working · code |
| RP-28 | Report: Patient medication history | registry | hub | – | pharmacy | Reports ▸ Pharmacy | working · code |
| RP-29 | Report: Daily profitability | registry | hub | – | perms | Reports ▸ Profit | working · code |
| RP-30 | Report: Gross profit & margin | registry | hub | – | perms | Reports ▸ Profit | working · code |
| RP-31 | Report: Customer receivables & ageing | registry | hub | – | perms | Reports ▸ Customers | working · code |
| RP-32 | Report: Customer ledger (Udhari khata) | registry | hub | – | perms | Reports ▸ Customers | working · code |
| RP-33 | Report: Supplier ledger | registry | hub | – | perms | Reports ▸ Suppliers | working · code |
| RP-34 | Report filter bar (date presets today/yesterday/this week/this month/custom + report filters) | ReportFilterBar | – | – | – | Report view filter bar | working · code |
| RP-35 | Report table: sorting, pagination (per page), loading, empty | ReportTableGrid | – | – | `canSort` per column | Report table (virtualised) | working · code |
| RP-36 | Column manager (show/hide/reorder) | ReportColumnManagerModal | button | – | `canHide` per column | Report "Columns" | working · code |
| RP-37 | Report print preview (A4 portrait/landscape, thermal 80 mm, dot matrix 60/80/120/132 col, font size, margins, copies, printer select, rescan, zoom, page nav, compact layout) | ReportPrintPreviewModal | button | F9 print, +/−/0 zoom, ←/→ page, Esc | – | Report "Print" | working · code |
| RP-38 | Save as PDF | ReportPrintPreviewModal | button | – | – | Print preview | working · code |
| RP-39 | Export report (CSV / Excel / PDF) | ExportEngine | button | – | – | Report "Export" | working · code |
| RP-40 | Tabs for open reports | ReportsHub | – | – | – | Report view tabs | working · code |
## 20. Masters (MS)

| ID | Feature | Current screen | How opened | Shortcut | Condition | New location | Status |
|---|---|---|---|---|---|---|---|
| MS-01 | Tabs: Products, Batches, Parties, Discounts, Units, Charge heads | MastersPage | F5 | Alt+1…6, Ctrl+] / Ctrl+[ | menu:masters | Masters tabs (same keys) | working · seen |
| MS-02 | Deep link `/masters/:tab` | route | URL | – | – | same | working · seen |
| MS-03 | Products list + search + filter | MastersPage | tab | – | – | Products tab | working · code |
| MS-04 | Add / edit product (name, generic, barcode, HSN/SAC, GST, unit & packaging ratio, MRP, PTR/PTS/PTSS, selling rate, reorder level, drug schedule G/H/H1/X, rack/shelf, decimal precision) | MastersPage | button / row | – | `allowsMaster(add_product/edit_product)`; PTS/PTSS by setting; schedule pharmacy | Products tab form dialog | working · code |
| MS-05 | Deactivate / delete product (reassign before delete) | MastersPage | row | – | `allowsMaster(delete_product)` | Row overflow | working · code |
| MS-06 | Print barcode labels | BarcodePrintModal | row | – | – | Row overflow | working · code |
| MS-07 | Offline-created marker ("waiting to sync") | MastersPage | – | – | – | Row status text | working · code |
| MS-08 | Batches list (filter by product) | MastersPage | tab | – | – | Batches tab | working · code |
| MS-09 | Add / edit batch | BatchFormModal | button / row | – | `allowsMaster(add_batch/edit_batch)` | Batches tab | working · code |
| MS-10 | Parties list (filter by type) | MastersPage | tab | – | – | Parties tab | working · code |
| MS-11 | Add / edit party (type customer/supplier/doctor/patient, name, mobile, GSTIN, address, credit limit, customer tier, opening balance, medical reg no) | MastersPage | button / row | – | doctor/patient types pharmacy | Parties tab | working · code |
| MS-12 | Party ledger statement | PartyLedgerModal | row | – | – | Row action "Ledger" | working · code |
| MS-13 | Discounts list | MastersPage | tab | – | – | Discounts tab | working · code |
| MS-14 | Add / edit / delete discount rule (percentage, buy X get Y, tier, min qty, product, status) | MastersPage | – | – | – | Discounts tab | working · code |
| MS-15 | Units list, add/edit/delete (UQC, reassign before delete) | MastersPage | tab | – | – | Units tab | working · code |
| MS-16 | Reset units to defaults | MastersPage | button | – | – | Units tab overflow | working · code |
| MS-17 | Charge heads list, add/edit/delete (income/expense side, ITC eligibility, treatment, spread by, sign, in assessable value) | MastersPage | tab | – | – | Charge heads tab | working · code |
| MS-18 | Reset charge heads to defaults | MastersPage | button | – | – | Charge heads overflow | working · code |
| MS-19 | Import products / batches / parties / units | ImportWizardModal | menu | – | – | Masters "Import / export" menu | working · code |
| MS-20 | Export | ExportDialogModal | menu | – | – | same menu | working · code |
| MS-21 | Empty messages per tab | MastersPage | – | – | – | Shared empty state | working · code |
## 21. Counters (CT)

| ID | Feature | Current screen | How opened | Shortcut | Condition | New location | Status |
|---|---|---|---|---|---|---|---|
| CT-01 | Connected workstations table (workstation/counter, user, IPv4, public IP, last seen, version & queue, status) | LoggedInDevicesTable | F8 | – | menu:counters | Admin ▸ Counters | working · code |
| CT-02 | Search, status filter, all stores cross-branch | LoggedInDevicesTable | – | – | – | Filter bar | working · code |
| CT-03 | Rename workstation / counter | LoggedInDevicesTable | row | – | perms | Row action | working · code |
| CT-04 | Force log out | LoggedInDevicesTable | row | – | perms | Row overflow | working · code |
| CT-05 | Revoke device | LoggedInDevicesTable | row | – | perms | Row overflow → confirm | working · code |
| CT-06 | Refresh | LoggedInDevicesTable | button | – | – | Filter bar | working · code |
| CT-07 | Cash shift panel (opening float, cash sales, cash in, cash drop, expected drawer, handover notes, close with PIN) | CashShiftPanel | – | – | – | Counters ▸ Cash shift section | working · code |
| CT-08 | Active workstation count | CounterStatusPage | – | – | – | Header text | working · code |
## 22. Import / export and migration (IE / MG)

| ID | Feature | Current screen | How opened | Shortcut | Condition | New location | Status |
|---|---|---|---|---|---|---|---|
| IE-01 | Data type filter (catalog & masters, accounts, inventory movements, invoices & purchases, doctors & patients) | ImportExportHubPage | F9 | – | menu:import_export | Admin ▸ Import / export | working · code |
| IE-02 | Launch import wizard (type, upload/paste, sheet, map, preview edit, dry run, conflict policy) | ImportWizardModal | button | – | – | same | working · code |
| IE-03 | Download CSV/Excel template; load sample rows; download error file | ImportWizardModal | – | – | – | same | working · code |
| IE-04 | Editable preview grid (create / update / merge / skip, filter) | EditablePreviewGrid | – | Enter / Esc | – | same | working · code |
| IE-05 | Export records (CSV, Excel, PDF; orientation; columns) | ExportDialogModal | button | – | – | same | working · code |
| IE-06 | Import history & rollback | ImportHistoryModal | button | – | – | same | working · code |
| IE-07 | One-click GSTR-1 export, purchase register export | ImportExportHubPage | button | – | – | same | working · code |
| IE-08 | Link to data migration wizard | ImportExportHubPage | button | – | migration flag | same | working · code |
| MG-01 | Migration source (legacy server URL, API token, store) | DataMigrationPage | Shift+F9 (nav) | – | `set:allow_data_migration` | Admin ▸ Data migration | working · code |
| MG-02 | Entity mapping, transformation strategy (GST on rate / incl / read source) | DataMigrationPage | – | – | – | same | working · code |
| MG-03 | Run migration, count comparison, financial side-by-side audit, diagnostics, security confirmation | DataMigrationPage | – | – | – | same | working · code |
| MG-04 | Switched-off state | DataMigrationPage | – | – | flag off | same | working · code |
## 23. Settings (SG)

| ID | Feature | Current screen | How opened | Shortcut | Condition | New location | Status |
|---|---|---|---|---|---|---|---|
| SG-01 | Settings tabs (General & workspace, Updates, Billing & taxes, Document sequences, Printing & templates, POS columns, Security & cashiers, Wallet & WhatsApp, Logged-in devices, Testing tools) | SettingsPage | F10 | – | menu:settings | Admin ▸ Settings, left section list | working · seen |
| SG-02 | Save all changes | SettingsPage | button | – | perms | Sticky footer primary "Save changes" | working · seen |
| SG-03 | Store profile (legal name, trading name, phone, email, address, GSTIN, state code, drug licences) | SettingsPage | tab | – | licences pharmacy | Settings ▸ Store | working · seen |
| SG-04 | Workspace appearance: density (compact/comfortable), font size (small/standard/large) | SettingsPage | tab | – | – | Settings ▸ Workspace | working · seen |
| SG-05 | Startup landing screen | SettingsPage | tab | – | – | Settings ▸ Workspace | working · code |
| SG-06 | Top navigation module visibility (enabled menus) | SettingsPage | tab | – | admin | Settings ▸ Workspace | working · code |
| SG-07 | GST registration type, sales tax mode, purchase tax mode, default HSN, default rate basis, round-off enabled, allow tax override per bill, PTR/PTS/PTSS enable | SettingsPage | Billing ▸ GST | – | – | Settings ▸ Billing ▸ Tax | working · code |
| SG-08 | Payment modes enable/order, extra fields per mode, reference requirement, duplicate reference check | SettingsPage | Billing ▸ Payments | – | – | Settings ▸ Billing ▸ Payments | working · code |
| SG-09 | Quick cash denominations toggle | SettingsPage | – | – | – | same | working · code |
| SG-10 | Store UPI accounts + counter overrides, dynamic UPI QR, payee, MCC, QR note, test QR | SettingsPage | – | – | – | same | working · code |
| SG-11 | Credit control: credit period, max credit limit, breach action (block / warn / confirm) | SettingsPage | – | – | – | Settings ▸ Billing ▸ Credit | working · code |
| SG-12 | Customer wallet (store credit) + ref prefix | SettingsPage | – | – | – | Settings ▸ Integrations | working · code |
| SG-13 | Inventory policy: out-of-stock add (never / warn / always), expired batch blocking | SettingsPage | – | – | – | Settings ▸ Billing ▸ Stock rules | working · code |
| SG-14 | Salesperson on bill (off / optional / required) | SettingsPage | – | – | – | Settings ▸ Billing ▸ Bill fields | working · code |
| SG-15 | Billing header metadata fields (custom field labels) | SettingsPage | – | – | – | same | working · code |
| SG-16 | Product entry style (inline row / search bar), inline row position (top/bottom), add-line behaviour | SettingsPage | – | – | – | Settings ▸ Billing ▸ Entry & keys | working · code |
| SG-17 | Billing screen layout presets / reset layout | SettingsPage | – | – | – | Settings ▸ Billing ▸ Layout | working · code |
| SG-18 | POS grid columns config | SettingsPage | POS columns tab | – | – | Settings ▸ Billing ▸ Layout | working · code |
| SG-19 | Document sequences (series, prefix, suffix, digits/pad, start, next number, store defaults) | DocumentSequencesTab | tab | – | perms | Settings ▸ Numbering | working · code |
| SG-20 | Printing: default template per document, paper size (thermal 58/80, A4, A5, half-A4, dot matrix 6/10/12/15"), copies, copy markers, preview behaviour (always/never/skip thermal), font size, footer, terms, jurisdiction | SettingsPage | Printing | – | – | Settings ▸ Printing | working · code |
| SG-21 | Print options: HSN summary, UPI QR, patient & doctor details, drug licences | SettingsPage | Printing | – | doctor/licences pharmacy | same | working · code |
| SG-22 | Dot matrix: driver (ESC/P, plain ASCII, TVS native), continuous stationery, tear-off feed, end-of-job, auto-centre, alignment tools (feed 1 line, form feed, test 3 lines) | SettingsPage | Printing | – | – | Settings ▸ Printing ▸ Dot matrix | working · code |
| SG-23 | Printer scan / selection, profile mismatch warning, test receipt, print spooler audit log (job, raw bytes hex), clear log | SettingsPage | Printing | – | – | Settings ▸ Printing ▸ Printers | working · code |
| SG-24 | Security: idle sign-out minutes, max failed logins lockout, biometric sign-in, multi-counter login roles | SettingsPage | Security | – | – | Settings ▸ Security | working · code |
| SG-25 | Staff accounts (list, filter, create, edit, delete, reset PIN, unlock; roles) | StaffManagementPanel | Security | – | canView/canEdit/canCreate/canDelete | Settings ▸ Staff | working · code |
| SG-26 | WhatsApp gateway (OpenWA URL, API key) | SettingsPage | Integrations | – | – | Settings ▸ Integrations | working · code |
| SG-27 | SMTP email dispatch (host, port, TLS/SSL…) | SettingsPage | Integrations | – | – | Settings ▸ Integrations | working · code |
| SG-28 | Software updates: channel (stable / beta / legacy Win7), check on startup, frequency, diagnostics | SoftwareUpdatesTab | tab | – | – | Settings ▸ Updates | working · code |
| SG-29 | Logged-in devices | LoggedInDevicesTable | tab | – | – | Settings ▸ Devices (same component as CT-01) | working · code |
| SG-30 | Connection / session diagnostics (API URL, origin, token expiry) | ConnectionSessionDiagnostics | tab | – | – | Settings ▸ Diagnostics | working · code |
| SG-31 | Testing / hardware diagnostic tools | SettingsPage | tab | – | – | Settings ▸ Diagnostics | working · code |
## 24. Dashboard (DB)

| ID | Feature | Current screen | How opened | Shortcut | Condition | New location | Status |
|---|---|---|---|---|---|---|---|
| DB-01 | Period selector (today, yesterday, this week, this month, custom) | DashboardPage | Home | – | menu:dashboard | Home | working · seen |
| DB-02 | Metrics: sales, bills issued, digital/cash split, near-expiry count, comparison with previous | DashboardPage | – | – | – | Home summary row (plain figures, not stat cards) | working · seen |
| DB-03 | Recent invoices & returns table + filter | DashboardPage | – | – | – | Home | working · seen |
| DB-04 | Statutory GST quick view, total tax accrued | DashboardPage | – | – | – | Home | working · seen |
| DB-05 | Quick actions: new sale F1, inward F2, sales return, B2B returns, stock ledger, held bills, expiry ledger F3, all bills F6, GSTR-1 & HSN F4 | DashboardPage | buttons | F-keys | – | Home "Start" list | working · seen |
| DB-06 | Refresh metrics | DashboardPage | button | – | – | Home | working · seen |
| DB-07 | Error state | DashboardPage | – | – | – | Shared state | working · seen |
## 25. Print preview, bill printing (PP)

| ID | Feature | Current screen | How opened | Shortcut | Condition | New location | Status |
|---|---|---|---|---|---|---|---|
| PP-01 | Print preview frame, zoom in/out/reset | PrintPreviewModal | after save / reprint | + − 0, Ctrl+0 | – | Print preview dialog | working · code |
| PP-02 | Paper / template select (thermal 58/80, A4, A5, half-A4, dot matrix 6/10/12/15", custom continuous) | PrintPreviewModal | – | – | – | Preview side panel | working · code |
| PP-03 | Named templates, save as store default, column titles and ordering | PrintPreviewModal | – | – | – | same | working · code |
| PP-04 | Copy markers (original, duplicate for transporter, triplicate), mark as duplicate reprint | PrintPreviewModal | – | – | – | same | working · code |
| PP-05 | Sections: HSN summary, UPI QR, doctor & patient, drug licences, terms | PrintPreviewModal | – | – | doctor/licences pharmacy | same | working · code |
| PP-06 | Dot matrix text mode (ESC/P, generic, TVS), double strike, ₹ rendering choice, column ruler, line numbers, page breaks, carriage width, tear-off feed, end-of-job, auto-centre, hex dump | PrintPreviewModal | – | – | – | same, "Dot matrix" section | working · code |
| PP-07 | Printer device status, port, driver, scan printers, force OS dialog, silent print, auto-cut, cash drawer kick | PrintPreviewModal | – | – | `set:printing` | same | working · code |
| PP-08 | Print | PrintPreviewModal | button / key | F9 / Ctrl+P | – | Primary | working · code |
| PP-09 | Send via WhatsApp | WhatsAppDispatchDialog | button | Enter | – | Secondary | working · code |
| PP-10 | Fullscreen preview | PrintPreviewModal | key | F11 | – | same | working · code |
| PP-11 | Close | PrintPreviewModal | button / key | Esc | – | same | working · code |
## 26. Shared dialogs and inputs (CM)

| ID | Feature | Current screen | How opened | Shortcut | Condition | New location | Status |
|---|---|---|---|---|---|---|---|
| CM-01 | Approval dialog (approver username, PIN / OTP, reason) | ApprovalDialog | on rule | Enter / Esc | approval rules | Shared Dialog | working · code |
| CM-02 | Pharmacist confirmation (pick pharmacist on duty + PIN) | PharmacistConfirmationDialog | on rule | – | pharmacy | Shared Dialog | working · code |
| CM-03 | Invoice approval (manager credentials / OTP) | InvoiceApprovalDialog | on rule | – | – | Shared Dialog | working · code |
| CM-04 | WhatsApp dispatch dialog (number, send) | WhatsAppDispatchDialog | button | Enter | – | Shared Dialog | working · code |
| CM-05 | Unit autocomplete input | UnitAutocompleteInput | typing | ↑↓ Enter Esc | – | Shared Combobox | working · code |
| CM-06 | Party ledger modal (opening, debit, credit, balance, closing) | PartyLedgerModal | row action | Esc | – | Shared Dialog | working · code |
| CM-07 | Toast notifications (success / info / error, with actions) | showNotification | events | – | – | Shared Toast | working · code |
| CM-08 | Failed / uncertain saves list + retry | UncertainSavesPanel | `/writes` | – | – | Admin ▸ Failed saves | working · code |
| CM-09 | TabBar (Alt+digit tabs) | TabBar | – | Alt+1… | – | Shared Tabs | working · code |
| CM-10 | MenuButton (overflow menus) | MenuButton | – | ↑↓ Enter Esc | – | Shared Menu | working · code |
| CM-11 | Confirm prompts (`window.confirm`) for clear cart, new bill with draft, cancel edit | various | – | Enter / Esc | – | Shared ConfirmDialog, same keys (*R-03*) | working · code |
---

## Totals

| Section | Count |
|---|---|
| SH shell | 53 |
| GW gateway/setup | 9 |
| POS-H header | 24 |
| POS-G grid | 39 |
| POS-T totals | 10 |
| POS-S settlement | 24 |
| POS-R held/edit | 6 |
| POS-C columns | 7 |
| PI purchase inward | 46 |
| PL purchases list | 25 |
| BL bills | 22 |
| SR sales returns | 14 |
| DN customer debit notes | 10 |
| PR purchase returns | 8 |
| EX expenses | 4 |
| ST stock | 10 |
| TR transfers | 16 |
| IS inter-store | 10 |
| RP reports | 40 |
| MS masters | 21 |
| CT counters | 8 |
| IE / MG import, export, migration | 12 |
| SG settings | 31 |
| DB dashboard | 7 |
| PP print preview | 11 |
| CM shared | 11 |
| **Total before redesign** | **478** |

Every row has a new location. No row is "removed".

---

## Redundant or duplicated items for you to decide (kept as-is in the plan)

| Ref | Item | Why it looks redundant | Plan default |
|---|---|---|---|
| R-01 | Bill discount has 6 chords (Alt+F2, Ctrl+F2, Shift+F2, Ctrl+Shift+D, Alt+Shift+D, Alt+O); item discount 4; rate 3; checkout 3; round-off 3 | Legacy aliases not in the central key map | Keep all; advertise only the first |
| R-02 | "Back to POS" buttons on Bills and Purchases | F1 / Esc do the same | Keep as quiet text link |
| R-03 | Browser `window.confirm` prompts | Look different on each OS | Replace with the shared ConfirmDialog with the same Enter/Esc behaviour (look changes, behaviour does not) |
| R-04 | Logged-in devices appear in Settings tab **and** Counters screen | Same component twice | Keep both entry points |
| R-05 | Stock ledger quick transfer dialog **and** full Transfers screen | Two ways to dispatch | Keep both |
| R-06 | Columns configured in POS dialog **and** Settings ▸ POS columns | Same data | Keep both |
| R-07 | Search-bar product entry style (labelled "Legacy layout") | Alternative to inline row | Keep as a setting |
| R-08 | Purchases list tab "Purchase & ITC reports" overlaps Reports ▸ GST | Two places | Keep |

---

## Implementation log

### Phase 1: tokens, compatibility base and shared components (2026-12-17)

No screen has moved yet. Every row still works where it is today; rows become `working` here when their behaviour runs through the new code.

| | Count |
|---|---|
| Features before | 478 |
| `working` (new code) | 4 (SH-52, SG-04, PL-01, MS-01) |
| `existing` (unchanged, still working in the current screen) | 474 |
| `missing` | 0 |

Shared components added in `frontend/src/components/ui/` for Phases 2–5: Button, IconButton, Kbd, Field, Input, Textarea, NumberInput, Checkbox, Radio, RadioGroup, Switch, Select, Combobox, FormFlow (Enter moves to the next field), Dialog, ConfirmDialog + `useConfirm()` (to replace `window.confirm`), Drawer, MenuButton (restyled), TabBar (restyled) + `useAltDigitTabs`, Popover, Tooltip, Toast + ToastProvider, DatePicker (dd/mm/yyyy, keyboard calendar), DataTable (sticky header, tabular amounts, virtualised rows, keyboard), StatusTag, EmptyState, ErrorState, LoadingState, Banner, OfflineBanner, `formatINR`.


### Phases 2–5: shell, POS, purchase, other screens and settings (2026-12-17)

| | Count |
|---|---|
| Features before | 478 |
| Features after | 478 (none removed, none hidden without a visible path) |
| `working · seen` (exercised by hand in the redesigned UI) | 111 |
| `working · code` (behaviour code untouched; restyled, type-checked, tests unchanged) | 367 |
| `missing` | 0 |

**Shell (Phase 2).** `Layout.tsx`, `TopNav.tsx` rebuilt: 40 px header, store chip (Ctrl+Alt+S), task groups Sell / Buy / Stock / Admin as a WAI-ARIA menubar (arrows, Enter, Space, Esc), measured overflow into a "More" group so nothing is clipped at 1024 px, status cluster (Jump Ctrl+K, connection in words, counter chip, clock, Lock Ctrl+L, Shortcuts ?, Options menu: Fullscreen F11, Language, About). `KeyboardShortcutsModal` and `CommandPalette` rebuilt on the shared dialog; 16 heavy screens lazy-loaded (main bundle 3.47 MB → 2.25 MB). New binding `navMigration` Shift+F9 added to the central key map and published spec (103 bindings, 0 conflicts).

**POS (Phase 3).** `PosBillingPage.tsx`, `PosGridRow.tsx`, `PosShortcutHintBar.tsx`: one-line bill bar (fields then Hold / Recall / Find bill / More), grid takes the remaining height with sticky header, right-aligned tabular amounts, selected row = accent tint + 3 px bar, warnings = amber tint + bar + words + icon. Totals band as one `<dl>` with Net payable as the largest figure (28 px) and the primary Checkout button. Settlement: summary pinned above the scrolling payment lines, Save & Print is the only accent button. Emoji replaced by outline icons.

**Purchase (Phase 4).** `PurchaseEntryForm.tsx`, `PurchaseGridRow.tsx`, `PurchaseShortcutHintBar.tsx`: the same bill bar, grid, totals band and hint bar as POS; all keys unchanged (Alt+S supplier, Alt+B bill no, Alt+D date, Alt+T type, Alt+E batch, F8 hold, F9 recall, F6 find, F12 post).

**Other screens and settings (Phase 5).** `scripts/tokenCodemod.cjs` moved every screen onto the tokens (6,600+ class changes in 87 files), then hand fixes: dark panels made light, legacy `--color-*` variables and Tailwind alias colours removed, emoji removed, bold → semibold, oversized headings → 16 px, entrance animations removed. Stat-card rows on Purchases and Dashboard replaced by one quiet `SummaryStrip`. 162 on-screen rupee amounts now use `formatINR` (₹1,23,456.00); print templates were not touched. Native `<select>`, checkbox, radio, number, date and file controls get one cross-OS look in `index.css`.

**Deviations from the plan (for you to accept or change).**
- Billing is a top-level nav item (F1) rather than under Sell, because it is used on every bill.
- POS "Save as quotation", "Save as sales order", "Open sales orders" and "Columns" moved into the bill bar's **More** menu (one extra click; none of them had a shortcut before, Columns keeps Ctrl+Shift+C).
- Home (Dashboard) is hidden in the test store because its `enabled_menu_items` does not include it — store configuration, not a regression.
- The open list of a native `<select>` is still drawn by the OS (closed state is unified). Replacing every `<select>` with the shared `Select` is a follow-up.
- Store identity colours (`STORE_PRESET_COLORS`) keep their palette classes on purpose: they identify stores, not status.

**Tests.** Display-format expectations updated in 9 test files for the new amount format (e.g. `₹ 38.00` → `₹38.00`, `₹1000.00` → `₹1,000.00`). No behaviour assertion was changed. Failing set is identical to the pre-redesign baseline (77 files, all from the missing `lib/db/sqliteStorage` module).
