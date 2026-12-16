// @vitest-environment jsdom
import React from "react";
import { describe, it, expect, vi, afterEach } from "vitest";
import { render, screen, fireEvent, cleanup } from "@testing-library/react";
import { BatchFormModal } from "./BatchFormModal";

vi.mock("../lib/settings/companySettingsService", () => ({
  companySettingsService: { getSettings: () => ({ store_type: "pharmacy", tax_mode: "inclusive" }) },
}));
vi.mock("../lib/masters/unitsStore", () => ({
  unitsStore: { getAllUnits: vi.fn().mockResolvedValue([]), ensureUnitExists: vi.fn() },
}));

afterEach(cleanup);

const product = (id: string, mrp: number) => ({ id, name: `Item ${id}`, barcode: id, mrp, sel_rate: mrp }) as any;

describe("BatchFormModal, product chosen inside the dialog", () => {
  it("starts blank and takes prices only from the chosen product", () => {
    render(
      <BatchFormModal
        isOpen
        mode="masters"
        product={null}
        products={[product("p1", 30), product("p2", 0)]}
        existingBatches={[{ id: "b1", product_id: "p1", batch_no: "B1", expiry_date: "2029-01-31", mrp: 77 } as any]}
        onClose={() => {}}
        onSubmit={vi.fn()}
      />
    );
    const picker = screen.getAllByRole("combobox")[0];
    expect(screen.queryByDisplayValue("77")).toBeNull();

    fireEvent.change(picker, { target: { value: "p1" } });
    expect(screen.getAllByDisplayValue("77").length).toBeGreaterThan(0);

    fireEvent.change(picker, { target: { value: "p2" } });
    expect(screen.queryByDisplayValue("77")).toBeNull();
  });
});
