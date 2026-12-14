import { afterEach, describe, expect, it, vi } from "vitest";
import { counterSessionService } from "../auth/counterSessionService";
import * as transport from "../data/transport";
import { refreshPendingIncomingCount } from "./interStoreInboxService";

afterEach(() => vi.restoreAllMocks());

describe("inter-store pending badge", () => {
  it("does not ask the store when the counter's profile leaves the screen out", async () => {
    vi.spyOn(counterSessionService, "allowsModule").mockReturnValue(false);
    const request = vi.spyOn(transport, "apiRequest");

    await expect(refreshPendingIncomingCount()).resolves.toBe(0);
    expect(request).not.toHaveBeenCalled();
  });

  it("counts the register for a counter that has the screen", async () => {
    vi.spyOn(counterSessionService, "allowsModule").mockReturnValue(true);
    vi.spyOn(transport, "apiRequest").mockResolvedValue({ body: { documents: [{ id: 1 }] } } as never);

    await expect(refreshPendingIncomingCount()).resolves.toBe(1);
  });
});
