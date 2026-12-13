import { describe, expect, it } from "vitest";
import { bitmapToEscPos, clampTearOffMm, DEFAULT_TEAR_OFF_MM, thermalTrailerBytes } from "./thermalRaster";

describe("thermal raster printing", () => {
  it("feeds the chosen tear-off length, split into ESC J steps, then cuts", () => {
    // 40mm is 320 dots, more than one ESC J can carry.
    expect(thermalTrailerBytes({ tearOffMm: 40, autoCut: true })).toEqual([
      0x1b, 0x4a, 255, 0x1b, 0x4a, 65, 0x1d, 0x56, 0x41, 0x00,
    ]);
    expect(thermalTrailerBytes({ tearOffMm: 0, autoCut: false })).toEqual([]);
  });

  it("keeps the tear-off length in range and defaults when unset", () => {
    expect(clampTearOffMm(undefined)).toBe(DEFAULT_TEAR_OFF_MM);
    expect(clampTearOffMm(-4)).toBe(0);
    expect(clampTearOffMm(500)).toBe(60);
  });

  it("packs black pixels into GS v 0 rows and leaves white and transparent ones blank", () => {
    const black = [0, 0, 0, 255];
    const white = [255, 255, 255, 255];
    const clear = [0, 0, 0, 0];
    const data = new Uint8ClampedArray([black, white, clear, black, white, white, white, white].flat());
    const job = bitmapToEscPos({ width: 8, height: 1, data }, { tearOffMm: 0, autoCut: false });
    expect(Array.from(job)).toEqual([0x1b, 0x40, 0x1d, 0x76, 0x30, 0x00, 1, 0, 1, 0, 0b10010000]);
  });
});
