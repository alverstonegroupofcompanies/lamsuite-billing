import React, { useRef, useState } from "react";
import { Link, useLocation, useNavigate } from "react-router-dom";
import { useI18n } from "../lib/i18n/I18nContext";
import { requestKeyboardNavigation } from "../lib/keyboard/navigationGuard";
import { buildNavHierarchy, filterNav, isNavGroup, isPathActive, type NavChildItem } from "./TopNav";
import { QuickActionIcon, type QuickActionIconId } from "./icons/QuickActionIcons";
import { cx } from "./ui/cx";

/** The screens on the bar, in shortcut-key order (F1, F2, Shift+F2, F3 …); no key goes last. */
const ORDER: QuickActionIconId[] = [
  "pos",
  "purchases",
  "purchase_returns",
  "stock",
  "reports",
  "masters",
  "bills",
  "sales_returns",
  "expenses",
];

/**
 * One-click row under the menu. Names, routes, keys and visibility all come from
 * the menu itself, so the two can never disagree. One Tab stop; ←/→ move inside.
 */
export const QuickActionBar: React.FC<{ enabledMenus: string[] }> = ({ enabledMenus }) => {
  const { t } = useI18n();
  const { pathname } = useLocation();
  const navigate = useNavigate();
  const [focusId, setFocusId] = useState<string | null>(null);
  const refs = useRef(new Map<string, HTMLAnchorElement>());

  const allowed = new Map<string, Omit<NavChildItem, "description" | "menuId">>(
    filterNav(buildNavHierarchy(t), enabledMenus)
      .flatMap((item) => (isNavGroup(item) ? item.children : [item]))
      .map((item) => [item.id, item]),
  );
  const order = ORDER.filter((id) => allowed.has(id));
  if (order.length === 0) return null;

  const tabStop =
    order.find((id) => id === focusId) ??
    order.find((id) => isPathActive(allowed.get(id)!.path, pathname)) ??
    order[0];

  const onKeyDown = (e: React.KeyboardEvent, id: QuickActionIconId) => {
    const at = order.indexOf(id);
    const to = { ArrowRight: at + 1, ArrowLeft: at - 1 + order.length, Home: 0, End: order.length - 1 }[e.key];
    if (to === undefined) return;
    e.preventDefault();
    refs.current.get(order[to % order.length])?.focus();
  };

  return (
    <div
      role="toolbar"
      aria-label={t("layout.quick_actions")}
      className="flex shrink-0 items-stretch gap-0.5 overflow-x-auto border-b border-line bg-surface px-2 py-1"
    >
      {order.map((id) => {
        const item = allowed.get(id)!;
        const active = isPathActive(item.path, pathname);
        return (
          <Link
            key={id}
            ref={(el) => {
              if (el) refs.current.set(id, el);
              else refs.current.delete(id);
            }}
            to={item.path}
            aria-current={active ? "page" : undefined}
            aria-keyshortcuts={item.key || undefined}
            title={item.key ? `${item.name} (${item.key})` : item.name}
            tabIndex={id === tabStop ? 0 : -1}
            onFocus={() => setFocusId(id)}
            onKeyDown={(e) => onKeyDown(e, id)}
            // A click must not pull the cursor out of the entry row on screen.
            onMouseDown={(e) => e.preventDefault()}
            onClick={(e) => {
              e.preventDefault();
              if (requestKeyboardNavigation(item.path)) navigate(item.path);
            }}
            className={cx(
              "ui-focus flex min-w-min flex-col items-center justify-start gap-0.5 rounded border px-1 py-0.5 text-xs font-medium text-ink",
              active ? "border-accent bg-accent-soft" : "border-transparent hover:bg-surface-hover",
            )}
          >
            <QuickActionIcon id={id} className="h-8 w-8" />
            <span className="flex items-center gap-1 text-center leading-tight">
              {item.name}
              {item.key && (
                <span aria-hidden="true" className="shrink-0 whitespace-nowrap rounded border border-line bg-surface-subtle px-1 text-ink-3">
                  {item.key}
                </span>
              )}
            </span>
          </Link>
        );
      })}
    </div>
  );
};

export default QuickActionBar;
