import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { SupplierPaymentModal } from "./SupplierPaymentModal";
import { memoryCache } from "../../lib/data/memoryCache";
import { purchaseServer } from "../../test/purchaseServer";

/**
 * T3.4 / ONL-001 — the receipt a counter hands a supplier is filed with the store.
 *
 * The picker used to list this machine's own supplier rows and the payment used to settle bills this
 * till happened to remember, so the same account could be paid against a different book at each
 * counter. Here the picker is the store's party directory, and a directory the store refuses is said
 * out loud rather than shown as a shop with no suppliers.
 */

const SUPPLIER = {
  id: 101,
  external_id: "sup_101",
  type: "supplier",
  name: "MedLife Distributors",
  opening_balance: 5000,
  current_balance: 5000,
  meta: { credit_period_days: 30 },
  is_active: true,
};

const BILL = {
  id: 7,
  supplier_id: 101,
  supplier_name: "MedLife Distributors",
  supplier_invoice_no: "SUP-77",
  document_number: "PB-0001",
  invoice_date: "2026-10-05",
  grand_total: 5000,
  paid_amount: 0,
};

beforeEach(() => {
  memoryCache.clear();
});

afterEach(() => {
  vi.unstubAllGlobals();
  memoryCache.clear();
});

describe("SupplierPaymentModal — the store's book", () => {
  it("offers the supplier the store lists, with the store's balance", async () => {
    const store = purchaseServer({ parties: [SUPPLIER], purchases: [BILL] });
    store.install();

    render(<SupplierPaymentModal isOpen onClose={() => {}} onPaymentRecorded={() => {}} />);

    const picker = await waitFor(() => {
      const el = screen.getByLabelText(/Supplier \*/i) as HTMLSelectElement;
      // The store's own row id is what the picker settles on once the directory answers.
      expect(el.value).toBe("101");
      return el;
    });
    expect(picker.options[0].textContent).toContain("MedLife Distributors");
    expect(picker.options[0].textContent).toContain("5,000.00");
  });

  it("names a refused directory instead of showing a supplier list with nobody in it", async () => {
    const store = purchaseServer({
      parties: [SUPPLIER],
      refuse: [{ path: "/api/till/masters/parties", status: 503, body: { message: "The store is not answering." } }],
    });
    store.install();

    render(<SupplierPaymentModal isOpen onClose={() => {}} onPaymentRecorded={() => {}} />);

    await waitFor(() => expect(screen.getByText(/not answering/i)).toBeInTheDocument());
    expect(screen.getByRole("button", { name: /retry/i })).toBeInTheDocument();
    const picker = screen.getByLabelText(/Supplier \*/i) as HTMLSelectElement;
    expect(picker.value).toBe("");
    expect(picker.options[0].textContent).toMatch(/no suppliers read/i);
  });

  it("files the receipt once and settles the bill the store says still stands", async () => {
    const store = purchaseServer({ parties: [SUPPLIER], purchases: [BILL] });
    store.install();

    const onPaymentRecorded = vi.fn();
    render(
      <SupplierPaymentModal
        isOpen
        defaultSupplierId="101"
        defaultPurchaseId="7"
        onClose={() => {}}
        onPaymentRecorded={onPaymentRecorded}
      />
    );

    await waitFor(() => expect((screen.getByLabelText(/Supplier \*/i) as HTMLSelectElement).value).toBe("101"));
    await userEvent.type(screen.getByLabelText(/Amount \(₹\) \*/i), "4000");
    await userEvent.click(screen.getByRole("button", { name: /record payment/i }));

    await waitFor(() => expect(onPaymentRecorded).toHaveBeenCalled());
    expect(store.sent("POST", "/api/payments/supplier")).toHaveLength(1);
    expect(store.payments[0]).toMatchObject({
      supplier_id: 101,
      amount: 4000,
      document_number: "PAY/2026-27-0001",
      allocations: [{ document_id: 7, amount: 4000 }],
    });
    // The store moved the payable and the bill's own paid figure; nothing was written on this machine.
    expect(store.find(7)?.paid_amount).toBe(4000);
    expect(store.parties[0].current_balance).toBe(1000);
  });

  it("shows the store's refusal and files nothing when the receipt is rejected", async () => {
    const store = purchaseServer({
      parties: [SUPPLIER],
      purchases: [BILL],
      refuse: [
        {
          method: "POST",
          path: "/api/payments/supplier",
          status: 422,
          body: { success: false, message: "Allocation of ₹9000.00 exceeds the ₹5000.00 still open on PB-0001." },
        },
      ],
    });
    store.install();

    const onPaymentRecorded = vi.fn();
    const onClose = vi.fn();
    render(
      <SupplierPaymentModal
        isOpen
        defaultSupplierId="101"
        defaultPurchaseId="7"
        onClose={onClose}
        onPaymentRecorded={onPaymentRecorded}
      />
    );

    await waitFor(() => expect((screen.getByLabelText(/Supplier \*/i) as HTMLSelectElement).value).toBe("101"));
    await userEvent.type(screen.getByLabelText(/Amount \(₹\) \*/i), "9000");
    await userEvent.click(screen.getByRole("button", { name: /record payment/i }));

    await waitFor(() => expect(screen.getByText(/exceeds the ₹5000\.00 still open/i)).toBeInTheDocument());
    expect(onPaymentRecorded).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
    expect(store.payments).toHaveLength(0);
    expect(store.find(7)?.paid_amount).toBe(0);
  });
});
