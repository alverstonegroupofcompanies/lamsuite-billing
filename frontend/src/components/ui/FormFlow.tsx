import React, { useCallback } from "react";

/**
 * Enter moves to the next field inside this container, the way counter staff
 * expect. A control that uses Enter itself (an open dropdown, a grid cell)
 * calls event.preventDefault() and this does nothing. Textareas keep Enter;
 * buttons keep Enter (it presses them). Shift+Enter moves back.
 */

const FIELD_SELECTOR = [
  "input:not([type=hidden]):not([disabled]):not([readonly])",
  "select:not([disabled])",
  "textarea:not([disabled])",
  "button:not([disabled])",
  "[role=combobox]:not([aria-disabled=true])",
  "[tabindex]:not([tabindex='-1'])",
].join(",");

export function focusableFields(container: HTMLElement): HTMLElement[] {
  return Array.from(container.querySelectorAll<HTMLElement>(FIELD_SELECTOR)).filter((el) => {
    if (el.closest("[data-enter-skip]")) return false;
    if (el.hidden || el.closest("[hidden]")) return false;
    const style = window.getComputedStyle(el);
    // Choice inputs are visually hidden but still take focus.
    return style.display !== "none" && style.visibility !== "hidden";
  });
}

export function moveFocus(container: HTMLElement, from: HTMLElement, step: 1 | -1): boolean {
  const fields = focusableFields(container);
  const index = fields.indexOf(from);
  if (index === -1) return false;
  const next = fields[index + step];
  if (!next) return false;
  next.focus();
  if (next instanceof HTMLInputElement && /^(text|search|tel|number|email|)$/.test(next.type)) next.select();
  return true;
}

export interface FormFlowProps extends React.HTMLAttributes<HTMLDivElement> {
  /** Called when Enter is pressed on the last field. */
  onComplete?: () => void;
}

export const FormFlow: React.FC<FormFlowProps> = ({ onComplete, onKeyDown, children, ...rest }) => {
  const handleKeyDown = useCallback(
    (event: React.KeyboardEvent<HTMLDivElement>) => {
      onKeyDown?.(event);
      if (event.defaultPrevented || event.key !== "Enter") return;
      if (event.altKey || event.ctrlKey || event.metaKey) return;
      if ((event.nativeEvent as KeyboardEvent).isComposing) return; // IME (Malayalam input)
      const target = event.target as HTMLElement;
      if (target instanceof HTMLTextAreaElement || target instanceof HTMLButtonElement) return;
      if (target.getAttribute("aria-expanded") === "true") return;
      event.preventDefault();
      const moved = moveFocus(event.currentTarget, target, event.shiftKey ? -1 : 1);
      if (!moved && !event.shiftKey) onComplete?.();
    },
    [onComplete, onKeyDown],
  );
  return (
    <div {...rest} onKeyDown={handleKeyDown}>
      {children}
    </div>
  );
};

export default FormFlow;
