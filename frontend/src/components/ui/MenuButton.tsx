import React, { useEffect, useId, useRef, useState } from "react";
import { ChevronDown, type LucideIcon } from "lucide-react";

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
      case "Escape":
        event.preventDefault();
        event.stopPropagation();
        close(true);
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
        className="flex cursor-pointer items-center gap-1.5 rounded-btn border border-border-main bg-surface px-3.5 py-2 text-[13px] font-semibold text-text-main shadow-2xs transition-colors hover:bg-canvas focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
      >
        {Icon && <Icon aria-hidden="true" className="h-4 w-4 text-accent" />}
        <span>{label}</span>
        <ChevronDown aria-hidden="true" className={`h-4 w-4 text-text-muted transition-transform ${open ? "rotate-180" : ""}`} />
      </button>
      {open && (
        <div
          ref={menuRef}
          id={menuId}
          role="menu"
          aria-label={label}
          onKeyDown={onMenuKeyDown}
          className={`absolute top-full z-50 mt-1.5 min-w-[13rem] rounded-btn border border-border-main bg-surface p-1 shadow-dropdown ${
            align === "right" ? "right-0" : "left-0"
          }`}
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
                className="flex w-full cursor-pointer items-center gap-2 whitespace-nowrap rounded-[8px] px-3 py-2 text-left text-[13px] font-medium text-text-main hover:bg-canvas focus:bg-accent-soft focus:text-accent focus:outline-none aria-disabled:cursor-not-allowed aria-disabled:opacity-50"
              >
                {ItemIcon && <ItemIcon aria-hidden="true" className="h-4 w-4 shrink-0" />}
                <span>{item.label}</span>
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
};

export default MenuButton;
