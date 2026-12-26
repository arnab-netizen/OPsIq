/**
 * Finance verification separation of duty — real PostgreSQL tests.
 * Same policy as the outcome flow: the completer cannot verify while another eligible verifier exists;
 * a sole operator may self-attest (recorded SELF_ATTESTED, never INDEPENDENT); unknown completer => no independence claim.
 * Run: TEST_WITH_DB=true npx vitest run src/__tests__/services/owner-finance/verification-separation-of-duty.db.test.ts
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { Pool, type PoolClient } from "pg";
import { AUDIT_EVENTS } from "@/domain/constants/audit-events";
import { randomUUID } from "crypto";
import { db } from "@/lib/db";
import { ROLES } from "@/domain/constants/roles";
import { recordFinanceVerification } from "@/services/owner-finance/verification.service";
import { FINANCE_INDEPENDENT_VERIFICATION_POLICY_KEY, updatePolicy } from "@/services/governance/operating-policy.service";
import { SeparationOfDutyViolationError } from "@/services/owner-mode/owner-outcome-verification.service";

// Test-only fault injection: fail ONLY the verification audit write, and only when the flag is set (every other audit write passes through).
const audit = vi.hoisted(() => ({ failVerification: false }));
vi.mock("@/infra/audit", async (orig) => {
  const m = await orig<typeof import("@/infra/audit")>();
  return { ...m, emitAuditEvent: (i: { eventName: string }, c?: unknown) => (audit.failVerification && i.eventName === "owner.finance_outcome_verified" ? Promise.reject(new Error("audit store unavailable")) : (m.emitAuditEvent as (...a: unknown[]) => Promise<string>)(i, c)) };
});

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


  it("HA-06: a suspended or offboarded member is not an eligible independent verifier (the sole operator is not blocked by someone who cannot verify)", async () => {
    await member(b, ws);
    const id = await seedAction(a, "in_progress");
    await db.workspaceMembership.updateMany({ where: { workspaceId: ws, userId: b }, data: { suspendedAt: new Date() } });
    const { verification: v } = await recordFinanceVerification(id, input, a, ws);
    expect(v.independence).toBe("SELF_ATTESTED");
    await db.workspaceMembership.updateMany({ where: { workspaceId: ws, userId: b }, data: { suspendedAt: null, offboardedAt: new Date() } });
    expect((await recordFinanceVerification(id, input, a, ws)).verification.independence).toBe("SELF_ATTESTED");
    await db.workspaceMembership.updateMany({ where: { workspaceId: ws, userId: b }, data: { offboardedAt: null } });
    await expect(recordFinanceVerification(id, input, a, ws), "control: an active eligible verifier restores the block").rejects.toBeInstanceOf(SeparationOfDutyViolationError);
  });

  // HA-06: mandatory verification state and its audit evidence must be decided against the CURRENT authoritative facts, atomically.
  // Deterministic interleaving: a SEPARATE connection holds an uncommitted change (what a concurrent writer does) while the verification runs; the
  // verification must wait for it (row locks) and then judge the committed result, instead of acting on a stale pre-change read.
  describe("HA-06 transactional consistency (deterministic concurrency)", () => {
    let pool: Pool; let held: PoolClient | null = null;
    beforeEach(() => { pool = new Pool({ connectionString: process.env.DATABASE_URL, max: 3 }); });
    afterEach(async () => { if (held) { await held.query("ROLLBACK").catch(() => undefined); held.release(); held = null; } audit.failVerification = false; await pool.end(); });
    const hold = async (sql: string, params: unknown[]) => { held = await pool.connect(); await held.query("BEGIN"); await held.query(sql, params); };
    const release = async () => { await held!.query("COMMIT"); held!.release(); held = null; };
    const settled = (p: Promise<unknown>) => { let s = false; p.then(() => { s = true; }, () => { s = true; }); return () => s; };
    const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
    const count = (id: string) => db.ownerFinanceVerification.count({ where: { actionId: id } });

    it("a cancellation racing a verification: the verification waits for it and is then refused (no verification of a cancelled action)", async () => {
      await member(b, ws);
      const id = await seedAction(a, "in_progress");
      await hold("UPDATE owner_finance_actions SET status = 'cancelled' WHERE id = $1::uuid", [id]);
      const p = recordFinanceVerification(id, input, b, ws); const done = settled(p);
      await wait(500);
      expect(done(), "the verification must wait for the uncommitted cancellation (action row lock)").toBe(false);
      await release();
      await expect(p).rejects.toThrow(/cancel/i);
      expect(await count(id)).toBe(0);
    });

    it("a verifier suspended concurrently cannot record the verification", async () => {
      await member(b, ws);
      const id = await seedAction(a, "in_progress");
      await hold("UPDATE workspace_memberships SET suspended_at = now() WHERE workspace_id = $1::uuid AND user_id = $2::uuid", [ws, b]);
      const p = recordFinanceVerification(id, input, b, ws); const done = settled(p);
      await wait(500);
      expect(done(), "the verification must wait for the uncommitted suspension (membership lock)").toBe(false);
      await release();
      await expect(p).rejects.toBeDefined();
      expect(await count(id)).toBe(0);
    });

    it("a mandatory-policy change racing a sole-operator verification is applied: the self-attestation is refused and nothing is written", async () => {
      await updatePolicy(ws, FINANCE_INDEPENDENT_VERIFICATION_POLICY_KEY, { hardBlock: false }, a);
      const id = await seedAction(a, "in_progress");
      await hold("UPDATE operating_policies SET hard_block = true WHERE workspace_id = $1::uuid AND policy_key = $2", [ws, FINANCE_INDEPENDENT_VERIFICATION_POLICY_KEY]);
      const p = recordFinanceVerification(id, input, a, ws); const done = settled(p);
      await wait(500);
      expect(done(), "the verification must wait for the uncommitted policy change (policy row lock)").toBe(false);
      await release();
      await expect(p).rejects.toBeInstanceOf(SeparationOfDutyViolationError);
      expect(await count(id)).toBe(0);
    });

    it("a mandatory audit-write failure rolls the verification back (no verification without its audit evidence)", async () => {
      await member(b, ws);
      const id = await seedAction(a, "in_progress");
      audit.failVerification = true;
      await expect(recordFinanceVerification(id, input, b, ws)).rejects.toThrow(/audit store unavailable/);
      audit.failVerification = false;
      expect(await count(id), "no verification row may survive a failed mandatory audit write").toBe(0);
      expect(await db.auditEvent.count({ where: { workspaceId: ws, eventName: AUDIT_EVENTS.OWNER_FINANCE_OUTCOME_VERIFIED, entityType: "OwnerFinanceVerification" } })).toBe(0);
      await expect(recordFinanceVerification(id, input, b, ws), "control: with the audit store back, the same verification succeeds").resolves.toBeDefined();
      expect(await count(id)).toBe(1);
    });

    it("competing submissions and legitimate repeated observations are all recorded, each with its audit event, without deadlock", async () => {
      await member(b, ws);
      const id = await seedAction(a, "in_progress");
      const results = await Promise.race([
        Promise.all([recordFinanceVerification(id, input, b, ws), recordFinanceVerification(id, input, b, ws), recordFinanceVerification(id, input, b, ws)]),
        wait(30_000).then(() => { throw new Error("DEADLOCK_OR_HANG"); }),
      ]);
      expect(results).toHaveLength(3);
      await recordFinanceVerification(id, { ...input, afterValue: 21 } as never, b, ws); // a later observation is legitimate history, not a duplicate
      const rows = await db.ownerFinanceVerification.findMany({ where: { actionId: id } });
      expect(rows).toHaveLength(4);
      expect(rows.every((r) => r.independence === "INDEPENDENT")).toBe(true);
      expect(await db.auditEvent.count({ where: { workspaceId: ws, eventName: AUDIT_EVENTS.OWNER_FINANCE_OUTCOME_VERIFIED, entityType: "OwnerFinanceVerification" } })).toBe(4);
    });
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
