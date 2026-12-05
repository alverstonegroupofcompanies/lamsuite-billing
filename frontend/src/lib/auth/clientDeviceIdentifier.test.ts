import { beforeEach, describe, expect, it } from "vitest";
import { getOrCreateClientDeviceUuid } from "./clientDeviceIdentifier";
import { PREF_PREFIX, prefs } from "../prefs";

/**
 * T2.7 / ONL-008 — the counter's identity outlives the code that reads it.
 *
 * The uuid names this installation to the store server until the server issues
 * the counter's own `device_uuid`, so a till that forgot it would claim a second
 * device. Under the online-only model `lib/prefs` is the only thing that may
 * persist, and a 2.5.x key is adopted rather than abandoned.
 */

beforeEach(() => {
  localStorage.clear();
});

describe("the client device identifier", () => {
  it("is the same string every time it is read", () => {
    const first = getOrCreateClientDeviceUuid();
    expect(getOrCreateClientDeviceUuid()).toBe(first);
    expect(first).toMatch(/^dev_/);
  });

  it("survives a reload, because it is held by the preference store", () => {
    const before = getOrCreateClientDeviceUuid();
    expect(prefs.get("client_device_uuid")).toBe(before);
    expect(getOrCreateClientDeviceUuid()).toBe(before);
  });

  it("takes over the key 2.5.x wrote, so an upgraded counter stays the same device", () => {
    localStorage.setItem("lamsuite_client_device_uuid", "dev_legacy_1");

    expect(getOrCreateClientDeviceUuid()).toBe("dev_legacy_1");
    expect(localStorage.getItem("lamsuite_client_device_uuid")).toBeNull();
    expect(prefs.get("client_device_uuid")).toBe("dev_legacy_1");
  });

  it("writes nothing outside the preference namespace", () => {
    getOrCreateClientDeviceUuid();

    const held = Array.from({ length: localStorage.length }, (_, i) => localStorage.key(i) as string);
    expect(held).toEqual([`${PREF_PREFIX}client_device_uuid`]);
  });
});
