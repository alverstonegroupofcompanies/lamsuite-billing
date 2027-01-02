# Enter-key traversal for every form

## Goal
On every form in the billing app and the admin panel, a user can fill and save without the mouse: Enter goes to the next field, as in other billing software.

## Where we are
- About 560 inputs, selects and textareas in `frontend`, about 470 in `admin-panel` (static count of tags).
- `frontend/src/components/ui/FormFlow.tsx` already does Enter / Shift+Enter, but only the dev gallery and its tests use it.
- POS billing, the purchase grid, the batch modal and several pickers have their own Enter handling.
- `admin-panel` has no equivalent and does not import from `frontend`.
- Inside a `<form>`, Enter in an input currently submits it (browser default). `SettingsPage` (billing app) has no `<form>`, so Enter mostly does nothing there.

## Approach
One handler per app, mounted once at the root, instead of wrapping each screen. New forms are covered automatically.

- It runs after the field's own handler and does nothing if that handler called `preventDefault()`.
- It moves only within the nearest scope: dialog, then `<form>`, then a `data-enter-scope` block.
- Fields outside a scope are left alone, so search bars and filters do not change.
- Reuse the focus logic in `FormFlow`; copy it (with tests) into `admin-panel`.

## Key rules

| Where | Enter does |
|---|---|
| Text, number, date | Next field, text selected |
| Closed dropdown | Next field |
| Open dropdown / combobox | Picks the item, then next field |
| Checkbox, radio group | Next field (Space still toggles; a radio group is one stop) |
| Textarea | New line. On an empty box, or a second Enter on a blank last line: next field |
| Last field | Focus moves to Save; Enter again saves |
| Login, PIN, single-field dialog | Submits at once |
| Any field | Shift+Enter goes back, Ctrl/Cmd+Enter saves |

Buttons in the middle of a form (help, clear, "add new") are skipped; only Save is a stop. `FormFlow` currently stops on every button, so this changes. Disabled, read-only and hidden fields are skipped. Enter during IME composition (Malayalam input) is ignored.

Left as they are: POS billing grid, purchase item grid, charges grid, command palette, barcode-scan fields, confirm dialogs.

## Phases
1. **Engine.** Root handler, rules above, unit tests, in both apps. Audit every existing `Enter` handler: any that acts without `preventDefault()` would also move focus (for example the search boxes in `PortalPage` and `CompliancePage`).
2. **Billing app dialogs.** Quick-add product and supplier, batch forms (replace the private handler in `BatchFormModal`), payments, expenses, approvals, print settings.
3. **Billing app pages.** Masters, Settings (needs scopes, one per section), returns, debit note, purchase header, inter-store transfer.
4. **Admin panel.** Masters, Settings, Users, Stores, Counters, Inventory, then the rest.
5. **Publish the rule.** Add Enter / Shift+Enter to the shortcuts help, and a test that fails when a form has fields but no scope.

## Risks
- **Accidental saves.** Holding Enter could run through a form. Ignore key repeat on the Save step.
- **Barcode scanners** send Enter. In a normal form field a scan will now advance, which is usually wanted; check the product barcode fields.
- **Native dropdowns and date pickers** differ between browsers and the desktop shell. Check by hand on Windows, including Windows 7 if still supported.

## Done when
Each form in phases 2–4 can be opened, filled and saved with the keyboard alone, Shift+Enter walks back through it, and the existing POS and purchase keyboard tests still pass.

## Status (2027-01-01)
All five phases are built on `feat/enter-key-flow`. Differences from the plan above:

- The handler is `frontend/src/lib/keyboard/enterFlow.ts`, copied to `admin-panel/src/utils/enterFlow.ts` (a test keeps them equal).
- A dialog's Save is marked `data-enter-primary`. Delete, cancel-document, disconnect and restore confirmations are not marked, so Enter never lands on them.
- The staff permission grid is skipped by Enter.
- Search and filter bars are unchanged.
- Line-item grids: Enter goes cell by cell, then to the next line; Shift+Enter goes back.
- A batch list opened by hand picks its highlighted entry on Enter, as before; walking through with Enter leaves the batch alone.
- `frontend/src/test/enterCoverage.test.ts` fails when a new form cannot be walked.

Still to check by hand on Windows: native dropdowns, date boxes, barcode scanner in product forms, Malayalam input.

