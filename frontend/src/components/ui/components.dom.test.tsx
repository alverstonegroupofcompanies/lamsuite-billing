import React, { useState } from "react";
import { describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { Dialog, ConfirmDialog, ConfirmProvider, useConfirm } from "./Dialog";
import { Select, Combobox, type SelectOption } from "./Select";
import { DataTable, type Column } from "./DataTable";
import { FormFlow } from "./FormFlow";
import { NumberInput } from "./Input";
import { DatePicker, parseDmy, formatDmy } from "./DatePicker";
import { StatusTag } from "./StatusTag";
import { Button } from "./Button";

const wait = (ms = 20) => act(() => new Promise((r) => setTimeout(r, ms)));

describe("Dialog", () => {
  function Harness({ onClose = () => {} }: { onClose?: () => void }) {
    const [open, setOpen] = useState(false);
    return (
      <>
        <button onClick={() => setOpen(true)}>Open</button>
        <Dialog
          open={open}
          onClose={() => {
            onClose();
            setOpen(false);
          }}
          title="Batch and expiry"
          footer={<button>Save</button>}
        >
          <input aria-label="Batch" />
          <input aria-label="Expiry" />
        </Dialog>
      </>
    );
  }

  it("traps Tab inside, closes on Esc and returns focus to the opener", async () => {
    const user = userEvent.setup();
    render(<Harness />);
    const opener = screen.getByText("Open");
    await user.click(opener);
    await wait();
    const close = screen.getByRole("button", { name: "Close" });
    expect(document.activeElement).toBe(close);
    await user.tab();
    expect(document.activeElement).toBe(screen.getByLabelText("Batch"));
    await user.tab();
    await user.tab();
    expect(document.activeElement).toBe(screen.getByText("Save"));
    await user.tab(); // wraps
    expect(document.activeElement).toBe(close);
    await user.tab({ shift: true }); // wraps back
    expect(document.activeElement).toBe(screen.getByText("Save"));

    await user.keyboard("{Escape}");
    await wait();
    expect(screen.queryByText("Batch and expiry")).toBeNull();
    expect(document.activeElement).toBe(opener);
  });

  it("labels the dialog by its title", async () => {
    const user = userEvent.setup();
    render(<Harness />);
    await user.click(screen.getByText("Open"));
    expect(screen.getByRole("dialog", { name: "Batch and expiry" })).toBeInTheDocument();
  });
});

describe("ConfirmDialog", () => {
  it("focuses confirm and Enter confirms; Esc cancels", async () => {
    const user = userEvent.setup();
    const onConfirm = vi.fn();
    const onCancel = vi.fn();
    const { rerender } = render(
      <ConfirmDialog open title="Clear the bill?" confirmLabel="Clear" onConfirm={onConfirm} onCancel={onCancel} />,
    );
    await wait();
    expect(document.activeElement).toHaveTextContent("Clear");
    await user.keyboard("{Enter}");
    expect(onConfirm).toHaveBeenCalledTimes(1);

    rerender(<ConfirmDialog open title="Clear the bill?" confirmLabel="Clear" onConfirm={onConfirm} onCancel={onCancel} />);
    await user.keyboard("{Escape}");
    expect(onCancel).toHaveBeenCalledTimes(1);
  });

  it("starts on Cancel for a danger confirm, so a stray Enter deletes nothing", async () => {
    const user = userEvent.setup();
    const onConfirm = vi.fn();
    const onCancel = vi.fn();
    render(<ConfirmDialog open tone="danger" title="Delete batch?" confirmLabel="Delete" onConfirm={onConfirm} onCancel={onCancel} />);
    await wait();
    expect(document.activeElement).toHaveTextContent("Cancel");
    await user.keyboard("{Enter}");
    expect(onConfirm).not.toHaveBeenCalled();
    expect(onCancel).toHaveBeenCalled();
  });

  it("useConfirm resolves true or false", async () => {
    const user = userEvent.setup();
    let result: boolean | undefined;
    function Asker() {
      const confirm = useConfirm();
      return <button onClick={async () => (result = await confirm({ title: "Hold this bill?", confirmLabel: "Hold" }))}>Ask</button>;
    }
    render(
      <ConfirmProvider>
        <Asker />
      </ConfirmProvider>,
    );
    await user.click(screen.getByText("Ask"));
    await wait();
    await user.click(screen.getByRole("button", { name: "Hold" }));
    await waitFor(() => expect(result).toBe(true));
  });
});

const payModes: SelectOption[] = [
  { value: "cash", label: "Cash" },
  { value: "card", label: "Card" },
  { value: "upi", label: "UPI" },
  { value: "credit", label: "Credit", disabled: true },
];

describe("Select", () => {
  it("opens with arrows, picks with Enter and type-ahead jumps", async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    render(<Select aria-label="Payment" value="cash" onChange={onChange} options={payModes} />);
    const box = screen.getByRole("combobox", { name: "Payment" });
    box.focus();
    await user.keyboard("{ArrowDown}");
    expect(box).toHaveAttribute("aria-expanded", "true");
    await user.keyboard("{ArrowDown}{Enter}");
    expect(onChange).toHaveBeenLastCalledWith("card");
    await user.keyboard("u");
    expect(onChange).toHaveBeenLastCalledWith("upi");
  });

  it("skips disabled options", async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    render(<Select aria-label="Payment" value="upi" onChange={onChange} options={payModes} />);
    screen.getByRole("combobox").focus();
    await user.keyboard("{ArrowDown}{ArrowDown}{Enter}");
    expect(onChange).toHaveBeenLastCalledWith("cash");
  });

  it("first Esc closes only the list inside a dialog", async () => {
    const user = userEvent.setup();
    const onClose = vi.fn();
    function InDialog() {
      const [v, setV] = useState<string | null>("cash");
      return (
        <Dialog open onClose={onClose} title="Settle">
          <Select aria-label="Payment" value={v} onChange={setV} options={payModes} />
        </Dialog>
      );
    }
    render(<InDialog />);
    await wait();
    const box = screen.getByRole("combobox", { name: "Payment" });
    box.focus();
    await user.keyboard("{ArrowDown}");
    expect(box).toHaveAttribute("aria-expanded", "true");
    await user.keyboard("{Escape}");
    await wait();
    expect(box).toHaveAttribute("aria-expanded", "false");
    expect(onClose).not.toHaveBeenCalled();
    await user.keyboard("{Escape}");
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});

describe("Combobox", () => {
  it("filters as you type and Enter picks the highlighted match", async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    function Harness() {
      const [q, setQ] = useState("");
      const [v, setV] = useState<string | null>(null);
      return (
        <Combobox
          aria-label="Doctor"
          value={v}
          onChange={(nv, o) => {
            setV(nv);
            onChange(nv, o);
          }}
          query={q}
          onQueryChange={setQ}
          options={[
            { value: "1", label: "Dr. Anitha Varghese" },
            { value: "2", label: "Dr. Rajesh Nair" },
          ]}
        />
      );
    }
    render(<Harness />);
    const input = screen.getByRole("combobox", { name: "Doctor" });
    await user.type(input, "raj");
    expect(screen.getAllByRole("option")).toHaveLength(1);
    await user.keyboard("{Enter}");
    expect(onChange).toHaveBeenLastCalledWith("2", expect.objectContaining({ label: "Dr. Rajesh Nair" }));
    expect(input).toHaveValue("Dr. Rajesh Nair");
  });
});

type Bill = { no: string; amount: number };
const billCols: Column<Bill>[] = [
  { key: "no", header: "Bill", render: (r) => r.no },
  { key: "amount", header: "Amount", numeric: true, render: (r) => r.amount.toFixed(2) },
];

describe("DataTable", () => {
  it("renders only a window of rows for long lists", () => {
    const rows = Array.from({ length: 5000 }, (_, i) => ({ no: `SB/${i}`, amount: i }));
    render(<DataTable label="Bills" columns={billCols} rows={rows} rowKey={(r) => r.no} rowHeight={30} />);
    const rendered = screen.getAllByRole("row").length;
    expect(rendered).toBeLessThan(120);
    expect(screen.getByRole("table")).toHaveAttribute("aria-rowcount", "5001");
  });

  it("moves the active row with arrows and opens it with Enter", async () => {
    const user = userEvent.setup();
    const onOpen = vi.fn();
    const rows = [
      { no: "SB/1", amount: 10 },
      { no: "SB/2", amount: 20 },
      { no: "SB/3", amount: 30 },
    ];
    render(<DataTable label="Bills" columns={billCols} rows={rows} rowKey={(r) => r.no} onRowActivate={onOpen} />);
    screen.getByRole("region", { name: "Bills" }).focus();
    await user.keyboard("{ArrowDown}{ArrowDown}{Enter}");
    expect(onOpen).toHaveBeenCalledWith(rows[1], 1);
    await user.keyboard("{End}");
    expect(screen.getByText("SB/3").closest("tr")).toHaveAttribute("aria-selected", "true");
  });

  it("right-aligns amounts in tabular figures", () => {
    render(<DataTable label="Bills" columns={billCols} rows={[{ no: "SB/1", amount: 10 }]} rowKey={(r) => r.no} />);
    const cell = screen.getByText("10.00");
    expect(cell.className).toMatch(/text-right/);
    expect(cell.className).toMatch(/tabular/);
  });

  it("shows empty, loading and error states", () => {
    const { rerender } = render(
      <DataTable label="Bills" columns={billCols} rows={[]} rowKey={(r) => r.no} empty={{ title: "No bills today" }} />,
    );
    expect(screen.getByText("No bills today")).toBeInTheDocument();
    rerender(<DataTable label="Bills" columns={billCols} rows={[]} rowKey={(r) => r.no} loading />);
    expect(screen.getByRole("status")).toHaveTextContent("Loading");
    rerender(
      <DataTable label="Bills" columns={billCols} rows={[]} rowKey={(r) => r.no} error={{ title: "Could not load bills" }} />,
    );
    expect(screen.getByRole("alert")).toHaveTextContent("Could not load bills");
  });
});

describe("FormFlow", () => {
  it("Enter moves to the next field and Shift+Enter moves back", async () => {
    const user = userEvent.setup();
    const done = vi.fn();
    render(
      <FormFlow onComplete={done}>
        <input aria-label="Name" />
        <input aria-label="Mobile" />
        <input aria-label="GSTIN" />
      </FormFlow>,
    );
    screen.getByLabelText("Name").focus();
    await user.keyboard("{Enter}");
    expect(document.activeElement).toBe(screen.getByLabelText("Mobile"));
    await user.keyboard("{Shift>}{Enter}{/Shift}");
    expect(document.activeElement).toBe(screen.getByLabelText("Name"));
    screen.getByLabelText("GSTIN").focus();
    await user.keyboard("{Enter}");
    expect(done).toHaveBeenCalled();
  });

  it("lets an open dropdown pick with Enter, then moves on", async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    render(
      <FormFlow>
        <Select aria-label="Payment" value="cash" onChange={onChange} options={payModes} />
        <input aria-label="Amount" />
      </FormFlow>,
    );
    screen.getByRole("combobox").focus();
    await user.keyboard("{ArrowDown}{ArrowDown}{Enter}");
    expect(onChange).toHaveBeenCalledWith("card");
    await waitFor(() => expect(document.activeElement).toBe(screen.getByLabelText("Amount")));
  });
});

describe("NumberInput", () => {
  it("shows Indian grouping at rest and the plain number while editing", async () => {
    const user = userEvent.setup();
    function Harness() {
      const [v, setV] = useState<number | null>(123456);
      return <NumberInput aria-label="Amount" value={v} onValueChange={setV} />;
    }
    render(<Harness />);
    const input = screen.getByLabelText("Amount");
    expect(input).toHaveValue("1,23,456.00");
    await user.click(input);
    expect(input).toHaveValue("123456");
    await user.clear(input);
    await user.type(input, "2500.5");
    fireEvent.blur(input);
    expect(input).toHaveValue("2,500.50");
  });
});

describe("NumberInput focus race", () => {
  it("does not select (and so steal focus back) after focus has moved on", async () => {
    render(
      <>
        <NumberInput aria-label="MRP" value={204.4} onValueChange={() => {}} />
        <input aria-label="Next" />
      </>,
    );
    const mrp = screen.getByLabelText("MRP") as HTMLInputElement;
    const spy = vi.spyOn(mrp, "select");
    act(() => mrp.focus());
    act(() => screen.getByLabelText("Next").focus()); // a fast Tab, before the timer
    await wait();
    expect(spy).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(screen.getByLabelText("Next"));
  });
});

describe("Dropdowns inside dialogs", () => {
  it("render the list in a floating layer so a scrolling dialog body cannot clip it", async () => {
    const user = userEvent.setup();
    render(
      <Dialog open onClose={() => {}} title="Settle">
        <Select aria-label="Payment" value="cash" onChange={() => {}} options={payModes} />
      </Dialog>,
    );
    await wait();
    screen.getByRole("combobox", { name: "Payment" }).focus();
    await user.keyboard("{ArrowDown}");
    const list = screen.getByRole("listbox");
    expect(list.closest("[data-popover]")).not.toBeNull();
    expect(list.closest("section")).toBeNull();
    expect(document.activeElement).toBe(screen.getByRole("combobox", { name: "Payment" }));
  });
});

describe("DatePicker", () => {
  it("parses typed dates in dd/mm/yyyy and short forms", () => {
    const today = new Date(2026, 11, 17);
    expect(parseDmy("17/01/2026", today)).toBe("2026-01-17");
    expect(parseDmy("17-1-26", today)).toBe("2026-01-17");
    expect(parseDmy("170126", today)).toBe("2026-01-17");
    expect(parseDmy("5/3", today)).toBe("2026-03-05");
    expect(parseDmy("t", today)).toBe("2026-12-17");
    expect(parseDmy("31/02/2026", today)).toBeNull();
    expect(formatDmy("2026-01-07")).toBe("07/01/2026");
  });

  it("opens with Alt+Down and moves by arrow keys", async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    render(<DatePicker aria-label="Bill date" value="2026-01-15" onChange={onChange} />);
    const input = screen.getByLabelText("Bill date");
    input.focus();
    await user.keyboard("{Alt>}{ArrowDown}{/Alt}");
    await wait();
    expect(screen.getByRole("grid")).toBeInTheDocument();
    await user.keyboard("{ArrowRight}{ArrowDown}{Enter}");
    expect(onChange).toHaveBeenCalledWith("2026-01-23");
  });
});

describe("Status and buttons", () => {
  it("never shows status by colour alone", () => {
    render(<StatusTag tone="warn">Near expiry</StatusTag>);
    const tag = screen.getByText("Near expiry").parentElement!;
    expect(tag.querySelector("svg")).not.toBeNull();
  });

  it("shows the shortcut on the button and exposes it", () => {
    render(
      <Button variant="primary" shortcut="F12">
        Settle
      </Button>,
    );
    const btn = screen.getByRole("button", { name: /Settle/ });
    expect(btn).toHaveAttribute("aria-keyshortcuts", "F12");
    expect(btn).toHaveTextContent("F12");
  });
});
