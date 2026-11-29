import { describe, it, expect } from "vitest";
import { render, screen } from "@testing-library/react";
import { CounterSyncHealthTable, formatAge } from "./CounterSyncHealthTable";

/**
 * SYNC-112 / T6.6 — the owner's per-counter sync health table must never pass
 * blanks off as zeros: a counter that never reported says so.
 */
describe("Counter sync health table (SYNC-112 / T6.6)", () => {
  it("shows lag, ages, backlog and decisions per counter", () => {
    render(
      <CounterSyncHealthTable
        counters={[
          {
            counter_code: "C01",
            counter_name: "Front Counter",
            is_online: true,
            sync_pull_seq: 40,
            sync_lag: 2,
            sync_pull_age_seconds: 15,
            sync_push_age_seconds: 90,
            sync_pending: 3,
            sync_failures: 1,
            sync_conflicts: 2,
            offline_since: null,
          },
          {
            counter_code: "C02",
            counter_name: "Dock Counter",
            is_online: false,
            sync_pull_seq: 12,
            sync_lag: 30,
            sync_pull_age_seconds: 7_200,
            sync_push_age_seconds: 7_200,
            sync_pending: 9,
            sync_failures: 0,
            sync_conflicts: 0,
            offline_since: "2026-11-28T09:00:00+05:30",
          },
        ]}
      />
    );

    // C01: online, nearly caught up.
    expect(screen.getByText("C01")).toBeTruthy();
    expect(screen.getByText("15s ago")).toBeTruthy();
    expect(screen.getByText("1m ago")).toBeTruthy();

    // C02: two hours dark, far behind.
    expect(screen.getByText("C02")).toBeTruthy();
    expect(screen.getAllByText("2h ago")).toHaveLength(2);
    expect(screen.getAllByText("Offline")).toHaveLength(1);

    // Backlog numbers are per counter, not totals.
    expect(screen.getByText("3")).toBeTruthy();
    expect(screen.getByText("9")).toBeTruthy();
  });

  it("a counter that never reported says so instead of showing zeros", () => {
    render(
      <CounterSyncHealthTable
        counters={[
          {
            counter_code: "C09",
            counter_name: "New Counter",
            is_online: false,
            sync_lag: null,
            sync_pull_age_seconds: null,
            sync_push_age_seconds: null,
            sync_pending: null,
            sync_failures: null,
            sync_conflicts: null,
          },
        ]}
      />
    );

    expect(screen.getAllByText("Never reported").length).toBe(2);
    expect(screen.queryByText("0s ago")).toBeNull();
  });

  it("formats ages the way the table shows them", () => {
    expect(formatAge(null)).toBe("Never reported");
    expect(formatAge(5)).toBe("5s ago");
    expect(formatAge(120)).toBe("2m ago");
    expect(formatAge(7_200)).toBe("2h ago");
    expect(formatAge(172_800)).toBe("2d ago");
  });
});