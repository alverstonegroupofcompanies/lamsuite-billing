import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MigrationCenterPage } from "./MigrationCenterPage";
import { api } from "../services/api";

vi.mock("../services/api", async (importActual) => {
  const actual = await importActual<typeof import("../services/api")>();
  return { ...actual, api: { get: vi.fn(), post: vi.fn(), put: vi.fn(), upload: vi.fn() } };
});

vi.mock("../context/AuthContext", () => ({
  useAuth: () => ({
    stores: [{ id: 7, name: "Alpha Store", code: "STR007" }],
    activeStore: { id: 7, name: "Alpha Store", code: "STR007" },
    setActiveStore: vi.fn(),
    hasPermission: () => true,
  }),
}));

const get = vi.mocked(api.get);
const post = vi.mocked(api.post);

describe("single-record migration card", () => {
  beforeEach(() => {
    get.mockReset();
    post.mockReset();
    get.mockResolvedValue({ success: true, data: [] });
  });

  const useDeviceSource = async () => {
    await waitFor(() => expect(get).toHaveBeenCalled());
    fireEvent.change(screen.getByLabelText("Source"), { target: { value: "device" } });
    fireEvent.change(screen.getByLabelText("Device recovery JSON"), { target: { value: '{"invoices":[]}' } });
  };

  it("previews what the record needs, marking what already exists", async () => {
    post.mockResolvedValue({
      success: true,
      data: {
        already_imported: false,
        stock_movement: false,
        warnings: ["\"Ghost\" is not in the source catalog; a product was created from the bill line alone."],
        plan: [
          { kind: "invoice", label: "Invoice INV-9", old_id: "9", status: "create" },
          { kind: "product", label: "Paracetamol", old_id: "p1", status: "exists" },
          { kind: "product", label: "Ghost", old_id: "p9", status: "create", note: "Created with zero stock." },
        ],
      },
    });
    render(<MigrationCenterPage />);
    await useDeviceSource();

    fireEvent.change(screen.getByLabelText("Document number or source id"), { target: { value: "INV-9" } });
    fireEvent.click(screen.getByRole("button", { name: /Find & preview/ }));

    await waitFor(() => expect(screen.getByText("Paracetamol")).toBeTruthy());
    expect(post).toHaveBeenCalledWith(
      "/admin/migrations/record/preview",
      expect.objectContaining({ store_id: 7, record_type: "invoice", reference: "INV-9", source_type: "device" })
    );
    expect(screen.getByText("Already here")).toBeTruthy();
    expect(screen.getAllByText("Will create").length).toBe(2);
    expect(screen.getByText(/not in the source catalog/)).toBeTruthy();
  });

  it("asks for a reference before calling the server", async () => {
    render(<MigrationCenterPage />);
    await useDeviceSource();
    fireEvent.click(screen.getByRole("button", { name: /Find & preview/ }));
    await waitFor(() => expect(screen.getByText(/Enter the document number/)).toBeTruthy());
    expect(post).not.toHaveBeenCalled();
  });

  it("blocks the import when the record was already imported", async () => {
    post.mockResolvedValue({
      success: true,
      data: { already_imported: true, stock_movement: false, warnings: [], plan: [{ kind: "invoice", label: "Invoice INV-9", old_id: "9", status: "exists" }] },
    });
    render(<MigrationCenterPage />);
    await useDeviceSource();
    fireEvent.change(screen.getByLabelText("Document number or source id"), { target: { value: "INV-9" } });
    fireEvent.click(screen.getByRole("button", { name: /Find & preview/ }));
    await waitFor(() => expect(screen.getByText(/already imported/i)).toBeTruthy());
    expect((screen.getByRole("button", { name: /Import this record/ }) as HTMLButtonElement).disabled).toBe(true);
  });
});
