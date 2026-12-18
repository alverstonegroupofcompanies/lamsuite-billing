import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import type { LucideIcon } from "lucide-react";
import { Kbd } from "./Kbd";

/**
 * One tab pattern for every screen that splits into sections (Masters, Purchases,
 * Settings › Billing). A tablist with roving focus: Tab enters on the active tab,
 * the arrows, Home and End move between tabs and select them. At narrow widths the bar
 * scrolls sideways with edge markers, so a tab is never wrapped onto a second line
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
      className={`relative border-b border-line bg-surface ${sticky ? "sticky top-0 z-20" : ""} ${className}`}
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
              className={`ui-focus group relative flex shrink-0 cursor-pointer items-center gap-2 whitespace-nowrap rounded-t transition-colors duration-100 ${
                md ? "h-10 px-3 text-base" : "h-8 px-2.5 text-sm"
              } ${
                active
                  ? "font-medium text-ink"
                  : "font-normal text-ink-2 hover:bg-surface-hover hover:text-ink"
              }`}
            >
              {Icon && (
                <Icon
                  aria-hidden="true"
                  className={`h-4 w-4 shrink-0 ${active ? "text-ink" : "text-ink-2 group-hover:text-ink"}`}
                />
              )}
              <span>{tab.label}</span>
              {tab.count !== undefined && (
                <span
                  data-testid={`${idPrefix}-count-${tab.id}`}
                  aria-label={tab.count === null ? "count loading" : `${tab.count} items`}
                  className="min-w-[24px] rounded border border-line bg-surface-subtle px-1.5 py-0.5 text-center text-xs font-medium tabular-nums leading-none text-ink-2"
                >
                  {tab.count === null ? "…" : countFormat.format(tab.count)}
                </span>
              )}
              {tab.hint && (
                <span aria-hidden="true">
                  <Kbd keys={tab.hint} />
                </span>
              )}
              <span
                aria-hidden="true"
                className={`pointer-events-none absolute inset-x-2 bottom-0 h-[2px] transition-colors duration-100 ${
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
        className={`pointer-events-none absolute inset-y-0 left-0 w-3 border-r border-line bg-surface transition-opacity duration-100 ${fade.left ? "opacity-100" : "opacity-0"}`}
      />
      <div
        aria-hidden="true"
        data-fade="right"
        className={`pointer-events-none absolute inset-y-0 right-0 w-3 border-l border-line bg-surface transition-opacity duration-100 ${fade.right ? "opacity-100" : "opacity-0"}`}
      />
    </div>
  );
}

export default TabBar;
