import React, { useEffect, useState } from "react";
import { Store } from "../types";
import { api } from "../services/api";
import { useAuth } from "../context/AuthContext";
import { ConfirmModal } from "../components/ConfirmModal";
import {
  ArrowLeftRight,
  Plus,
  RefreshCw,
  Edit2,
  Unlink,
  X,
  CheckCircle2,
  XCircle,
  AlertCircle,
} from "lucide-react";

/** One organization-level trading pair: seller's invoices become buyer's purchases. */
export interface TradingLink {
  id: number;
  seller_store_id: number;
  buyer_store_id: number;
  seller_party_id?: number | null;
  buyer_party_id?: number | null;
  enabled: boolean;
  auto_accept: boolean;
  buyer_rate_rule: "seller_rate" | "buyer_mrp";
  mismatch_tolerance_paise: number;
  notify_on_send: boolean;
  notify_on_post: boolean;
  notify_on_return: boolean;
  status: "active" | "unlinked";
  version: number;
  seller_store?: Pick<Store, "id" | "name"> & { gstin?: string | null; state_code?: string | null };
  buyer_store?: Pick<Store, "id" | "name"> & { gstin?: string | null; state_code?: string | null };
  seller_party?: { id: number; name?: string } | null;
  buyer_party?: { id: number; name?: string } | null;
  pending_documents_count?: number;
}

interface LinkSettingsForm {
  enabled: boolean;
  auto_accept: boolean;
  buyer_rate_rule: "seller_rate" | "buyer_mrp";
  mismatch_tolerance_paise: number;
  notify_on_send: boolean;
  notify_on_post: boolean;
  notify_on_return: boolean;
}

const DEFAULT_SETTINGS: LinkSettingsForm = {
  enabled: true,
  auto_accept: false,
  buyer_rate_rule: "seller_rate",
  mismatch_tolerance_paise: 0,
  notify_on_send: true,
  notify_on_post: true,
  notify_on_return: true,
};

function settingsFromLink(link: TradingLink): LinkSettingsForm {
  return {
    enabled: Boolean(link.enabled),
    auto_accept: Boolean(link.auto_accept),
    buyer_rate_rule: link.buyer_rate_rule === "buyer_mrp" ? "buyer_mrp" : "seller_rate",
    mismatch_tolerance_paise: Number(link.mismatch_tolerance_paise ?? 0),
    notify_on_send: Boolean(link.notify_on_send),
    notify_on_post: Boolean(link.notify_on_post),
    notify_on_return: Boolean(link.notify_on_return),
  };
}

function formatPaise(paise: number): string {
  return `₹${(Number(paise || 0) / 100).toFixed(2)}`;
}

/** The settings block shared by the create and edit dialogs. */
const SettingsFields: React.FC<{
  form: LinkSettingsForm;
  onChange: (form: LinkSettingsForm) => void;
  idPrefix: string;
}> = ({ form, onChange, idPrefix }) => (
  <div className="space-y-3">
    <div className="grid grid-cols-2 gap-3">
      <div>
        <label htmlFor={`${idPrefix}-rate-rule`} className="block font-medium text-slate-700 dark:text-slate-300 mb-1">
          Buyer rate rule
        </label>
        <select
          id={`${idPrefix}-rate-rule`}
          value={form.buyer_rate_rule}
          onChange={(e) => onChange({ ...form, buyer_rate_rule: e.target.value as LinkSettingsForm["buyer_rate_rule"] })}
          className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 dark:bg-slate-800 dark:text-white"
        >
          <option value="seller_rate">Seller's rate</option>
          <option value="buyer_mrp">Buyer's MRP</option>
        </select>
      </div>
      <div>
        <label htmlFor={`${idPrefix}-tolerance`} className="block font-medium text-slate-700 dark:text-slate-300 mb-1">
          Mismatch tolerance (paise)
        </label>
        <input
          id={`${idPrefix}-tolerance`}
          type="number"
          min={0}
          step={1}
          value={form.mismatch_tolerance_paise}
          onChange={(e) => onChange({ ...form, mismatch_tolerance_paise: Math.max(0, Math.round(Number(e.target.value) || 0)) })}
          className="w-full px-3 py-2 rounded-xl font-mono border border-slate-200 dark:border-slate-700 dark:bg-slate-800 dark:text-white"
        />
        <p className="mt-1 text-[10px] text-slate-400">= {formatPaise(form.mismatch_tolerance_paise)} per line</p>
      </div>
    </div>

    <div className="space-y-2 bg-slate-50 dark:bg-slate-800/40 p-3.5 rounded-xl border border-slate-200/80 dark:border-slate-800">
      <label className="flex items-center gap-2.5 text-slate-700 dark:text-slate-300 cursor-pointer select-none">
        <input
          type="checkbox"
          checked={form.enabled}
          onChange={(e) => onChange({ ...form, enabled: e.target.checked })}
          className="rounded border-slate-300 text-brand-600 focus:ring-brand-500"
        />
        <span>Link enabled (invoices may flow)</span>
      </label>
      <label className="flex items-center gap-2.5 text-slate-700 dark:text-slate-300 cursor-pointer select-none">
        <input
          type="checkbox"
          checked={form.auto_accept}
          onChange={(e) => onChange({ ...form, auto_accept: e.target.checked })}
          className="rounded border-slate-300 text-brand-600 focus:ring-brand-500"
        />
        <span>Auto-accept incoming documents</span>
      </label>
      <label className="flex items-center gap-2.5 text-slate-700 dark:text-slate-300 cursor-pointer select-none">
        <input
          type="checkbox"
          checked={form.notify_on_send}
          onChange={(e) => onChange({ ...form, notify_on_send: e.target.checked })}
          className="rounded border-slate-300 text-brand-600 focus:ring-brand-500"
        />
        <span>Notify on send</span>
      </label>
      <label className="flex items-center gap-2.5 text-slate-700 dark:text-slate-300 cursor-pointer select-none">
        <input
          type="checkbox"
          checked={form.notify_on_post}
          onChange={(e) => onChange({ ...form, notify_on_post: e.target.checked })}
          className="rounded border-slate-300 text-brand-600 focus:ring-brand-500"
        />
        <span>Notify on post</span>
      </label>
      <label className="flex items-center gap-2.5 text-slate-700 dark:text-slate-300 cursor-pointer select-none">
        <input
          type="checkbox"
          checked={form.notify_on_return}
          onChange={(e) => onChange({ ...form, notify_on_return: e.target.checked })}
          className="rounded border-slate-300 text-brand-600 focus:ring-brand-500"
        />
        <span>Notify on return</span>
      </label>
    </div>
  </div>
);

const ErrorBanner: React.FC<{ message: string }> = ({ message }) => (
  <div className="p-3 rounded-xl text-xs flex items-center gap-2.5 bg-red-50 text-red-800 border border-red-300 dark:bg-red-950/40 dark:text-red-300 dark:border-red-800">
    <AlertCircle className="w-4 h-4 shrink-0 text-red-600 dark:text-red-400" />
    <span className="font-medium">{message}</span>
  </div>
);

export const TradingLinksPage: React.FC = () => {
  const { hasPermission } = useAuth();
  const [links, setLinks] = useState<TradingLink[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [unlinkError, setUnlinkError] = useState<string | null>(null);

  // Store options for the create dialog; never pre-selected.
  const [stores, setStores] = useState<Store[]>([]);
  const [storesError, setStoresError] = useState<string | null>(null);

  const [isCreateOpen, setIsCreateOpen] = useState(false);
  const [sellerStoreId, setSellerStoreId] = useState("");
  const [buyerStoreId, setBuyerStoreId] = useState("");
  const [createForm, setCreateForm] = useState<LinkSettingsForm>(DEFAULT_SETTINGS);
  const [createError, setCreateError] = useState<string | null>(null);
  const [isCreating, setIsCreating] = useState(false);

  const [editingLink, setEditingLink] = useState<TradingLink | null>(null);
  const [editForm, setEditForm] = useState<LinkSettingsForm>(DEFAULT_SETTINGS);
  const [editError, setEditError] = useState<string | null>(null);
  const [isSavingEdit, setIsSavingEdit] = useState(false);

  const [unlinkTarget, setUnlinkTarget] = useState<TradingLink | null>(null);

  const fetchLinks = async () => {
    setIsLoading(true);
    setLoadError(null);
    try {
      const res = await api.get<{ links: TradingLink[] }>("/admin/trading/links");
      setLinks(res.links || []);
    } catch (err: any) {
      setLoadError(err?.message || "Failed to load trading links.");
    } finally {
      setIsLoading(false);
    }
  };

  const fetchStores = async () => {
    setStoresError(null);
    try {
      const res = await api.get<{ data: Store[] }>("/admin/stores");
      setStores(res.data || []);
    } catch (err: any) {
      setStoresError(err?.message || "Failed to load stores.");
    }
  };

  useEffect(() => {
    fetchLinks();
    fetchStores();
  }, []);

  const openCreate = () => {
    // Both legs start unselected on purpose: a silently pre-filled store is
    // how a pair gets pointed at the wrong branch.
    setSellerStoreId("");
    setBuyerStoreId("");
    setCreateForm(DEFAULT_SETTINGS);
    setCreateError(null);
    setIsCreateOpen(true);
  };

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!sellerStoreId || !buyerStoreId) {
      setCreateError("Pick both the seller store and the buyer store.");
      return;
    }
    if (sellerStoreId === buyerStoreId) {
      setCreateError("A store cannot trade with itself. Pick two different stores.");
      return;
    }

    setIsCreating(true);
    setCreateError(null);
    try {
      await api.post("/admin/trading/links", {
        seller_store_id: Number(sellerStoreId),
        buyer_store_id: Number(buyerStoreId),
        ...createForm,
      });
      setIsCreateOpen(false);
      await fetchLinks();
    } catch (err: any) {
      setCreateError(err?.message || "Failed to create trading link.");
    } finally {
      setIsCreating(false);
    }
  };

  const openEdit = (link: TradingLink) => {
    setEditingLink(link);
    setEditForm(settingsFromLink(link));
    setEditError(null);
  };

  const handleSaveEdit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingLink) return;

    setIsSavingEdit(true);
    setEditError(null);
    try {
      await api.put(`/admin/trading/links/${editingLink.id}`, { ...editForm });
      setEditingLink(null);
      await fetchLinks();
    } catch (err: any) {
      setEditError(err?.message || "Failed to save link settings.");
    } finally {
      setIsSavingEdit(false);
    }
  };

  const handleUnlink = async () => {
    if (!unlinkTarget) return;
    setUnlinkError(null);
    try {
      await api.delete(`/admin/trading/links/${unlinkTarget.id}`);
      await fetchLinks();
    } catch (err: any) {
      // The server refuses while documents are pending; show its message verbatim.
      setUnlinkError(err?.message || "Failed to unlink stores.");
    }
  };

  const storeLabel = (s?: TradingLink["seller_store"], fallbackId?: number) =>
    s?.name || `Store #${fallbackId ?? "?"}`;

  return (
    <div className="space-y-6">
      {/* Header Bar */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h1 className="text-xl font-black text-slate-900 dark:text-white tracking-tight flex items-center gap-2">
            <ArrowLeftRight className="w-5 h-5 text-brand-600" />
            <span>Trading Links</span>
          </h1>
          <p className="text-xs text-slate-500 dark:text-slate-400">
            Linked store pairs: the seller's sales invoice becomes the buyer's purchase.
          </p>
        </div>

        <div className="flex items-center gap-2">
          <button
            onClick={fetchLinks}
            title="Reload trading links"
            className="p-2 text-slate-500 hover:text-slate-800 dark:text-slate-400 dark:hover:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 rounded-xl"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${isLoading ? "animate-spin" : ""}`} />
          </button>
          {hasPermission("trading", "create") && (
            <button
              onClick={openCreate}
              className="flex items-center gap-1.5 px-3.5 py-2 bg-brand-600 hover:bg-brand-500 text-white text-xs font-bold rounded-xl shadow-sm transition-all"
            >
              <Plus className="w-4 h-4" />
              <span>Link Stores</span>
            </button>
          )}
        </div>
      </div>

      {loadError && <ErrorBanner message={loadError} />}
      {unlinkError && <ErrorBanner message={unlinkError} />}
      {storesError && <ErrorBanner message={storesError} />}

      {/* Links Table */}
      <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 shadow-xs overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-xs text-left text-slate-600 dark:text-slate-300">
            <thead className="bg-slate-50 dark:bg-slate-800/50 text-slate-500 dark:text-slate-400 uppercase text-[10px] font-semibold border-b border-slate-200 dark:border-slate-800">
              <tr>
                <th className="px-4 py-3">Seller → Buyer</th>
                <th className="px-4 py-3 text-center">Enabled</th>
                <th className="px-4 py-3 text-center">Auto-Accept</th>
                <th className="px-4 py-3">Rate Rule</th>
                <th className="px-4 py-3 text-right">Tolerance</th>
                <th className="px-4 py-3 text-right">Pending Docs</th>
                <th className="px-4 py-3 text-center">Status</th>
                <th className="px-4 py-3 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
              {isLoading ? (
                <tr>
                  <td colSpan={8} className="px-4 py-8 text-center text-slate-400">
                    Loading trading links...
                  </td>
                </tr>
              ) : links.length === 0 ? (
                <tr>
                  <td colSpan={8} className="px-4 py-8 text-center text-slate-400">
                    No trading links yet. Use "Link Stores" to connect a seller store with a buyer store.
                  </td>
                </tr>
              ) : (
                links.map((link) => (
                  <tr key={link.id} className="hover:bg-slate-50/50 dark:hover:bg-slate-800/40">
                    <td className="px-4 py-3">
                      <div className="flex items-center gap-2">
                        <div>
                          <div className="font-bold text-slate-900 dark:text-white">
                            {storeLabel(link.seller_store, link.seller_store_id)}
                          </div>
                          <div className="text-[10px] font-mono text-slate-400">
                            {link.seller_store?.gstin || "No GSTIN"}
                          </div>
                        </div>
                        <ArrowLeftRight className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                        <div>
                          <div className="font-bold text-slate-900 dark:text-white">
                            {storeLabel(link.buyer_store, link.buyer_store_id)}
                          </div>
                          <div className="text-[10px] font-mono text-slate-400">
                            {link.buyer_store?.gstin || "No GSTIN"}
                          </div>
                        </div>
                      </div>
                    </td>
                    <td className="px-4 py-3 text-center">
                      <span
                        className={`inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[10px] font-bold ${
                          link.enabled
                            ? "bg-emerald-100 dark:bg-emerald-950/60 text-emerald-700 dark:text-emerald-400"
                            : "bg-slate-100 dark:bg-slate-800 text-slate-500 dark:text-slate-400"
                        }`}
                      >
                        {link.enabled ? <CheckCircle2 className="w-3 h-3" /> : <XCircle className="w-3 h-3" />}
                        <span>{link.enabled ? "Enabled" : "Paused"}</span>
                      </span>
                    </td>
                    <td className="px-4 py-3 text-center">{link.auto_accept ? "Yes" : "No"}</td>
                    <td className="px-4 py-3">{link.buyer_rate_rule === "buyer_mrp" ? "Buyer MRP" : "Seller rate"}</td>
                    <td className="px-4 py-3 text-right font-mono">{formatPaise(link.mismatch_tolerance_paise)}</td>
                    <td className="px-4 py-3 text-right font-mono">{link.pending_documents_count ?? 0}</td>
                    <td className="px-4 py-3 text-center">
                      <span
                        className={`inline-flex px-2.5 py-0.5 rounded-full text-[10px] font-bold ${
                          link.status === "active"
                            ? "bg-emerald-100 dark:bg-emerald-950/60 text-emerald-700 dark:text-emerald-400"
                            : "bg-red-100 dark:bg-red-950/60 text-red-700 dark:text-red-400"
                        }`}
                      >
                        {link.status === "active" ? "Active" : "Unlinked"}
                      </span>
                    </td>
                    <td className="px-4 py-3 text-right">
                      <div className="flex items-center justify-end gap-1.5">
                        {hasPermission("trading", "edit") && (
                          <button
                            onClick={() => openEdit(link)}
                            title="Edit link settings"
                            className="p-1.5 text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 rounded-lg"
                          >
                            <Edit2 className="w-3.5 h-3.5" />
                          </button>
                        )}
                        {hasPermission("trading", "delete") && link.status === "active" && (
                          <button
                            onClick={() => {
                              setUnlinkError(null);
                              setUnlinkTarget(link);
                            }}
                            title="Unlink stores"
                            className="p-1.5 text-red-500 hover:bg-red-50 dark:hover:bg-red-950/40 rounded-lg"
                          >
                            <Unlink className="w-3.5 h-3.5" />
                          </button>
                        )}
                      </div>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* Create Link Modal */}
      {isCreateOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-xs p-4 overflow-y-auto">
          <div className="bg-white dark:bg-slate-900 rounded-2xl shadow-2xl border border-slate-200 dark:border-slate-800 max-w-xl w-full p-6 space-y-4 my-8">
            <div className="flex items-center justify-between pb-3 border-b border-slate-100 dark:border-slate-800">
              <h3 className="font-bold text-slate-900 dark:text-white text-sm">Link Stores for Trading</h3>
              <button
                onClick={() => setIsCreateOpen(false)}
                className="text-slate-400 hover:text-slate-600 dark:hover:text-slate-200"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <form onSubmit={handleCreate} className="space-y-4 text-xs">
              {createError && <ErrorBanner message={createError} />}

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label htmlFor="link-seller-store" className="block font-medium text-slate-700 dark:text-slate-300 mb-1">
                    Seller store *
                  </label>
                  <select
                    id="link-seller-store"
                    required
                    value={sellerStoreId}
                    onChange={(e) => setSellerStoreId(e.target.value)}
                    className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 dark:bg-slate-800 dark:text-white"
                  >
                    <option value="" disabled>
                      Select seller store
                    </option>
                    {stores.map((s) => (
                      <option key={s.id} value={String(s.id)}>
                        {s.name} {s.gstin ? `(${s.gstin})` : ""}
                      </option>
                    ))}
                  </select>
                  <p className="mt-1 text-[10px] text-slate-400">Its sales invoices are sent to the buyer.</p>
                </div>
                <div>
                  <label htmlFor="link-buyer-store" className="block font-medium text-slate-700 dark:text-slate-300 mb-1">
                    Buyer store *
                  </label>
                  <select
                    id="link-buyer-store"
                    required
                    value={buyerStoreId}
                    onChange={(e) => setBuyerStoreId(e.target.value)}
                    className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 dark:bg-slate-800 dark:text-white"
                  >
                    <option value="" disabled>
                      Select buyer store
                    </option>
                    {stores.map((s) => (
                      <option key={s.id} value={String(s.id)}>
                        {s.name} {s.gstin ? `(${s.gstin})` : ""}
                      </option>
                    ))}
                  </select>
                  <p className="mt-1 text-[10px] text-slate-400">Receives them as purchases in its inbox.</p>
                </div>
              </div>

              <SettingsFields form={createForm} onChange={setCreateForm} idPrefix="create-link" />

              <div className="flex justify-end gap-2 pt-2 border-t border-slate-100 dark:border-slate-800">
                <button
                  type="button"
                  onClick={() => setIsCreateOpen(false)}
                  className="px-4 py-2 rounded-xl text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={isCreating || !sellerStoreId || !buyerStoreId}
                  className="px-4 py-2 rounded-xl bg-brand-600 hover:bg-brand-500 text-white font-bold shadow-sm disabled:opacity-50 disabled:cursor-not-allowed"
                >
                  {isCreating ? "Linking..." : "Create Link"}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Edit Settings Modal */}
      {editingLink && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-xs p-4 overflow-y-auto">
          <div className="bg-white dark:bg-slate-900 rounded-2xl shadow-2xl border border-slate-200 dark:border-slate-800 max-w-xl w-full p-6 space-y-4 my-8">
            <div className="flex items-center justify-between pb-3 border-b border-slate-100 dark:border-slate-800">
              <h3 className="font-bold text-slate-900 dark:text-white text-sm">
                Link Settings: {storeLabel(editingLink.seller_store, editingLink.seller_store_id)} →{" "}
                {storeLabel(editingLink.buyer_store, editingLink.buyer_store_id)}
              </h3>
              <button
                onClick={() => setEditingLink(null)}
                className="text-slate-400 hover:text-slate-600 dark:hover:text-slate-200"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <form onSubmit={handleSaveEdit} className="space-y-4 text-xs">
              {editError && <ErrorBanner message={editError} />}

              <SettingsFields form={editForm} onChange={setEditForm} idPrefix="edit-link" />

              <div className="flex justify-end gap-2 pt-2 border-t border-slate-100 dark:border-slate-800">
                <button
                  type="button"
                  onClick={() => setEditingLink(null)}
                  className="px-4 py-2 rounded-xl text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={isSavingEdit}
                  className="px-4 py-2 rounded-xl bg-brand-600 hover:bg-brand-500 text-white font-bold shadow-sm disabled:opacity-50"
                >
                  {isSavingEdit ? "Saving..." : "Save Settings"}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Unlink Confirmation */}
      <ConfirmModal
        isOpen={Boolean(unlinkTarget)}
        onClose={() => setUnlinkTarget(null)}
        onConfirm={handleUnlink}
        title={`Unlink ${storeLabel(unlinkTarget?.seller_store, unlinkTarget?.seller_store_id)} → ${storeLabel(unlinkTarget?.buyer_store, unlinkTarget?.buyer_store_id)}`}
        message="Unlinking stops new documents from flowing between these stores. Documents already pending must be resolved first."
        confirmText="Unlink Stores"
        danger={true}
        requireReason={false}
      />
    </div>
  );
};