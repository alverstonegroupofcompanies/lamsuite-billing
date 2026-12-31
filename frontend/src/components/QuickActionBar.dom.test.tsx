// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter, useLocation } from "react-router-dom";
import { I18nProvider } from "../lib/i18n/I18nContext";
import { QuickActionBar } from "./QuickActionBar";

const ALL = ["pos", "purchases", "sales_returns", "purchase_returns", "bills", "stock", "expenses", "reports", "masters"];

const Where = () => <output>{useLocation().pathname}</output>;

const show = (menus: string[]) =>
  render(
    <I18nProvider>
      <MemoryRouter initialEntries={["/pos"]}>
        <QuickActionBar enabledMenus={menus} />
        <Where />
      </MemoryRouter>
    </I18nProvider>,
  );

afterEach(cleanup);

describe("QuickActionBar", () => {
  it("shows each screen with its shortcut key and marks the open one", () => {
    show(ALL);
    const links = screen.getAllByRole("link");
    expect(links).toHaveLength(9);
    expect(links.map((l) => l.getAttribute("aria-keyshortcuts"))).toEqual([
      "F1", "F2", "Shift+F2", "F3", "F4", "F5", "F6", "F7", null,
    ]);
    expect(links[0].getAttribute("aria-current")).toBe("page");
    expect(links[1].textContent).toContain("F2");
  });

  it("leaves out screens the store has switched off", () => {
    show(["pos", "reports"]);
    expect(screen.getAllByRole("link").map((l) => l.getAttribute("href"))).toEqual(["/pos", "/reports"]);
  });

  it("opens the screen on click", () => {
    show(ALL);
    fireEvent.click(screen.getByTitle(/\(F2\)/));
    expect(screen.getByRole("status").textContent).toBe("/purchases");
  });

  it("is one Tab stop with arrow keys inside", () => {
    show(ALL);
    const links = screen.getAllByRole("link");
    expect(links.filter((l) => l.tabIndex === 0)).toHaveLength(1);
    links[0].focus();
    fireEvent.keyDown(links[0], { key: "ArrowRight" });
    expect(document.activeElement).toBe(links[1]);
    fireEvent.keyDown(links[1], { key: "End" });
    expect(document.activeElement).toBe(links[8]);
  });
});
