import { randomUUID } from "node:crypto";
import { z } from "zod";
import type { ToolDefinition } from "../types.js";
import { buildToolResponse } from "../../utils/formatters.js";

/**
 * IST-024: inter-store trading writes. Same endpoints, bodies and refusals as the API —
 * every business rule (mapping, totals, mismatch reason, one purchase per document) stays on
 * the server. Writes that the server guards with an idempotency key carry one; pass the same
 * idempotency_key when retrying so a retry can never file twice.
 */

const storeIdField = z.number().int().positive().optional().describe("Store ID for X-Store-Id. Omit to use the configured store.");
const keyField = z.string().optional().describe("Idempotency key; reuse the same one when retrying this command");

const keyHeaders = (key?: string) => ({ headers: { "X-Idempotency-Key": key ?? `mcp_ist_${randomUUID()}` } });

const linkSettings = {
  enabled: z.boolean().optional(),
  auto_accept: z.boolean().optional(),
  buyer_rate_rule: z.enum(["seller_rate", "buyer_mrp"]).optional(),
  mismatch_tolerance_paise: z.number().int().min(0).optional(),
  notify_on_send: z.boolean().optional(),
  notify_on_post: z.boolean().optional(),
  notify_on_return: z.boolean().optional(),
};

export const manageTradingLinkTool: ToolDefinition = {
  name: "lamsuite_ist_manage_link",
  description:
    "Link two stores for trading, change a pair's settings, or unlink it (refused while documents are pending). " +
    "action=create needs seller_store_id and buyer_store_id; update and unlink need link_id.",
  inputSchema: z.object({
    action: z.enum(["create", "update", "unlink"]),
    link_id: z.number().int().positive().optional(),
    seller_store_id: z.number().int().positive().optional(),
    buyer_store_id: z.number().int().positive().optional(),
    ...linkSettings,
    store_id: storeIdField,
  }),
  annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false },
  requiredPermission: "trading:write",
  isWriteTool: true,
  handler: async (args, { client }) => {
    const { action, link_id, store_id, ...rest } = args;
    const settings = Object.fromEntries(Object.entries(rest).filter(([, v]) => v !== undefined));
    if (action === "create") {
      if (!args.seller_store_id || !args.buyer_store_id) throw new Error("Provide seller_store_id and buyer_store_id.");
      return buildToolResponse("Trading link created", await client.post("/admin/trading/links", settings, { storeId: store_id }));
    }
    if (!link_id) throw new Error("Provide link_id.");
    if (action === "update") {
      const { seller_store_id, buyer_store_id, ...only } = settings as Record<string, unknown>;
      void seller_store_id;
      void buyer_store_id;
      return buildToolResponse("Trading link updated", await client.put(`/admin/trading/links/${link_id}`, only, { storeId: store_id }));
    }
    const res = await client.request(`/admin/trading/links/${link_id}`, { method: "DELETE", storeId: store_id });
    return buildToolResponse("Trading link removed", res);
  },
};

export const manageTradingMappingsTool: ToolDefinition = {
  name: "lamsuite_ist_manage_mappings",
  description:
    "Maintain the product mappings of a trading link. add: one seller→buyer pair. import: up to 1000 rows " +
    "(each side by *_product_id, *_barcode or *_name) — use dry_run=true first to see what would match. remove: delete one mapping.",
  inputSchema: z.object({
    action: z.enum(["add", "import", "remove"]),
    link_id: z.number().int().positive().optional(),
    mapping_id: z.number().int().positive().optional(),
    source_product_id: z.number().int().positive().optional(),
    dest_product_id: z.number().int().positive().optional(),
    dry_run: z.boolean().optional(),
    rows: z
      .array(
        z.object({
          source_product_id: z.number().int().optional(),
          source_barcode: z.string().optional(),
          source_name: z.string().optional(),
          dest_product_id: z.number().int().optional(),
          dest_barcode: z.string().optional(),
          dest_name: z.string().optional(),
        })
      )
      .max(1000)
      .optional(),
    store_id: storeIdField,
  }),
  annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true },
  requiredPermission: "trading:write",
  isWriteTool: true,
  handler: async (args, { client }) => {
    const opt = { storeId: args.store_id };
    if (args.action === "remove") {
      if (!args.mapping_id) throw new Error("Provide mapping_id.");
      return buildToolResponse("Mapping removed", await client.request(`/admin/trading/mappings/${args.mapping_id}`, { method: "DELETE", ...opt }));
    }
    if (!args.link_id) throw new Error("Provide link_id.");
    if (args.action === "add") {
      if (!args.source_product_id || !args.dest_product_id) throw new Error("Provide source_product_id and dest_product_id.");
      return buildToolResponse(
        "Mapping saved",
        await client.post("/admin/trading/mappings", { link_id: args.link_id, source_product_id: args.source_product_id, dest_product_id: args.dest_product_id }, opt)
      );
    }
    if (!args.rows || args.rows.length === 0) throw new Error("Provide rows to import.");
    const res = await client.post(
      "/admin/trading/mappings/import",
      { link_id: args.link_id, dry_run: args.dry_run ?? false, rows: args.rows },
      opt
    );
    return buildToolResponse(args.dry_run ? "Import preview (nothing saved)" : "Mappings imported", res);
  },
};

export const sendInvoiceToStoreTool: ToolDefinition = {
  name: "lamsuite_ist_send_invoice",
  description:
    "Seller side: send a posted sales invoice to the linked buying store (once only — a second send is refused). " +
    "to_store_id is needed only when the customer maps to more than one linked store.",
  inputSchema: z.object({
    invoice_id: z.number().int().positive(),
    to_store_id: z.number().int().positive().optional(),
    idempotency_key: keyField,
    store_id: storeIdField,
  }),
  annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true },
  requiredPermission: "trading:write",
  isWriteTool: true,
  handler: async (args, { client }) => {
    const res = await client.post(
      `/invoices/${args.invoice_id}/send-to-store`,
      args.to_store_id ? { to_store_id: args.to_store_id } : {},
      { storeId: args.store_id, ...keyHeaders(args.idempotency_key) }
    );
    return buildToolResponse(`Invoice ${args.invoice_id} sent to the buying store`, res);
  },
};

export const mapTradingLinesTool: ToolDefinition = {
  name: "lamsuite_ist_map_lines",
  description: "Buyer side: map seller lines of an inter-store document to the buying store's own products. Mappings are remembered for next time.",
  inputSchema: z.object({
    document_id: z.number().int().positive(),
    lines: z
      .array(
        z.object({
          line_id: z.number().int().positive(),
          buyer_product_id: z.number().int().positive(),
          conversion_note: z.string().max(300).optional(),
        })
      )
      .min(1),
    idempotency_key: keyField,
    store_id: storeIdField,
  }),
  annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true },
  requiredPermission: "trading:write",
  isWriteTool: true,
  handler: async (args, { client }) => {
    const res = await client.post(
      `/inter-store/documents/${args.document_id}/map`,
      { lines: args.lines },
      { storeId: args.store_id, ...keyHeaders(args.idempotency_key) }
    );
    return buildToolResponse("Lines mapped", res);
  },
};

export const decideTradingDocumentTool: ToolDefinition = {
  name: "lamsuite_ist_decide",
  description: "Buyer side: accept all, accept some lines (partial, with accepted_qty per line) or reject an inter-store document.",
  inputSchema: z.object({
    document_id: z.number().int().positive(),
    decision: z.enum(["accept_all", "partial", "reject"]),
    reason: z.string().max(500).optional().describe("Needed for reject"),
    lines: z
      .array(z.object({ line_id: z.number().int().positive(), accepted_qty: z.number().min(0), reject_reason: z.string().max(500).optional() }))
      .optional()
      .describe("Required for partial"),
    idempotency_key: keyField,
    store_id: storeIdField,
  }),
  annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true },
  requiredPermission: "trading:write",
  isWriteTool: true,
  handler: async (args, { client }) => {
    const { document_id, store_id, idempotency_key, ...body } = args;
    const res = await client.post(`/inter-store/documents/${document_id}/decide`, body, { storeId: store_id, ...keyHeaders(idempotency_key) });
    return buildToolResponse(`Document ${document_id}: ${args.decision}`, res);
  },
};

export const storeDocumentActionTool: ToolDefinition = {
  name: "lamsuite_ist_store_document_action",
  description:
    "One store's own actions on an inter-store document: resend the notice, cancel it (seller, before it is posted), " +
    "or post_return — link a return the store has already booked through its normal return route to the open return request (return_id).",
  inputSchema: z.object({
    document_id: z.number().int().positive(),
    action: z.enum(["resend", "cancel", "post_return"]),
    reason: z.string().max(500).optional().describe("For cancel"),
    return_id: z.number().int().positive().optional().describe("For post_return"),
    idempotency_key: keyField,
    store_id: storeIdField,
  }),
  annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true },
  requiredPermission: "trading:write",
  isWriteTool: true,
  handler: async (args, { client }) => {
    const path = `/inter-store/documents/${args.document_id}/${args.action === "post_return" ? "post-return" : args.action}`;
    const body =
      args.action === "cancel" ? { reason: args.reason } : args.action === "post_return" ? { return_id: args.return_id } : {};
    if (args.action === "post_return" && !args.return_id) throw new Error("Provide return_id.");
    const res = await client.post(path, body, { storeId: args.store_id, ...keyHeaders(args.idempotency_key) });
    return buildToolResponse(`Document ${args.document_id}: ${args.action}`, res);
  },
};

export const adminDocumentActionTool: ToolDefinition = {
  name: "lamsuite_ist_admin_document_action",
  description:
    "Owner actions on any inter-store document: resend, cancel (reason required), reassign to another linked buyer (to_store_id), " +
    "or post the buying store's purchase for an accepted document (mismatch_reason when the total differs; pharmacist_id/pharmacist_pin for scheduled drugs).",
  inputSchema: z.object({
    document_id: z.number().int().positive(),
    action: z.enum(["resend", "cancel", "reassign", "post"]),
    reason: z.string().max(500).optional(),
    to_store_id: z.number().int().positive().optional(),
    mismatch_reason: z.string().max(500).optional(),
    pharmacist_id: z.union([z.string(), z.number()]).optional(),
    pharmacist_pin: z.string().max(20).optional(),
    idempotency_key: keyField,
    store_id: storeIdField,
  }),
  annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true },
  requiredPermission: "trading:write",
  isWriteTool: true,
  handler: async (args, { client }) => {
    const path = `/admin/trading/documents/${args.document_id}/${args.action}`;
    let body: Record<string, unknown> = {};
    if (args.action === "cancel") {
      if (!args.reason) throw new Error("Provide reason.");
      body = { reason: args.reason };
    } else if (args.action === "reassign") {
      if (!args.to_store_id) throw new Error("Provide to_store_id.");
      body = { to_store_id: args.to_store_id };
    } else if (args.action === "post") {
      body = {
        mismatch_reason: args.mismatch_reason,
        pharmacist_id: args.pharmacist_id,
        pharmacist_pin: args.pharmacist_pin,
        idempotency_key: args.idempotency_key ?? `mcp_ist_${randomUUID()}`,
      };
    }
    const res = await client.post(path, body, { storeId: args.store_id, ...keyHeaders(args.idempotency_key) });
    return buildToolResponse(`Document ${args.document_id}: ${args.action}`, res);
  },
};
