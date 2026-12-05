import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { UncertainSavesPanel } from "./UncertainSavesPanel";
import { UncertainSavesStore } from "../lib/data/uncertainSavesStore";
import type { Command, SaveOutcome, ServerDocument } from "../lib/data/types";

/**
 * T3.7 — the list keeps the reason and the action. Retry asks with the same
 * key; a resolved row links to the document the server named.
 */
const command: Command = {
  key: "key-uncertain-1",
  kind: "invoice.create",
  payload: { items: [] },
};

function seed(store: UncertainSavesStore) {
  store.record(command, {
    status: "needs_attention",
    reason: "The server never said whether the save went through.",
    key: command.key,
  });
  store.record(
    { key: "key-2", kind: "purchase.create", payload: {} },
    { status: "not_saved", reason: "Supplier is on hold.", code: "SUPPLIER_ON_HOLD" },
  );
}

describe("failed and uncertain saves", () => {
  it("lists each row with its reason and code", () => {
    const store = new UncertainSavesStore();
    seed(store);

    render(<UncertainSavesPanel store={store} />);

    const list = screen.getByRole("list", { name: "Failed and uncertain saves" });
    expect(list).toHaveTextContent("invoice.create");
    expect(list).toHaveTextContent("The server never said whether the save went through.");
    expect(list).toHaveTextContent("purchase.create");
    expect(list).toHaveTextContent("Supplier is on hold. (SUPPLIER_ON_HOLD)");
    expect(screen.getAllByRole("button", { name: /Retry/ })).toHaveLength(2);
  });

  it("retries the same key and links to the filed document", async () => {
    const store = new UncertainSavesStore();
    seed(store);

    const retry = vi.fn(async (): Promise<SaveOutcome> => {
      const document: ServerDocument = {
        kind: "invoice.create",
        id: 88,
        number: "INV/2026-27/0088",
        state: "saved",
        raw: {},
      };
      return { status: "saved", document };
    });

    render(<UncertainSavesPanel store={store} retry={retry} />);

    await userEvent.click(screen.getAllByRole("button", { name: /Retry/ })[0]);

    await waitFor(() =>
      expect(screen.getByRole("status")).toHaveTextContent("Filed as INV/2026-27/0088"),
    );
    expect(retry).toHaveBeenCalledWith(expect.objectContaining({ key: command.key, command }));
    expect(store.get(command.key)).toBeUndefined();
    expect(screen.getAllByRole("button", { name: /Retry/ })).toHaveLength(1);
    expect(screen.getByRole("link", { name: "INV/2026-27/0088" })).toHaveAttribute(
      "href",
      "/bills?invoice=88",
    );
  });

  it("keeps a row that is still not saved, with the new reason", async () => {
    const store = new UncertainSavesStore();
    seed(store);

    const retry = vi.fn(async (): Promise<SaveOutcome> => ({
      status: "not_saved",
      reason: "Still not saved.",
      code: "STILL_BLOCKED",
    }));

    render(<UncertainSavesPanel store={store} retry={retry} />);
    await userEvent.click(screen.getAllByRole("button", { name: /Retry/ })[0]);

    await waitFor(() =>
      expect(screen.getByRole("list", { name: "Failed and uncertain saves" })).toHaveTextContent(
        "Still not saved.",
      ),
    );
    expect(store.list()).toHaveLength(2);
  });

  it("says so when there is nothing to show", () => {
    render(<UncertainSavesPanel store={new UncertainSavesStore()} />);
    expect(screen.getByText("No failed or uncertain saves.")).toBeInTheDocument();
  });

  it("drops a row from the store when an outcome is finally saved", () => {
    const store = new UncertainSavesStore();
    seed(store);

    act(() =>
      store.record(command, { status: "saved", document: { kind: "invoice.create", id: 1, number: "INV/1", state: "saved", raw: {} } }),
    );

    expect(store.list().map((row) => row.key)).toEqual(["key-2"]);
  });
});
