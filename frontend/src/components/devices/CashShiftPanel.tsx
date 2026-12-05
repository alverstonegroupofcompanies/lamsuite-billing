import React, { useCallback, useEffect, useState } from "react";
import { ArrowDownCircle, ArrowUpCircle, Lock, RefreshCw, Wallet } from "lucide-react";
import { cashShiftService, type ShiftView } from "../../lib/billing/cashShiftService";
import { ServerRefusal } from "../../lib/data/transport";

const money = (value: number | null | undefined): string =>
  `₹${Number(value || 0).toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

/**
 * B8b / T3.2 — this counter's drawer, as the server counts it.
 *
 * The shift is keyed to the counter the device token names, so the panel never
 * picks one; the counter's PIN is what opens and closes it, and the expected
 * figure is the server's, taken from the bills it holds. The only numbers typed
 * here are the float, the movements no document records and the cash counted.
 */
export const CashShiftPanel: React.FC = () => {
  const [view, setView] = useState<ShiftView | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [isBusy, setIsBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const [pin, setPin] = useState("");
  const [openingCash, setOpeningCash] = useState("");
  const [countedCash, setCountedCash] = useState("");
  const [closeNotes, setCloseNotes] = useState("");
  const [movementType, setMovementType] = useState<"cash_in" | "cash_drop">("cash_in");
  const [movementAmount, setMovementAmount] = useState("");
  const [movementReason, setMovementReason] = useState("");

  const activeShift = view?.shift ?? null;
  const expected = view?.expected_cash ?? null;
  const counterName = view?.counter_code || "";

  const refresh = useCallback(async () => {
    setIsLoading(true);
    try {
      setView(await cashShiftService.snapshot());
      setError(null);
    } catch (err: any) {
      setError(err instanceof ServerRefusal ? err.message : err?.message || "Unable to load this counter's drawer.");
    } finally {
      setIsLoading(false);
    }
  }, []);

  useEffect(() => {
    refresh();
  }, [refresh]);

  const takePin = (): string | null => {
    if (!/^\d{4,8}$/.test(pin.trim())) {
      setError("Enter this counter's PIN.");
      return null;
    }
    return pin.trim();
  };

  const settle = (message: string) => {
    setNotice(message);
    setPin("");
    setError(null);
    refresh();
  };

  const handleOpenShift = async () => {
    const entered = takePin();
    if (!entered) return;
    setIsBusy(true);
    try {
      const shift = await cashShiftService.openShift(entered, Number(openingCash || 0));
      setOpeningCash("");
      settle(`Shift opened with ${money(shift.opening_float)} float.`);
    } catch (err: any) {
      setError(err?.message || "Failed to open shift.");
    } finally {
      setIsBusy(false);
    }
  };

  const handleCloseShift = async () => {
    const entered = takePin();
    if (!entered) return;
    if (countedCash.trim() === "" || Number.isNaN(Number(countedCash))) {
      setError("Enter the cash counted in the drawer.");
      return;
    }
    setIsBusy(true);
    try {
      const result = await cashShiftService.closeShift(entered, Number(countedCash), closeNotes.trim() || undefined);
      setCountedCash("");
      setCloseNotes("");
      const agrees = result.reconciliation?.matches_server === false ? " The cloud's tally differs — check Failed saves." : "";
      settle(`${money(result.variance)} variance against ${money(result.expected_cash)} expected.${agrees}`);
    } catch (err: any) {
      setError(err?.message || "Failed to close shift.");
    } finally {
      setIsBusy(false);
    }
  };

  const handleMovement = async () => {
    const entered = takePin();
    if (!entered) return;
    const amount = Number(movementAmount);
    if (!amount || amount <= 0) {
      setError("Enter a cash amount greater than zero.");
      return;
    }
    setIsBusy(true);
    try {
      await cashShiftService.recordCashMovement(
        entered,
        movementType,
        amount,
        movementReason.trim() || (movementType === "cash_in" ? "Cash float in" : "Cash drop"),
      );
      setMovementAmount("");
      setMovementReason("");
      settle(`${movementType === "cash_in" ? "Cash in" : "Drop"} of ${money(amount)} recorded by the server.`);
    } catch (err: any) {
      setError(err?.message || "Failed to record cash movement.");
    } finally {
      setIsBusy(false);
    }
  };

  const variance =
    expected === null || countedCash.trim() === "" || Number.isNaN(Number(countedCash))
      ? null
      : Math.round((Number(countedCash) - expected) * 100) / 100;

  const card = "rounded-[14px] border border-[var(--color-border)] bg-[var(--color-surface)] p-4 shadow-2xs";

  return (
    <div className={card}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h3 className="text-sm font-bold text-[var(--color-text)] flex items-center gap-2">
            <Wallet className="w-4 h-4 text-emerald-600" />
            Cash Shift · {counterName || "This counter"}
          </h3>
          <p className="text-xs text-[var(--color-text-muted)] mt-0.5">
            The drawer the server holds for this workstation: its float, its own movements and the cash it booked.
          </p>
        </div>
        <button
          onClick={refresh}
          disabled={isLoading}
          className="flex items-center gap-1.5 rounded-[10px] border border-[var(--color-border)] bg-[var(--color-surface)] px-3 py-1.5 text-xs font-semibold text-[var(--color-text)] hover:bg-[var(--color-surface-hover)] transition-colors disabled:opacity-50 cursor-pointer"
        >
          <RefreshCw className={`h-3.5 w-3.5 ${isLoading ? "animate-spin" : ""}`} />
          Refresh
        </button>
      </div>

      {error && (
        <div className="mt-3 rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-700">{error}</div>
      )}
      {notice && (
        <div className="mt-3 rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2 text-xs text-emerald-700">
          {notice}
        </div>
      )}

      <div className="mt-3">
        <label className="text-xs font-medium text-[var(--color-text-muted)]">
          Counter PIN
          <input
            type="password"
            inputMode="numeric"
            autoComplete="off"
            value={pin}
            onChange={(e) => setPin(e.target.value)}
            placeholder="••••"
            className="mt-1 block w-32 rounded-[8px] border border-[var(--color-border)] bg-[var(--color-surface)] px-2.5 py-1.5 text-sm text-[var(--color-text)] focus:outline-none focus:ring-2 focus:ring-[var(--color-accent)]"
          />
        </label>
      </div>

      {isLoading && !view ? (
        <p className="mt-3 text-xs text-[var(--color-text-muted)]">Loading shift…</p>
      ) : !activeShift ? (
        <div className="mt-3 flex flex-wrap items-end gap-3">
          <label className="text-xs font-medium text-[var(--color-text-muted)]">
            Opening float (cash in drawer)
            <input
              type="number"
              min="0"
              step="0.01"
              value={openingCash}
              onChange={(e) => setOpeningCash(e.target.value)}
              placeholder="0.00"
              className="mt-1 block w-40 rounded-[8px] border border-[var(--color-border)] bg-[var(--color-surface)] px-2.5 py-1.5 text-sm text-[var(--color-text)] focus:outline-none focus:ring-2 focus:ring-[var(--color-accent)]"
            />
          </label>
          <button
            onClick={handleOpenShift}
            disabled={isBusy}
            className="rounded-[10px] bg-emerald-600 px-3.5 py-2 text-xs font-semibold text-white shadow-xs hover:bg-emerald-700 disabled:opacity-50 transition-colors cursor-pointer"
          >
            {isBusy ? "Opening…" : "Open Shift"}
          </button>
          {(view?.recent.length ?? 0) > 0 && (
            <div className="text-[11px] text-[var(--color-text-muted)]">
              {view!.recent.length} shift{view!.recent.length === 1 ? "" : "s"} closed here recently; the newest counted{" "}
              {money(view!.recent[0].closing_discrepancy)} variance.
            </div>
          )}
        </div>
      ) : (
        <div className="mt-3 grid gap-4 lg:grid-cols-2">
          <div className="space-y-2">
            <div className="grid grid-cols-2 gap-2 text-xs">
              <div className="rounded-lg border border-[var(--color-border)] bg-[var(--color-surface-subtle)] px-2.5 py-1.5">
                <div className="text-[10px] uppercase tracking-wide text-[var(--color-text-muted)]">Opened</div>
                <div className="font-semibold text-[var(--color-text)]">
                  {activeShift.opened_at ? new Date(activeShift.opened_at).toLocaleString("en-IN") : "—"}
                </div>
              </div>
              <div className="rounded-lg border border-[var(--color-border)] bg-[var(--color-surface-subtle)] px-2.5 py-1.5">
                <div className="text-[10px] uppercase tracking-wide text-[var(--color-text-muted)]">Opening Float</div>
                <div className="font-semibold text-[var(--color-text)]">{money(activeShift.opening_float)}</div>
              </div>
              <div className="rounded-lg border border-[var(--color-border)] bg-[var(--color-surface-subtle)] px-2.5 py-1.5">
                <div className="text-[10px] uppercase tracking-wide text-[var(--color-text-muted)]">Cash Sales</div>
                <div className="font-semibold text-[var(--color-text)]">{money(activeShift.cash_sales)}</div>
              </div>
              <div className="rounded-lg border border-[var(--color-border)] bg-[var(--color-surface-subtle)] px-2.5 py-1.5">
                <div className="text-[10px] uppercase tracking-wide text-[var(--color-text-muted)]">Expected Drawer</div>
                <div className="font-bold text-emerald-700">{money(expected)}</div>
              </div>
            </div>

            <div className="flex flex-wrap items-end gap-2 rounded-lg border border-[var(--color-border)] p-2.5">
              <div className="text-[11px] font-medium text-[var(--color-text-muted)]">
                <span className="flex items-center gap-1">
                  {movementType === "cash_in" ? (
                    <ArrowUpCircle className="w-3.5 h-3.5 text-emerald-600" />
                  ) : (
                    <ArrowDownCircle className="w-3.5 h-3.5 text-rose-600" />
                  )}
                  Cash movement
                </span>
                <div className="mt-1 flex items-center gap-1.5">
                  <select
                    value={movementType}
                    aria-label="Cash movement kind"
                    onChange={(e) => setMovementType(e.target.value as "cash_in" | "cash_drop")}
                    className="rounded-[8px] border border-[var(--color-border)] bg-[var(--color-surface)] px-2 py-1.5 text-xs text-[var(--color-text)]"
                  >
                    <option value="cash_in">Cash in</option>
                    <option value="cash_drop">Cash drop</option>
                  </select>
                  <input
                    type="number"
                    min="0"
                    step="0.01"
                    value={movementAmount}
                    onChange={(e) => setMovementAmount(e.target.value)}
                    placeholder="Amount"
                    title="Cash movement amount"
                    className="w-24 rounded-[8px] border border-[var(--color-border)] bg-[var(--color-surface)] px-2 py-1.5 text-xs text-[var(--color-text)]"
                  />
                  <input
                    type="text"
                    value={movementReason}
                    onChange={(e) => setMovementReason(e.target.value)}
                    placeholder="Reason"
                    className="w-32 rounded-[8px] border border-[var(--color-border)] bg-[var(--color-surface)] px-2 py-1.5 text-xs text-[var(--color-text)]"
                  />
                  <button
                    onClick={handleMovement}
                    disabled={isBusy}
                    className="rounded-[8px] border border-[var(--color-border)] bg-[var(--color-surface)] px-2.5 py-1.5 text-xs font-semibold text-[var(--color-text)] hover:bg-[var(--color-surface-hover)] disabled:opacity-50 cursor-pointer"
                  >
                    Record
                  </button>
                </div>
              </div>
            </div>
          </div>

          <div className="space-y-2 rounded-lg border border-[var(--color-border)] p-2.5">
            <div className="text-xs font-semibold text-[var(--color-text)] flex items-center gap-1.5">
              <Lock className="w-3.5 h-3.5 text-[var(--color-text-muted)]" />
              Close Shift
            </div>
            <label className="block text-[11px] font-medium text-[var(--color-text-muted)]">
              Cash counted in drawer
              <input
                type="number"
                min="0"
                step="0.01"
                value={countedCash}
                onChange={(e) => setCountedCash(e.target.value)}
                placeholder="0.00"
                className="mt-1 block w-full rounded-[8px] border border-[var(--color-border)] bg-[var(--color-surface)] px-2.5 py-1.5 text-sm text-[var(--color-text)] focus:outline-none focus:ring-2 focus:ring-[var(--color-accent)]"
              />
            </label>
            <label className="block text-[11px] font-medium text-[var(--color-text-muted)]">
              Notes
              <input
                type="text"
                value={closeNotes}
                onChange={(e) => setCloseNotes(e.target.value)}
                placeholder="Handover / denomination notes"
                className="mt-1 block w-full rounded-[8px] border border-[var(--color-border)] bg-[var(--color-surface)] px-2.5 py-1.5 text-xs text-[var(--color-text)]"
              />
            </label>
            {variance !== null && (
              <div
                className={`flex items-center justify-between rounded-lg border px-2.5 py-1.5 text-xs font-semibold ${
                  Math.abs(variance) < 0.01
                    ? "border-emerald-200 bg-emerald-50 text-emerald-700"
                    : "border-rose-200 bg-rose-50 text-rose-700"
                }`}
              >
                <span>{variance < 0 ? "Short by" : variance > 0 ? "Over by" : "Balanced"}</span>
                <span>{money(Math.abs(variance))}</span>
              </div>
            )}
            <button
              onClick={handleCloseShift}
              disabled={isBusy || countedCash.trim() === ""}
              className="w-full rounded-[10px] bg-slate-900 px-3.5 py-2 text-xs font-semibold text-white shadow-xs hover:bg-slate-800 disabled:opacity-50 transition-colors cursor-pointer"
            >
              {isBusy ? "Closing…" : "Close Shift & Record Variance"}
            </button>
          </div>
        </div>
      )}
    </div>
  );
};
