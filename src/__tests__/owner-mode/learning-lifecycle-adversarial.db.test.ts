/**
 * Lifecycle adversarial verification (owner review of #768): cross-candidate serialization, post-promotion admission, authoritative
 * outcome timestamp, and audit/transition atomicity on the REAL process-fact path, against a disposable loopback PostgreSQL.
 * Run: TEST_WITH_DB=true npx vitest run --maxWorkers 1 src/__tests__/owner-mode/learning-lifecycle-adversarial.db.test.ts
 */
/* eslint-disable @typescript-eslint/no-explicit-any */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { randomUUID } from "crypto";
import { db } from "@/lib/db";
import { PrismaClient } from "@/generated/prisma/client";
import { PrismaPg } from "@prisma/adapter-pg";
import { SHOULD_RUN_DB_TESTS } from "@/__tests__/test-helpers/db-test-gate";
import { determineAndCreateLearningCandidate } from "@/services/owner-mode/owner-outcome-verification.service";
import { attestOutcomeFact, reconcileCandidateEligibility } from "@/services/owner-mode/outcome-learning-fact.service";
import { linkProofToProcessTask } from "@/services/owner-mode/process-learning-facts.service";
import { recordOperationalEvent } from "@/services/execution/complaint-rework.service";
import { admitCandidate } from "@/services/controlled-learning-admission.service";
import { promoteLearningCandidate, createLearningCandidate, lockOutcome, outcomeLockKey } from "@/services/controlled-learning-candidate.service";
import { emitAuditEvent } from "@/infra/audit";



const ws = randomUUID();
const otherWs = randomUUID();
const completer = randomUUID();
const attester = randomUUID();
const verifier = randomUUID();
let businessId: string;

async function seed(trail = true) {
  const taskKey = `of_${randomUUID().slice(0, 8)}`;
  const outcomeId = randomUUID();
  const approvalMemoryId = randomUUID();
  await db.ownerApprovalMemory.create({ data: { id: approvalMemoryId, workspaceId: ws, scope: `process_task:${taskKey}`, contentHash: randomUUID(), riskClass: "LOW", approvalStatus: "approved", approvedByUserId: verifier } as any });
  await db.ownerActionOutcome.create({
    data: { id: outcomeId, workspaceId: ws, businessId, taskKey, outcomeStatus: "worked", taskType: "process_execution", verificationStatus: "verified", verificationClassification: "SUCCESS", verifiedByActorId: verifier, verifiedAt: new Date(), actualMetricName: "dso", beforeValue: 60, afterValue: 40 } as any,
  });
  const taskId = randomUUID();
  await db.processExecutionTask.create({
    data: { id: taskId, workspaceId: ws, businessId, taskKey, sourceFamily: "PROCESS_CORRECTION", sourceFindingKey: "k", executionRoute: "CREATE_OWNER_APPROVAL_TASK", actionOwner: "OWNER", approvalLevel: "OWNER_APPROVAL_REQUIRED", status: "OUTCOME_RECORDED", requiredEvidence: [], evidenceRefs: [], completionCriteria: "x", reassessmentTrigger: "x", riskIfIgnored: "x", ownerVisibleSummary: "t", severity: "HIGH", priorityRank: 1, completedByUserId: completer, completedAt: new Date(), outcomeId, outcomeRecordedAt: new Date(), approvalMemoryId, updatedAt: new Date() } as any,
  });
  const proofId = randomUUID();
  await db.proof.create({ data: { id: proofId, workspaceId: ws, proofType: "document", status: "ACCEPTED", processExecutionTaskId: taskId, updatedAt: new Date() } as any });
  // Governed user-actor lifecycle trail (what the real bridge writes); without it AI-mutation provenance stays unknown.
  if (trail) {
    await emitAuditEvent({ workspaceId: ws, eventName: "owner.process_execution_task_completed", actorId: completer, actorType: "user", entityType: "process_execution_task", entityId: taskId, payload: {}, visibility: "internal" });
    await emitAuditEvent({ workspaceId: ws, eventName: "owner.process_execution_outcome_verified", actorId: verifier, actorType: "user", entityType: "owner_action_outcome", entityId: outcomeId, payload: {}, visibility: "internal" });
  }
  const candidateId = (await determineAndCreateLearningCandidate(ws, outcomeId, "SUCCESS", verifier))!;
  return { outcomeId, taskId, candidateId, proofId };
}
const att = (outcomeId: string, proofId: string, factKey: any, value: string, actor = attester, extra: Record<string, unknown> = {}) =>
  attestOutcomeFact(ws, actor, outcomeId, { factKey, value, evidenceRef: `proof:${proofId}`, ...extra } as any);
const attestAll = async (s: { outcomeId: string; proofId: string }) => {
  await att(s.outcomeId, s.proofId, "QUALITY", "HIGH_QUALITY");
  await att(s.outcomeId, s.proofId, "ATTRIBUTION", "DIRECT");
  await att(s.outcomeId, s.proofId, "PROFIT_CONFIDENCE", "ESTIMATED_FROM_OWNER_INPUT");
};
const review = (candidateId: string, decision: string, at = new Date()) =>
  db.controlledLearningReview.create({ data: { workspaceId: ws, candidateId, reviewerId: verifier, decision, reviewNotes: "n", reviewedAt: at } as any });
const status = async (id: string) => ((await db.controlledLearningCandidate.findUnique({ where: { id } })) as any).eligibilityStatus as string;
const later = (days: number) => new Date(Date.now() + days * 86400000);
const indep = () => new PrismaClient({ adapter: new PrismaPg({ connectionString: process.env.DATABASE_URL }) });
const input = (candidateId: string, at = later(60)) => ({ workspaceId: ws, candidateId, admittedBy: verifier, admittedAt: at, sourceLabel: "SYNTHETIC_ONLY_CANDIDATE", evidenceOrigin: "owner_manual_entry", admissionNotes: "n" });
const promoteIn = () => ({ approvedBy: verifier, approvedAt: new Date().toISOString(), sourceLabel: "SYNTHETIC_ONLY_CANDIDATE" as const });
const admit = (id: string) => admitCandidate(db as any, input(id));
const uniq = () => `t_${randomUUID().replace(/-/g, "").slice(0, 12)}`;

/** Test-only database delay/fault injection on the disposable loopback database; always dropped. */
async function withTrigger<T>(table: string, event: string, cond: string, body: string, fn: () => Promise<T>): Promise<T> {
  const n = uniq();
  await db.$executeRawUnsafe(`CREATE FUNCTION ${n}_f() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN ${body} RETURN NEW; END $$`);
  await db.$executeRawUnsafe(`CREATE TRIGGER ${n}_t BEFORE ${event} ON ${table} FOR EACH ROW ${cond ? `WHEN (${cond})` : ""} EXECUTE FUNCTION ${n}_f()`);
  try { return await fn(); } finally {
    await db.$executeRawUnsafe(`DROP TRIGGER IF EXISTS ${n}_t ON ${table}`); await db.$executeRawUnsafe(`DROP FUNCTION IF EXISTS ${n}_f()`);
  }
}
const SLEEP_ON_PROMOTE = (fn: () => Promise<any>) => withTrigger("controlled_learning_candidates", "UPDATE", `NEW."promotionLocked" AND NOT OLD."promotionLocked"`, "PERFORM pg_sleep(0.8);", fn);
const SLEEP_ON_ADMIT = (fn: () => Promise<any>) => withTrigger("controlled_learning_admissions", "INSERT", "", "PERFORM pg_sleep(0.8);", fn);

describe.skipIf(!SHOULD_RUN_DB_TESTS)("[db] lifecycle adversarial verification (process-fact path)", () => {
  const savedEnv = { sha: process.env.VERCEL_GIT_COMMIT_SHA, att: process.env.AI_BOUNDARY_ATTESTED_SHA };
  afterAll(() => { process.env.VERCEL_GIT_COMMIT_SHA = savedEnv.sha; process.env.AI_BOUNDARY_ATTESTED_SHA = savedEnv.att; if (savedEnv.sha === undefined) delete process.env.VERCEL_GIT_COMMIT_SHA; if (savedEnv.att === undefined) delete process.env.AI_BOUNDARY_ATTESTED_SHA; });
  beforeAll(async () => {
    process.env.VERCEL_GIT_COMMIT_SHA = "a".repeat(40); process.env.AI_BOUNDARY_ATTESTED_SHA = "a".repeat(40);
    for (const id of [completer, verifier, attester]) await db.user.upsert({ where: { id }, update: {}, create: { id, email: `la-${id}@test.local`, name: "LA", isActive: true, updatedAt: new Date() } });
    for (const id of [ws, otherWs]) await db.clientAccount.upsert({ where: { id }, update: {}, create: { id, name: `LA ${id}`, status: "active", visibility: "internal", updatedAt: new Date() } });
    businessId = (await db.ownerBusiness.create({ data: { id: randomUUID(), workspaceId: ws, name: "LA", businessType: "generic_local_service", createdBy: completer } })).id;
  });

  /** A bridge candidate made eligible through the REAL process-fact path (attested facts + independent APPROVED review + reconcile). */
  async function eligibleBridge() {
    const s = await seed(); await attestAll(s); await review(s.candidateId, "APPROVED");
    expect((await reconcileCandidateEligibility(ws, verifier, s.candidateId)).to).toBe("LEARNING_ELIGIBLE_HUMAN_REVIEWED");
    await db.controlledLearningCandidate.update({ where: { id: s.candidateId }, data: { outcomeRecordedAt: later(-40) } });
    return s;
  }
  /** A second candidate for the SAME underlying outcome (different decision id), eligible and reviewed. */
  async function sibling(s: { taskId: string; outcomeId: string }) {
    const r = await createLearningCandidate(db as any, {
      workspaceId: ws, businessId, evidenceSummary: "sibling", actorId: verifier, outcomeRecordedAt: later(-40),
      classificationInput: { workspaceId: ws, sourceLabel: "HUMAN_VERIFIED_CANDIDATE", evidenceOrigin: "owner_manual_entry", publicSourceFullTextVerified: false, originatingWorkspaceId: ws, involvesSafetyRelatedFailure: false, hasConflictingEvidence: false,
        candidateRecord: { ownerDecisionId: randomUUID(), ownerDecisionVerdict: "approved", ownerDecisionWorkspaceId: ws, actionId: s.taskId, actionWasTaken: true, actionWorkspaceId: ws, outcomeId: s.outcomeId, outcomeWindowElapsed: true, outcomeWorkspaceId: ws, humanApprovedBy: verifier, humanApprovedAt: new Date().toISOString(), humanReviewWorkspaceId: ws } },
    } as any);
    expect(r.eligibilityStatus).toBe("LEARNING_ELIGIBLE_HUMAN_REVIEWED");
    await review(r.id, "APPROVED");
    return r.id;
  }
  const effective = async (outcomeId: string) => ({
    promoted: await db.controlledLearningCandidate.count({ where: { workspaceId: ws, sourceOutcomeId: outcomeId, promotionLocked: true } }),
    admitted: await db.controlledLearningAdmission.count({ where: { workspaceId: ws, candidate: { sourceOutcomeId: outcomeId } } as any }),
  });

  it("promotion vs promotion of DIFFERENT candidates for one outcome: at most one effective signal commits", async () => {
    const s = await eligibleBridge(); const b = await sibling(s); const [cA, cB] = [indep(), indep()];
    try {
      const rs = await SLEEP_ON_PROMOTE(() => Promise.all([promoteLearningCandidate(cA as any, ws, s.candidateId, promoteIn()), promoteLearningCandidate(cB as any, ws, b, promoteIn())]));
      expect(rs.filter((r) => r.promoted)).toHaveLength(1);
      const e = await effective(s.outcomeId); expect(e.promoted + e.admitted).toBe(1);
    } finally { await Promise.all([cA.$disconnect(), cB.$disconnect()]); }
  }, 60000);

  it("admission vs admission of DIFFERENT candidates for one outcome: at most one effective signal commits", async () => {
    const s = await eligibleBridge(); const b = await sibling(s); const [cA, cB] = [indep(), indep()];
    try {
      const rs = await SLEEP_ON_ADMIT(() => Promise.all([admitCandidate(cA as any, input(s.candidateId)), admitCandidate(cB as any, input(b))]));
      expect(rs.filter((r) => r.admitted)).toHaveLength(1);
      const e = await effective(s.outcomeId); expect(e.admitted).toBe(1);
    } finally { await Promise.all([cA.$disconnect(), cB.$disconnect()]); }
  }, 60000);

  it("promotion vs admission of DIFFERENT candidates for one outcome: at most one effective signal commits", async () => {
    const s = await eligibleBridge(); const b = await sibling(s); const [cA, cB] = [indep(), indep()];
    try {
      const rs = await SLEEP_ON_ADMIT(() => SLEEP_ON_PROMOTE(() => Promise.all([promoteLearningCandidate(cA as any, ws, s.candidateId, promoteIn()), admitCandidate(cB as any, input(b))])));
      const ok = (rs[0] as any).promoted === true ? 1 : 0; const ok2 = (rs[1] as any).admitted === true ? 1 : 0;
      expect(ok + ok2).toBe(1);
      const e = await effective(s.outcomeId); expect(e.promoted + e.admitted).toBe(1);
    } finally { await Promise.all([cA.$disconnect(), cB.$disconnect()]); }
  }, 60000);

  it("post-promotion admission: withdrawn proof after promotion refuses admission and does NOT rewrite the promoted record", async () => {
    const s = await eligibleBridge(); expect((await promoteLearningCandidate(db as any, ws, s.candidateId, promoteIn())).promoted).toBe(true);
    await db.proof.update({ where: { id: s.proofId }, data: { status: "DISPUTED" } as any });
    const r = await admit(s.candidateId); expect(r.admitted).toBe(false);
    const after = (await db.controlledLearningCandidate.findUnique({ where: { id: s.candidateId } })) as any;
    expect(after.promotionLocked).toBe(true); expect(after.eligibilityStatus).toBe("LEARNING_ELIGIBLE_HUMAN_REVIEWED");   // historical record immutable
    expect(await db.controlledLearningAdmission.count({ where: { workspaceId: ws, candidateId: s.candidateId } })).toBe(0);
  });

  it("post-promotion admission: a correction made after approval (stale approval) refuses admission", async () => {
    const s = await eligibleBridge(); await promoteLearningCandidate(db as any, ws, s.candidateId, promoteIn());
    const head = await db.outcomeLearningFact.findFirst({ where: { workspaceId: ws, outcomeId: s.outcomeId, factKey: "QUALITY" } as any, orderBy: { createdAt: "desc" } });
    await att(s.outcomeId, s.proofId, "QUALITY", "ACCEPTABLE", attester, { supersedesId: (head as any).id });
    expect((await admit(s.candidateId)).admitted).toBe(false);
  });

  it("authoritative timestamp: a re-verified outcome restarts the observation window even though the stored status is unchanged", async () => {
    const s = await eligibleBridge();              // stored outcomeRecordedAt is 40 days old; the server outcome was verified just now
    const r = await admitCandidate(db as any, input(s.candidateId, later(10)));
    expect(r.admitted).toBe(false);                // authoritative verifiedAt is 10 days old at admission: window (30 days) not elapsed
    expect(r.violations.join(" ")).toMatch(/window|elapsed/i);
    expect((await admitCandidate(db as any, input(s.candidateId, later(40)))).admitted).toBe(true);
  });

  it("transition and its audit entry are atomic: a failing audit insert leaves the stored status unchanged", async () => {
    const s = await seed(); await attestAll(s); await review(s.candidateId, "APPROVED");
    await withTrigger("controlled_learning_candidate_audit_entries", "INSERT", "NEW.action = 'ELIGIBILITY_TRANSITION'", "RAISE EXCEPTION 'injected audit failure';", async () => {
      await expect(reconcileCandidateEligibility(ws, verifier, s.candidateId)).rejects.toThrow();
    });
    expect(await status(s.candidateId)).toBe("LEARNING_INELIGIBLE_UNVERIFIED");
    expect((await reconcileCandidateEligibility(ws, verifier, s.candidateId)).to).toBe("LEARNING_ELIGIBLE_HUMAN_REVIEWED");
    expect(await db.controlledLearningCandidateAuditEntry.count({ where: { workspaceId: ws, candidateId: s.candidateId, action: "ELIGIBILITY_TRANSITION" } })).toBe(1);
  });

  it("deterministic serialization: while the outcome lock is held, a promotion or admission of any sibling waits, then proceeds after release", async () => {
    const s = await eligibleBridge(); const b = await sibling(s); const holder = indep(); const worker = indep();
    try {
      let release!: () => void; const held = new Promise<void>((r) => { release = r; });
      let locked!: () => void; const gotLock = new Promise<void>((r) => { locked = r; });
      const biz = (await db.controlledLearningCandidate.findUnique({ where: { id: b }, select: { businessId: true, sourceActionId: true, sourceOutcomeId: true } }))!;
      const tx = (holder as any).$transaction(async (t: any) => { await lockOutcome(t, outcomeLockKey(ws, biz.businessId, biz.sourceActionId, biz.sourceOutcomeId)); locked(); await held; }, { timeout: 30000 });
      await gotLock;
      let done = false; const p = promoteLearningCandidate(worker as any, ws, b, promoteIn()).then((r) => { done = true; return r; });
      await new Promise((r) => setTimeout(r, 700)); expect(done).toBe(false);          // blocked behind the outcome lock, not just its own row
      release(); await tx; const r = await p; expect(r.promoted).toBe(true);
    } finally { await Promise.all([holder.$disconnect(), worker.$disconnect()]); }
  }, 60000);

  it("the sibling of a promoted candidate cannot be admitted or promoted afterwards (ordering, not just concurrency)", async () => {
    const s = await eligibleBridge(); const b = await sibling(s);
    expect((await promoteLearningCandidate(db as any, ws, s.candidateId, promoteIn())).promoted).toBe(true);
    expect((await promoteLearningCandidate(db as any, ws, b, promoteIn())).promoted).toBe(false);
    expect((await admit(b)).admitted).toBe(false);
    expect((await admit(s.candidateId)).admitted).toBe(true);                         // the promoted candidate itself is not its own sibling
  });

  // ── Decisive-evidence locking (owner review of #768): evidence may not change between a decision's preflight and its commit ─────────────
  /** Parks the outcome advisory lock on its own connection until released: the next promotion/admission of that outcome waits at its commit transaction. */
  async function holdOutcome(holder: any, candidateId: string) {
    const c = (await db.controlledLearningCandidate.findUnique({ where: { id: candidateId }, select: { businessId: true, sourceActionId: true, sourceOutcomeId: true } }))!;
    let release!: () => void; const gate = new Promise<void>((r) => { release = r; });
    let locked!: () => void; const gotLock = new Promise<void>((r) => { locked = r; });
    const tx = holder.$transaction(async (t: any) => { await lockOutcome(t, outcomeLockKey(ws, c.businessId, c.sourceActionId, c.sourceOutcomeId)); locked(); await gate; }, { timeout: 120000 });
    await gotLock;
    return async () => { release(); await tx; };
  }
  async function waitUntilBlocked(probe: any) {
    for (let i = 0; i < 300; i++) {
      const r = (await probe.$queryRaw`SELECT count(*)::int AS n FROM pg_locks WHERE locktype = 'advisory' AND NOT granted`) as { n: number }[];
      if (r[0].n > 0) return;
      await new Promise((res) => setTimeout(res, 50));
    }
    throw new Error("the operation never parked at the outcome lock");
  }
  /** Runs op (a promotion/admission on its own connection) up to its commit transaction, commits `change` on another connection, then lets op continue. */
  async function raceEvidenceChange<T>(candidateId: string, op: (c: any) => Promise<T>, change: () => Promise<void>): Promise<T> {
    const [holder, worker, probe] = [indep(), indep(), indep()];
    try {
      const releaseLock = await holdOutcome(holder, candidateId);
      const pending = op(worker);
      await waitUntilBlocked(probe);
      await change();
      await releaseLock();
      return await pending;
    } finally { await Promise.all([holder.$disconnect(), worker.$disconnect(), probe.$disconnect()]); }
  }
  const effectiveCount = async (candidateId: string) => ({
    promoted: await db.controlledLearningCandidate.count({ where: { id: candidateId, promotionLocked: true } }),
    admitted: await db.controlledLearningAdmission.count({ where: { workspaceId: ws, candidateId } }),
  });
  const withdrawProof = (s: { proofId: string }) => async () => { await db.proof.update({ where: { id: s.proofId }, data: { status: "DISPUTED" } as any }); };
  const correctQuality = (s: { outcomeId: string; proofId: string }) => async () => {
    const head = await db.outcomeLearningFact.findFirst({ where: { workspaceId: ws, outcomeId: s.outcomeId, factKey: "QUALITY" } as any, orderBy: { createdAt: "desc" } });
    await att(s.outcomeId, s.proofId, "QUALITY", "POOR", attester, { supersedesId: (head as any).id });
  };
  const rejectReview = (s: { candidateId: string }) => async () => { await new Promise((r) => setTimeout(r, 20)); await review(s.candidateId, "REJECTED"); };
  const reVerify = (s: { outcomeId: string }) => async () => { await db.ownerActionOutcome.update({ where: { id: s.outcomeId }, data: { verifiedAt: later(20) } }); };

  describe("admission cannot commit against evidence that changed after its preflight", () => {
    const cases: Array<[string, (s: any) => () => Promise<void>]> = [
      ["a review REJECTED after the preflight (approval change)", rejectReview],
      ["a proof disputed after the preflight (verification withdrawn)", withdrawProof],
      ["an attested fact corrected after the preflight (stale approval)", correctQuality],
      ["the outcome re-verified after the preflight (observation window restarts)", reVerify],
    ];
    for (const [label, change] of cases) {
      it(label, async () => {
        const s = await eligibleBridge();
        const r = await raceEvidenceChange(s.candidateId, (c) => admitCandidate(c, input(s.candidateId, later(40))), change(s));
        expect(r.admitted).toBe(false);
        expect((await effectiveCount(s.candidateId)).admitted).toBe(0);
      }, 60000);
    }
    it("control: with no change in the window the same admission commits", async () => {
      const s = await eligibleBridge();
      const r = await raceEvidenceChange(s.candidateId, (c) => admitCandidate(c, input(s.candidateId, later(40))), async () => undefined);
      expect(r.admitted).toBe(true);
    }, 60000);
  });

  describe("promotion cannot commit against evidence that changed after its preflight", () => {
    const cases: Array<[string, (s: any) => () => Promise<void>]> = [
      ["a review REJECTED after the preflight (approval change)", rejectReview],
      ["a proof disputed after the preflight (verification withdrawn)", withdrawProof],
      ["an attested fact corrected after the preflight (stale approval)", correctQuality],
    ];
    for (const [label, change] of cases) {
      it(label, async () => {
        const s = await eligibleBridge();
        const r = await raceEvidenceChange(s.candidateId, (c) => promoteLearningCandidate(c, ws, s.candidateId, promoteIn()), change(s));
        expect(r.promoted).toBe(false);
        expect((await effectiveCount(s.candidateId)).promoted).toBe(0);
      }, 60000);
    }
    it("control: with no change in the window the same promotion commits", async () => {
      const s = await eligibleBridge();
      const r = await raceEvidenceChange(s.candidateId, (c) => promoteLearningCandidate(c, ws, s.candidateId, promoteIn()), async () => undefined);
      expect(r.promoted).toBe(true);
    }, 60000);
  });

  describe("reconciliation cannot mutate a candidate after promotion has committed", () => {
    /**
     * R reads the candidate while it is still unpromoted and computes a transition; a promotion that is already written but NOT yet committed
     * (held by another connection) then commits before R's write can proceed. Pure database locking: R waits on the promotion's row lock.
     */
    async function reconcileRacingPromotion(s: { candidateId: string }) {
      const holder = indep(); const probe = indep();
      try {
        let release!: () => void; const gate = new Promise<void>((r) => { release = r; });
        let written!: () => void; const gotWrite = new Promise<void>((r) => { written = r; });
        const promotion = holder.$transaction(async (tx: any) => {
          const res = await tx.controlledLearningCandidate.updateMany({ where: { id: s.candidateId, promotionLocked: false }, data: { promotionLocked: true, promotedAt: new Date(), humanReviewed: true, reviewerId: verifier } });
          expect(res.count).toBe(1);
          await tx.controlledLearningCandidateAuditEntry.create({ data: { workspaceId: ws, candidateId: s.candidateId, action: "PROMOTED", actorId: verifier, detail: "promotion committed", timestamp: new Date() } });
          written(); await gate;
        }, { timeout: 120000 });
        await gotWrite;
        const pending = reconcileCandidateEligibility(ws, verifier, s.candidateId).then((v) => ({ ok: true as const, v }), (e) => ({ ok: false as const, e }));
        for (let i = 0; i < 300; i++) {                                       // R has read promotionLocked = false and is now waiting on the promotion's row lock
          const r = (await probe.$queryRaw`SELECT count(*)::int AS n FROM pg_stat_activity WHERE wait_event_type = 'Lock' AND datname = current_database()`) as { n: number }[];
          if (r[0].n > 0) break;
          if (i === 299) throw new Error("reconciliation never waited on the promotion's row lock");
          await new Promise((res) => setTimeout(res, 50));
        }
        release(); await promotion;                                           // the promotion commits
        return await pending;
      } finally { await Promise.all([holder.$disconnect(), probe.$disconnect()]); }
    }

    it("a demotion computed before the promotion committed does not rewrite the promoted record", async () => {
      const s = await eligibleBridge();
      await db.proof.update({ where: { id: s.proofId }, data: { status: "DISPUTED" } as any });     // R will compute ELIGIBLE -> INELIGIBLE
      const out = await reconcileRacingPromotion(s);
      const after = (await db.controlledLearningCandidate.findUnique({ where: { id: s.candidateId } })) as any;
      expect(after.promotionLocked).toBe(true);
      expect(after.eligibilityStatus).toBe("LEARNING_ELIGIBLE_HUMAN_REVIEWED");                       // the promoted record is untouched
      expect(await db.controlledLearningCandidateAuditEntry.count({ where: { workspaceId: ws, candidateId: s.candidateId, action: "ELIGIBILITY_TRANSITION" } })).toBe(1);   // only the pre-promotion transition
      if (out.ok) expect(out.v.changed).toBe(false);
    }, 60000);

    it("a promotion-direction transition computed before the promotion committed does not rewrite the promoted record", async () => {
      const s = await seed(); await attestAll(s); await review(s.candidateId, "APPROVED");
      await db.controlledLearningCandidate.update({ where: { id: s.candidateId }, data: { eligibilityStatus: "LEARNING_ELIGIBLE_VERIFIED_OUTCOME" } });   // promotable; R will compute -> HUMAN_REVIEWED
      const out = await reconcileRacingPromotion(s);
      const after = (await db.controlledLearningCandidate.findUnique({ where: { id: s.candidateId } })) as any;
      expect(after.promotionLocked).toBe(true);
      expect(after.eligibilityStatus).toBe("LEARNING_ELIGIBLE_VERIFIED_OUTCOME");
      expect(await db.controlledLearningCandidateAuditEntry.count({ where: { workspaceId: ws, candidateId: s.candidateId, action: "ELIGIBILITY_TRANSITION" } })).toBe(0);
      if (out.ok) expect(out.v.changed).toBe(false);
    }, 60000);
  });

  // ── Writers of insert-only decisive evidence are ordered against a decision that is already past its locked read ─────────────────────────
  /** Runs `decide` on its own connection, holds it inside its commit transaction (after every locked read) and fires `writer` meanwhile; returns the completion order. */
  async function writerDuringCommit<T>(sleeper: (fn: () => Promise<any>) => Promise<any>, decide: (c: any) => Promise<T>, writer: () => Promise<unknown>) {
    const [worker, probe] = [indep(), indep()];
    try {
      return await sleeper(async () => {
        let decisionDoneAt = 0; let writerDoneAt = 0;
        const pending = decide(worker).then((r) => { decisionDoneAt = Date.now(); return r; });
        for (let i = 0; i < 300; i++) {                                            // the decision is now sleeping inside its commit transaction
          const r = (await probe.$queryRaw`SELECT count(*)::int AS n FROM pg_stat_activity WHERE wait_event = 'PgSleep' AND datname = current_database()`) as { n: number }[];
          if (r[0].n > 0) break;
          if (i === 299) throw new Error("the decision never reached its commit statement");
          await new Promise((res) => setTimeout(res, 20));
        }
        const w = writer().then(() => { writerDoneAt = Date.now(); });
        const result = await pending; await w;
        return { result, decisionDoneAt, writerDoneAt };
      });
    } finally { await Promise.all([worker.$disconnect(), probe.$disconnect()]); }
  }
  const complaint = (s: { proofId: string }, severity = "HIGH") => () => recordOperationalEvent({ workspaceId: ws, actorId: verifier, eventType: "COMPLAINT", category: "QUALITY_COMPLAINT", relatedProofId: s.proofId, severity, description: "customer complaint on the completed work" } as any);
  const systemTrailEvent = (s: { taskId: string }) => () => emitAuditEvent({ workspaceId: ws, eventName: "owner.process_execution_task_progress_recorded", actorType: "system", entityType: "process_execution_task", entityId: s.taskId, payload: {}, visibility: "internal" });
  const linkNewProof = (s: { taskId: string }) => async () => {
    const id = randomUUID(); await db.proof.create({ data: { id, workspaceId: ws, proofType: "document", status: "DISPUTED", updatedAt: new Date() } as any });
    const taskKey = ((await db.processExecutionTask.findUnique({ where: { id: s.taskId }, select: { taskKey: true } })) as any).taskKey;
    await linkProofToProcessTask(ws, verifier, id, taskKey);
  };
  const attestLate = (s: { outcomeId: string; proofId: string }) => async () => {
    const head = await db.outcomeLearningFact.findFirst({ where: { workspaceId: ws, outcomeId: s.outcomeId, factKey: "QUALITY" } as any, orderBy: { createdAt: "desc" } });
    await att(s.outcomeId, s.proofId, "QUALITY", "POOR", attester, { supersedesId: (head as any).id });
  };
  const writers: Array<[string, (s: any) => () => Promise<unknown>]> = [
    ["a complaint event recorded", complaint],
    ["a non-user audit-trail event on the task", systemTrailEvent],
    ["a proof newly linked to the task", linkNewProof],
    ["an attested fact corrected", attestLate],
  ];
  describe("a decision that already passed its locked read is ordered strictly before any writer of decisive evidence", () => {
    for (const [label, mk] of writers) {
      it(`admission: ${label}`, async () => {
        const s = await eligibleBridge();
        const o = await writerDuringCommit(SLEEP_ON_ADMIT, (c) => admitCandidate(c, input(s.candidateId, later(40))), mk(s));
        expect((o.result as any).admitted).toBe(true);                       // valid when ordered: nothing decisive had committed
        expect(o.writerDoneAt).toBeGreaterThanOrEqual(o.decisionDoneAt);     // the writer could only commit after the decision did
      }, 60000);
      it(`promotion: ${label}`, async () => {
        const s = await eligibleBridge();
        const o = await writerDuringCommit(SLEEP_ON_PROMOTE, (c) => promoteLearningCandidate(c, ws, s.candidateId, promoteIn()), mk(s));
        expect((o.result as any).promoted).toBe(true);
        expect(o.writerDoneAt).toBeGreaterThanOrEqual(o.decisionDoneAt);
      }, 60000);
    }
    it("and the same events committed BEFORE the locked read refuse the decision (complaint, trail event, linked proof)", async () => {
      for (const mk of [complaint, systemTrailEvent, linkNewProof]) {
        const s = await eligibleBridge();
        const r = await raceEvidenceChange(s.candidateId, (c) => admitCandidate(c, input(s.candidateId, later(40))), mk(s));
        expect((r as any).admitted).toBe(false);
      }
    }, 120000);
  });
});
