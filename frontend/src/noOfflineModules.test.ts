import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, it, expect } from "vitest";

/**
 * T5.1 / T5.6 — the repository, not a passing test, proves the offline write
 * path is gone (ONL-001, P-ONLINE-ONLY R6/R8).
 *
 * Phase 1 deletes the machinery that let a till write by itself: the durable
 * queue and its drainer, the leased number block, the counter grace window and
 * every local credential cache. A scan is what keeps those paths from coming
 * back one call site at a time, so it reads production source only — a test may
 * name a queue to assert nothing is written to it, and that is the check, not
 * the thing being banned.
 *
 * Two things stay on purpose, and both are named in the tests below: the queue
 * tables still exist in the schema so an upgrading till's leftover rows are
 * visible to the drain step of the migration, and the owner's offline policy
 * keys are still mirrored by the settings service because the central admin
 * still edits them. Neither may reach a write path.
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

describe("the till has no offline write path (T5.1)", () => {
  it("the queue, lease, grace and offline-credential modules are gone", () => {
    for (const rel of [
      "lib/sync/syncQueueService.ts",
      "lib/sync/offlineCapabilityGuard.ts",
      "lib/auth/offlineStaffVault.ts",
      "lib/auth/staffCryptoService.ts",
      "lib/auth/operatorAuthService.ts",
      "lib/auth/counterGraceService.ts",
    ]) {
      expect(existsSync(join(SRC, rel)), rel).toBe(false);
    }
  });

  it("no phase-1 source names an offline queue, lease or credential door", () => {
    const forbidden: Array<[string, RegExp]> = [
      ["syncQueueService", /syncQueueService/],
      ["offlineCapabilityGuard", /offlineCapabilityGuard/],
      ["offlineStaffVault", /offlineStaffVault/],
      ["staffCryptoService", /staffCryptoService/],
      ["operatorAuthService", /operatorAuthService/],
      ["counterGraceService", /counterGraceService/],
      ["takeLeasedNumber", /takeLeasedNumber/],
      ["an offline-cache endpoint", /offline-cache/],
    ];

    for (const [name, pattern] of forbidden) {
      expect(hits(pattern), name).toEqual([]);
    }
  });

  it("the queue tables survive as schema only — nothing writes a document into them", () => {
    // The schema, the reset list, the drift/read paths and the migration screen
    // may name the queues; no code may put a row in one.
    const readers = hits(/sync_queue|offline_durable_queue/).sort();
    expect(
      readers.every((rel) =>
        [
          "lib/db/mockSqlite.ts",
          "lib/db/sqliteStorage.ts",
          "lib/backup/backupService.ts",
          "lib/sync/deltaApply.ts",
          "lib/sync/syncDriftService.ts",
          "lib/sync/unsyncedGuard.ts",
          "lib/auth/storeRegistryService.ts",
          "lib/settings/companySettingsService.ts",
          "pages/DataMigrationPage.tsx",
        ].includes(rel)
      ),
      `unexpected queue reference: ${readers.join(", ")}`
    ).toBe(true);

    expect(hits(/INTO\s+(sync_queue|offline_durable_queue)/)).toEqual([]);
    expect(hits(/insertRecord\(\s*["'](sync_queue|offline_durable_queue)/)).toEqual([]);
  });

  it("the counter keeps no credential the server did not hand it", () => {
    expect(hits(/\$2y\$/)).toEqual([]);
    expect(hits(/counter_unlock_cache/)).toEqual(["lib/auth/counterLockingService.ts"]);
    expect(hits(/\bbcrypt\b|compareSync\(/)).toEqual([]);

    // The staff mirror's hash columns are written empty (ONL-008); a real value
    // anywhere in them means a cache came back.
    const source = read("lib/auth/staffAuthService.ts");
    for (const match of source.matchAll(/(password_hash|pin_hash):\s*([^,\n]+)/g)) {
      expect(match[2].trim(), match[0]).toBe('""');
    }
  });

  it("the owner's offline policy is mirrored, never applied at the till", () => {
    // W6/phase 2: the central admin still owns these keys, so the settings
    // mirror round-trips them. They must not reach a decision.
    expect(hits(/allow_offline_billing|offline_permissions|offlineGraceHours/)).toEqual([
      "lib/settings/companySettingsService.ts",
    ]);
    expect(hits(/hasOfflineCapability|isOfflineAllowed|graceWindow|renewGrace/)).toEqual([]);
  });
});
