# UI redesign: per-OS manual test checklist

Branch `feat/ui-redesign`. Run this on each target before release. Tick a box only after you have done it on that machine.

**What has actually been run so far:** macOS 26 (Darwin 25.6), in a Chromium-based browser pane against a throwaway local backend, at 1366×768, 1024×768 and 910×512 (≈1366×768 at 150 %). **Windows 7, 8.1, 10, 11, macOS 10.15 and Linux WebKitGTK have not been run.** Do not treat any of them as working until this list is ticked there.

| Target | Webview | Build |
|---|---|---|
| Windows 7 SP1 / 8.1 (32-bit) | WebView2 109 (last for Win7/8.1) | `tauri.legacy.conf.json` |
| Windows 10 / 11 | WebView2 evergreen | `tauri.conf.json` |
| macOS 10.15 Catalina | WKWebView, Safari 15 engine at best | `tauri.conf.json` |
| macOS 11+ | WKWebView | `tauri.conf.json` |
| Linux (Ubuntu 22.04+) | WebKitGTK 4.0 | `tauri.conf.json` |

## 1. Start-up and rendering (every target)

- [ ] App opens; no blank white window; boot screen shows "Opening LamSuite…" in IBM Plex Sans (not Arial / Segoe / San Francisco).
- [ ] ₹ renders as the rupee sign everywhere (header totals, grid, settlement); no tofu boxes.
- [ ] Switch language to Malayalam (Options ▸ Language): nav and labels render in Noto Sans Malayalam, no boxes, no clipped ascenders.
- [ ] Icons are outline icons with a text label next to them; no emoji anywhere.
- [ ] Select boxes, checkboxes, radios, number fields and date fields look the same as on the other OSes (chevron, square check, no spinners).
- [ ] With "reduce motion" on in the OS, menus and dialogs appear without animation.
- [ ] Windows 7/8.1 only: the prerequisites dialog (SP1, KB updates) still appears when a prerequisite is missing.

## 2. Window sizes and scaling

For each of: 1024×768 at 100 %, 1366×768 at 100 %, 1366×768 at 125 %, 1920×1080 at 150 %, 3840×2160 at 200 %:

- [ ] Header: no item cut off; extra nav items move into **More**.
- [ ] POS: bill bar is at most 2 rows; grid is the largest area; Net payable fully visible; shortcut hint bar is one line.
- [ ] Settlement (F12): Total due and the footer buttons are visible without scrolling.
- [ ] Purchase entry (F2 ▸ New inward bill F2): same as POS.
- [ ] Bills, Purchases, Stock, Masters, Settings, Reports: tables scroll inside the page with the header row staying put; no horizontal page scroll except inside wide tables.

## 3. Keyboard-only bill (no mouse)

- [ ] F1 → focus in product entry. Type a product, Enter adds it (or opens batch choice; arrows + Enter).
- [ ] `3*name` adds quantity 3.
- [ ] Arrows move between rows; Enter goes to quantity; Esc steps back out.
- [ ] Alt+C customer, Alt+M mobile, Alt+S salesperson.
- [ ] Pharmacy store only: Alt+D doctor and Alt+P patient fields exist; in a non-pharmacy store they do not.
- [ ] Alt+E batch/expiry on the selected line.
- [ ] Alt+F2 bill discount, Alt+R round-off; Esc closes each dialog and focus returns to where it was.
- [ ] Alt+H holds the bill; Alt+L recalls it.
- [ ] F12 opens settlement; number keys pick payment mode; Ctrl+S saves; F12 saves and prints.
- [ ] The printed bill is identical to the pre-redesign print (layout, GST lines, invoice number format).
- [ ] Focus ring is visible at every step; Tab never escapes an open dialog.

## 4. Purchase inward (keyboard)

- [ ] F2, then F2 again: new inward bill. Alt+S supplier, Alt+B supplier bill no, Alt+D date, Alt+T type.
- [ ] F1 product entry; Enter moves cell to cell; Alt+E batch dialog; PTR/PTS/PTSS show only when enabled in Settings.
- [ ] Alt+F charges grid, Alt+I supplier bill total shows Match / Over / Short in words.
- [ ] F8 hold, F9 recall, F6 find, F12 post; Esc closes.

## 5. Shell and global

- [ ] Ctrl+K quick jump: type, arrows, Enter opens; Esc closes.
- [ ] `?` opens Keyboard shortcuts (not while typing in a field).
- [ ] F1–F10, Shift+F2/F3/F7/F9, Alt+Shift+I navigate as listed in the shortcuts dialog.
- [ ] Ctrl+L locks; counter PIN unlocks.
- [ ] Ctrl+Alt+S store switcher; unsaved-bill warning appears when a bill is open.
- [ ] Disconnect the network: connection indicator says "No connection" (words + icon), banner appears; reconnect clears it.
- [ ] F11 fullscreen (Options menu shows the same).

## 6. Status never by colour alone

- [ ] Paid / Unpaid / Cancelled tags, Match / Over / Short, near-expiry and stock warnings each carry words or an icon as well as colour.
- [ ] Run the app with a greyscale display filter: every status is still readable.

## 7. Known gaps to watch

- The open dropdown list of a native `<select>` is drawn by the OS and will look different per OS.
- Windows 7 uses WebView2 109: confirm nothing in the bundle needs a newer engine (the build targets `chrome109`/`safari15`; the bundle scan found only polyfilled APIs).
