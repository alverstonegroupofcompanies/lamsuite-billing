import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { configure, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { PosBillingPage } from "./PosBillingPage";
import { posCartService } from "../lib/billing/posCartService";
import { getMockDatabase, sqliteStorage } from "../lib/db/sqliteStorage";
import { memoryCache } from "../lib/data/memoryCache";
import { withMasters } from "../test/mastersFixture";
import { resetMockHandlers } from "../lib/ipc/ipcBridge";

// jsdom ships no scrollIntoView, and the till scrolls the highlighted row into view.
Element.prototype.scrollIntoView = vi.fn();

// Each add goes through an async mock-IPC write; under a full parallel run the
// library default of 1 s expires on a loaded machine, so give these waits room.
configure({ asyncUtilTimeout: 5000 });

/**
 * Changing one's mind about a billed line, end to end.
 *
 * Clicking a line's product name has to open the catalog picker, picking has to chain
 * into that product's batch popup, and confirming has to rewrite the line that was
 * clicked — same row, same quantity, not a second line. Because the two popups stack,
 * the tests also check only one batch popup is ever on screen.
 */

const ALPHA = {
  id: "prod_qa_alpha",
  name: "QA Alpha Tab",
  barcode: "9000000000011",
  hsn_sac_code: "30049099",
  mrp: 100,
  sel_rate: 90,
  gst_percent: 12,
  units_per_pack: 1,
  unit_name: "pc",
  current_stock: 40,
  is_active: true,
};

const BETA = {
  id: "prod_qa_beta",
  name: "QA Beta Cap",
  barcode: "9000000000028",
  hsn_sac_code: "21069099",
  mrp: 250,
  sel_rate: 220,
  gst_percent: 18,
  units_per_pack: 10,
  unit_name: "strip",
  sub_unit_name: "capsule",
  current_stock: 60,
  is_active: true,
};

async function seedCatalog() {
  // The catalogue and its stock are the server's rows; `mastersFixture` answers the
  // masters doors from these.
  await sqliteStorage.insertRecord("products", ALPHA.id, ALPHA);
  await sqliteStorage.insertRecord("products", BETA.id, BETA);
  await sqliteStorage.insertRecord("product_batches", "batch_alpha_1", {
    id: "batch_alpha_1",
    product_id: "prod_qa_alpha",
    batch_no: "ALPHA-B1",
    expiry_date: "2029-06-30",
    stock_qty: 40,
    mrp: 100,
    selling_rate: 90,
  });
  for (const [id, batchNo] of [
    ["batch_beta_1", "BETA-B1"],
    ["batch_beta_2", "BETA-B2"],
  ] as const) {
    await sqliteStorage.insertRecord("product_batches", id, {
      id,
      product_id: "prod_qa_beta",
      batch_no: batchNo,
      expiry_date: "2030-01-31",
      stock_qty: 30,
      mrp: 250,
      selling_rate: 220,
    });
  }
}

/** Bill a product the way a cashier does: type the count and name, take what it offers. */
async function addToBill(productName: string, batchNo: string, packs: number) {
  const input = await screen.findByLabelText("Scan barcode or type product name");
  fireEvent.change(input, { target: { value: `${packs}*${productName}` } });
  fireEvent.focus(input);
  fireEvent.click(await screen.findByText(productName));

  const batchDialog = screen.queryByRole("dialog", { name: /Select Batch/ });
  if (batchDialog) fireEvent.click(await within(batchDialog).findByText(batchNo));

  try {
    await waitFor(() => expect(posCartService.getLines()).toHaveLength(1));
  } catch (err) {
    console.log("DIAG lines", JSON.stringify(posCartService.getLines().map((l) => l.product.id)));
    console.log("DIAG input", (screen.getByLabelText("Scan barcode or type product name") as HTMLInputElement).value);
    console.log("DIAG quickadd", document.body.innerHTML.includes("product-search-quick-add"));
    throw err;
  }
  expect(posCartService.getLines()[0].qty).toBe(packs);
}

async function openProductPickerForLine(productName: string) {
  fireEvent.click(screen.getByRole("button", { name: productName }));
  return screen.findByRole("dialog", { name: "Change this line's product" });
}

describe("a billing line can be re-pointed at another product (POS change line)", () => {
  beforeEach(async () => {
    resetMockHandlers();
    sqliteStorage.registerMockIpcHandlers();
    getMockDatabase().reset();
    await sqliteStorage.initDatabase();
    memoryCache.clear();
    localStorage.clear();
    posCartService.clearCart();
    vi.stubGlobal("fetch", withMasters(vi.fn()));
    await seedCatalog();
    render(
      <MemoryRouter initialEntries={["/pos"]}>
        <PosBillingPage />
      </MemoryRouter>
    );
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    memoryCache.clear();
    posCartService.clearCart();
  });

  it("chains product → batch and rewrites the clicked line in place", async () => {
    await addToBill("QA Alpha Tab", "ALPHA-B1", 3);
    expect(posCartService.getLines()[0].product.id).toBe("prod_qa_alpha");

    fireEvent.click(screen.getByRole("button", { name: "QA Alpha Tab" }));
    const picker = await screen.findByRole("dialog", { name: "Change this line's product" });

    fireEvent.change(within(picker).getByLabelText("Search catalog"), {
      target: { value: "QA Beta" },
    });
    fireEvent.click(await within(picker).findByText("QA Beta Cap"));

    await waitFor(() =>
      expect(screen.queryByRole("dialog", { name: "Change this line's product" })).toBeNull()
    );
    const batchDialog = await screen.findByRole("dialog", { name: /Select Batch/ });
    expect(screen.getAllByRole("dialog")).toHaveLength(1);
    expect(batchDialog.textContent).toContain("QA Beta Cap");

    fireEvent.click(within(batchDialog).getByText("BETA-B2"));

    await waitFor(() => expect(posCartService.getLines()[0].product.id).toBe("prod_qa_beta"));
    const line = posCartService.getLines()[0];
    // One line, still 3 packs, priced and stocked from the batch that was picked.
    expect(posCartService.getLines()).toHaveLength(1);
    expect(line.qty).toBe(3);
    expect(line.selectedBatch.id).toBe("batch_beta_2");
    expect(line.unit_price).toBe(220);
    expect(line.availableStockSnapshot).toBe(30);
    await waitFor(() => expect(screen.getByText("QA Beta Cap")).toBeInTheDocument());
    expect(screen.queryByRole("dialog", { name: /Select Batch/ })).toBeNull();
  });

  it("keeps the pack count the cashier typed when the new product packs differently", async () => {
    await addToBill("QA Alpha Tab", "ALPHA-B1", 2);

    const picker = await openProductPickerForLine("QA Alpha Tab");
    fireEvent.click(await within(picker).findByText("QA Beta Cap"));

    const batchDialog = await screen.findByRole("dialog", { name: /Select Batch/ });
    fireEvent.click(await within(batchDialog).findByText("BETA-B1"));

    await waitFor(() => expect(posCartService.getLines()[0].product.id).toBe("prod_qa_beta"));
    // 2 packs of Alpha becomes 2 strips of Beta: the typed number stands, its unit moves.
    expect(posCartService.getLines()).toHaveLength(1);
    expect(posCartService.getLines()[0].qty).toBe(2);
    expect(posCartService.getLines()[0].product.units_per_pack).toBe(10);
  });

  it("still appends a line when the batch popup is opened the usual way", async () => {
    await addToBill("QA Alpha Tab", "ALPHA-B1", 2);

    const input = screen.getByLabelText("Scan barcode or type product name");
    fireEvent.change(input, { target: { value: "2*QA Beta Cap" } });
    fireEvent.focus(input);
    fireEvent.click(await screen.findByText("QA Beta Cap"));

    const batchDialog = await screen.findByRole("dialog", { name: /Select Batch/ });
    fireEvent.click(await within(batchDialog).findByText("BETA-B2"));

    // Ctrl+B and a search both add: only a click on an existing line replaces one.
    await waitFor(() => expect(posCartService.getLines()).toHaveLength(2));
    const added = posCartService.getLines()[1];
    expect(added.product.id).toBe("prod_qa_beta");
    expect(added.selectedBatch.id).toBe("batch_beta_2");
    expect(posCartService.getLines()[0].product.id).toBe("prod_qa_alpha");
  });

  it("leaves the line alone when the cashier backs out of the picker", async () => {
    await addToBill("QA Alpha Tab", "ALPHA-B1", 1);

    const picker = await openProductPickerForLine("QA Alpha Tab");
    fireEvent.click(within(picker).getByRole("button", { name: "Cancel (Esc)" }));

    await waitFor(() =>
      expect(screen.queryByRole("dialog", { name: "Change this line's product" })).toBeNull()
    );
    expect(posCartService.getLines()).toHaveLength(1);
    expect(posCartService.getLines()[0].product.id).toBe("prod_qa_alpha");
  });
});
