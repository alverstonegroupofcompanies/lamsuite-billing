import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { MastersPage } from "./MastersPage";
import { mastersServer, type MastersServer } from "../test/mastersServer";
import { memoryCache } from "../lib/data/memoryCache";
import { listBatches, listParties, listProducts } from "../lib/data/serverMasters";
import { productsStore } from "../lib/masters/productsStore";

/** No master list stops at the door's page size. */

const many = (count: number, row: (n: number) => Record<string, unknown>) =>
  Array.from({ length: count }, (_, i) => ({ id: i + 1, is_active: true, ...row(i + 1) }));
const pad = (n: number) => String(n).padStart(4, "0");

let server: MastersServer;

beforeEach(() => {
  memoryCache.clear();
  localStorage.clear();
  server = mastersServer({
    products: many(4500, (n) => ({ name: `Item ${pad(n)}` })),
    batches: many(2100, (n) => ({ product_id: n, batch_no: `B${pad(n)}` })),
    parties: many(2300, (n) => ({ type: "customer", name: `Party ${pad(n)}` })),
  });
  vi.stubGlobal("fetch", server.fetch);
});

afterEach(() => vi.unstubAllGlobals());

describe("master lists longer than one server page", () => {
  it("reads every product, batch and party", async () => {
    expect(await listProducts()).toHaveLength(4500);
    expect(await listBatches()).toHaveLength(2100);
    expect(await listParties()).toHaveLength(2300);
  });

  it("finds one product without downloading the catalogue", async () => {
    expect((await productsStore.getProductById("4400"))?.name).toBe("Item 4400");
    expect(server.calls.map((call) => call.path)).toEqual(["/api/products/4400"]);
  });

  it("searches all parties and draws them a hundred at a time", async () => {
    render(
      <MemoryRouter initialEntries={["/masters/parties"]}>
        <Routes>
          <Route path="/masters/:tab?" element={<MastersPage />} />
        </Routes>
      </MemoryRouter>,
    );
    await screen.findByText("Showing 100 of 2,300", undefined, { timeout: 8000 });
    await userEvent.click(screen.getByRole("button", { name: "Load more" }));
    await screen.findByText("Showing 200 of 2,300", undefined, { timeout: 8000 });

    await userEvent.type(screen.getByPlaceholderText("Search parties..."), "Party 2299");
    await screen.findByText("Showing 1 of 1", undefined, { timeout: 8000 });
  }, 30_000);
});
