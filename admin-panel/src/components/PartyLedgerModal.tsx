import React, { useEffect, useState } from "react";
import { X } from "lucide-react";
import { api } from "../services/api";
import { formatINR } from "../utils/formatters";

export interface LedgerParty {
  id: number;
  type: "customer" | "supplier" | "doctor" | "patient";
  name: string;
  phone?: string;
  gstin?: string;
  opening_balance?: number;
  current_balance?: number;
}

interface PartyLedgerModalProps {
  party: LedgerParty;
  onClose: () => void;
}

export const PartyLedgerModal: React.FC<PartyLedgerModalProps> = ({ party, onClose }) => {
  const [ledgerData, setLedgerData] = useState<any | null>(null);
  const [isLoading, setIsLoading] = useState(false);

  useEffect(() => {
    let cancelled = false;
    setIsLoading(true);
    setLedgerData(null);

    const endpoint =
      party.type === "supplier"
        ? `/admin/suppliers/${party.id}/ledger`
        : `/admin/customers/${party.id}/ledger`;

    api
      .get(endpoint)
      .then((res) => {
        if (!cancelled) setLedgerData(res);
      })
      .catch((err) => {
        console.error("Failed to load party ledger:", err);
      })
      .finally(() => {
        if (!cancelled) setIsLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [party.id, party.type]);

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-xs p-4 overflow-y-auto">
      <div className="bg-white dark:bg-slate-900 rounded-2xl shadow-2xl border border-slate-200 dark:border-slate-800 max-w-3xl w-full p-6 space-y-4 my-8">
        <div className="flex items-center justify-between pb-3 border-b border-slate-100 dark:border-slate-800">
          <div>
            <h3 className="font-bold text-slate-900 dark:text-white text-base">
              {party.name} — Ledger Statement
            </h3>
            <p className="text-xs text-slate-400 capitalize">
              {party.type} | Phone: {party.phone || "—"} | GSTIN: {party.gstin || "Unregistered"}
            </p>
          </div>
          <button onClick={onClose} className="text-slate-400 hover:text-slate-600 dark:hover:text-slate-200">
            <X className="w-5 h-5" />
          </button>
        </div>

        <div className="grid grid-cols-2 gap-3">
          <div className="bg-slate-50 dark:bg-slate-800/50 p-3 rounded-xl border border-slate-200 dark:border-slate-700/60">
            <span className="text-[10px] text-slate-500 uppercase font-semibold">Opening Balance</span>
            <div className="text-sm font-bold font-mono">
              {formatINR(ledgerData?.opening_balance ?? party.opening_balance)}
            </div>
          </div>
          <div className="bg-slate-50 dark:bg-slate-800/50 p-3 rounded-xl border border-slate-200 dark:border-slate-700/60">
            <span className="text-[10px] text-slate-500 uppercase font-semibold">Current Outstanding Balance</span>
            <div className="text-sm font-bold font-mono text-brand-600 dark:text-brand-400">
              {formatINR(ledgerData?.current_balance ?? party.current_balance)}
            </div>
          </div>
        </div>

        <div className="border border-slate-200 dark:border-slate-800 rounded-xl overflow-hidden max-h-80 overflow-y-auto">
          <table className="w-full text-xs text-left text-slate-600 dark:text-slate-300">
            <thead className="bg-slate-50 dark:bg-slate-800/50 text-slate-500 uppercase text-[10px] font-semibold sticky top-0 border-b border-slate-200 dark:border-slate-800">
              <tr>
                <th className="px-3 py-2">Date</th>
                <th className="px-3 py-2">Document Type</th>
                <th className="px-3 py-2">Doc Number</th>
                <th className="px-3 py-2 text-right">Debit (₹)</th>
                <th className="px-3 py-2 text-right">Credit (₹)</th>
                <th className="px-3 py-2 text-right">Balance (₹)</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-800 font-mono">
              {isLoading ? (
                <tr>
                  <td colSpan={6} className="px-4 py-8 text-center text-slate-400 font-sans">
                    Loading ledger transactions...
                  </td>
                </tr>
              ) : !ledgerData?.transactions?.length ? (
                <tr>
                  <td colSpan={6} className="px-4 py-8 text-center text-slate-400 font-sans">
                    No transactions found for this party.
                  </td>
                </tr>
              ) : (
                ledgerData.transactions.map((tx: any, idx: number) => (
                  <tr key={idx} className="hover:bg-slate-50/50">
                    <td className="px-3 py-2 text-[11px] font-sans">{tx.doc_date}</td>
                    <td className="px-3 py-2 font-sans font-medium">{tx.type}</td>
                    <td className="px-3 py-2 font-bold text-slate-900 dark:text-white">{tx.doc_number}</td>
                    <td className="px-3 py-2 text-right text-red-600">{tx.debit > 0 ? formatINR(tx.debit) : "—"}</td>
                    <td className="px-3 py-2 text-right text-emerald-600">
                      {tx.credit > 0 ? formatINR(tx.credit) : "—"}
                    </td>
                    <td className="px-3 py-2 text-right font-bold">{formatINR(tx.running_balance)}</td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>

        <div className="flex justify-end pt-2">
          <button
            onClick={onClose}
            className="px-4 py-2 bg-slate-100 hover:bg-slate-200 dark:bg-slate-800 text-xs font-semibold rounded-xl text-slate-700 dark:text-slate-300"
          >
            Close Statement
          </button>
        </div>
      </div>
    </div>
  );
};
