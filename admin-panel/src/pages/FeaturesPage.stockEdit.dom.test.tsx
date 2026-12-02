import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { FeaturesPage } from "./FeaturesPage";

vi.mock("../context/AuthContext", () => ({
  useAuth: () => ({
    activeStore: { id: 7, name: "Alpha Store", code: "STR007" },
    stores: [{ id: 7, name: "Alpha Store", code: "STR007" }],
    hasPermission: () => true,
  }),
}));

const calls: Array<{ method: string; url: string; body: any }> = [];

function installApi(featureFlags: Record<string, boolean>) {
  vi.spyOn(global, "fetch").mockImplementation((async (input: any, init: any = {}) => {
    const method = String(init.method || "GET").toUpperCase();
    const url = typeof input === "string" ? input : String(input?.url);
    const body = init.body ? JSON.parse(String(init.body)) : undefined;
    calls.push({ method, url, body });

    const payload = {
      store_id: 7,
      store_name: "Alpha Store",
      all_available_menus: [{ id: "pos", name: "POS Billing", description: "Billing counter" }],
      enabled_menu_items: ["pos"],
      feature_flags: featureFlags,
      version: 4,
    };
    return new Response(JSON.stringify(payload), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  }) as typeof fetch);
}

/**
 * The server answers for a store that never saved the switch, so the panel shows the
 * closed position rather than a blank an owner would have to guess at. Opening it is
 * the only way a till ever sees a Stock Qty field in the Alt+E editor.
 */
describe("Menu & Feature Control owns the POS Stock Qty override", () => {
  beforeEach(() => {
    calls.length = 0;
    vi.stubGlobal("alert", vi.fn());
  });

  it("lists the switch as closed for a store that never set it", async () => {
    installApi({ allow_pos_stock_edit: false, allow_offline_billing: true });

    render(<FeaturesPage />);

    const card = await screen.findByText(/Stock Qty Override from the Billing Screen/);
    expect(card).toBeInTheDocument();
    expect(screen.getByText(/Product and batch switching stay available either way/)).toBeInTheDocument();
  });

  it("opens the override for the store in scope", async () => {
    installApi({ allow_pos_stock_edit: false, allow_offline_billing: true });

    render(<FeaturesPage />);

    fireEvent.click(await screen.findByText(/Stock Qty Override from the Billing Screen/));
    fireEvent.click(screen.getByRole("button", { name: /Apply Feature Config/ }));

    await waitFor(() =>
      expect(calls.some((c) => c.method === "PUT" && c.url.endsWith("/admin/stores/7/features"))).toBe(true)
    );
    const save = calls.find((c) => c.method === "PUT")!;
    expect(save.body.feature_flags.allow_pos_stock_edit).toBe(true);
  });

  it("closes the override again without disturbing the switches beside it", async () => {
    installApi({ allow_pos_stock_edit: true, allow_offline_billing: true });

    render(<FeaturesPage />);

    fireEvent.click(await screen.findByText(/Stock Qty Override from the Billing Screen/));
    fireEvent.click(screen.getByRole("button", { name: /Apply Feature Config/ }));

    await waitFor(() => expect(calls.some((c) => c.method === "PUT")).toBe(true));
    const save = calls.find((c) => c.method === "PUT")!;
    expect(save.body.feature_flags.allow_pos_stock_edit).toBe(false);
    expect(save.body.feature_flags.allow_offline_billing).toBe(true);
  });
});
