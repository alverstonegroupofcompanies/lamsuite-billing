import React, { useEffect, useState } from "react";
import { X } from "lucide-react";
import { useModalEscape } from "../lib/ui/modalEscapeManager";
import { getPartyLedgerStatement, type PartyLedgerStatement } from "../lib/masters/partyLedger";
import type { PartyMaster } from "../lib/masters/partiesStore";

const inr = (value: number): string =>
  new Intl.NumberFormat("en-IN", {
    style: "currency",
    currency: "INR",
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(Number.isFinite(value) ? value : 0);

interface PartyLedgerModalProps {
  party: PartyMaster;
  onClose: () => void;
}

export const PartyLedgerModal: React.FC<PartyLedgerModalProps> = ({ party, onClose }) => {
  useModalEscape(true, onClose);
  const [statement, setStatement] = useState<PartyLedgerStatement | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<{ headline: string; detail: string | null } | null>(null);

  useEffect(() => {
    let cancelled = false;
    setIsLoading(true);
    setError(null);

    getPartyLedgerStatement(party)
      .then((result) => {
        if (!cancelled) setStatement(result);
      })
      .catch((err) => {
        console.error("Failed to load party ledger:", err);
        if (!cancelled) {
          // The statement is the store's book, so a store that will not answer has no fallback here:
          // an empty ledger would read as a party who owes nothing.
          setError({
            headline: "The party ledger could not be read",
            detail: err instanceof Error && err.message ? err.message : null,
          });
        }
      })
      .finally(() => {
        if (!cancelled) setIsLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [party.id, party.type]);

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-scrim p-4">
      <div className="w-full max-w-3xl rounded border border-line bg-surface p-6 shadow-2xl">
        <div className="flex items-start justify-between border-b border-line pb-3">
          <div>
            <h2 className="text-base font-semibold text-ink">{party.name} — Ledger Statement</h2>
            <p className="text-xs capitalize text-ink-2">
              {party.type} | Phone: {party.phone || "—"} | GSTIN: {party.gstin || "Unregistered"}
            </p>
          </div>
          <button
            onClick={onClose}
            className="text-ink-2 transition-colors hover:text-ink"
            title="Close ledger"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        <div className="mt-4 grid grid-cols-2 gap-3">
          <div className="rounded border border-line bg-canvas p-3">
            <span className="text-xs font-semibold text-ink-2">Opening Balance</span>
            <div className="font-mono text-sm font-semibold text-ink">
              {inr(statement?.openingBalance ?? (Number(party.opening_balance) || 0))}
            </div>
          </div>
          <div className="rounded border border-line bg-canvas p-3">
            <span className="text-xs font-semibold text-ink-2">Closing Balance</span>
            <div className="font-mono text-sm font-semibold text-accent">
              {inr(statement?.closingBalance ?? (Number(party.outstanding_balance) || 0))}
            </div>
          </div>
        </div>

        <div className="mt-4 max-h-80 overflow-y-auto rounded border border-line">
          <table className="app-sheet w-full text-left text-xs text-ink-2">
            <thead className="sticky top-0 border-b border-line bg-canvas text-xs font-semibold text-ink-2">
              <tr>
                <th className="px-3 py-2">Date</th>
                <th className="px-3 py-2">Document Type</th>
                <th className="px-3 py-2">Doc Number</th>
                <th className="px-3 py-2 text-right">Debit (₹)</th>
                <th className="px-3 py-2 text-right">Credit (₹)</th>
                <th className="px-3 py-2 text-right">Balance (₹)</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-line/50 font-mono tabular-nums">
              {isLoading ? (
                <tr>
                  <td colSpan={6} className="px-4 py-8 text-center font-sans text-ink-2">
                    Loading ledger transactions...
                  </td>
                </tr>
              ) : error ? (
                <tr>
                  <td colSpan={6} className="px-4 py-8 text-center font-sans">
                    <p className="text-xs font-semibold text-danger">{error.headline}</p>
                    {error.detail && <p className="mt-1 text-xs text-ink-2">{error.detail}</p>}
                  </td>
                </tr>
              ) : !statement?.rows.length ? (
                <tr>
                  <td colSpan={6} className="px-4 py-8 text-center font-sans text-ink-2">
                    No transactions found for this party.
                  </td>
                </tr>
              ) : (
                statement.rows.map((row, idx) => (
                  <tr key={`${row.docNumber}-${idx}`} className="hover:bg-canvas">
                    <td className="px-3 py-2 font-sans text-xs">{row.date || "—"}</td>
                    <td className="px-3 py-2 font-sans font-medium">{row.type}</td>
                    <td className="px-3 py-2 font-semibold text-ink">{row.docNumber}</td>
                    <td className="px-3 py-2 text-right text-danger">{row.debit > 0 ? inr(row.debit) : "—"}</td>
                    <td className="px-3 py-2 text-right text-ok">
                      {row.credit > 0 ? inr(row.credit) : "—"}
                    </td>
                    <td className="px-3 py-2 text-right font-semibold text-ink">{inr(row.runningBalance)}</td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>

        <div className="mt-4 flex justify-end">
          <button
            onClick={onClose}
            className="rounded border border-line bg-canvas px-4 py-2 text-xs font-semibold text-ink transition-colors hover:bg-surface"
          >
            Close Statement
          </button>
        </div>
      </div>
    </div>
  );
};
