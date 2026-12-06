import { afterEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { PurchaseDraftsModal } from "./PurchaseDraftsModal";
import type { PurchaseDraftItem } from "../../lib/purchases/purchaseDraftService";

/**
 * T3.4 / ONL-003 — F9 lists the store's held bills, and a store that will not answer says so.
 *
 * The modal used to read this machine's `purchase_drafts` table, so it showed an empty pile after a
 * reload on a different counter and an empty pile when the machine was wiped. Now the pile is the
 * store's, and a refused read is a sentence with a Retry — never "No saved drafts found".
 */

const DOC = {
  purchase_number: "",
  supplier_id: "4",
  supplier_name: "Devi Pharma",
  supplier_invoice_no: "DP-900",
  purchase_date: "2026-12-06",
  lines: [
    { product_id: "prod_a", product_name: "Tablet A", pack_qty: 2, units_per_pack: 10, purchase_rate: 50, gst_percent: 12 },
  ],
};

function listAnswer(status: number, body: Record<string, unknown>) {
  return {
    ok: status < 400,
    status,
    json: async () => body,
  } as unknown as Response;
}

describe("PurchaseDraftsModal reads the store's held bills", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("lists a bill held on another counter, with the store's own title and estimate", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        listAnswer(200, {
          success: true,
          drafts: [
            {
              id: "draft_pur_store",
              kind: "purchase_bill",
              cart_payload: { title: "Devi Pharma (1 item) - 10:15", document: DOC },
              items_count: 1,
              grand_total: 1000,
              updated_at: "2026-12-06T10:15:00+00:00",
            },
          ],
        })
      )
    );

    const onSelectDraft = vi.fn();
    render(<PurchaseDraftsModal isOpen onClose={vi.fn()} onSelectDraft={onSelectDraft} />);

    await waitFor(() => expect(screen.getByText("Devi Pharma (1 item) - 10:15")).toBeInTheDocument());
    expect(screen.getByText("1 Items")).toBeInTheDocument();
    expect(screen.getByText("Est: ₹ 1000.00")).toBeInTheDocument();

    fireEvent.click(screen.getByText("Devi Pharma (1 item) - 10:15"));
    expect(onSelectDraft).toHaveBeenCalledTimes(1);
    expect((onSelectDraft.mock.calls[0][0] as PurchaseDraftItem).payload.supplier_invoice_no).toBe("DP-900");
  });

  it("says the held bills could not be read instead of showing an empty pile", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => listAnswer(503, { success: false, message: "The store is catching up." }))
    );

    render(<PurchaseDraftsModal isOpen onClose={vi.fn()} onSelectDraft={vi.fn()} />);

    await waitFor(() =>
      expect(screen.getByText(/Could not read the saved drafts from the store/i)).toBeInTheDocument()
    );
    expect(screen.getByText(/catching up/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Retry/i })).toBeInTheDocument();
    expect(screen.queryByText("No saved drafts found")).not.toBeInTheDocument();
  });

  it("names a draft the store would not discard instead of pretending it went", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const method = String(init?.method ?? "GET").toUpperCase();
        if (method === "DELETE") {
          return listAnswer(503, { success: false, message: "The store is catching up." });
        }
        return listAnswer(200, {
          success: true,
          drafts: [
            {
              id: "draft_pur_store",
              kind: "purchase_bill",
              cart_payload: { title: "Held bill", document: DOC },
              items_count: 1,
              grand_total: 1000,
              updated_at: "2026-12-06T10:15:00+00:00",
            },
          ],
        });
      })
    );

    render(<PurchaseDraftsModal isOpen onClose={vi.fn()} onSelectDraft={vi.fn()} />);

    await waitFor(() => expect(screen.getByText("Held bill")).toBeInTheDocument());
    fireEvent.click(screen.getByTitle("Delete Draft"));

    await waitFor(() =>
      expect(screen.getByText(/Could not discard the draft on the store/i)).toBeInTheDocument()
    );
    // The row stays: the store still holds it.
    expect(screen.getByText("Held bill")).toBeInTheDocument();
  });
});
