import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { DevicesPage } from "./DevicesPage";

/**
 * IST-012 — the counter settings dialog reads the inter-store controls from the
 * live permission profile and saves them back as a partial profile: the nested
 * inter_store object merges key-by-key, but 'modules' is a list the server
 * replaces whole, so the save must carry the full current modules array with
 * 'inter_store' added or removed.
 */

const mockGet = vi.fn();
const mockPost = vi.fn();
const mockPut = vi.fn();

vi.mock("../services/api", () => ({
  api: {
    get: (...args: any[]) => mockGet(...args),
    post: (...args: any[]) => mockPost(...args),
    put: (...args: any[]) => mockPut(...args),
  },
}));

vi.mock("../context/AuthContext", () => ({
  useAuth: () => ({
    hasPermission: () => true,
    user: { id: 1, role: "super_admin" },
  }),
}));

const counter = {
  id: 7,
  counter_code: "C-07",
  counter_name: "Front Desk",
  location_name: "Ground Floor",
  is_remote: false,
  is_digital_only: false,
  status: "active",
  device_uuid: "uuid-7",
  ip_address: "127.0.0.1",
  last_seen_at: "",
  is_online: true,
};

function mockProfile(modules: string[], interStore: { send: boolean; map: boolean; accept: boolean }) {
  mockGet.mockImplementation((url: string) => {
    if (url.includes("/admin/counters/7/profile")) {
      return Promise.resolve({
        success: true,
        counter_id: 7,
        profile: { permissions: { modules, inter_store: interStore }, version: 3 },
      });
    }
    if (url.includes("/admin/counters")) return Promise.resolve({ success: true, counters: [counter] });
    if (url.includes("/admin/device-sessions")) return Promise.resolve({ success: true, devices: [] });
    if (url.includes("/admin/inventory/negative-stock")) {
      return Promise.resolve({ batches: [], negative_batches_count: 0 });
    }
    return Promise.resolve({});
  });
}

async function openCounterSettings() {
  render(<DevicesPage />);
  await userEvent.click(await screen.findByRole("button", { name: /Registered Hardware/i }));
  await userEvent.click(await screen.findByTitle("Counter Settings & Permissions"));
  await screen.findByLabelText("Show inter-store inbox");
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.spyOn(window, "alert").mockImplementation(() => {});
  mockPost.mockResolvedValue({ success: true });
  mockPut.mockResolvedValue({ success: true });
});

describe("DevicesPage — inter-store trading fieldset", () => {
  it("loads current values from the profile and saves the partial profile with the inbox added", async () => {
    mockProfile(["pos", "bills", "purchases"], { send: true, map: false, accept: false });
    await openCounterSettings();

    expect(screen.getByLabelText("Show inter-store inbox")).not.toBeChecked();
    expect(screen.getByLabelText("May send invoices to linked stores")).toBeChecked();
    expect(screen.getByLabelText("May map products")).not.toBeChecked();
    expect(screen.getByLabelText("May accept and post purchases")).not.toBeChecked();

    await userEvent.click(screen.getByLabelText("Show inter-store inbox"));
    await userEvent.click(screen.getByLabelText("May map products"));
    await userEvent.click(screen.getByRole("button", { name: /Save Changes/i }));

    await waitFor(() =>
      expect(mockPut).toHaveBeenCalledWith("/admin/counters/7/profile", {
        profile: {
          inter_store: { send: true, map: true, accept: false },
          modules: ["pos", "bills", "purchases", "inter_store"],
        },
      })
    );
    // The legacy settings save is untouched and still happens.
    expect(mockPost).toHaveBeenCalledWith("/admin/counters/7/settings", expect.any(Object));
  });

  it("removes the inbox screen by resending the full modules list without inter_store", async () => {
    mockProfile(["pos", "bills", "inter_store"], { send: true, map: true, accept: true });
    await openCounterSettings();

    expect(screen.getByLabelText("Show inter-store inbox")).toBeChecked();

    await userEvent.click(screen.getByLabelText("Show inter-store inbox"));
    await userEvent.click(screen.getByLabelText("May accept and post purchases"));
    await userEvent.click(screen.getByRole("button", { name: /Save Changes/i }));

    await waitFor(() =>
      expect(mockPut).toHaveBeenCalledWith("/admin/counters/7/profile", {
        profile: {
          inter_store: { send: true, map: true, accept: false },
          modules: ["pos", "bills"],
        },
      })
    );
  });

  it("does not touch the profile endpoint when the profile could not be read", async () => {
    mockProfile(["pos"], { send: true, map: true, accept: true });
    const base = mockGet.getMockImplementation()!;
    mockGet.mockImplementation((url: string) => {
      if (url.includes("/admin/counters/7/profile")) {
        return Promise.reject({ message: "profile unavailable", status: 500 });
      }
      return base(url);
    });

    render(<DevicesPage />);
    await userEvent.click(await screen.findByRole("button", { name: /Registered Hardware/i }));
    await userEvent.click(await screen.findByTitle("Counter Settings & Permissions"));

    await screen.findByText(/Counter Settings: Front Desk/i);
    expect(screen.queryByLabelText("Show inter-store inbox")).not.toBeInTheDocument();

    await userEvent.click(screen.getByRole("button", { name: /Save Changes/i }));
    await waitFor(() => expect(mockPost).toHaveBeenCalled());
    expect(mockPut).not.toHaveBeenCalled();
  });
});