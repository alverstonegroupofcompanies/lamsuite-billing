import React, { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { AlertCircle, KeyRound, Lock, LogOut, RefreshCw } from "lucide-react";
import { counterLockingService } from "../lib/auth/counterLockingService";
import { staffAuthService } from "../lib/auth/staffAuthService";
import { storeRegistryService } from "../lib/auth/storeRegistryService";

/**
 * PRF-005 — the counter's own lock screen.
 *
 * It is the counter that idle-locked this workstation, so it is the counter's
 * PIN that opens it: what is typed is compared only against this counter's
 * credential — on the server, or against the hash cached for this counter while
 * the till is offline. The screens behind it stay mounted, so an open cart is
 * still there when the PIN is right.
 */
export const LockOverlay: React.FC = () => {
  const [state, setState] = useState(counterLockingService.state());
  const [pin, setPin] = useState("");
  const [errorMsg, setErrorMsg] = useState("");
  const [isBusy, setIsBusy] = useState(false);
  const [isLoggingOut, setIsLoggingOut] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const overlayRef = useRef<HTMLDivElement>(null);

  useEffect(() => counterLockingService.subscribe(setState), []);

  // Everything else on the page is made inert: it cannot be focused, typed into
  // or clicked, including dialogs and dropdowns that open after the lock.
  useLayoutEffect(() => {
    const overlay = overlayRef.current;
    if (!state.isLocked || !overlay) return;

    const previous = document.activeElement;
    if (previous instanceof HTMLElement) previous.blur();

    const made = new Set<Element>();
    const seal = () => {
      for (const el of Array.from(document.body.children)) {
        if (el === overlay || el.hasAttribute("inert")) continue;
        el.setAttribute("inert", "");
        made.add(el);
      }
    };
    seal();
    const observer = new MutationObserver(seal);
    observer.observe(document.body, { childList: true });

    return () => {
      observer.disconnect();
      made.forEach((el) => el.removeAttribute("inert"));
      // An open bill carries on from the field it was locked in.
      if (previous instanceof HTMLElement && previous.isConnected) previous.focus();
    };
  }, [state.isLocked]);

  useEffect(() => {
    setPin("");
    setErrorMsg("");
    if (!state.isLocked) return;
    const focus = setTimeout(() => inputRef.current?.focus(), 50);
    return () => clearTimeout(focus);
  }, [state.isLocked]);

  if (!state.isLocked) return null;

  const handleLogout = async () => {
    if (isBusy || isLoggingOut) return;
    setIsLoggingOut(true);
    setErrorMsg("");
    try {
      const activeStore = storeRegistryService.getActiveStore();
      if (activeStore) {
        await storeRegistryService.disconnectStore(activeStore.id, false);
        await counterLockingService.clear();
      } else {
        staffAuthService.logout();
        await counterLockingService.clear();
      }
    } catch (err: any) {
      setErrorMsg(err?.message || "Could not log out of this counter.");
    } finally {
      setIsLoggingOut(false);
    }
  };

  const handleUnlock = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!pin || isBusy) return;

    setIsBusy(true);
    setErrorMsg("");
    try {
      const result = await counterLockingService.unlock(pin);
      if (!result.success) {
        const attempts =
          typeof result.remainingAttempts === "number" ? `${result.remainingAttempts} attempts left` : null;
        setErrorMsg([result.error, attempts].filter(Boolean).join(" "));
        setPin("");
        inputRef.current?.focus();
      }
    } catch (err: any) {
      setErrorMsg(err?.message || "The counter could not be unlocked.");
    } finally {
      setIsBusy(false);
    }
  };

  return createPortal(
    <div
      ref={overlayRef}
      data-lock-overlay="true"
      className="fixed inset-0 z-[2147483647] bg-scrim flex flex-col items-center justify-center p-4 font-sans text-ink select-none"
    >
      <div className="max-w-sm w-full bg-surface border border-line rounded p-6 sm:p-8 shadow-dialog text-center space-y-5">
        <div className="mx-auto w-16 h-16 rounded bg-surface-subtle border border-line flex items-center justify-center text-accent">
          <Lock className="w-8 h-8" />
        </div>

        <div>
          <h2 className="text-base font-semibold text-ink">{state.counterName}</h2>
          <p className="text-xs text-ink-2">
            {`${state.counterCode ? `${state.counterCode} • ` : ""}${
              state.lockReason === "launch"
                ? "Enter the counter PIN to start"
                : state.lockReason === "manual"
                ? "Counter locked"
                : `Locked after ${state.idleLockMinutes} idle minutes`
            }`}
          </p>
        </div>

        {errorMsg && (
          <div
            role="alert"
            className="p-2.5 rounded bg-danger-bg border border-danger-line text-xs text-danger flex items-center justify-center gap-2"
          >
            <AlertCircle className="w-4 h-4 shrink-0" />
            <span>{errorMsg}</span>
          </div>
        )}

        {state.pinSet ? (
          <form data-enter-last="submit" onSubmit={handleUnlock} className="space-y-4">
            <div>
              <label
                htmlFor="counter-unlock-pin"
                className="block text-xs text-ink-2 mb-1.5 font-medium "
              >
                Unlock PIN
              </label>
              <input
                ref={inputRef}
                id="counter-unlock-pin"
                type="password"
                inputMode="numeric"
                autoComplete="off"
                maxLength={8}
                required
                value={pin}
                onChange={(e) => setPin(e.target.value.replace(/\D/g, ""))}
                placeholder="••••••"
                className="w-full tracking-widest text-center text-lg font-mono py-2.5 bg-surface border border-line rounded text-ink focus:border-accent focus:ring-1 focus:ring-accent focus:outline-none"
              />
            </div>

            <button
              type="submit"
              disabled={isBusy || pin === "" || state.ownerResetRequired}
              className="w-full py-2.5 bg-accent hover:bg-accent-hover text-accent-ink font-semibold text-xs rounded shadow-xs flex items-center justify-center gap-2 cursor-pointer transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
            >
              {isBusy ? (
                <RefreshCw className="w-4 h-4 animate-spin" />
              ) : (
                <>
                  <KeyRound className="w-4 h-4" />
                  <span>Unlock counter</span>
                </>
              )}
            </button>
          </form>
        ) : (
          <p className="text-xs text-ink-2">
            This counter has no unlock PIN yet. Ask the store owner to set one in Admin Panel → Counters.
          </p>
        )}

        <div className="pt-2 border-t border-line">
          <button
            type="button"
            onClick={handleLogout}
            disabled={isBusy || isLoggingOut}
            className="w-full py-2 text-xs font-medium text-ink-2 hover:text-ink hover:bg-surface-subtle rounded flex items-center justify-center gap-1.5 cursor-pointer transition-colors disabled:opacity-50"
          >
            <LogOut className="w-3.5 h-3.5" />
            <span>{isLoggingOut ? "Logging out..." : "Log out"}</span>
          </button>
        </div>
      </div>
    </div>,
    document.body,
  );
};
