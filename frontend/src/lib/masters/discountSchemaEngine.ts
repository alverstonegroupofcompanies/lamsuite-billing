import { storeToday } from "../dateTimeUtils";
import {
  createLookup,
  deleteLookup,
  listLookups,
  masterWriteKey,
  updateLookup,
  type ServerLookup,
} from "../data/serverMasters";

/**
 * T3.1 — an offer the store runs is a store master, not a setting on this till.
 *
 * A discount rule used to live in the device's `master_lookups` table, so a rule
 * written at counter one did not price a cart at counter two until the next pull.
 * Rules are filed on the lookup door now (`type: discount_schema`, the rule id in
 * `code`), which is the same table the charge heads and units live in and the same
 * door the panel edits.
 */
const RULE_TYPE = "discount_schema";

export interface DiscountSchema {
  id: string;
  name: string;
  isActive: boolean;
  discountType: "percent" | "amount" | "buy_x_get_y";
  value: number; // percentage or fixed amount
  buyQty?: number;
  getQty?: number;
  productId?: string;
  categoryId?: string;
  quantityMin?: number;
  startDate?: string; // YYYY-MM-DD
  endDate?: string; // YYYY-MM-DD
}

export interface DiscountRule {
  rule_id: string;
  name: string;
  rule_type: "percentage" | "buy_x_get_y" | "customer_type";
  discount_percent: number;
  min_quantity?: number;
  free_quantity?: number;
  is_active: boolean;
}

export interface CartLineItem {
  productId: string;
  categoryId?: string;
  qty: number;
  unitPrice: number;
  discountPercent: number;
  discountAmount: number;
  discountManual?: boolean;
}

/** The server's json column arrives parsed; an older row stored the string. */
function asConfig(config: unknown): Record<string, unknown> {
  if (typeof config === "string") {
    try {
      const parsed = JSON.parse(config) as unknown;
      return parsed && typeof parsed === "object" ? (parsed as Record<string, unknown>) : {};
    } catch {
      return {};
    }
  }
  return config && typeof config === "object" ? (config as Record<string, unknown>) : {};
}

function isActiveFlag(value: unknown): boolean {
  return value === true || value === 1 || value === "1";
}

export class DiscountSchemaEngine {
  private activeRules: DiscountRule[] = [
    {
      rule_id: "rule_def_01",
      name: "Default Wholesale 5%",
      rule_type: "percentage",
      discount_percent: 5,
      min_quantity: 1,
      is_active: true,
    },
  ];

  /** The rule as the store's lookup row carries it. */
  private payload(rule: DiscountRule): Record<string, unknown> {
    return {
      type: RULE_TYPE,
      code: rule.rule_id,
      name: rule.name,
      config: {
        rule_type: rule.rule_type,
        discount_percent: rule.discount_percent,
        min_quantity: rule.min_quantity,
        free_quantity: rule.free_quantity,
      },
      is_active: rule.is_active,
    };
  }

  /**
   * The rule is the store's, so the door authors it and the copy this till applies
   * is folded in afterwards. A refused save leaves the till pricing as it did.
   */
  async registerRule(rule: DiscountRule): Promise<void> {
    const stored = (await listLookups(RULE_TYPE)).find(
      (row) => String(row.code ?? row.id) === rule.rule_id,
    );

    if (stored) await updateLookup(stored.id, this.payload(rule), { key: masterWriteKey("lookup") });
    else await createLookup(this.payload(rule), { key: masterWriteKey("lookup") });

    const existingIdx = this.activeRules.findIndex((r) => r.rule_id === rule.rule_id);
    if (existingIdx >= 0) {
      this.activeRules[existingIdx] = rule;
    } else {
      this.activeRules.push(rule);
    }
  }

  async deleteRule(ruleId: string): Promise<void> {
    const stored = (await listLookups(RULE_TYPE)).find(
      (row) => String(row.code ?? row.id) === ruleId,
    );
    if (stored) await deleteLookup(stored.id, { key: masterWriteKey("lookup") });

    this.activeRules = this.activeRules.filter((r) => r.rule_id !== ruleId);
  }

  /**
   * The store's rules as the server holds them. A read that fails leaves the list
   * this till is already pricing with rather than emptying the screen.
   */
  async loadRules(): Promise<DiscountRule[]> {
    let rows: ServerLookup[];
    try {
      rows = await listLookups(RULE_TYPE);
    } catch {
      return this.getAllRules();
    }

    for (const row of rows) {
      const config = asConfig(row.config);
      const rule: DiscountRule = {
        rule_id: String(row.code ?? row.id),
        name: String(row.name ?? ""),
        rule_type: (config.rule_type || "percentage") as DiscountRule["rule_type"],
        discount_percent: Number(config.discount_percent ?? 0),
        min_quantity: Number(config.min_quantity ?? 1),
        free_quantity: Number(config.free_quantity ?? 0),
        is_active: isActiveFlag(row.is_active),
      };

      const idx = this.activeRules.findIndex((ar) => ar.rule_id === rule.rule_id);
      if (idx >= 0) {
        this.activeRules[idx] = rule;
      } else {
        this.activeRules.push(rule);
      }
    }

    return this.getAllRules();
  }

  getAllRules(): DiscountRule[] {
    return [...this.activeRules];
  }

  evaluateLineDiscount(
    line: CartLineItem,
    schemas: DiscountSchema[],
    currentDateYmd: string = storeToday()
  ): { discountPercent: number; discountAmount: number; appliedSchemaId?: string } {
    // If the cashier manually altered the discount, auto-schemas MUST NOT overwrite it
    if (line.discountManual) {
      return {
        discountPercent: line.discountPercent,
        discountAmount: line.discountAmount,
      };
    }

    const gross = line.qty * line.unitPrice;
    if (gross <= 0) return { discountPercent: 0, discountAmount: 0 };

    for (const s of schemas) {
      if (!s.isActive) continue;

      // Date window check
      if (s.startDate && currentDateYmd < s.startDate) continue;
      if (s.endDate && currentDateYmd > s.endDate) continue;

      // Product or Category target check
      if (s.productId && s.productId !== line.productId) continue;
      if (s.categoryId && s.categoryId !== line.categoryId) continue;

      // Minimum quantity threshold
      if (s.quantityMin && line.qty < s.quantityMin) continue;

      // Evaluate discount rule
      if (s.discountType === "percent") {
        const percent = Math.min(100, Math.max(0, s.value));
        const amount = Math.round((gross * (percent / 100) + Number.EPSILON) * 100) / 100;
        return { discountPercent: percent, discountAmount: amount, appliedSchemaId: s.id };
      }

      if (s.discountType === "amount") {
        const amount = Math.min(gross, Math.max(0, s.value));
        const percent = Math.round(((amount / gross) * 100 + Number.EPSILON) * 100) / 100;
        return { discountPercent: percent, discountAmount: amount, appliedSchemaId: s.id };
      }

      if (s.discountType === "buy_x_get_y" && s.buyQty && s.getQty) {
        const setSize = s.buyQty + s.getQty;
        const completeSets = Math.floor(line.qty / setSize);
        if (completeSets > 0) {
          const freeUnits = completeSets * s.getQty;
          const freeAmount = freeUnits * line.unitPrice;
          const percent = Math.round(((freeAmount / gross) * 100 + Number.EPSILON) * 100) / 100;
          return { discountPercent: percent, discountAmount: freeAmount, appliedSchemaId: s.id };
        }
      }
    }

    return { discountPercent: 0, discountAmount: 0 };
  }
}

export const discountSchemaEngine = new DiscountSchemaEngine();
