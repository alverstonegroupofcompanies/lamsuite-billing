import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { CanonicalReceiptView } from "./CanonicalReceiptView";
import type { ServerDocument } from "../lib/data/types";

/**
 * T3.6 — the receipt is built from the saved document. The preview the screen
 * was showing is gone the moment the server answers.
 */
const saved: ServerDocument = {
  kind: "invoice.create",
  id: 42,
  number: "INV/2026-27/0042",
  state: "saved",
  stockEffect: [
    { product_id: 7, batch_id: 71, batch_no: "B-71", remaining_stock: 18 },
  ],
  raw: {
    invoice_number: "INV/2026-27/0042",
    grand_total: 236.5,
    tax_total: 36.5,
    discount_total: 10,
    round_off: -0.5,
    items: [
      { product_name: "Paracetamol 500mg", qty: 2, unit_price: 100 },
    ],
  },
};

describe("canonical render", () => {
  it("prints the server's number, totals, tax and stock effect", () => {
    render(<CanonicalReceiptView document={saved} />);

    const receipt = screen.getByRole("region", { name: "Saved bill" });
    expect(receipt).toHaveTextContent("INV/2026-27/0042");
    expect(receipt).toHaveTextContent("236.50");
    expect(receipt).toHaveTextContent("36.50");
    expect(receipt).toHaveTextContent("10.00");
    expect(receipt).toHaveTextContent("Paracetamol 500mg");
    expect(screen.getByRole("list", { name: "Stock written by the server" })).toHaveTextContent(
      "B-71",
    );
    expect(screen.getByRole("list", { name: "Stock written by the server" })).toHaveTextContent(
      "18 left",
    );
  });

  it("replaces the local preview rather than sitting beside it", () => {
    const view = render(<div data-testid="preview">TEMP-0007</div>);
    expect(screen.getByTestId("preview")).toHaveTextContent("TEMP-0007");

    view.rerender(<CanonicalReceiptView document={saved} />);

    expect(screen.queryByTestId("preview")).not.toBeInTheDocument();
    expect(screen.queryByText("TEMP-0007")).not.toBeInTheDocument();
    expect(screen.getByRole("region", { name: "Saved bill" })).toHaveTextContent(
      "INV/2026-27/0042",
    );
  });

  it("refuses to render a receipt for a document the server did not number", () => {
    expect(() =>
      render(<CanonicalReceiptView document={{ ...saved, number: null }} />),
    ).toThrow(/carries no number/);
  });
});
