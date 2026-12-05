import {
  closeShift as serverCloseShift,
  openShift as serverOpenShift,
  readShift,
  recordShiftMovement,
  type ServerShift,
  type ShiftCloseResult,
  type ShiftView,
} from "../data/serverShift";
import { newCommandKey } from "../data/commands";
import type { ShiftWriteDeps } from "../data/serverShift";

export type CashShift = ServerShift;
export type { ShiftCloseResult, ShiftView, ShiftWriteDeps };

/**
 * The counter's drawer, read and moved through the server's doors (T3.2).
 *
 * There is no device copy of a shift any more. The server keys the shift to the
 * counter its own token named, books the takings from the documents it holds, and
 * answers with what the drawer should contain — so the figure on the panel, the
 * figure the close settles against and the figure the owner sees in the panel are
 * one number rather than three that happen to agree.
 *
 * A cash expense is not booked here either: the expense door writes the row the
 * server already deducts, and taking the money out twice would settle a drawer
 * short by whatever was spent.
 */
export class CashShiftService {
  /** What the server holds for this counter: its open shift, or none. */
  async snapshot(deps: ShiftWriteDeps = {}): Promise<ShiftView> {
    return readShift(deps);
  }

  async current(deps: ShiftWriteDeps = {}): Promise<CashShift | null> {
    return (await readShift(deps)).shift;
  }

  /**
   * Opening is a PIN, not a login. A shift already standing open keeps its float —
   * the answer says so rather than refusing, so a retry after a dropped response
   * cannot take a second float.
   */
  async openShift(
    pin: string,
    openingCash = 0,
    notes?: string,
    deps: ShiftWriteDeps = {},
  ): Promise<CashShift> {
    const result = await serverOpenShift(
      { pin, opening_float: openingCash, notes: notes ?? null },
      { ...deps, key: deps.key ?? newCommandKey() },
    );

    return result.shift;
  }

  async closeShift(
    pin: string,
    countedCash: number,
    notes?: string,
    deps: ShiftWriteDeps = {},
  ): Promise<ShiftCloseResult> {
    return serverCloseShift(
      { pin, closing_cash_actual: countedCash, notes: notes ?? null },
      { ...deps, key: deps.key ?? newCommandKey() },
    );
  }

  /** Money the drawer took in or sent out with no document behind it. */
  async recordCashMovement(
    pin: string,
    kind: "cash_in" | "cash_drop",
    amount: number,
    reason?: string,
    deps: ShiftWriteDeps = {},
  ): Promise<CashShift> {
    const result = await recordShiftMovement(
      { pin, kind, amount, reason: reason ?? null },
      { ...deps, key: deps.key ?? newCommandKey() },
    );

    return result.shift;
  }
}

export const cashShiftService = new CashShiftService();
