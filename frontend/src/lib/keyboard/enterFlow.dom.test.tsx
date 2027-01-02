import React from "react";
import { fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { focusNextField, installEnterFlow } from "./enterFlow";

let uninstall: () => void;
beforeEach(() => {
  uninstall = installEnterFlow();
});
afterEach(() => uninstall());

const focused = () => document.activeElement;
const field = (name: string) => screen.getByLabelText(name) as HTMLInputElement;
const save = () => screen.getByRole("button", { name: "Save" });

const Form = ({ onSave = () => {}, children, ...rest }: React.FormHTMLAttributes<HTMLFormElement> & { onSave?: () => void }) => (
  <form
    {...rest}
    onSubmit={(e) => {
      e.preventDefault();
      onSave();
    }}
  >
    {children}
    <button type="button">Help</button>
    <button type="submit">Save</button>
  </form>
);

describe("enterFlow", () => {
  it("walks the fields, stops on Save, and saves on the next Enter", async () => {
    const user = userEvent.setup();
    const onSave = vi.fn();
    render(
      <Form onSave={onSave}>
        <input aria-label="Name" />
        <input aria-label="Locked" readOnly />
        <select aria-label="Type">
          <option>A</option>
        </select>
        <input aria-label="Active" type="checkbox" />
      </Form>,
    );
    field("Name").focus();
    await user.keyboard("{Enter}");
    expect(focused()).toBe(screen.getByLabelText("Type"));
    await user.keyboard("{Enter}{Enter}");
    expect(focused()).toBe(save());
    expect(onSave).not.toHaveBeenCalled();
    await user.keyboard("{Enter}");
    expect(onSave).toHaveBeenCalledTimes(1);
  });

  it("goes back with Shift+Enter, also from Save, and saves with Ctrl+Enter", async () => {
    const user = userEvent.setup();
    const onSave = vi.fn();
    render(
      <Form onSave={onSave}>
        <input aria-label="Name" />
        <input aria-label="Mobile" />
      </Form>,
    );
    save().focus();
    await user.keyboard("{Shift>}{Enter}{/Shift}");
    expect(focused()).toBe(field("Mobile"));
    await user.keyboard("{Shift>}{Enter}{/Shift}");
    expect(focused()).toBe(field("Name"));
    await user.keyboard("{Control>}{Enter}{/Control}");
    expect(onSave).toHaveBeenCalledTimes(1);
  });

  it("ignores a held-down Enter", () => {
    render(
      <Form>
        <input aria-label="Name" />
        <input aria-label="Mobile" />
      </Form>,
    );
    field("Name").focus();
    expect(fireEvent.keyDown(field("Name"), { key: "Enter", repeat: true })).toBe(false);
    expect(focused()).toBe(field("Name"));
  });

  it("treats a radio group as one stop", async () => {
    const user = userEvent.setup();
    render(
      <Form>
        <input aria-label="Name" />
        <input aria-label="Cash" type="radio" name="pay" />
        <input aria-label="Card" type="radio" name="pay" defaultChecked />
        <input aria-label="Ref" />
      </Form>,
    );
    field("Name").focus();
    await user.keyboard("{Enter}");
    expect(focused()).toBe(field("Card"));
    await user.keyboard("{Enter}");
    expect(focused()).toBe(field("Ref"));
  });

  it("keeps Enter as a new line in a textarea until the line is blank", async () => {
    const user = userEvent.setup();
    render(
      <Form>
        <textarea aria-label="Address" />
        <input aria-label="Pin" />
      </Form>,
    );
    const address = screen.getByLabelText("Address") as unknown as HTMLTextAreaElement;
    await user.type(address, "12 MG Road{Enter}Kochi");
    expect(address.value).toBe("12 MG Road\nKochi");
    await user.keyboard("{Enter}{Enter}");
    expect(focused()).toBe(field("Pin"));
  });

  it("saves at once from a single-field dialog, or when the scope asks", async () => {
    const user = userEvent.setup();
    const one = vi.fn();
    const login = vi.fn();
    render(
      <>
        <div role="dialog">
          <input aria-label="Reason" />
          <button data-enter-primary onClick={one}>
            OK
          </button>
        </div>
        <Form onSave={login} data-enter-last="submit">
          <input aria-label="User" />
          <input aria-label="Password" type="password" />
        </Form>
      </>,
    );
    await user.type(field("Reason"), "x{Enter}");
    expect(one).toHaveBeenCalledTimes(1);
    await user.type(field("User"), "a{Enter}b{Enter}");
    expect(login).toHaveBeenCalledTimes(1);
  });

  it("leaves fields outside a scope, blocks marked off, and handled keys alone", async () => {
    const user = userEvent.setup();
    render(
      <>
        <input aria-label="Search" />
        <input aria-label="Filter" />
        <Form>
          <input aria-label="Own" onKeyDown={(e) => e.preventDefault()} />
          <div data-enter-off>
            <input aria-label="Grid" />
          </div>
          <input aria-label="Next" />
        </Form>
      </>,
    );
    for (const name of ["Search", "Own"]) {
      field(name).focus();
      await user.keyboard("{Enter}");
      expect(focused()).toBe(field(name));
    }
    field("Grid").focus();
    expect(fireEvent.keyDown(field("Grid"), { key: "Enter" })).toBe(true);
  });

  it("carries on after a picker has used Enter", () => {
    render(
      <Form>
        <input aria-label="Unit" />
        <input aria-label="Rate" />
      </Form>,
    );
    focusNextField(field("Unit"));
    expect(focused()).toBe(field("Rate"));
  });

  it("walks from a section without its own Save into the rest of the form", async () => {
    const user = userEvent.setup();
    render(
      <Form>
        <div data-enter-scope>
          <input aria-label="Street" />
        </div>
        <input aria-label="City" />
      </Form>,
    );
    field("Street").focus();
    await user.keyboard("{Enter}");
    expect(focused()).toBe(field("City"));
  });
});
