/** Delegated-execution capabilities are derived narrowly: membership role -> submit/request only; owner-granted verifier permission -> validate only. */
import { describe, it, expect } from "vitest";
import { hasCapability, type PolicyContext } from "@/policies/capability-check";
import { CAPABILITIES } from "@/domain/constants/capabilities";

const WS = "11111111-1111-1111-1111-111111111111";
const ctx = (workspaceRole: string | null, roles: PolicyContext["roles"] = []): PolicyContext => ({ userId: "u", roles, workspaceRole });
const UNRELATED = [CAPABILITIES.OWNER_VIEW, CAPABILITIES.OWNER_MANAGE, CAPABILITIES.CONSULTING_APPROVE, CAPABILITIES.APPROVAL_DECIDE, CAPABILITIES.SYSTEM_ADMIN, CAPABILITIES.USER_ASSIGN_ROLE, CAPABILITIES.ENGAGEMENT_VIEW];

describe("least-privilege operational capabilities", () => {
  it("a submitter may submit evidence and request approvals, and nothing else", () => {
    const c = ctx("submitter");
    expect(hasCapability(c, CAPABILITIES.EVIDENCE_SUBMIT)).toBe(true);
    expect(hasCapability(c, CAPABILITIES.APPROVAL_REQUEST)).toBe(true);
    expect(hasCapability(c, CAPABILITIES.EVIDENCE_VALIDATE)).toBe(false);
    for (const u of UNRELATED) expect(hasCapability(c, u), u).toBe(false);
    expect(hasCapability(c, CAPABILITIES.EVIDENCE_SUBMIT, { type: "engagement", id: "e" })).toBe(false); // never engagement-wide
  });
  it("viewer and unknown membership roles gain nothing", () => {
    for (const r of ["viewer", "guest", null]) {
      expect(hasCapability(ctx(r), CAPABILITIES.EVIDENCE_SUBMIT)).toBe(false);
      expect(hasCapability(ctx(r), CAPABILITIES.APPROVAL_REQUEST)).toBe(false);
    }
  });
  it("an approver may request but not submit or validate", () => {
    const c = ctx("approver");
    expect(hasCapability(c, CAPABILITIES.APPROVAL_REQUEST)).toBe(true);
    expect(hasCapability(c, CAPABILITIES.EVIDENCE_SUBMIT)).toBe(false);
    expect(hasCapability(c, CAPABILITIES.EVIDENCE_VALIDATE)).toBe(false);
  });
  it("an owner-granted proof-review permission yields validate only", () => {
    const c = ctx("submitter", [{ role: "gep:proof_review_low_risk" as never, scope: "workspace", scopeId: WS }]);
    expect(hasCapability(c, CAPABILITIES.EVIDENCE_VALIDATE)).toBe(true);
    for (const u of UNRELATED) expect(hasCapability(c, u), u).toBe(false);
    const other = ctx("viewer", [{ role: "gep:view_team_tasks" as never, scope: "workspace", scopeId: WS }]);
    expect(hasCapability(other, CAPABILITIES.EVIDENCE_VALIDATE)).toBe(false);
  });
  it("an owner-granted task-assignment permission yields task assignment only", () => {
    const c = ctx("approver", [{ role: "gep:task_assign_low_risk" as never, scope: "workspace", scopeId: WS }]);
    expect(hasCapability(c, CAPABILITIES.TASK_ASSIGN)).toBe(true);
    expect(hasCapability(c, CAPABILITIES.EVIDENCE_VALIDATE)).toBe(false);
    for (const u of UNRELATED) expect(hasCapability(c, u), u).toBe(false);
    expect(hasCapability(ctx("approver"), CAPABILITIES.TASK_ASSIGN)).toBe(false);
    expect(hasCapability(ctx("submitter"), CAPABILITIES.TASK_ASSIGN)).toBe(false);
  });
});
