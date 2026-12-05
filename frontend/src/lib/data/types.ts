/**
 * ONL-001 / R2 — the one vocabulary the screens are allowed to speak.
 *
 * A screen names a document kind and hands over a command. Whether that command
 * is written straight to the server (phase 1) or queued (phase 2) is the data
 * layer's business: the signature does not change, so no screen is rewritten
 * twice when offline returns.
 */
export type DocumentKind =
  | "invoice.create"
  | "invoice.revise"
  | "invoice.cancel"
  | "return.sales"
  | "return.purchase"
  | "return.cancel"
  | "purchase.create"
  | "purchase.revise"
  | "purchase.cancel"
  | "payment.customer"
  | "payment.supplier"
  | "adjustment.create"
  | "transfer.dispatch"
  | "transfer.receive"
  | "transfer.cancel"
  | "quotation.create"
  | "quotation.update"
  | "quotation.convert"
  | "customer_debit_note.create"
  | "customer_debit_note.update"
  | "expense.create"
  | "purchase_order.create";

export type MasterKind = "product" | "party" | "salesperson";

export type DocumentPayload = Record<string, unknown>;

/**
 * One operator action. The key is minted once, when the operator presses the
 * button, and is reused by every retry of that action — a second key for the
 * same bill would file it twice.
 */
export interface Command<T extends DocumentPayload = DocumentPayload> {
  key: string;
  kind: DocumentKind;
  payload: T;
  /** Master edits only: the version the operator was looking at. */
  baseVersion?: number;
}

/** The server's own account of a document — what the till renders, not guesses. */
export interface ServerDocument {
  kind: DocumentKind | string;
  id: string | number;
  number: string | null;
  state: string;
  /** Stock rows the server wrote in the same transaction, when it reported them. */
  stockEffect?: Array<Record<string, unknown>>;
  raw: Record<string, unknown>;
}

export type SaveStatus = "saved" | "not_saved" | "in_progress";

export type SaveOutcome =
  | { status: "saved"; document: ServerDocument }
  | {
      status: "not_saved";
      reason: string;
      code: string | null;
      /** The refusal body, so a screen can act on facts (approval actions, line). */
      body?: Record<string, unknown> | null;
    }
  | { status: "needs_attention"; reason: string; key: string };

export interface WriteResolution {
  status: SaveStatus;
  document?: ServerDocument | null;
  reason?: string | null;
  code?: string | null;
  started_at?: string | null;
}
