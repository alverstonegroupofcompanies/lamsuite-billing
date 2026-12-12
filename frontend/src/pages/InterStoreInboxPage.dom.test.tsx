import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import React from "react";
import { configure, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter, Route, Routes, useParams } from "react-router-dom";
import { InterStoreInboxPage } from "./InterStoreInboxPage";
import { TopNav } from "../components/TopNav";
import {
  getPendingIncomingCount,
  publishPendingIncomingCount,
} from "../lib/sales/interStoreInboxService";
import { shortcutDispatcher } from "../lib/keyboard/shortcutDispatcher";
import { memoryCache } from "../lib/data/memoryCache";

/**
 * Inter-store trading, buyer side: the inbox lists what linked seller stores
 * sent, filters it, publishes the pending count the nav badge shows, and hands
 * a row over to the review screen.
 */

configure({ asyncUtilTimeout: 5000 });
Element.prototype.scrollIntoView = vi.fn();

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

function incomingDoc(overrides: Record<string, unknown> = {}) {
  return {
    id: 501,
    kind: "invoice",
    status: "sent",
    link_id: 11,
    seller_store: { id: 7, name: "Seller Mart" },
    buyer_store: { id: 1, name: "Our Store" },
    seller_invoice_number: "INV/2627/08801",
    seller_invoice_date: "2026-12-12",
    seller_subtotal: 446.43,
    seller_tax_total: 53.57,
    seller_grand_total: 500,
    buyer_purchase_number: null,
    buyer_grand_total: null,
    mismatch_paise: null,
    mismatch_reason: null,
    reject_reason: null,
    cancel_reason: null,
    sent_at: new Date(Date.now() - 2 * 3600_000).toISOString(),
    received_at: null,
    decided_at: null,
    posted_at: null,
    cancelled_at: null,
    lines_count: 2,
    unmapped_lines_count: 1,
    ...overrides,
  };
}

interface InboxServer {
  calls: Array<{ method: string; path: string; query: Record<string, string> }>;
  install(): void;
}

function inboxServer(options: { documents?: unknown[]; failFirst?: boolean } = {}): InboxServer {
  const calls: InboxServer["calls"] = [];
  let failures = options.failFirst ? 1 : 0;
  const fetchMock = vi.fn(async (input: RequestInfo | URL, init: RequestInit = {}) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : (input as Request).url;
    const parsed = new URL(url, "http://localhost");
    calls.push({
      method: String(init.method ?? "GET").toUpperCase(),
      path: parsed.pathname,
      query: Object.fromEntries(parsed.searchParams.entries()),
    });
    if (parsed.pathname === "/api/inter-store/documents") {
      if (failures > 0) {
        failures -= 1;
        throw new TypeError("The server could not be reached.");
      }
      return json({ documents: options.documents ?? [incomingDoc()] });
    }
    return json({ success: true });
  });
  return {
    calls,
    install() {
      vi.stubGlobal("fetch", fetchMock);
    },
  };
}

function renderInbox() {
  return render(
    <MemoryRouter initialEntries={["/inter-store"]}>
      <Routes>
        <Route path="/inter-store" element={<InterStoreInboxPage />} />
        <Route path="/inter-store/:id" element={<ReviewStub />} />
      </Routes>
    </MemoryRouter>
  );
}

const ReviewStub: React.FC = () => {
  const { id } = useParams<{ id: string }>();
  return <div>Review {id}</div>;
};

describe("inter-store inbox", () => {
  beforeEach(() => {
    memoryCache.clear();
    localStorage.clear();
    publishPendingIncomingCount(0);
  });

  afterEach(() => {
    shortcutDispatcher.uninstall();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    publishPendingIncomingCount(0);
  });

  it("lists incoming documents with status, seller, money and unmapped counts, and publishes the pending badge count", async () => {
    const server = inboxServer({
      documents: [
        incomingDoc(),
        incomingDoc({
          id: 502,
          status: "posted",
          seller_invoice_number: "INV/2627/08802",
          unmapped_lines_count: 0,
        }),
      ],
    });
    server.install();
    renderInbox();

    expect(await screen.findByText("INV/2627/08801")).toBeInTheDocument();
    expect(screen.getByText("INV/2627/08802")).toBeInTheDocument();
    expect(screen.getAllByText("Seller Mart")).toHaveLength(2);
    expect(screen.getByText("sent")).toBeInTheDocument();
    expect(screen.getByText("posted")).toBeInTheDocument();
    expect(screen.getAllByText("₹500.00")).toHaveLength(2);
    expect(screen.getByText("1 unmapped")).toBeInTheDocument();
    expect(screen.getAllByText("2h ago")).toHaveLength(2);

    // Only the sent document is pending; the posted one never badges.
    await waitFor(() => expect(getPendingIncomingCount()).toBe(1));
    const listCalls = server.calls.filter((c) => c.path === "/api/inter-store/documents");
    expect(listCalls[0].query.direction).toBe("incoming");
  });

  it("shows the empty state when no linked store has sent anything", async () => {
    inboxServer({ documents: [] }).install();
    renderInbox();

    expect(await screen.findByText("No invoices from linked stores yet")).toBeInTheDocument();
    expect(getPendingIncomingCount()).toBe(0);
  });

  it("shows the store's error with a retry that reloads the register", async () => {
    const server = inboxServer({ failFirst: true });
    server.install();
    renderInbox();

    expect(await screen.findByRole("alert")).toHaveTextContent("The server could not be reached.");
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));

    expect(await screen.findByText("INV/2627/08801")).toBeInTheDocument();
    expect(server.calls.filter((c) => c.path === "/api/inter-store/documents")).toHaveLength(2);
  });

  it("filters to the documents that still need mapping", async () => {
    inboxServer({
      documents: [
        incomingDoc(),
        incomingDoc({ id: 502, status: "received", seller_invoice_number: "INV/2627/08802", unmapped_lines_count: 0 }),
        incomingDoc({ id: 503, status: "posted", seller_invoice_number: "INV/2627/08803", unmapped_lines_count: 0 }),
      ],
    }).install();
    renderInbox();

    await screen.findByText("INV/2627/08801");
    fireEvent.click(screen.getByRole("button", { name: "Needs mapping" }));

    expect(screen.getByText("INV/2627/08801")).toBeInTheDocument();
    expect(screen.queryByText("INV/2627/08802")).toBeNull();
    expect(screen.queryByText("INV/2627/08803")).toBeNull();
  });

  it("opens the review screen when a row is clicked", async () => {
    inboxServer().install();
    renderInbox();

    fireEvent.click(await screen.findByText("INV/2627/08801"));
    expect(await screen.findByText("Review 501")).toBeInTheDocument();
  });

  it("walks the register with arrow keys and opens the focused row with Enter", async () => {
    shortcutDispatcher.install();
    inboxServer({
      documents: [
        incomingDoc(),
        incomingDoc({ id: 502, seller_invoice_number: "INV/2627/08802", unmapped_lines_count: 0 }),
      ],
    }).install();
    renderInbox();

    await screen.findByText("INV/2627/08801");
    fireEvent.keyDown(window, { key: "ArrowDown" });
    const secondRow = screen.getByRole("button", { name: /Open INV\/2627\/08802/ });
    await waitFor(() => expect(document.activeElement).toBe(secondRow));

    fireEvent.keyDown(secondRow, { key: "Enter" });
    expect(await screen.findByText("Review 502")).toBeInTheDocument();
  });

  it("shows the pending count as a badge on the Inter-Store nav entry", async () => {
    inboxServer({
      documents: [incomingDoc(), incomingDoc({ id: 502, status: "received" })],
    }).install();
    render(
      <MemoryRouter initialEntries={["/dashboard"]}>
        <TopNav enabledMenus={["inter_store"]} onOpenShortcutsHelp={() => {}} />
      </MemoryRouter>
    );

    expect(await screen.findByLabelText("2 pending inter-store documents")).toBeInTheDocument();
  });
});