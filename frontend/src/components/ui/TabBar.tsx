import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import type { LucideIcon } from "lucide-react";

/**
 * One tab pattern for every screen that splits into sections (Masters, Purchases,
 * Settings › Billing). A tablist with roving focus: Tab enters on the active tab,
 * the arrows, Home and End move between tabs and select them. At narrow widths the bar
 * scrolls sideways with faded edges, so a tab is never wrapped onto a second line
 * or hidden.
 */

export interface TabItem<T extends string = string> {
  id: T;
  label: string;
  icon?: LucideIcon;
  /** `undefined` hides the badge, `null` shows it as still loading. */
  count?: number | null;
  /** Shortcut shown beside the label, e.g. "Alt+1". */
  hint?: string;
}

export interface TabBarProps<T extends string> {
  tabs: ReadonlyArray<TabItem<T>>;
  activeId: T;
  onChange: (id: T) => void;
  /** Accessible name of the tablist. */
  ariaLabel: string;
  /** Prefix for the tab and panel element ids, unique on the page. */
  idPrefix: string;
  /** Stick to the top of the scrolling container. */
  sticky?: boolean;
  /** `md` is the screen-level bar; `sm` is for a section inside a card. */
  size?: "md" | "sm";
  className?: string;
}

export const tabDomId = (prefix: string, id: string) => `${prefix}-tab-${id}`;
export const tabPanelDomId = (prefix: string, id: string) => `${prefix}-panel-${id}`;

/** Props for the panel a tab controls. */
export function tabPanelProps(prefix: string, id: string) {
  return {
    role: "tabpanel" as const,
    id: tabPanelDomId(prefix, id),
    "aria-labelledby": tabDomId(prefix, id),
  };
}

const countFormat = new Intl.NumberFormat("en-IN");

export function TabBar<T extends string>({
  tabs,
  activeId,
  onChange,
  ariaLabel,
  idPrefix,
  sticky = false,
  size = "md",
  className = "",
}: TabBarProps<T>) {
  const scrollerRef = useRef<HTMLDivElement>(null);
  const tabRefs = useRef(new Map<string, HTMLButtonElement>());
  const [fade, setFade] = useState({ left: false, right: false });

  const measure = useCallback(() => {
    const el = scrollerRef.current;
    if (!el) return;
    const max = el.scrollWidth - el.clientWidth;
    setFade({ left: el.scrollLeft > 1, right: el.scrollLeft < max - 1 });
  }, []);

  useLayoutEffect(() => {
    measure();
    const el = scrollerRef.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, [measure, tabs.length]);

  // Keep the active tab in view when it changes from a shortcut or the URL.
  useEffect(() => {
    const node = tabRefs.current.get(activeId);
    if (node && typeof node.scrollIntoView === "function") {
      node.scrollIntoView({ block: "nearest", inline: "nearest" });
    }
  }, [activeId]);

  const focusAndSelect = (index: number) => {
    const tab = tabs[(index + tabs.length) % tabs.length];
    if (!tab) return;
    onChange(tab.id);
    tabRefs.current.get(tab.id)?.focus();
  };

  const onKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    if (event.altKey || event.ctrlKey || event.metaKey) return;
    const current = tabs.findIndex((t) => t.id === activeId);
    let next: number | null = null;
    if (event.key === "ArrowRight") next = current + 1;
    else if (event.key === "ArrowLeft") next = current - 1;
    else if (event.key === "Home") next = 0;
    else if (event.key === "End") next = tabs.length - 1;
    if (next === null) return;
    event.preventDefault();
    focusAndSelect(next);
  };

  const md = size === "md";

  return (
    <div
      className={`relative border-b border-border-main bg-surface ${sticky ? "sticky top-0 z-20" : ""} ${className}`}
    >
      <div
        ref={scrollerRef}
        role="tablist"
        aria-label={ariaLabel}
        aria-orientation="horizontal"
        onKeyDown={onKeyDown}
        onScroll={measure}
        className="flex items-stretch gap-1 overflow-x-auto overflow-y-hidden px-2 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
      >
        {tabs.map((tab, index) => {
          const active = tab.id === activeId;
          const Icon = tab.icon;
          return (
            <button
              key={tab.id}
              ref={(node) => {
                if (node) tabRefs.current.set(tab.id, node);
                else tabRefs.current.delete(tab.id);
              }}
              type="button"
              role="tab"
              id={tabDomId(idPrefix, tab.id)}
              aria-selected={active}
              aria-controls={tabPanelDomId(idPrefix, tab.id)}
              aria-keyshortcuts={tab.hint}
              tabIndex={active ? 0 : -1}
              data-index={index}
              onClick={() => onChange(tab.id)}
              className={`group relative flex shrink-0 cursor-pointer items-center gap-2 whitespace-nowrap rounded-t-btn transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent ${
                md ? "px-4 py-3 text-[15px]" : "px-3 py-2 text-[13px]"
              } ${
                active
                  ? "font-semibold text-text-main"
                  : "font-medium text-text-muted hover:bg-canvas hover:text-text-main"
              }`}
            >
              {Icon && (
                <Icon
                  aria-hidden="true"
                  className={`${md ? "h-[18px] w-[18px]" : "h-4 w-4"} shrink-0 ${active ? "text-accent" : "text-text-muted group-hover:text-text-main"}`}
                />
              )}
              <span>{tab.label}</span>
              {tab.count !== undefined && (
                <span
                  data-testid={`${idPrefix}-count-${tab.id}`}
                  aria-label={tab.count === null ? "count loading" : `${tab.count} items`}
                  className={`min-w-[1.75rem] rounded-full px-2 py-0.5 text-center font-mono text-[12px] font-semibold tabular-nums leading-none ${
                    active ? "bg-accent text-white" : "bg-canvas text-text-muted border border-border-main"
                  }`}
                >
                  {tab.count === null ? "…" : countFormat.format(tab.count)}
                </span>
              )}
              {tab.hint && (
                <kbd
                  aria-hidden="true"
                  className={`hidden rounded border px-1 py-px font-mono text-[10px] font-medium leading-tight xl:inline ${
                    active ? "border-accent text-accent" : "border-border-main text-text-muted"
                  }`}
                >
                  {tab.hint}
                </kbd>
              )}
              <span
                aria-hidden="true"
                className={`pointer-events-none absolute inset-x-2 bottom-0 h-[3px] rounded-t-full transition-colors ${
                  active ? "bg-accent" : "bg-transparent"
                }`}
              />
            </button>
          );
        })}
      </div>
      <div
        aria-hidden="true"
        data-fade="left"
        className={`pointer-events-none absolute inset-y-0 left-0 w-8 bg-gradient-to-r from-surface to-transparent transition-opacity ${fade.left ? "opacity-100" : "opacity-0"}`}
      />
      <div
        aria-hidden="true"
        data-fade="right"
        className={`pointer-events-none absolute inset-y-0 right-0 w-8 bg-gradient-to-l from-surface to-transparent transition-opacity ${fade.right ? "opacity-100" : "opacity-0"}`}
      />
    </div>
  );
}

export default TabBar;
