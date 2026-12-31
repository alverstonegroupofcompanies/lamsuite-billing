// @vitest-environment jsdom
import React from "react";
import { describe, it, expect, vi, afterEach } from "vitest";
import { render, screen, fireEvent, cleanup } from "@testing-library/react";
import { InlineCell } from "./InlineCell";

afterEach(cleanup);

describe("InlineCell", () => {
  it("saves once when Enter is pressed", () => {
    const onCommit = vi.fn();
    render(<InlineCell label="Batch number" value="B1" onCommit={onCommit} />);
    const box = screen.getByLabelText("Batch number") as HTMLInputElement;
    box.focus();
    fireEvent.change(box, { target: { value: "B2" } });
    fireEvent.keyDown(box, { key: "Enter" });
    expect(onCommit).toHaveBeenCalledTimes(1);
    expect(onCommit).toHaveBeenCalledWith("B2");
  });
});
