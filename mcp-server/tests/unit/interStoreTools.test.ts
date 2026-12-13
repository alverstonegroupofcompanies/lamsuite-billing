import { describe, it, expect } from "vitest";
import { LamSuiteApiClient } from "../../src/client/apiClient.js";
import { loadConfig } from "../../src/config.js";
import { ALL_READ_TOOLS, ALL_WRITE_TOOLS } from "../../src/tools/registry.js";
import { assertPermission } from "../../src/security/roles.js";
import {
  listTradingLinksTool,
  listTradingDocumentsTool,
  listTradingMappingsTool,
  tradingReconciliationTool,
} from "../../src/tools/read/interStore.js";
import {
  manageTradingLinkTool,
  manageTradingMappingsTool,
  sendInvoiceToStoreTool,
  mapTradingLinesTool,
  decideTradingDocumentTool,
  storeDocumentActionTool,
  adminDocumentActionTool,
} from "../../src/tools/write/interStore.js";

/** IST-024 — every inter-store action is an MCP tool hitting the same endpoint the API serves. */

const config = (role: any = "admin") => loadConfig({ apiUrl: "http://127.0.0.1:9/api", readOnly: false, role, apiToken: "t" });

function recorder() {
  const client = new LamSuiteApiClient(config());
  const calls: Array<{ path: string; method: string; body?: any; key?: string; storeId?: number }> = [];
  (client as any).request = async (path: string, o: any = {}) => {
    calls.push({
      path,
      method: (o.method || "GET").toUpperCase(),
      body: o.body ? JSON.parse(o.body) : undefined,
      key: o.headers?.["X-Idempotency-Key"],
      storeId: o.storeId,
    });
    return { success: true };
  };
  return { client, calls, ctx: { client, config: config() } };
}

describe("inter-store MCP tools", () => {
  it("registers every tool and none duplicates a name", () => {
    const names = [...ALL_READ_TOOLS, ...ALL_WRITE_TOOLS].map((t) => t.name);
    expect(new Set(names).size).toBe(names.length);
    for (const n of ["links", "documents", "mappings", "reconciliation"]) {
      expect(names).toContain(`lamsuite_ist_${n === "reconciliation" ? n : "list_" + n}`);
    }
  });

  it("reads hit the admin and store doors with the filters the API takes", async () => {
    const { calls, ctx } = recorder();
    await listTradingLinksTool.handler({ scope: "admin" }, ctx);
    await listTradingLinksTool.handler({ scope: "store" }, ctx);
    await listTradingDocumentsTool.handler({ scope: "admin", status: "sent,received", link_id: 3, search: "INV-1" }, ctx);
    await listTradingDocumentsTool.handler({ scope: "admin", document_id: 9 }, ctx);
    await listTradingDocumentsTool.handler({ scope: "store", document_id: 9, include_purchase_payload: true }, ctx);
    await listTradingMappingsTool.handler({ link_id: 3 }, ctx);
    await listTradingMappingsTool.handler({ link_id: 3, unmapped: true }, ctx);
    await tradingReconciliationTool.handler({}, ctx);
    await tradingReconciliationTool.handler({ report: true, from: "2026-12-01", to: "2026-12-31" }, ctx);

    expect(calls.map((c) => c.path)).toEqual([
      "/admin/trading/links",
      "/inter-store/links",
      "/admin/trading/documents?link_id=3&status=sent%2Creceived&search=INV-1",
      "/admin/trading/documents/9",
      "/inter-store/documents/9/purchase-payload",
      "/admin/trading/mappings?link_id=3",
      "/admin/trading/mappings/unmapped?link_id=3",
      "/admin/trading/reconciliation",
      "/admin/reports/inter-store?from=2026-12-01&to=2026-12-31",
    ]);
    expect(calls.every((c) => c.method === "GET")).toBe(true);
  });

  it("writes hit the same endpoints and carry an idempotency key where the API needs one", async () => {
    const { calls, ctx } = recorder();
    await manageTradingLinkTool.handler({ action: "create", seller_store_id: 1, buyer_store_id: 2, auto_accept: false }, ctx);
    await manageTradingLinkTool.handler({ action: "update", link_id: 5, mismatch_tolerance_paise: 100 }, ctx);
    await manageTradingLinkTool.handler({ action: "unlink", link_id: 5 }, ctx);
    await manageTradingMappingsTool.handler({ action: "import", link_id: 5, dry_run: true, rows: [{ source_barcode: "1", dest_barcode: "2" }] }, ctx);
    await manageTradingMappingsTool.handler({ action: "remove", mapping_id: 8 }, ctx);
    await sendInvoiceToStoreTool.handler({ invoice_id: 4, idempotency_key: "k-send" }, ctx);
    await mapTradingLinesTool.handler({ document_id: 9, lines: [{ line_id: 1, buyer_product_id: 2 }] }, ctx);
    await decideTradingDocumentTool.handler({ document_id: 9, decision: "accept_all" }, ctx);
    await storeDocumentActionTool.handler({ document_id: 9, action: "post_return", return_id: 77 }, ctx);
    await adminDocumentActionTool.handler({ document_id: 9, action: "post", mismatch_reason: "rounding" }, ctx);

    expect(calls.map((c) => `${c.method} ${c.path}`)).toEqual([
      "POST /admin/trading/links",
      "PUT /admin/trading/links/5",
      "DELETE /admin/trading/links/5",
      "POST /admin/trading/mappings/import",
      "DELETE /admin/trading/mappings/8",
      "POST /invoices/4/send-to-store",
      "POST /inter-store/documents/9/map",
      "POST /inter-store/documents/9/decide",
      "POST /inter-store/documents/9/post-return",
      "POST /admin/trading/documents/9/post",
    ]);
    expect(calls[0].body).toEqual({ seller_store_id: 1, buyer_store_id: 2, auto_accept: false });
    expect(calls[1].body).toEqual({ mismatch_tolerance_paise: 100 });
    expect(calls[3].body.dry_run).toBe(true);
    expect(calls[5].key).toBe("k-send");
    for (const i of [6, 7, 8, 9]) expect(calls[i].key).toMatch(/^mcp_ist_/);
    expect(calls[9].body.idempotency_key).toBeTruthy();
  });

  it("refuses missing arguments before calling the server", async () => {
    const { calls, ctx } = recorder();
    await expect(adminDocumentActionTool.handler({ document_id: 1, action: "cancel" }, ctx)).rejects.toThrow(/reason/);
    await expect(adminDocumentActionTool.handler({ document_id: 1, action: "reassign" }, ctx)).rejects.toThrow(/to_store_id/);
    await expect(storeDocumentActionTool.handler({ document_id: 1, action: "post_return" }, ctx)).rejects.toThrow(/return_id/);
    expect(calls).toEqual([]);
  });

  it("permissions: admin writes, manager and auditor only read, cashier nothing", () => {
    expect(() => assertPermission("admin", "trading:write")).not.toThrow();
    expect(() => assertPermission("manager", "trading:read")).not.toThrow();
    expect(() => assertPermission("manager", "trading:write")).toThrow();
    expect(() => assertPermission("auditor", "trading:read")).not.toThrow();
    expect(() => assertPermission("cashier", "trading:read")).toThrow();
  });
});
