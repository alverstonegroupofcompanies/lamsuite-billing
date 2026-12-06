import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import { PurchaseOrderModal } from "./PurchaseOrderModal";
import { memoryCache } from "../../lib/data/memoryCache";
import { purchaseServer } from "../../test/purchaseServer";

/**
 * T3.4 / ONL-001 — an order is raised against a supplier the store names.
 *
 * The picker used to be this machine's own supplier rows, and a store that refused the read left an
 * empty select with no explanation, which read as a shop with no suppliers.
 */

const SUPPLIER = {
  id: 101,
  external_id: "sup_101",
  type: "supplier",
  name: "MedLife Distributors",
  opening_balance: 0,
  current_balance: 0,
  meta: { credit_period_days: 30 },
  is_active: true,
};

beforeEach(() => {
  memoryCache.clear();
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  memoryCache.clear();
});

describe("PurchaseOrderModal — the store's supplier book", () => {
  it("offers the suppliers the store lists", async () => {
    const store = purchaseServer({ parties: [SUPPLIER] });
    store.install();

    render(<PurchaseOrderModal isOpen onClose={() => {}} onCreated={() => {}} />);

    const picker = await waitFor(() => {
      const el = screen.getByLabelText(/Supplier \*/i) as HTMLSelectElement;
      expect(el.value).toBe("101");
      return el;
    });
    expect(picker.options[0].textContent).toContain("MedLife Distributors");
    expect(store.sent("GET", "/api/till/masters/parties")).toHaveLength(1);
  });

  it("says the book could not be read instead of showing a picker with nobody in it", async () => {
    const store = purchaseServer({
      parties: [SUPPLIER],
      refuse: [{ path: "/api/till/masters/parties", status: 503, body: { message: "The store is not answering." } }],
    });
    store.install();

    render(<PurchaseOrderModal isOpen onClose={() => {}} onCreated={() => {}} />);

    await waitFor(() =>
      expect(screen.getByText(/the supplier book could not be read from the store/i)).toBeInTheDocument()
    );
    expect(screen.getByText(/not answering/i)).toBeInTheDocument();
    expect(screen.getAllByRole("button", { name: /retry/i }).length).toBeGreaterThan(0);
    const picker = screen.getByLabelText(/Supplier \*/i) as HTMLSelectElement;
    expect(picker.value).toBe("");
    expect(picker.options[0].textContent).toMatch(/no suppliers read/i);
  });
});
