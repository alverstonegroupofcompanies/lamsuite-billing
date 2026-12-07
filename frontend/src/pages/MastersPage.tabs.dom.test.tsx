import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, Route, Routes, useLocation, useNavigate, type NavigateFunction } from "react-router-dom";
import { MastersPage } from "./MastersPage";
import { mastersServer, type MastersServer } from "../test/mastersServer";
import { memoryCache } from "../lib/data/memoryCache";
import { prefs } from "../lib/prefs";
import { companySettingsService } from "../lib/settings/companySettingsService";

/**
 * Masters navigation: the six sections are a real tablist under the header, the
 * tab lives in the route, the badges are the store's totals, the keyboard reaches
 * every tab, and doctor/patient filters belong to pharmacies only.
 */

const product = (id: number, name: string) => ({
  id,
  name,
  barcode: `89000000000${id}`,
  mrp: 10,
  sel_rate: 9,
  gst_percent: 12,
  is_active: true,
});

let server: MastersServer;

interface Probe {
  state: { location: { pathname: string } };
  navigate: (delta: number) => void;
  dispose: () => void;
}

function renderAt(path: string): Probe {
  const probe = { location: { pathname: path }, go: null as NavigateFunction | null };
  const Spy = () => {
    probe.location = useLocation();
    probe.go = useNavigate();
    return null;
  };
  const view = render(
    <MemoryRouter initialEntries={[path]}>
      <Routes>
        <Route
          path="/masters/:tab?"
          element={
            <>
              <MastersPage />
              <Spy />
            </>
          }
        />
      </Routes>
    </MemoryRouter>
  );
  return {
    state: {
      get location() {
        return probe.location;
      },
    },
    navigate: (delta: number) => probe.go?.(delta),
    dispose: () => view.unmount(),
  };
}

const selectedTab = () => screen.getAllByRole("tab").find((t) => t.getAttribute("aria-selected") === "true");

function storeType(type: string) {
  const real = companySettingsService.getSettings();
  vi.spyOn(companySettingsService, "getSettings").mockReturnValue({ ...real, store_type: type } as typeof real);
}

beforeEach(() => {
  memoryCache.clear();
  localStorage.clear();
  server = mastersServer({
    products: [product(1, "Paracetamol"), product(2, "Cetirizine"), product(3, "Dolo")],
    parties: [
      { id: 51, type: "customer", name: "Sita Traders", is_active: true },
      { id: 52, type: "supplier", name: "Medline", is_active: true },
    ],
  });
  vi.stubGlobal("fetch", server.fetch);
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("MastersPage — tab bar", () => {
  it("puts six tabs in a tablist and keeps the header to the title and one Import / Export menu", async () => {
    renderAt("/masters/products");
    const list = screen.getByRole("tablist", { name: "Master data" });
    expect(within(list).getAllByRole("tab").map((t) => t.textContent?.match(/^[A-Za-z ]+/)?.[0].trim())).toEqual([
      "Products",
      "Batches",
      "Parties",
      "Discounts",
      "Units",
      "Charge Heads",
    ]);
    expect(screen.getByRole("button", { name: /Import \/ Export/ })).toBeTruthy();
    expect(screen.queryByRole("button", { name: /^Export$/ })).toBeNull();
    expect(screen.queryByText(/Sync Catalog/)).toBeNull();
    expect(screen.getByRole("tabpanel").getAttribute("aria-labelledby")).toBe(selectedTab()?.id);
  });

  it("shows the server's totals on the badges, asked for as a count", async () => {
    renderAt("/masters/products");
    await waitFor(() => expect(screen.getByTestId("masters-count-products").textContent).toBe("3"));
    expect(screen.getByTestId("masters-count-parties").textContent).toBe("2");
    const countAsk = server.calls.find(
      (c) => c.path === "/api/till/masters/products" && c.query.page_size === "1"
    );
    expect(countAsk).toBeTruthy();
  });

  it("re-reads the totals when the import wizard closes", async () => {
    renderAt("/masters/products");
    await waitFor(() => expect(screen.getByTestId("masters-count-products").textContent).toBe("3"));

    await userEvent.click(screen.getByRole("button", { name: /Import Products/ }));
    server.set("products", [product(1, "A"), product(2, "B"), product(3, "C"), product(4, "D"), product(5, "E")]);
    fireEvent.keyDown(window, { key: "Escape" });

    await waitFor(() => expect(screen.getByTestId("masters-count-products").textContent).toBe("5"));
  });

  it("changes the route on click, and back/forward follow it", async () => {
    const router = renderAt("/masters/products");
    await userEvent.click(screen.getByRole("tab", { name: /Parties/ }));
    expect(router.state.location.pathname).toBe("/masters/parties");
    expect(screen.getByRole("searchbox", { name: "Search parties" }).getAttribute("placeholder")).toBe("Search parties...");
    expect(screen.getByRole("button", { name: "Add Party" })).toBeTruthy();

    await userEvent.click(screen.getByRole("tab", { name: /Charge Heads/ }));
    expect(router.state.location.pathname).toBe("/masters/charge-heads");

    act(() => router.navigate(-1));
    expect(selectedTab()?.textContent).toMatch(/^Parties/);
    act(() => router.navigate(1));
    expect(selectedTab()?.textContent).toMatch(/^Charge Heads/);
  });

  it("opens /masters on the tab this counter used last", async () => {
    const first = renderAt("/masters/units");
    expect(first.state.location.pathname).toBe("/masters/units");
    expect(prefs.get("masters_tab.default")).toBe("units");
    first.dispose();

    const second = renderAt("/masters");
    await waitFor(() => expect(second.state.location.pathname).toBe("/masters/units"));
    expect(selectedTab()?.textContent).toMatch(/^Units/);
  });

  it("falls back to Products for an unknown tab", async () => {
    const router = renderAt("/masters/nonsense");
    await waitFor(() => expect(router.state.location.pathname).toBe("/masters/products"));
  });
});

describe("MastersPage — keyboard", () => {
  it("Alt+1..6 jump to each tab", async () => {
    const router = renderAt("/masters/products");
    const expected = ["products", "batches", "parties", "discounts", "units", "charge-heads"];
    for (let i = expected.length; i >= 1; i--) {
      fireEvent.keyDown(window, { key: String(i), code: `Digit${i}`, altKey: true });
      await waitFor(() => expect(router.state.location.pathname).toBe(`/masters/${expected[i - 1]}`));
    }
  });

  it("Alt+digit works on macOS, where Alt changes the typed character", async () => {
    const router = renderAt("/masters/products");
    fireEvent.keyDown(window, { key: "£", code: "Digit3", altKey: true });
    await waitFor(() => expect(router.state.location.pathname).toBe("/masters/parties"));
  });

  it("Ctrl+] and Ctrl+[ step through the tabs and wrap", async () => {
    const router = renderAt("/masters/products");
    fireEvent.keyDown(window, { key: "]", code: "BracketRight", ctrlKey: true });
    await waitFor(() => expect(router.state.location.pathname).toBe("/masters/batches"));
    fireEvent.keyDown(window, { key: "[", code: "BracketLeft", ctrlKey: true });
    await waitFor(() => expect(router.state.location.pathname).toBe("/masters/products"));
    fireEvent.keyDown(window, { key: "[", code: "BracketLeft", ctrlKey: true });
    await waitFor(() => expect(router.state.location.pathname).toBe("/masters/charge-heads"));
  });

  it("arrow keys move between tabs when the tab bar has focus", async () => {
    const router = renderAt("/masters/products");
    const products = screen.getByRole("tab", { name: /Products/ });
    products.focus();
    fireEvent.keyDown(products, { key: "ArrowRight" });
    await waitFor(() => expect(router.state.location.pathname).toBe("/masters/batches"));
    expect(document.activeElement).toBe(screen.getByRole("tab", { name: /Batches/ }));
  });

  it("leaves the tab keys alone while a dialog is open", async () => {
    const router = renderAt("/masters/products");
    await userEvent.click(screen.getByRole("button", { name: "Add Product" }));
    fireEvent.keyDown(window, { key: "3", code: "Digit3", altKey: true });
    expect(router.state.location.pathname).toBe("/masters/products");
  });

  it("shows each tab's key hint from the central map", () => {
    renderAt("/masters/products");
    expect(screen.getByRole("tab", { name: /Products/ }).getAttribute("aria-keyshortcuts")).toBe("Alt+1");
    expect(screen.getByRole("tab", { name: /Charge Heads/ }).getAttribute("aria-keyshortcuts")).toBe("Alt+6");
  });
});

describe("MastersPage — party filters by store type", () => {
  it("offers Doctor and Patient filters to a pharmacy", async () => {
    storeType("pharmacy");
    renderAt("/masters/parties");
    const group = await screen.findByRole("group", { name: "Filter parties by type" });
    expect(within(group).getByRole("button", { name: "doctor" })).toBeTruthy();
    expect(within(group).getByRole("button", { name: "patient" })).toBeTruthy();
  });

  it("hides Doctor and Patient filters from any other store", async () => {
    storeType("kirana_general");
    renderAt("/masters/parties");
    const group = await screen.findByRole("group", { name: "Filter parties by type" });
    expect(within(group).queryByRole("button", { name: "doctor" })).toBeNull();
    expect(within(group).queryByRole("button", { name: "patient" })).toBeNull();
    expect(within(group).getByRole("button", { name: "supplier" })).toBeTruthy();
  });

  it("removes the Sync Parties button", async () => {
    renderAt("/masters/parties");
    await screen.findByRole("group", { name: "Filter parties by type" });
    expect(screen.queryByText(/Sync Parties/)).toBeNull();
  });
});

describe("MastersPage — empty and loading states", () => {
  it("shows a loading row, then an empty state with an Add call to action", async () => {
    renderAt("/masters/batches");
    expect(screen.getByRole("status").textContent).toMatch(/Loading batches/);
    expect(await screen.findByText(/No batches yet/)).toBeTruthy();
    const ctas = screen.getAllByRole("button", { name: "Add Batch" });
    expect(ctas.length).toBe(2); // toolbar + empty state
  });
});
