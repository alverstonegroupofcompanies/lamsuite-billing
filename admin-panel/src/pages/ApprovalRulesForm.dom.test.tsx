import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { ApprovalRulesForm } from "./ApprovalRulesForm";

const api = vi.hoisted(() => ({ get: vi.fn(), put: vi.fn() }));
vi.mock("../services/api", () => ({ api }));

describe("approval rules", () => {
  beforeEach(() => {
    api.get.mockResolvedValue({
      profile: {
        permissions: {
          discount: { max_pct: 20, approval_pct: 10 },
          price_override: { allowed: true, approval_pct: 10 },
          edits: { approval_required: true },
        },
      },
    });
    api.put.mockResolvedValue({});
  });

  it("starts edit and cancel approval ticked, and switches cancel off on its own", async () => {
    api.get.mockResolvedValue({ profile: { permissions: { edits: {}, cancellations: {} } } });
    api.put.mockClear();
    const user = userEvent.setup();
    render(<ApprovalRulesForm counter={{ id: 3, counter_name: "Front" }} others={[]} onSaved={vi.fn()} />);

    expect(await screen.findByLabelText("Editing a saved bill")).toBeChecked();
    await user.click(screen.getByLabelText("Cancelling a bill"));
    await user.click(screen.getByRole("button", { name: "Save rules" }));

    await waitFor(() => expect(api.put).toHaveBeenCalled());
    expect(api.put.mock.calls[0][1].profile).toMatchObject({
      edits: { till_approval: true },
      cancellations: { till_approval: false, approval_required: false },
    });
  });

  it("saves null for every rule that is switched off, on every chosen counter", async () => {
    const user = userEvent.setup();
    const onSaved = vi.fn();
    render(<ApprovalRulesForm counter={{ id: 3, counter_name: "Front" }} others={[{ id: 4 }]} onSaved={onSaved} />);

    await user.click(await screen.findByRole("button", { name: "Turn all off" }));
    await user.click(screen.getByLabelText("Apply to all 2 counters of this store"));
    await user.click(screen.getByRole("button", { name: "Save rules" }));

    await waitFor(() => expect(onSaved).toHaveBeenCalled());
    expect(api.put.mock.calls.map((call) => call[0])).toEqual([
      "/admin/counters/3/profile",
      "/admin/counters/4/profile",
    ]);
    expect(api.put.mock.calls[0][1].profile).toEqual({
      discount: { approval_pct: null, max_pct: 20 },
      price_override: { approval_pct: null },
      returns: { approval_value_limit: null },
      stock_adjustments: { approval_limit_qty: null },
      edits: { till_approval: false, approval_required: false },
      cancellations: { till_approval: false, approval_required: false },
      sell_beyond_stock: { approval_required: false },
    });
  });
});
