/**
 * OutcomeLearningFact — append-only positive learning-gate facts + eligibility reassessment — real PostgreSQL (throwaway DB only).
 * Run: TEST_WITH_DB=true npx vitest run src/__tests__/owner-mode/outcome-learning-fact.db.test.ts
 */
/* eslint-disable @typescript-eslint/no-explicit-any */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { randomUUID } from "crypto";
import { db } from "@/lib/db";
import { SHOULD_RUN_DB_TESTS } from "@/__tests__/test-helpers/db-test-gate";
import { determineAndCreateLearningCandidate } from "@/services/owner-mode/owner-outcome-verification.service";
import { attestOutcomeFact, currentOutcomeFacts, reassessLearningEligibility, reconcileCandidateEligibility } from "@/services/owner-mode/outcome-learning-fact.service";
import { admitCandidate } from "@/services/controlled-learning-admission.service";
import { emitAuditEvent } from "@/infra/audit";
import { recoverProcessLearningFacts } from "@/services/owner-mode/process-learning-facts.service";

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
const admit = (candidateId: string) => admitCandidate(db as any, { workspaceId: ws, candidateId, admittedBy: verifier, admittedAt: later(60), sourceLabel: "SYNTHETIC_ONLY_CANDIDATE", evidenceOrigin: "owner_manual_entry", admissionNotes: "n" });

describe.skipIf(!SHOULD_RUN_DB_TESTS)("[db] OutcomeLearningFact + governed eligibility lifecycle", () => {
  // NONE needs the running build to be the commit at which the AI mutation boundary was attested.
  const savedEnv = { sha: process.env.VERCEL_GIT_COMMIT_SHA, att: process.env.AI_BOUNDARY_ATTESTED_SHA };
  afterAll(() => { process.env.VERCEL_GIT_COMMIT_SHA = savedEnv.sha; process.env.AI_BOUNDARY_ATTESTED_SHA = savedEnv.att; if (savedEnv.sha === undefined) delete process.env.VERCEL_GIT_COMMIT_SHA; if (savedEnv.att === undefined) delete process.env.AI_BOUNDARY_ATTESTED_SHA; });
  beforeAll(async () => {
    process.env.VERCEL_GIT_COMMIT_SHA = "a".repeat(40); process.env.AI_BOUNDARY_ATTESTED_SHA = "a".repeat(40);
    for (const id of [completer, verifier, attester]) await db.user.upsert({ where: { id }, update: {}, create: { id, email: `of-${id}@test.local`, name: "OF", isActive: true, updatedAt: new Date() } });
    for (const id of [ws, otherWs]) await db.clientAccount.upsert({ where: { id }, update: {}, create: { id, name: `OF ${id}`, status: "active", visibility: "internal", updatedAt: new Date() } });
    businessId = (await db.ownerBusiness.create({ data: { id: randomUUID(), workspaceId: ws, name: "OF", businessType: "generic_local_service", createdBy: completer } })).id;
  });

  it("candidate -> evidence -> review -> reassessment -> admission: every gate fact is sourced, nothing is defaulted, admission follows the transition", async () => {
    const s = await seed();
    expect(await status(s.candidateId)).toBe("LEARNING_INELIGIBLE_UNVERIFIED");
    const none = await reassessLearningEligibility(ws, verifier, s.candidateId);
    expect((none as any).unprovenFacts).toEqual(expect.arrayContaining(["implementationQuality", "attributionStatus", "profitImpact"]));
    expect((none as any).unprovenFacts).not.toContain("aiMutationStatus"); // positively derived from the all-user audit trail
    await attestAll(s);
    expect((await reconcileCandidateEligibility(ws, verifier, s.candidateId)).changed).toBe(false); // no approved review yet
    await review(s.candidateId, "APPROVED");
    const t = await reconcileCandidateEligibility(ws, verifier, s.candidateId);
    expect(t).toMatchObject({ from: "LEARNING_INELIGIBLE_UNVERIFIED", to: "LEARNING_ELIGIBLE_HUMAN_REVIEWED", changed: true });
    expect(await db.controlledLearningCandidateAuditEntry.count({ where: { workspaceId: ws, candidateId: s.candidateId, action: "ELIGIBILITY_TRANSITION" } })).toBe(1);
    await db.controlledLearningCandidate.update({ where: { id: s.candidateId }, data: { outcomeRecordedAt: new Date() } });
    const r = await admit(s.candidateId);
    expect(r.violations).toEqual([]);
    expect(r.admitted).toBe(true);
  });

  it("unknown stays unknown: no user-actor trail => AI-mutation fact unproven; an unauthorised AI ledger row => ATTEMPTED blocks", async () => {
    const a = await seed(false);
    await attestAll(a);
    await review(a.candidateId, "APPROVED");
    expect(((await reassessLearningEligibility(ws, verifier, a.candidateId)) as any).unprovenFacts).toEqual(["aiMutationStatus"]);
    expect((await reconcileCandidateEligibility(ws, verifier, a.candidateId)).changed).toBe(false);
    const b = await seed();
    await attestAll(b);
    await review(b.candidateId, "APPROVED");
    await emitAuditEvent({ workspaceId: ws, eventName: "ai.call_recorded", actorType: "system", entityType: "ai_call", correlationId: randomUUID(), payload: { outcome_id: b.outcomeId, validator_result: "REJECTED_UNAUTHORIZED_ACTION" }, visibility: "internal" });
    const v = (await reassessLearningEligibility(ws, verifier, b.candidateId)) as any;
    expect(v.ok).toBe(true);
    expect(v.verdict).toBe("BLOCKED_AI_MUTATION_ATTEMPT");
    expect((await reconcileCandidateEligibility(ws, verifier, b.candidateId)).changed).toBe(false);
  });

  it("a broken audit-chain link inside the task window makes AI-mutation provenance unknown (human-authored events alone are not proof)", async () => {
    const t = await seed();
    await attestAll(t);
    await review(t.candidateId, "APPROVED");
    expect(((await reassessLearningEligibility(ws, verifier, t.candidateId)) as any).unprovenFacts ?? []).not.toContain("aiMutationStatus");
    const last = await db.auditEvent.findFirst({ where: { workspaceId: ws }, orderBy: [{ occurredAt: "desc" }, { id: "desc" }], select: { id: true } });
    await db.$executeRawUnsafe(`UPDATE audit_events SET previous_hash = 'tampered' WHERE id = '${last!.id}'`);
    expect(((await reassessLearningEligibility(ws, verifier, t.candidateId)) as any).unprovenFacts).toContain("aiMutationStatus");
  });

  it("subsequent rejection supersedes an earlier approval: demoted, and admission reads the LATEST review", async () => {
    const s = await seed();
    await attestAll(s);
    await review(s.candidateId, "APPROVED", new Date(Date.now() + 1000));
    await reconcileCandidateEligibility(ws, verifier, s.candidateId);
    expect(await status(s.candidateId)).toBe("LEARNING_ELIGIBLE_HUMAN_REVIEWED");
    await review(s.candidateId, "REJECTED", new Date(Date.now() + 5000));
    await db.controlledLearningCandidate.update({ where: { id: s.candidateId }, data: { outcomeRecordedAt: new Date() } });
    // even before reconcile runs elsewhere, admission reconciles first and then enforces the latest review
    const r = await admit(s.candidateId);
    expect(r.admitted).toBe(false);
    expect(await status(s.candidateId)).toBe("LEARNING_INELIGIBLE_UNVERIFIED");
  });

  it("withdrawn evidence and stale approval: a disputed proof or a correction made after approval demotes the candidate", async () => {
    const s = await seed();
    await attestAll(s);
    await review(s.candidateId, "APPROVED"); // reviewed after the attestations => fresh
    await reconcileCandidateEligibility(ws, verifier, s.candidateId);
    expect(await status(s.candidateId)).toBe("LEARNING_ELIGIBLE_HUMAN_REVIEWED");
    await db.proof.update({ where: { id: s.proofId }, data: { status: "DISPUTED" } as any });
    expect((await reconcileCandidateEligibility(ws, verifier, s.candidateId)).to).toBe("LEARNING_INELIGIBLE_UNVERIFIED");
    await db.proof.update({ where: { id: s.proofId }, data: { status: "ACCEPTED" } as any });
    expect((await reconcileCandidateEligibility(ws, verifier, s.candidateId)).to).toBe("LEARNING_ELIGIBLE_HUMAN_REVIEWED");
    const head = (await currentOutcomeFacts(ws, s.outcomeId)).find((h) => h.factKey === "QUALITY")!;
    await att(s.outcomeId, s.proofId, "QUALITY", "ACCEPTABLE", attester, { supersedesId: head.id }); // correction after the review => approval is stale
    expect((await reconcileCandidateEligibility(ws, verifier, s.candidateId)).to).toBe("LEARNING_INELIGIBLE_UNVERIFIED");
  });

  it("concurrent change: a transition racing another loses with a conflict instead of overwriting", async () => {
    const s = await seed();
    await attestAll(s);
    await review(s.candidateId, "APPROVED");
    const results = await Promise.allSettled([reconcileCandidateEligibility(ws, verifier, s.candidateId), reconcileCandidateEligibility(ws, verifier, s.candidateId)]);
    expect(results.filter((r) => r.status === "fulfilled" && (r.value as any).changed).length).toBe(1);
    expect(await status(s.candidateId)).toBe("LEARNING_ELIGIBLE_HUMAN_REVIEWED");
  });

  it("evidence is real and scoped: free text, another task's/workspace's proof, a non-accepted proof and a human MEASURED claim are all refused", async () => {
    const s = await seed();
    const other = await seed();
    await expect(attestOutcomeFact(ws, attester, s.outcomeId, { factKey: "QUALITY", value: "POOR", evidenceRef: "doc:invoice" } as any)).rejects.toThrow();
    await expect(att(s.outcomeId, other.proofId, "QUALITY", "HIGH_QUALITY")).rejects.toThrow(/ACCEPTED proof linked/);
    await expect(att(s.outcomeId, randomUUID(), "QUALITY", "HIGH_QUALITY")).rejects.toThrow(/ACCEPTED proof linked/);
    await db.proof.update({ where: { id: s.proofId }, data: { status: "PENDING" } as any });
    await expect(att(s.outcomeId, s.proofId, "QUALITY", "HIGH_QUALITY")).rejects.toThrow(/ACCEPTED proof linked/);
    const { attestOutcomeFactSchema } = await import("@/services/owner-mode/outcome-learning-fact.service");
    expect(attestOutcomeFactSchema.safeParse({ factKey: "PROFIT_CONFIDENCE", value: "MEASURED", evidenceRef: `proof:${s.proofId}` }).success).toBe(false);
  });

  it("independence: the executor and the actor who recorded the outcome are SELF_ATTESTED, an unknown executor is UNKNOWN; self-attested favourable facts never reach the gate", async () => {
    const s = await seed();
    expect((await att(s.outcomeId, s.proofId, "QUALITY", "HIGH_QUALITY", completer)).provenance).toBe("SELF_ATTESTED");
    expect((await att(s.outcomeId, s.proofId, "ATTRIBUTION", "CONFLICTED", completer)).provenance).toBe("SELF_ATTESTED");
    const facts = await recoverProcessLearningFacts(ws, { id: s.taskId, requiredEvidence: [], outcomeId: s.outcomeId }, { externalEventFlag: false });
    expect(facts.implementationQuality).toBeNull();
    expect(facts.attributionStatus).toBe("CONFLICTED");
    const recorder = randomUUID();
    await db.user.create({ data: { id: recorder, email: `rec-${recorder}@test.local`, name: "R", isActive: true, updatedAt: new Date() } });
    await emitAuditEvent({ workspaceId: ws, eventName: "owner.process_execution_outcome_recorded", actorId: recorder, actorType: "user", entityType: "process_execution_task", entityId: s.taskId, payload: {}, visibility: "internal" });
    expect((await att(s.outcomeId, s.proofId, "PROFIT_CONFIDENCE", "ESTIMATED_FROM_OWNER_INPUT", recorder)).provenance).toBe("SELF_ATTESTED");
    await db.processExecutionTask.update({ where: { id: s.taskId }, data: { completedByUserId: null } });
    const u = await seed();
    await db.processExecutionTask.update({ where: { id: u.taskId }, data: { completedByUserId: null } });
    expect((await att(u.outcomeId, u.proofId, "QUALITY", "HIGH_QUALITY")).provenance).toBe("UNKNOWN");
  });

  it("task scope: a family without businessId uses the business the outcome was recorded against only if it is a real business of the workspace", async () => {
    const s = await seed();
    await db.processExecutionTask.update({ where: { id: s.taskId }, data: { businessId: null } });
    const ok = await att(s.outcomeId, s.proofId, "QUALITY", "ACCEPTABLE");
    expect((await db.outcomeLearningFact.findUnique({ where: { id: ok.id } }) as any).businessId).toBe(businessId);
    const bad = await seed();
    await db.processExecutionTask.update({ where: { id: bad.taskId }, data: { businessId: null } });
    await db.ownerActionOutcome.update({ where: { id: bad.outcomeId }, data: { businessId: randomUUID() } });
    await expect(att(bad.outcomeId, bad.proofId, "QUALITY", "ACCEPTABLE")).rejects.toThrow(/scope/);
  });

  it("append-only: UPDATE/DELETE blocked; correction supersedes the head; stale head conflicts; tenant isolation holds", async () => {
    const s = await seed();
    const first = await att(s.outcomeId, s.proofId, "QUALITY", "ACCEPTABLE");
    await expect(db.$executeRawUnsafe(`UPDATE outcome_learning_facts SET value='POOR' WHERE id='${first.id}'::uuid`)).rejects.toThrow(/append-only/);
    await expect(db.$executeRawUnsafe(`DELETE FROM outcome_learning_facts WHERE id='${first.id}'::uuid`)).rejects.toThrow(/append-only/);
    await expect(att(s.outcomeId, s.proofId, "QUALITY", "POOR")).rejects.toThrow(/head changed/);
    const second = await att(s.outcomeId, s.proofId, "QUALITY", "POOR", attester, { supersedesId: first.id });
    expect((await currentOutcomeFacts(ws, s.outcomeId)).map((h) => h.id)).toEqual([second.id]);
    expect(await db.outcomeLearningFact.count({ where: { workspaceId: ws, outcomeId: s.outcomeId } })).toBe(2);
    await expect(attestOutcomeFact(otherWs, attester, s.outcomeId, { factKey: "QUALITY", value: "POOR", evidenceRef: `proof:${s.proofId}` } as any)).rejects.toThrow(/not found/i);
    expect(await currentOutcomeFacts(otherWs, s.outcomeId)).toEqual([]);
  });
});
