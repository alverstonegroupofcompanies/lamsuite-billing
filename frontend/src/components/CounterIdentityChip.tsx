import React from "react";
import { Monitor } from "lucide-react";

export interface CounterIdentityChipProps {
  counterName?: string | null;
  counterCode?: string | null;
  fallbackName?: string;
}

/**
 * The till's own identity. When no counter has been assigned, the chip must say
 * so: borrowing another counter's code makes a C02 machine claim to be C01.
 */
export const CounterIdentityChip: React.FC<CounterIdentityChipProps> = ({
  counterName,
  counterCode,
  fallbackName = "Counter",
}) => {
  const name = counterName?.trim() || fallbackName;
  const code = counterCode?.trim().toUpperCase();

  return (
    <div
      title={
        code
          ? "This counter's screens are set by the store owner"
          : "This till has no counter code yet — ask the store owner to assign one"
      }
      className="flex h-7 items-center gap-1.5 rounded px-2 text-sm"
    >
      <Monitor aria-hidden="true" className="h-4 w-4 text-ink-3" />
      <span className="max-w-[140px] truncate whitespace-nowrap font-medium text-ink">{name}</span>
      {code ? (
        <span className="rounded border border-line bg-surface-subtle px-1 text-xs font-medium uppercase text-ink-2">
          {code}
        </span>
      ) : (
        <span className="rounded border border-warn-line bg-warn-bg px-1 text-xs font-medium uppercase text-warn">
          No counter code
        </span>
      )}
    </div>
  );
};
