# Store-level and counter-level permissions — plan (awaiting approval)

## 1. What exists today

| Layer | Where it lives | Admin UI today |
|---|---|---|
| Store modules (`enabled_menu_items`, 16 screens) | `stores.enabled_menu_items` | Menu & Feature Control |
| Store feature switches (11 flags) | `stores.feature_flags` | Menu & Feature Control (8 of 11 shown) |
| Counter permission document (`CounterProfile`, ~20 controls) | `counters.permission_profile`, enforced on the server by `CounterActionRegistry` + `CounterProfilePolicy` | **Only** the 5 Masters switches (Counters → permissions) and the approval thresholds (Counters → Approval rules). Devices page still writes 4 legacy `role_profile` flags. |
| Profile templates (`permission_profile_templates`, one default per store) | backend only | **None** |
| Per-user role permissions (`PermissionMap`) | `users.permissions` | Users → PermissionMatrix (out of scope here) |

So most counter controls are already enforced by the server but cannot be set from the admin panel, and there is **no store-level ceiling**: a store can only hide a whole screen, not, say, "no counter in this branch may cancel bills" or "no discount above 15%".

## 2. The model

```
effective permission at a till  =  store policy  ∩  counter profile
```

- **Store policy (new)** — one document per store using the *same keys* as the counter profile. Each switch is the ceiling: off at store level means off at every counter, whatever the counter says. Numeric limits (max discount %, approval thresholds, edit window) act as the strictest value: the counter gets the tighter of the two.
- **Store default counter profile** — the existing default template; every new counter starts from it, and "Apply to all counters" pushes it.
- **Counter profile (existing)** — narrows further, per counter.
- Server computes the effective document (`CounterProfile::effective($store, $counter)`); the policy check, `/counter/context` and the till payload all use it, so the till never has to intersect anything itself.
- The admin UI shows, on each counter switch, when the store has locked it ("Locked by store policy").

## 3. Permission catalogue

Legend — **S**: settable at store level, **C**: settable at counter level. Status: ✅ enforced on server already (needs UI only) · 🆕 new key (server + till + UI).

### 3.1 Screens / modules
| Permission | S | C | Status |
|---|:-:|:-:|---|
| Dashboard, POS, Bills, Sales returns, Customer debit notes, Purchases, Purchase returns, Expenses, Stock, Stock transfers, Inter-store, Reports, Masters, Import/Export, Data migration, Settings, Counters/Staff (17 screens) | ✓ | ✓ | ✅ |

### 3.2 Billing (POS)
| Permission | S | C | Status |
|---|:-:|:-:|---|
| Save bill | ✓ | ✓ | ✅ |
| Hold / recall bill | ✓ | ✓ | 🆕 (today rides on POS screen) |
| Quotations | ✓ | ✓ | 🆕 split from POS |
| Sales orders | ✓ | ✓ | 🆕 split from Bills |
| Line discount allowed | ✓ | ✓ | ✅ (store flag `allow_custom_discounts`) → folded into policy |
| Bill discount allowed | ✓ | ✓ | 🆕 |
| Max discount % / max discount amount | ✓ | ✓ | ✅ |
| Discount approval above % | ✓ | ✓ | ✅ |
| Change selling price | ✓ | ✓ | ✅ |
| Price-change approval above % | ✓ | ✓ | ✅ |
| Sell below cost/purchase rate | ✓ | ✓ | 🆕 |
| Sell above MRP | ✓ | — | ✅ (store flag `enforce_mrp_capping`) |
| Sell beyond stock / approval | ✓ | ✓ | ✅ |
| Change round-off | ✓ | ✓ | 🆕 |
| Remove line / clear cart after scan | ✓ | ✓ | 🆕 |
| Backdate bill | ✓ | ✓ | 🆕 |
| Choose price list | ✓ | ✓ | 🆕 |
| Payment modes allowed (cash, UPI, card, credit, wallet, gift card) | ✓ | ✓ | ✅ (wallet/gift card added to list) |
| Credit sale to customer beyond limit | ✓ | ✓ | 🆕 (credit-control override) |
| Add / edit customers | ✓ | ✓ | 🆕 split from POS |
| Redeem loyalty points | ✓ | ✓ | 🆕 split from POS |
| Apply coupons | ✓ | ✓ | 🆕 |
| Issue / redeem gift cards | ✓ | ✓ | 🆕 |
| Quick product edit (Alt+E) | ✓ | ✓ | 🆕 |
| Edit stock qty from billing screen | ✓ | ✓ | ✅ (store flag `allow_pos_stock_edit`) → also per counter |
| Offline billing | ✓ | ✓ | ✅ store flag → also per counter |
| Schedule H without doctor | ✓ | — | ✅ (store flag) |

### 3.3 Issued bills
| Permission | S | C | Status |
|---|:-:|:-:|---|
| View bills | ✓ | ✓ | ✅ |
| Edit bill / approval / edit window (days) | ✓ | ✓ | ✅ |
| Cancel bill / approval | ✓ | ✓ | ✅ |
| Reprint bill | ✓ | ✓ | 🆕 |
| Share bill (WhatsApp / e-mail) | ✓ | ✓ | 🆕 |
| Send bill to linked store | ✓ | ✓ | ✅ |
| Receive customer payments | ✓ | ✓ | 🆕 split from Bills |
| Run day close | ✓ | ✓ | 🆕 split from Bills |

### 3.4 Returns
| Permission | S | C | Status |
|---|:-:|:-:|---|
| Sales return / approval value limit | ✓ | ✓ | ✅ |
| Return without original bill | ✓ | ✓ | 🆕 |
| Refund in cash (vs credit note only) | ✓ | ✓ | 🆕 |
| Customer debit notes | ✓ | ✓ | ✅ (screen) |
| Purchase return | ✓ | ✓ | ✅ |

### 3.5 Purchases
| Permission | S | C | Status |
|---|:-:|:-:|---|
| View purchases | ✓ | ✓ | ✅ |
| Enter purchase | ✓ | ✓ | ✅ |
| Edit / delete purchase | ✓ | ✓ | 🆕 |
| Supplier payments | ✓ | ✓ | 🆕 split from Purchases |

### 3.6 Stock & transfers
| Permission | S | C | Status |
|---|:-:|:-:|---|
| View stock | ✓ | ✓ | ✅ |
| Stock adjustment / approval above qty | ✓ | ✓ | ✅ |
| Transfer dispatch / receive | ✓ | ✓ | ✅ |
| Inter-store send / map products / accept | ✓ | ✓ | ✅ |
| See cost price, margin & stock value | ✓ | ✓ | 🆕 |

### 3.7 Masters
| Permission | S | C | Status |
|---|:-:|:-:|---|
| Add / edit / delete product | ✓ | ✓ | ✅ |
| Add / edit batch | ✓ | ✓ | ✅ |
| Delete batch | ✓ | ✓ | 🆕 |
| Change MRP / selling rate in masters | ✓ | ✓ | 🆕 |
| Add / edit / delete customers & suppliers | ✓ | ✓ | 🆕 |
| Manage salespeople | ✓ | ✓ | ✅ |
| Manage till staff | ✓ | ✓ | ✅ (Counters screen) |
| Import / export data | ✓ | ✓ | ✅ (screen) |
| Data migration | ✓ | ✓ | ✅ (store flag + screen) |

### 3.8 Cash & shift
| Permission | S | C | Status |
|---|:-:|:-:|---|
| Cash drawer, open/close shift | ✓ | ✓ | ✅ |
| Cash in / cash out (float, drop) | ✓ | ✓ | 🆕 split from drawer |
| Record expenses | ✓ | ✓ | ✅ |
| See expected cash at close (off = blind close) | ✓ | ✓ | 🆕 |

### 3.9 Reports
| Permission | S | C | Status |
|---|:-:|:-:|---|
| Which reports are visible (pick list, or all) | ✓ | ✓ | ✅ |
| Export / print reports | ✓ | ✓ | 🆕 |
| Profit & cost columns in reports | ✓ | ✓ | 🆕 (same key as 3.6) |

### 3.10 Settings, printing & approvals
| Permission | S | C | Status |
|---|:-:|:-:|---|
| Settings the counter may change (printer, paper size, payment modes, language, theme, cart, counter code display) | ✓ | ✓ | ✅ |
| Printer profile, paper sizes, default | — | ✓ | ✅ |
| Approval methods allowed (approver PIN, one-time PIN, salesperson PIN, remote) | ✓ | ✓ | ✅ |
| Dark mode allowed | ✓ | — | ✅ store flag |

Store-only switches that stay in Menu & Feature Control: thermal auto-print, GSTR-1 auto push, sync protocol v2, branch data ownership.

## 4. Admin panel screens

1. **Stores → (store) → Permissions** (new tab, also reachable from Menu & Feature Control): the store policy, grouped as §3, each group collapsible, with search, "Reset to defaults", and a "Default for new counters" section that edits the default template.
2. **Counters → Permissions** (replaces today's Masters-only dialog): same groups; switches the store has locked show as disabled with "Locked by store"; numeric fields show the store ceiling. Buttons: *Copy from counter…*, *Apply template…*, *Save as template*, *Apply to all counters of this store*.
3. **Counters → Approval rules** — kept, moved into the same editor as its own tab.
4. **Devices page** — the 4 legacy checkboxes removed and replaced with a link to the counter's Permissions (they only fed `role_profile`, which the profile already supersedes).
5. **Templates** (small list inside the store Permissions tab): create, rename, delete, set default.
6. Every save writes an audit entry with the before/after diff (existing audit log).

## 5. Implementation phases

1. **Backend — store policy & effective profile**: migration `stores.permission_policy` (JSON, nullable = everything allowed); `StorePermissionPolicy` normaliser sharing `CounterProfile`'s key table; `CounterProfile::effective()`; `CounterProfilePolicy`, counter context and till settings payload switch to the effective document; admin endpoints `GET/PUT /admin/stores/{id}/permission-policy`, template CRUD + apply.
2. **Backend — new keys** (the 🆕 rows): extend `CounterProfile` keys/defaults (defaults = today's behaviour, so nothing tightens on upgrade), add actions/routes to `CounterActionRegistry`, enforce in the relevant controllers.
3. **Till (frontend)**: read the new keys from the counter context, hide/disable the matching buttons and shortcuts, keep server refusal as the backstop.
4. **Admin panel**: screens in §4.
5. **Tests**: PHP feature tests per group (store off beats counter on; tighter limit wins; legacy profiles read unchanged), run on MySQL as well as SQLite; DOM tests for both editors; till tests for hidden controls.
6. **Docs**: update `SCREENS_PERMISSIONS_MATRIX.md` and CHANGELOG.

## 6. Decisions for you

1. **Store level = ceiling** (counter can only narrow) — recommended — or store level = default only (counter may override upward)?
2. Include all 🆕 permissions now, or ship phase 1 + UI for the ✅ ones first and add the 🆕 ones in a second release?
3. Where to build it: `feat/ui-redesign` has uncommitted till changes; I'd build this on a new branch off `main` in its own worktree so the two don't mix.
