import { useCallback, useEffect, useRef, useState } from "react";
import { productsStore } from "./productsStore";
import type { ProductItem } from "./productsStore";

export const PRODUCT_PAGE_SIZE = 100;

/** The most one request may ask for — the masters door's own ceiling. */
const MAX_REFRESH = 2000;
const SEARCH_DELAY_MS = 250;

/**
 * The products table's rows: the server's catalogue read a page at a time, with
 * the search box answered by the server over the whole of it — not by narrowing
 * whatever happens to be on screen.
 */
export function useProductPages(query: string) {
  const [term, setTerm] = useState(query.trim());
  const [rows, setRows] = useState<ProductItem[]>([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [version, setVersion] = useState(0);

  // Only the newest question's answer is shown.
  const asked = useRef(0);
  const busy = useRef(false);
  const shown = useRef({ term, count: 0 });

  useEffect(() => {
    const timer = setTimeout(() => setTerm(query.trim()), SEARCH_DELAY_MS);
    return () => clearTimeout(timer);
  }, [query]);

  const read = useCallback(async (q: string, page: number, pageSize: number, append: boolean) => {
    const ticket = ++asked.current;
    busy.current = true;
    setLoading(true);
    setError(null);
    try {
      const answer = await productsStore.getProductPage({ q, page, page_size: pageSize });
      if (ticket !== asked.current) return;
      setRows((held) => {
        const seen = new Set(append ? held.map((row) => row.id) : []);
        const next = append ? [...held, ...answer.rows.filter((row) => !seen.has(row.id))] : answer.rows;
        shown.current = { term: q, count: next.length };
        return next;
      });
      setTotal(answer.total);
    } catch (err: any) {
      if (ticket !== asked.current) return;
      setError(err?.message || "The server did not answer the product list");
    } finally {
      if (ticket === asked.current) {
        busy.current = false;
        setLoading(false);
      }
    }
  }, []);

  useEffect(() => {
    // A re-read of the same search keeps as many rows as were scrolled to, so
    // saving a product does not throw the operator back to the top.
    const kept = shown.current.term === term ? shown.current.count : 0;
    const size = Math.min(MAX_REFRESH, Math.max(1, Math.ceil(kept / PRODUCT_PAGE_SIZE)) * PRODUCT_PAGE_SIZE);
    void read(term, 1, size, false);
  }, [term, version, read]);

  const hasMore = rows.length < total;

  const loadMore = useCallback(() => {
    if (busy.current || !hasMore) return;
    const page = Math.floor(shown.current.count / PRODUCT_PAGE_SIZE) + 1;
    void read(shown.current.term, page, PRODUCT_PAGE_SIZE, true);
  }, [hasMore, read]);

  const refresh = useCallback(() => setVersion((v) => v + 1), []);

  const remove = useCallback((id: string) => {
    shown.current.count = Math.max(0, shown.current.count - 1);
    setRows((held) => held.filter((row) => row.id !== id));
    setTotal((count) => Math.max(0, count - 1));
  }, []);

  return { rows, total, term, loading, error, hasMore, loadMore, refresh, remove };
}
