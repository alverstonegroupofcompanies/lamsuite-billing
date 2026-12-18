import React from "react";

export interface DocumentNumberBadgeProps {
  savedNumber?: string | null;
  nextNumber?: string | null;
  label?: string;
}

/**
 * The number on the printed paper is the number that was saved. The counter's
 * preview of the next number is a hint for the following bill, never the bill
 * in hand — showing only the preview makes the till read one number ahead.
 */
export const DocumentNumberBadge: React.FC<DocumentNumberBadgeProps> = ({
  savedNumber,
  nextNumber,
  label = "Invoice No",
}) => {
  const saved = savedNumber?.trim();
  const next = nextNumber?.trim();

  return (
    <div className="leading-tight">
      <span className="text-xs font-semibold text-ink-2 ">
        {label}
      </span>
      {saved ? (
        <p
          className="text-xs font-semibold font-mono text-accent"
          title="The number saved on the last bill from this till"
        >
          {saved}
        </p>
      ) : (
        <p className="text-xs font-mono text-ink-2" title="No bill has been saved from this till yet">
          &mdash;
        </p>
      )}
      {next && (
        <p className="text-xs font-mono text-ink-3" title="The number this till will use next">
          Next: {next}
        </p>
      )}
    </div>
  );
};
