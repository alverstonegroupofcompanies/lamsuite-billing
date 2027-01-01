// @vitest-environment jsdom
import React from "react";
import { describe, it, expect, afterEach } from "vitest";
import { render, screen, fireEvent, cleanup, waitFor } from "@testing-library/react";
import { PrintPreviewModal } from "./PrintPreviewModal";

afterEach(cleanup);

const data = { invoice_number: "INV-1", invoice_date: "2027-01-01", lines: [], store_name: "S", payments: [], subtotal: 0, tax_total: 0, discount_total: 0, round_off: 0, grand_total: 0 } as any;
const open = () => render(<PrintPreviewModal isOpen onClose={() => {}} data={data} />);

const control = <T extends HTMLElement>(selector: string) => document.querySelector(selector) as T;
const printer = () => control<HTMLSelectElement>("select");
const copies = () => control<HTMLInputElement>('input[type="number"][max="10"]');
const silent = () => screen.getByLabelText(/Silent Background Print/) as HTMLInputElement;
const systemDialog = () => screen.getByLabelText(/Force Native OS Print Dialog/) as HTMLInputElement;

describe("PrintPreviewModal, Set as Paper Default", () => {
  it("brings back the paper, printer, copies and options on reopen", async () => {
    open();
    await waitFor(() => expect(printer().value).not.toBe(""));

    fireEvent.click(screen.getByRole("button", { name: /^A5/ }));
    fireEvent.change(printer(), { target: { value: "Microsoft Print to PDF" } });
    await waitFor(() => expect(printer().value).toBe("Microsoft Print to PDF"));
    fireEvent.change(copies(), { target: { value: "3" } });
    fireEvent.click(silent());
    fireEvent.click(systemDialog());
    const wantSilent = silent().checked;

    fireEvent.click(screen.getByRole("button", { name: "Set as Paper Default" }));
    await screen.findByText(/saved as default/i);
    cleanup();

    open();
    await waitFor(() => expect(printer().value).toBe("Microsoft Print to PDF"));
    expect(copies().value).toBe("3");
    expect(silent().checked).toBe(wantSilent);
    expect(systemDialog().checked).toBe(true);
    expect(screen.getByRole("button", { name: /^A5/ }).className).toContain("border-accent");
  });
});
