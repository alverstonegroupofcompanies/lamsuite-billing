import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { PurchaseChargesModal } from "./PurchaseChargesModal";
import { DEFAULT_CHARGE_HEADS, type ChargeHeadMaster } from "../../lib/masters/chargeHeadsStore";
import type { ChargeDraftRow } from "../../lib/purchases/chargesGrid";
import { calculateDocumentTaxes, type TaxEngineDocumentTotals } from "../../lib/tax-engine/taxEngine";

/**
 * Task 4.8 / PUR-007 proof at the screen edge: the Alt+F grid is operated with keystrokes only.
 * Nothing here fires a click, so a row reaching `onApply` means an operator at a counter with no
 * mouse could have keyed it exactly the same way.
 */

const HEADS: ChargeHeadMaster[] = DEFAULT_CHARGE_HEADS.map((head, index) => ({
  ...head,
  id: `chg_head_${index + 1}`,
  type: "charge_head",
}));

const draft = (over: Partial<ChargeDraftRow> = {}): ChargeDraftRow => ({
  external_id: "chg-existing",
  head_code: "FREIGHT",
  amount: 200,
  gst_percent: 0,
  treatment: "add_to_cost",
  spread_method: "value",
  itc_eligibility: "eligible",
  is_rcm: false,
  paid_separately: false,
  paid_to_label: "",
  note: "",
  include_in_assessable: false,
  touched: ["head_code", "amount"],
  source: "manual",
  ...over,
});

function setup(rows: ChargeDraftRow[] = []) {
  const onApply = vi.fn();
  const onClose = vi.fn();
  render(
    <PurchaseChargesModal
      isOpen
      heads={HEADS}
      rows={rows}
      placeOfSupply="27"
      totals={null}
      onApply={onApply}
      onClose={onClose}
    />
  );
  return { onApply, onClose };
}

/** Where the grid's caret sits, as the cell it owns. */
const activeCell = () => document.activeElement?.getAttribute("data-cell");

function press(key: string, init: Record<string, unknown> = {}) {
  const target = document.activeElement;
  if (!target) throw new Error("The grid lost focus");
  fireEvent.keyDown(target, { key, ...init });
}

async function cellText(column: string): Promise<string> {
  await waitFor(() => expect(document.querySelector(`[data-cell="0-${column}"]`)).not.toBeNull());
  return document.querySelector(`[data-cell="0-${column}"]`)?.textContent || "";
}

/** The only way these tests move the caret is the arrow key the operator presses. */
const COLUMNS_TO_WALK = 12;

async function goto(column: string) {
  for (let guard = 0; guard < COLUMNS_TO_WALK && activeCell() !== `0-${column}`; guard++) {
    press("ArrowRight");
    await waitFor(() => expect(activeCell()).not.toBeNull());
  }
  expect(activeCell()).toBe(`0-${column}`);
}

describe("PurchaseChargesModal keyboard-only entry (PUR-007)", () => {
  it("keys a freight charge in and applies it without a pointer", async () => {
    const { onApply } = setup();

    // An empty grid seeds its first row from this store's own first head and lands the caret on
    // the amount, because that is the one cell the operator has to key.
    await waitFor(() => expect(activeCell()).toBe("0-amount"));
    expect(await cellText("head_code")).toBe("FREIGHT");

    press("Enter");
    await waitFor(() => expect(document.querySelector('[data-cell-edit="0-amount"]')).not.toBeNull());
    const editor = document.querySelector<HTMLInputElement>('[data-cell-edit="0-amount"]')!;
    fireEvent.change(editor, { target: { value: "200" } });
    press("Enter");
    await waitFor(() => expect(document.querySelector('[data-cell-edit="0-amount"]')).toBeNull());
    expect(await cellText("amount")).toBe("200");

    // GST is a slab walk, not free text: 0 → 5 → 12 → 18.
    await goto("gst_percent");
    for (let step = 0; step < 3; step++) press(" ");
    expect(await cellText("gst_percent")).toBe("18");

    // Treatment and spread came off the Freight head's own presets.
    expect(await cellText("treatment")).toBe("Add to cost");
    expect(await cellText("spread_method")).toBe("Value");

    press("Enter", { ctrlKey: true });
    expect(onApply).toHaveBeenCalledTimes(1);
    expect(onApply.mock.calls[0][0][0]).toMatchObject({
      head_code: "FREIGHT",
      amount: 200,
      gst_percent: 18,
      treatment: "add_to_cost",
      spread_method: "value",
    });
  });

  it("closes on Escape instead of swallowing the bill behind it", async () => {
    const { onClose } = setup([draft()]);

    await waitFor(() => expect(activeCell()).toBe("0-head_code"));
    press("Escape");
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("refuses a separately-paid charge until it says who it was paid to", async () => {
    const { onApply } = setup([draft()]);

    await waitFor(() => expect(activeCell()).toBe("0-head_code"));
    await goto("paid_separately");
    press(" ");

    // Cycling Paid separately to Yes moves the caret to the payee, because the row needs one.
    await waitFor(() => expect(activeCell()).toBe("0-paid_to_label"));
    press("Enter", { ctrlKey: true });
    expect(onApply).not.toHaveBeenCalled();
    expect(await screen.findByText(/who it was paid to/)).toBeInTheDocument();

    press("Enter");
    await waitFor(() => expect(document.querySelector('[data-cell-edit="0-paid_to_label"]')).not.toBeNull());
    const editor = document.querySelector<HTMLInputElement>('[data-cell-edit="0-paid_to_label"]')!;
    fireEvent.change(editor, { target: { value: "Transport Co" } });
    press("Enter");

    press("Enter", { ctrlKey: true });
    expect(onApply).toHaveBeenCalledTimes(1);
    expect(onApply.mock.calls[0][0][0]).toMatchObject({
      paid_separately: true,
      paid_to_label: "Transport Co",
    });
  });
});

/**
 * A mouse operator edits a typed cell in one step: the click lands the caret and opens the box.
 * Cycle cells only take the caret, because there is nothing to type into them.
 */
describe("PurchaseChargesModal click editing (PUR-007)", () => {
  /**
   * The modal layer plants focus on its first control a tick after opening; a person clicks well
   * after that, so the tests wait the tick out instead of racing it.
   */
  const settleOpenFocus = () => new Promise((resolve) => setTimeout(resolve, 20));

  it("opens a typed cell on a single click and commits what was keyed", async () => {
    const { onApply } = setup([draft({ amount: null })]);
    await settleOpenFocus();

    const amountCell = () =>
      document.querySelector<HTMLElement>('[data-cell="0-amount"]')!;
    await waitFor(() => expect(amountCell()).not.toBeNull());
    fireEvent.click(amountCell());

    await waitFor(() => expect(document.querySelector('[data-cell-edit="0-amount"]')).not.toBeNull());
    const editor = document.querySelector<HTMLInputElement>('[data-cell-edit="0-amount"]')!;
    fireEvent.change(editor, { target: { value: "150" } });
    press("Enter");
    expect(await cellText("amount")).toBe("150");

    press("Enter", { ctrlKey: true });
    expect(onApply.mock.calls[0][0][0]).toMatchObject({ head_code: "FREIGHT", amount: 150 });
  });

  it("types a head into its cell, letter by letter", async () => {
    setup([draft()]);
    await settleOpenFocus();
    const user = userEvent.setup();

    // Real typing, one key at a time: the box must hold the half-typed word instead of snapping
    // back to the value the row still has, and Enter takes the head the word names.
    fireEvent.click(document.querySelector<HTMLElement>('[data-cell="0-head_code"]')!);
    await waitFor(() => expect(document.querySelector('[data-cell-edit="0-head_code"]')).not.toBeNull());
    const input = document.querySelector<HTMLInputElement>('[data-cell-edit="0-head_code"]')!;
    await user.type(input, "PACKING");
    expect(input.value).toBe("PACKING");
    press("Enter");

    await waitFor(() => expect(document.querySelector('[data-cell-edit="0-head_code"]')).toBeNull());
    expect(await cellText("head_code")).toBe("PACKING");
  });
});

/**
 * The choice cells are lists, the flags are ticks and the payee is a box that only opens once the
 * row is paid separately — the per-field controls agreed for the grid, each keyed or clicked the
 * way an operator reaches it.
 */
describe("PurchaseChargesModal per-field controls (PUR-007)", () => {
  const settleOpenFocus = () => new Promise((resolve) => setTimeout(resolve, 20));

  const openCell = async (column: string) => {
    fireEvent.click(document.querySelector<HTMLElement>(`[data-cell="0-${column}"]`)!);
    await waitFor(() =>
      expect(document.querySelector(`[data-cell-edit="0-${column}"]`)).not.toBeNull()
    );
    return document.querySelector<HTMLElement>(`[data-cell-edit="0-${column}"]`)!;
  };

  it("offers the GST slabs as a list and takes the one picked", async () => {
    setup([draft()]);
    await settleOpenFocus();

    const select = (await openCell("gst_percent")) as HTMLSelectElement;
    expect(select.tagName).toBe("SELECT");
    expect(Array.from(select.options).map((option) => option.value)).toEqual(["0", "5", "12", "18", "28"]);

    fireEvent.change(select, { target: { value: "18" } });
    press("Enter");
    await waitFor(() => expect(document.querySelector('[data-cell-edit="0-gst_percent"]')).toBeNull());
    expect(await cellText("gst_percent")).toBe("18");
  });

  it("offers each choice cell exactly the values it cycles", async () => {
    setup([draft()]);
    await settleOpenFocus();

    const treatment = (await openCell("treatment")) as HTMLSelectElement;
    expect(Array.from(treatment.options).map((option) => option.textContent)).toEqual([
      "Add to cost",
      "Expense",
    ]);
    fireEvent.change(treatment, { target: { value: "expense" } });
    press("Enter");
    expect(await cellText("treatment")).toBe("Expense");

    const spread = (await openCell("spread_method")) as HTMLSelectElement;
    expect(Array.from(spread.options).map((option) => option.textContent)).toEqual([
      "Value",
      "Quantity",
      "Weight",
    ]);
    press("Enter");

    const itc = (await openCell("itc_eligibility")) as HTMLSelectElement;
    expect(Array.from(itc.options).map((option) => option.textContent)).toEqual([
      "Eligible",
      "Ineligible",
      "Blocked 17(5)",
      "Partial",
    ]);
    fireEvent.change(itc, { target: { value: "blocked" } });
    press("Enter");
    expect(await cellText("itc_eligibility")).toBe("Blocked 17(5)");
  });

  it("ticks RCM, and lands the caret on the payee the moment a charge is paid separately", async () => {
    setup([draft()]);
    await settleOpenFocus();

    const rcm = (await openCell("is_rcm")) as HTMLInputElement;
    expect(rcm.type).toBe("checkbox");
    expect(rcm.checked).toBe(false);
    fireEvent.click(rcm);
    expect(rcm.checked).toBe(true);
    press("Enter");
    expect(await cellText("is_rcm")).toBe("Yes");

    const separate = (await openCell("paid_separately")) as HTMLInputElement;
    fireEvent.click(separate);

    // Ticking it opens the payee question the row now has to answer (PUR-013).
    await waitFor(() =>
      expect(document.activeElement?.getAttribute("data-cell-edit")).toBe("0-paid_to_label")
    );
    const payee = document.querySelector<HTMLInputElement>('[data-cell-edit="0-paid_to_label"]')!;
    expect(payee.readOnly).toBe(false);

    fireEvent.change(payee, { target: { value: "Ganga Courier" } });
    press("Enter");
    expect(await cellText("paid_separately")).toBe("Yes");
    expect(await cellText("paid_to_label")).toBe("Ganga Courier");
  });

  it("keeps the payee box shut until the charge is paid separately", async () => {
    setup([draft()]);
    await settleOpenFocus();

    const payee = (await openCell("paid_to_label")) as HTMLInputElement;
    expect(payee.readOnly).toBe(true);
    expect(payee.getAttribute("aria-disabled")).toBe("true");
    expect(payee.title).toBe("Tick Paid separately first");

    press("Enter");
    expect(await cellText("paid_to_label")).toBe("—");
  });
});

/**
 * The Head cell is a searchable list of this store's own heads (rule R12), so a head the store
 * does not hold cannot be keyed at all — the picker is the only way in.
 */
describe("PurchaseChargesModal head picker (PUR-007)", () => {
  const settleOpenFocus = () => new Promise((resolve) => setTimeout(resolve, 20));

  const openHeadPicker = async () => {
    fireEvent.click(document.querySelector<HTMLElement>('[data-cell="0-head_code"]')!);
    await waitFor(() => expect(document.querySelector('[data-cell-edit="0-head_code"]')).not.toBeNull());
    return document.querySelector<HTMLInputElement>('[data-cell-edit="0-head_code"]')!;
  };

  const optionCodes = () =>
    Array.from(document.querySelectorAll<HTMLElement>("[data-head-option]")).map((option) =>
      option.getAttribute("data-head-option")
    );

  const highlighted = () =>
    document.querySelector('[data-head-option][aria-selected="true"]')?.getAttribute("data-head-option");

  it("offers every head this store can post and takes the one typed to", async () => {
    setup([draft()]);
    await settleOpenFocus();
    const input = await openHeadPicker();

    // Every active head is offered, with the row's own head already highlighted.
    expect(optionCodes()).toEqual(HEADS.filter((head) => head.is_active).map((head) => head.code));
    expect(highlighted()).toBe("FREIGHT");

    fireEvent.change(input, { target: { value: "pac" } });
    expect(optionCodes()).toEqual(["PACKING"]);

    press("Enter");
    await waitFor(() => expect(document.querySelector('[data-cell-edit="0-head_code"]')).toBeNull());
    expect(await cellText("head_code")).toBe("PACKING");
    expect(document.querySelector("[data-charge-head-list]")).toBeNull();
  });

  it("walks the list with the arrows and takes a head with the mouse", async () => {
    setup([draft()]);
    await settleOpenFocus();
    const input = await openHeadPicker();

    // ↑↓ belong to the open list, so the grid's caret does not move while the operator browses.
    press("ArrowDown");
    expect(highlighted()).toBe("PACKING");
    press("ArrowDown");
    expect(highlighted()).toBe("LOADING");
    press("ArrowUp");
    expect(highlighted()).toBe("PACKING");

    fireEvent.click(document.querySelector<HTMLElement>('[data-head-option="COURIER"]')!);
    await waitFor(() => expect(document.querySelector('[data-cell-edit="0-head_code"]')).toBeNull());
    expect(await cellText("head_code")).toBe("COURIER");
    expect(input.isConnected).toBe(false);
  });

  it("refuses a word this store has no head for and keeps the row's own head", async () => {
    setup([draft()]);
    await settleOpenFocus();
    const input = await openHeadPicker();

    fireEvent.change(input, { target: { value: "zzz" } });
    expect(optionCodes()).toEqual([]);
    expect(screen.getByText(/No head in this store matches/)).toBeInTheDocument();

    // Enter on an empty list commits the cell the way it always did: nothing was picked, so the
    // row keeps FREIGHT and the bill can still post (rule R12).
    press("Enter");
    await waitFor(() => expect(document.querySelector('[data-cell-edit="0-head_code"]')).toBeNull());
    expect(await cellText("head_code")).toBe("FREIGHT");
  });
});

/**
 * CR-C-11 / PUR-016: the grid prices nothing itself, so the footer is the operator's only chance to
 * see which side of the supplier's payable a separately-paid receipt landed on. These read the
 * totals the parent's engine call produces, not numbers typed into the test.
 */
describe("PurchaseChargesModal payable footer (PUR-013, PUR-016)", () => {
  const freight = {
    charge_id: "C1",
    head_code: "FREIGHT",
    head_name: "Freight",
    amount: 200,
    gst_percent: 18,
    treatment: "add_to_cost",
    spread_method: "value",
    itc_eligibility: "eligible",
    paid_separately: true,
    paid_to_label: "Ganga Courier",
  } as const;

  const priced = (overrides: Record<string, unknown> = {}): TaxEngineDocumentTotals =>
    calculateDocumentTaxes({
      store_state: "32",
      place_of_supply: "32",
      default_tax_mode: "exclusive",
      auto_round_off: false,
      bill_discount: { type: "amount", value: 0 },
      lines: [
        {
          line_id: "L1",
          product_name: "Paracetamol 650mg",
          hsn_code: "30049090",
          qty: 100,
          loose_qty: 0,
          units_per_pack: 1,
          unit_price: 100,
          rate_basis: "ptr",
          discount_percent: 0,
          discount_amount: 0,
          gst_percent: 12,
          cess_percent: 0,
        },
      ],
      charges: [{ ...freight }],
      ...overrides,
    } as any);

  const renderWith = (totals: TaxEngineDocumentTotals) =>
    render(
      <PurchaseChargesModal
        isOpen
        heads={HEADS}
        rows={[draft({ paid_separately: true, paid_to_label: "Ganga Courier" })]}
        placeOfSupply="32"
        totals={totals}
        onApply={vi.fn()}
        onClose={vi.fn()}
      />
    );

  const summary = () =>
    (document.querySelector("[data-charge-summary]")?.textContent || "").replace(/\s+/g, " ");

  it("keeps money paid to a courier out of the payable it shows", () => {
    renderWith(priced());

    expect(summary()).toContain("Charges ₹0.00");
    expect(summary()).toContain("+ ₹236.00 paid separately outside the bill");
    expect(summary()).toContain("Payable ₹11200.00");
  });

  it("says so when the store's switch bills that same money into the payable", () => {
    renderWith(priced({ separately_paid_in_payable: true }));

    expect(summary()).toContain("Charges ₹236.00");
    expect(summary()).toContain("incl. ₹236.00 paid separately");
    expect(summary()).not.toContain("outside the bill");
    expect(summary()).toContain("Payable ₹11436.00");

    // The rupee still reached stock, whichever side of the payable the policy put it on.
    expect(summary()).toContain("In stock cost ₹200.00");
  });

  it("shows no payable qualifier for a charge the supplier paid", () => {
    renderWith(priced({ charges: [{ ...freight, paid_separately: false }] }));

    expect(summary()).toContain("Charges ₹236.00");
    expect(summary()).not.toContain("paid separately");
  });
});
