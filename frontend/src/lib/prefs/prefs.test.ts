import { beforeEach, describe, expect, it, vi } from "vitest";
import { PREF_PREFIX, prefs } from "./index";

/**
 * T2.2 / P-NO-LOCAL-DATA R2 — the preference store is the whole persistent surface,
 * so it owns two things absolutely: the name every key carries, and the rule that a
 * key written before the namespace still reaches the till that set it.
 */

beforeEach(() => {
  localStorage.clear();
  vi.restoreAllMocks();
});

describe("the namespace", () => {
  it("writes nothing that does not carry the prefix", () => {
    prefs.set("theme", "light");
    prefs.setJSON("report_favorites", ["gst"]);
    prefs.set("user_cntr_7", "{}");

    const written: string[] = [];
    for (let i = 0; i < localStorage.length; i += 1) written.push(localStorage.key(i)!);

    expect(written.sort()).toEqual([
      `${PREF_PREFIX}report_favorites`,
      `${PREF_PREFIX}theme`,
      `${PREF_PREFIX}user_cntr_7`,
    ]);
  });

  it("refuses a name that could escape the namespace", () => {
    for (const bad of ["", "Theme", "a/b", "../elsewhere", `${PREF_PREFIX}sneak`, "a b", "a\nb"]) {
      expect(() => prefs.get(bad), bad).toThrow(/Not a preference name/);
      expect(() => prefs.set(bad, "x"), bad).toThrow(/Not a preference name/);
    }
  });

  it("lists the preferences on the device and nothing else", () => {
    localStorage.setItem("lamsuite_tbl_7_products", "[]");
    localStorage.setItem("lamsuite_vault_device_token", "secret");
    prefs.set("locale", "ml");
    prefs.set("user_cntr_3", "{}");

    expect(prefs.names()).toEqual(["locale", "user_cntr_3"]);
  });
});

describe("an install upgrading from 2.5.x", () => {
  it("adopts a renamed key on first read and leaves nothing behind", () => {
    localStorage.setItem("lamsuite_workspace_settings", JSON.stringify({ theme: "light", density: "compact" }));

    expect(prefs.getJSON("workspace_settings", null)).toEqual({ theme: "light", density: "compact" });
    expect(localStorage.getItem("lamsuite_workspace_settings")).toBeNull();
    expect(localStorage.getItem(`${PREF_PREFIX}workspace_settings`)).not.toBeNull();
  });

  it("adopts a scoped key, keeping the caller's tail", () => {
    localStorage.setItem("lamsuite_user_prefs_cntr_7", '{"bills.period":"today"}');

    expect(prefs.get("user_cntr_7")).toBe('{"bills.period":"today"}');
    expect(localStorage.getItem("lamsuite_user_prefs_cntr_7")).toBeNull();
  });

  it("adopts the api address the operator pointed at their own server", () => {
    localStorage.setItem("lamsuite_custom_api_url", "http://192.168.1.20:8000");

    expect(prefs.get("custom_api_url")).toBe("http://192.168.1.20:8000");
  });

  it("prefers what the namespace holds over the old key", () => {
    localStorage.setItem("pos_locale", "ml");
    localStorage.setItem(`${PREF_PREFIX}locale`, "en");

    expect(prefs.get("locale")).toBe("en");
    expect(localStorage.getItem("pos_locale")).toBe("ml"); // untouched, nothing was adopted
  });

  it("removes both halves of a preference", () => {
    localStorage.setItem("lamsuite_hub_port", "8123");
    prefs.set("hub_port", "9000");
    prefs.remove("hub_port");

    expect(prefs.get("hub_port")).toBeNull();
    expect(localStorage.getItem("lamsuite_hub_port")).toBeNull();
  });
});

describe("a device store that cannot be used", () => {
  it("does not throw when a write fails, and reads back nothing", () => {
    const spy = vi.spyOn(localStorage, "setItem").mockImplementation(() => {
      throw new Error("QuotaExceeded");
    });

    expect(() => prefs.set("theme", "light")).not.toThrow();
    spy.mockRestore();

    expect(prefs.get("theme")).toBeNull();
  });

  it("reads nothing when the store itself is unreachable", () => {
    const memory = localStorage;
    Object.defineProperty(globalThis, "localStorage", {
      configurable: true,
      get() {
        throw new Error("SecurityError");
      },
    });

    try {
      expect(prefs.get("locale")).toBeNull();
      expect(() => prefs.set("locale", "en")).not.toThrow();
      expect(prefs.names()).toEqual([]);
    } finally {
      Object.defineProperty(globalThis, "localStorage", { configurable: true, value: memory });
    }
  });

  it("falls back when a stored value is not the JSON it claims", () => {
    prefs.set("report_favorites", "not json at all");

    expect(prefs.getJSON("report_favorites", [])).toEqual([]);
  });
});
