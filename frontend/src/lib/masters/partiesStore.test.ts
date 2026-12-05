import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  partiesStore,
  isValidGstin,
  isValidIndianPhone,
  type Customer,
} from "./partiesStore";
import { memoryCache } from "../data/memoryCache";
import { mastersServer, type MastersServer } from "../../test/mastersServer";

/**
 * PartiesStore against the store server (MST-003, MST-004, MST-005 → ONL-001/ONL-006).
 *
 * The directory of customers, suppliers, doctors and patients used to be a table on
 * the device, seeded by the till itself and narrowed by a JavaScript scan. Every read
 * here is answered by `/api/till/masters/parties` for the store the token belongs to,
 * so what the test has to prove is that the till *asked* — and that the fields a bill
 * prints (the standing discount, a doctor's registration, a supplier's credit days)
 * come back on the server's own row.
 */

const RAVI: Record<string, unknown> = {
  id: 11,
  type: "customer",
  name: "Ravi Kumar",
  phone: "9876543210",
  gstin: "33ABCDE1234F1Z5",
  reg_no: "CUST-1001",
  credit_limit: "5000.00",
  current_balance: "0.00",
  is_active: true,
};

const PRIYA: Record<string, unknown> = {
  id: 12,
  type: "customer",
  name: "Priya Menon",
  phone: "9847012345",
  credit_limit: "0.00",
  current_balance: "1250.50",
  invoice_count: 3,
  is_active: true,
};

const CITY: Record<string, unknown> = {
  id: 13,
  type: "customer",
  name: "City Medicals & Healthcare",
  phone: "8123456789",
  gstin: "32AAACB5678K1Z9",
  credit_limit: "10000.00",
  current_balance: "-500.00",
  invoice_count: 1,
  default_discount_percent: "7.50",
  is_active: true,
};

const ANANYA: Record<string, unknown> = {
  id: 14,
  type: "customer",
  name: "Dr. Ananya Sharma",
  phone: "7012345678",
  reg_no: "CUST-1003",
  invoice_count: 2,
  is_active: true,
};

const WALKIN: Record<string, unknown> = {
  id: 15,
  type: "customer",
  name: "Old Walkin",
  phone: "6000000000",
  is_active: false,
};

const APEX: Record<string, unknown> = {
  id: 21,
  type: "supplier",
  name: "Apex Healthcare Distributors",
  phone: "9847099999",
  gstin: "32AAACA1234B1Z5",
  meta: { credit_period_days: 21 },
  is_active: true,
};

const MENON: Record<string, unknown> = {
  id: 22,
  type: "doctor",
  name: "Dr. K. Menon",
  phone: "9447123456",
  reg_no: "KMC-48291",
  meta: { clinic_name: "City Health Care" },
  is_active: true,
};

function directory(): MastersServer {
  return mastersServer({
    parties: [{ ...RAVI }, { ...PRIYA }, { ...CITY }, { ...ANANYA }, { ...WALKIN }, { ...APEX }, { ...MENON }],
  });
}

describe("PartiesStore & Statutory Validators (MST-003, MST-004, MST-005)", () => {
  let server: MastersServer;

  beforeEach(() => {
    memoryCache.clear();
    server = directory();
    vi.stubGlobal("fetch", server.fetch);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  describe("Indian Statutory Format Validators", () => {
    it("validates 15-character Indian GSTIN", () => {
      // Valid sample Indian GSTIN (State 29: Karnataka, 32: Kerala)
      expect(isValidGstin("32AABCU9603R1ZM")).toBe(true);
      expect(isValidGstin("29AAACH7409R1ZZ")).toBe(true);

      // Invalid GSTINs
      expect(isValidGstin("INVALID_GST")).toBe(false);
      expect(isValidGstin("32AABCU9603R1Z")).toBe(false); // 14 chars
      expect(isValidGstin("32AABCU9603R1ZMA")).toBe(false); // 16 chars
      expect(isValidGstin("32AABCU9603R!ZM")).toBe(false); // special char
    });

    it("validates 10-digit Indian Mobile Phone Numbers", () => {
      expect(isValidIndianPhone("9876543210")).toBe(true);
      expect(isValidIndianPhone("+91 98765 43210")).toBe(true);
      expect(isValidIndianPhone("8123456789")).toBe(true);
      expect(isValidIndianPhone("7012345678")).toBe(true);
      expect(isValidIndianPhone("6234567890")).toBe(true);

      // Invalid phones
      expect(isValidIndianPhone("1234567890")).toBe(false); // starts with 1
      expect(isValidIndianPhone("98765")).toBe(false); // too short
    });
  });

  describe("Parties reads from the server", () => {
    it("names no store, because the counter's token is the store", async () => {
      await partiesStore.getAllParties();
      await partiesStore.getAllCustomers();
      await partiesStore.getPartiesByType("supplier");

      expect(server.calls.length).toBeGreaterThan(1);
      for (const call of server.calls) {
        expect(call.path).toBe("/api/till/masters/parties");
        expect(call.query.store_id).toBeUndefined();
        expect(call.query.active_store_id).toBeUndefined();
      }
    });

    it("answers each kind from the one directory", async () => {
      const suppliers = await partiesStore.getPartiesByType("supplier");
      expect(suppliers.map((row) => row.name)).toEqual(["Apex Healthcare Distributors"]);
      expect(suppliers[0].credit_period_days).toBe(21);

      const doctors = await partiesStore.getPartiesByType("doctor");
      expect(doctors[0].medical_reg_no).toBe("KMC-48291");
      expect(doctors[0].clinic_name).toBe("City Health Care");

      // The clinical detail lives in the server row, so a second counter reads it too.
      const clinical = server.calls.find((call) => call.query.type === "doctor");
      expect(clinical).toBeDefined();
    });

    it("hands decimal strings from a server row to callers as numbers", async () => {
      const byId = await partiesStore.getCustomerById("11");
      expect(byId?.credit_limit).toBe(5000);
      expect(byId?.outstanding_balance).toBe(0);
      expect(byId?.customer_code).toBe("CUST-1001");

      const party = (await partiesStore.getAllParties()).find((p) => p.id === "13");
      expect(party?.credit_limit).toBe(10000);
      expect(party?.default_discount_percent).toBe(7.5);
      expect(party?.outstanding_balance).toBe(-500);
    });

    it("asks the server by the digits a cashier actually typed", async () => {
      const byPhone = await partiesStore.findCustomerByPhone("+91 98470-12345");
      expect(byPhone?.id).toBe("12");

      const scan = server.calls.find((call) => call.query.q);
      expect(scan?.query.q).toBe("9847012345");
      expect(scan?.query.type).toBe("customer");

      expect(await partiesStore.findCustomerByPhone("9999999999")).toBeNull();
    });

    it("searches customers by name, phone, customer code, and gstin with ranking", async () => {
      expect((await partiesStore.searchCustomers("ravi"))[0].name).toBe("Ravi Kumar");
      expect((await partiesStore.searchCustomers("98470"))[0].name).toBe("Priya Menon");
      expect((await partiesStore.searchCustomers("CUST-1003"))[0].name).toBe("Dr. Ananya Sharma");

      // A snippet in the middle of a GSTIN is outside the server's prefix, so the list
      // this screen already holds is scored for it — no extra request is wasted.
      const gstinMatches = await partiesStore.searchCustomers("AAACB");
      expect(gstinMatches.length).toBeGreaterThan(0);
      expect(gstinMatches[0].name).toBe("City Medicals & Healthcare");
    });

    it("never offers a withdrawn customer", async () => {
      expect(await partiesStore.searchCustomers("Old Walkin")).toHaveLength(0);
      expect((await partiesStore.getRecentOrFrequentCustomers(10)).some((c) => c.name === "Old Walkin")).toBe(false);
    });

    it("opens an empty customer box on the customers this store bills most", async () => {
      const frequent = await partiesStore.getRecentOrFrequentCustomers(3);

      expect(frequent.map((c) => c.name)).toEqual(["Priya Menon", "Dr. Ananya Sharma", "City Medicals & Healthcare"]);
      const ranked = server.calls.find((call) => call.query.sort === "frequent");
      expect(ranked?.query.type).toBe("customer");
      expect(ranked?.query.page_size).toBe("3");
    });
  });

  describe("Parties writes through the server door", () => {
    it("creates the customer on the server and folds it into the copy it holds", async () => {
      const newCust = await partiesStore.quickCreateCustomer({
        name: "Anoop Varma",
        phone: "9895001122",
        gstin: "32AABCA1234A1Z1",
        credit_limit: 10000,
      });

      expect(newCust.id).toBeDefined();
      expect(newCust.name).toBe("Anoop Varma");
      expect(newCust.phone).toBe("9895001122");

      const post = server.calls.filter((call) => call.method === "POST");
      expect(post).toHaveLength(1);
      expect(post[0].path).toBe("/api/till/masters/parties");
      expect(post[0].idempotencyKey).toBeTruthy();
      expect(post[0].body).toMatchObject({
        type: "customer",
        name: "Anoop Varma",
        phone: "9895001122",
        gstin: "32AABCA1234A1Z1",
        state_code: "32",
        credit_limit: 10000,
      });

      // The row the server authored is already in the held list: no second read needed.
      const listed = await partiesStore.getAllCustomers();
      expect(listed.find((c) => c.id === String(newCust.id))?.name).toBe("Anoop Varma");
    });

    it("returns the existing customer when the phone is retyped, without a second row", async () => {
      const created: Customer = await partiesStore.quickCreateCustomer({
        name: "Anoop Varma",
        phone: "9895001122",
      });

      const duplicate = await partiesStore.quickCreateCustomer({
        name: "Anoop Varma (Duplicate Attempt)",
        phone: "9895001122",
      });

      expect(duplicate.id).toBe(created.id);
      expect(duplicate.name).toBe("Anoop Varma");
      expect(server.calls.filter((call) => call.method === "POST")).toHaveLength(1);
    });

    it("refuses a nameless customer before asking the server anything", async () => {
      await expect(partiesStore.quickCreateCustomer({ name: "   " })).rejects.toThrow(
        "Customer name is required",
      );
      expect(server.calls).toHaveLength(0);
    });

    it("reports the server as the source when it warms the directory", async () => {
      const warmed = await partiesStore.ensurePartiesPopulated(true);
      expect(warmed.source).toBe("server");
      expect(warmed.count).toBe(7);
    });

    it("reads back a customer the held page did not carry", async () => {
      const crowd = Array.from({ length: 1001 }, (_, index) => ({
        id: index + 1,
        type: "customer",
        name: `Customer ${String(index + 1).padStart(4, "0")}`,
        phone: `9${String(100000000 + index)}`,
        is_active: true,
      }));
      const paged = mastersServer({ parties: crowd });
      vi.stubGlobal("fetch", paged.fetch);

      // The door pages a thousand rows at a time, so a regular can sit outside the
      // page this screen holds; an id outside it is asked for by id instead.
      expect(await partiesStore.getAllCustomers()).toHaveLength(1000);

      const late = await partiesStore.getCustomerById("1001");
      expect(late?.name).toBe("Customer 1001");
      expect(paged.calls.some((call) => call.path === "/api/customers/1001")).toBe(true);

      expect(await partiesStore.getCustomerById("9999")).toBeNull();
    });
  });
});
