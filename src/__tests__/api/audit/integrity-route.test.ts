/**
 * GET /api/audit/integrity: capability-gated, workspace taken only from the verified
 * context, and the response carries identifiers/timestamps only (no event payload).
 */
import { describe, it, expect, vi, beforeAll } from "vitest";

const { verify, captured } = vi.hoisted(() => ({
  verify: vi.fn(),
  captured: { options: undefined as Record<string, unknown> | undefined, handler: undefined as ((ctx: unknown) => Promise<unknown>) | undefined },
}));

vi.mock("@/infra/audit", () => ({ verifyAuditChainIntegrity: verify }));
vi.mock("@/lib/canonical-route-enforcement", () => ({
  withCanonicalEnforcement: (handler: (ctx: unknown) => Promise<unknown>, options: Record<string, unknown>) => {
    captured.handler = handler;
    captured.options = options;
    return handler;
  },
}));

beforeAll(async () => {
  await import("@/app/api/audit/integrity/route");
});

describe("GET /api/audit/integrity", () => {
  it("requires a workspace and audit:verify_integrity (not audit:view)", () => {
    expect(captured.options?.requireWorkspace).toBe(true);
    expect(captured.options?.requireCapabilities).toEqual(["audit:verify_integrity"]);
  });

  it("verifies only the verified workspace and exposes no payload or actor data", async () => {
    verify.mockResolvedValue({
      isValid: false,
      eventsChecked: 3,
      unlinked: 1,
      broken: 1,
      verifiedContinuousSince: new Date("2026-12-01T00:00:00Z"),
      trailingEventUnverifiable: true,
      deficiencies: [
        { eventId: "e1", eventName: "X", occurredAt: new Date("2026-12-02T00:00:00Z"), kind: "BROKEN_LINK", payload: { secret: 1 }, actorId: "u1" },
      ],
    });
    const out = (await captured.handler!({ verifiedWorkspaceId: "ws-A", workspaceId: "ws-B", verifiedCapabilities: new Set(["audit:verify_integrity"]) })) as Record<string, unknown>;
    expect(verify).toHaveBeenCalledWith("ws-A", expect.anything());
    const json = JSON.stringify(out);
    expect(json).not.toContain("secret");
    expect(json).not.toContain("u1");
    expect(out.deficiencies).toBeUndefined(); // owners get counts only
    const admin = (await captured.handler!({ verifiedWorkspaceId: "ws-A", verifiedCapabilities: new Set(["audit:verify_integrity", "audit:view"]) })) as Record<string, unknown>;
    expect((admin.deficiencies as unknown[]).length).toBe(1);
  });
});
