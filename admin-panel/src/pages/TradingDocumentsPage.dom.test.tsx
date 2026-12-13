import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { TradingDocumentsPage } from "./TradingDocumentsPage";

/** IST-004/005 — monitoring: filters reach the server, the audit trail shows, owner actions are guarded. */

const mockGet = vi.fn();
const mockPost = vi.fn();
const mockDownload = vi.fn();

vi.mock("../services/api", () => ({
  api: { get: (...a: any[]) => mockGet(...a), post: (...a: any[]) => mockPost(...a), put: vi.fn(), delete: vi.fn() },
  downloadFile: (...a: any[]) => mockDownload(...a),
}));
vi.mock("../context/AuthContext", () => ({ useAuth: () => ({ hasPermission: () => true }) }));

const link = { id: 11, seller_store_id: 1, buyer_store_id: 2, status: "active", seller_store: { id: 1, name: "Main" }, buyer_store: { id: 2, name: "City" } };
const doc = (over: Record<string, unknown> = {}) => ({
  id: 70, kind: "invoice", status: "accepted", link_id: 11,
  seller_invoice_number: "INV-0070", seller_grand_total: "252.00", buyer_purchase_number: null, buyer_grand_total: null,
  mismatch_paise: null, sent_at: new Date(Date.now() - 3 * 86_400_000).toISOString(), unmapped_lines_count: 0,
  link: { id: 11, seller_store: { id: 1, name: "Main" }, buyer_store: { id: 2, name: "City" } },
  ...over,
});

beforeEach(() => {
  vi.clearAllMocks();
  mockGet.mockImplementation((url: string) => {
    if (url === "/admin/trading/links") return Promise.resolve({ links: [link] });
    if (url === "/admin/trading/documents") return Promise.resolve({ documents: [doc(), doc({ id: 71, status: "posted", seller_invoice_number: "INV-0071", buyer_purchase_number: "PB/1", buyer_grand_total: "252.00", mismatch_paise: 0 })] });
    if (url === "/admin/trading/documents/70") return Promise.resolve({ document: doc(), audits: [{ id: 1, action: "ist_document_sent", created_at: new Date().toISOString(), user: { name: "Owner" } }] });
    if (url === "/admin/trading/reconciliation") return Promise.resolve({ links: [{ link_id: 11, seller_store: { id: 1, name: "Main" }, buyer_store: { id: 2, name: "City" }, counts: {}, pending_documents_count: 1, seller_grand_total: 504, buyer_grand_total: 252, mismatch_paise_total: 0 }] });
    return Promise.resolve({});
  });
});

describe("TradingDocumentsPage", () => {
  it("lists documents with status, age and difference, and sends filters to the server", async () => {
    const user = userEvent.setup();
    render(<TradingDocumentsPage />);
    expect(await screen.findByText("INV-0070")).toBeInTheDocument();
    expect(screen.getAllByText("3d")).toHaveLength(2);
    expect(screen.getByText("Matches")).toBeInTheDocument();

    await user.selectOptions(screen.getByLabelText("Status"), "posted");
    await waitFor(() =>
      expect(mockGet).toHaveBeenLastCalledWith("/admin/trading/documents", expect.objectContaining({ status: "posted" }))
    );
  });

  it("exports with the same filters", async () => {
    const user = userEvent.setup();
    render(<TradingDocumentsPage />);
    await screen.findByText("INV-0070");
    await user.selectOptions(screen.getByLabelText("Status"), "accepted");
    await user.click(screen.getByRole("button", { name: /Export CSV/ }));
    expect(mockDownload.mock.calls[0][0]).toContain("status=accepted");
    expect(mockDownload.mock.calls[0][0]).toContain("export=true");
  });

  it("opens a document with its audit trail and posts with an idempotency key", async () => {
    const user = userEvent.setup();
    mockPost.mockResolvedValue({ success: true });
    render(<TradingDocumentsPage />);
    await user.click(await screen.findByText("INV-0070"));

    expect(await screen.findByText("document sent")).toBeInTheDocument();
    expect(screen.getByText(/Owner ·/)).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Post purchase" }));
    await user.type(await screen.findByPlaceholderText(/Authorized customer return/), "Checked against the seller's copy");
    const buttons = screen.getAllByRole("button", { name: "Post purchase" });
    await user.click(buttons[buttons.length - 1]);
    await waitFor(() => expect(mockPost).toHaveBeenCalled());
    const [url, body] = mockPost.mock.calls[0];
    expect(url).toBe("/admin/trading/documents/70/post");
    expect(String(body.idempotency_key)).toMatch(/^adm_post_/);
  });

  it("shows the reconciliation of each pair", async () => {
    const user = userEvent.setup();
    render(<TradingDocumentsPage />);
    await screen.findByText("INV-0070");
    await user.click(screen.getByRole("tab", { name: /reconciliation/i }));
    expect(await screen.findByText("Main → City")).toBeInTheDocument();
    expect(screen.getByText("₹504.00")).toBeInTheDocument();
  });
});
