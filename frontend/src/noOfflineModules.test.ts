import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, it, expect } from "vitest";

/**
 * W8 / ONL-001, ONL-008, P-ONLINE-ONLY — final repository scan proving all
 * offline code, local business DBs, sync engines, LAN sharing, and per-counter
 * number series are completely deleted from `frontend/src`.
 */

const SRC = new URL("./", import.meta.url).pathname;

function walk(dir: string): string[] {
  return readdirSync(dir).flatMap((entry) => {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) return walk(full);
    if (!/\.(ts|tsx)$/.test(entry)) return [];
    if (/\.(test|spec)\.(ts|tsx)$/.test(entry)) return [];
    return [relative(SRC, full)];
  });
}

const production = walk(SRC);

function read(rel: string): string {
  return readFileSync(join(SRC, rel), "utf8");
}

function hits(needle: RegExp): string[] {
  return production.filter((rel) => needle.test(read(rel)));
}

describe("online-only repository scan (W8)", () => {
  it("all offline, sync, lan, backup, and local db directories/files are deleted", () => {
    for (const rel of [
      "lib/db",
      "lib/sync",
      "lib/lan",
      "lib/backup",
      "components/sync",
      "pages/SyncCentrePage.tsx",
      "lib/auth/counterSequenceService.ts",
      "lib/auth/offlineStaffVault.ts",
      "lib/auth/staffCryptoService.ts",
      "lib/auth/operatorAuthService.ts",
      "lib/auth/counterGraceService.ts",
    ]) {
      expect(existsSync(join(SRC, rel)), `${rel} must be deleted`).toBe(false);
    }
  });

  it("no production source references sqliteStorage, sync queues, leases, or credential caches", () => {
    const forbidden: Array<[string, RegExp]> = [
      ["sqliteStorage", /sqliteStorage/],
      ["syncQueueService", /syncQueueService/],
      ["offlineCapabilityGuard", /offlineCapabilityGuard/],
      ["offlineStaffVault", /offlineStaffVault/],
      ["staffCryptoService", /staffCryptoService/],
      ["operatorAuthService", /operatorAuthService/],
      ["counterGraceService", /counterGraceService/],
      ["counterSequenceService", /counterSequenceService/],
      ["takeLeasedNumber", /takeLeasedNumber/],
      ["offline-cache", /offline-cache/],
      ["sync_queue / offline_durable_queue", /sync_queue|offline_durable_queue/],
      ["counter_unlock_cache", /counter_unlock_cache/],
      ["bcrypt / compareSync", /\bbcrypt\b|compareSync\(/],
      ["$2y$ hash", /\$2y\$/],
      ["offline capability helpers", /hasOfflineCapability|isOfflineAllowed|graceWindow|renewGrace/],
    ];

    for (const [name, pattern] of forbidden) {
      expect(hits(pattern), name).toEqual([]);
    }
  });
});
