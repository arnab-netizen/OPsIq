/**
 * Finance learning bridge — permanent PostgreSQL concurrency integration tests.
 *
 * Replaces the deleted ad-hoc concurrent-proof.mjs root-level script.
 * Proves signal + CLC idempotency under concurrent writes using actual PostgreSQL
 * unique constraints and actual service calls. Does NOT mock P2002.
 *
 * Scenario A: bridge vs bridge (same verificationId) → signal_count=1, CLC_count=1
 *   Losing Promise.all arm receives the winner's signalId without throwing.
 *
 * Scenario B: bridge vs reconcile (same verificationId) → signal_count=1, CLC_count=1
 *   reconcileMissingFinanceLearningSignals finds the gap and calls bridge internally;
 *   the direct bridge call races with the reconciler's internal bridge call.
 *
 * Scenario C: repeated reconcile × 3 → counts remain 1/1 (idempotent cron-sweep proof)
 *   Second and third calls find no gaps (outcomeSignal exists) → no duplicate writes.
 *
 * [db]-gated: TEST_WITH_DB=true + real PostgreSQL required.
 * Run: TEST_WITH_DB=true npx vitest run src/__tests__/services/owner-finance/learning-bridge-concurrency.db.test.ts
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { randomUUID } from "crypto";
import { Pool } from "pg";
import { db } from "@/lib/db";
import {
  bridgeVerificationToLearning,
  reconcileMissingFinanceLearningSignals,
} from "@/services/owner-finance/learning-bridge.service";

// Test-only fault injection: fail candidate creation only while the flag is set (everything else is the real implementation).
const fault = vi.hoisted(() => ({ failCandidate: false }));
vi.mock("@/services/controlled-learning-candidate.service", async (orig) => {
  const m = await orig<typeof import("@/services/controlled-learning-candidate.service")>();
  return { ...m, createLearningCandidate: (...a: Parameters<typeof m.createLearningCandidate>) => (fault.failCandidate ? Promise.reject(new Error("candidate store unavailable")) : m.createLearningCandidate(...a)) };
});

// ─── Per-test fixtures (fresh workspace per scenario) ────────────────────────

let workspaceId: string;
let businessId: string;
let cycleId: string;
let actionId: string;
let verificationId: string;
// Fixed UUID used as actorId for audit_events (satisfies audit_events_actor_id_fkey → users.id).
// A minimal User row is created in beforeEach and torn down in afterEach.
const ACTOR = "00000000-0000-0000-0000-000000000099";

beforeEach(async () => {
  workspaceId = randomUUID();
  businessId = randomUUID();
  const snapshotId = randomUUID();
  cycleId = randomUUID();
  actionId = randomUUID();
  verificationId = randomUUID();

  // Ensure the test actor exists in the users table (upsert — safe if a prior test left it).
  // audit_events.actor_id references users.id with ON DELETE RESTRICT.
  await db.user.upsert({
    where: { id: ACTOR },
    create: { id: ACTOR, email: "system-concurrency-test@system.test", updatedAt: new Date() },
    update: {},
  });

  // ClientAccount.id is the FK target for ControlledLearningCandidate.workspaceId
  await db.clientAccount.create({
    data: { id: workspaceId, name: "Concurrency Test WS", updatedAt: new Date() },
  });

  await db.ownerBusiness.create({
    data: {
      id: businessId, workspaceId, name: "Concurrency Test Biz",
      businessType: "generic_local_service", currency: "INR",
      version: 1, updatedAt: new Date(),
    },
  });

  const snapshotData = {
    id: snapshotId, workspaceId, businessId,
    periodStart: new Date("2026-01-01"), periodEnd: new Date("2026-01-31"),
    currency: "INR", dataConfidenceScore: 80, missingCriticalData: [],
    updatedAt: new Date(),
  };
  await db.ownerFinancialSnapshot.create({ data: snapshotData });

  await db.ownerFinanceCycle.create({
    data: {
      id: cycleId, workspaceId, businessId, snapshotId,
      sequenceNumber: 1, status: "open",
      overallHealthScore: 70, survivalRiskScore: 20, growthOpportunityScore: 30,
      dataConfidenceScore: 80, survivalState: "SAFE",
      generatedAt: new Date(), updatedAt: new Date(),
    },
  });

  await db.ownerFinanceAction.create({
    data: {
      id: actionId, workspaceId, businessId, cycleId,
      recommendationCode: "FINREC_CASH", findingCode: "FIN_CASH_GAP",
      title: "Concurrency Test Action", description: "Concurrent proof",
      ownerRole: "owner", status: "proposed",
      priorityScore: 50, effortScore: 30, expectedImpactScore: 50,
      confidence: 0.7, verificationMetric: "cashReserve",
      verificationMethod: "before/after", expectedTimeframeDays: 30,
      updatedAt: new Date(),
    },
  });

  await db.ownerFinanceVerification.create({
    data: {
      id: verificationId, workspaceId, businessId, actionId,
      verificationMetric: "cashReserve",
      beforeValue: 60, afterValue: 80, targetDirection: "up", targetValue: 70,
      // terminal status required for reconcile gap detection
      status: "verified_improved", verifiedAt: new Date(),
      confidence: 0.8, evidence: [], updatedAt: new Date(),
    },
  });
});

afterEach(async () => {
  // FK-safe teardown order:
  // 1. audit_events referencing ACTOR must go before the User row (ON DELETE RESTRICT)
  // 2. signals (RESTRICT FK) → verifications (RESTRICT FK)
  // 3. CLC audit entries → CLCs → business (cascades) → account
  // 4. User row last (audit_events already gone)
  await db.auditEvent.deleteMany({ where: { workspaceId } });
  await db.ownerFinanceOutcomeSignal.deleteMany({ where: { businessId } });
  await db.ownerFinanceVerification.deleteMany({ where: { businessId } });
  await db.controlledLearningCandidateAuditEntry.deleteMany({ where: { workspaceId } });
  await db.controlledLearningCandidate.deleteMany({ where: { workspaceId } });
  await db.ownerBusiness.delete({ where: { id: businessId } });
  await db.clientAccount.delete({ where: { id: workspaceId } });
  await db.user.delete({ where: { id: ACTOR } });
});

// ─── Concurrency proof tests ──────────────────────────────────────────────────

describe("[db][concurrency] learning bridge — PostgreSQL unique constraint enforcement", () => {
  it("[db] A: concurrent bridge vs bridge (same verificationId) → signal_count=1, CLC_count=1", async () => {
    // Both arms start simultaneously; the unique constraint on verificationId lets only one win.
    // The loser catches P2002 and reads the winner's signal (actual service behaviour — not mocked).
    const [r1, r2] = await Promise.all([
      bridgeVerificationToLearning(verificationId, workspaceId, ACTOR),
      bridgeVerificationToLearning(verificationId, workspaceId, ACTOR),
    ]);

    const signalCount = await db.ownerFinanceOutcomeSignal.count({
      where: { verificationId },
    });
    const clcCount = await db.controlledLearningCandidate.count({
      where: { workspaceId },
    });

    // Exactly one signal and one CLC — constraint enforced at DB level
    expect(signalCount).toBe(1);
    expect(clcCount).toBe(1);

    // Winner created the signal; loser returned skipped=true with the same signalId
    const winner = [r1, r2].find((r) => !r.skipped);
    const loser = [r1, r2].find((r) => r.skipped);
    expect(winner).toBeDefined();
    expect(loser).toBeDefined();
    expect(winner!.signalId).toBeTruthy();
    // Loser returned the winner's signalId — idempotent convergence, no throw
    expect(loser!.signalId).toBe(winner!.signalId);
  });

  it("[db] B: concurrent bridge vs reconcile (same verificationId) → signal_count=1, CLC_count=1", async () => {
    // reconcileMissingFinanceLearningSignals finds the verification as a gap (outcomeSignal=null)
    // and calls bridgeVerificationToLearning internally — racing with the direct bridge call.
    const [bridgeResult, reconcileResult] = await Promise.all([
      bridgeVerificationToLearning(verificationId, workspaceId, ACTOR),
      reconcileMissingFinanceLearningSignals(workspaceId, ACTOR),
    ]);

    const signalCount = await db.ownerFinanceOutcomeSignal.count({
      where: { verificationId },
    });
    const clcCount = await db.controlledLearningCandidate.count({
      where: { workspaceId },
    });

    // Exactly one signal and one CLC regardless of which arm won the race
    expect(signalCount).toBe(1);
    expect(clcCount).toBe(1);

    // Exactly one gap was found by reconcile; the combined work produced exactly 1 signal
    expect(reconcileResult.gapsFound).toBe(1);
    // Either bridge bridged or reconcile bridged (never both — one must skip)
    const totalBridged =
      (bridgeResult.skipped ? 0 : 1) + reconcileResult.gapsBridged;
    const totalSkipped =
      (bridgeResult.skipped ? 1 : 0) + reconcileResult.gapsSkipped;
    expect(totalBridged + totalSkipped).toBe(2); // two callers, one verification
    expect(totalBridged).toBe(1);               // only one actually wrote the signal
    expect(reconcileResult.errors).toHaveLength(0);
  });

  it("[db] C: repeated reconcile × 3 → counts remain 1/1 (idempotent cron-sweep proof)", async () => {
    // First call: gap found → creates signal + CLC
    const r1 = await reconcileMissingFinanceLearningSignals(workspaceId, ACTOR);
    expect(r1.gapsFound).toBe(1);
    expect(r1.gapsBridged).toBe(1);
    expect(r1.gapsSkipped).toBe(0);

    // Second call: verification now has outcomeSignal → gap query returns 0
    const r2 = await reconcileMissingFinanceLearningSignals(workspaceId, ACTOR);
    expect(r2.gapsFound).toBe(0);
    expect(r2.gapsBridged).toBe(0);

    // Third call: same — no duplicates, no errors
    const r3 = await reconcileMissingFinanceLearningSignals(workspaceId, ACTOR);
    expect(r3.gapsFound).toBe(0);
    expect(r3.gapsBridged).toBe(0);
    expect(r3.errors).toHaveLength(0);

    // Counts remain exactly 1/1 across all three calls
    const signalCount = await db.ownerFinanceOutcomeSignal.count({
      where: { verificationId },
    });
    const clcCount = await db.controlledLearningCandidate.count({
      where: { workspaceId },
    });
    expect(signalCount).toBe(1);
    expect(clcCount).toBe(1);
  });
});

// ─── HA-07: resumable, idempotent recovery of a partially persisted learning link ─────────────────────────────

describe("[db] HA-07 finance learning recovery (signal persisted, candidate link incomplete)", () => {
  afterEach(() => { fault.failCandidate = false; });
  const clc = () => db.controlledLearningCandidate.count({ where: { workspaceId } });
  const signal = () => db.ownerFinanceOutcomeSignal.findUnique({ where: { verificationId } });
  const seedBareSignal = (ws = workspaceId, biz = businessId, vid = verificationId, act = actionId) => db.ownerFinanceOutcomeSignal.create({
    data: { id: randomUUID(), workspaceId: ws, businessId: biz, verificationId: vid, actionId: act, findingCode: "FIN_CASH_GAP", recommendationCode: "FINREC_CASH",
      verificationStatus: "verified_improved", reachedTarget: true, beforeValue: 60, afterValue: 80, recordedAt: new Date() },
  });

  it("candidate creation fails after the signal is saved: a normal retry completes the link (no early return on the existing signal)", async () => {
    fault.failCandidate = true;
    const first = await bridgeVerificationToLearning(verificationId, workspaceId, ACTOR);
    expect(first.candidateId).toBeNull();
    expect((await signal())?.learningCandidateId ?? null).toBeNull();
    expect(await clc()).toBe(0);
    fault.failCandidate = false;
    const retry = await bridgeVerificationToLearning(verificationId, workspaceId, ACTOR);
    expect(retry.candidateId, "the retry must resume the incomplete link").toBeTruthy();
    expect((await signal())?.learningCandidateId).toBe(retry.candidateId);
    expect(await clc()).toBe(1);
  });

  it("scheduled reconciliation finds and completes a signal that has no candidate", async () => {
    await seedBareSignal();
    const r = await reconcileMissingFinanceLearningSignals(workspaceId, ACTOR);
    expect(r.gapsFound).toBe(1);
    expect(r.gapsBridged).toBe(1);
    expect(r.errors).toEqual([]);
    expect((await signal())?.learningCandidateId).toBeTruthy();
    expect(await clc()).toBe(1);
  });

  it("an interrupted backlink (candidate exists, signal not linked) re-links the EXISTING candidate and never creates a duplicate", async () => {
    await bridgeVerificationToLearning(verificationId, workspaceId, ACTOR);
    const linked = (await signal())!.learningCandidateId!;
    await db.$executeRaw`UPDATE owner_finance_outcome_signals SET learning_candidate_id = NULL WHERE verification_id = ${verificationId}::uuid`;
    const r = await reconcileMissingFinanceLearningSignals(workspaceId, ACTOR);
    expect(r.gapsFound).toBe(1);
    expect((await signal())?.learningCandidateId).toBe(linked);
    expect(await clc()).toBe(1);
  });

  it("concurrent reconciliations and a direct retry on one partial record yield exactly one candidate and one link", async () => {
    await seedBareSignal();
    await Promise.all([
      reconcileMissingFinanceLearningSignals(workspaceId, ACTOR), reconcileMissingFinanceLearningSignals(workspaceId, ACTOR),
      reconcileMissingFinanceLearningSignals(workspaceId, ACTOR), bridgeVerificationToLearning(verificationId, workspaceId, ACTOR),
    ]);
    expect(await clc()).toBe(1);
    expect(await db.ownerFinanceOutcomeSignal.count({ where: { verificationId } })).toBe(1);
    expect((await signal())?.learningCandidateId).toBeTruthy();
  });

  it("the candidate stage is serialised per verification: it waits for the advisory lock another writer holds, then completes exactly once", async () => {
    await seedBareSignal();
    const pool = new Pool({ connectionString: process.env.DATABASE_URL, max: 1 }); const c = await pool.connect();
    let settled = false; let p: Promise<unknown> = Promise.resolve();
    try {
      await c.query("BEGIN");
      await c.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", [`finance-learning:${workspaceId}:${verificationId}`]);
      p = bridgeVerificationToLearning(verificationId, workspaceId, ACTOR); p.then(() => { settled = true; }, () => { settled = true; });
      await new Promise((r) => setTimeout(r, 600));
      // (No `db` call while the lock is held: the shared pool may be size 1 and the waiting bridge occupies it.)
      expect(settled, "the candidate stage must wait for the per-verification lock").toBe(false);
      await c.query("COMMIT");
      await p;
      expect(await clc()).toBe(1);
      expect((await signal())?.learningCandidateId).toBeTruthy();
    } finally { await c.query("ROLLBACK").catch(() => undefined); c.release(); await pool.end(); await p.catch(() => undefined); }
  });

  it("a fully reconciled record is left untouched (no gap, no new writes)", async () => {
    await bridgeVerificationToLearning(verificationId, workspaceId, ACTOR);
    const before = await signal();
    const r = await reconcileMissingFinanceLearningSignals(workspaceId, ACTOR);
    expect(r.gapsFound).toBe(0);
    expect(await clc()).toBe(1);
    expect((await signal())?.learningCandidateId).toBe(before?.learningCandidateId);
  });

  it("a cancelled action's partial signal is not recovered into a candidate (never learned from)", async () => {
    await seedBareSignal();
    await db.ownerFinanceAction.update({ where: { id: actionId }, data: { status: "cancelled" } });
    const r = await reconcileMissingFinanceLearningSignals(workspaceId, ACTOR);
    expect(r.gapsFound).toBe(0);
    expect(await clc()).toBe(0);
    const direct = await bridgeVerificationToLearning(verificationId, workspaceId, ACTOR);
    expect(direct.skipped).toBe(true);
    expect(await clc()).toBe(0);
  });

  it("recovery preserves provenance and the human-promotion gate: a self-attested verification yields an unreviewed, unpromoted candidate carrying SELF_ATTESTED", async () => {
    await db.ownerFinanceVerification.update({ where: { id: verificationId }, data: { independence: "SELF_ATTESTED", selfAttestReason: "SOLE_OPERATOR_NO_ELIGIBLE_VERIFIER" } });
    await seedBareSignal();
    await reconcileMissingFinanceLearningSignals(workspaceId, ACTOR);
    const c = await db.controlledLearningCandidate.findFirst({ where: { workspaceId } });
    expect(c).toBeTruthy();
    expect(c!.humanReviewed).toBe(false);
    expect(c!.promotedAt).toBeNull();
    expect(JSON.parse(c!.metadata).evidenceProvenance.independence).toBe("SELF_ATTESTED");
  });

  it("recovery in one workspace never touches or links another workspace's records", async () => {
    const wsB = randomUUID(); const bizB = randomUUID(); const verB = randomUUID(); const actB = randomUUID(); const cycB = randomUUID(); const snapB = randomUUID();
    await db.clientAccount.create({ data: { id: wsB, name: "other", updatedAt: new Date() } });
    await db.ownerBusiness.create({ data: { id: bizB, workspaceId: wsB, name: "b", businessType: "generic_local_service", currency: "INR", version: 1, updatedAt: new Date() } });
    await db.ownerFinancialSnapshot.create({ data: { id: snapB, workspaceId: wsB, businessId: bizB, periodStart: new Date("2026-01-01"), periodEnd: new Date("2026-01-31"), currency: "INR", dataConfidenceScore: 80, missingCriticalData: [], updatedAt: new Date() } });
    await db.ownerFinanceCycle.create({ data: { id: cycB, workspaceId: wsB, businessId: bizB, snapshotId: snapB, sequenceNumber: 1, status: "open", overallHealthScore: 70, survivalRiskScore: 20, growthOpportunityScore: 30, dataConfidenceScore: 80, survivalState: "SAFE", generatedAt: new Date(), updatedAt: new Date() } });
    await db.ownerFinanceAction.create({ data: { id: actB, workspaceId: wsB, businessId: bizB, cycleId: cycB, recommendationCode: "FINREC_CASH", findingCode: "FIN_CASH_GAP", title: "t", description: "d", ownerRole: "owner", status: "proposed", priorityScore: 50, effortScore: 30, expectedImpactScore: 50, confidence: 0.7, verificationMetric: "cashReserve", verificationMethod: "m", expectedTimeframeDays: 30, updatedAt: new Date() } });
    await db.ownerFinanceVerification.create({ data: { id: verB, workspaceId: wsB, businessId: bizB, actionId: actB, verificationMetric: "cashReserve", beforeValue: 60, afterValue: 80, targetDirection: "up", targetValue: 70, status: "verified_improved", verifiedAt: new Date(), confidence: 0.8, evidence: [], updatedAt: new Date() } });
    try {
      await seedBareSignal(); await seedBareSignal(wsB, bizB, verB, actB);
      await reconcileMissingFinanceLearningSignals(workspaceId, ACTOR);
      expect((await db.ownerFinanceOutcomeSignal.findUnique({ where: { verificationId: verB } }))?.learningCandidateId ?? null, "the other workspace's partial record is not this workspace's to recover").toBeNull();
      expect(await db.controlledLearningCandidate.count({ where: { workspaceId: wsB } })).toBe(0);
      expect(await clc()).toBe(1);
    } finally {
      await db.ownerFinanceOutcomeSignal.deleteMany({ where: { workspaceId: wsB } }); await db.ownerFinanceVerification.deleteMany({ where: { workspaceId: wsB } });
      await db.ownerFinanceAction.deleteMany({ where: { workspaceId: wsB } }); await db.ownerFinanceCycle.deleteMany({ where: { workspaceId: wsB } });
      await db.ownerFinancialSnapshot.deleteMany({ where: { workspaceId: wsB } }); await db.auditEvent.deleteMany({ where: { workspaceId: wsB } });
      await db.ownerBusiness.deleteMany({ where: { workspaceId: wsB } }); await db.clientAccount.delete({ where: { id: wsB } });
    }
  });
});
