import { act, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { MemoryRouter, Route, Routes, useLocation } from "react-router-dom";
import { DesktopMenuBridge } from "./DesktopMenuBridge";

let mockIsTauri = true;
let menuHandler: ((event: { payload: string }) => void) | undefined;
const unlisten = vi.fn();
const listenMock = vi.fn(async (_name: string, cb: (event: { payload: string }) => void) => {
  menuHandler = cb;
  return unlisten;
});

vi.mock("../lib/ipc/ipcBridge", () => ({ isTauri: () => mockIsTauri }));
vi.mock("@tauri-apps/api/event", () => ({ listen: (...args: unknown[]) => listenMock(...(args as [string, (event: { payload: string }) => void])) }));

const LocationProbe = () => {
  const location = useLocation();
  return <div data-testid="route">{location.pathname}</div>;
};

function renderBridge() {
  return render(
    <MemoryRouter initialEntries={["/pos"]}>
      <DesktopMenuBridge />
      <Routes>
        <Route path="*" element={<LocationProbe />} />
      </Routes>
    </MemoryRouter>
  );
}

beforeEach(() => {
  mockIsTauri = true;
  menuHandler = undefined;
  listenMock.mockClear();
  unlisten.mockClear();
});

describe("DesktopMenuBridge", () => {
  it("navigates to the dashboard when the File menu event arrives", async () => {
    renderBridge();
    expect(screen.getByTestId("route").textContent).toBe("/pos");

    await waitFor(() => expect(listenMock).toHaveBeenCalledWith("menu:navigate", expect.any(Function)));
    act(() => menuHandler?.({ payload: "dashboard" }));

    expect(screen.getByTestId("route").textContent).toBe("/dashboard");
  });

  it("leaves the current screen alone for other payloads", async () => {
    renderBridge();
    await waitFor(() => expect(listenMock).toHaveBeenCalled());

    act(() => menuHandler?.({ payload: "settings" }));

    expect(screen.getByTestId("route").textContent).toBe("/pos");
  });

  it("does not subscribe to menu events in a browser preview", async () => {
    mockIsTauri = false;
    renderBridge();
    await act(async () => {});

    expect(listenMock).not.toHaveBeenCalled();
  });
});
