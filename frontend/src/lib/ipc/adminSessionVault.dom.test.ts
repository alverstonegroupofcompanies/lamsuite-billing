import { describe, expect, it, beforeEach } from "vitest";
import { invokeCommand } from "./ipcBridge";

describe("browser vault keeps only the admin web sign-in across a reload", () => {
  beforeEach(() => localStorage.clear());

  it("persists an lsa_ token", async () => {
    await invokeCommand("secure_store_set", { key: "device_token", value: "lsa_abc" });
    expect(localStorage.getItem("lamsuite_vault_device_token")).toBe("lsa_abc");
    await invokeCommand("secure_store_delete", { key: "device_token" });
    expect(localStorage.getItem("lamsuite_vault_device_token")).toBeNull();
  });

  it("never persists a counter token", async () => {
    await invokeCommand("secure_store_set", { key: "device_token", value: "lsd_counter" });
    expect(localStorage.getItem("lamsuite_vault_device_token")).toBeNull();
  });

  it("ignores a planted non-admin credential on read", async () => {
    await invokeCommand("secure_store_delete", { key: "device_token" });
    localStorage.setItem("lamsuite_vault_device_token", "lsd_planted");
    expect(await invokeCommand("secure_store_get", { key: "device_token" })).toBeNull();
  });
});
