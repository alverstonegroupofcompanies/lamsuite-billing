import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { BillingBlockNotice } from "./BillingBlockNotice";
import { BILLING_BLOCK_MESSAGES, billingBlockFrom } from "../lib/data/billingBlock";
import { ServerRefusal } from "../lib/data/transport";

/**
 * T4.4 (till half) — the four gated refusals are explained in the operator's
 * terms, and none of them shuts reading or printing.
 */
const cases: Array<[keyof typeof BILLING_BLOCK_MESSAGES, number]> = [
  ["STORE_DISABLED", 403],
  ["COUNTER_REVOKED", 403],
  ["COUNTER_LOCKED", 403],
  ["APP_VERSION_TOO_OLD", 426],
];

describe("blocked billing", () => {
  it.each(cases)("explains %s and leaves reads usable", (code, status) => {
    const refusal = new ServerRefusal("server detail", code, status, null, true);

    render(
      <div>
        <BillingBlockNotice error={refusal} />
        <button type="button">View bills</button>
      </div>,
    );

    const alert = screen.getByRole("alert");
    expect(alert.textContent?.trim()).toBe(BILLING_BLOCK_MESSAGES[code]);
    expect(alert).toHaveAttribute("data-billing-block", code);
    expect(screen.getByRole("button", { name: "View bills" })).toBeEnabled();
  });

  it("does not treat an ordinary refusal as a block", () => {
    const refusal = new ServerRefusal(
      "Discount needs an approval.",
      "DISCOUNT_APPROVAL_REQUIRED",
      422,
    );

    expect(billingBlockFrom(refusal)).toBeNull();
    const { container } = render(<BillingBlockNotice error={refusal} />);
    expect(container.innerHTML).toBe("");
  });

  it("ignores errors that are not server refusals at all", () => {
    expect(billingBlockFrom(new Error("offline"))).toBeNull();
    expect(billingBlockFrom(null)).toBeNull();
  });

  it("maps each code to its fixed sentence", () => {
    for (const [code, status] of cases) {
      const block = billingBlockFrom(new ServerRefusal("x", code, status, null, true));
      expect(block).toEqual({ code, message: BILLING_BLOCK_MESSAGES[code] });
    }
  });
});
