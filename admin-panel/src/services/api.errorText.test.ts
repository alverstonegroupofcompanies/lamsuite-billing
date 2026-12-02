import { beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError, api, errorText } from "./api";

/**
 * A rejected one-time PIN edit-approval answers 422 with {"error": "..."} while most
 * controllers answer with {"message": "..."}. Reading only `message` turned every
 * approval refusal into "HTTP Error 422", so the reason never reached the operator.
 */
describe("the admin HTTP client error text", () => {
  const respond = (body: unknown, status: number) => {
    vi.spyOn(global, "fetch").mockImplementation((async () =>
      new Response(JSON.stringify(body), {
        status,
        headers: { "content-type": "application/json" },
      })) as typeof fetch);
  };

  beforeEach(() => {
    localStorage.setItem("admin_token", "test-token");
    vi.restoreAllMocks();
  });

  it("prefers the controller's message", async () => {
    respond({ message: "Tenant isolation violation: cross-store access denied." }, 403);

    await expect(api.post("/admin/invoices/826/edit-approvals", {})).rejects.toThrow(
      "Tenant isolation violation: cross-store access denied."
    );
  });

  it("falls back to the error key the approval endpoints use", async () => {
    respond({ success: false, error: "Select an active staff member from this store." }, 422);

    const err = await api
      .post("/admin/invoices/826/edit-approvals", { action: "edit", user_id: 11 })
      .catch((e) => e);

    expect(err).toBeInstanceOf(ApiError);
    expect(err.message).toBe("Select an active staff member from this store.");
    expect(err.status).toBe(422);
  });

  it("keeps the status text when the body carries no reason", async () => {
    respond({ success: false }, 500);

    await expect(api.get("/admin/invoices")).rejects.toThrow("HTTP Error 500");
  });

  it("shares the same reader outside the request helper", () => {
    expect(errorText({ error: "Revoked." }, 422)).toBe("Revoked.");
    expect(errorText(null, 408)).toBe("HTTP Error 408");
  });
});
