import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { StockLedgerPage } from "./StockLedgerPage";
import { withMasters } from "../test/mastersFixture";
import { sqliteStorage } from "../lib/db/sqliteStorage";

/**
 * T3.5 / ONL-001 — the audit ledger is the store's movement book.
 *
 * The tab used to list this machine's `stock_transactions`, so a movement made at
 * another counter was missing and an unreachable store still showed a chain of
 * rows. It now reads `/api/reports/stock-ledger` and says so when the store will
 * not answer, rather than claiming nothing ever moved.
 */

function stubStore(ledger: { status?: number; body: Record<string, unknown> }) {
  const calls: string[] = [];
  vi.stubGlobal(
    "fetch",
    withMasters(
      vi.fn(async (url: any) => {
        const path = new URL(String(url), "http://localhost").pathname;
        calls.push(path);
        if (path === "/api/reports/stock-ledger") {
          const status = ledger.status ?? 200;
          return { ok: status < 400, status, json: async () => ledger.body };
        }
        return { ok: false, status: 404, json: async () => ({ message: "unexpected call" }) };
      })
    )
  );
  return calls;
}

beforeEach(() => {
  vi.restoreAllMocks();
  vi.spyOn(sqliteStorage, "findAll").mockResolvedValue([]);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("StockLedgerPage reads the store's movement book", () => {
  it("lists the store's entries and asks no device table for them", async () => {
    const calls = stubStore({
      body: {
        total: 2,
        entries: [
          {
            id: 31,
            created_at: "2026-12-07T09:15:00+05:30",
            product_name: "Dolo 650mg Tablet",
            event_type: "TRANSFER_OUT",
            qty_delta: -30,
            balance_after: 70,
            reference_type: "INTER_STORE_TRANSFER",
            reference_id: "TRF/2026-27/0002",
          },
          {
            id: 30,
            created_at: "2026-12-07T09:00:00+05:30",
            product_name: "Benadryl Cough Syrup 100ml",
            event_type: "ADJUSTMENT_IN",
            qty_delta: 4,
            balance_after: 44,
            reference_type: "ADJUSTMENT",
            reference_id: "ADJ/2026-27/0009",
          },
        ],
      },
    });

    render(
      <MemoryRouter>
        <StockLedgerPage />
      </MemoryRouter>
    );

    expect(await screen.findByText("TRF/2026-27/0002")).toBeInTheDocument();
    expect(screen.getByText("Dolo 650mg Tablet")).toBeInTheDocument();
    expect(screen.getByText("ADJ/2026-27/0009")).toBeInTheDocument();
    expect(screen.getByText("-30")).toBeInTheDocument();
    expect(screen.getByText("+4")).toBeInTheDocument();
    expect(screen.getByText("Audit Ledger (2)")).toBeInTheDocument();

    expect(calls).toContain("/api/reports/stock-ledger");
    expect(sqliteStorage.findAll).not.toHaveBeenCalledWith("stock_transactions");
  });

  it("says the ledger could not be read instead of claiming nothing moved", async () => {
    stubStore({ status: 500, body: { success: false, message: "The store is not answering." } });

    render(
      <MemoryRouter>
        <StockLedgerPage />
      </MemoryRouter>
    );

    await waitFor(() =>
      expect(screen.getByText(/Could not read the stock ledger from the store/i)).toBeInTheDocument()
    );
    expect(screen.getByRole("button", { name: /Retry/i })).toBeInTheDocument();
    expect(screen.queryByText(/No stock transactions recorded yet/i)).not.toBeInTheDocument();
  });
});
