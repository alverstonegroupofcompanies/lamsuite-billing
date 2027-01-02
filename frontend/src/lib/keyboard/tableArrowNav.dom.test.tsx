import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { installTableArrowNav } from "./tableArrowNav";

const page = `
  <input id="search" type="text" />
  <table><thead><tr><th>Name</th><th></th></tr></thead><tbody>
    <tr id="a"><td>A</td><td><button title="Delete">x</button><button title="Edit A">e</button></td></tr>
    <tr id="b"><td>B</td><td><button title="Delete">x</button></td></tr>
    <tr id="c"><td>C</td><td><input id="qty" type="text" /></td></tr>
  </tbody></table>`;

const press = (key: string) => {
  const event = new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true });
  (document.activeElement ?? document.body).dispatchEvent(event);
  return event;
};
const focused = () => document.activeElement?.id;
const $ = (selector: string) => document.querySelector<HTMLElement>(selector)!;

describe("arrow keys on tables", () => {
  let uninstall: () => void;
  beforeEach(() => {
    document.body.innerHTML = page;
    uninstall = installTableArrowNav();
  });
  afterEach(() => uninstall());

  it("walks the rows and stops at both ends", () => {
    press("ArrowDown");
    expect(focused()).toBe("a");
    press("ArrowDown");
    press("ArrowDown");
    press("ArrowDown");
    expect(focused()).toBe("c");
    press("Home");
    expect(focused()).toBe("a");
    press("End");
    expect(focused()).toBe("c");
  });

  it("steps from the search box into the list and back", () => {
    $("#search").focus();
    press("ArrowDown");
    expect(focused()).toBe("a");
    press("ArrowUp");
    expect(focused()).toBe("search");
  });

  it("opens a row with Enter, never with its delete button", () => {
    const edit = vi.fn();
    const remove = vi.fn();
    $('[title="Edit A"]').onclick = edit;
    document.querySelectorAll<HTMLElement>('[title="Delete"]').forEach((b) => (b.onclick = remove));
    press("ArrowDown");
    press("Enter");
    press("ArrowDown");
    press("Enter");
    expect(edit).toHaveBeenCalledTimes(1);
    expect(remove).not.toHaveBeenCalled();
  });

  it("leaves a box in a cell its own arrows", () => {
    $("#qty").focus();
    expect(press("ArrowUp").defaultPrevented).toBe(false);
    expect(focused()).toBe("qty");
  });

  it("stands aside when the screen handles the key itself", () => {
    const own = (e: KeyboardEvent) => e.preventDefault();
    window.addEventListener("keydown", own);
    press("ArrowDown");
    expect($("[data-row-active]")).toBeNull();
    window.removeEventListener("keydown", own);
  });

  it("is the same file in the admin panel", () => {
    const here = resolve(__dirname, "tableArrowNav.ts");
    const admin = resolve(__dirname, "../../../../admin-panel/src/utils/tableArrowNav.ts");
    expect(readFileSync(admin, "utf8")).toBe(readFileSync(here, "utf8"));
  });
});
