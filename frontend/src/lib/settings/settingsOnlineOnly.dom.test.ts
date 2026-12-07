import { describe, expect, it, beforeEach, vi } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { printerManagerService } from "../printing/printerManagerService";
import { companySettingsService } from "./companySettingsService";

describe("T3.8 online-only settings & printing", () => {
  beforeEach(() => {
    window.localStorage.clear();
  });

  it("printerManagerService persists profiles and defaults under lamsuite_pref_* and keeps print history in memory", async () => {
    vi.spyOn(printerManagerService, "getSystemPrinters").mockResolvedValue([
      {
        name: "Thermal 80mm",
        isDefault: true,
        isVirtual: false,
        status: "ready",
        printerType: "thermal_pos",
      },
    ]);

    await printerManagerService.saveAllProfiles([
      {
        printerName: "Thermal 80mm",
        printerType: "thermal_pos",
        defaultPaperSize: "thermal_80mm",
        isDefault: true,
        copies: 1,
        autoCut: true,
        openCashDrawer: false,
        assignedDocTypes: ["tax_invoice"],
      },
    ]);
    await printerManagerService.setDefaultPrinterForPaperSize("thermal_80mm", "Thermal 80mm");
    await printerManagerService.setLastUsedPrinter("tax_invoice", "thermal_80mm", "Thermal 80mm");
    await printerManagerService.recordPrintJob({
      documentType: "tax_invoice",
      documentNumber: "INV/2627/000001",
      printerName: "Thermal 80mm",
      paperSize: "thermal_80mm",
      status: "success",
      copies: 1,
    });

    const profiles = await printerManagerService.getAllProfiles();
    expect(profiles).toHaveLength(1);
    expect(await printerManagerService.getDefaultPrinterForPaperSize("thermal_80mm")).toBe("Thermal 80mm");
    expect(await printerManagerService.getLastUsedPrinter("tax_invoice", "thermal_80mm")).toBe("Thermal 80mm");
    expect(await printerManagerService.getPrintHistory()).toHaveLength(1);

    const keys = Array.from({ length: window.localStorage.length }, (_, i) => window.localStorage.key(i)!);
    expect(keys.length).toBeGreaterThan(0);
    expect(keys.every((k) => k.startsWith("lamsuite_pref_"))).toBe(true);
    expect(JSON.stringify(window.localStorage)).not.toContain("INV/2627/000001");
  });

  it("companySettingsService updates settings in memory without touching sqliteStorage", async () => {
    const loaded = await companySettingsService.loadSettings();
    expect(loaded).toBeDefined();
    const updated = await companySettingsService.saveLocalSettings({
      store_name: "Online Test Pharmacy",
    });
    expect(updated.store_name).toBe("Online Test Pharmacy");
  });

  it("none of the T3.8 files reference sqliteStorage, backupService, or cloudDeltaSyncService", () => {
    for (const rel of [
      "src/lib/settings/autoUpdateService.ts",
      "src/lib/settings/companySettingsService.ts",
      "src/lib/printing/printerManagerService.ts",
      "src/pages/SettingsPage.tsx",
    ]) {
      const src = readFileSync(resolve(process.cwd(), rel), "utf8");
      expect(src).not.toContain("sqliteStorage");
      expect(src).not.toContain("backupService");
      expect(src).not.toContain("cloudDeltaSyncService");
      expect(src).not.toContain("unsyncedGuard");
    }
  });
});
