import { describe, expect, it } from "vitest";
import { useState } from "react";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { PurchaseGridRow } from "./PurchaseGridRow";
import type { PurchaseLineItemInput } from "../../lib/purchases/purchaseService";

/**
 * Editing a cell on a posted line selects its value once, on focus. The second digit typed must
 * append to the first, not replace it: the field used to re-select itself on every render.
 */
function Harness({ colId }: { colId: keyof PurchaseLineItemInput }) {
  const [line, setLine] = useState<PurchaseLineItemInput>({
    product_id: "p1",
    product_name: "Paracetamol",
    qty: 1,
    mrp: 50,
    purchase_rate: 25,
    gst_percent: 12,
  } as unknown as PurchaseLineItemInput);

  return (
    <table>
      <tbody>
        <PurchaseGridRow
          idx={0}
          line={line}
          isSelected
          selectedCellCol={colId}
          isEditingCell
          visibleCols={[{ id: colId, label: String(colId), visible: true, order: 0 }]}
          onFieldChange={(field, value) =>
            setLine((prev) => ({ ...prev, [field]: value }))
          }
        />
      </tbody>
    </table>
  );
}

describe("PurchaseGridRow cell editing", () => {
  it.each(["purchase_rate", "mrp"] as const)("typing several digits into %s keeps them all", async (colId) => {
    const user = userEvent.setup();
    render(<Harness colId={colId} />);

    const input = screen.getByRole("spinbutton") as HTMLInputElement;
    expect(document.activeElement).toBe(input);

    await user.keyboard("123");
    expect(input.value).toBe("123");
  });
});
