// @vitest-environment jsdom
import React from "react";
import { describe, it, expect, vi, afterEach } from "vitest";
import { render, screen, fireEvent, cleanup } from "@testing-library/react";
import { BatchFormModal } from "./BatchFormModal";

vi.mock("../lib/settings/companySettingsService", () => ({
  companySettingsService: {
    getSettings: () => ({ store_type: "pharmacy", tax_mode: "inclusive", default_margin_percent: 20 }),
  },
}));
vi.mock("../lib/masters/unitsStore", () => ({
  unitsStore: { getAllUnits: vi.fn().mockResolvedValue([]), ensureUnitExists: vi.fn() },
}));

afterEach(cleanup);

const product = { id: "p1", name: "Item", mrp: 120, sel_rate: 112, gst_percent: 12 } as any;
const open = (editingBatch: any = null) =>
  render(
    <BatchFormModal
      isOpen
      mode="masters"
      product={product}
      products={[product]}
      editingBatch={editingBatch}
      onClose={() => {}}
      onSubmit={vi.fn()}
    />
  );
const value = (label: RegExp) => (screen.getByLabelText(label) as HTMLInputElement).value;
const type = (label: RegExp, next: string) =>
  fireEvent.change(screen.getByLabelText(label), { target: { value: next } });

describe("BatchFormModal, purchase rate from margin", () => {
  it("costs a new batch from the default margin and follows the selling rate", () => {
    open();
    // 112 with 12% GST is 100 before tax; 20% margin leaves 80.
    expect(value(/Purchase Rate/)).toBe("80");
    type(/Selling Rate/, "56");
    expect(value(/Purchase Rate/)).toBe("40");
    type(/^Margin/, "25");
    expect(value(/Purchase Rate/)).toBe("37.5");
  });

  it("keeps a typed purchase rate, shows its margin, and can go back to the default", () => {
    open();
    type(/Purchase Rate/, "90");
    expect(value(/^Margin/)).toBe("10");
    type(/Selling Rate/, "56");
    expect(value(/Purchase Rate/)).toBe("90");
    fireEvent.click(screen.getByRole("button", { name: "Use default 20%" }));
    expect(value(/Purchase Rate/)).toBe("40");
  });

  it("leaves a saved batch's cost alone until a margin is entered", () => {
    open({ id: "b1", product_id: "p1", batch_no: "B1", expiry_date: "2029-01-31", mrp: 120, selling_rate: 112, purchase_rate: 70 });
    expect(value(/Purchase Rate/)).toBe("70");
    expect(value(/^Margin/)).toBe("30");
    type(/Selling Rate/, "56");
    expect(value(/Purchase Rate/)).toBe("70");
    type(/^Margin/, "20");
    expect(value(/Purchase Rate/)).toBe("40");
    type(/^Margin/, "");
    expect(value(/Purchase Rate/)).toBe("40");
  });
});
