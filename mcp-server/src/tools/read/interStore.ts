import { z } from "zod";
import type { ToolDefinition } from "../types.js";
import { buildToolResponse } from "../../utils/formatters.js";

/**
 * IST-024: inter-store trading reads. The `scope` picks the door: "admin" is the owner's
 * cross-store view (/admin/trading/*), "store" is what one counter sees (/inter-store/*).
 * Same payloads as the API; nothing is computed here.
 */

const storeIdField = z
  .number()
  .int()
  .positive()
  .optional()
  .describe("Store ID for the X-Store-Id header. Omit to use the configured store.");

const qs = (params: Record<string, string | number | boolean | undefined>) => {
  const search = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) {
    if (v !== undefined && v !== "") search.append(k, String(v));
  }
  const text = search.toString();
  return text ? `?${text}` : "";
};

export const listTradingLinksTool: ToolDefinition = {
  name: "lamsuite_ist_list_links",
  description:
    "List inter-store trading links (seller → buyer store pairs with their settings). " +
    "scope=admin (default) is the owner's list with pending counts; scope=store is the pairs this store can send to or receive from. " +
    "Pass link_id with scope=admin for one link and its pending-document count.",
  inputSchema: z.object({
    scope: z.enum(["admin", "store"]).default("admin"),
    link_id: z.number().int().positive().optional(),
    store_id: storeIdField,
  }),
  annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true },
  requiredPermission: "trading:read",
  isWriteTool: false,
  handler: async (args, { client }) => {
    const path =
      args.scope === "store"
        ? "/inter-store/links"
        : args.link_id
          ? `/admin/trading/links/${args.link_id}`
          : "/admin/trading/links";
    const res = await client.get(path, { storeId: args.store_id });
    return buildToolResponse("Retrieved trading links", res);
  },
};

export const listTradingDocumentsTool: ToolDefinition = {
  name: "lamsuite_ist_list_documents",
  description:
    "List or read inter-store documents (a sales invoice sent to another store, or a return request). " +
    "Without document_id: filtered list. With document_id: the document (scope=admin also returns its audit trail); " +
    "include_purchase_payload=true returns the prefilled purchase the buying store would post (scope=store).",
  inputSchema: z.object({
    scope: z.enum(["admin", "store"]).default("admin"),
    document_id: z.number().int().positive().optional(),
    include_purchase_payload: z.boolean().optional(),
    link_id: z.number().int().positive().optional(),
    kind: z.enum(["invoice", "return_request"]).optional(),
    status: z.string().optional().describe("Comma-separated statuses, e.g. sent,received,in_review"),
    from: z.string().optional().describe("Sent on/after (YYYY-MM-DD)"),
    to: z.string().optional().describe("Sent on/before (YYYY-MM-DD)"),
    search: z.string().optional().describe("Seller invoice number or buyer purchase number"),
    direction: z.enum(["incoming", "outgoing"]).optional().describe("scope=store only"),
    store_id: storeIdField,
  }),
  annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true },
  requiredPermission: "trading:read",
  isWriteTool: false,
  handler: async (args, { client }) => {
    const base = args.scope === "store" ? "/inter-store/documents" : "/admin/trading/documents";
    if (args.document_id) {
      const id = encodeURIComponent(String(args.document_id));
      const path =
        args.include_purchase_payload && args.scope === "store"
          ? `${base}/${id}/purchase-payload`
          : `${base}/${id}`;
      return buildToolResponse(`Retrieved inter-store document ${args.document_id}`, await client.get(path, { storeId: args.store_id }));
    }
    const path =
      base +
      qs({
        link_id: args.link_id,
        kind: args.kind,
        status: args.status,
        from: args.from,
        to: args.to,
        search: args.search,
        direction: args.scope === "store" ? args.direction : undefined,
      });
    return buildToolResponse("Retrieved inter-store documents", await client.get(path, { storeId: args.store_id }));
  },
};

export const listTradingMappingsTool: ToolDefinition = {
  name: "lamsuite_ist_list_mappings",
  description:
    "List the saved seller-product → buyer-product mappings of a trading link, or (unmapped=true) the seller products " +
    "on recent documents that still have no mapping.",
  inputSchema: z.object({
    link_id: z.number().int().positive(),
    unmapped: z.boolean().optional(),
    store_id: storeIdField,
  }),
  annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true },
  requiredPermission: "trading:read",
  isWriteTool: false,
  handler: async (args, { client }) => {
    const path = (args.unmapped ? "/admin/trading/mappings/unmapped" : "/admin/trading/mappings") + qs({ link_id: args.link_id });
    return buildToolResponse(
      args.unmapped ? "Retrieved unmapped products" : "Retrieved product mappings",
      await client.get(path, { storeId: args.store_id })
    );
  },
};

export const tradingReconciliationTool: ToolDefinition = {
  name: "lamsuite_ist_reconciliation",
  description:
    "Inter-store reconciliation. report=false (default): per pair, totals sent by the seller vs posted by the buyer, pending count and the difference in paise. " +
    "report=true: the 'Inter-store sales and purchases' report for a period (requires from and to) with GST split and per-pair counts.",
  inputSchema: z.object({
    report: z.boolean().optional(),
    from: z.string().optional().describe("Period start YYYY-MM-DD (report=true)"),
    to: z.string().optional().describe("Period end YYYY-MM-DD (report=true)"),
    link_id: z.number().int().positive().optional(),
    store_id: storeIdField,
  }),
  annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true },
  requiredPermission: "trading:read",
  isWriteTool: false,
  handler: async (args, { client }) => {
    if (args.report) {
      if (!args.from || !args.to) throw new Error("Provide from and to for the report.");
      const res = await client.get("/admin/reports/inter-store" + qs({ from: args.from, to: args.to, link_id: args.link_id }), {
        storeId: args.store_id,
      });
      return buildToolResponse("Retrieved the inter-store sales and purchases report", res);
    }
    return buildToolResponse("Retrieved inter-store reconciliation", await client.get("/admin/trading/reconciliation", { storeId: args.store_id }));
  },
};
