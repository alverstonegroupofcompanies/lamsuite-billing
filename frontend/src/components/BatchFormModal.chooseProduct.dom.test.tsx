// @vitest-environment jsdom
import React from "react";
import { describe, it, expect, vi, afterEach } from "vitest";
import { render, screen, fireEvent, cleanup, within, waitFor } from "@testing-library/react";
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
    const picker = screen.getByLabelText("Product *");
    expect(screen.queryByDisplayValue("77")).toBeNull();

    fireEvent.change(picker, { target: { value: "Item p1" } });
    fireEvent.click(screen.getByRole("option", { name: /Item p1/ }));
    expect(screen.getAllByDisplayValue("77").length).toBeGreaterThan(0);

    fireEvent.change(picker, { target: { value: "Item p2" } });
    fireEvent.click(screen.getByRole("option", { name: /Item p2/ }));
    expect(screen.queryByDisplayValue("77")).toBeNull();
  });

  it("filters the product list by name or barcode as the operator types", () => {
    render(
      <BatchFormModal
        isOpen
        mode="masters"
        product={null}
        products={
          [
            { id: "p1", name: "Paracetamol 500mg", barcode: "890111", mrp: 30, sel_rate: 30 },
            { id: "p2", name: "Dolo 1.5G", barcode: "890222", mrp: 40, sel_rate: 40 },
          ] as any[]
        }
        onClose={() => {}}
        onSubmit={vi.fn()}
      />
    );
    const picker = screen.getByLabelText("Product *");
    expect(screen.queryByRole("listbox")).toBeNull();

    fireEvent.change(picker, { target: { value: "890222" } });
    const matches = within(screen.getByRole("listbox")).getAllByRole("option");
    expect(matches).toHaveLength(1);
    expect(matches[0].textContent).toMatch(/Dolo/);

    fireEvent.change(picker, { target: { value: "nothing matches this" } });
    expect(within(screen.getByRole("listbox")).queryAllByRole("option")).toHaveLength(0);
    expect(screen.getByText("No products match")).toBeTruthy();
  });

  it("Enter picks the highlighted match and advances to Batch No", async () => {
    render(
      <BatchFormModal
        isOpen
        mode="masters"
        product={null}
        products={
          [
            { id: "p1", name: "Paracetamol 500mg", barcode: "890111", mrp: 30, sel_rate: 30 },
            { id: "p2", name: "Dolo 1.5G", barcode: "890222", mrp: 40, sel_rate: 40 },
          ] as any[]
        }
        onClose={() => {}}
        onSubmit={vi.fn()}
      />
    );
    const picker = screen.getByLabelText("Product *") as HTMLInputElement;
    // The dialog places the cursor shortly after it opens; type once it has.
    await waitFor(() => expect(document.activeElement).toBe(picker));
    fireEvent.change(picker, { target: { value: "dolo" } });
    fireEvent.keyDown(picker, { key: "Enter" });

    expect(picker.value).toBe("Dolo 1.5G");
    await waitFor(() => expect(document.activeElement?.id).toBe("batch-modal-batch-no"));
  });
});
