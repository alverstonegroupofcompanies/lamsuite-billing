import React, { useEffect, useState } from "react";
import { Combobox, type SelectOption } from "./ui/Select";
import { productsStore } from "../lib/masters/productsStore";

/** Narrows the batch register to one product, found by typing rather than listed whole. */
export const BatchProductFilter: React.FC<{ value: string; onChange: (productId: string) => void }> = ({ value, onChange }) => {
  const [query, setQuery] = useState("");
  const [options, setOptions] = useState<SelectOption[]>([]);

  // Coming back to the tab with a product still chosen: name it again.
  useEffect(() => {
    if (!value) return;
    void productsStore.getProductById(value).then((p) => setQuery((held) => held || p?.name || ""));
  }, []);

  useEffect(() => {
    // The box shows the chosen product's name; that is not a new search.
    if (value) return;
    let current = true;
    const timer = setTimeout(() => {
      void productsStore
        .searchProducts(query)
        .then((found) => {
          if (current) setOptions(found.slice(0, 25).map((p) => ({ value: String(p.id), label: p.name })));
        })
        .catch(() => {
          if (current) setOptions([]);
        });
    }, 150);
    return () => {
      current = false;
      clearTimeout(timer);
    };
  }, [query, value]);

  return (
    <Combobox
      aria-label="Filter batches by product"
      className="w-64"
      size="sm"
      value={value || null}
      query={query}
      onQueryChange={setQuery}
      onChange={(id) => onChange(id ?? "")}
      options={options}
      filterLocally={false}
      placeholder="All products"
      emptyText={query.trim() ? "No products match" : "Type a product name"}
    />
  );
};
