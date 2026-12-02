import { describe, expect, it, vi } from "vitest";
import type { ComponentProps } from "react";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { WhatsAppDispatchDialog } from "./WhatsAppDispatchDialog";

function setup(overrides: Partial<ComponentProps<typeof WhatsAppDispatchDialog>> = {}) {
  const onSend = vi.fn().mockResolvedValue({ success: true });
  const onClose = vi.fn();
  const user = userEvent.setup();
  render(
    <WhatsAppDispatchDialog
      isOpen
      invoiceNumber="INV-77"
      customerPhone="9876543210"
      onClose={onClose}
      onSend={onSend}
      {...overrides}
    />
  );
  return { onSend, onClose, user };
}

const phoneField = () => screen.getByLabelText(/send to mobile number/i) as HTMLInputElement;

describe("WhatsAppDispatchDialog", () => {
  it("prefills the customer's number and sends it", async () => {
    const { onSend, onClose, user } = setup();

    expect(phoneField().value).toBe("9876543210");
    await user.click(screen.getByRole("button", { name: /send on whatsapp/i }));

    await waitFor(() => expect(onSend).toHaveBeenCalledWith("9876543210"));
    await waitFor(() => expect(onClose).toHaveBeenCalled());
  });

  it("sends to a custom number typed over the customer's number", async () => {
    const { onSend, user } = setup();

    await user.clear(phoneField());
    await user.type(phoneField(), "91234 56789");
    await user.click(screen.getByRole("button", { name: /send on whatsapp/i }));

    await waitFor(() => expect(onSend).toHaveBeenCalledWith("9123456789"));
  });

  it("offers the customer's number back after it is replaced", async () => {
    const { user } = setup();

    await user.clear(phoneField());
    await user.type(phoneField(), "9000000000");
    await user.click(screen.getByRole("button", { name: /use customer's number/i }));

    expect(phoneField().value).toBe("9876543210");
  });

  it("blocks numbers shorter than 10 digits", async () => {
    const { onSend, user } = setup({ customerPhone: "" });

    await user.type(phoneField(), "12345{Enter}");

    expect(await screen.findByRole("alert")).toHaveTextContent(/at least 10 digits/i);
    expect(onSend).not.toHaveBeenCalled();
  });

  it("stays open and shows the gateway error when dispatch fails", async () => {
    const onSend = vi.fn().mockResolvedValue({ success: false, error: "Gateway offline" });
    const onClose = vi.fn();
    const user = userEvent.setup();
    render(
      <WhatsAppDispatchDialog isOpen customerPhone="9876543210" onClose={onClose} onSend={onSend} />
    );

    await user.click(screen.getByRole("button", { name: /send on whatsapp/i }));

    expect(await screen.findByRole("alert")).toHaveTextContent("Gateway offline");
    expect(onClose).not.toHaveBeenCalled();
  });
});
