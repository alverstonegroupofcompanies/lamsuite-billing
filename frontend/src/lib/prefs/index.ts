/**
 * T2.2 / P-NO-LOCAL-DATA R2 — the only thing this app leaves on the device.
 *
 * A preference is something the operator chose about using the machine: the theme,
 * the language, which columns the counter grid shows, which printer a bill goes to,
 * where the API lives. Everything else — bills, stock, parties, held carts — has
 * one home, and it is the server. So the whole persistent surface is this module,
 * and every key it writes carries `lamsuite_pref_`, which is what lets the upgrade
 * wipe (T7.4) and a support inspection (T8.4) state exactly what survives a counter.
 *
 * A key written before this CR is adopted on first read and deleted behind it, so a
 * till upgrading from 2.5.x keeps its settings without a migration step.
 */

export const PREF_PREFIX = "lamsuite_pref_";

/** Preference name → the storage keys 2.5.x wrote for it. */
const LEGACY_KEYS: Record<string, string[]> = {
  workspace_settings: ["lamsuite_workspace_settings"],
  locale: ["pos_locale"],
  custom_api_url: ["lamsuite_custom_api_url"],
  hub_ip: ["lamsuite_hub_ip"],
  hub_port: ["lamsuite_hub_port"],
  client_device_uuid: ["lamsuite_client_device_uuid"],
};

/** Scoped preferences carry a caller-supplied tail, so their legacy form is a prefix. */
const LEGACY_PREFIXES: Array<{ name: string; storage: string }> = [
  { name: "user_", storage: "lamsuite_user_prefs_" },
];

/** A name is a slug, never a path: that is what keeps every key inside the namespace. */
const VALID_NAME = /^[a-z0-9][a-z0-9_.:-]*$/;

function store(): Storage | null {
  try {
    if (typeof localStorage !== "undefined" && typeof localStorage.getItem === "function") {
      return localStorage;
    }
  } catch {
    // Private mode and a locked-down webview throw on access.
  }
  return null;
}

function keyFor(name: string): string {
  // A name that already carries the prefix would store a nested key, and `names()`
  // would report it as if the namespace were part of the preference.
  if (!VALID_NAME.test(name) || name.startsWith(PREF_PREFIX)) {
    throw new Error(`Not a preference name: ${name}`);
  }
  return `${PREF_PREFIX}${name}`;
}

/** Read the old key once, move it under the namespace, and never look again. */
function adopt(name: string): string | null {
  const storage = store();
  if (!storage) return null;

  const candidates = [
    ...(LEGACY_KEYS[name] ?? []),
    ...LEGACY_PREFIXES.filter((entry) => name.startsWith(entry.name)).map(
      (entry) => entry.storage + name.slice(entry.name.length)
    ),
  ];

  for (const legacy of candidates) {
    const value = storage.getItem(legacy);
    if (value === null) continue;
    storage.setItem(`${PREF_PREFIX}${name}`, value);
    storage.removeItem(legacy);
    return value;
  }
  return null;
}

export const prefs = {
  get(name: string): string | null {
    const key = keyFor(name);
    return store()?.getItem(key) ?? adopt(name);
  },

  set(name: string, value: string): void {
    const key = keyFor(name);
    try {
      store()?.setItem(key, value);
    } catch {
      // Out of quota or private mode: the caller keeps its own session copy.
    }
  },

  remove(name: string): void {
    const storage = store();
    storage?.removeItem(keyFor(name));
    for (const legacy of LEGACY_KEYS[name] ?? []) storage?.removeItem(legacy);
  },

  clearNonPrefKeys(): void {
    const storage = store();
    if (!storage) return;
    const toRemove: string[] = [];
    for (let i = 0; i < storage.length; i += 1) {
      const k = storage.key(i);
      if (k && !k.startsWith(PREF_PREFIX)) {
        toRemove.push(k);
      }
    }
    for (const k of toRemove) {
      storage.removeItem(k);
    }
  },

  getJSON<T>(name: string, fallback: T): T {
    const raw = this.get(name);
    if (raw === null) return fallback;
    try {
      return JSON.parse(raw) as T;
    } catch {
      return fallback;
    }
  },

  setJSON(name: string, value: unknown): void {
    this.set(name, JSON.stringify(value));
  },

  /** The preferences on the device — what an upgrade keeps and support lists. */
  names(): string[] {
    const storage = store();
    if (!storage) return [];

    const names: string[] = [];
    for (let i = 0; i < storage.length; i += 1) {
      const key = storage.key(i);
      if (key?.startsWith(PREF_PREFIX)) names.push(key.slice(PREF_PREFIX.length));
    }
    return names.sort();
  },
};
