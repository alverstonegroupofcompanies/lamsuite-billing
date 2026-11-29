import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { SyncCenterPage } from "./SyncCenterPage";

/**
 * SYNC-112 / T6.6 — the owner sees each counter's sync health in the admin
 * panel: how far behind it is, when it last pulled or pushed, and what is
 * waiting, failing or open for a decision.
 */

vi.mock("../context/AuthContext", () => ({
  useAuth: () => ({
    hasPermission: () => true,
    activeStore: { id: 1, name: "Retail Store", code: "STORE-01" },
  }),
}));

const apiGet = vi.fn();
const apiPost = vi.fn();
vi.mock("../services/api", () => ({
  api: {
    get: (...args: any[]) => apiGet(...args),
    post: (...args: any[]) => apiPost(...args),
  },
}));

const COUNTERS = [
  {
    id: 1,
    counter_code: "C01",
    counter_name: "Front Counter",
    is_online: true,
    sync_pull_seq: 40,
    sync_lag: 2,
    sync_pull_age_seconds: 30,
    sync_push_age_seconds: 90,
    sync_pending: 3,
    sync_failures: 1,
    sync_conflicts: 0,
    offline_since: null,
  },
  {
    id: 2,
    counter_code: "C02",
    counter_name: "Dock Counter",
    is_online: false,
    sync_pull_seq: null,
    sync_lag: null,
    sync_pull_age_seconds: null,
    sync_push_age_seconds: null,
    sync_pending: null,
    sync_failures: null,
    sync_conflicts: null,
    offline_since: "2026-11-29T09:00:00+05:30",
  },
];

describe("Sync centre — counter health tab", () => {
  beforeEach(() => {
    apiGet.mockReset();
  });

  it("loads the store's counters and shows how far each is behind", async () => {
    apiGet.mockImplementation(async (url: string) => {
      if (url === "/admin/counters") return { counters: COUNTERS };
      return { data: [] };
    });

    const user = userEvent.setup();
    render(<SyncCenterPage />);

    await user.click(screen.getByRole("button", { name: /counter sync health/i }));

    expect(await screen.findByText("Front Counter")).toBeTruthy();
    expect(apiGet).toHaveBeenCalledWith("/admin/counters");
    expect(screen.getByText("Dock Counter")).toBeTruthy();
    // C01 is two changes behind the store and says so.
    expect(screen.getByText("lagging")).toBeTruthy();
    // C02 has never pulled, so its age reads as never rather than 0s.
    expect(screen.getAllByText("Never reported").length).toBe(2);
  });

  it("queues a targeted resync for the counter the owner picked", async () => {
    apiGet.mockImplementation(async (url: string) => {
      if (url === "/admin/counters") return { counters: COUNTERS };
      return { data: [] };
    });
    apiPost.mockResolvedValue({ success: true });
    const alertSpy = vi.spyOn(window, "alert").mockImplementation(() => {});

    const user = userEvent.setup();
    render(<SyncCenterPage />);

    await user.click(screen.getByRole("button", { name: /counter sync health/i }));
    await screen.findByText("Front Counter");

    // The first row's Resync button belongs to C01.
    await user.click(screen.getAllByRole("button", { name: /^resync$/i })[0]);
    expect(screen.getByText(/resync c01/i)).toBeTruthy();

    await user.click(screen.getByRole("button", { name: /queue resync/i }));

    expect(apiPost).toHaveBeenCalledWith("/admin/counters/1/resync", { type: "product" });
    alertSpy.mockRestore();
  });
});