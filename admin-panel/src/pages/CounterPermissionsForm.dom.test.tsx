// @vitest-environment jsdom
import React from "react";
import { describe, it, expect, vi, afterEach } from "vitest";
import { render, screen, fireEvent, waitFor, cleanup } from "@testing-library/react";
import { CounterPermissionsForm } from "./CounterPermissionsForm";
import { api } from "../services/api";

vi.mock("../services/api", () => ({ api: { get: vi.fn(), put: vi.fn() } }));

afterEach(cleanup);

describe("CounterPermissionsForm", () => {
  it("starts with everything on and keeps each counter's other screens", async () => {
    (api.get as any).mockImplementation(async (path: string) => ({
      profile: { permissions: { modules: path.includes("/7/") ? ["pos", "masters"] : ["pos", "stock", "masters"] } },
    }));
    (api.put as any).mockResolvedValue({});
    const onSaved = vi.fn();
    render(<CounterPermissionsForm counter={{ id: 7, counter_name: "C1" }} others={[{ id: 8 }]} onSaved={onSaved} />);

    const del = (await screen.findByLabelText("Delete products")) as HTMLInputElement;
    expect(del.checked).toBe(true);
    fireEvent.click(del);
    fireEvent.click(screen.getByLabelText("Apply to all 2 counters of this store"));
    fireEvent.click(screen.getByRole("button", { name: "Save permissions" }));

    await waitFor(() => expect(onSaved).toHaveBeenCalled());
    const [first, second] = (api.put as any).mock.calls;
    expect(first[1].profile.masters.delete_product).toBe(false);
    expect(first[1].profile.masters.edit_batch).toBe(true);
    expect(second[0]).toBe("/admin/counters/8/profile");
    expect(second[1].profile.modules).toEqual(["pos", "stock", "masters"]);
  });
});
