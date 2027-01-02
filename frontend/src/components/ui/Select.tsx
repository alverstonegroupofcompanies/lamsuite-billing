import React, { useEffect, useId, useMemo, useRef, useState } from "react";
import { advanceAfterPick } from "../../lib/keyboard/enterFlow";
import { Check, ChevronDown, Search } from "lucide-react";
import { cx } from "./cx";
import { fieldBase, fieldSizes } from "./Input";
import { useVirtualRows } from "./useVirtualRows";
import { Popover } from "./Popover";
import { useModalEscape } from "../../lib/ui/modalEscapeManager";

/**
 * Select and Combobox drawn by the app (a native <select> popup looks
 * different on every OS). Keyboard: ↑/↓ open and move, Home/End, type to
 * jump (Select) or filter (Combobox), Enter picks, Esc closes without
 * changing, Tab picks nothing and moves on. Long lists are virtualised.
 *
 * Esc goes through the app-wide Escape stack (modalEscapeManager), so inside
 * a dialog the first Esc closes only the open list, not the dialog.
 */

export interface SelectOption<T extends string = string> {
  value: T;
  label: string;
  /** Second line or right-hand detail (stock, code…). */
  detail?: string;
  disabled?: boolean;
}

const OPTION_HEIGHT = 32;
const LIST_MAX = 8;

function useOutsideClose(open: boolean, refs: ReadonlyArray<React.RefObject<HTMLElement | null>>, close: () => void) {
  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      const t = e.target as Node;
      if (refs.every((r) => !r.current?.contains(t))) close();
    };
    document.addEventListener("mousedown", onDown);
    return () => document.removeEventListener("mousedown", onDown);
  }, [open, refs, close]);
}

interface ListProps<T extends string> {
  id: string;
  options: ReadonlyArray<SelectOption<T>>;
  active: number;
  selected?: T | null;
  onPick: (o: SelectOption<T>) => void;
  onHover: (i: number) => void;
  empty?: string;
  placement: "below" | "above";
  anchorRef: React.RefObject<HTMLElement | null>;
  popRef: React.RefObject<HTMLDivElement | null>;
}

function OptionList<T extends string>({ id, options, active, selected, onPick, onHover, empty, placement, anchorRef, popRef }: ListProps<T>) {
  const virtual = useVirtualRows(options.length, OPTION_HEIGHT, { enabled: options.length > 60, overscan: 6 });
  useEffect(() => {
    if (active >= 0) virtual.scrollToIndex(active);
  }, [active]);
  return (
    <Popover anchorRef={anchorRef} popRef={popRef} placement={placement} className="flex flex-col overflow-hidden">
    <div
      ref={virtual.containerRef}
      onScroll={virtual.onScroll}
      className="min-h-0 flex-1 overflow-auto py-1"
      style={{ maxHeight: OPTION_HEIGHT * LIST_MAX + 8 }}
    >
      <ul id={id} role="listbox" tabIndex={-1}>
        {options.length === 0 && <li className="px-3 py-2 text-sm text-ink-3">{empty ?? "No matches"}</li>}
        {virtual.padTop > 0 && <li aria-hidden="true" style={{ height: virtual.padTop }} />}
        {options.slice(virtual.start, virtual.end).map((o, k) => {
          const i = virtual.start + k;
          const isActive = i === active;
          const isSelected = selected === o.value;
          return (
            <li
              key={o.value}
              id={`${id}-opt-${i}`}
              role="option"
              aria-selected={isSelected}
              aria-disabled={o.disabled || undefined}
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => !o.disabled && onPick(o)}
              onMouseMove={() => !isActive && onHover(i)}
              style={{ height: OPTION_HEIGHT }}
              className={cx(
                "flex cursor-pointer items-center gap-2 px-3 text-sm",
                isActive ? "bg-accent-soft text-ink" : "text-ink",
                o.disabled && "cursor-not-allowed text-ink-disabled",
              )}
            >
              <Check aria-hidden="true" className={cx("h-4 w-4 shrink-0 text-accent", !isSelected && "invisible")} />
              <span className="min-w-0 flex-1 truncate">{o.label}</span>
              {o.detail && <span className="shrink-0 text-xs text-ink-3">{o.detail}</span>}
            </li>
          );
        })}
        {virtual.padBottom > 0 && <li aria-hidden="true" style={{ height: virtual.padBottom }} />}
      </ul>
    </div>
    </Popover>
  );
}

function nextEnabled<T extends string>(options: ReadonlyArray<SelectOption<T>>, from: number, step: 1 | -1): number {
  if (options.length === 0) return -1;
  let i = from;
  for (let n = 0; n < options.length; n += 1) {
    i = (i + step + options.length) % options.length;
    if (!options[i].disabled) return i;
  }
  return from;
}

export interface SelectProps<T extends string> {
  value: T | null;
  onChange: (value: T) => void;
  options: ReadonlyArray<SelectOption<T>>;
  placeholder?: string;
  size?: keyof typeof fieldSizes;
  disabled?: boolean;
  id?: string;
  className?: string;
  placement?: "below" | "above";
  "aria-label"?: string;
  "aria-describedby"?: string;
  "aria-invalid"?: boolean;
}

export function Select<T extends string>({
  value,
  onChange,
  options,
  placeholder = "Choose…",
  size = "md",
  disabled,
  id,
  className,
  placement = "below",
  ...aria
}: SelectProps<T>) {
  const listId = useId();
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(-1);
  const wrapRef = useRef<HTMLDivElement>(null);
  const popRef = useRef<HTMLDivElement>(null);
  const typed = useRef({ text: "", at: 0 });
  const selectedIndex = options.findIndex((o) => o.value === value);
  const current = selectedIndex >= 0 ? options[selectedIndex] : null;

  const close = React.useCallback(() => setOpen(false), []);
  const refs = useMemo(() => [wrapRef, popRef], []);
  useOutsideClose(open, refs, close);
  useModalEscape(open, close);

  const openList = (at?: number) => {
    if (disabled) return;
    setActive(at ?? (selectedIndex >= 0 ? selectedIndex : nextEnabled(options, -1, 1)));
    setOpen(true);
  };
  const pick = (o: SelectOption<T>) => {
    onChange(o.value);
    setOpen(false);
  };

  const onKeyDown = (e: React.KeyboardEvent<HTMLButtonElement>) => {
    switch (e.key) {
      case "ArrowDown":
        e.preventDefault();
        if (!open) openList();
        else setActive((a) => nextEnabled(options, a, 1));
        return;
      case "ArrowUp":
        e.preventDefault();
        if (!open) openList();
        else setActive((a) => nextEnabled(options, a, -1));
        return;
      case "Home":
        if (open) {
          e.preventDefault();
          setActive(nextEnabled(options, -1, 1));
        }
        return;
      case "End":
        if (open) {
          e.preventDefault();
          setActive(nextEnabled(options, options.length, -1));
        }
        return;
      case "Enter":
      case " ":
        if (open) {
          e.preventDefault();
          const o = options[active];
          if (o && !o.disabled) pick(o);
          if (e.key === "Enter") advanceAfterPick(e.currentTarget);
        } else if (e.key === " ") {
          e.preventDefault();
          openList();
        }
        // Closed + Enter: let FormFlow move to the next field.
        return;
      case "Tab":
        setOpen(false);
        return;
      default:
        if (e.key.length === 1 && !e.altKey && !e.ctrlKey && !e.metaKey) {
          const now = Date.now();
          typed.current.text = now - typed.current.at > 700 ? e.key : typed.current.text + e.key;
          typed.current.at = now;
          const q = typed.current.text.toLowerCase();
          const hit = options.findIndex((o) => !o.disabled && o.label.toLowerCase().startsWith(q));
          if (hit >= 0) {
            if (open) setActive(hit);
            else onChange(options[hit].value);
          }
        }
    }
  };

  return (
    <div ref={wrapRef} className={cx("relative", className)}>
      <button
        id={id}
        type="button"
        role="combobox"
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={open ? listId : undefined}
        aria-activedescendant={open && active >= 0 ? `${listId}-opt-${active}` : undefined}
        disabled={disabled}
        onClick={() => (open ? setOpen(false) : openList())}
        onKeyDown={onKeyDown}
        className={cx(fieldBase, fieldSizes[size], "flex items-center gap-2 pr-2 text-left")}
        {...aria}
      >
        <span className={cx("min-w-0 flex-1 truncate", !current && "text-ink-3")}>{current?.label ?? placeholder}</span>
        <ChevronDown aria-hidden="true" className="h-4 w-4 shrink-0 text-ink-3" />
      </button>
      {open && (
        <OptionList
          id={listId}
          options={options}
          active={active}
          selected={value}
          onPick={pick}
          onHover={setActive}
          placement={placement}
          anchorRef={wrapRef}
          popRef={popRef}
        />
      )}
    </div>
  );
}

export interface ComboboxProps<T extends string> {
  /** The chosen option's value, or null. */
  value: T | null;
  onChange: (value: T | null, option: SelectOption<T> | null) => void;
  options: ReadonlyArray<SelectOption<T>>;
  /** Text in the field. Controlled so callers can search a server. */
  query: string;
  onQueryChange: (query: string) => void;
  /** Filter locally. Turn off when `options` already come filtered from a search. */
  filterLocally?: boolean;
  placeholder?: string;
  size?: keyof typeof fieldSizes;
  disabled?: boolean;
  loading?: boolean;
  emptyText?: string;
  /** Offer "Add …" when nothing matches. */
  onCreate?: (query: string) => void;
  id?: string;
  className?: string;
  placement?: "below" | "above";
  inputRef?: React.Ref<HTMLInputElement>;
  "aria-label"?: string;
  "aria-describedby"?: string;
  "aria-invalid"?: boolean;
}

export function Combobox<T extends string>({
  value,
  onChange,
  options,
  query,
  onQueryChange,
  filterLocally = true,
  placeholder,
  size = "md",
  disabled,
  loading,
  emptyText,
  onCreate,
  id,
  className,
  placement = "below",
  inputRef,
  ...aria
}: ComboboxProps<T>) {
  const listId = useId();
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const wrapRef = useRef<HTMLDivElement>(null);
  const popRef = useRef<HTMLDivElement>(null);
  const close = React.useCallback(() => setOpen(false), []);
  const refs = useMemo(() => [wrapRef, popRef], []);
  useOutsideClose(open, refs, close);
  useModalEscape(open, close);

  const shown = useMemo(() => {
    if (!filterLocally || !query.trim()) return options;
    const q = query.trim().toLowerCase();
    return options.filter((o) => o.label.toLowerCase().includes(q) || o.detail?.toLowerCase().includes(q));
  }, [options, query, filterLocally]);

  useEffect(() => {
    setActive(shown.length ? nextEnabled(shown, -1, 1) : -1);
  }, [shown]);

  const pick = (o: SelectOption<T>) => {
    onChange(o.value, o);
    onQueryChange(o.label);
    setOpen(false);
  };

  const onKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if ((e.nativeEvent as KeyboardEvent).isComposing) return;
    switch (e.key) {
      case "ArrowDown":
        e.preventDefault();
        if (!open) setOpen(true);
        else setActive((a) => nextEnabled(shown, a, 1));
        return;
      case "ArrowUp":
        e.preventDefault();
        if (!open) setOpen(true);
        else setActive((a) => nextEnabled(shown, a, -1));
        return;
      case "Enter":
        if (open) {
          e.preventDefault();
          const o = shown[active];
          if (o && !o.disabled) {
            pick(o);
            advanceAfterPick(e.currentTarget);
          }
          else if (shown.length === 0 && onCreate && query.trim()) {
            onCreate(query.trim());
            setOpen(false);
          }
        }
        return;
      case "Tab":
        setOpen(false);
        return;
    }
  };

  return (
    <div ref={wrapRef} className={cx("relative", className)}>
      <div className="relative flex items-center">
        <Search aria-hidden="true" className="pointer-events-none absolute left-2.5 h-4 w-4 text-ink-3" />
        <input
          ref={inputRef}
          id={id}
          type="text"
          role="combobox"
          aria-autocomplete="list"
          aria-expanded={open}
          aria-controls={open ? listId : undefined}
          aria-activedescendant={open && active >= 0 ? `${listId}-opt-${active}` : undefined}
          aria-busy={loading || undefined}
          autoComplete="off"
          spellCheck={false}
          disabled={disabled}
          placeholder={placeholder}
          value={query}
          onChange={(e) => {
            onQueryChange(e.target.value);
            if (value !== null) onChange(null, null);
            setOpen(true);
          }}
          onFocus={(e) => e.currentTarget.select()}
          onKeyDown={onKeyDown}
          className={cx(fieldBase, fieldSizes[size], "pl-8")}
          {...aria}
        />
      </div>
      {open && (
        <div className="contents">
          {shown.length === 0 && onCreate && query.trim() && !loading ? (
            <Popover anchorRef={wrapRef} popRef={popRef} placement={placement} className="py-1">
              <button
                type="button"
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => {
                  onCreate(query.trim());
                  setOpen(false);
                }}
                className="flex h-8 w-full items-center px-3 text-left text-sm text-accent hover:bg-accent-soft"
              >
                Add “{query.trim()}” (Enter)
              </button>
            </Popover>
          ) : (
            <OptionList
              id={listId}
              options={shown}
              active={active}
              selected={value}
              onPick={pick}
              onHover={setActive}
              empty={loading ? "Searching…" : emptyText}
              placement={placement}
              anchorRef={wrapRef}
              popRef={popRef}
            />
          )}
        </div>
      )}
    </div>
  );
}

export default Select;
