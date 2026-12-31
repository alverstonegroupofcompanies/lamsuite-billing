import { render, screen, fireEvent } from "@testing-library/react";
import { describe, it, expect } from "vitest";
import { RowWarnings } from "./RowWarnings";

describe("RowWarnings", () => {
  it("shows the details on hover, keeps them after a click, and closes on a second click", () => {
    render(<RowWarnings messages={["Short by 9"]} />);
    const icon = screen.getByRole("button", { name: "Warning: Short by 9" });
    expect(screen.queryByRole("tooltip")).toBeNull();

    fireEvent.mouseEnter(icon);
    expect(screen.getByRole("tooltip")).toHaveTextContent("Short by 9");
    fireEvent.mouseLeave(icon);
    expect(screen.queryByRole("tooltip")).toBeNull();

    fireEvent.click(icon);
    fireEvent.mouseLeave(icon);
    expect(screen.getByRole("tooltip")).toBeInTheDocument();
    fireEvent.click(icon);
    expect(screen.queryByRole("tooltip")).toBeNull();
  });
});
