/**
 * Matches the names a sheet uses ("PONDS PINK LILLY 80 GM", "ALVERSTONE DRUG HOUSE") to the rows
 * the store already holds. A sheet is typed by hand, so the same product turns up as "SEBA MED" and
 * "SEB MED"; this never decides silently on a doubtful pair — it ranks, and the person confirms.
 */
export interface Named {
  id: string | number;
  name: string;
}

export interface Match<T extends Named> {
  item: T;
  /** 0..1 — 1 means the names are identical once spelling noise is removed. */
  score: number;
}

/** Scores at or above this are taken as the same item without asking. */
export const AUTO_MATCH = 0.92;
/** Scores at or above this are offered as a suggestion for the person to confirm. */
export const SUGGEST_MATCH = 0.55;

export function normName(raw: string): string {
  return String(raw ?? "")
    .toLowerCase()
    .replace(/&/g, " and ")
    .replace(/(\d)\s*(gms?|grams?|g)\b/g, "$1 g")
    .replace(/(\d)\s*(mls?|ml)\b/g, "$1 ml")
    .replace(/(\d)\s*(kgs?)\b/g, "$1 kg")
    .replace(/(\d)\s*(ltrs?|litres?|liters?|l)\b/g, "$1 l")
    .replace(/(\d)\s*(pcs?|pieces?|units?|u|s|nos?|pack|pcs)\b/g, "$1 u")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

function tokens(norm: string): string[] {
  return norm.split(" ").filter(Boolean);
}

function diceScore(a: string[], b: string[]): number {
  if (a.length === 0 || b.length === 0) return 0;
  const counts = new Map<string, number>();
  for (const t of b) counts.set(t, (counts.get(t) ?? 0) + 1);
  let common = 0;
  for (const t of a) {
    const left = counts.get(t) ?? 0;
    if (left > 0) {
      common += 1;
      counts.set(t, left - 1);
    }
  }
  return (2 * common) / (a.length + b.length);
}

/** Two near-identical names that carry different sizes (80 g vs 200 g) are different products. */
function numbersDiffer(a: string[], b: string[]): boolean {
  const na = a.filter((t) => /\d/.test(t)).sort().join(",");
  const nb = b.filter((t) => /\d/.test(t)).sort().join(",");
  return na !== nb;
}

export function similarity(aName: string, bName: string): number {
  const a = normName(aName);
  const b = normName(bName);
  if (!a || !b) return 0;
  if (a === b) return 1;
  const ta = tokens(a);
  const tb = tokens(b);
  let score = diceScore(ta, tb);
  // A one-word-off spelling ("SEB" for "SEBA") still counts for most of a token.
  if (score < 0.9) {
    const partial = ta.filter((t) => t.length > 3 && tb.some((u) => u.length > 3 && (u.startsWith(t) || t.startsWith(u)))).length;
    score = Math.max(score, (2 * Math.min(partial, ta.length, tb.length)) / (ta.length + tb.length) * 0.9);
  }
  if (numbersDiffer(ta, tb)) score *= 0.75;
  return Math.min(1, score);
}

export class NameIndex<T extends Named> {
  private readonly rows: Array<{ item: T; norm: string; tokens: string[] }> = [];
  private readonly byNorm = new Map<string, T>();
  private readonly postings = new Map<string, number[]>();

  constructor(items: T[]) {
    for (const item of items) {
      const norm = normName(item.name);
      if (!norm) continue;
      const at = this.rows.length;
      const toks = tokens(norm);
      this.rows.push({ item, norm, tokens: toks });
      if (!this.byNorm.has(norm)) this.byNorm.set(norm, item);
      for (const t of new Set(toks)) {
        const list = this.postings.get(t);
        if (list) list.push(at);
        else this.postings.set(t, [at]);
      }
    }
  }

  get size(): number {
    return this.rows.length;
  }

  /** The best few candidates, best first. */
  rank(name: string, limit = 5): Match<T>[] {
    const norm = normName(name);
    if (!norm) return [];
    const exact = this.byNorm.get(norm);
    if (exact) return [{ item: exact, score: 1 }];

    const qTokens = tokens(norm);
    const candidates = new Set<number>();
    for (const t of new Set(qTokens)) {
      const list = this.postings.get(t);
      // A word every second product carries ("pack") tells nothing about which one is meant.
      if (list && list.length <= 600) for (const at of list) candidates.add(at);
    }
    if (candidates.size === 0) {
      for (const t of new Set(qTokens)) {
        if (t.length < 4) continue;
        for (const [word, list] of this.postings) {
          if (word.length > 3 && (word.startsWith(t) || t.startsWith(word)) && list.length <= 600) for (const at of list) candidates.add(at);
        }
      }
    }

    const scored: Match<T>[] = [];
    for (const at of candidates) {
      const row = this.rows[at];
      const score = similarity(norm, row.norm);
      if (score >= SUGGEST_MATCH * 0.8) scored.push({ item: row.item, score });
    }
    return scored.sort((a, b) => b.score - a.score).slice(0, limit);
  }
}
