import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { TradingLinksPage } from "./TradingLinksPage";

/**
 * IST-001/002 — the owner's trading pairs. A link is created only after both
 * legs are explicitly picked, settings saves send exactly the settings fields,
 * and an unlink the server refuses (documents pending) shows the server's own
 * message rather than a generic failure.
 */

const mockGet = vi.fn();
const mockPost = vi.fn();
const mockPut = vi.fn();
const mockDelete = vi.fn();

vi.mock("../services/api", () => ({
  api: {
    get: (...args: any[]) => mockGet(...args),
    post: (...args: any[]) => mockPost(...args),
    put: (...args: any[]) => mockPut(...args),
    delete: (...args: any[]) => mockDelete(...args),
  },
}));

vi.mock("../context/AuthContext", () => ({
  useAuth: () => ({
    hasPermission: () => true,
    user: { id: 1, role: "super_admin" },
  }),
}));

const link = {
  id: 11,
  seller_store_id: 1,
  buyer_store_id: 2,
  enabled: true,
  auto_accept: false,
  buyer_rate_rule: "seller_rate",
  mismatch_tolerance_paise: 250,
  notify_on_send: true,
  notify_on_post: true,
  notify_on_return: true,
  status: "active",
  version: 1,
  seller_store: { id: 1, name: "Main Branch", gstin: "32AAAAA0000A1Z5" },
  buyer_store: { id: 2, name: "City Branch", gstin: "29BBBBB1111B1Z6" },
  pending_documents_count: 2,
};

const stores = [
  { id: 1, name: "Main Branch", gstin: "32AAAAA0000A1Z5" },
  { id: 2, name: "City Branch", gstin: "29BBBBB1111B1Z6" },
  { id: 3, name: "Depot", gstin: null },
];

beforeEach(() => {
  vi.clearAllMocks();
  mockGet.mockImplementation((url: string) => {
    if (url.includes("/admin/trading/links")) return Promise.resolve({ links: [link] });
    if (url.includes("/admin/stores")) return Promise.resolve({ data: stores });
    return Promise.resolve({});
  });
  mockPost.mockResolvedValue({ success: true, link });
  mockPut.mockResolvedValue({ success: true, link });
  mockDelete.mockResolvedValue({ success: true });
});

describe("TradingLinksPage — list", () => {
  it("renders each pair with names, GSTINs, tolerance in rupees and pending count", async () => {
    render(<TradingLinksPage />);

    expect(await screen.findByText("Main Branch")).toBeInTheDocument();
    expect(screen.getByText("City Branch")).toBeInTheDocument();
    expect(screen.getByText("32AAAAA0000A1Z5")).toBeInTheDocument();
    expect(screen.getByText("29BBBBB1111B1Z6")).toBeInTheDocument();
    expect(screen.getByText("₹2.50")).toBeInTheDocument();
    expect(screen.getByText("2")).toBeInTheDocument();
    expect(screen.getByText("Active")).toBeInTheDocument();
    // "Enabled" appears as the column header and as the row's badge.
    expect(screen.getAllByText("Enabled")).toHaveLength(2);
  });

  it("shows the empty state when there are no links", async () => {
    mockGet.mockImplementation((url: string) => {
      if (url.includes("/admin/trading/links")) return Promise.resolve({ links: [] });
      if (url.includes("/admin/stores")) return Promise.resolve({ data: stores });
      return Promise.resolve({});
    });
    render(<TradingLinksPage />);

    expect(await screen.findByText(/No trading links yet/i)).toBeInTheDocument();
  });
});

describe("TradingLinksPage — create dialog", () => {
  it("requires both store picks before it will create a link, then sends the defaults", async () => {
    render(<TradingLinksPage />);
    await userEvent.click(await screen.findByRole("button", { name: /Link Stores/i }));

    const seller = screen.getByLabelText(/Seller store/i) as HTMLSelectElement;
    const buyer = screen.getByLabelText(/Buyer store/i) as HTMLSelectElement;
    // Neither leg is silently pre-selected.
    expect(seller.value).toBe("");
    expect(buyer.value).toBe("");

    const create = screen.getByRole("button", { name: "Create Link" });
    expect(create).toBeDisabled();

    await userEvent.selectOptions(seller, "1");
    expect(create).toBeDisabled();

    await userEvent.selectOptions(buyer, "2");
    expect(create).toBeEnabled();

    await userEvent.click(create);
    await waitFor(() =>
      expect(mockPost).toHaveBeenCalledWith("/admin/trading/links", {
        seller_store_id: 1,
        buyer_store_id: 2,
        enabled: true,
        auto_accept: false,
        buyer_rate_rule: "seller_rate",
        mismatch_tolerance_paise: 0,
        notify_on_send: true,
        notify_on_post: true,
        notify_on_return: true,
      })
    );
  });

  it("refuses a self-link without calling the server", async () => {
    render(<TradingLinksPage />);
    await userEvent.click(await screen.findByRole("button", { name: /Link Stores/i }));

    await userEvent.selectOptions(screen.getByLabelText(/Seller store/i), "1");
    await userEvent.selectOptions(screen.getByLabelText(/Buyer store/i), "1");
    await userEvent.click(screen.getByRole("button", { name: "Create Link" }));

    expect(await screen.findByText(/cannot trade with itself/i)).toBeInTheDocument();
    expect(mockPost).not.toHaveBeenCalled();
  });
});

describe("TradingLinksPage — settings edit", () => {
  it("saves exactly the settings fields to the link's PUT endpoint", async () => {
    render(<TradingLinksPage />);
    await userEvent.click(await screen.findByTitle("Edit link settings"));

    const tolerance = screen.getByLabelText(/Mismatch tolerance/i);
    await userEvent.clear(tolerance);
    await userEvent.type(tolerance, "500");
    await userEvent.click(screen.getByLabelText("Auto-accept incoming documents"));

    await userEvent.click(screen.getByRole("button", { name: "Save Settings" }));
    await waitFor(() =>
      expect(mockPut).toHaveBeenCalledWith("/admin/trading/links/11", {
        enabled: true,
        auto_accept: true,
        buyer_rate_rule: "seller_rate",
        mismatch_tolerance_paise: 500,
        notify_on_send: true,
        notify_on_post: true,
        notify_on_return: true,
      })
    );
  });
});

describe("TradingLinksPage — unlink", () => {
  it("shows the server's pending-documents message verbatim when unlink is refused", async () => {
    const serverMessage = "This link has 2 document(s) still pending. Resolve them before unlinking.";
    mockDelete.mockRejectedValueOnce({ message: serverMessage, status: 422 });

    render(<TradingLinksPage />);
    await userEvent.click(await screen.findByTitle("Unlink stores"));
    await userEvent.click(screen.getByRole("button", { name: "Unlink Stores" }));

    expect(await screen.findByText(serverMessage)).toBeInTheDocument();
    expect(mockDelete).toHaveBeenCalledWith("/admin/trading/links/11");
  });
});