import { useEffect } from "react";

/**
 * Alt+1 … Alt+9 select the matching tab. Skips while a dialog is open (the
 * dialog's own keys win) and leaves Alt+digit alone when `enabled` is false,
 * e.g. on screens where the central key map already owns those chords.
 */
export function useAltDigitTabs<T extends string>(
  tabIds: ReadonlyArray<T>,
  onChange: (id: T) => void,
  { enabled = true }: { enabled?: boolean } = {},
): void {
  useEffect(() => {
    if (!enabled) return;
    const onKey = (e: KeyboardEvent) => {
      if (!e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
      // e.code survives keyboard layouts and macOS Option-key symbols.
      const m = /^Digit([1-9])$/.exec(e.code);
      if (!m) return;
      if (document.querySelector('[data-modal-layer="true"], [aria-modal="true"]')) return;
      const id = tabIds[Number(m[1]) - 1];
      if (id === undefined) return;
      e.preventDefault();
      onChange(id);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [tabIds, onChange, enabled]);
}
