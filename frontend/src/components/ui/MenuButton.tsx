import React, { useEffect, useId, useRef, useState } from "react";
import { ChevronDown, type LucideIcon } from "lucide-react";
import { useModalEscape } from "../../lib/ui/modalEscapeManager";
import { cx } from "./cx";
import { Kbd } from "./Kbd";
import { Popover } from "./Popover";

/**
 * A button that opens a short menu of actions. Keyboard: Enter, Space or ↓ opens it on
 * the first item, ↑ on the last; ↑/↓/Home/End move; Enter or Space runs an item;
 * Esc or Tab closes and puts focus back on the button.
 */

export interface MenuItem {
  id: string;
  label: string;
  icon?: LucideIcon;
  onSelect: () => void;
  disabled?: boolean;
  /** Shortcut shown at the right of the item, e.g. "Ctrl+S". */
  shortcut?: string;
}

interface MenuButtonProps {
  label: string;
  icon?: LucideIcon;
  items: MenuItem[];
  align?: "left" | "right";
  className?: string;
}

export const MenuButton: React.FC<MenuButtonProps> = ({ label, icon: Icon, items, align = "right", className = "" }) => {
  const [open, setOpen] = useState(false);
  const [focusIndex, setFocusIndex] = useState(0);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const itemRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const menuId = useId();

  const enabled = items.map((item, index) => ({ item, index })).filter(({ item }) => !item.disabled);

  const openAt = (where: "first" | "last") => {
    if (enabled.length === 0) return;
    setFocusIndex(where === "first" ? enabled[0].index : enabled[enabled.length - 1].index);
    setOpen(true);
  };

  const close = (refocus: boolean) => {
    setOpen(false);
    if (refocus) buttonRef.current?.focus();
  };

  // Esc through the shared stack, so inside a dialog it closes only the menu.
  useModalEscape(open, () => close(true));

  useEffect(() => {
    if (open) itemRefs.current[focusIndex]?.focus();
  }, [open, focusIndex]);

  useEffect(() => {
    if (!open) return;
    const onPointer = (event: MouseEvent) => {
      const target = event.target as Node;
      if (!menuRef.current?.contains(target) && !buttonRef.current?.contains(target)) setOpen(false);
    };
    document.addEventListener("mousedown", onPointer);
    return () => document.removeEventListener("mousedown", onPointer);
  }, [open]);

  const move = (step: 1 | -1) => {
    const position = enabled.findIndex(({ index }) => index === focusIndex);
    const next = enabled[(position + step + enabled.length) % enabled.length];
    if (next) setFocusIndex(next.index);
  };

  const onButtonKeyDown = (event: React.KeyboardEvent) => {
    if (event.key === "ArrowDown" || event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      openAt("first");
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      openAt("last");
    }
  };

  const onMenuKeyDown = (event: React.KeyboardEvent) => {
    switch (event.key) {
      case "ArrowDown":
        event.preventDefault();
        move(1);
        break;
      case "ArrowUp":
        event.preventDefault();
        move(-1);
        break;
      case "Home":
        event.preventDefault();
        if (enabled[0]) setFocusIndex(enabled[0].index);
        break;
      case "End":
        event.preventDefault();
        if (enabled.length) setFocusIndex(enabled[enabled.length - 1].index);
        break;
      case "Tab":
        close(false);
        break;
    }
  };

  const run = (item: MenuItem) => {
    if (item.disabled) return;
    close(true);
    item.onSelect();
  };

  return (
    <div className={`relative ${className}`}>
      <button
        ref={buttonRef}
        type="button"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? menuId : undefined}
        onClick={() => (open ? close(false) : openAt("first"))}
        onKeyDown={onButtonKeyDown}
        className="ui-focus flex h-8 cursor-pointer items-center gap-1.5 rounded border border-line bg-surface px-3 text-sm font-medium text-ink transition-colors duration-100 hover:bg-surface-hover"
      >
        {Icon && <Icon aria-hidden="true" className="h-4 w-4 text-ink-2" />}
        <span>{label}</span>
        <ChevronDown aria-hidden="true" className={cx("h-4 w-4 text-ink-3 transition-transform duration-100", open && "rotate-180")} />
      </button>
      {open && (
        <Popover
          anchorRef={buttonRef}
          popRef={menuRef}
          matchWidth={false}
          align={align === "right" ? "end" : "start"}
          id={menuId}
          role="menu"
          aria-label={label}
          onKeyDown={onMenuKeyDown}
          className="min-w-[208px] overflow-auto py-1"
        >
          {items.map((item, index) => {
            const ItemIcon = item.icon;
            return (
              <button
                key={item.id}
                ref={(node) => {
                  itemRefs.current[index] = node;
                }}
                type="button"
                role="menuitem"
                tabIndex={index === focusIndex ? 0 : -1}
                aria-disabled={item.disabled || undefined}
                onClick={() => run(item)}
                onMouseEnter={() => !item.disabled && setFocusIndex(index)}
                aria-keyshortcuts={item.shortcut}
                className="flex h-8 w-full cursor-pointer items-center gap-2 whitespace-nowrap px-3 text-left text-sm text-ink hover:bg-surface-hover focus:bg-accent-soft focus:outline-none aria-disabled:cursor-not-allowed aria-disabled:text-ink-disabled"
              >
                {ItemIcon && <ItemIcon aria-hidden="true" className="h-4 w-4 shrink-0 text-ink-2" />}
                <span className="flex-1">{item.label}</span>
                {item.shortcut && <Kbd keys={item.shortcut} />}
              </button>
            );
          })}
        </Popover>
      )}
    </div>
  );
};

export default MenuButton;
