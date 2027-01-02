/**
 * Enter moves to the next field on every form, the way billing software does.
 *
 * One listener on the document handles all screens. It runs after the field's own
 * handlers, so anything that uses Enter itself calls preventDefault() and is
 * left alone. It only acts inside a scope: a <form>, a dialog, or an element
 * marked `data-enter-scope`.
 *
 *   data-enter-scope          marks a form-like block that is not a <form>
 *   data-enter-primary        the Save button (type="submit" is found anyway)
 *   data-enter-last="submit"  on a scope: Enter on the last field saves at once
 *   data-enter-skip           a control Enter never stops on
 *   data-enter-off            Enter behaves natively inside this block
 *
 * admin-panel/src/utils/enterFlow.ts is a copy of this file; a test keeps them equal.
 */

const SCOPE_SELECTOR =
  "[data-enter-scope], form, [data-modal-layer], [role='dialog'], [aria-modal='true'], .fixed.inset-0";

const FIELD_SELECTOR =
  "input, select, textarea, [role='combobox'], [role='switch'], [role='checkbox']";

const NON_FIELD_INPUTS = /^(hidden|button|submit|reset|file|image)$/;
const SELECTABLE_INPUTS = /^(text|search|tel|number|email|url|password)$/;

export interface EnterOptions {
  /** Called on the last field instead of moving to the Save button. */
  onComplete?: () => void;
}

function isShown(el: HTMLElement, scope: Element): boolean {
  for (let node: Element | null = el; node && node !== scope; node = node.parentElement) {
    if ((node as HTMLElement).hidden) return false;
    const style = window.getComputedStyle(node);
    if (style.display === "none" || style.visibility === "hidden") return false;
  }
  return true;
}

function isField(el: Element): boolean {
  if (!el.matches(FIELD_SELECTOR)) return false;
  return !(el instanceof HTMLInputElement && NON_FIELD_INPUTS.test(el.type));
}

function isAvailable(el: HTMLElement, scope: Element): boolean {
  if (el.matches(":disabled, [aria-disabled='true']")) return false;
  if ((el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement) && el.readOnly) return false;
  if (el.getAttribute("tabindex") === "-1") return false;
  if (el.closest("[data-enter-skip]")) return false;
  return isShown(el, scope);
}

function sameRadioGroup(a: Element, b: Element): boolean {
  return (
    a instanceof HTMLInputElement &&
    b instanceof HTMLInputElement &&
    a.type === "radio" &&
    b.type === "radio" &&
    a.name !== "" &&
    a.name === b.name
  );
}

/** The stops inside a scope, in document order. A radio group is one stop. */
export function focusableFields(scope: Element): HTMLElement[] {
  const fields: HTMLElement[] = [];
  for (const el of Array.from(scope.querySelectorAll<HTMLElement>(FIELD_SELECTOR))) {
    if (!isField(el) || !isAvailable(el, scope)) continue;
    const twin = fields.findIndex((other) => sameRadioGroup(other, el));
    if (twin === -1) fields.push(el);
    else if ((el as HTMLInputElement).checked) fields[twin] = el;
  }
  return fields;
}

function focusField(el: HTMLElement): void {
  el.focus();
  if (el instanceof HTMLInputElement && SELECTABLE_INPUTS.test(el.type)) el.select();
}

/** The scope's Save button, if it has one. */
export function primaryAction(scope: Element): HTMLElement | null {
  const marked = scope.querySelectorAll<HTMLElement>("[data-enter-primary]");
  if (marked.length) return marked[marked.length - 1];
  const submit = scope.querySelector<HTMLElement>("button[type='submit'], input[type='submit']");
  if (submit) return submit;
  if (scope instanceof HTMLFormElement) {
    if (scope.id) {
      const outside = scope.ownerDocument.querySelector<HTMLElement>(`[type='submit'][form='${scope.id}']`);
      if (outside) return outside;
    }
    const untyped = scope.querySelectorAll<HTMLElement>("button:not([type])");
    if (untyped.length === 1) return untyped[0];
  }
  return null;
}

/**
 * The innermost scope with a Save button, so a section of a form (no button of
 * its own) walks on into the next. With no Save anywhere, the innermost scope.
 */
function scopeOf(el: Element): Element | null {
  const inner = el.closest(SCOPE_SELECTOR);
  for (let scope = inner; scope; scope = scope.parentElement?.closest(SCOPE_SELECTOR) ?? null) {
    if (primaryAction(scope)) return scope;
  }
  return inner;
}

/** Move one stop from `from`. Returns false at either end. */
export function moveFocus(scope: Element, from: HTMLElement, step: 1 | -1): boolean {
  const fields = focusableFields(scope);
  let index = fields.findIndex((el) => el === from || sameRadioGroup(el, from));
  if (index === -1) {
    // Shift+Enter on the Save button, or a field that is itself skipped.
    const after = fields.findIndex((el) => from.compareDocumentPosition(el) & Node.DOCUMENT_POSITION_FOLLOWING);
    const boundary = after === -1 ? fields.length : after;
    index = step === 1 ? boundary - 1 : boundary;
  }
  const next = fields[index + step];
  if (!next) return false;
  focusField(next);
  return true;
}

/**
 * For pickers that consume Enter to choose an item: call this afterwards to
 * carry on to the next field.
 */
export function focusNextField(from: HTMLElement, options: EnterOptions = {}): void {
  const scope = scopeOf(from);
  if (!scope || from.closest("[data-enter-off]")) return;
  if (moveFocus(scope, from, 1)) return;
  if (options.onComplete) options.onComplete();
  else primaryAction(scope)?.focus();
}

/** focusNextField once the picked value has rendered (it may reveal new fields). */
export function advanceAfterPick(from: HTMLElement): void {
  window.setTimeout(() => {
    const now = from.ownerDocument.activeElement;
    // The screen may already have sent focus somewhere itself.
    if (now === from || now === from.ownerDocument.body) focusNextField(from);
  }, 0);
}

export function handleEnterKey(event: KeyboardEvent, options: EnterOptions = {}): void {
  if (event.key !== "Enter" || event.defaultPrevented || event.altKey) return;
  if (event.isComposing) return; // IME input, e.g. Malayalam
  const target = event.target;
  if (!(target instanceof HTMLElement) || target.closest("[data-enter-off]")) return;
  const scope = scopeOf(target);
  if (!scope) return;

  // A held-down Enter must not run through the form and save it.
  if (event.repeat) {
    event.preventDefault();
    return;
  }

  if (event.ctrlKey || event.metaKey) {
    const save = primaryAction(scope);
    if (!save) return;
    // Screens with their own Ctrl+Enter listen on window. Go last, and only if none took it.
    const finish = (later: Event) => {
      if (later !== event || later.defaultPrevented) return;
      later.preventDefault();
      save.click();
    };
    window.addEventListener("keydown", finish, { once: true });
    return;
  }

  const primary = primaryAction(scope);
  const onPrimary = target === primary;
  if (!onPrimary && !isField(target)) return; // other buttons and links press as usual
  if (onPrimary) {
    if (event.shiftKey) {
      event.preventDefault();
      moveFocus(scope, target, -1);
    }
    return;
  }

  if (event.shiftKey) {
    event.preventDefault();
    moveFocus(scope, target, -1);
    return;
  }
  if (target.getAttribute("aria-expanded") === "true") return;
  if (target instanceof HTMLTextAreaElement) {
    const atBlankLine =
      target.value === "" || (target.value.endsWith("\n") && target.selectionStart === target.value.length);
    if (!atBlankLine) return;
  }

  const fields = focusableFields(scope);
  if (fields.length === 1 && fields[0] === target && !options.onComplete) {
    // A single-field form saves at once.
    if (primary) {
      event.preventDefault();
      primary.click();
    }
    return;
  }

  event.preventDefault();
  if (moveFocus(scope, target, 1)) return;
  if (options.onComplete) options.onComplete();
  else if (primary) {
    if (scope.getAttribute("data-enter-last") === "submit") primary.click();
    else primary.focus();
  }
}

/** Mount once per app. Returns the uninstaller. */
export function installEnterFlow(): () => void {
  const listener = (event: KeyboardEvent) => handleEnterKey(event);
  document.addEventListener("keydown", listener);
  return () => document.removeEventListener("keydown", listener);
}
