import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Link, useLocation, useNavigate } from "react-router-dom";
import {
  AlertOctagon,
  ArrowRightLeft,
  ArrowUpFromLine,
  Building2,
  ChevronDown,
  Database,
  FileBarChart,
  FileText,
  Home,
  Inbox,
  Layers,
  type LucideIcon,
  Monitor,
  MoreHorizontal,
  Package,
  ReceiptText,
  Settings,
  ShoppingCart,
  Truck,
  Undo2,
  Wrench,
} from "lucide-react";
import { useI18n } from "../lib/i18n/I18nContext";
import { counterSessionService } from "../lib/auth/counterSessionService";
import {
  getPendingIncomingCount,
  startPendingIncomingWatch,
  subscribePendingIncomingCount,
} from "../lib/sales/interStoreInboxService";
import { requestKeyboardNavigation } from "../lib/keyboard/navigationGuard";
import { useModalEscape } from "../lib/ui/modalEscapeManager";
import { Popover } from "./ui/Popover";
import { Kbd } from "./ui/Kbd";
import { cx } from "./ui/cx";

/**
 * Shell navigation (Direction A "Ledger"): one quiet row of task groups,
 * at most two levels. Every route keeps its function key; the keys are shown
 * in each menu and in the tooltip of direct items.
 *
 * Keyboard (WAI-ARIA menubar): ←/→ move between items, ↓ / Enter / Space open a
 * group, ↑/↓ Home End move inside it, Enter opens the screen, ←/→ switch to the
 * next group, Esc closes and returns focus to the group button.
 */

export interface NavChildItem {
  id: string;
  name: string;
  path: string;
  key: string;
  icon: LucideIcon;
  description?: string;
  /** Menu switch that decides visibility, when it differs from `id`. */
  menuId?: string;
}

export interface NavGroupItem {
  id: string;
  name: string;
  icon: LucideIcon;
  children: NavChildItem[];
}

export interface NavDirectItem {
  id: string;
  name: string;
  path: string;
  key: string;
  icon: LucideIcon;
}

export type NavItemConfig = NavDirectItem | NavGroupItem;

export function isNavGroup(item: NavItemConfig): item is NavGroupItem {
  return "children" in item && Array.isArray((item as NavGroupItem).children);
}

type Translate = (key: string, vars?: Record<string, string | number>) => string;

/** The information architecture in docs/ui-feature-inventory.md §0. */
export function buildNavHierarchy(t: Translate): NavItemConfig[] {
  return [
    { id: "dashboard", name: t("nav.short.home"), path: "/dashboard", key: "Home", icon: Home },
    { id: "pos", name: t("nav.short.billing"), path: "/pos", key: "F1", icon: ShoppingCart },
    {
      id: "sales_group",
      name: t("nav.short.sell"),
      icon: FileText,
      children: [
        { id: "bills", name: t("nav.short.bills"), path: "/bills", key: "F6", icon: FileText, description: t("nav.bills.desc") },
        { id: "sales_returns", name: t("nav.short.sales_returns"), path: "/returns/sales", key: "F7", icon: Undo2, description: t("nav.sales_returns.desc") },
        {
          id: "customer_debit_notes",
          name: t("nav.short.customer_debit_notes"),
          path: "/returns/debit-notes",
          key: "Shift+F7",
          icon: Building2,
          description: t("nav.customer_debit_notes.desc"),
        },
      ],
    },
    {
      id: "purchases_group",
      name: t("nav.short.buy"),
      icon: Truck,
      children: [
        { id: "purchases", name: t("nav.short.purchases"), path: "/purchases", key: "F2", icon: Truck, description: t("nav.purchases.desc") },
        {
          id: "purchase_returns",
          name: t("nav.short.purchase_returns"),
          path: "/returns/purchases",
          key: "Shift+F2",
          icon: ArrowUpFromLine,
          description: t("nav.purchase_returns.desc"),
        },
        { id: "expenses", name: t("nav.short.expenses"), path: "/expenses", key: "", icon: ReceiptText, description: t("nav.expenses.desc") },
      ],
    },
    {
      id: "stock_group",
      name: t("nav.short.stock"),
      icon: Package,
      children: [
        { id: "stock", name: t("nav.short.stock_ledger"), path: "/stock", key: "F3", icon: Package, description: t("nav.stock.desc") },
        {
          id: "stock_transfers",
          name: t("nav.short.transfers"),
          path: "/stock/transfers",
          key: "Shift+F3",
          icon: ArrowRightLeft,
          description: t("nav.stock_transfers.desc"),
        },
        {
          id: "inter_store",
          name: t("nav.short.inter_store"),
          path: "/inter-store",
          key: "Alt+Shift+I",
          icon: Inbox,
          description: t("nav.inter_store.desc"),
        },
      ],
    },
    { id: "reports", name: t("nav.reports"), path: "/reports", key: "F4", icon: FileBarChart },
    { id: "masters", name: t("nav.masters"), path: "/masters", key: "F5", icon: Database },
    {
      id: "admin_group",
      name: t("nav.short.admin"),
      icon: Wrench,
      children: [
        { id: "counters", name: t("nav.counters"), path: "/counters", key: "F8", icon: Monitor },
        { id: "import_export", name: t("nav.import_export"), path: "/import-export", key: "F9", icon: Layers },
        { id: "migration", name: t("nav.migration"), path: "/migration", key: "Shift+F9", icon: Database },
        { id: "settings", name: t("nav.settings"), path: "/settings", key: "F10", icon: Settings },
        { id: "writes", menuId: "settings", name: t("nav.short.failed_saves"), path: "/writes", key: "", icon: AlertOctagon },
      ],
    },
  ];
}

/** Same filter as before the redesign: store menus × the counter's permission document. */
export function filterNav(
  items: NavItemConfig[],
  enabledMenus: string[],
  allows: (module: string) => boolean = (m) => counterSessionService.allowsModule(m),
): NavItemConfig[] {
  return items
    .map((item) => {
      if (isNavGroup(item)) {
        const children = item.children.filter((c) => {
          const menu = c.menuId ?? c.id;
          return enabledMenus.includes(menu) && allows(menu);
        });
        return children.length ? { ...item, children } : null;
      }
      // MIG-02: Layout decides whether "migration" is in the list (store switch).
      return enabledMenus.includes(item.id) && allows(item.id) ? item : null;
    })
    .filter((item): item is NavItemConfig => item !== null);
}

export function isPathActive(path: string, pathname: string): boolean {
  if (path === "/dashboard") return pathname === "/dashboard" || pathname === "/";
  if (path === "/stock") return pathname === "/stock";
  return pathname === path || pathname.startsWith(`${path}/`);
}

interface TopNavProps {
  enabledMenus: string[];
  /** Kept for callers; the shortcuts button now lives in the status cluster. */
  onOpenShortcutsHelp?: () => void;
  className?: string;
}

export const TopNav: React.FC<TopNavProps> = ({ enabledMenus, className }) => {
  const { t } = useI18n();
  const location = useLocation();
  const navigate = useNavigate();
  const [, redraw] = useState(0);
  const [pending, setPending] = useState<number>(() => getPendingIncomingCount());
  const [openId, setOpenId] = useState<string | null>(null);
  const [menuIndex, setMenuIndex] = useState(0);
  const [focusId, setFocusId] = useState<string | null>(null);
  const itemRefs = useRef(new Map<string, HTMLElement>());
  const menuItemRefs = useRef<Array<HTMLAnchorElement | null>>([]);
  const popRef = useRef<HTMLDivElement | null>(null);
  const anchorRef = useRef<HTMLElement | null>(null);

  // One shared poll for the inbox badge, refreshed when the inbox fetches.
  useEffect(() => {
    const unsubscribe = subscribePendingIncomingCount(setPending);
    const stop = startPendingIncomingWatch();
    return () => {
      unsubscribe();
      stop();
    };
  }, []);

  // PRF-001: the counter's document, not a signed-in person, decides the nav.
  useEffect(() => counterSessionService.subscribe(() => redraw((n) => n + 1)), []);

  const allItems = useMemo(() => filterNav(buildNavHierarchy(t), enabledMenus), [t, enabledMenus]);

  // Items that do not fit the bar move into a "More" menu instead of being clipped
  // (1024 px windows, 150 % scaling, long Malayalam labels). Widths are measured once
  // per label set, then the split follows the bar's width.
  const navRef = useRef<HTMLElement | null>(null);
  const widths = useRef(new Map<string, number>());
  const [measuring, setMeasuring] = useState(true);
  const [fitCount, setFitCount] = useState<number>(allItems.length);
  const MORE_WIDTH = 88;

  const computeFit = () => {
    const el = navRef.current;
    if (!el) return;
    const available = el.clientWidth;
    let used = 0;
    let count = 0;
    for (let i = 0; i < allItems.length; i++) {
      const w = (widths.current.get(allItems[i].id) ?? 96) + 2;
      const restNeedsMore = i < allItems.length - 1;
      if (used + w + (restNeedsMore ? MORE_WIDTH : 0) > available) break;
      used += w;
      count++;
    }
    // When everything but the last fits, try without the More button.
    if (count === allItems.length - 1) {
      const total = allItems.reduce((sum, it) => sum + (widths.current.get(it.id) ?? 96) + 2, 0);
      if (total <= available) count = allItems.length;
    }
    setFitCount(count);
  };
  const computeFitRef = useRef(computeFit);
  computeFitRef.current = computeFit;

  useLayoutEffect(() => {
    setMeasuring(true);
  }, [allItems]);

  useLayoutEffect(() => {
    if (!measuring) return;
    for (const item of allItems) {
      const node = itemRefs.current.get(item.id);
      if (node) widths.current.set(item.id, node.offsetWidth);
    }
    setMeasuring(false);
    computeFitRef.current();
  }, [measuring, allItems]);

  useEffect(() => {
    const el = navRef.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    // Re-measure on resize: labels and icons change size across breakpoints and zoom.
    let lastWidth = el.clientWidth;
    const ro = new ResizeObserver(() => {
      if (el.clientWidth === lastWidth) return;
      lastWidth = el.clientWidth;
      setMeasuring(true);
    });
    ro.observe(el);
    // A new screen size changes every item's width without always changing the bar's.
    const remeasure = () => setMeasuring(true);
    window.addEventListener("lamsuite-display-size-changed", remeasure);
    return () => {
      ro.disconnect();
      window.removeEventListener("lamsuite-display-size-changed", remeasure);
    };
  }, [allItems]);

  const items = useMemo<NavItemConfig[]>(() => {
    if (measuring || fitCount >= allItems.length) return allItems;
    const shown = allItems.slice(0, fitCount);
    const overflow = allItems.slice(fitCount);
    const children: NavChildItem[] = overflow.flatMap((item) =>
      isNavGroup(item)
        ? item.children
        : [{ id: item.id, name: item.name, path: item.path, key: item.key, icon: item.icon }],
    );
    return [...shown, { id: "__more", name: t("layout.more"), icon: MoreHorizontal, children }];
  }, [allItems, fitCount, measuring, t]);
  const openGroup = items.find((i): i is NavGroupItem => isNavGroup(i) && i.id === openId) ?? null;

  useEffect(() => setOpenId(null), [location.pathname]);

  const close = (refocus: boolean) => {
    const id = openId;
    setOpenId(null);
    if (refocus && id) itemRefs.current.get(id)?.focus();
  };
  useModalEscape(Boolean(openGroup), () => close(true));

  useEffect(() => {
    if (!openGroup) return;
    const onDown = (e: MouseEvent) => {
      const target = e.target as Node;
      if (popRef.current?.contains(target)) return;
      if (itemRefs.current.get(openGroup.id)?.contains(target)) return;
      setOpenId(null);
    };
    document.addEventListener("mousedown", onDown);
    return () => document.removeEventListener("mousedown", onDown);
  }, [openGroup]);

  useEffect(() => {
    if (openGroup) menuItemRefs.current[menuIndex]?.focus();
  }, [openGroup, menuIndex]);

  const go = (path: string) => {
    setOpenId(null);
    if (requestKeyboardNavigation(path)) navigate(path);
  };

  const openAt = (id: string, index: number | "last") => {
    const group = items.find((i): i is NavGroupItem => isNavGroup(i) && i.id === id);
    if (!group) return;
    anchorRef.current = itemRefs.current.get(id) ?? null;
    setMenuIndex(index === "last" ? group.children.length - 1 : index);
    setOpenId(id);
  };

  const moveBar = (fromId: string, step: 1 | -1, keepOpen: boolean) => {
    const index = items.findIndex((i) => i.id === fromId);
    const next = items[(index + step + items.length) % items.length];
    if (!next) return;
    setFocusId(next.id);
    if (keepOpen && isNavGroup(next)) {
      openAt(next.id, 0);
    } else {
      setOpenId(null);
      itemRefs.current.get(next.id)?.focus();
    }
  };

  const onBarKeyDown = (e: React.KeyboardEvent, item: NavItemConfig) => {
    switch (e.key) {
      case "ArrowRight":
        e.preventDefault();
        moveBar(item.id, 1, false);
        break;
      case "ArrowLeft":
        e.preventDefault();
        moveBar(item.id, -1, false);
        break;
      case "Home":
        e.preventDefault();
        if (items[0]) itemRefs.current.get(items[0].id)?.focus();
        break;
      case "End":
        e.preventDefault();
        if (items.length) itemRefs.current.get(items[items.length - 1].id)?.focus();
        break;
      case "ArrowDown":
      case "Enter":
      case " ":
        if (isNavGroup(item)) {
          e.preventDefault();
          openAt(item.id, 0);
        }
        break;
      case "ArrowUp":
        if (isNavGroup(item)) {
          e.preventDefault();
          openAt(item.id, "last");
        }
        break;
    }
  };

  const onMenuKeyDown = (e: React.KeyboardEvent) => {
    if (!openGroup) return;
    const n = openGroup.children.length;
    switch (e.key) {
      case "ArrowDown":
        e.preventDefault();
        setMenuIndex((i) => (i + 1) % n);
        break;
      case "ArrowUp":
        e.preventDefault();
        setMenuIndex((i) => (i - 1 + n) % n);
        break;
      case "Home":
        e.preventDefault();
        setMenuIndex(0);
        break;
      case "End":
        e.preventDefault();
        setMenuIndex(n - 1);
        break;
      case "ArrowRight":
        e.preventDefault();
        moveBar(openGroup.id, 1, true);
        break;
      case "ArrowLeft":
        e.preventDefault();
        moveBar(openGroup.id, -1, true);
        break;
      case "Tab":
        setOpenId(null);
        break;
      case "Enter":
      case " ": {
        e.preventDefault();
        const child = openGroup.children[menuIndex];
        if (child) go(child.path);
        break;
      }
    }
  };

  const activeId =
    items.find((i) => (isNavGroup(i) ? i.children.some((c) => isPathActive(c.path, location.pathname)) : isPathActive(i.path, location.pathname)))
      ?.id ?? null;
  const tabStop = focusId && items.some((i) => i.id === focusId) ? focusId : activeId ?? items[0]?.id;

  const badge = (count: number) => (
    <span
      aria-label={`${count} pending inter-store documents`}
      className="inline-flex h-4 min-w-[16px] items-center justify-center rounded-full border border-warn-line bg-warn-bg px-1 text-xs font-medium leading-none text-warn"
    >
      {count}
    </span>
  );

  const itemCls = (active: boolean, open: boolean) =>
    cx(
      "ui-focus relative flex h-8 shrink-0 items-center gap-1.5 whitespace-nowrap rounded px-2 text-sm transition-colors duration-100",
      active ? "font-medium text-ink" : "text-ink-2 hover:bg-surface-hover hover:text-ink",
      open && "bg-surface-hover text-ink",
    );

  const underline = (active: boolean) =>
    active ? <span aria-hidden="true" className="absolute inset-x-2 -bottom-1 h-[2px] bg-accent" /> : null;

  return (
    <nav ref={navRef} aria-label={t("nav.label")} className={cx("min-w-0", className)}>
      <ul role="menubar" aria-label={t("nav.label")} className="flex min-w-0 items-center gap-0.5 overflow-hidden">
        {items.map((item) => {
          const Icon = item.icon;
          const active = item.id === activeId;
          if (isNavGroup(item)) {
            const open = openId === item.id;
            const groupPending = item.children.some((c) => c.id === "inter_store") && pending > 0;
            return (
              <li key={item.id} role="none">
                <button
                  ref={(el) => {
                    if (el) itemRefs.current.set(item.id, el);
                    else itemRefs.current.delete(item.id);
                  }}
                  type="button"
                  role="menuitem"
                  aria-haspopup="menu"
                  aria-expanded={open}
                  tabIndex={item.id === tabStop ? 0 : -1}
                  onFocus={() => setFocusId(item.id)}
                  onClick={() => (open ? setOpenId(null) : openAt(item.id, 0))}
                  onKeyDown={(e) => onBarKeyDown(e, item)}
                  className={itemCls(active, open)}
                >
                  <Icon aria-hidden="true" className="hidden h-4 w-4 shrink-0 text-ink-3 2xl:block" />
                  <span>{item.name}</span>
                  {groupPending && badge(pending)}
                  <ChevronDown aria-hidden="true" className={cx("h-3.5 w-3.5 text-ink-3 transition-transform duration-100", open && "rotate-180")} />
                  {underline(active)}
                </button>
              </li>
            );
          }
          return (
            <li key={item.id} role="none">
              <Link
                ref={(el) => {
                  if (el) itemRefs.current.set(item.id, el);
                  else itemRefs.current.delete(item.id);
                }}
                to={item.path}
                role="menuitem"
                aria-current={active ? "page" : undefined}
                aria-keyshortcuts={item.key || undefined}
                tabIndex={item.id === tabStop ? 0 : -1}
                title={item.key ? `${item.name} (${item.key})` : item.name}
                onFocus={() => setFocusId(item.id)}
                onKeyDown={(e) => onBarKeyDown(e, item)}
                onClick={(e) => {
                  e.preventDefault();
                  go(item.path);
                }}
                className={itemCls(active, false)}
              >
                <Icon aria-hidden="true" className="hidden h-4 w-4 shrink-0 text-ink-3 2xl:block" />
                <span>{item.name}</span>
                {item.key && (
                  <span aria-hidden="true" className="hidden 2xl:inline-flex">
                    <Kbd keys={item.key} />
                  </span>
                )}
                {underline(active)}
              </Link>
            </li>
          );
        })}
      </ul>

      {openGroup && (
        <Popover
          anchorRef={anchorRef}
          popRef={popRef}
          matchWidth={false}
          role="menu"
          aria-label={openGroup.name}
          onKeyDown={onMenuKeyDown}
          className="w-[320px] py-1"
        >
          {openGroup.children.map((child, idx) => {
            const ChildIcon = child.icon;
            const active = isPathActive(child.path, location.pathname);
            return (
              <Link
                key={child.id}
                ref={(el) => {
                  menuItemRefs.current[idx] = el;
                }}
                to={child.path}
                role="menuitem"
                tabIndex={idx === menuIndex ? 0 : -1}
                aria-current={active ? "page" : undefined}
                aria-keyshortcuts={child.key || undefined}
                onMouseEnter={() => setMenuIndex(idx)}
                onClick={(e) => {
                  e.preventDefault();
                  go(child.path);
                }}
                className={cx(
                  "relative flex items-start gap-2.5 px-3 py-2 text-sm text-ink focus:outline-none",
                  idx === menuIndex ? "bg-accent-soft" : "hover:bg-surface-hover",
                )}
              >
                {active && <span aria-hidden="true" className="absolute inset-y-1 left-0 w-[3px] bg-accent" />}
                <ChildIcon aria-hidden="true" className="mt-0.5 h-4 w-4 shrink-0 text-ink-2" />
                <span className="flex min-w-0 flex-1 flex-col">
                  <span className={cx("truncate", active && "font-medium")}>
                    {child.name}
                    {active && <span className="sr-only"> (current screen)</span>}
                  </span>
                  {child.description && <span className="truncate text-xs text-ink-3">{child.description}</span>}
                </span>
                {child.id === "inter_store" && pending > 0 && badge(pending)}
                {child.key && <Kbd keys={child.key} className="mt-0.5" />}
              </Link>
            );
          })}
        </Popover>
      )}
    </nav>
  );
};

export default TopNav;
