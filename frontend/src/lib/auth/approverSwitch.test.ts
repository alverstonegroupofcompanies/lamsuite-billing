import { describe, it, expect } from "vitest";
import { CounterSessionService } from "./counterSessionService";

const withProfile = async (permissions: Record<string, unknown>) => {
  const session = new CounterSessionService();
  await session.applyContext({ counter: { id: 1 }, store: { id: 1 }, profile: { permissions, version: 1 } });
  return session;
};

describe("manager approval switch", () => {
  it("asks when the till holds no document or the server names no switch", async () => {
    expect(new CounterSessionService().needsApprover("edits")).toBe(true);
    const session = await withProfile({ cancellations: { allowed: true, approval_required: false } });
    expect(session.needsApprover("cancellations")).toBe(true);
  });

  it("switches edit and cancel separately", async () => {
    const session = await withProfile({ edits: { till_approval: false }, cancellations: { till_approval: true } });
    expect(session.needsApprover("edits")).toBe(false);
    expect(session.needsApprover("cancellations")).toBe(true);
  });

  it("still asks where approval is demanded", async () => {
    const session = await withProfile({ edits: { till_approval: false, approval_required: true } });
    expect(session.needsApprover("edits")).toBe(true);
  });
});
