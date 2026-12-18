import React, { useEffect, useId, useMemo, useRef, useState } from "react";
import { Calendar, ChevronLeft, ChevronRight } from "lucide-react";
import { cx } from "./cx";
import { fieldBase, fieldSizes } from "./Input";
import { useModalEscape } from "../../lib/ui/modalEscapeManager";
import { Popover } from "./Popover";

/**
 * Date field in dd/mm/yyyy. The value is ISO "yyyy-mm-dd" (what the API uses).
 * Type the date (separators optional: 170126, 17/1/26, 17-01-2026) or press
 * Alt+↓ to open the calendar. Calendar keys: arrows move a day/week,
 * PageUp/PageDown a month, Shift+PageUp/PageDown a year, Home/End the week,
 * Enter picks, Esc closes. "t" types today.
 */

const pad = (n: number) => String(n).padStart(2, "0");
export const toIso = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;

export function fromIso(iso: string | null | undefined): Date | null {
  if (!iso) return null;
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(iso);
  if (!m) return null;
  const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  return Number.isNaN(d.getTime()) ? null : d;
}

export function formatDmy(iso: string | null | undefined): string {
  const d = fromIso(iso);
  return d ? `${pad(d.getDate())}/${pad(d.getMonth() + 1)}/${d.getFullYear()}` : "";
}

/** Parse typed dd/mm/yyyy (and short forms) to ISO, or null if not a real date. */
export function parseDmy(text: string, today: Date = new Date()): string | null {
  const t = text.trim().toLowerCase();
  if (!t) return null;
  if (t === "t" || t === "today") return toIso(today);
  let d: number, m: number, y: number;
  const parts = t.split(/[/.\-\s]+/).filter(Boolean);
  if (parts.length === 3) {
    [d, m, y] = parts.map(Number);
  } else if (parts.length === 2) {
    [d, m] = parts.map(Number);
    y = today.getFullYear();
  } else if (/^\d{6}$/.test(t) || /^\d{8}$/.test(t)) {
    d = Number(t.slice(0, 2));
    m = Number(t.slice(2, 4));
    y = Number(t.slice(4));
  } else {
    return null;
  }
  if ([d, m, y].some((n) => !Number.isInteger(n))) return null;
  if (y < 100) y += 2000;
  const date = new Date(y, m - 1, d);
  if (date.getFullYear() !== y || date.getMonth() !== m - 1 || date.getDate() !== d) return null;
  return toIso(date);
}

const WEEKDAYS = ["Mo", "Tu", "We", "Th", "Fr", "Sa", "Su"];
const MONTHS = [
  "January", "February", "March", "April", "May", "June",
  "July", "August", "September", "October", "November", "December",
];

function addDays(d: Date, n: number) {
  const x = new Date(d);
  x.setDate(x.getDate() + n);
  return x;
}
function addMonths(d: Date, n: number) {
  const x = new Date(d.getFullYear(), d.getMonth() + n, 1);
  const last = new Date(x.getFullYear(), x.getMonth() + 1, 0).getDate();
  x.setDate(Math.min(d.getDate(), last));
  return x;
}

export interface DatePickerProps {
  value: string | null;
  onChange: (iso: string | null) => void;
  min?: string;
  max?: string;
  size?: keyof typeof fieldSizes;
  disabled?: boolean;
  id?: string;
  className?: string;
  placeholder?: string;
  "aria-label"?: string;
  "aria-describedby"?: string;
  "aria-invalid"?: boolean;
}

export const DatePicker: React.FC<DatePickerProps> = ({
  value,
  onChange,
  min,
  max,
  size = "md",
  disabled,
  id,
  className,
  placeholder = "dd/mm/yyyy",
  ...aria
}) => {
  const gridId = useId();
  const [text, setText] = useState(formatDmy(value));
  const [open, setOpen] = useState(false);
  const [cursor, setCursor] = useState<Date>(() => fromIso(value) ?? new Date());
  const [invalid, setInvalid] = useState(false);
  const wrapRef = useRef<HTMLDivElement>(null);
  const popRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const gridRef = useRef<HTMLTableElement>(null);

  useEffect(() => setText(formatDmy(value)), [value]);

  const close = React.useCallback(() => {
    setOpen(false);
    inputRef.current?.focus();
  }, []);
  useModalEscape(open, close);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      const t = e.target as Node;
      if (!wrapRef.current?.contains(t) && !popRef.current?.contains(t)) setOpen(false);
    };
    document.addEventListener("mousedown", onDown);
    return () => document.removeEventListener("mousedown", onDown);
  }, [open]);

  useEffect(() => {
    if (open) gridRef.current?.querySelector<HTMLButtonElement>('[data-cursor="true"]')?.focus();
  }, [open, cursor]);

  const outOfRange = (iso: string) => (min !== undefined && iso < min) || (max !== undefined && iso > max);

  const commitText = () => {
    if (!text.trim()) {
      setInvalid(false);
      if (value !== null) onChange(null);
      return;
    }
    const iso = parseDmy(text);
    if (!iso || outOfRange(iso)) {
      setInvalid(true);
      return;
    }
    setInvalid(false);
    setText(formatDmy(iso));
    if (iso !== value) onChange(iso);
  };

  const pick = (d: Date) => {
    const iso = toIso(d);
    if (outOfRange(iso)) return;
    onChange(iso);
    setText(formatDmy(iso));
    setInvalid(false);
    close();
  };

  const openCalendar = () => {
    if (disabled) return;
    setCursor(fromIso(parseDmy(text) ?? value) ?? new Date());
    setOpen(true);
  };

  const weeks = useMemo(() => {
    const first = new Date(cursor.getFullYear(), cursor.getMonth(), 1);
    const offset = (first.getDay() + 6) % 7; // Monday first
    const start = addDays(first, -offset);
    return Array.from({ length: 6 }, (_, w) => Array.from({ length: 7 }, (_, i) => addDays(start, w * 7 + i)));
  }, [cursor]);

  const onGridKey = (e: React.KeyboardEvent) => {
    const map: Record<string, () => Date> = {
      ArrowLeft: () => addDays(cursor, -1),
      ArrowRight: () => addDays(cursor, 1),
      ArrowUp: () => addDays(cursor, -7),
      ArrowDown: () => addDays(cursor, 7),
      PageUp: () => addMonths(cursor, e.shiftKey ? -12 : -1),
      PageDown: () => addMonths(cursor, e.shiftKey ? 12 : 1),
      Home: () => addDays(cursor, -((cursor.getDay() + 6) % 7)),
      End: () => addDays(cursor, 6 - ((cursor.getDay() + 6) % 7)),
    };
    if (map[e.key]) {
      e.preventDefault();
      setCursor(map[e.key]());
    } else if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      pick(cursor);
    } else if (e.key === "Tab") {
      setOpen(false);
    }
  };

  const todayIso = toIso(new Date());

  return (
    <div ref={wrapRef} className={cx("relative", className)}>
      <div className="relative flex items-center">
        <input
          ref={inputRef}
          id={id}
          type="text"
          inputMode="numeric"
          autoComplete="off"
          spellCheck={false}
          placeholder={placeholder}
          disabled={disabled}
          value={text}
          aria-invalid={invalid || aria["aria-invalid"] || undefined}
          aria-label={aria["aria-label"]}
          aria-describedby={aria["aria-describedby"]}
          aria-haspopup="dialog"
          aria-expanded={open}
          onChange={(e) => setText(e.target.value)}
          onBlur={commitText}
          onKeyDown={(e) => {
            if (e.altKey && e.key === "ArrowDown") {
              e.preventDefault();
              openCalendar();
            } else if (e.key === "Enter") {
              commitText(); // FormFlow then moves on
            }
          }}
          className={cx(fieldBase, fieldSizes[size], "pr-8 tabular")}
        />
        <button
          type="button"
          tabIndex={-1}
          aria-label="Open calendar (Alt+Down)"
          disabled={disabled}
          onClick={() => (open ? setOpen(false) : openCalendar())}
          className="absolute right-1 flex h-6 w-6 items-center justify-center rounded text-ink-3 hover:bg-surface-hover hover:text-ink"
        >
          <Calendar aria-hidden="true" className="h-4 w-4" />
        </button>
      </div>
      {invalid && <span className="sr-only" role="alert">Enter a valid date as dd/mm/yyyy</span>}
      {open && (
        <Popover
          anchorRef={wrapRef}
          popRef={popRef}
          matchWidth={false}
          role="dialog"
          aria-label="Choose date"
          className="w-[264px] p-2"
        >
          <div className="mb-1 flex items-center justify-between">
            <button
              type="button"
              tabIndex={-1}
              aria-label="Previous month (Page Up)"
              onClick={() => setCursor(addMonths(cursor, -1))}
              className="flex h-7 w-7 items-center justify-center rounded text-ink-2 hover:bg-surface-hover"
            >
              <ChevronLeft aria-hidden="true" className="h-4 w-4" />
            </button>
            <span className="text-sm font-medium text-ink" aria-live="polite">
              {MONTHS[cursor.getMonth()]} {cursor.getFullYear()}
            </span>
            <button
              type="button"
              tabIndex={-1}
              aria-label="Next month (Page Down)"
              onClick={() => setCursor(addMonths(cursor, 1))}
              className="flex h-7 w-7 items-center justify-center rounded text-ink-2 hover:bg-surface-hover"
            >
              <ChevronRight aria-hidden="true" className="h-4 w-4" />
            </button>
          </div>
          <table ref={gridRef} id={gridId} role="grid" className="w-full border-collapse text-center" onKeyDown={onGridKey}>
            <thead>
              <tr>
                {WEEKDAYS.map((w) => (
                  <th key={w} scope="col" className="h-7 text-xs font-medium text-ink-3">
                    {w}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {weeks.map((week, wi) => (
                <tr key={wi}>
                  {week.map((d) => {
                    const iso = toIso(d);
                    const inMonth = d.getMonth() === cursor.getMonth();
                    const isCursor = iso === toIso(cursor);
                    const isSelected = iso === value;
                    const isToday = iso === todayIso;
                    const blocked = outOfRange(iso);
                    return (
                      <td key={iso} className="p-0">
                        <button
                          type="button"
                          tabIndex={isCursor ? 0 : -1}
                          data-cursor={isCursor}
                          aria-selected={isSelected}
                          aria-current={isToday ? "date" : undefined}
                          aria-label={`${d.getDate()} ${MONTHS[d.getMonth()]} ${d.getFullYear()}`}
                          disabled={blocked}
                          onClick={() => pick(d)}
                          className={cx(
                            "ui-focus h-8 w-8 rounded text-sm tabular",
                            isSelected
                              ? "bg-accent text-accent-ink"
                              : inMonth
                                ? "text-ink hover:bg-surface-hover"
                                : "text-ink-3 hover:bg-surface-hover",
                            isToday && !isSelected && "font-semibold underline underline-offset-2",
                            blocked && "cursor-not-allowed text-ink-disabled line-through hover:bg-transparent",
                          )}
                        >
                          {d.getDate()}
                        </button>
                      </td>
                    );
                  })}
                </tr>
              ))}
            </tbody>
          </table>
          <div className="mt-1 flex items-center justify-between border-t border-line-soft pt-1.5 text-xs text-ink-3">
            <span>PgUp/PgDn month</span>
            <button type="button" tabIndex={-1} onClick={() => pick(new Date())} className="rounded px-1.5 py-0.5 text-accent hover:bg-accent-soft">
              Today (T)
            </button>
          </div>
        </Popover>
      )}
    </div>
  );
};

export default DatePicker;
