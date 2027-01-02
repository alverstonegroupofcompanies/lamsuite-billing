// First, as in main.tsx: the guard must be registered before any screen listener.
import "../lib/auth/lockInputGuard";
import React from "react";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { LockOverlay } from "./LockOverlay";
import { counterLockingService } from "../lib/auth/counterLockingService";

const Till = () => (
  <>
    <input aria-label="Product Name" />
    <LockOverlay />
  </>
);

describe("Nothing reaches the screens behind the counter lock", () => {
  const shortcut = vi.fn();

  afterEach(() => {
    window.removeEventListener("keydown", shortcut, true);
    shortcut.mockReset();
    act(() => counterLockingService.unload());
  });

  it("stops shortcuts and seals the page, then gives both back", () => {
    const { container } = render(<Till />);
    const product = screen.getByLabelText("Product Name");
    window.addEventListener("keydown", shortcut, true);
    product.focus();

    act(() => {
      counterLockingService.lock("idle");
    });

    expect(document.activeElement).not.toBe(product);
    expect(container).toHaveAttribute("inert");
    for (const key of ["F1", "F2", "d", "Enter"]) {
      expect(fireEvent.keyDown(document.body, { key })).toBe(false);
    }
    expect(shortcut).not.toHaveBeenCalled();

    // The PIN field still takes digits.
    expect(fireEvent.keyDown(screen.getByLabelText(/unlock pin/i), { key: "5" })).toBe(true);
    expect(shortcut).not.toHaveBeenCalled();

    act(() => counterLockingService.unload());

    expect(container).not.toHaveAttribute("inert");
    expect(document.activeElement).toBe(product);
    fireEvent.keyDown(product, { key: "F1" });
    expect(shortcut).toHaveBeenCalledTimes(1);
  });

  it("seals a dropdown that opens after the lock", async () => {
    render(<Till />);
    act(() => {
      counterLockingService.lock("idle");
    });

    const late = document.body.appendChild(document.createElement("div"));
    await act(async () => {});

    expect(late).toHaveAttribute("inert");
    act(() => counterLockingService.unload());
    expect(late).not.toHaveAttribute("inert");
    late.remove();
  });
});
