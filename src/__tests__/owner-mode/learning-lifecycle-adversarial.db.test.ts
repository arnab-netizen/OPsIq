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
});
