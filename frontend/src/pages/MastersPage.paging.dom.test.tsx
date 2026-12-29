import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";
import { MastersPage } from "./MastersPage";
import { mastersServer, type MastersServer } from "../test/mastersServer";
import { memoryCache } from "../lib/data/memoryCache";

/** A catalogue longer than one page is scrolled and searched on the server. */

const catalogue = Array.from({ length: 1250 }, (_, i) => ({
  id: i + 1,
  name: `Item ${String(i + 1).padStart(4, "0")} TAB`,
  is_active: true,
}));

let server: MastersServer;

beforeEach(() => {
  memoryCache.clear();
  localStorage.clear();
  server = mastersServer({ products: catalogue });
  vi.stubGlobal("fetch", server.fetch);
});

afterEach(() => vi.unstubAllGlobals());

const open = () =>
  render(
    <MemoryRouter>
      <MastersPage />
    </MemoryRouter>,
  );

describe("MastersPage — product paging", () => {
  it("shows the first page and loads the next on request", async () => {
    open();
    await screen.findByText("Showing 100 of 1,250");
    expect(screen.queryByRole("cell", { name: "Item 0101 TAB" })).toBeNull();

    await userEvent.click(screen.getByRole("button", { name: "Load more" }));
    await screen.findByText("Showing 200 of 1,250");
    expect(screen.getByRole("cell", { name: "Item 0101 TAB" })).toBeTruthy();
  });

  it("loads the next page when scrolled to the end", async () => {
    open();
    await screen.findByText("Showing 100 of 1,250");
    fireEvent.scroll(screen.getByRole("tabpanel"));
    await screen.findByText("Showing 200 of 1,250");
  });

  it("searches the whole catalogue, including the middle of a name", async () => {
    open();
    await screen.findByText("Showing 100 of 1,250");
    await userEvent.type(screen.getByPlaceholderText("Search products..."), "1234 tab");

    await screen.findByText("Showing 1 of 1", undefined, { timeout: 4000 });
    expect(screen.getByRole("cell", { name: "Item 1234 TAB" })).toBeTruthy();
    expect(screen.getByTestId("masters-count-products").textContent?.replace(",", "")).toBe("1250");
  });
});
