import React, { useCallback, useEffect, useState } from "react";
import { Check, Copy, KeyRound, X } from "lucide-react";
import { api } from "../services/api";
import { formatDateTime } from "../utils/formatters";

interface AccessKey {
  id: number;
  key_prefix: string;
  expires_at: string;
}

interface AccessSession {
  id: number;
  device_name?: string | null;
  ip_address?: string | null;
  last_used_at?: string | null;
  expires_at: string;
}

/**
 * Keys that open the web POS on the selected store without creating a counter.
 */
export const AdminAccessPanel: React.FC<{ canEdit: boolean; canCreate: boolean; onClose: () => void }> = ({
  canEdit,
  canCreate,
  onClose,
}) => {
  const [keys, setKeys] = useState<AccessKey[]>([]);
  const [sessions, setSessions] = useState<AccessSession[]>([]);
  const [issued, setIssued] = useState<{ code: string; expires_at: string } | null>(null);
  const [copied, setCopied] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const res = await api.get<{ keys: AccessKey[]; sessions: AccessSession[] }>("/admin/web-access");
      setKeys(res.keys || []);
      setSessions(res.sessions || []);
    } catch (err: any) {
      setError(err?.message || "Admin access could not be read.");
    }
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  const run = async (action: () => Promise<void>, failure: string) => {
    setBusy(true);
    setError(null);
    try {
      await action();
      await load();
    } catch (err: any) {
      setError(err?.message || failure);
    } finally {
      setBusy(false);
    }
  };

  const create = () =>
    run(async () => {
      setCopied(false);
      setIssued(await api.post<{ code: string; expires_at: string }>("/admin/web-access/keys"));
    }, "The access key could not be created.");

  const revoke = (kind: "keys" | "sessions", id: number) =>
    run(async () => {
      await api.post(`/admin/web-access/${kind}/${id}/revoke`);
      if (kind === "keys") setIssued(null);
    }, "That could not be revoked.");

  const copy = async () => {
    if (!issued) return;
    try {
      await navigator.clipboard.writeText(issued.code);
      setCopied(true);
    } catch {
      setError("The key could not be copied automatically. Select it and copy it manually.");
    }
  };

  const revokeButton = (kind: "keys" | "sessions", id: number) =>
    canEdit && (
      <button
        type="button"
        disabled={busy}
        onClick={() => revoke(kind, id)}
        className="shrink-0 text-xs font-bold text-rose-600 hover:underline disabled:opacity-50"
      >
        Revoke
      </button>
    );

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4" role="presentation">
      <div
        role="dialog"
        aria-label="Web admin access"
        className="w-full max-w-lg max-h-[85vh] overflow-y-auto rounded-2xl bg-white dark:bg-slate-900 p-5 shadow-2xl space-y-4 text-slate-900 dark:text-white"
      >
        <div>
          <p className="text-sm font-black">Web admin access</p>
          <p className="text-xs text-slate-500 dark:text-slate-400">
            Opens the web POS on this store with no counter. A key works once, within 24 hours. The sign-in lasts 7 days
            in that browser unless you revoke it here. Bills made this way are marked ADMIN and are not counted
            in any cash drawer.
          </p>
        </div>

        {error && (
          <p role="alert" className="text-xs font-bold text-rose-600">
            {error}
          </p>
        )}

        {canCreate && (
          <button
            type="button"
            onClick={create}
            disabled={busy}
            className="px-3 py-2 rounded-lg text-xs font-bold bg-emerald-600 text-white hover:bg-emerald-700 disabled:opacity-50 flex items-center gap-1.5"
          >
            <KeyRound className="w-3.5 h-3.5" aria-hidden="true" />
            Create access key
          </button>
        )}

        {issued && (
          <div className="space-y-1">
            <p className="text-xs font-bold">Copy this key now. It cannot be shown again.</p>
            <div className="flex items-start gap-2">
              <code className="block flex-1 break-all font-mono text-sm bg-slate-100 dark:bg-slate-800 rounded-lg p-3">
                {issued.code}
              </code>
              <button
                type="button"
                onClick={copy}
                className="shrink-0 flex items-center gap-1 rounded-lg border border-slate-300 dark:border-slate-600 px-2.5 py-2 text-xs font-semibold"
              >
                {copied ? <Check className="w-3.5 h-3.5" aria-hidden="true" /> : <Copy className="w-3.5 h-3.5" aria-hidden="true" />}
                {copied ? "Copied" : "Copy"}
              </button>
            </div>
            <p className="text-[11px] text-slate-500 dark:text-slate-400">Expires {formatDateTime(issued.expires_at)}</p>
          </div>
        )}

        <div className="space-y-1">
          <p className="text-[11px] font-bold uppercase tracking-wide text-slate-500">Unused keys</p>
          {keys.length === 0 && <p className="text-xs text-slate-500">None.</p>}
          {keys.map((key) => (
            <div key={key.id} className="flex items-center justify-between gap-2 text-xs">
              <span className="font-mono">{key.key_prefix}</span>
              <span className="text-slate-500">expires {formatDateTime(key.expires_at)}</span>
              {revokeButton("keys", key.id)}
            </div>
          ))}
        </div>

        <div className="space-y-1">
          <p className="text-[11px] font-bold uppercase tracking-wide text-slate-500">Signed-in browsers</p>
          {sessions.length === 0 && <p className="text-xs text-slate-500">None.</p>}
          {sessions.map((session) => (
            <div key={session.id} className="flex items-center justify-between gap-2 text-xs">
              <span>
                {session.device_name || "Browser"}
                <span className="block text-[11px] text-slate-500">
                  {session.ip_address || "—"} · last used{" "}
                  {session.last_used_at ? formatDateTime(session.last_used_at) : "never"}
                </span>
              </span>
              {revokeButton("sessions", session.id)}
            </div>
          ))}
        </div>

        <div className="flex justify-end">
          <button
            type="button"
            onClick={onClose}
            className="px-3 py-1.5 rounded-lg text-xs font-bold bg-slate-100 dark:bg-slate-800 flex items-center gap-1.5"
          >
            <X className="w-3.5 h-3.5" aria-hidden="true" />
            Close
          </button>
        </div>
      </div>
    </div>
  );
};
