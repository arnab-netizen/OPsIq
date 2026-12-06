/**
 * Finance verification separation of duty — real PostgreSQL tests.
 * Same policy as the outcome flow: the completer cannot verify while another eligible verifier exists;
 * a sole operator may self-attest (recorded SELF_ATTESTED, never INDEPENDENT); unknown completer => no independence claim.
 * Run: TEST_WITH_DB=true npx vitest run src/__tests__/services/owner-finance/verification-separation-of-duty.db.test.ts
 */
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { randomUUID } from "crypto";
import { db } from "@/lib/db";
import { ROLES } from "@/domain/constants/roles";
import { recordFinanceVerification } from "@/services/owner-finance/verification.service";
import { FINANCE_INDEPENDENT_VERIFICATION_POLICY_KEY, updatePolicy } from "@/services/governance/operating-policy.service";
import { SeparationOfDutyViolationError } from "@/services/owner-mode/owner-outcome-verification.service";

const input = { beforeValue: 10, afterValue: 20, targetDirection: "up", targetValue: 15, evidence: ["bank statement"] } as never;

describe("finance verification separation of duty [db]", () => {
  let ws: string, otherWs: string, a: string, b: string, c: string, businessId: string;
  const users = () => [a, b, c];

  async function member(userId: string, workspaceId: string, active = true) {
    await db.user.create({ data: { id: userId, email: `${userId}@example.com`, updatedAt: new Date() } }).catch(() => undefined);
    await db.workspaceMembership.create({ data: { userId, workspaceId, role: "owner", isActive: active } });
    await db.userRoleAssignment.create({
      data: { id: randomUUID(), userId, role: ROLES.ADMIN_OR_PORTFOLIO_MANAGER, scope: "workspace", scopeId: workspaceId, isActive: true },
    });
  }
  async function seedWorkspace(workspaceId: string) {
    await db.workspace.create({ data: { id: workspaceId, name: "sod", slug: `sod-${workspaceId.slice(0, 8)}` } });
    await db.clientAccount.create({ data: { id: workspaceId, name: "sod", updatedAt: new Date() } });
  }
  async function seedAction(completedByActorId: string | null, status = "completed") {
    const snapshotId = randomUUID(), cycleId = randomUUID(), actionId = randomUUID();
    await db.ownerFinancialSnapshot.create({
      data: { id: snapshotId, workspaceId: ws, businessId, periodStart: new Date("2026-01-01"), periodEnd: new Date("2026-01-31"), currency: "INR", dataConfidenceScore: 80, missingCriticalData: [], updatedAt: new Date() },
    });
    await db.ownerFinanceCycle.create({
      data: { id: cycleId, workspaceId: ws, businessId, snapshotId, sequenceNumber: 1, status: "open", overallHealthScore: 70, survivalRiskScore: 20, growthOpportunityScore: 30, dataConfidenceScore: 80, survivalState: "SAFE", generatedAt: new Date(), updatedAt: new Date() },
    });
    await db.ownerFinanceAction.create({
      data: { id: actionId, workspaceId: ws, businessId, cycleId, recommendationCode: "R", findingCode: "F", title: "t", description: "d", ownerRole: "owner", status, priorityScore: 50, effortScore: 30, expectedImpactScore: 50, confidence: 0.7, verificationMetric: "cashReserve", verificationMethod: "before/after", expectedTimeframeDays: 30, completedByActorId, completedAt: new Date(), updatedAt: new Date() },
    });
    return actionId;
  }

  beforeEach(async () => {
    ws = randomUUID(); otherWs = randomUUID(); a = randomUUID(); b = randomUUID(); c = randomUUID(); businessId = randomUUID();
    await seedWorkspace(ws); await seedWorkspace(otherWs);
    await db.ownerBusiness.create({ data: { id: businessId, workspaceId: ws, name: "biz", businessType: "generic_local_service", currency: "INR", version: 1, updatedAt: new Date() } });
    await member(a, ws);
  });

  afterEach(async () => {
    for (const w of [ws, otherWs]) {
      await db.ownerFinanceOutcomeSignal.deleteMany({ where: { workspaceId: w } }).catch(() => undefined);
      await db.controlledLearningCandidateAuditEntry.deleteMany({ where: { workspaceId: w } }).catch(() => undefined);
      await db.controlledLearningCandidate.deleteMany({ where: { workspaceId: w } }).catch(() => undefined);
      await db.ownerFinanceVerification.deleteMany({ where: { workspaceId: w } });
      await db.ownerFinanceAction.deleteMany({ where: { workspaceId: w } });
      await db.ownerFinanceCycle.deleteMany({ where: { workspaceId: w } });
      await db.ownerFinancialSnapshot.deleteMany({ where: { workspaceId: w } });
      await db.ownerBusiness.deleteMany({ where: { workspaceId: w } });
      await db.auditEvent.deleteMany({ where: { workspaceId: w } });
      await db.userRoleAssignment.deleteMany({ where: { scopeId: w } });
      await db.workspaceMembership.deleteMany({ where: { workspaceId: w } });
      await db.clientAccount.deleteMany({ where: { id: w } });
      await db.workspace.deleteMany({ where: { id: w } });
    }
    await db.user.deleteMany({ where: { id: { in: users() } } });
  });

  it("sole operator: completer verifies own action => SELF_ATTESTED with reason and attributable identity", async () => {
    const id = await seedAction(a);
    const { verification: v } = await recordFinanceVerification(id, input, a, ws);
    expect(v.independence).toBe("SELF_ATTESTED");
    expect(v.selfAttestReason).toBe("SOLE_OPERATOR_NO_ELIGIBLE_VERIFIER");
    expect(v.recordedByActorId).toBe(a);
  });

  it("another eligible verifier exists: the completer is blocked and nothing is written", async () => {
    await member(b, ws);
    const id = await seedAction(a);
    await expect(recordFinanceVerification(id, input, a, ws)).rejects.toBeInstanceOf(SeparationOfDutyViolationError);
    expect(await db.ownerFinanceVerification.count({ where: { actionId: id } })).toBe(0);
  });

  it("a different eligible actor verifies => INDEPENDENT", async () => {
    await member(b, ws);
    const id = await seedAction(a);
    const { verification: v } = await recordFinanceVerification(id, input, b, ws);
    expect(v.independence).toBe("INDEPENDENT");
    expect(v.selfAttestReason).toBeNull();
    expect(v.recordedByActorId).toBe(b);
  });

  it("a member of another workspace is not an eligible verifier (tenant isolation)", async () => {
    await member(c, otherWs);
    const id = await seedAction(a);
    expect((await recordFinanceVerification(id, input, a, ws)).verification.independence).toBe("SELF_ATTESTED");
  });

  it("an inactive (removed) member does not leave a verifier requirement; re-adding one restores the block", async () => {
    await member(b, ws, false);
    const id = await seedAction(a);
    expect((await recordFinanceVerification(id, input, a, ws)).verification.independence).toBe("SELF_ATTESTED");
    await db.workspaceMembership.updateMany({ where: { userId: b, workspaceId: ws }, data: { isActive: true } });
    await expect(recordFinanceVerification(id, input, a, ws)).rejects.toBeInstanceOf(SeparationOfDutyViolationError);
  });

  it("legacy action with no recorded completer: identity not fabricated, independence not claimed", async () => {
    const id = await seedAction(null);
    const { verification: v } = await recordFinanceVerification(id, input, a, ws);
    expect(v.independence).toBeNull();
    expect(v.recordedByActorId).toBe(a);
  });

  it("verification before completion claims no independence (NULL is never read as independent)", async () => {
    await member(b, ws);
    const id = await seedAction(null, "in_progress");
    const { verification: v } = await recordFinanceVerification(id, input, a, ws);
    expect(v.independence).toBeNull();
    expect(v.recordedByActorId).toBe(a);
  });

  it("learning candidate preserves provenance for a self-attested verification and is not counted as independent evidence", async () => {
    const id = await seedAction(a);
    const { verification: v } = await recordFinanceVerification(id, input, a, ws);
    const c = await db.controlledLearningCandidate.findFirst({ where: { workspaceId: ws, sourceOutcomeId: v.id } });
    const meta = JSON.parse(String(c?.metadata ?? "{}"));
    expect(meta.evidenceProvenance).toMatchObject({ independence: "SELF_ATTESTED", recordedByActorId: a });
    expect(c?.evidenceSummary).toContain("independence=SELF_ATTESTED");
  });

  it("a verification recorded before completion creates no completed-outcome learning claim", async () => {
    const id = await seedAction(null, "in_progress");
    const { verification: v } = await recordFinanceVerification(id, input, a, ws);
    const c = await db.controlledLearningCandidate.findFirst({ where: { workspaceId: ws, sourceOutcomeId: v.id } });
    expect(c?.eligibilityStatus).not.toBe("LEARNING_ELIGIBLE_VERIFIED_OUTCOME");
  });

  it("concurrent verifications by an eligible second actor are each recorded INDEPENDENT without error", async () => {
    await member(b, ws);
    const id = await seedAction(a);
    const rs = await Promise.all([recordFinanceVerification(id, input, b, ws), recordFinanceVerification(id, input, b, ws)]);
    expect(rs.map((r) => r.verification.independence)).toEqual(["INDEPENDENT", "INDEPENDENT"]);
  });

  it("the audit event carries independence, reason and the completer", async () => {
    const id = await seedAction(a);
    const { verification: v } = await recordFinanceVerification(id, input, a, ws);
    const ev = await db.auditEvent.findFirst({ where: { workspaceId: ws, entityId: v.id } });
    const p = ev?.payload as Record<string, unknown>;
    expect(p.independence).toBe("SELF_ATTESTED");
    expect(p.completedByActorId).toBe(a);
  });
  it("membership changes racing verification never produce an INDEPENDENT row without a distinct recorder", async () => {
    await member(b, ws);
    const verdicts: string[] = [];
    const rows: Array<{ independence: string | null; selfAttestReason: string | null }> = [];
    const id = await seedAction(a);
    for (let i = 0; i < 12; i++) {
      const [r] = await Promise.allSettled([
        recordFinanceVerification(id, input, a, ws),
        db.workspaceMembership.updateMany({ where: { userId: b, workspaceId: ws }, data: { isActive: i % 2 === 1 } }),
        i % 3 === 0 ? updatePolicy(ws, FINANCE_INDEPENDENT_VERIFICATION_POLICY_KEY, { hardBlock: i % 2 === 0 }, a) : Promise.resolve(),
      ]);
      verdicts.push(r.status === "fulfilled" ? String(r.value.verification.independence) : (r.reason as Error).name);
    }
    rows.push(...(await db.ownerFinanceVerification.findMany({ where: { actionId: id } })));
    // every outcome is one of: blocked (SoD / policy), or recorded SELF_ATTESTED (no eligible verifier at that instant)
    for (const v of verdicts) expect(["SeparationOfDutyViolationError", "SELF_ATTESTED"]).toContain(v);
    for (const row of rows) {
      expect(row.independence).not.toBe("INDEPENDENT"); // the completer verified every action here
      if (row.independence === "SELF_ATTESTED") expect(row.selfAttestReason).toBe("SOLE_OPERATOR_NO_ELIGIBLE_VERIFIER");
    }
  });

  describe("mandatory independent verification (OperatingPolicy, hard block)", () => {
    const key = FINANCE_INDEPENDENT_VERIFICATION_POLICY_KEY;
    async function enforce(on: boolean) {
      await updatePolicy(ws, key, { hardBlock: on }, a);
    }

    it("blocks a sole operator's self-attestation (no solo-owner exception) and writes nothing", async () => {
      await enforce(true);
      const id = await seedAction(a);
      await expect(recordFinanceVerification(id, input, a, ws)).rejects.toBeInstanceOf(SeparationOfDutyViolationError);
      expect(await db.ownerFinanceVerification.count({ where: { actionId: id } })).toBe(0);
    });

    it("blocks an unknown-completer (legacy) verification: independence cannot be established", async () => {
      await enforce(true);
      const id = await seedAction(null);
      await expect(recordFinanceVerification(id, input, a, ws)).rejects.toThrow(/Independent verification is required/);
      expect(await db.ownerFinanceVerification.count({ where: { actionId: id } })).toBe(0);
    });

    it("still allows a distinct actor to verify independently", async () => {
      await member(b, ws);
      await enforce(true);
      const id = await seedAction(a);
      const { verification: v } = await recordFinanceVerification(id, input, b, ws);
      expect(v.independence).toBe("INDEPENDENT");
    });

    it("an unenforced (default) policy leaves sole-operator self-attestation allowed and labelled", async () => {
      await enforce(false);
      const id = await seedAction(a);
      const { verification: v } = await recordFinanceVerification(id, input, a, ws);
      expect(v.independence).toBe("SELF_ATTESTED");
    });

    it("an expired-or-active override cannot bypass the mandatory policy", async () => {
      await enforce(true);
      const policy = await db.operatingPolicy.findFirstOrThrow({ where: { workspaceId: ws, policyKey: key } });
      await db.operatingPolicyOverride.create({ data: { policyId: policy.id, workspaceId: ws, overriddenBy: a, reason: "solo owner", expiresAt: new Date(Date.now() + 3600_000) } });
      const id = await seedAction(a);
      await expect(recordFinanceVerification(id, input, a, ws)).rejects.toBeInstanceOf(SeparationOfDutyViolationError);
    });
  });
});
