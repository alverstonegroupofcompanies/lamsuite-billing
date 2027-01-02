import { render, screen, fireEvent } from "@testing-library/react";
import { describe, it, expect, vi } from "vitest";
import { handleGridArrowKey, handleGridEnterKey, moveGridCell } from "./gridArrowNav";

function setup() {
  const cellKeys = vi.fn();
  render(
    <table onKeyDownCapture={handleGridArrowKey}>
      <tbody>
        {[1, 2].map((n) => (
          <tr key={n}>
            <td>
              <input aria-label={`qty${n}`} defaultValue="1" onKeyDown={cellKeys} />
            </td>
            <td>
              <input aria-label={`rate${n}`} defaultValue="30.00" onKeyDown={cellKeys} />
            </td>
          </tr>
        ))}
        <tr>
          <td>
            <input aria-label="search" aria-haspopup="listbox" />
          </td>
        </tr>
      </tbody>
    </table>
  );
  const box = (name: string) => screen.getByLabelText(name) as HTMLInputElement;
  const press = (name: string, key: string) => {
    box(name).focus();
    box(name).select();
    fireEvent.keyDown(box(name), { key });
  };
  return { box, press, cellKeys };
}

describe("billing grid arrow keys", () => {
  it("moves along a row and between rows without reaching the cell's own handler", () => {
    const { box, press, cellKeys } = setup();
    press("qty1", "ArrowRight");
    expect(box("rate1")).toHaveFocus();
    press("rate1", "ArrowDown");
    expect(box("rate2")).toHaveFocus();
    press("rate2", "ArrowLeft");
    expect(box("qty2")).toHaveFocus();
    press("qty2", "ArrowUp");
    expect(box("qty1")).toHaveFocus();
    expect(cellKeys).not.toHaveBeenCalled();
  });

  it("goes to the product search below the last line", () => {
    const { box, press } = setup();
    press("rate2", "ArrowDown");
    expect(box("search")).toHaveFocus();
  });

  it("leaves Left and Right to the caret in the middle of a value", () => {
    const { box } = setup();
    box("rate1").focus();
    box("rate1").setSelectionRange(2, 2);
    fireEvent.keyDown(box("rate1"), { key: "ArrowRight" });
    expect(box("rate1")).toHaveFocus();
  });
});

describe("billing grid Enter", () => {
  function grid() {
    const end = vi.fn();
    render(
      <table onKeyDownCapture={(e) => handleGridEnterKey(e, end)}>
        <tbody>
          {[1, 2].map((n) => (
            <tr key={n}>
              <td>
                <input aria-label={`mrp${n}`} />
                <input aria-label={`per-pack${n}`} data-enter-skip="" />
              </td>
              <td>
                <input aria-label={`rate${n}`} />
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    );
    const box = (name: string) => screen.getByLabelText(name) as HTMLInputElement;
    const enter = (name: string, shiftKey = false) => {
      box(name).focus();
      fireEvent.keyDown(box(name), { key: "Enter", shiftKey });
    };
    return { box, enter, end };
  }

  it("walks the boxes of a line, then the next line, and back with Shift", () => {
    const { box, enter, end } = grid();
    enter("mrp1");
    expect(box("rate1")).toHaveFocus();
    enter("rate1");
    expect(box("mrp2")).toHaveFocus();
    enter("mrp2", true);
    expect(box("rate1")).toHaveFocus();
    expect(end).not.toHaveBeenCalled();
    enter("rate2");
    expect(end).toHaveBeenCalledTimes(1);
  });
});

it("stops on button cells as well as boxes, without pressing them", () => {
  const table = document.createElement("table");
  table.innerHTML =
    '<tbody><tr><td><input id="a"></td><td><button id="b" data-enter-cell="">expiry</button></td><td><input id="c"></td></tr></tbody>';
  document.body.appendChild(table);
  const [a, b, c] = ["a", "b", "c"].map((id) => document.getElementById(id) as HTMLElement);
  expect(moveGridCell(a, 1)).toBe(true);
  expect(document.activeElement).toBe(b);
  expect(moveGridCell(b, 1)).toBe(true);
  expect(document.activeElement).toBe(c);
  expect(moveGridCell(c, -1)).toBe(true);
  expect(document.activeElement).toBe(b);
  table.remove();
});
