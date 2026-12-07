import React, { useState } from "react";
import { describe, expect, it } from "vitest";
import { fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { Package, Users } from "lucide-react";
import { TabBar, tabPanelProps, type TabItem } from "./TabBar";
import { MenuButton } from "./MenuButton";

type Id = "a" | "b" | "c";
const TABS: TabItem<Id>[] = [
  { id: "a", label: "Alpha", icon: Package, count: 1200, hint: "Alt+1" },
  { id: "b", label: "Beta", icon: Users, count: null, hint: "Alt+2" },
  { id: "c", label: "Gamma" },
];

const Harness: React.FC = () => {
  const [active, setActive] = useState<Id>("a");
  return (
    <>
      <TabBar idPrefix="t" ariaLabel="Sections" tabs={TABS} activeId={active} onChange={setActive} />
      <div {...tabPanelProps("t", active)}>panel {active}</div>
    </>
  );
};

describe("TabBar", () => {
  it("is a tablist whose tabs control their panel", () => {
    render(<Harness />);
    const list = screen.getByRole("tablist", { name: "Sections" });
    const tabs = within(list).getAllByRole("tab");
    expect(tabs).toHaveLength(3);
    expect(tabs[0].getAttribute("aria-selected")).toBe("true");
    expect(tabs[0].getAttribute("tabindex")).toBe("0");
    expect(tabs[1].getAttribute("tabindex")).toBe("-1");
    const panel = screen.getByRole("tabpanel");
    expect(tabs[0].getAttribute("aria-controls")).toBe(panel.id);
    expect(panel.getAttribute("aria-labelledby")).toBe(tabs[0].id);
  });

  it("shows formatted counts, a loading badge and the key hint", () => {
    render(<Harness />);
    expect(screen.getByTestId("t-count-a").textContent).toBe("1,200");
    expect(screen.getByTestId("t-count-b").textContent).toBe("…");
    expect(screen.queryByTestId("t-count-c")).toBeNull();
    expect(screen.getByRole("tab", { name: /Alpha/ }).getAttribute("aria-keyshortcuts")).toBe("Alt+1");
  });

  it("moves with the arrow keys, Home and End, wrapping at the ends", () => {
    render(<Harness />);
    const alpha = screen.getByRole("tab", { name: /Alpha/ });
    alpha.focus();
    fireEvent.keyDown(alpha, { key: "ArrowRight" });
    expect(screen.getByRole("tab", { name: /Beta/ }).getAttribute("aria-selected")).toBe("true");
    expect(document.activeElement).toBe(screen.getByRole("tab", { name: /Beta/ }));
    fireEvent.keyDown(document.activeElement!, { key: "End" });
    expect(screen.getByRole("tab", { name: /Gamma/ }).getAttribute("aria-selected")).toBe("true");
    fireEvent.keyDown(document.activeElement!, { key: "ArrowRight" });
    expect(screen.getByRole("tab", { name: /Alpha/ }).getAttribute("aria-selected")).toBe("true");
    fireEvent.keyDown(document.activeElement!, { key: "ArrowLeft" });
    expect(screen.getByText("panel c")).toBeTruthy();
    fireEvent.keyDown(document.activeElement!, { key: "Home" });
    expect(screen.getByText("panel a")).toBeTruthy();
  });

  it("selects on click", async () => {
    render(<Harness />);
    await userEvent.click(screen.getByRole("tab", { name: /Gamma/ }));
    expect(screen.getByText("panel c")).toBeTruthy();
  });
});

describe("MenuButton", () => {
  it("opens from the keyboard, moves with the arrows, runs an item and closes on Escape", async () => {
    const ran: string[] = [];
    render(
      <MenuButton
        label="Import / Export"
        items={[
          { id: "i", label: "Import", onSelect: () => ran.push("import") },
          { id: "e", label: "Export", onSelect: () => ran.push("export") },
        ]}
      />
    );
    const button = screen.getByRole("button", { name: /Import \/ Export/ });
    button.focus();
    fireEvent.keyDown(button, { key: "ArrowDown" });
    expect(button.getAttribute("aria-expanded")).toBe("true");
    expect(document.activeElement).toBe(screen.getByRole("menuitem", { name: "Import" }));

    fireEvent.keyDown(document.activeElement!, { key: "ArrowDown" });
    expect(document.activeElement).toBe(screen.getByRole("menuitem", { name: "Export" }));
    fireEvent.keyDown(document.activeElement!, { key: "Escape" });
    expect(screen.queryByRole("menu")).toBeNull();
    expect(document.activeElement).toBe(button);

    fireEvent.keyDown(button, { key: "Enter" });
    await userEvent.click(screen.getByRole("menuitem", { name: "Export" }));
    expect(ran).toEqual(["export"]);
    expect(screen.queryByRole("menu")).toBeNull();
  });
});
