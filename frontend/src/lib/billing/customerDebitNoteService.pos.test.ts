import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getMockDatabase, sqliteStorage } from "../db/sqliteStorage";
import { partiesStore } from "../masters/partiesStore";
import { companySettingsService } from "../settings/companySettingsService";
import { documentPlaceOfSupply } from "../gst/stateCodes";
import { memoryCache } from "../data/memoryCache";
import { withMasters } from "../../test/mastersFixture";
import { customerDebitNoteService } from "./customerDebitNoteService";

/**
 * TAX-03 on the remaining sales paths: a document that does not name its place of
 * supply takes the buyer's GSTIN state, else the store's own state — never Kerala
 * because the code was written in Kerala.
 *
 * ONL-001 takes it one step further: the till's guess only travels as a suggestion. The
 * state on the register's row is the one the server derived from its own masters.
 */

describe("documentPlaceOfSupply", () => {
  it("keeps a place of supply the document already states", () => {
    expect(documentPlaceOfSupply("27", "29AAAAA0000A1Z5", "29")).toBe("27-Maharashtra");
  });

  it("falls back to the buyer's GSTIN state", () => {
    expect(documentPlaceOfSupply(undefined, "33AAAAA0000A1Z5", "29")).toBe("33-Tamil Nadu");
  });

  it("falls back to the store's state for an unregistered buyer", () => {
    expect(documentPlaceOfSupply("", "", "29")).toBe("29-Karnataka");
  });
});

describe("Customer debit notes at a Karnataka store (TAX-03 / ONL-001)", () => {
  /** The server's answer, with the state it derived for itself. */
  const stubRegister = (placeOfSupply: string) => {
    const calls: Array<{ body: any }> = [];
    vi.stubGlobal(
      "fetch",
      withMasters(
        vi.fn(async (url: any, init: any) => {
          const body = init?.body ? JSON.parse(init.body) : null;
          calls.push({ body });
          return {
            ok: true,
            status: 201,
            json: async () => ({
              success: true,
              debit_note: {
                id: "701",
                debit_note_number: body?.debit_note_number,
                debit_note_date: body?.debit_note_date,
                received_date: "2026-11-20",
                customer_id: "41",
                customer_name: body?.customer_name,
                customer_gstin: "33AAACQ1234F1Z1",
                place_of_supply: placeOfSupply,
                customer_dn_amount: 472,
                our_calculated_amount: 472,
                variance: 0,
                credit_note_option: "B",
                status: "received",
                lines: body?.lines ?? [],
                credit_notes_issued: [],
                audit_log: [
                  { timestamp: 1, action: "DEBIT_NOTE_RECEIVED", user: "Counter", details: "registered" },
                ],
                created_at: Date.now(),
                updated_at: Date.now(),
              },
            }),
          };
        }),
      ),
    );
    return calls;
  };

  beforeEach(async () => {
    getMockDatabase().reset();
    memoryCache.clear();
    await sqliteStorage.initDatabase();
    await companySettingsService.saveLocalSettings({ state_code: "29" } as any);
    await sqliteStorage.insertRecord("products", "prod_ka", {
      id: "prod_ka",
      name: "QA Ruby Lipstick",
      mrp: 472,
      sel_rate: 400,
      gst_percent: 18,
      units_per_pack: 1,
      is_active: true,
    });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  const register = async (customerId: string, customerName: string) => {
    await customerDebitNoteService.createDebitNote({
      debit_note_number: "DN-KA-001",
      debit_note_date: "2026-11-20",
      customer_id: customerId,
      customer_name: customerName,
      customer_dn_amount: 472,
      lines: [{ product_id: "prod_ka", product_name: "QA Ruby Lipstick", customer_qty: 1, customer_unit_price: 400, customer_gst_percent: 18 }],
    });
  };

  it("sends the store's state as its suggestion for an unregistered buyer", async () => {
    await sqliteStorage.insertRecord("customers", "cust_walkin_ka", {
      id: "cust_walkin_ka",
      name: "QA Beauty Client",
      phone: "9876500000",
      outstanding_balance: 0,
      credit_limit: 0,
      is_active: true,
    } as any);

    const calls = stubRegister("29-Karnataka");
    await register("cust_walkin_ka", "QA Beauty Client");

    expect(calls[0].body.place_of_supply).toBe("29-Karnataka");
  });

  it("keeps the state the server derived, not the one the till suggested", async () => {
    await sqliteStorage.insertRecord("customers", "cust_tn", {
      id: "cust_tn",
      name: "QA Chennai Retail",
      // The directory row the door answers with is stale: it files her as a Kerala buyer.
      gstin: "32AAACQ1234F1Z1",
      phone: "9876500001",
      outstanding_balance: 0,
      credit_limit: 0,
      is_active: true,
    } as any);

    const calls = stubRegister("33-Tamil Nadu");
    await register("cust_tn", "QA Chennai Retail");
    expect(calls[0].body.place_of_supply).toBe("32-Kerala");

    const dn = (await sqliteStorage.findAll<any>("customer_debit_notes"))[0];
    expect(dn?.place_of_supply).toBe("33-Tamil Nadu");
    expect(dn?.id).toBe("701");
    expect(await sqliteStorage.findAll("sync_queue")).toHaveLength(0);
  });
});
