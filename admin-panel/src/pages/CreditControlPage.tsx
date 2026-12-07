import { useEffect, useState } from 'react';
import { api } from '../services/api';
import { useAuth } from '../context/AuthContext';

type Tab = 'dashboard' | 'aging' | 'overrides' | 'reports' | 'settings';

export function CreditControlPage() {
  const { user } = useAuth();
  const isOwner = user?.role === 'store_owner' || user?.role === 'super_admin';

  const [tab, setTab] = useState<Tab>('dashboard');
  const [dashboard, setDashboard] = useState<any>(null);
  const [settings, setSettings] = useState<any>(null);
  const [versions, setVersions] = useState<any[]>([]);
  const [preview, setPreview] = useState<any>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [selectedCustomer, setSelectedCustomer] = useState<any>(null);
  const [holdReason, setHoldReason] = useState('');

  const loadDashboard = async () => {
    setLoading(true);
    try {
      const res = await api.get('/admin/credit-control/dashboard');
      setDashboard(res.data);
    } finally {
      setLoading(false);
    }
  };

  const loadSettings = async () => {
    const res = await api.get('/admin/credit-control/settings');
    setSettings(res.data.settings);
    setVersions(res.data.versions || []);
  };

  useEffect(() => {
    loadDashboard();
    loadSettings();
  }, []);

  const handlePreview = async () => {
    const res = await api.post('/admin/credit-control/settings/preview', settings);
    setPreview(res.data.counts);
  };

  const handleSaveSettings = async () => {
    setSaving(true);
    setMessage(null);
    try {
      const res = await api.put('/admin/credit-control/settings', {
        ...settings,
        reason: 'Updated from Admin Panel',
      });
      setSettings(res.data.settings ?? settings);
      setPreview(null);
      setMessage('Credit control settings saved.');
      await loadDashboard();
    } catch (err: any) {
      setMessage(err?.response?.data?.error || 'Failed to save settings.');
    } finally {
      setSaving(false);
    }
  };

  const openCustomerProfile = async (customerId: number) => {
    const res = await api.get(`/admin/credit-control/customers/${customerId}`);
    setSelectedCustomer(res.data);
  };

  const toggleHold = async (customerId: number, isHold: boolean) => {
    if (!holdReason.trim()) {
      setMessage('A reason is required to change credit hold.');
      return;
    }
    const endpoint = isHold
      ? `/admin/credit-control/customers/${customerId}/unhold`
      : `/admin/credit-control/customers/${customerId}/hold`;
    await api.post(endpoint, { reason: holdReason.trim() });
    setHoldReason('');
    await openCustomerProfile(customerId);
    await loadDashboard();
  };

  const formatINR = (val: number) =>
    `₹${Number(val || 0).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

  const counts = dashboard?.status_counts ?? { ok: 0, due_soon: 0, overdue_in_grace: 0, blocked: 0 };
  const aging = dashboard?.aging ?? { rows: [], totals: {} };

  return (
    <div className="p-6 space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold text-slate-900 dark:text-slate-100">Credit Period Control</h1>
          <p className="text-sm text-slate-500">Overdue receivables, grace periods, billing blocks, and reminders</p>
        </div>
        <div className="flex gap-2">
          {(['dashboard', 'aging', 'overrides', 'reports', 'settings'] as Tab[]).map((t) => (
            <button
              key={t}
              onClick={() => setTab(t)}
              className={`px-3 py-1.5 rounded-lg text-sm font-medium capitalize ${
                tab === t ? 'bg-indigo-600 text-white' : 'bg-slate-100 text-slate-700 hover:bg-slate-200'
              }`}
            >
              {t === 'settings' ? 'Settings' : t}
            </button>
          ))}
        </div>
      </div>

      {message && (
        <div className="p-3 rounded-lg bg-indigo-50 border border-indigo-200 text-indigo-800 text-sm">
          {message}
        </div>
      )}

      {tab === 'dashboard' && (
        <div className="space-y-6">
          <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
            <div className="p-4 rounded-xl border bg-white">
              <div className="text-xs text-slate-500">OK</div>
              <div className="text-2xl font-bold text-emerald-600">{counts.ok}</div>
            </div>
            <div className="p-4 rounded-xl border bg-white">
              <div className="text-xs text-slate-500">Due Soon</div>
              <div className="text-2xl font-bold text-amber-600">{counts.due_soon}</div>
            </div>
            <div className="p-4 rounded-xl border bg-white">
              <div className="text-xs text-slate-500">Overdue (In Grace)</div>
              <div className="text-2xl font-bold text-orange-600">{counts.overdue_in_grace}</div>
            </div>
            <div className="p-4 rounded-xl border bg-white">
              <div className="text-xs text-slate-500">Blocked</div>
              <div className="text-2xl font-bold text-rose-600">{counts.blocked}</div>
            </div>
          </div>

          <div className="rounded-xl border bg-white overflow-hidden">
            <div className="px-4 py-3 border-b font-semibold text-slate-800">6-Bucket Customer Aging</div>
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead className="bg-slate-50 text-slate-600">
                  <tr>
                    <th className="px-4 py-2 text-left">Customer</th>
                    <th className="px-3 py-2 text-right">Current</th>
                    <th className="px-3 py-2 text-right">1-15d</th>
                    <th className="px-3 py-2 text-right">16-30d</th>
                    <th className="px-3 py-2 text-right">31-60d</th>
                    <th className="px-3 py-2 text-right">61-90d</th>
                    <th className="px-3 py-2 text-right">&gt;90d</th>
                    <th className="px-4 py-2 text-right">Total</th>
                  </tr>
                </thead>
                <tbody className="divide-y">
                  {(aging.rows || []).map((row: any) => (
                    <tr key={row.customer_id ?? row.customer_name} className="hover:bg-slate-50">
                      <td className="px-4 py-2 font-medium">
                        {row.customer_id ? (
                          <button className="text-indigo-600 hover:underline" onClick={() => openCustomerProfile(row.customer_id)}>
                            {row.customer_name}
                          </button>
                        ) : (
                          row.customer_name
                        )}
                      </td>
                      <td className="px-3 py-2 text-right font-mono">{formatINR(row.current)}</td>
                      <td className="px-3 py-2 text-right font-mono">{formatINR(row.days_1_15)}</td>
                      <td className="px-3 py-2 text-right font-mono">{formatINR(row.days_16_30)}</td>
                      <td className="px-3 py-2 text-right font-mono">{formatINR(row.days_31_60)}</td>
                      <td className="px-3 py-2 text-right font-mono">{formatINR(row.days_61_90)}</td>
                      <td className="px-3 py-2 text-right font-mono">{formatINR(row.days_91_plus)}</td>
                      <td className="px-4 py-2 text-right font-mono font-semibold">{formatINR(row.total_outstanding)}</td>
                    </tr>
                  ))}
                  {!loading && (aging.rows || []).length === 0 && (
                    <tr>
                      <td colSpan={8} className="px-4 py-6 text-center text-slate-400">
                        No open customer receivables.
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {tab === 'aging' && (
        <div className="rounded-xl border bg-white p-4">
          <h2 className="font-semibold mb-3">Overdue Invoices</h2>
          <div className="space-y-2 text-sm">
            {(dashboard?.overdue_invoices || []).map((inv: any) => (
              <div key={inv.id} className="flex justify-between border-b pb-2">
                <span>{inv.invoice_number} — {inv.customer_name} (Due {inv.due_date})</span>
                <span className="font-mono font-semibold">{formatINR(inv.grand_total - inv.paid_amount)}</span>
              </div>
            ))}
          </div>
        </div>
      )}

      {tab === 'overrides' && (
        <div className="rounded-xl border bg-white p-4">
          <h2 className="font-semibold mb-3">Credit Overrides & Promise-to-Pay Extensions</h2>
          <div className="space-y-2 text-sm">
            {(dashboard?.overrides || []).map((ov: any) => (
              <div key={ov.id} className="flex justify-between border-b pb-2">
                <span>
                  {ov.customer?.name} · {ov.override_type} · Approver: {ov.approver_name} · {ov.reason}
                </span>
                <span className="uppercase text-xs font-semibold px-2 py-0.5 rounded bg-slate-100">{ov.status}</span>
              </div>
            ))}
          </div>
        </div>
      )}

      {tab === 'reports' && (
        <div className="rounded-xl border bg-white p-4 space-y-3">
          <h2 className="font-semibold">Credit Control Reports (CSV / Spreadsheet Export)</h2>
          <div className="flex flex-wrap gap-2">
            {['overdue', 'aging', 'blocks-overrides', 'reminders', 'collection-efficiency'].map((r) => (
              <a
                key={r}
                href={`/api/admin/credit-control/reports/${r}?format=csv`}
                className="px-3 py-2 rounded-lg border bg-slate-50 hover:bg-slate-100 text-sm font-medium capitalize"
              >
                Export {r.replace('-', ' ')} (CSV)
              </a>
            ))}
          </div>
        </div>
      )}

      {tab === 'settings' && settings && (
        <div className="rounded-xl border bg-white p-6 space-y-4">
          <div className="flex items-center justify-between">
            <label className="flex items-center gap-2 font-semibold">
              <input
                type="checkbox"
                checked={!!settings.credit_control_enabled}
                onChange={(e) => setSettings({ ...settings, credit_control_enabled: e.target.checked })}
              />
              Enable Credit Period Control (Master Switch)
            </label>
            <span className="text-xs text-slate-500">Version v{settings.version ?? 1}</span>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-3 gap-4 text-sm">
            <label className="block">
              <span className="text-slate-600">Default Credit Period (Days)</span>
              <input
                type="number"
                className="mt-1 w-full rounded border px-3 py-1.5"
                disabled={!isOwner && (settings.locked_fields || []).includes('default_credit_days')}
                value={settings.default_credit_days ?? 30}
                onChange={(e) => setSettings({ ...settings, default_credit_days: Number(e.target.value) })}
              />
            </label>
            <label className="block">
              <span className="text-slate-600">Grace Period (Days)</span>
              <input
                type="number"
                className="mt-1 w-full rounded border px-3 py-1.5"
                disabled={!isOwner && (settings.locked_fields || []).includes('default_grace_days')}
                value={settings.default_grace_days ?? 15}
                onChange={(e) => setSettings({ ...settings, default_grace_days: Number(e.target.value) })}
              />
            </label>
            <label className="block">
              <span className="text-slate-600">Minimum Overdue Amount (₹)</span>
              <input
                type="number"
                className="mt-1 w-full rounded border px-3 py-1.5"
                value={settings.min_overdue_amount ?? 0}
                onChange={(e) => setSettings({ ...settings, min_overdue_amount: Number(e.target.value) })}
              />
            </label>
            <label className="block">
              <span className="text-slate-600">Block Scope</span>
              <select
                className="mt-1 w-full rounded border px-3 py-1.5"
                value={settings.block_scope ?? 'credit_sales_only'}
                onChange={(e) => setSettings({ ...settings, block_scope: e.target.value })}
              >
                <option value="credit_sales_only">Credit sales only</option>
                <option value="all_sales">All sales</option>
              </select>
            </label>
            <label className="block">
              <span className="text-slate-600">Enforcement Start Date</span>
              <input
                type="date"
                className="mt-1 w-full rounded border px-3 py-1.5"
                value={settings.enforcement_start_date ?? ''}
                onChange={(e) => setSettings({ ...settings, enforcement_start_date: e.target.value || null })}
              />
            </label>
            <label className="block">
              <span className="text-slate-600">Daily Check Time</span>
              <input
                type="time"
                className="mt-1 w-full rounded border px-3 py-1.5"
                value={settings.daily_check_time ?? '09:00'}
                onChange={(e) => setSettings({ ...settings, daily_check_time: e.target.value })}
              />
            </label>
          </div>

          {preview && (
            <div className="p-3 rounded-lg bg-amber-50 border border-amber-200 text-amber-900 text-sm">
              Impact Preview: Would block {preview.blocked} customer(s), {preview.overdue_in_grace} in grace, {preview.due_soon} due soon.
            </div>
          )}

          <div className="flex gap-3">
            <button
              type="button"
              onClick={handlePreview}
              className="px-4 py-2 rounded-lg border bg-slate-50 hover:bg-slate-100 text-sm font-medium"
            >
              Preview Impact
            </button>
            <button
              type="button"
              disabled={saving}
              onClick={handleSaveSettings}
              className="px-4 py-2 rounded-lg bg-indigo-600 text-white text-sm font-medium hover:bg-indigo-700"
            >
              {saving ? 'Saving...' : 'Save Credit Settings'}
            </button>
          </div>

          {versions.length > 0 && (
            <div className="pt-4 border-t text-xs text-slate-500">
              Recent versions: {versions.map((v) => `v${v.version}`).join(', ')}
            </div>
          )}
        </div>
      )}

      {selectedCustomer && (
        <div className="fixed inset-0 bg-black/40 flex items-center justify-center z-50 p-4">
          <div className="bg-white rounded-xl max-w-xl w-full p-6 space-y-4">
            <div className="flex justify-between items-center">
              <h3 className="text-lg font-bold">{selectedCustomer.customer.name} — Credit Profile</h3>
              <button onClick={() => setSelectedCustomer(null)} className="text-slate-500 hover:text-slate-800">Close</button>
            </div>
            <div className="grid grid-cols-2 gap-3 text-sm">
              <div>Status: <strong className="uppercase">{selectedCustomer.credit_status.status}</strong></div>
              <div>Overdue: <strong>{formatINR(selectedCustomer.credit_status.overdue_amount)}</strong></div>
              <div>Credit Limit: <strong>{formatINR(selectedCustomer.customer.credit_limit)}</strong></div>
              <div>Credit Hold: <strong>{selectedCustomer.customer.credit_hold ? 'ON' : 'OFF'}</strong></div>
            </div>
            <div className="flex gap-2">
              <input
                type="text"
                placeholder="Reason for hold/release..."
                className="flex-1 rounded border px-3 py-1.5 text-sm"
                value={holdReason}
                onChange={(e) => setHoldReason(e.target.value)}
              />
              <button
                onClick={() => toggleHold(selectedCustomer.customer.id, !!selectedCustomer.customer.credit_hold)}
                className="px-3 py-1.5 rounded bg-rose-600 text-white text-sm"
              >
                {selectedCustomer.customer.credit_hold ? 'Release Hold' : 'Place Hold'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
export default CreditControlPage;
