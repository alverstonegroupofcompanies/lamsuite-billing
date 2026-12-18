# LamSuite Billing UI redesign: audit, directions and plan (Step 1)

Branch: `feat/ui-redesign`, cut from `6f819be` (v3.2.19). No app code has changed.
The uncommitted restyle that was on `main` was stashed as `stash@{0}` ("pre-redesign restyle (uncommitted, 2026-12-17 03:41)").

Companion files:
- `docs/ui-feature-inventory.md`: 478 features, each with an ID, current location, how it opens, its shortcut, its condition and its **new location**.
- `docs/ui-redesign/mockups/direction-a-ledger.html`: POS billing mockup at 1366×768, Direction A.
- `docs/ui-redesign/mockups/direction-b-slip.html`: POS billing mockup at 1366×768, Direction B.
- `docs/ui-redesign/mockups/fonts/`: bundled WOFF2 files (SIL OFL). No CDN.

---

## 1. Current UI stack

| Part | Version (installed) | Notes |
|---|---|---|
| Tauri (Rust + CLI + `@tauri-apps/api`) | 1.x / cli 1.6.3 / api 1.6.0 | Tauri v1 |
| React / React DOM | 19.3.0 | |
| React Router | 7.18.4 | `BrowserRouter`, 20 routes |
| TypeScript | 5.9.3 | `tsc` target ES2022 (type check only, `noEmit`) |
| Vite / plugin-react | 6.4.3 / 4.7.0 | **No `build.target` set** |
| Tailwind CSS | **3.4.19 (v3)** | `darkMode: "class"`. Not on v4. Stays on v3. |
| PostCSS / Autoprefixer | 8.5 / 10.6.1 | **No browserslist**, so Autoprefixer uses its defaults |
| Icons | lucide-react 0.475 | One outline set, bundled. Kept. |
| Fonts | @fontsource Manrope 400–700, IBM Plex Mono 400–700 | Bundled. **No Malayalam font bundled.** |
| PDF / capture | jspdf 4.2.1, jspdf-autotable 5, html2canvas 1.4.1 | |
| Tests | Vitest 3, Testing Library, jsdom | About 180 test files |
| Size | 556 TS/TSX files, about 161k lines | `PosBillingPage.tsx` alone is 6,292 lines |
| Dark theme | Turned off product-wide in `workspaceThemeService.ts` | No dark theme to preserve. Tokens will allow one later. |

### WebView2 install mode
- **Modern Windows build** (`tauri.conf.json`): `webviewInstallMode: downloadBootstrapper`. The installer needs internet access to fetch the Evergreen runtime. On Windows 10 and 11 the runtime updates itself.
- **Legacy Windows 7/8/8.1 build** (`tauri.legacy.conf.json`): `webviewInstallMode: fixedRuntime` with **WebView2 109** bundled for x64 and x86. It ships with a Win7 import shim. This matches the Chromium 109 limit.
- macOS uses WKWebView (Safari 15 floor on macOS 10.15 with updates; older 10.15 point releases may run Safari 14 WebKit, see C-09). Linux uses WebKitGTK at whatever version the distribution ships.

## 2. Compatibility findings (Chromium 109 / Safari 15 / WebKitGTK)

I checked these with a real production build using `build.target = ['chrome109','safari15']` (output in scratch, not committed) and a scan of the source.

| ID | Finding | Effect | Fix in Phase 1 |
|---|---|---|---|
| C-01 | `vite.config.ts` has no `build.target`. Vite 6's default is `chrome107/edge107/firefox104/safari16`. | Safari 15 output is not guaranteed. The build happens to pass today. | Set `build.target` and `build.cssTarget` to `['chrome109','safari15']` |
| C-02 | No browserslist. Autoprefixer runs on its default query. | Prefixes do not match the targets. | Add `"browserslist": ["chrome >= 109", "safari >= 15"]` to `package.json` |
| C-03 | **`Array.prototype.at`** appears 4 times in the built main chunk, from an APNG/PNG decoder pulled in by the PDF stack. | Breaks PNG decoding on **Safari 15.0–15.3** (`.at` arrived in 15.4). Fine on Chromium 109. | Add a small `Array/String/TypedArray.prototype.at` polyfill in `main.tsx` |
| C-04 | `Object.hasOwn` in the built output | Already wrapped in a fallback (`Object.hasOwn \|\| …`) | None |
| C-05 | **`:focus-visible`** is used 23 times in source and 6 times in built CSS | Safari 15.0–15.3 has no `:focus-visible`, so those elements show **no focus ring**. That fails the "focus always visible" requirement. | Base the focus ring on `:focus` and hide it only under `:focus:not(:focus-visible)`, which degrades safely |
| C-06 | `backdrop-blur` / `backdrop-filter` is used 17 times (3 rules in built CSS). `backdrop-blur-xs` is a Tailwind **v4** class name, so it does nothing on v3. | GPU cost on old PCs and banned by the brief | Remove it. Use a solid scrim. |
| C-07 | The `dvh` unit is used twice in source. Tailwind did not generate it, so it is dropped. | Safari 15.0–15.3 does not support `dvh` | Use `vh` only |
| C-08 | `crypto.randomUUID`, `requestIdleCallback` and `showSaveFilePicker` | All feature-checked with fallbacks | None. Keep the guards. |
| C-09 | macOS 10.15 can run Safari 14.x WebKit if it has not been updated | Below the agreed limit | Document "macOS 10.15 with Safari 15 updates" in the test checklist |
| C-10 | No Malayalam font bundled. It relies on the OS: Kartika on Windows 7, Nirmala UI on Windows 10, Malayalam MN on macOS, and whatever Linux has. | Malayalam looks different on each OS and may be missing on Linux | Bundle **Noto Sans Malayalam** 400/600 (Malayalam subset, about 60 KB) |
| C-11 | ₹ (U+20B9) is in the fonts' **latin-ext** subset. The full Fontsource CSS imports cover it today. | The rupee sign would fall back if the subset were trimmed | Always import latin + latin-ext |
| C-12 | Tauri window is 1280×800 with **no `minWidth`/`minHeight`** | The window can be shrunk below the 1024×768 design floor | Set `minWidth: 1024, minHeight: 700` in both Tauri configs (UI config only) |
| C-13 | Native `window.confirm` dialogs (clear cart, new bill with a pending line, cancel edit) | They look different on each OS and on WebKitGTK | Shared `ConfirmDialog` with the same Enter/Esc keys |
| C-14 | Native `<select>` elements in settlement, settings and lists | Look differs on each OS | Shared `Select` component, styled with `appearance: none` (Chromium 84+, Safari 15.4+, so it needs the `-webkit-appearance` prefix that Autoprefixer adds) |
| C-15 | Lists are not virtualised (bills register, masters products and batches, stock ledger, transfers). The reports grid paginates. | Slow with thousands of rows on low-power PCs | A small in-house windowed-rows hook. No new dependency. |
| C-16 | Main JS chunk is over 500 kB minified | Slower cold start on old PCs | Lazy-load Reports, Settings, Masters, Migration and Import/Export routes in Phase 2 |

None of the banned features (CSS nesting, `oklch`, `color-mix`, subgrid, container queries, Popover API, anchor positioning, View Transitions, `@starting-style`, `text-wrap: balance`) appear in the source or the built CSS.

## 3. Main UX problems, screen by screen

**Shell and global**
- G-1. Nine top-level nav entries plus three groups, and each module has its own title bar. Tasks are not grouped. Expenses and Masters sit beside Reports with no logic.
- G-2. Shortcut labels are wrong in places:
  - The Dashboard tooltip says "Home / Ctrl+D", but Ctrl+D deletes a POS line.
  - The nav shows **Shift+F9** for Data migration, but no handler exists.
  - `Shift+/` ("openHelp") is in the key map but has no global handler. Only POS and Purchase answer `?`.
  - Transfers takes **Ctrl+K** for its own search, so the command palette does not open there. The Reports search placeholder also says Ctrl+K.
  - The Purchase drafts dialog says "Save a draft anytime using **F4**". The real key is **F8**, and that button is labelled "Hold (F8)".
- G-3. The type scale is too fine: hard-coded 10, 11, 12, 13, 14 and 16 px plus many all-caps tracked labels. Hierarchy comes from colour and boxes instead of size and weight.
- G-4. Decoration: backdrop blur, gradient/stat cards on Dashboard and Purchases, bordered boxes inside boxes.
- G-5. Marketing and test text in working screens, for example "LamSuite Pluggable Intelligence", "Instant Tally-Style Company Switch", "Purchase Operations & Inward Stock" and "Raw Spooler Hex Dump Inspection".
- G-6. Native confirm dialogs and native selects (C-13, C-14).

**POS billing**
- P-1. The header holds up to 7 fields plus 7 buttons (Columns, Find bill, Hold, Save quote, Save order, Open orders, Recall), all at the same visual weight. The primary action sits in the footer with the same visual weight as "+ Bill Disc".
- P-2. Hidden alias chords: bill discount has 6, item discount 4, rate 3, checkout 3. They are not discoverable and risk clashes.
- P-3. The settlement dialog stacks payment lines, denominations, extra fields, UPI QR, coupons, loyalty, credit check, print format, WhatsApp and email in one scroll. At 768 px height the Save & print button can fall below the fold.
- P-4. Two hint systems compete: the placeholder "[F1]" text and the hint bar.
- P-5. Totals use 11 px upper-case labels. The grand total is not clearly the largest figure on screen.
- P-6. Status is partly shown by colour (row tints, amber text) without a word or icon.

**Purchase inward**
- PI-1. It uses a different row component and different spacing from POS, although the work is the same.
- PI-2. Key meanings differ from POS, which is valid but undocumented on screen. For example, Ctrl+N is quick-add product (new bill in POS), Alt+D is bill date (doctor in POS), and Alt+S is supplier (salesperson in POS).
- PI-3. The drafts label and key mismatch (see G-2).

**Lists (Bills, Purchases, Returns, Debit notes, Expenses)**
- L-1. Each list has its own filter bar layout, period chips and table style. Tables are not virtualised.
- L-2. "Back to POS" buttons duplicate F1/Esc. Stat-card summaries sit above working tables.

**Settings.** One 3,400-line page with 10 tabs. Diagnostic and test tools sit next to store profile settings, and labels are long and technical.

**Masters.** Six tabs work, but every tab hand-builds its own form and table.

**Reports.** The hub works. Its heading copy is marketing-like, and the print preview duplicates controls that also live in Settings.

## 4. Two design directions

Both directions share these:
- The information architecture in the inventory §0.
- Every shortcut, all store-type, setting and permission conditions, and a 4 px spacing scale.
- One 4 px radius, shadows only on dialogs and dropdowns, light theme first, CSS custom properties as tokens.
- Status in green, amber and red only, always paired with a word and an icon.

They differ in shell, typeface, density and where the bill details sit.

### Direction A: "Ledger" (recommended)

The current top bar is replaced by one quiet 40 px bar. The billing screen reads like a ruled bill book: the bill details are one line above the grid, and the totals and Settle sit in a band at the bottom. The grid uses the full screen width.

```
┌ store chip │ Home  Sell▾  Buy▾  Stock▾  Reports  Masters  Admin▾ ───── Jump Ctrl K  Counter  Connected  11:42  Lock ┐
├ SB/26-27/04812 │ Customer Alt C │ Mobile Alt M │ Doctor Alt D │ Patient Alt P │ Salesperson Alt S │ GST incl │ More Ctrl . ┤
│ #  Item                        Batch    Expiry        Qty   MRP    Rate   Disc%  GST%   Amount                    │
│ …grid, entry row pinned at bottom (or top, per setting)…                                                         │
├ Items  Subtotal  Item disc  Bill disc Alt F2  Round-off Alt R  GST incl      │ Grand total  ₹1,321.00  [Settle F12] ┤
└ Hold Alt H  Recall Alt L (2)  Find bill F6  New bill Ctrl N  Shortcuts ?          Line 2: Alt E  Alt I  F3  Del    ┘
```

| Token | Hex | Use |
|---|---|---|
| `--canvas` | `#F2F3F5` | App background, action row |
| `--surface` | `#FFFFFF` | Bars, grid, dialogs |
| `--line` / `--line-soft` | `#D8DCE2` / `#ECEEF1` | Section rules / row rules |
| `--ink` | `#151A22` | Text (17.5:1 on white) |
| `--ink-2` | `#485160` | Labels (8.0:1) |
| `--ink-3` | `#5F6877` | Hints (5.6:1 on white, 5.1:1 on canvas) |
| `--accent` | `#1F4FD1` | Primary action, focus, selection bar (6.8:1 against white either way) |
| `--accent-soft` | `#EAF0FD` | Selected row |
| `--ok` / bg | `#1B7A3A` / `#E6F4EA` | Status only (4.8:1 on its bg) |
| `--warn` / bg | `#8A5600` / `#FDF2DA` | Status only (5.5:1 on its bg) |
| `--danger` / bg | `#B42318` / `#FDECEA` | Status only (5.8:1 on its bg) |

The accent is "ballpoint blue", the ink colour of the duplicate bill books and stamped receipts at the counter. It is not green, so it never competes with the status colours.

- **Type:** IBM Plex Sans 400/500/600, with Noto Sans Malayalam as the fallback. Its figures are **tabular by default** (all digits 600 units wide; I checked the font file), so amounts line up with no feature switch on any WebView. The ₹ sign is in its latin-ext subset. Sizes: 12 / 13 / 14 / 16 / 28 px. The 28 px size is the grand total only.
- **Spacing:** 4 / 8 / 12 / 16 / 24.
- **Density:** 30 px rows (compact 26 px, comfortable 34 px via the existing density setting).
- **Grid at 1366×768:** about 18 rows visible. At 1024×768 the grid gets the full 1024 px, so every pharmacy column fits.

### Direction B: "Counter slip"

A dark, labelled 76 px rail replaces the top bar. The bill details and totals move into a 304 px "slip" column on the right that reads like the printed receipt, with the grand total and Settle at its foot. The grid gets the full height.

```
┌rail┬ Billing  SB/26-27/04812  GST incl ───────── store  Counter  Connected  11:42  More Ctrl . ┬ Customer  Alt C   ┐
│Home│ #  Item                     Batch   Expiry      Qty  Rate  Disc%  GST%  Amount        │ Mobile    Alt M   │
│Sell│ …grid, about 21 rows…                                                                 │ Doctor    Alt D   │
│Buy │                                                                                       │ Patient   Alt P   │
│... │                                                                                       │ Subtotal…  Round… │
│Lock│ Line 2: Alt E  Alt I  F3  Ctrl E  Del                                      ? all keys │ ₹1,321.00 [Settle]│
└────┴───────────────────────────────────────────────────────────────────────────────────────┴ Hold Recall Find… ┘
```

| Token | Hex | Use |
|---|---|---|
| `--rail` | `#1C2030` | Navigation rail |
| `--canvas` / `--slip` | `#ECEEF2` / `#FAFAFB` | Background / slip column |
| `--surface` | `#FFFFFF` | Grid, inputs, dialogs |
| `--line` / `--line-soft` | `#D5D9E0` / `#EBEDF1` | Rules |
| `--ink` / `--ink-2` / `--ink-3` | `#171A24` / `#4A5062` / `#5E6476` | Text / labels / hints (17.4 / 8.0 / 5.9:1 on white; hints 5.1:1 on canvas) |
| `--accent` | `#5A3FC0` | Primary, focus, selection (7.2:1 on white) |
| `--accent-soft` | `#EFEBFB` | Selected row |
| Status | same as A | |

- **Type:** Atkinson Hyperlegible Next 400/500/700 (made for low-vision legibility; it separates 0/O and 1/l/I, which helps with batch codes), with Noto Sans Malayalam as the fallback. Its figures are proportional by default, so tabular figures need `font-feature-settings: "tnum"` (supported in the font, Chromium 109 and Safari 15). Sizes: 12 / 14 / 15 / 18 / 32 px.
- **Density:** 32 px rows, about 21 visible at 1366×768.
- **Trade-off:** at **1024×768** the grid keeps only about 640 px after the rail and slip. MRP and GST % would need to hide by preset, or the slip collapses to a 40 px bar.

### Recommendation: Direction A ("Ledger")

1. **1024×768 is a hard requirement, and A keeps the whole width for the grid.** B loses about 380 px to the rail and slip, so pharmacy columns must hide on small screens.
2. **The grand total and Settle sit where the eye ends.** The bottom-right corner is where the current app already trains staff to look, so they keep their muscle memory.
3. **Plex's default tabular figures** do not depend on OpenType features working the same on WebView2 109, WKWebView and WebKitGTK.
4. **A top bar is closer to what counter staff already use.** B's rail is a bigger relearning step.

B's real advantage is three more visible rows and a receipt-like summary. If most of your counters are 1366 wide or larger and you value the extra rows more, B is a sound choice. The plan below works for either.

### Changes common to both directions that affect key presses on every bill
- **No added key presses.** Every action used on every bill keeps its current key. Settle is still F12 then Enter (or F12 twice). Hold, Recall, Find bill and New bill keep their keys and gain visible buttons in the action row.
- **New, additive:** `Ctrl+.` opens the More panel (save quote, save order, open orders, columns, tax mode, GSTIN and remarks when those fields are hidden, sales charges, clear cart). Every item in it keeps its old direct key where it had one.
- **Fixed:**
  - `Shift+F9` now opens Data migration.
  - `Shift+/` and `?` open the shortcuts dialog on every screen.
  - The Transfers search moves from Ctrl+K to F1 / Alt+1 (both already work), so Ctrl+K opens quick jump everywhere. **Your decision:** this changes one existing chord (see §7).
  - The Purchase drafts hint text says F8.

## 5. Settlement dialog (both directions)

Two columns. On the left are the payment lines: each mode button shows its number key, and Add, Fill and Split keep their keys. On the right are Total due, Paid, Balance and Change, with change in the largest figure, then the print choice (T cycles) and **Save & print F12** as the primary button.

Coupons & points, the credit check, denominations and per-line details (card, bank, cheque, UPI QR) become collapsible sections. Each opens automatically when it applies: credit when a credit line exists, denominations when the active line is Cash, the UPI QR when the line is UPI. Save & print never scrolls off screen at 768 px.

## 6. Phased implementation plan

After each phase I run `npm run build` (tsc + vite with the new targets), `npm run lint` and `npm test`, plus a bundle scan for out-of-target features. I then mark the inventory rows `working` with their file, summarise, and wait for your go-ahead. No old component is deleted until every inventory row it carries is `working` in the new one.

**Phase 1: tokens, compatibility base and shared components**
- `build.target`, `cssTarget` and browserslist. The `.at` polyfill. Tauri `minWidth`/`minHeight` (C-01, C-02, C-03, C-12).
- Tokens as CSS custom properties in `index.css`, mapped into `tailwind.config.js` (v3). Swap Manrope/Plex Mono for the chosen family. Bundle Noto Sans Malayalam.
- Shared components in `src/components/ui/`:
  - Button, IconButton, Kbd, Input, NumberInput (Indian grouping), Select, Combobox (wrapping the current combobox logic), Checkbox/Radio/Switch.
  - Tabs (with Alt+digit), Dialog (focus trap, Esc, restores focus), ConfirmDialog, Drawer, Menu.
  - Toast, Tooltip, DatePicker (keyboard, dd/mm/yyyy), DataTable (sticky header, right-aligned tabular amounts, virtualised rows), StatusTag (icon + text), EmptyState, ErrorState, LoadingState, OfflineBanner.
- A `formatINR` helper check (₹1,23,456.00), reusing the existing formatter if one exists.
- A focus ring that does not depend on `:focus-visible` (C-05). Remove the blur (C-06) and `dvh` (C-07). Respect `prefers-reduced-motion` and keep transitions at 120 ms or less.
- Tests for Dialog focus trap and return, ConfirmDialog keys, DataTable virtualisation and number formatting.

*Phase 1 done (2026-12-17). Changes from the plan above:*
- *The window minimum is **800 × 450** logical px, not 1024 × 700. Tauri's minimum is in logical pixels, and a 1366 × 768 laptop at 125 % is 1093 × 614 logical, or 910 × 512 at 150 %. A 700 px minimum would be taller than those screens. Every screen must therefore lay out down to 800 × 450. That covers 1366 × 768 at 150 % and 1920 × 1080 at 200 %. A 1024 × 768 display at 150 % is 683 × 512 logical, which is below what the billing grid can show, so it is out of scope.*
- *Dropdowns, menus and the calendar render in a fixed-position layer above dialogs (`ui/Popover.tsx`), so a scrolling dialog body cannot clip them. CSS anchor positioning and the Popover API are not used (neither exists on Chromium 109 or Safari 15).*
- *Two bugs were caught in the browser and fixed with tests: a 0 ms `select()` that pulled focus back after a fast Tab (Chromium focuses an input on `select()`), and rows hidden under a sticky totals footer when moving by keyboard.*

**Phase 2: app shell and navigation**
- The new top bar (or rail for B) with task groups and two levels at most. Store chip, status cluster, lock, connection, quick jump and shortcuts dialog. Offline and store-disabled banners.
- Wire Shift+F9 and global `?`. Lazy-load the heavy routes (C-16).
- Inventory: SH-*, GW-*.

**Phase 3: POS billing and settlement**
- Bill bar, grid (PosGridRow restyled; logic untouched), totals band, action row, More panel, settlement dialog, held-bill and revision dialogs, columns dialog.
- Every `window.confirm` becomes a ConfirmDialog.
- A keyboard-only end-to-end test of a full bill: add items, Alt+E batch/expiry, discounts, split payment, print.
- Inventory: POS-*, CM-*.

**Phase 4: purchase inward**
- Same layout, grid behaviour and shortcut presentation as POS. PurchaseGridRow uses the shared row primitives. Charges, post summary, success and drafts dialogs.
- Inventory: PI-*.

**Phase 5: the other screens, then settings**
- Bills, Purchases list, Sales and Purchase returns, Debit notes, Expenses, Stock, Transfers, Inter-store, Reports, Masters, Counters, Import/Export, Migration, Dashboard, Print preview.
- Then Settings, split into the sections in inventory SG-01, with diagnostics separated.
- Remove old styles: no stray hex colours, arbitrary `text-[11px]` sizes or blur classes. A lint rule or grep check enforces this.
- Final checks: every inventory row `working`, 1024×768 and 150 % scaling screenshots of every screen, a bundle scan, and a per-OS manual test checklist.

**Scope guard.** No changes to the backend, API contracts, database, GST/tax calculation, invoice numbering, permission logic or print output. Only presentation components and their wiring change. Printing engines and templates are untouched; only the print *preview dialog's* chrome is restyled.

## 7. Decisions I need from you

1. **Direction:** A (recommended) or B.
2. **New `Ctrl+.` "More" key:** OK to add?
3. **Transfers Ctrl+K:** move the Transfers search to F1/Alt+1 only, so Ctrl+K opens quick jump everywhere, or keep Transfers' own Ctrl+K?
4. **Redundant items R-01 to R-08** (end of the inventory): the plan keeps all of them. Tell me if any should go.
5. **The stashed restyle (`stash@{0}`):** keep it parked, drop it, or should I take anything from it?
