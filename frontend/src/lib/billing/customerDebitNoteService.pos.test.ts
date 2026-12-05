import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { billServer, type BillServer } from "../../test/billServer";
import { mastersServer } from "../../test/mastersServer";
import { companySettingsService } from "../settings/companySettingsService";
import { documentPlaceOfSupply } from "../gst/stateCodes";
import { memoryCache } from "../data/memoryCache";
import { customerDebitNoteService } from "./customerDebitNoteService";

/**
 * TAX-03 on the debit note door: a document that does not name its place of supply takes the buyer's
 * GSTIN state, else the store's own state — never Kerala because the code was written in Kerala.
 *
 * ONL-001 takes it one step further. The till's guess only travels as a suggestion: `store()` derives
 * the state from the party as the *server* holds it, so a till whose directory copy is stale files
 * the buyer's real state anyway. These tests run a Karnataka store against the store's own doors.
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

describe("a Karnataka store's debit note register (TAX-03 / ONL-001)", () => {
  const line = () => ({
    product_id: "prod_ka",
    product_name: "QA Ruby Lipstick",
    customer_qty: 1,
    customer_unit_price: 400,
    customer_gst_percent: 18,
  });

  /**
   * @param directory the party as this till's masters page holds it (what the suggestion is drawn from)
   * @param book      the party as the store's own row holds it (what the register files)
   */
  const openStore = (
    directory: Record<string, unknown>[],
    book?: (customerId: string) => Record<string, unknown> | null,
  ): BillServer => {
    const masters = mastersServer({ parties: directory });
    const known = (customerId: string) =>
      directory.find((p) => String(p.id) === customerId || String(p.external_id ?? "") === customerId) ?? null;
    const server = billServer({
      storeState: "29",
      party: book ?? known,
      otherwise: masters.fetch as unknown as typeof fetch,
    });
    server.install();
    return server;
  };

  const register = (customerId: string, extra: Record<string, unknown> = {}) =>
    customerDebitNoteService.createDebitNote({
      debit_note_number: "DN-KA-001",
      debit_note_date: "2026-11-20",
      customer_id: customerId,
      customer_name: "QA Beauty Client",
      customer_dn_amount: 472,
      lines: [line()],
      ...extra,
    } as any);

  beforeEach(async () => {
    memoryCache.clear();
    // The device's own state: what the till may suggest, and what the store falls back to.
    await companySettingsService.saveLocalSettings({ state_code: "29" } as any);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("suggests the store's own state for an unregistered buyer and files that", async () => {
    const server = openStore([
      { id: 41, external_id: "cust_walkin_ka", type: "customer", name: "QA Beauty Client", phone: "9876500000" },
    ]);

    const sent = await register("41");

    // A buyer with no GSTIN has no state of her own, so the store's row decides.
    expect(server.sent("POST", "/api/customer-debit-notes")[0].body.place_of_supply).toBe("29-Karnataka");
    expect(server.debitNotes[0].place_of_supply).toBe("29-Karnataka");
    expect(sent.debitNoteId).toBe(String(server.debitNotes[0].id));
  });

  it("files the buyer's state over a stale directory copy", async () => {
    const server = openStore(
      // The page this till bills from still files her as a Kerala buyer.
      [{ id: 41, external_id: "cust_tn", type: "customer", name: "QA Chennai Retail", gstin: "32AAACQ1234F1Z1", phone: "9876500001" }],
      // The store's own row was corrected after the last pull.
      () => ({ id: 41, name: "QA Chennai Retail", gstin: "33AAACQ1234F1Z1", phone: "9876500001" }),
    );

    await register("41", { customer_name: "QA Chennai Retail" });

    // The suggestion travels — the store, not the till, is the one that decides.
    expect(server.sent("POST", "/api/customer-debit-notes")[0].body.place_of_supply).toBe("32-Kerala");
    expect(server.debitNotes[0]).toMatchObject({
      place_of_supply: "33-Tamil Nadu",
      customer_gstin: "33AAACQ1234F1Z1",
      customer_name: "QA Chennai Retail",
    });

    // And what the screen re-reads is the store's row, not what it sent.
    const reopened = await customerDebitNoteService.getDebitNoteById("DN-KA-001");
    expect(reopened?.place_of_supply).toBe("33-Tamil Nadu");
    expect(reopened?.customer_gstin).toBe("33AAACQ1234F1Z1");
  });

  it("keeps one write to the register and no copy for itself", async () => {
    const server = openStore([
      { id: 41, external_id: "cust_walkin_ka", type: "customer", name: "QA Beauty Client", phone: "9876500000" },
    ]);

    await register("41");
    await customerDebitNoteService.getDebitNoteById("DN-KA-001");

    expect(server.sent("POST", "/api/customer-debit-notes")).toHaveLength(1);
    expect(server.debitNotes).toHaveLength(1);
    expect(server.sent("GET", "/api/customer-debit-notes/DN-KA-001")).toHaveLength(1);
  });
});

describe("the register is the store's book", () => {
  const party = { id: 41, external_id: "cust_medicare_b2b", type: "customer", name: "MediCare Pharma B2B", gstin: "32AAACM1234F1Z1" };

  const openStore = (debitNotes: Record<string, any>[]) => {
    const masters = mastersServer({ parties: [party] });
    const server = billServer({
      debitNotes,
      party: (customerId) => (customerId === "41" || customerId === "cust_medicare_b2b" ? party : null),
      otherwise: masters.fetch as unknown as typeof fetch,
    });
    server.install();
    return server;
  };

  const note = (overrides: Record<string, unknown>) => ({
    id: 700,
    debit_note_number: "DN-MED-001",
    debit_note_date: "2026-11-20",
    customer_id: 41,
    customer_name: "MediCare Pharma B2B",
    customer_dn_amount: 500,
    our_calculated_amount: 500,
    variance: 0,
    credit_note_option: "B",
    status: "received",
    lines: [],
    credit_notes_issued: [],
    audit_log: [],
    ...overrides,
  });

  beforeEach(() => memoryCache.clear());
  afterEach(() => vi.unstubAllGlobals());

  it("shows the cashier only the notes this store filed for the party it names", async () => {
    const server = openStore([
      note({}),
      note({ id: 701, debit_note_number: "DN-OTHER-1", customer_id: 88, customer_name: "Coastal Drugs" }),
    ]);

    const list = await customerDebitNoteService.getServerDebitNotes({ customerId: "cust_medicare_b2b" });

    expect(list.map((n) => n.debit_note_number)).toEqual(["DN-MED-001"]);
    // The narrowing is the store's job: one ask, keyed by the party the till holds.
    const asks = server.calls.filter((call) => call.path === "/api/customer-debit-notes");
    expect(asks).toHaveLength(1);
    expect(asks[0].query.customer_id).toBe("cust_medicare_b2b");
  });

  it("answers an unknown party with an empty register, not the whole book", async () => {
    openStore([note({})]);
    expect(await customerDebitNoteService.getServerDebitNotes({ customerId: "cust_nobody" })).toEqual([]);
  });

  it("reads the module's own door, not the device", () => {
    const source = readFileSync(join(process.cwd(), "src/lib/billing/customerDebitNoteService.ts"), "utf8");
    expect(source).not.toContain("sqliteStorage");
    expect(source).not.toContain("customer_debit_notes");
  });
});
