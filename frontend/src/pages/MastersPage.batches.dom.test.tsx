import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { MastersPage } from "./MastersPage";
import { mastersServer, type MastersServer } from "../test/mastersServer";
import { memoryCache } from "../lib/data/memoryCache";

/** The batch register is read a page at a time, not whole. */

let server: MastersServer;

beforeEach(() => {
  memoryCache.clear();
  localStorage.clear();
  server = mastersServer({
    batches: Array.from({ length: 250 }, (_, i) => ({
      id: i + 1,
      product_id: 1,
      product_name: "Dolo",
      batch_no: `LOT-${String(i + 1).padStart(3, "0")}X`,
    })),
  });
  vi.stubGlobal("fetch", server.fetch);
});

afterEach(() => vi.unstubAllGlobals());

const batchReads = () =>
  server.calls.filter((c) => c.path === "/api/till/masters/batches" && c.query.page_size !== "1");

describe("MastersPage — batch paging", () => {
  it("reads one page, then the next on request, and searches the middle of a number", async () => {
    render(
      <MemoryRouter initialEntries={["/masters/batches"]}>
        <Routes>
          <Route path="/masters/:tab?" element={<MastersPage />} />
        </Routes>
      </MemoryRouter>,
    );

    await screen.findByText("Showing 100 of 250", undefined, { timeout: 8000 });
    expect(batchReads().map((c) => c.query.page_size)).toEqual(["100"]);
    expect(screen.getAllByText("Dolo").length).toBe(100);

    await userEvent.click(screen.getByRole("button", { name: "Load more" }));
    await screen.findByText("Showing 200 of 250", undefined, { timeout: 8000 });

    await userEvent.type(screen.getByPlaceholderText("Search batches..."), "249x");
    await screen.findByText("Showing 1 of 1", undefined, { timeout: 8000 });
  }, 30_000);

  it("still names the products when the server sends no names", async () => {
    server.set("products", [{ id: 1, name: "Calpol", is_active: true }]);
    server.set("batches", [{ id: 1, product_id: 1, batch_no: "B1" }]);
    render(
      <MemoryRouter initialEntries={["/masters/batches"]}>
        <Routes>
          <Route path="/masters/:tab?" element={<MastersPage />} />
        </Routes>
      </MemoryRouter>,
    );

    expect(await screen.findByRole("cell", { name: "Calpol" }, { timeout: 8000 })).toBeTruthy();
  }, 30_000);
});
