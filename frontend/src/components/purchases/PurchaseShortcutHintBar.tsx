import React from "react";
import { HelpCircle } from "lucide-react";
import { Kbd } from "../ui/Kbd";
import { shortcutLabel } from "../../lib/keyboard/centralKeyMap";

export type PurchaseFocusContext =
  | "header"
  | "entry_row"
  | "grid"
  | "cell_edit"
  | "charges"
  | "modal";

interface PurchaseShortcutHintBarProps {
  context: PurchaseFocusContext;
  onOpenShortcutsModal: () => void;
  onFocusEntryRow?: () => void;
  onPost?: () => void;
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

export const PurchaseShortcutHintBar: React.FC<PurchaseShortcutHintBarProps> = ({
  context,
  onOpenShortcutsModal,
  onFocusEntryRow,
  onPost,
  onHold,
  onRecall,
  onNewBill,
  onColumnsConfig,
  className = "",
}) => {
  let hints: Hint[] = [];

  switch (context) {
    case "header":
      hints = [
        { key: "Enter", label: "Next Field / Grid" },
        { key: "Alt+S", label: "Supplier" },
        { key: "Alt+B", label: "Bill No" },
        { key: "Alt+D", label: "Date" },
        { key: "Alt+T", label: "Type (Cash/Credit)" },
        { key: "F1", label: "Entry Row", onClick: onFocusEntryRow },
        { key: "Ctrl+Shift+C", label: "Columns", onClick: onColumnsConfig },
        { key: "F6", label: "Find Bill" },
        { key: "F8", label: "Save Draft", onClick: onHold },
        { key: "F9", label: "Recall Draft", onClick: onRecall },
        { key: "F12", label: "Post Purchase", highlight: true, onClick: onPost },
      ];
      break;

    case "entry_row":
      hints = [
        { key: "F1", label: "Product Entry", onClick: onFocusEntryRow },
        { key: "Enter", label: "Next Field / Confirm" },
        { key: "MMYY", label: "Expiry Mask" },
        { key: "Tab / +", label: "Loose Qty" },
        { key: "Ctrl+N", label: "New Product" },
        { key: "Esc", label: "Clear Draft" },
        { key: "↑", label: "Grid Lines" },
        { key: "Alt+F", label: "Bill Charges" },
        { key: "Alt+I", label: "Vendor Total" },
        { key: "Alt+R", label: "Round-off" },
        { key: "F12", label: "Post Purchase", highlight: true, onClick: onPost },
      ];
      break;

    case "grid":
      hints = [
        { key: "↑ / ↓", label: "Select Line" },
        { key: "← / →", label: "Select Cell" },
        { key: "Enter", label: "Edit Cell", highlight: true },
        { key: "Del", label: "Delete Line" },
        { key: "Ctrl+Z", label: "Undo Delete" },
        { key: "↓ (last)", label: "Entry Row" },
        { key: "Esc", label: "Entry Row", onClick: onFocusEntryRow },
        { key: "F4", label: "Packaging" },
        { key: "Ctrl+F2", label: "Bill Disc" },
        { key: "Alt+R", label: "Round-off" },
        { key: "F12", label: "Post Purchase", highlight: true, onClick: onPost },
      ];
      break;

    case "charges":
      hints = [
        { key: "↑↓←→", label: "Move Cell" },
        {
          key: shortcutLabel("chargeCycleCell", "modal"),
          label: "Cycle Preset",
          highlight: true,
        },
        { key: "Shift+Space", label: "Cycle Back" },
        { key: shortcutLabel("chargeEditCell", "modal"), label: "Type Amount" },
        { key: shortcutLabel("chargeAddRow", "modal"), label: "Add Charge" },
        { key: shortcutLabel("chargeDeleteRow", "modal"), label: "Delete Charge" },
        { key: shortcutLabel("chargeUndoDelete", "modal"), label: "Undo Delete" },
        { key: shortcutLabel("chargeApply", "modal"), label: "Apply To Bill", highlight: true },
        { key: "Esc", label: "Close Grid" },
      ];
      break;

    case "cell_edit":
      hints = [
        { key: "Enter", label: "Save & Next Cell", highlight: true },
        { key: "Esc", label: "Cancel Edit" },
        { key: "Tab", label: "Next Cell" },
      ];
      break;

    case "modal":
      hints = [
        { key: "Enter", label: "Confirm / Post", highlight: true },
        { key: "Esc", label: "Cancel / Close" },
      ];
      break;
  }

  // Same quiet line as the POS hint bar.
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
            disabled={!hint.onClick}
            className={`inline-flex shrink-0 items-center gap-1 rounded px-1 py-0.5 disabled:cursor-default ${
              hint.onClick ? "cursor-pointer hover:bg-surface-hover hover:text-ink" : ""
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
        title="Open Complete Keyboard Shortcuts Reference (?)"
      >
        <HelpCircle aria-hidden="true" className="h-3.5 w-3.5" />
        <span>All shortcuts</span>
        <Kbd keys="?" />
      </button>
    </div>
  );
};
