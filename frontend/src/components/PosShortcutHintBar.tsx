import React from "react";
import { HelpCircle } from "lucide-react";
import { Kbd } from "./ui/Kbd";
import { shortcutLabel } from "../lib/keyboard/centralKeyMap";

export type PosFocusContext = "search" | "grid" | "cell_edit" | "modal";

interface PosShortcutHintBarProps {
  context: PosFocusContext;
  onOpenShortcutsModal: () => void;
  onFocusSearch?: () => void;
  onCheckout?: () => void;
  onHold?: () => void;
  onRecall?: () => void;
  onNewBill?: () => void;
  onColumnsConfig?: () => void;
  className?: string;
}

interface Hint {
  key: string;
  label: string;
  onClick?: () => void;
  highlight?: boolean;
}

export const PosShortcutHintBar: React.FC<PosShortcutHintBarProps> = ({
  context,
  onOpenShortcutsModal,
  onFocusSearch,
  onCheckout,
  onHold,
  onRecall,
  onNewBill,
  onColumnsConfig,
  className = "",
}) => {
  let hints: Hint[] = [];

  switch (context) {
    case "search":
      hints = [
        { key: "F1", label: "Entry Row", onClick: onFocusSearch },
        { key: "Enter", label: "Select & Auto-Add" },
        { key: "↵ in Qty", label: "Confirm Line" },
        { key: "Esc in Qty", label: "Remove Line" },
        { key: "↑", label: "Cart Lines" },
        { key: "Alt+C", label: "Customer" },
        { key: shortcutLabel("focusSalesperson", "pos"), label: "Salesperson" },
        { key: shortcutLabel("billDiscount", "pos"), label: "Bill Disc" },
        { key: "Alt+R", label: "Round-off" },
        { key: "F12", label: "Save & Print", highlight: true, onClick: onCheckout },
        { key: shortcutLabel("holdBill", "pos"), label: "Hold Bill", onClick: onHold },
        { key: shortcutLabel("recallBill", "pos"), label: "Recall", onClick: onRecall },
        { key: "Ctrl+N", label: "New Bill", onClick: onNewBill },
        { key: "Ctrl+Shift+C", label: "Columns", onClick: onColumnsConfig },
      ];
      break;

    case "grid":
      hints = [
        { key: "↑ / ↓", label: "Select Row" },
        { key: "↓ (last)", label: "Entry Row" },
        { key: "Enter", label: "Edit Qty" },
        { key: "Esc", label: "Remove Line" },
        { key: shortcutLabel("lineDiscount", "pos"), label: "Item Disc" },
        { key: shortcutLabel("billDiscount", "pos"), label: "Bill Disc" },
        { key: "Alt+R", label: "Round-off" },
        { key: "Del / Ctrl+D", label: "Delete Line" },
        { key: "Ctrl+Z", label: "Undo Delete" },
        { key: shortcutLabel("batchEdit", "pos"), label: "Edit Product" },
        { key: shortcutLabel("packaging", "pos"), label: "Packaging" },
        { key: "F1", label: "Entry Row", onClick: onFocusSearch },
        { key: "F12", label: "Save & Print", highlight: true, onClick: onCheckout },
      ];
      break;

    case "cell_edit":
      hints = [
        { key: "Enter", label: "Confirm & Next Item" },
        { key: "Tab / +", label: "Loose Qty" },
        { key: "Esc", label: "Remove Just-Added Line" },
        { key: "↑ / ↓", label: "Adjust Step" },
        { key: "F12", label: "Save & Print", highlight: true, onClick: onCheckout },
      ];
      break;

    case "modal":
      hints = [
        { key: "Enter", label: "Confirm", highlight: true },
        { key: "Esc", label: "Close / Cancel" },
      ];
      break;
  }

  // One quiet line of hints. Hints that do not fit are cut at the edge (never wrapped);
  // the full list is one key away in the shortcuts dialog.
  return (
    <div
      className={`flex h-8 shrink-0 items-center gap-2 border-t border-line-soft bg-surface px-3 text-xs text-ink-2 select-none ${className}`}
      role="region"
      aria-label="Keyboard Shortcuts Bar"
    >
      <div className="flex min-w-0 flex-1 items-center gap-3 overflow-hidden whitespace-nowrap">
        {hints.map((hint, idx) => (
          <button
            key={idx}
            type="button"
            tabIndex={-1}
            onClick={hint.onClick}
            className={`inline-flex shrink-0 items-center gap-1 rounded px-1 py-0.5 ${
              hint.onClick ? "cursor-pointer hover:bg-surface-hover hover:text-ink" : "cursor-default"
            } ${hint.highlight ? "font-medium text-ink" : ""}`}
          >
            <Kbd keys={hint.key} />
            <span>{hint.label}</span>
          </button>
        ))}
      </div>

      <button
        type="button"
        tabIndex={-1}
        onClick={onOpenShortcutsModal}
        className="inline-flex shrink-0 items-center gap-1 rounded px-1 py-0.5 text-ink-2 hover:bg-surface-hover hover:text-ink"
        title="View All Keyboard Shortcuts (?)"
      >
        <HelpCircle aria-hidden="true" className="h-3.5 w-3.5" />
        <span>All shortcuts</span>
        <Kbd keys="?" />
      </button>
    </div>
  );
};
