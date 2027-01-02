import { counterLockingService } from "./counterLockingService";

/**
 * While the counter is locked, no key may reach the screens behind the lock.
 *
 * Every screen and shortcut listens on `window`, so this has to be the first
 * capture listener there: main.tsx imports this module before the app. Only the
 * event's journey to other listeners is stopped. The browser's own handling
 * still happens, so the PIN can be typed, Enter submits it and Tab moves between
 * the lock screen's controls.
 */
const guard = (event: Event) => {
  if (!counterLockingService.state().isLocked) return;
  event.stopImmediatePropagation();

  const { key, target } = event as KeyboardEvent;
  const onLockScreen = target instanceof Element && target.closest('[data-lock-overlay="true"]') !== null;
  // Escape would leave full screen, and a function key would reload or search.
  if (key === "Escape" || /^F\d{1,2}$/.test(key) || (!onLockScreen && key !== "Tab")) {
    event.preventDefault();
  }
};

if (typeof window !== "undefined") {
  for (const type of ["keydown", "keypress", "keyup"]) {
    window.addEventListener(type, guard, true);
  }
}
