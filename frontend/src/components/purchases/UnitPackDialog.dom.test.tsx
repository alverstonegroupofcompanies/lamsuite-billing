import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { UnitPackDialog } from "./UnitPackDialog";
import { installEnterFlow } from "../../lib/keyboard/enterFlow";
import { unitsStore } from "../../lib/masters/unitsStore";

let uninstall: () => void;
beforeAll(() => {
  uninstall = installEnterFlow();
  return () => uninstall();
});
afterEach(() => vi.restoreAllMocks());

describe("Unit and pack size popup", () => {
  it("walks parent unit, contains qty and base unit with Enter, and applies on the last", async () => {
    vi.spyOn(unitsStore, "getAllUnits").mockResolvedValue([]);
    const onSave = vi.fn();
    render(
      <UnitPackDialog
        open
        productName="QA Tablet"
        unitName="STRIP"
        unitsPerPack={1}
        baseUnitName="TABLET"
        onClose={vi.fn()}
        onSave={onSave}
      />
    );
    const [parent, qty, base] = screen.getAllByRole("textbox") as HTMLInputElement[];
    await waitFor(() => expect(document.activeElement).toBe(parent));

    fireEvent.keyDown(parent, { key: "Enter" });
    expect(document.activeElement).toBe(qty);
    fireEvent.change(qty, { target: { value: "15" } });
    fireEvent.keyDown(qty, { key: "Enter" });
    expect(document.activeElement).toBe(base);
    fireEvent.keyDown(base, { key: "Enter" });

    await waitFor(() =>
      expect(onSave).toHaveBeenCalledWith({
        packName: "STRIP",
        unitsPerPack: 15,
        looseName: "TABLET",
        persistMaster: false,
      })
    );
  });
});
