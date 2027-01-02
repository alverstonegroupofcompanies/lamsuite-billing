import React, { useState, useEffect, useRef } from "react";
import { advanceAfterPick } from "../lib/keyboard/enterFlow";
import { Plus, Minus } from "lucide-react";
import {
  normalizePackLoose,
} from "../lib/billing/unitConversion";
import { parseQuantityInput, sanitizeQuantityText, type StrictQuantityConfig } from "../lib/units/quantityInput";

interface SmartQtyInputProps {
  packs: number;
  loose: number;
  unitsPerPack: number;
  packName?: string;
  looseName?: string;
  allowLoose?: boolean;
  /** Floor of the stepper in the single box; free quantity goes down to 0. */
  minPacks?: number;
  disabled?: boolean;
  autoFocusPackOnMount?: boolean;
  inputId?: string;
  onChange: (packs: number, loose: number) => void;
  onEnter?: () => void;
  onFocusInput?: () => void;
  onBlurInput?: () => void;
  className?: string;
  /**
   * Render as three table cells (Pack, Conv., Loose) instead of one combined
   * control. The parent must be a <tr>.
   */
  asCells?: boolean;
  /**
   * One box counting loose units, reported as `packs`; with `asCells` it spans
   * the Pack, Conv. and Loose columns. Give `unitsPerPack={1}` and `allowLoose={false}` with it.
   */
  looseOnly?: boolean;
  /** Content of the Conv. cell; only used with `asCells`. */
  conversionCell?: React.ReactNode;
}

export const SmartQtyInput: React.FC<SmartQtyInputProps> = ({
  packs,
  loose,
  unitsPerPack,
  packName = "pack",
  looseName = "pc",
  allowLoose = true,
  minPacks = 1,
  disabled = false,
  autoFocusPackOnMount = false,
  inputId,
  onChange,
  onEnter,
  onFocusInput,
  onBlurInput,
  className = "",
  asCells = false,
  conversionCell,
  looseOnly = false,
}) => {
  const upp = Math.max(1, Number(unitsPerPack) || 1);
  const isLooseAllowed = allowLoose && upp > 1;

  // Local text representation for smooth typing
  const [packText, setPackText] = useState(packs.toString());
  const [looseText, setLooseText] = useState(loose.toString());
  const [isFocused, setIsFocused] = useState(false);
  const [showNormalizedHighlight, setShowNormalizedHighlight] = useState(false);
  const [errorText, setErrorText] = useState("");

  const packInputRef = useRef<HTMLInputElement>(null);
  const looseInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (autoFocusPackOnMount) {
      setTimeout(() => {
        packInputRef.current?.focus();
        packInputRef.current?.select();
      }, 30);
    }
  }, [autoFocusPackOnMount]);

  useEffect(() => {
    if (!isFocused) {
      setPackText(packs.toString());
      setLooseText(loose.toString());
    }
  }, [packs, loose, isFocused]);

  const config: StrictQuantityConfig = {
    units_per_pack: upp,
    pack_unit_name: packName,
    loose_unit_name: looseName,
    allow_loose_sale: isLooseAllowed,
    // Tablets and pieces are counted whole.
    allowDecimal: looseOnly ? false : undefined,
  };

  const totalBaseUnits = Math.round((packs * upp + loose) * 1000) / 1000;

  // --- Handlers for Pack Input ---
  const handlePackChange = (newPacks: number) => {
    const p = Math.max(0, newPacks);
    setErrorText("");
    setPackText(p.toString());
    onChange(p, loose);
  };

  const onPackInputChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const raw = e.target.value;
    const sanitized = sanitizeQuantityText(raw, config);
    setPackText(sanitized);

    if (raw.trim() !== sanitized.trim()) {
      setErrorText("Use digits only (for example 2 or 2+5).");
    }

    if (sanitized.includes("+")) {
      const parsed = parseQuantityInput(sanitized, config);
      if (!parsed.ok) {
        setErrorText(parsed.error ?? "");
        return;
      }
      setErrorText("");
      setPackText(parsed.packs.toString());
      setLooseText(parsed.loose.toString());
      onChange(parsed.packs, parsed.loose);

      setTimeout(() => {
        looseInputRef.current?.focus();
        looseInputRef.current?.select();
      }, 10);
      return;
    }

    if (sanitized === "" || sanitized === ".") {
      // Allow the empty intermediate state while the user is typing, but keep
      // the error raised by rejected characters.
      if (!raw.trim()) setErrorText("");
      return;
    }

    if (!isLooseAllowed) {
      const parsed = parseQuantityInput(sanitized, config);
      if (!parsed.ok) {
        setErrorText(parsed.error ?? "");
        return;
      }
      setErrorText("");
      onChange(parsed.packs + parsed.loose, 0);
      return;
    }

    const num = Number(sanitized);
    if (!Number.isFinite(num)) {
      setErrorText("Enter a valid number.");
      return;
    }
    if (!Number.isInteger(num)) {
      setErrorText("Packs must be a whole number. Use 2+5 for two packs and five loose units.");
      return;
    }
    setErrorText("");
    onChange(num, loose);
  };

  const onPackKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "Enter") {
      e.preventDefault();
      const num = parseFloat(packText) || 0;
      onChange(num, loose);
      if (onEnter) onEnter();
      else advanceAfterPick(e.currentTarget);
      return;
    }

    if (e.key === "+") {
      e.preventDefault();
      looseInputRef.current?.focus();
      looseInputRef.current?.select();
      return;
    }

    if (e.key === "ArrowUp") {
      e.preventDefault();
      handlePackChange(packs + 1);
      return;
    }

    if (e.key === "ArrowDown") {
      e.preventDefault();
      handlePackChange(Math.max(0, packs - 1));
      return;
    }

    if (e.key === "ArrowRight" && packInputRef.current) {
      const input = packInputRef.current;
      if (input.selectionStart === input.value.length && isLooseAllowed) {
        e.preventDefault();
        looseInputRef.current?.focus();
        looseInputRef.current?.select();
      }
    }
  };

  const onPackBlur = () => {
    setIsFocused(false);
    if (errorText) {
      setPackText(packs.toString());
      setLooseText(loose.toString());
      return;
    }
    const num = packText === "" ? packs : Number(packText);
    if (Number.isFinite(num)) {
      setPackText(num.toString());
      onChange(num, loose);
    }
  };

  // --- Handlers for Loose Input ---
  const handleLooseChange = (newLoose: number) => {
    const l = Math.max(0, newLoose);
    const norm = normalizePackLoose(packs, l, upp);
    if (norm.isNormalized) {
      setShowNormalizedHighlight(true);
      setTimeout(() => setShowNormalizedHighlight(false), 1200);
    }
    setPackText(norm.packs.toString());
    setLooseText(norm.loose.toString());
    onChange(norm.packs, norm.loose);
  };

  const onLooseInputChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const raw = e.target.value;
    const digits = raw.replace(/[^\d]/g, "");
    if (raw !== digits) {
      setErrorText("Loose units must be a whole number.");
    } else {
      setErrorText("");
    }
    setLooseText(digits);

    if (digits === "") return;
    const num = Number(digits);
    if (!Number.isFinite(num)) return;

    if (num >= upp) {
      // Auto-normalize if typed value exceeds pack size
      const norm = normalizePackLoose(packs, num, upp);
      setShowNormalizedHighlight(true);
      setTimeout(() => setShowNormalizedHighlight(false), 1200);
      setPackText(norm.packs.toString());
      setLooseText(norm.loose.toString());
      onChange(norm.packs, norm.loose);
    } else {
      onChange(packs, num);
    }
  };

  const onLooseKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "Enter") {
      e.preventDefault();
      const num = parseFloat(looseText) || 0;
      const norm = normalizePackLoose(packs, num, upp);
      setPackText(norm.packs.toString());
      setLooseText(norm.loose.toString());
      onChange(norm.packs, norm.loose);
      if (onEnter) onEnter();
      else advanceAfterPick(e.currentTarget);
      return;
    }

    if (e.key === "ArrowUp") {
      e.preventDefault();
      handleLooseChange(loose + 1);
      return;
    }

    if (e.key === "ArrowDown") {
      e.preventDefault();
      handleLooseChange(Math.max(0, loose - 1));
      return;
    }

    if (e.key === "Backspace" && (looseText === "" || looseText === "0") && packInputRef.current) {
      e.preventDefault();
      packInputRef.current.focus();
      packInputRef.current.select();
      return;
    }

    if (e.key === "ArrowLeft" && looseInputRef.current && packInputRef.current) {
      const input = looseInputRef.current;
      if (input.selectionStart === 0) {
        e.preventDefault();
        packInputRef.current.focus();
        packInputRef.current.select();
      }
    }
  };

  const onLooseBlur = () => {
    setIsFocused(false);
    const num = parseFloat(looseText) || 0;
    const norm = normalizePackLoose(packs, num, upp);
    setPackText(norm.packs.toString());
    setLooseText(norm.loose.toString());
    onChange(norm.packs, norm.loose);
  };

  const stop = (e: React.MouseEvent) => e.stopPropagation();

  // --- Non-loose single unit view ---
  if (!isLooseAllowed) {
    const singleControl = (
      <div className={`sheet-single flex flex-col items-center select-none ${className}`}>
        <div className="sheet-qty inline-flex items-center rounded-lg border border-line bg-surface shadow-2xs overflow-hidden focus-within:ring-2 focus-within:ring-accent focus-within:border-accent transition-colors">
          <button
            type="button"
            tabIndex={-1}
            disabled={disabled || packs <= minPacks}
            onClick={() => handlePackChange(Math.max(minPacks, packs - 1))}
            className="sheet-step px-1.5 py-1 text-ink-3 hover:text-ink hover:bg-canvas disabled:opacity-30 transition-colors"
            title="Decrease Quantity"
          >
            <Minus className="h-3 w-3" />
          </button>
          <input
            ref={packInputRef}
            id={inputId ? `${inputId}-pack` : undefined}
            type="text"
            inputMode="numeric"
            disabled={disabled}
            value={packText}
            onFocus={() => {
              setIsFocused(true);
              if (onFocusInput) onFocusInput();
              packInputRef.current?.select();
            }}
            onBlur={() => {
              onPackBlur();
              if (onBlurInput) onBlurInput();
            }}
            aria-invalid={Boolean(errorText)}
            onChange={(e) => {
              const raw = e.target.value;
              const sanitized = sanitizeQuantityText(raw, config);
              setPackText(sanitized);
              if (raw.trim() !== sanitized.trim()) {
                setErrorText("Use digits only.");
                return;
              }
              if (sanitized === "" || sanitized === ".") {
                if (!raw.trim()) setErrorText("");
                return;
              }
              const parsed = parseQuantityInput(sanitized, config);
              if (!parsed.ok) {
                setErrorText(parsed.error ?? "");
                return;
              }
              setErrorText("");
              onChange(parsed.packs + parsed.loose, 0);
            }}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                if (onEnter) onEnter();
              } else if (e.key === "ArrowUp") {
                e.preventDefault();
                handlePackChange(packs + 1);
              } else if (e.key === "ArrowDown") {
                e.preventDefault();
                handlePackChange(Math.max(minPacks, packs - 1));
              }
            }}
            className="w-12 text-center font-semibold text-ink text-xs py-1 px-1 outline-none bg-transparent"
            title="Enter quantity"
          />
          <button
            type="button"
            tabIndex={-1}
            disabled={disabled}
            onClick={() => handlePackChange(packs + 1)}
            className="sheet-step px-1.5 py-1 text-ink-3 hover:text-ink hover:bg-canvas disabled:opacity-30 transition-colors"
            title="Increase Quantity"
          >
            <Plus className="h-3 w-3" />
          </button>
        </div>
        <span className="mt-0.5 text-xs text-ink-3 lowercase">
          {packName || "pcs"}
        </span>
        {errorText && (
          <span role="alert" className="mt-0.5 max-w-[140px] text-center text-xs font-semibold text-danger">
            {errorText}
          </span>
        )}
      </div>
    );
    if (!asCells) return singleControl;
    // A loose-only line has nothing to say about packs: one box across all three columns.
    if (looseOnly) {
      return <td colSpan={3} className="px-1 py-0 text-center" onClick={stop}>{singleControl}</td>;
    }
    return (
      <>
        <td className="px-1 py-0 text-center" onClick={stop}>{singleControl}</td>
        <td className="px-1 py-0 text-center" onClick={stop}>{conversionCell}</td>
        <td className="px-1 py-0 text-center text-ink-3">—</td>
      </>
    );
  }

  const stepButton = "sheet-step px-1 py-1 text-ink-3 hover:text-ink hover:bg-canvas disabled:opacity-20 transition-colors";
  const boxClass = `sheet-qty inline-flex items-center rounded border overflow-hidden ${
    showNormalizedHighlight
      ? "sheet-qty-flash border-warn-line ring-2 ring-warn bg-warn-bg"
      : "border-line bg-surface focus-within:border-accent focus-within:ring-2 focus-within:ring-accent"
  }`;

  if (asCells) {
    const field = (kind: "pack" | "loose") => {
      const isPack = kind === "pack";
      const name = isPack ? packName : looseName;
      const value = isPack ? packs : loose;
      const step = isPack ? handlePackChange : handleLooseChange;
      return (
        <div className="flex items-center justify-center gap-0.5 select-none">
          <div className={boxClass}>
            <button
              type="button"
              tabIndex={-1}
              disabled={disabled || (packs <= 0 && loose <= 0)}
              onClick={() => step(Math.max(0, value - 1))}
              className={stepButton}
              title={`Decrease ${name}`}
            >
              <Minus className="h-3 w-3" />
            </button>
            <input
              ref={isPack ? packInputRef : looseInputRef}
              id={inputId ? `${inputId}-${kind}` : undefined}
              type="text"
              inputMode="numeric"
              disabled={disabled}
              value={isPack ? packText : looseText}
              placeholder="0"
              aria-label={isPack ? "Pack quantity" : "Loose quantity"}
              onChange={isPack ? onPackInputChange : onLooseInputChange}
              onKeyDown={isPack ? onPackKeyDown : onLooseKeyDown}
              onFocus={(e) => {
                setIsFocused(true);
                if (onFocusInput) onFocusInput();
                e.currentTarget.select();
              }}
              onBlur={() => {
                if (isPack) onPackBlur();
                else onLooseBlur();
                if (onBlurInput) onBlurInput();
              }}
              className="w-8 text-center font-semibold text-ink text-sm py-0.5 outline-none bg-transparent"
              title={
                isPack
                  ? `Enter ${packName} count (type '+' or '2+5' to enter loose)`
                  : `Enter loose ${looseName} count. Total: ${totalBaseUnits} ${looseName}`
              }
            />
            <button
              type="button"
              tabIndex={-1}
              disabled={disabled}
              onClick={() => step(value + 1)}
              className={stepButton}
              title={`Increase ${name}`}
            >
              <Plus className="h-3 w-3" />
            </button>
          </div>
          <span className="text-xs text-ink-3 lowercase">{name}</span>
        </div>
      );
    };
    return (
      <>
        <td className="px-1 py-0 text-center" onClick={stop}>
          {field("pack")}
          {errorText && (
            <span role="alert" className="block text-xs font-semibold text-danger">
              {errorText}
            </span>
          )}
        </td>
        <td className="px-1 py-0 text-center" onClick={stop}>{conversionCell}</td>
        <td className="px-1 py-0 text-center" onClick={stop}>{field("loose")}</td>
      </>
    );
  }

  // --- Dual Pack + Loose view ---
  return (
    <div className={`flex flex-col items-center select-none ${className}`}>
      <div
        className={`sheet-pair inline-flex items-center rounded-lg border bg-surface shadow-2xs overflow-hidden transition-colors ${
          showNormalizedHighlight
            ? "border-warn-line ring-2 ring-warn bg-warn-bg"
            : "border-line focus-within:border-accent focus-within:ring-2 focus-within:ring-accent"
        }`}
      >
        {/* Pack Stepper Minus */}
        <button
          type="button"
          tabIndex={-1}
          disabled={disabled || (packs <= 0 && loose <= 0)}
          onClick={() => handlePackChange(Math.max(0, packs - 1))}
          className="sheet-step px-1 py-1 text-ink-3 hover:text-ink hover:bg-canvas disabled:opacity-20 transition-colors"
          title={`Decrease ${packName}`}
        >
          <Minus className="h-3 w-3" />
        </button>

        {/* Pack Input Box */}
        <div className="sheet-part flex items-center bg-surface-subtle px-0.5 rounded">
          <input
            ref={packInputRef}
            id={inputId ? `${inputId}-pack` : undefined}
            type="text"
            inputMode="numeric"
            disabled={disabled}
            value={packText}
            placeholder="0"
            onChange={onPackInputChange}
            onKeyDown={onPackKeyDown}
            onFocus={() => {
              setIsFocused(true);
              if (onFocusInput) onFocusInput();
              packInputRef.current?.select();
            }}
            onBlur={() => {
              onPackBlur();
              if (onBlurInput) onBlurInput();
            }}
            className="w-7 text-center font-semibold text-ink text-xs py-0.5 outline-none bg-transparent"
            title={`Enter ${packName} count (type '+' or '2+5' to enter loose)`}
          />
          <span className="text-xs font-semibold text-ink-3 lowercase select-none pr-1">
            {packName.length > 5 ? packName.slice(0, 4) : packName}
          </span>
        </div>

        {/* Pack Stepper Plus */}
        <button
          type="button"
          tabIndex={-1}
          disabled={disabled}
          onClick={() => handlePackChange(packs + 1)}
          className="sheet-step px-1 py-1 text-ink-3 hover:text-ink hover:bg-canvas disabled:opacity-20 transition-colors"
          title={`Increase ${packName}`}
        >
          <Plus className="h-3 w-3" />
        </button>

        {/* Plus separator */}
        <span className="text-ink-3 font-semibold px-0.5 text-xs select-none">+</span>

        {/* Loose Stepper Minus */}
        <button
          type="button"
          tabIndex={-1}
          disabled={disabled || (loose <= 0 && packs <= 0)}
          onClick={() => handleLooseChange(Math.max(0, loose - 1))}
          className="sheet-step px-1 py-1 text-accent hover:text-accent hover:bg-accent-soft disabled:opacity-20 transition-colors"
          title={`Decrease ${looseName}`}
        >
          <Minus className="h-3 w-3" />
        </button>

        {/* Loose Input Box */}
        <div className="sheet-part flex items-center bg-accent-soft px-0.5 rounded">
          <input
            ref={looseInputRef}
            id={inputId ? `${inputId}-loose` : undefined}
            type="text"
            inputMode="numeric"
            disabled={disabled}
            value={looseText}
            placeholder="0"
            onChange={onLooseInputChange}
            onKeyDown={onLooseKeyDown}
            onFocus={() => {
              setIsFocused(true);
              if (onFocusInput) onFocusInput();
              looseInputRef.current?.select();
            }}
            onBlur={() => {
              onLooseBlur();
              if (onBlurInput) onBlurInput();
            }}
            className="w-7 text-center font-semibold text-accent text-xs py-0.5 outline-none bg-transparent"
            title={`Enter loose ${looseName} count`}
          />
          <span className="text-xs font-semibold text-accent lowercase select-none pr-1">
            {looseName.length > 5 ? looseName.slice(0, 4) : looseName}
          </span>
        </div>

        {/* Loose Stepper Plus */}
        <button
          type="button"
          tabIndex={-1}
          disabled={disabled}
          onClick={() => handleLooseChange(loose + 1)}
          className="sheet-step px-1 py-1 text-accent hover:text-accent hover:bg-accent-soft disabled:opacity-20 transition-colors"
          title={`Increase ${looseName}`}
        >
          <Plus className="h-3 w-3" />
        </button>
      </div>

      {/* Live Total & Conversion Hint */}
      <div className="sheet-hint mt-0.5 text-xs text-ink-3 font-medium whitespace-nowrap">
        <span className="text-accent font-semibold">
          = {totalBaseUnits} {totalBaseUnits === 1 ? looseName : `${looseName}s`}
        </span>
        <span className="text-ink-3 ml-1">
          ({packs} {packs === 1 ? packName : `${packName}s`}
          {loose > 0 ? ` + ${loose} ${loose === 1 ? looseName : `${looseName}s`}` : ""})
        </span>
      </div>
      {errorText && (
        <span role="alert" className="mt-0.5 max-w-[160px] text-center text-xs font-semibold text-danger">
          {errorText}
        </span>
      )}
    </div>
  );
};
