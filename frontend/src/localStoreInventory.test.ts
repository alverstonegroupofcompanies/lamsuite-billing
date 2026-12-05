import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * T2.2 / P-NO-LOCAL-DATA R2 — the inventory of this device.
 *
 * Under the online-only model the only durable things are a preference and the
 * device's own token, so the upgrade wipe (T7.4) and the disk inspection (T8.4)
 * both need one answer: what is on this disk and why. This table is that answer,
 * and it is deliberately exact in both directions — a new key fails the scan, and
 * so does a listed key that has quietly stopped being written, because an entry
 * nobody can point at is a key nobody remembers to delete.
 *
 * A key is counted when it reaches a device store: it is the literal argument of a
 * set/get/removeItem call in a file that touches one, or it is held in a constant
 * that such a call uses. `lamsuite_*` written to a download filename, or a preset id
 * that merely looks like a key, is not on the disk and is not listed.
 */

const SRC = new URL("./", import.meta.url).pathname;

type Entry = { what: string; task: string };

/** Key (or key family, when written with an interpolated tail) → why it is there. */
const ON_DEVICE: Record<string, Entry> = {
  // The shell and the store this till answers to — the server knows both.
  lamsuite_active_store_id: { what: "which store this till is serving", task: "T3.10" },
  lamsuite_stores_registry: { what: "the stores this device has been set up for", task: "T3.10" },
  lamsuite_last_applied_reset_: { what: "the last catalog reset applied, per store", task: "T3.10" },
  lamsuite_last_applied_reset_event_: { what: "the reset event id behind that apply", task: "T3.10" },

  // Who is signed in at the counter — T2.7 makes the server the only answer, and these
  // two only survive as the wipe that clears what 2.5.x left.
  active_staff_session: { what: "the staff member signed in at this counter, until the wipe clears it", task: "T2.7" },
  staff_token: { what: "that staff member's bearer token, until the wipe clears it", task: "T2.7" },
  lamsuite_vault_: { what: "the mock shell's stand-in for the OS vault, holding the store's device profile", task: "T3.10" },

  // The local database, which has no replacement: the server is the read model.
  lamsuite_tbl_: { what: "a table's rows, per store — the local database", task: "T4.2" },

  // Offline machinery: the feed cursor, the LAN hub, the nightly backup.
  lamsuite_invoice_poll_watermark: { what: "how far the till has read the change feed", task: "T4.1" },
  lamsuite_lan_adapter_ip: { what: "which network card the LAN hub bound", task: "T4.1" },
  lamsuite_lan_server_config: { what: "the LAN server this device hosts", task: "T4.1" },
  lamsuite_last_auto_backup_date: { what: "when the nightly device backup last ran", task: "T4.1" },

  // Grid and print layouts — preferences, but owned by the screen that draws them.
  lamsuite_counter_columns: { what: "the counter grid's column layout", task: "T3.8" },
  lamsuite_counter_header_fields: { what: "which header fields the counter bill shows", task: "T3.8" },
  lamsuite_purchase_columns: { what: "the purchase grid's column layout", task: "T3.8" },
  lamsuite_purchase_header_fields: { what: "which header fields the purchase bill shows", task: "T3.8" },
  lamsuite_named_print_templates: { what: "the operator's saved print templates", task: "T3.8" },
  lamsuite_last_save_pdf_folder: { what: "the folder a PDF was last saved into", task: "T3.8" },
  lamsuite_updater_config: { what: "where the shell looks for its own updates", task: "T3.8" },
  lamsuite_updater_diagnostics: { what: "the updater's last few attempts", task: "T3.8" },
  print_preview_fullscreen: { what: "whether print preview was last shown full screen", task: "T3.8" },
  lamsuite_print_fmt_: { what: "the print format chosen for a store at the counter", task: "T3.2" },
  lamsuite_report_cols_: { what: "which columns a report shows", task: "T3.7" },
  lamsuite_report_favorites: { what: "pinned reports", task: "T3.7" },
  lamsuite_report_recents: { what: "the reports this operator opened last", task: "T3.7" },

  // Screens that still keep server answers on the device.
  lamsuite_invoice_approval_: { what: "an approval grant issued on this device", task: "T3.3" },
  lamsuite_mapping_: { what: "a saved import column mapping", task: "T3.9" },
};

/** Names 2.5.x used for settings. After T2.2 they are only ever read once, inside lib/prefs. */
const RETIRED_NAMES = [
  "lamsuite_workspace_settings",
  "pos_locale",
  "lamsuite_custom_api_url",
  "lamsuite_hub_ip",
  "lamsuite_hub_port",
  "lamsuite_user_prefs_",
];

/** Files whose settings T2.2 moved onto lib/prefs, so they may not touch a store themselves. */
const PREF_OWNERS = [
  "config/env.ts",
  "lib/i18n/I18nContext.tsx",
  "lib/settings/workspaceThemeService.ts",
  "lib/settings/userPreferencesService.ts",
];

const STORE = /localStorage|sessionStorage|indexedDB/;
const CALL_WITH_LITERAL = /\.(?:setItem|getItem|removeItem)\(\s*(["'`])((?:[^"'`]|\\.)*)\1/g;
const CALL_WITH_IDENT = /\.(?:setItem|getItem|removeItem)\(\s*([A-Za-z0-9_$.]+)\s*[,)]/g;
const KEY_DECLARATION = /\b(?:const|let|var)\s+([A-Za-z0-9_$]+)\s*=\s*(["'`])((?:lamsuite_|pos_)[^"'`]*)\2/g;

function productionFiles(): string[] {
  const out: string[] = [];
  const walk = (dir: string): void => {
    for (const name of readdirSync(dir)) {
      const full = join(dir, name);
      if (statSync(full).isDirectory()) walk(full);
      else if (/\.tsx?$/.test(full) && !/.(test|spec).tsx?$/.test(full)) out.push(relative(SRC, full));
    }
  };
  walk(SRC);
  return out;
}

const FILES = productionFiles();

function read(rel: string): string {
  return readFileSync(join(SRC, rel), "utf8");
}

/** Every key this build writes somewhere on the device, outside lib/prefs. */
function deviceKeys(): Map<string, string[]> {
  const found = new Map<string, Set<string>>();
  const note = (key: string, rel: string): void => {
    const set = found.get(key) ?? new Set<string>();
    set.add(rel);
    found.set(key, set);
  };

  for (const rel of FILES) {
    if (rel.startsWith("lib/prefs/")) continue;
    const text = read(rel);
    if (!STORE.test(text)) continue;

    const usedAsArg = new Set<string>();
    for (const match of text.matchAll(CALL_WITH_IDENT)) usedAsArg.add(match[1]);

    for (const match of text.matchAll(CALL_WITH_LITERAL)) {
      const staticPart = match[2].split("${")[0];
      if (staticPart) note(staticPart, rel);
    }
    for (const match of text.matchAll(KEY_DECLARATION)) {
      const staticPart = match[3].split("${")[0];
      const isKeyHolder = usedAsArg.has(match[1]) || /KEY|PREFIX|STORAGE|STORE/i.test(match[1]);
      if (staticPart && isKeyHolder) note(staticPart, rel);
    }
  }

  return new Map([...found].map(([key, set]) => [key, [...set].sort()]));
}

function assertOnlyFound(actual: Set<string>, allowed: string[], label: string): void {
  const extra = [...actual].filter((item) => !allowed.includes(item)).sort();
  const missing = allowed.filter((item) => !actual.has(item)).sort();
  expect({ label, extra, missing }, label).toEqual({ label, extra: [], missing: [] });
}

describe("what this device holds (R2)", () => {
  it("writes no key that the inventory does not name", () => {
    const keys = deviceKeys();
    expect(keys.size, "the scanner found almost nothing — it is broken, not clean").toBeGreaterThan(20);
    assertOnlyFound(new Set(keys.keys()), Object.keys(ON_DEVICE), "on-device keys");
  });

  it("names no key the build has stopped writing", () => {
    const keys = deviceKeys();
    for (const [key, entry] of Object.entries(ON_DEVICE)) {
      expect(keys.has(key), `${key} is listed but no longer written — retire the row too`).toBe(true);
      expect(entry.what.length, `${key} needs a reason`).toBeGreaterThan(8);
      expect(entry.task, `${key} needs the task that takes it off the device`).toMatch(/^T\d\.\d+$/);
    }
  });

  it("keeps the preference namespace to lib/prefs", () => {
    const minters = FILES.filter((rel) => !rel.startsWith("lib/prefs/") && read(rel).includes("lamsuite_pref_"));
    expect(minters).toEqual([]);
  });

  it("retires the names 2.5.x used, outside the module that adopts them", () => {
    for (const rel of FILES) {
      if (rel.startsWith("lib/prefs/")) continue;
      const text = read(rel);
      const hit = RETIRED_NAMES.filter((name) => text.includes(name));
      expect(hit, `${rel} still names ${hit.join(", ")}`).toEqual([]);
    }
  });
});

describe("the settings T2.2 moved (lib/prefs is their only store)", () => {
  it("reaches the device through lib/prefs and nothing else", () => {
    const importsPrefs = /from\s+["'][^"']*prefs["']/;
    for (const rel of PREF_OWNERS) {
      const text = read(rel);
      expect(importsPrefs.test(text), `${rel} must read its settings through prefs`).toBe(true);
      expect(STORE.test(text), `${rel} still touches a device store directly`).toBe(false);
    }
  });

  it("keeps a preference name inside the slug rule the module enforces", () => {
    const prefsSource = read("lib/prefs/index.ts");
    const names = [...prefsSource.matchAll(/^\s{2}([a-z0-9_]+): \[/gm)].map((m) => m[1]);
    const VALID = /^[a-z0-9][a-z0-9_.:-]*$/;
    expect(names.length).toBeGreaterThan(3);
    expect(names.filter((name) => !VALID.test(name))).toEqual([]);
  });
});
