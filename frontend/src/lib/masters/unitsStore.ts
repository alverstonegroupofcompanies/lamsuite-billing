import {
  createLookup,
  deleteLookup,
  listLookups,
  lookupReferences,
  masterWriteKey,
  resetLookups,
  updateLookup,
  type ServerLookup,
} from "../data/serverMasters";
export { LookupInUse } from "../data/serverMasters";

export interface UnitMaster {
  id: string;
  type: "unit";
  name: string;
  symbol: string;
  precision?: number;
  is_active: boolean;
  store_id?: string;
}

/**
 * The set the server seeds a store with (UnitDefaultsService). The till does not
 * seed anything — it is here so a screen can name the defaults it expects back.
 */
export const DEFAULT_UNITS: Omit<UnitMaster, "id" | "type">[] = [
  { name: "Strip", symbol: "STP", precision: 0, is_active: true },
  { name: "Tablet", symbol: "TAB", precision: 0, is_active: true },
  { name: "Tabs", symbol: "TAB", precision: 0, is_active: true },
  { name: "Capsule", symbol: "CAP", precision: 0, is_active: true },
  { name: "Bottle", symbol: "BTL", precision: 0, is_active: true },
  { name: "Box", symbol: "BOX", precision: 0, is_active: true },
  { name: "Pack", symbol: "PAC", precision: 0, is_active: true },
  { name: "Piece", symbol: "PCS", precision: 0, is_active: true },
  { name: "Pcs", symbol: "PCS", precision: 0, is_active: true },
  { name: "Kilogram", symbol: "KGS", precision: 3, is_active: true },
  { name: "Gram", symbol: "GMS", precision: 3, is_active: true },
  { name: "Litre", symbol: "LTR", precision: 2, is_active: true },
  { name: "Millilitre", symbol: "ML", precision: 2, is_active: true },
  { name: "Carton", symbol: "CTN", precision: 0, is_active: true },
  { name: "Jar", symbol: "JAR", precision: 0, is_active: true },
  { name: "Case", symbol: "CAS", precision: 0, is_active: true },
  { name: "Set", symbol: "SET", precision: 0, is_active: true },
];

/** The server keeps the symbol in `code` and the decimals under `config`. */
function toUnit(row: ServerLookup): UnitMaster {
  const precision = Number((row.config as Record<string, unknown> | null | undefined)?.precision ?? 0);

  return {
    id: String(row.id),
    type: "unit",
    name: String(row.name || "").trim(),
    symbol: String(row.code || row.name || "").trim().toUpperCase(),
    precision: Number.isFinite(precision) ? Math.max(0, precision) : 0,
    is_active: row.is_active === true || (row.is_active as unknown) === 1,
    store_id: row.store_id === undefined || row.store_id === null ? undefined : String(row.store_id),
  };
}

export class UnitsStore {
  /**
   * The store's units, read from the server. A store with no unit rows is seeded
   * by the server on this same read, so a new store can bill on its first start.
   */
  async getAllUnits(force = false): Promise<UnitMaster[]> {
    const rows = await listLookups("unit", { force });
    return rows.map(toUnit);
  }

  /**
   * Ask the server for the store's units. The default set is the server's to
   * create; a till that wrote its own would hold units nobody else can see.
   */
  async seedDefaultsIfEmpty(): Promise<UnitMaster[]> {
    return this.getAllUnits(true);
  }

  /** Restore the store's default unit set; the server decides what is unused. */
  async resetToDefaults(): Promise<{ seeded: string[]; removed: string[]; kept: string[] }> {
    return resetLookups("unit", { key: masterWriteKey("reset_units") });
  }

  async getUnitById(id: string): Promise<UnitMaster | null> {
    if (!id) return null;
    const units = await this.getAllUnits();
    return units.find((u) => u.id === String(id)) || null;
  }

  /**
   * Find unit by name or symbol (case-insensitive)
   */
  async findUnitByNameOrSymbol(query: string): Promise<UnitMaster | null> {
    if (!query || !query.trim()) return null;
    const clean = query.trim().toLowerCase();
    const units = await this.getAllUnits();
    return (
      units.find(
        (u) =>
          u.name.toLowerCase() === clean ||
          u.symbol.toLowerCase() === clean
      ) || null
    );
  }

  /**
   * Products that still name this unit, and the units that could take them — the
   * server's own guard lists, so the screen sees what the delete would see.
   */
  async getUnitReferences(unitId: string): Promise<string[]> {
    const { references } = await lookupReferences(unitId);
    return references.map((r) => String(r));
  }

  /**
   * Move every product naming this unit onto the replacement and delete it, in the
   * server's one guarded write. `unit_id`, `unit_name` and `sub_unit_name` all move,
   * so nothing keeps printing the deleted unit on a bill.
   */
  async reassignUnit(fromUnitId: string, toUnitId: string): Promise<number> {
    if (String(fromUnitId) === String(toUnitId)) {
      throw new Error("Choose a different replacement unit");
    }

    return deleteLookup(fromUnitId, {
      reassignTo: toUnitId,
      key: masterWriteKey(`reassign_unit_${fromUnitId}`),
    });
  }

  /**
   * Ensure a unit exists in the store's master; creates it on the server if not.
   */
  async ensureUnitExists(
    name: string,
    defaultSymbol?: string,
    precision = 0
  ): Promise<UnitMaster> {
    const trimmedName = name.trim();
    if (!trimmedName) {
      throw new Error("Unit name cannot be empty");
    }

    const existing = await this.findUnitByNameOrSymbol(trimmedName);
    if (existing) {
      return existing;
    }

    // Generate symbol from name if not provided (e.g. "Strip" -> "STP", "Bottle" -> "BTL", or first 4 chars)
    const symbol = (
      defaultSymbol ||
      trimmedName.replace(/[^a-zA-Z0-9]/g, "").slice(0, 4)
    ).toUpperCase();

    return this.upsertUnit({ name: trimmedName, symbol: symbol || "UNT", precision });
  }

  /** A new unit is the server's row; an edit is its `PUT`. */
  async upsertUnit(unit: Partial<UnitMaster> & { name: string }): Promise<UnitMaster> {
    const name = unit.name.trim();
    if (!name) throw new Error("Unit name is required");

    const symbol = (unit.symbol || name.replace(/[^a-zA-Z0-9]/g, "").slice(0, 4)).toUpperCase();
    const precision = Math.max(0, Number(unit.precision ?? 0));
    const is_active = unit.is_active !== false;
    const payload = { type: "unit", name, code: symbol, config: { precision }, is_active };

    const reply = unit.id
      ? await updateLookup(unit.id, payload, { key: masterWriteKey(`unit_${unit.id}`) })
      : await createLookup(payload, { key: masterWriteKey("unit") });

    const saved = (reply.raw ?? {}) as Record<string, unknown>;

    return toUnit({
      id: reply.id,
      type: "unit",
      name: String(saved.name ?? name),
      code: (saved.code ?? symbol) as string,
      config: (saved.config ?? { precision }) as Record<string, unknown>,
      is_active: saved.is_active === undefined ? is_active : Boolean(saved.is_active),
      store_id: saved.store_id as string | number | null | undefined,
    });
  }

  /**
   * Delete a unit. An assigned one throws `LookupInUse` carrying the products and
   * the replacements — the operator chooses, and `reassignUnit` completes it.
   */
  async deleteUnit(id: string): Promise<boolean> {
    await deleteLookup(id, { key: masterWriteKey(`del_unit_${id}`) });
    return true;
  }
}

export const unitsStore = new UnitsStore();
