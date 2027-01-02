import React from "react";
import { APP_FULL_VERSION } from "../config/version";
import { formatChord, shortcutsForScope } from "../lib/keyboard/centralKeyMap";
import { Dialog } from "./ui/Dialog";
import { Button } from "./ui/Button";
import { Kbd } from "./ui/Kbd";

interface KeyboardShortcutsModalProps {
  isOpen: boolean;
  onClose: () => void;
}

interface ShortcutGroup {
  category: string;
  shortcuts: { keys: string[]; description: string }[];
}

/** Every shortcut from the central key map, grouped by where it works. Opens with "?" anywhere. */
/** Handled by lib/keyboard/enterFlow on every form. */
const FORM_KEYS = [
  ["Next field (on the last one, go to Save)", "Enter"],
  ["Previous field", "Shift+Enter"],
  ["Save the form", "Ctrl+Enter"],
] as const;

export const KeyboardShortcutsModal: React.FC<KeyboardShortcutsModalProps> = ({ isOpen, onClose }) => {
  const toShortcuts = (scope: Parameters<typeof shortcutsForScope>[0]) =>
    shortcutsForScope(scope).map((s) => ({ keys: s.keys, description: s.label }));

  const groups: ShortcutGroup[] = [
    { category: "Navigation and global", shortcuts: toShortcuts("global") },
    { category: "POS billing", shortcuts: toShortcuts("pos") },
    { category: "Bills register", shortcuts: toShortcuts("bills") },
    { category: "Invoice edit", shortcuts: toShortcuts("edit") },
    { category: "Purchase inward", shortcuts: toShortcuts("purchase") },
    { category: "Sales returns", shortcuts: toShortcuts("salesReturns") },
    { category: "Supplier bill charges (Alt+F)", shortcuts: toShortcuts("modal") },
    { category: "Stock adjustment", shortcuts: toShortcuts("stock") },
    { category: "Inter-store trading", shortcuts: toShortcuts("interStore") },
    { category: "Masters", shortcuts: toShortcuts("masters") },
  ].filter((g) => g.shortcuts.length > 0);

  return (
    <Dialog
      open={isOpen}
      onClose={onClose}
      title="Keyboard shortcuts"
      description="Every billing task can be done from the keyboard."
      size="xl"
      footerStart={
        <span className="flex items-center gap-2">
          <Kbd keys="Esc" /> close
          <span className="text-ink-3">LamSuite Billing {APP_FULL_VERSION}</span>
        </span>
      }
      footer={
        <Button variant="primary" onClick={onClose}>
          Done
        </Button>
      }
    >
      <div className="columns-1 gap-6 md:columns-2 xl:columns-3">
        <section className="mb-4 break-inside-avoid">
          <h3 className="mb-1 border-b border-line-soft pb-1 text-sm font-medium text-ink-2">Filling forms</h3>
          <dl>
            {FORM_KEYS.map(([label, key]) => (
              <div key={key} className="flex items-center justify-between gap-3 py-0.5 text-sm">
                <dt className="text-ink">{label}</dt>
                <dd className="shrink-0">
                  <Kbd keys={key} />
                </dd>
              </div>
            ))}
          </dl>
        </section>
        {groups.map((group) => (
          <section key={group.category} className="mb-4 break-inside-avoid">
            <h3 className="mb-1 border-b border-line-soft pb-1 text-sm font-medium text-ink-2">{group.category}</h3>
            <dl>
              {group.shortcuts.map((s) => (
                <div key={s.description + s.keys.join()} className="flex items-center justify-between gap-3 py-0.5 text-sm">
                  <dt className="text-ink">{s.description}</dt>
                  <dd className="flex shrink-0 items-center gap-1">
                    {s.keys.map((k, i) => (
                      <React.Fragment key={k}>
                        {i > 0 && <span className="text-xs text-ink-3">or</span>}
                        <Kbd keys={formatChord(k)} />
                      </React.Fragment>
                    ))}
                  </dd>
                </div>
              ))}
            </dl>
          </section>
        ))}
      </div>
    </Dialog>
  );
};
