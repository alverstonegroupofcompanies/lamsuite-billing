import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, waitFor, fireEvent } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { TradingMappingsPage } from "./TradingMappingsPage";

/** IST-003 — the owner's mapping manager: list, add, delete, dry-run import, unmapped view. */

const mockGet = vi.fn();
const mockPost = vi.fn();
const mockDelete = vi.fn();

vi.mock("../services/api", () => ({
  api: {
    get: (...a: any[]) => mockGet(...a),
    post: (...a: any[]) => mockPost(...a),
    delete: (...a: any[]) => mockDelete(...a),
    put: vi.fn(),
  },
}));

const link = {
  id: 11, seller_store_id: 1, buyer_store_id: 2, status: "active",
  seller_store: { id: 1, name: "Main Branch" }, buyer_store: { id: 2, name: "City Branch" },
};
const mapping = {
  id: 5, source_product_id: 100, dest_product_id: 200, matched_by: "manual",
  sourceProduct: { id: 100, name: "Crocin 650", barcode: "8901000000011" },
  destProduct: { id: 200, name: "Paracetamol 650", barcode: "8901000000099" },
};

beforeEach(() => {
  vi.clearAllMocks();
  mockGet.mockImplementation((url: string) => {
    if (url === "/admin/trading/links") return Promise.resolve({ links: [link] });
    if (url === "/admin/trading/mappings") return Promise.resolve({ mappings: [mapping] });
    if (url === "/admin/trading/mappings/unmapped") return Promise.resolve({ products: [{ id: 300, name: "Dolo 500", barcode: "8901000000300" }] });
    return Promise.resolve({});
  });
});

describe("TradingMappingsPage", () => {
  it("lists the pair's mappings and the unmapped products once a pair is chosen", async () => {
    render(<TradingMappingsPage />);
    // A single active pair is chosen for the owner.
    expect(await screen.findByText("Crocin 650")).toBeInTheDocument();
    expect(screen.getByText("Paracetamol 650")).toBeInTheDocument();
    expect(screen.getByText("Dolo 500")).toBeInTheDocument();
    expect(mockGet).toHaveBeenCalledWith("/admin/trading/mappings", { link_id: "11" });
  });

  it("adds a mapping through the import door and shows the server's refusal by name", async () => {
    const user = userEvent.setup();
    mockPost.mockResolvedValueOnce({ results: [{ row: 1, status: "error", message: "No product matches 'Zzz' in City Branch" }] });
    render(<TradingMappingsPage />);
    await screen.findByText("Crocin 650");

    await user.type(screen.getByLabelText("Seller product"), "8901000000011");
    await user.type(screen.getByLabelText("Buyer product"), "Zzz");
    await user.click(screen.getByRole("button", { name: /Add \/ replace mapping/ }));

    expect(await screen.findByText(/No product matches 'Zzz'/)).toBeInTheDocument();
    expect(mockPost).toHaveBeenCalledWith("/admin/trading/mappings/import", {
      link_id: 11,
      rows: [{ source_barcode: "8901000000011", dest_name: "Zzz" }],
    });
  });

  it("previews an import without saving, then imports only after the owner confirms", async () => {
    const user = userEvent.setup();
    mockPost.mockImplementation((_url: string, body: any) =>
      Promise.resolve({
        dry_run: body.dry_run, imported: body.dry_run ? 1 : 1, failed: 1,
        results: [{ row: 1, status: "ok" }, { row: 2, status: "error", message: "Unknown buyer product" }],
      })
    );
    render(<TradingMappingsPage />);
    await screen.findByText("Crocin 650");

    fireEvent.change(screen.getByLabelText("Mapping rows"), {
      target: { value: "seller_product,buyer_product\n8901000000011,8901000000099\n8901000000012,nothing" },
    });
    await user.click(screen.getByRole("button", { name: /Preview/ }));

    expect(await screen.findByText(/Preview: 1 valid, 1 with errors/)).toBeInTheDocument();
    expect(screen.getByText(/Row 2: Unknown buyer product/)).toBeInTheDocument();
    expect(mockPost.mock.calls[0][1].dry_run).toBe(true);

    await user.click(screen.getByRole("button", { name: /Import 1 valid row/ }));
    await waitFor(() => expect(mockPost.mock.calls[1][1].dry_run).toBe(false));
  });

  it("deletes a mapping only after confirmation", async () => {
    const user = userEvent.setup();
    mockDelete.mockResolvedValue({ success: true });
    render(<TradingMappingsPage />);
    await screen.findByText("Crocin 650");

    await user.click(screen.getByRole("button", { name: /Delete mapping for Crocin 650/ }));
    expect(mockDelete).not.toHaveBeenCalled();
    await user.click(await screen.findByRole("button", { name: "Delete mapping" }));
    await waitFor(() => expect(mockDelete).toHaveBeenCalledWith("/admin/trading/mappings/5"));
  });
});
