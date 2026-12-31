import React, { useState } from "react";
import { createPortal } from "react-dom";
import { AlertTriangle } from "lucide-react";

/**
 * A billing line's warnings behind one icon, so the row stays one line high. Hovering or
 * focusing shows them; clicking keeps them open. Drawn on the body so the grid cannot clip it.
 */
export const RowWarnings: React.FC<{ messages: string[]; severe?: boolean }> = ({ messages, severe = false }) => {
  const [at, setAt] = useState<{ top: number; left: number } | null>(null);
  const [pinned, setPinned] = useState(false);
  if (messages.length === 0) return null;

  const show = (el: HTMLElement) => {
    const box = el.getBoundingClientRect();
    setAt({ top: box.bottom + 4, left: box.left });
  };
  const hide = () => {
    setPinned(false);
    setAt(null);
  };

  return (
    <>
      <button
        type="button"
        aria-label={`Warning: ${messages.join(". ")}`}
        aria-expanded={Boolean(at)}
        className={`ui-focus shrink-0 rounded p-0.5 cursor-help ${severe ? "text-danger" : "text-warn"}`}
        onMouseEnter={(e) => show(e.currentTarget)}
        onMouseLeave={() => !pinned && setAt(null)}
        onFocus={(e) => show(e.currentTarget)}
        onBlur={hide}
        onClick={(e) => {
          e.stopPropagation();
          if (pinned) return hide();
          setPinned(true);
          show(e.currentTarget);
        }}
        onKeyDown={(e) => {
          if (e.key === "Escape" && at) {
            e.stopPropagation();
            hide();
          }
        }}
      >
        <AlertTriangle aria-hidden="true" className="h-3.5 w-3.5" />
      </button>
      {at &&
        createPortal(
          <div
            role="tooltip"
            style={at}
            className="fixed z-50 max-w-xs space-y-1 rounded border border-line bg-surface px-2.5 py-1.5 text-xs font-medium text-ink shadow-dialog"
          >
            {messages.map((message) => (
              <div key={message}>{message}</div>
            ))}
          </div>,
          document.body
        )}
    </>
  );
};
