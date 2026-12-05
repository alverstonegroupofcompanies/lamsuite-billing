import { sqliteStorage } from "../db/sqliteStorage";
import { canonicalizeInvoiceIdentity, clearInvoiceChildren } from "../db/invoiceCacheIdentity";
import { getResolvedApiBaseUrl } from "../../config/env";
import { storeDeviceService } from "../auth/storeDeviceService";
import { storeRegistryService } from "../auth/storeRegistryService";
import { companySettingsService } from "../settings/companySettingsService";
import { parseBusinessRuleError, type BusinessRuleErrorPayload } from "../errors/businessRuleError";
import type { PaymentTenderLine } from "../billing/billingTenderService";
import { cacheServerInvoiceCharges } from "../billing/invoiceCharges";
import { OFFLINE_BANNER_TEXT } from "../data/connectionStore";

export type ConnectionState = "online" | "slow" | "offline";

export interface NetworkHealth {
  state: ConnectionState;
  latencyMs: number;
  lastOnlineTimestamp: number;
  timeSinceLastOnlineMs: number;
}

export interface OnlineInvoiceLinePayload {
  product_id: string;
  product_name?: string;
  batch_id?: string;
  batch_no?: string;
  expiry_date?: string;
  qty: number;
  loose_qty?: number;
  free_qty?: number;
  free_loose_qty?: number;
  units_per_pack?: number;
  unit_price: number;
  mrp?: number;
  discount_percent?: number;
  discount_amount?: number;
  gst_percent?: number;
  rate_basis?: string;
}

export interface OnlineInvoicePayload {
  store_id?: string | number;
  store_code?: string;
  idempotency_key?: string;
  external_id?: string;
  invoice_number?: string;
  invoice_date?: string;
  due_date?: string;
  customer_id?: string;
  customer_name?: string;
  customer_phone?: string;
  customer_gstin?: string;
  place_of_supply?: string;
  payment_mode?: string;
  paid_amount?: number;
  payments?: PaymentTenderLine[];
  counter_id?: string;
  counter_code?: string;
  location_name?: string;
  patient_name?: string;
  doctor_name?: string;
  doctor_reg_no?: string;
  salesperson_id?: string;
  salesperson_name?: string;
  /** PHR-004: who vouched for a restricted line, and the PIN they typed. */
  pharmacist_id?: string;
  pharmacist_pin?: string;
  bill_discount_percent?: number;
  bill_discount_amount?: number;
  manual_round_off?: number | null;
  subtotal?: number;
  discount_total?: number;
  tax_total?: number;
  round_off?: number;
  grand_total?: number;
  tax_mode?: string;
  store_state?: string;
  gst_type?: string;
  is_composition?: boolean;
  is_inter_state?: boolean;
  is_offline_temp?: boolean;
  /** APR-003: the grant an approver minted for this bill, redeemed on save. */
  approval_token?: string;
  approval_reason?: string;
  /** EXP-02: income ledgers keyed below the item table, already resolved against this store. */
  charges?: Record<string, unknown>[];
  items: OnlineInvoiceLinePayload[];
}

export interface AuthoritativeInvoiceResponse {
  success: boolean;
  isOnline: boolean;
  invoice: any;
  affectedBatches?: Array<{
    product_id: number | string;
    batch_id: number | string;
    batch_no: string;
    remaining_stock: number;
  }>;
  tempMappedFrom?: string;
  error?: string;
  /** Structured business-rule payload from the server (code/rule/line/fix). */
  businessRule?: BusinessRuleErrorPayload;
}

export class OnlineTransactionService {
  private connectionState: ConnectionState = "online";
  private lastLatencyMs = 45;
  private lastOnlineTimestamp = Date.now();
  private healthCheckInterval: ReturnType<typeof setInterval> | null = null;
  private listeners = new Set<(health: NetworkHealth) => void>();
  private activeBaseUrl?: string;

  constructor(baseUrl?: string) {
    this.activeBaseUrl = baseUrl;
    this.startHealthMonitor();
  }

  setBaseUrl(url: string) {
    this.activeBaseUrl = url;
  }

  setConnectionState(state: ConnectionState) {
    this.connectionState = state;
  }

  getEffectiveBaseUrl(): string {
    return this.activeBaseUrl || getResolvedApiBaseUrl();
  }

  /**
   * Continuous Health Monitor: fast heartbeat check to detect online / slow (>800ms) / offline.
   */
  startHealthMonitor(intervalMs = 4000) {
    if (this.healthCheckInterval) return;

    this.healthCheckInterval = setInterval(async () => {
      await this.checkConnectionHealth();
    }, intervalMs);

    // Initial check
    this.checkConnectionHealth();
  }

  stopHealthMonitor() {
    if (this.healthCheckInterval) {
      clearInterval(this.healthCheckInterval);
      this.healthCheckInterval = null;
    }
  }

  async checkConnectionHealth(): Promise<NetworkHealth> {
    const start = Date.now();
    let isConnected = false;
    let latency = 0;

    const baseUrl = this.getEffectiveBaseUrl();
    try {
      const controller = new AbortController();
      const timeoutId = setTimeout(() => controller.abort(), 2500);

      const activeStore = storeRegistryService.getActiveStore();

      // Before a counter is claimed there is no store to name. Probe the
      // server's health route instead of asking about store 1's licence.
      if (!activeStore) {
        const res = await fetch(`${baseUrl}/up`, {
          method: "GET",
          headers: { Accept: "application/json" },
          cache: "no-store",
          signal: controller.signal,
        });
        clearTimeout(timeoutId);

        latency = Date.now() - start;
        isConnected = res.ok;
      } else {
        const activeStoreId = String(activeStore.id);

        const res = await fetch(`${baseUrl}/api/license/check?store_id=${encodeURIComponent(activeStoreId)}`, {
          method: "GET",
          headers: {
            Accept: "application/json",
            "X-Store-Id": activeStoreId,
            "Store-Id": activeStoreId,
          },
          cache: "no-store",
          signal: controller.signal,
        });
        clearTimeout(timeoutId);

        latency = Date.now() - start;
        if (res.ok) {
          isConnected = true;
          const body = await res.json().catch(() => ({}));
          if (body && body.is_active !== undefined) {
            const isActive = Boolean(body.is_active);
            if (activeStore.is_active !== isActive) {
              await storeRegistryService.setStoreActiveStatus(activeStore.id, isActive);
              await companySettingsService.updateLocalFromRemote({ is_active: isActive });
            }
          }
          if (body && body.last_reset_at) {
            const storeId = String(body.store_id || activeStore.id || "");
            await storeRegistryService.applyRemoteResetOnce(
              storeId,
              body.last_reset_at,
              body.last_reset_options || undefined
            );
          }
        }
      }
    } catch {
      // Server unreachable
    }

    if (!isConnected) {
      latency = Date.now() - start;
    }

    if (isConnected) {
      this.lastOnlineTimestamp = Date.now();
      this.lastLatencyMs = latency;
      this.connectionState = latency > 800 ? "slow" : "online";
    } else {
      this.connectionState = "offline";
    }

    const health: NetworkHealth = {
      state: this.connectionState,
      latencyMs: this.lastLatencyMs,
      lastOnlineTimestamp: this.lastOnlineTimestamp,
      timeSinceLastOnlineMs: Date.now() - this.lastOnlineTimestamp,
    };

    this.notifyListeners(health);
    return health;
  }

  subscribe(listener: (health: NetworkHealth) => void): () => void {
    this.listeners.add(listener);
    this.getHealthSnapshot().then((h) => listener(h));
    return () => this.listeners.delete(listener);
  }

  private notifyListeners(health: NetworkHealth) {
    this.listeners.forEach((fn) => {
      try {
        fn(health);
      } catch (err) {
        console.warn("Error in network health listener", err);
      }
    });
  }

  async getHealthSnapshot(): Promise<NetworkHealth> {
    return {
      state: this.connectionState,
      latencyMs: this.lastLatencyMs,
      lastOnlineTimestamp: this.lastOnlineTimestamp,
      timeSinceLastOnlineMs: Date.now() - this.lastOnlineTimestamp,
    };
  }

  /**
   * Primary Online Transaction Execution:
   * Submits to Cloud Backend API first. On success, updates local SQLite cache.
   * On network timeout or connection failure, seamlessly degrades to offline fallback.
   */
  async submitAuthoritativeInvoice(payload: OnlineInvoicePayload): Promise<AuthoritativeInvoiceResponse> {
    const profile = await storeDeviceService.getDeviceProfile();
    const activeStore = storeRegistryService.getActiveStore();
    const resolvedStoreId = String(payload.store_id || activeStore?.id || profile?.store_id || "1");
    const resolvedStoreCode = String(payload.store_code || activeStore?.code || profile?.store_code || "STORE-01");
    const counterCode = payload.counter_code || profile?.counter_code || "C01";
    const idempotencyKey = payload.idempotency_key || payload.external_id || `tx_${Date.now()}_${Math.random().toString(16).slice(2, 8)}`;

    const effectivePayload: OnlineInvoicePayload = {
      ...payload,
      store_id: resolvedStoreId,
      store_code: resolvedStoreCode,
      idempotency_key: idempotencyKey,
      counter_code: counterCode,
    };

    if (activeStore && activeStore.is_active === false) {
      throw new Error("Store is currently disabled by Admin. Invoicing and transactions are prohibited.");
    }

    // If currently online or slow, attempt live server transaction first
    if (this.connectionState !== "offline") {
      try {
        const controller = new AbortController();
        const timeoutId = setTimeout(() => controller.abort(), 6000); // 6s timeout

        const res = await fetch(`${this.getEffectiveBaseUrl()}/api/invoices`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Accept: "application/json",
            "X-Store-Id": resolvedStoreId,
            "Store-Id": resolvedStoreId,
          },
          body: JSON.stringify(effectivePayload),
          signal: controller.signal,
        });
        clearTimeout(timeoutId);

        const data = await res.json();

        if (res.status === 403 && data.error === "STORE_DISABLED") {
          if (activeStore) {
            await storeRegistryService.setStoreActiveStatus(activeStore.id, false);
            await companySettingsService.updateLocalFromRemote({ is_active: false });
          }
          throw new Error(data.message || "Store is disabled by administration. Invoicing prohibited.");
        }

        if (res.ok && data.success) {
          // 1. Live server write succeeded!
          const authoritativeInvoice = data.invoice;

          // 2. Update local SQLite cache from authoritative response
          await this.syncAuthoritativeInvoiceToLocalCache(authoritativeInvoice, data.affected_batches);

          this.lastOnlineTimestamp = Date.now();
          this.connectionState = "online";

          return {
            success: true,
            isOnline: true,
            invoice: authoritativeInvoice,
            affectedBatches: data.affected_batches,
            tempMappedFrom: data.temp_mapped_from,
          };
        } else if (res.status === 422) {
          // Business rule violation (period lock, credit limit, out of stock).
          // Keep the structured payload so the till can point at the exact line.
          const businessRule = parseBusinessRuleError(data);
          return {
            success: false,
            isOnline: true,
            invoice: null,
            error: businessRule?.message || data.error || "Transaction rejected by business rules.",
            businessRule: businessRule ?? undefined,
          };
        }
      } catch (networkErr: any) {
        console.warn("Server live transaction failed or timed out; the bill is not saved.", networkErr);
        this.connectionState = "offline";
      }
    }

    // ONL-001: no answer from the server means no bill. The door the number, the money and the
    // stock come through is the server, so the till keeps the cart on screen and says so rather
    // than issuing a document that would have to be reconciled when the link returns.
    return {
      success: false,
      isOnline: false,
      invoice: null,
      error: OFFLINE_BANNER_TEXT,
    };
  }


  /**
   * Update local SQLite tables from authoritative server response.
   */
  /**
   * Writes the server's account of a bill into the till's read cache: number,
   * totals, lines and the stock rows the server itself wrote. Called after a
   * save succeeds, never before.
   */
  async syncAuthoritativeInvoiceToLocalCache(
    serverInvoice: any,
    affectedBatches?: Array<{ product_id: any; batch_id: any; batch_no: string; remaining_stock: number }>
  ): Promise<void> {
    const localId = serverInvoice.external_id || `inv_${serverInvoice.id}`;
    const activeStore = storeRegistryService.getActiveStore();
    const storeId = String(serverInvoice.store_id || activeStore?.id || "1");

    // One bill, one row: the server id is the key the register, the drawer and the receipt use, so
    // the authoritative record is written there and the till's own idempotency key is kept as a
    // field instead of being stored a second time under a second primary key. A pending copy of
    // this same document is not a reason to skip — the server has just accepted it.
    const identity = await canonicalizeInvoiceIdentity({
      id: serverInvoice.id,
      external_id: serverInvoice.external_id,
      invoice_number: serverInvoice.invoice_number,
      store_id: storeId,
    });
    const canonicalId = identity.canonicalKey || localId;

    const invRow = {
      ...serverInvoice,
      customer_phone: serverInvoice.customer_phone || serverInvoice.customer?.phone || (serverInvoice as any).phone || "",
      store_id: storeId,
      id: canonicalId,
      external_id: identity.external_id || serverInvoice.external_id || null,
      server_id: serverInvoice.id,
      sync_state: "synced",
      updated_at: Date.now(),
    };
    await sqliteStorage.insertRecord("invoices", canonicalId, invRow);
    await clearInvoiceChildren(canonicalId);

    // Upsert line items in local cache
    if (serverInvoice.items && Array.isArray(serverInvoice.items)) {
      for (let i = 0; i < serverInvoice.items.length; i++) {
        const it = serverInvoice.items[i];
        const itemId = `item_${String(it.id || `${canonicalId}_${i}`)}`;
        await sqliteStorage.insertRecord("invoice_items", itemId, {
          ...it,
          id: itemId,
          invoice_id: canonicalId,
          store_id: storeId,
        });

        // Write stock transaction
        const stockTxId = `srv_stk_${canonicalId}_${i}`;
        const upp = Math.max(1, Number(it.units_per_pack) || 1);
        const qtyDeducted =
          (Number(it.qty || 0) * upp) +
          (Number(it.loose_qty) || 0) +
          (Math.max(0, Number(it.free_qty) || 0) * upp) +
          Math.max(0, Number(it.free_loose_qty) || 0);
        await sqliteStorage.insertRecord("stock_transactions", stockTxId, {
          id: stockTxId,
          store_id: storeId,
          product_id: it.product_id,
          batch_id: it.batch_id || it.batch_no || "default",
          event_type: "SALE",
          qty_delta: -qtyDeducted,
          reference_type: "INVOICE",
          reference_id: canonicalId,
          counter_id: serverInvoice.counter_id,
          created_at: Date.now(),
        });

        // Deduct from local batch stock in mock/local SQLite if present
        const bKey = it.batch_id || it.batch_no;
        if (bKey) {
          const locBatch = await sqliteStorage.findById<any>("product_batches", String(bKey));
          if (locBatch) {
            await sqliteStorage.insertRecord("product_batches", String(bKey), {
              ...locBatch,
              stock_qty: (Number(locBatch.stock_qty) || 0) - qtyDeducted,
              updated_at: Date.now(),
            });
          }
        }
      }
    }

    // The server's charge rows are the ones that priced the accepted bill, so the till keeps them.
    if (serverInvoice.charges && Array.isArray(serverInvoice.charges)) {
      await cacheServerInvoiceCharges(serverInvoice.charges, canonicalId, storeId);
    }

    // Upsert payments in local cache
    if (serverInvoice.payments && Array.isArray(serverInvoice.payments)) {
      for (const p of serverInvoice.payments) {
        const payId = String(p.id || `srv_pay_${canonicalId}_${Math.random().toString(16).slice(2, 6)}`);
        await sqliteStorage.insertRecord("invoice_payments", payId, {
          id: payId,
          store_id: storeId,
          invoice_id: canonicalId,
          counter_id: serverInvoice.counter_id,
          counter_code: serverInvoice.counter_code,
          payment_mode: p.payment_mode || p.mode || "Cash",
          amount: Number(p.amount) || 0,
          tendered_amount: Number(p.tendered_amount ?? p.amount ?? 0) || 0,
          change_amount: Number(p.change_amount) || 0,
          reference_no: p.reference_no || null,
          status: p.status || "received",
          extra_fields: typeof p.extra_fields === "object" ? JSON.stringify(p.extra_fields) : p.extra_fields,
          notes: p.notes || null,
          received_by: p.received_by || "Server",
          created_at: p.created_at ? new Date(p.created_at).getTime() : Date.now(),
          updated_at: p.updated_at ? new Date(p.updated_at).getTime() : Date.now(),
        });
      }
    }

    // Update affected batch stock in local cache
    if (affectedBatches && Array.isArray(affectedBatches)) {
      for (const b of affectedBatches) {
        const batchKey = String(b.batch_id);
        const localBatch = await sqliteStorage.findById<any>("product_batches", batchKey);
        if (localBatch) {
          await sqliteStorage.insertRecord("product_batches", batchKey, {
            ...localBatch,
            stock_qty: b.remaining_stock,
            updated_at: Date.now(),
          });
        }
      }
    }
  }

}

export const onlineTransactionService = new OnlineTransactionService();
