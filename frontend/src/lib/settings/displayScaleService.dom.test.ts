import { beforeEach, describe, expect, it } from "vitest";
import {
  applyDisplaySize,
  getDisplaySize,
  resolveDisplayLevel,
  setDisplaySize,
} from "./displayScaleService";

describe("display size", () => {
  beforeEach(() => localStorage.clear());

  it("goes compact automatically on 720p, and not on a larger monitor", () => {
    expect(resolveDisplayLevel("auto", 1280, 720)).toBe("compact");
    expect(resolveDisplayLevel("auto", 1366, 768)).toBe("standard");
    expect(resolveDisplayLevel("auto", 0, 0)).toBe("standard");
  });

  it("keeps a chosen size whatever the monitor is", () => {
    expect(resolveDisplayLevel("standard", 1280, 720)).toBe("standard");
    expect(resolveDisplayLevel("xcompact", 1920, 1080)).toBe("xcompact");
  });

  it("remembers the choice and applies it to the page", () => {
    setDisplaySize("xcompact");
    expect(getDisplaySize()).toBe("xcompact");
    document.documentElement.style.cssText = "";
    applyDisplaySize();
    expect(document.documentElement.style.getPropertyValue("--ui-space")).toBe("0.75");
    expect(document.documentElement.style.getPropertyValue("--ui-text")).toBe("0.87");
  });
});
