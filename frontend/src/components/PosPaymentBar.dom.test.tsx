// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { PosPaymentBar } from "./PosPaymentBar";
import { billingTenderService } from "../lib/billing/billingTenderService";

afterEach(cleanup);

const setup = () => {
  const props = { onAmount: vi.fn(), onSubmit: vi.fn(), onLeave: vi.fn(), onShowQr: vi.fn() };
  const tenders = [{ mode: "Cash", amount: 540 }];
  render(
    <PosPaymentBar
      modes={["Cash", "UPI", "Card", "Credit"]}
      tenders={tenders}
      touched={false}
      due={540}
      calc={billingTenderService.calculateTenderBalance(540, tenders)}
      disabled={false}
      {...props}
    />
  );
  return props;
};

describe("PosPaymentBar", () => {
  it("saves on Enter after an amount", () => {
    const { onAmount, onSubmit } = setup();
    const cash = screen.getByLabelText("Cash amount");
    fireEvent.change(cash, { target: { value: "1000" } });
    fireEvent.keyDown(cash, { key: "Enter" });
    expect(onAmount).toHaveBeenLastCalledWith("Cash", 1000);
    expect(onSubmit).toHaveBeenCalledTimes(1);
  });

  it("does not save when a barcode is scanned into an amount field", () => {
    const { onAmount, onSubmit, onLeave } = setup();
    const cash = screen.getByLabelText("Cash amount");
    fireEvent.change(cash, { target: { value: "8901030020022" } });
    fireEvent.keyDown(cash, { key: "Enter" });
    expect(onSubmit).not.toHaveBeenCalled();
    expect(onAmount).toHaveBeenLastCalledWith("Cash", 0);
    expect(onLeave).toHaveBeenCalled();
  });

  it("goes back on Shift+Enter without saving", () => {
    const { onSubmit, onLeave } = setup();
    const upi = screen.getByLabelText("UPI amount");
    upi.focus();
    fireEvent.keyDown(upi, { key: "Enter", shiftKey: true });
    const cash = screen.getByLabelText("Cash amount");
    expect(document.activeElement).toBe(cash);
    fireEvent.keyDown(cash, { key: "Enter", shiftKey: true });
    expect(onLeave).toHaveBeenCalledTimes(1);
    expect(onSubmit).not.toHaveBeenCalled();
  });
});
