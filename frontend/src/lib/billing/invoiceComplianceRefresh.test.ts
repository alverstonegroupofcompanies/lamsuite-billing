import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { billRow, billServer, type BillServer, type BillServerOptions } from "../../test/billServer";
import { invoiceManagementService } from "./invoiceManagementService";
import { storeDeviceService } from "../auth/storeDeviceService";

/**
 * T3.3 (ONL-002): the IRN / e-way bill registry entry a bill carries is the store's record. The
 * drawer asks for it on demand and shows what comes back — it keeps no copy, because a cached
 * registry number is a QR code the till would print after the store had cancelled it.
 */

const registered = {
  irn: "A1B2C3D4E5F60718293A4B5C6D7E8F90A1B2C3D4E5F60718293A4B5C6D7E8F90",
  irn_ack_no: "112233445566",
  irn_ack_date: "2026-11-17T02:21:37.000000Z",
  irn_status: "generated",
  irn_status_effective: "generated",
  irn_applicable: true,
  ewb_number: "123456789012",
  ewb_status: "active",
  ewb_valid_until: "2026-11-18T02:22:35.000000Z",
  ewb_applicable: true,
};

describe("Invoice compliance refresh", () => {
  let server: BillServer;

  beforeEach(() => {
    vi.spyOn(storeDeviceService, "getDeviceAuthHeaders").mockResolvedValue({});
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  function storeHoldingBill(bill: Record<string, unknown>, options: BillServerOptions = {}): BillServer {
    server = billServer({
      ...options,
      bills: [billRow({ id: 42, invoice_number: "INV-2026-1001", invoice_date: "2026-11-17", ...bill })],
    });
    server.install();
    return server;
  }

  it("reads the store's registry entry for the bill the drawer names", async () => {
    const held = storeHoldingBill(registered);

    const compliance = await invoiceManagementService.refreshCompliance("INV-2026-1001");

    expect(compliance?.irn).toBe(registered.irn);
    expect(compliance?.ewb_number).toBe("123456789012");
    expect(compliance?.ewb_valid_until).toBe("2026-11-18T02:22:35.000000Z");
    expect(held.sent("GET").map((c) => c.path)).toEqual(["/api/invoices/INV-2026-1001"]);
  });

  it("asks the store again on every read, because a reference the till cached can be withdrawn", async () => {
    const held = storeHoldingBill(registered);

    const first = await invoiceManagementService.refreshCompliance("42");
    // The panel cancels the IRN while the drawer is open.
    held.find("42").irn_status = "cancelled";
    held.find("42").irn_cancelled_at = "2026-11-19T04:00:00.000000Z";
    const second = await invoiceManagementService.refreshCompliance("42");

    expect(first?.irn_status).toBe("generated");
    expect(second?.irn_status).toBe("cancelled");
    expect(second?.irn_cancelled_at).toBe("2026-11-19T04:00:00.000000Z");
    expect(held.sent("GET")).toHaveLength(2);
  });

  it("says there is nothing to show when the bill carries no registry entry", async () => {
    storeHoldingBill({});

    expect(await invoiceManagementService.refreshCompliance("42")).toBeNull();
  });

  it("says nothing rather than failing the drawer when the store cannot answer", async () => {
    const held = storeHoldingBill(registered, {
      refuse: [{ method: "GET", path: "/api/invoices/42", status: 502, body: { message: "Gateway down" } }],
    });

    expect(await invoiceManagementService.refreshCompliance("42")).toBeNull();
    expect(held.sent("GET")).toHaveLength(1);
  });
});
