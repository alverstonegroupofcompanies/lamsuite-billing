import { prefs } from "../prefs";

export type UserPreferences = Record<string, unknown>;

const memoryStore = new Map<string, UserPreferences>();

const prefName = (scopeKey: string): string => `user_${scopeKey}`;

function readLocal(key: string): UserPreferences {
  return prefs.getJSON<UserPreferences | null>(prefName(key), null) ?? memoryStore.get(key) ?? {};
}

function writeLocal(key: string, next: UserPreferences): void {
  memoryStore.set(key, next);
  prefs.setJSON(prefName(key), next);
}

/**
 * UI preferences, one set per caller.
 *
 * B8b: `/api/me/preferences` answers for a person, and nobody signs in at the
 * till, so what the till remembers is kept on the till and keyed by the caller
 * that remembers it — a counter today (`cntr_<id>`), a person wherever a person
 * still signs in. The server stays authoritative for anything a person owns.
 */
export class UserPreferencesService {
  private cache = new Map<string, UserPreferences>();

  get(scopeKey: string): UserPreferences {
    if (!scopeKey) return {};
    const cached = this.cache.get(scopeKey);
    if (cached) return cached;
    const local = readLocal(scopeKey);
    this.cache.set(scopeKey, local);
    return local;
  }

  async load(scopeKey: string): Promise<UserPreferences> {
    return this.get(scopeKey);
  }

  async set(scopeKey: string, key: string, value: unknown): Promise<UserPreferences> {
    return this.setMany(scopeKey, { [key]: value });
  }

  async setMany(scopeKey: string, patch: UserPreferences): Promise<UserPreferences> {
    const next = { ...this.get(scopeKey), ...patch };
    this.cache.set(scopeKey, next);
    writeLocal(scopeKey, next);
    return next;
  }

  clearCache(): void {
    this.cache.clear();
  }
}

export const userPreferencesService = new UserPreferencesService();
