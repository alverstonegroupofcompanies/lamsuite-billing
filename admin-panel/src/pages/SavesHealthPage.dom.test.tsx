import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import { SavesHealthPage } from "./SavesHealthPage";

const getMock = vi.fn();

vi.mock("../services/api", () => ({
  api: {
    get: (...args: unknown[]) => getMock(...args),
  },
}));

vi.mock("../context/AuthContext", () => ({
  useAuth: () => ({ activeStore: { id: 1 }, isAllStores: false }),
}));

describe("SavesHealthPage", () => {
  beforeEach(() => {
    getMock.mockImplementation((url: string) => {
      if (url.startsWith("/admin/writes")) {
        return Promise.resolve({
          data: [
            {
              id: 1,
              store_id: 1,
              idempotency_key: "key-fail-1",
              entity_type: "sales_invoice",
              status: "failed",
              outcome: "not_saved",
              reason: "Insufficient stock",
            },
          ],
          summary: { failed: 1, in_progress: 0, resolved: 4 },
        });
      }
      if (url.startsWith("/admin/connection-health")) {
        return Promise.resolve({
          counters: [
            {
              counter_id: 1,
              counter_code: "C01",
              counter_name: "Front Desk",
              status: "active",
              is_online: true,
              latency_ms: 95,
            },
          ],
          events: [],
        });
      }
      return Promise.resolve({
        ready_for_cutover: true,
        min_required_version: "3.0.0",
        outstanding_writes: [],
        outdated_counters: [],
      });
    });
  });

  it("renders failed saves and connection health tabs", async () => {
    render(<SavesHealthPage />);

    await waitFor(() => {
      expect(screen.getByText("key-fail-1")).toBeInTheDocument();
      expect(screen.getByText("Insufficient stock")).toBeInTheDocument();
    });
  });
});
