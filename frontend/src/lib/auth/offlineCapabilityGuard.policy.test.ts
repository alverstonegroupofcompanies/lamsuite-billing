import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { OfflineCapabilityGuard } from "./offlineCapabilityGuard";
import { companySettingsService } from "../settings/companySettingsService";
import { onlineTransactionService } from "../sync/onlineTransactionService";
import { getMockDatabase, sqliteStorage } from "../db/sqliteStorage";

const setConnection = (state: "online" | "offline") => {
  (onlineTransactionService as unknown as { connectionState: string }).connectionState = state;
};

describe("Offline policy from cached settings (SYNC-111 / T6.5)", () => {
  let guard: OfflineCapabilityGuard;

  beforeEach(async () => {
    getMockDatabase().reset();
    await sqliteStorage.initDatabase();
    setConnection("online");
    await companySettingsService.updateLocalFromRemote({
      feature_flags: { allow_offline_billing: true },
      offline_permissions: {},
    });
    guard = new OfflineCapabilityGuard();
  });

  afterEach(() => setConnection("online"));

  it("lets everything through while the server is reachable", () => {
    setConnection("online");
    expect(guard.isOperationAllowed("stock_adjustment", "cashier").allowed).toBe(true);
  });

  it("falls back to the till's built-in allowances when the owner wrote no policy", () => {
    setConnection("offline");

    expect(guard.isOperationAllowed("create_sale", "cashier").allowed).toBe(true);
    const blocked = guard.isOperationAllowed("stock_adjustment", "cashier");
    expect(blocked.allowed).toBe(false);
    expect(blocked.reason).toBeTruthy();
  });

  it("follows the role policy the server already delivered, with no restart", async () => {
    setConnection("offline");
    expect(guard.isOperationAllowed("stock_adjustment", "cashier").allowed).toBe(false);

    await companySettingsService.updateLocalFromRemote({
      offline_permissions: { cashier: ["create_sale", "stock_adjustment"] },
    });

    expect(guard.isOperationAllowed("stock_adjustment", "cashier").allowed).toBe(true);
    expect(guard.isOperationAllowed("master_edit", "cashier").allowed).toBe(false);
  });

  it("treats an owner-written role list as that role's whole policy", async () => {
    setConnection("offline");
    await companySettingsService.updateLocalFromRemote({
      offline_permissions: { cashier: ["sales_return"] },
    });

    const sale = guard.isOperationAllowed("create_sale", "cashier");
    expect(sale.allowed).toBe(false);
    expect(sale.reason).toContain("owner");
    expect(guard.isOperationAllowed("sales_return", "cashier").allowed).toBe(true);
  });

  it("a role the owner never wrote keeps the defaults", async () => {
    setConnection("offline");
    await companySettingsService.updateLocalFromRemote({
      offline_permissions: { cashier: ["sales_return"] },
    });

    expect(guard.isOperationAllowed("create_sale", "manager").allowed).toBe(true);
  });

  it("stops offline billing when the owner switches it off, and resumes when it is back on", async () => {
    setConnection("offline");
    await companySettingsService.updateLocalFromRemote({
      feature_flags: { allow_offline_billing: false },
    });

    const refused = guard.isOperationAllowed("create_sale", "cashier");
    expect(refused.allowed).toBe(false);
    expect(refused.reason).toContain("offline billing off");

    await companySettingsService.updateLocalFromRemote({
      feature_flags: { allow_offline_billing: true },
    });
    expect(guard.isOperationAllowed("create_sale", "cashier").allowed).toBe(true);
  });
});