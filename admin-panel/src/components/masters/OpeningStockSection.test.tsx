// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { api } from "../../services/api";
import { OpeningStockSection } from "./OpeningStockSection";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const open = async () => {
  vi.spyOn(api, "get").mockResolvedValue({ opening_qty: 0, opening_date: null, current_qty: 40 } as never);
  const put = vi.spyOn(api, "put").mockResolvedValue({} as never);
  render(<OpeningStockSection batchId={7} onSaved={vi.fn()} onError={vi.fn()} />);
  const qty = (await screen.findByLabelText("Opening quantity")) as HTMLInputElement;
  const now = screen.getByLabelText("Stock now") as HTMLInputElement;
  return { put, qty, now };
};

describe("OpeningStockSection", () => {
  it("moves stock on hand with the opening figure until it is typed", async () => {
    const { qty, now } = await open();
    fireEvent.change(qty, { target: { value: "50" } });
    expect(now.value).toBe("90");
  });

  it("sends the counted stock when the admin types it", async () => {
    const { put, qty, now } = await open();
    fireEvent.change(qty, { target: { value: "50" } });
    fireEvent.change(now, { target: { value: "40" } });
    fireEvent.change(screen.getByLabelText("Opening date"), { target: { value: "2027-01-01" } });
    fireEvent.click(screen.getByText("Save opening stock"));

    await waitFor(() =>
      expect(put).toHaveBeenCalledWith("/admin/batches/7/opening-stock", {
        opening_qty: 50,
        opening_date: "2027-01-01",
        current_qty: 40,
      }),
    );
  });
});
