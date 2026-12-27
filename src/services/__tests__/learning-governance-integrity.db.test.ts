import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { randomUUID } from "crypto";
import { db } from "@/lib/db";
import { SHOULD_RUN_DB_TESTS } from "@/__tests__/test-helpers/db-test-gate";
import { BusinessScopeError } from "@/services/owner-mode/business-scope";
import { listLearningCandidatesForWorkspace, createLearningCandidate } from "@/services/controlled-learning-candidate.service";
import { createReview, listReviewsForCandidate } from "@/services/controlled-learning-review.service";
import { recordRollbackEvent } from "@/services/controlled-learning-rollback.service";
import { admitCandidate } from "@/services/controlled-learning-admission.service";

/**
 * Learning governance integrity on a REAL (disposable, loopback) database. Engineering evidence only: not hosted,
 * not production, and not a statement about learning quality.
 *
 *  1. selected-business listing is validated server-side (a business of another workspace is refused, not "empty")
 *  2. candidate creation refuses a business outside the workspace and records the authenticated submitter
 *  3. review independence is derived from verified identities (SELF / INDEPENDENT / UNKNOWN), never asserted
 *  4. a rollback and its audit entry commit together; an audit failure leaves no rollback behind
 *  5. rollback is authoritative: a rolled-back candidate cannot be admitted (control: an un-rolled-back one is not
 *     blocked by that guard)
 */
describe.skipIf(!SHOULD_RUN_DB_TESTS)("[db] learning governance integrity", () => {
  const stamp = randomUUID();
  const wsA = randomUUID(), wsB = randomUUID();
  const bizA1 = randomUUID(), bizA2 = randomUUID(), bizB1 = randomUUID();
  const sole = randomUUID(), other = randomUUID();

  async function business(id: string, workspaceId: string) {
    await db.ownerBusiness.create({ data: { id, workspaceId, name: `Biz ${id.slice(0, 4)} ${stamp}`, businessType: "generic_local_service", currency: "USD", isActive: true, isFixtureBusiness: false, createdBy: sole } });
  }
  async function rawCandidate(workspaceId: string, businessId: string, key: string): Promise<string> {
    return (await db.controlledLearningCandidate.create({
      data: { workspaceId, businessId, sourceOwnerDecisionId: randomUUID(), sourceActionId: randomUUID(), sourceOutcomeId: randomUUID(),
        eligibilityStatus: "LEARNING_ELIGIBLE_VERIFIED_OUTCOME", rejectionReasons: "[]", evidenceSourceType: "owner_manual_entry",
        evidenceSummary: `gov ${key} ${stamp}`, auditFingerprint: `fp-${key}-${stamp}`, metadata: "{}", updatedAt: new Date() },
      select: { id: true },
    })).id;
  }
  function classificationFor(workspaceId: string) {
    const r = { ownerDecisionId: randomUUID(), ownerDecisionVerdict: "approved" as const, ownerDecisionWorkspaceId: workspaceId, actionId: randomUUID(), actionWasTaken: true, actionWorkspaceId: workspaceId,
      outcomeId: randomUUID(), outcomeWindowElapsed: true, outcomeWorkspaceId: workspaceId, humanApprovedBy: sole, humanApprovedAt: new Date().toISOString(), humanReviewWorkspaceId: workspaceId };
    return { workspaceId, sourceLabel: "HUMAN_VERIFIED_CANDIDATE" as const, evidenceOrigin: "owner_manual_entry" as const, publicSourceFullTextVerified: false,
      originatingWorkspaceId: workspaceId, involvesSafetyRelatedFailure: false, hasConflictingEvidence: false, candidateRecord: r };
  }

  beforeAll(async () => {
    await db.clientAccount.create({ data: { id: wsA, name: `Gov A ${stamp}`, updatedAt: new Date() } });
    await db.clientAccount.create({ data: { id: wsB, name: `Gov B ${stamp}`, updatedAt: new Date() } });
    await business(bizA1, wsA); await business(bizA2, wsA); await business(bizB1, wsB);
  });
  afterAll(async () => {
    const ws = [wsA, wsB];
    await db.controlledLearningRollbackEvent.deleteMany({ where: { workspaceId: { in: ws } } });
    await db.controlledLearningReview.deleteMany({ where: { workspaceId: { in: ws } } });
    await db.controlledLearningCandidateAuditEntry.deleteMany({ where: { workspaceId: { in: ws } } });
    await db.controlledLearningAdmission.deleteMany({ where: { workspaceId: { in: ws } } });
    await db.controlledLearningCandidate.deleteMany({ where: { workspaceId: { in: ws } } });
    await db.ownerBusiness.deleteMany({ where: { workspaceId: { in: ws } } });
    await db.clientAccount.deleteMany({ where: { id: { in: ws } } });
  });

  it("selected-business list returns only that business; all-businesses (no filter) spans the workspace", async () => {
    const c1 = await rawCandidate(wsA, bizA1, "l1"); const c2 = await rawCandidate(wsA, bizA2, "l2");
    const one = (await listLearningCandidatesForWorkspace(db as never, wsA, { businessId: bizA1 })) as Array<{ id: string }>;
    expect(one.map((c) => c.id)).toEqual([c1]);
    const all = (await listLearningCandidatesForWorkspace(db as never, wsA)) as Array<{ id: string }>;
    expect(all.map((c) => c.id)).toEqual(expect.arrayContaining([c1, c2]));
  });

  it("a business of another workspace, or an unknown one, is refused (not returned as an empty list)", async () => {
    await expect(listLearningCandidatesForWorkspace(db as never, wsA, { businessId: bizB1 })).rejects.toBeInstanceOf(BusinessScopeError);
    await expect(listLearningCandidatesForWorkspace(db as never, wsA, { businessId: randomUUID() })).rejects.toBeInstanceOf(BusinessScopeError);
  });

  it("create refuses a business outside the workspace (nothing written) and records the authenticated submitter", async () => {
    const before = await db.controlledLearningCandidate.count({ where: { workspaceId: wsA } });
    await expect(createLearningCandidate(db as never, { workspaceId: wsA, actorId: sole, businessId: bizB1, evidenceSummary: "x", classificationInput: classificationFor(wsA) })).rejects.toBeInstanceOf(BusinessScopeError);
    expect(await db.controlledLearningCandidate.count({ where: { workspaceId: wsA } })).toBe(before);
    const made = await createLearningCandidate(db as never, { workspaceId: wsA, actorId: sole, businessId: bizA1, evidenceSummary: "x", classificationInput: classificationFor(wsA) });
    const audit = await db.controlledLearningCandidateAuditEntry.findFirst({ where: { workspaceId: wsA, candidateId: made.id }, select: { actorId: true } });
    expect(audit?.actorId).toBe(sole);
  });

  it("review independence comes from verified identities: SELF for the submitter, INDEPENDENT for another actor, UNKNOWN when no submitter was recorded", async () => {
    const made = await createLearningCandidate(db as never, { workspaceId: wsA, actorId: sole, businessId: bizA1, evidenceSummary: "ind", classificationInput: classificationFor(wsA) });
    const self = await createReview(db as never, { workspaceId: wsA, candidateId: made.id, reviewerId: sole, decision: "APPROVED", reviewNotes: "n", reviewedAt: new Date() });
    const indep = await createReview(db as never, { workspaceId: wsA, candidateId: made.id, reviewerId: other, decision: "APPROVED", reviewNotes: "n", reviewedAt: new Date() });
    expect(self.independence).toBe("SELF");
    expect(indep.independence).toBe("INDEPENDENT");
    const listed = await listReviewsForCandidate(db as never, wsA, made.id);
    expect(Object.fromEntries(listed.map((r) => [r.reviewerId, r.independence]))).toEqual({ [sole]: "SELF", [other]: "INDEPENDENT" });
    const legacy = await rawCandidate(wsA, bizA1, "legacy"); // no submitter audit entry
    const unknown = await createReview(db as never, { workspaceId: wsA, candidateId: legacy, reviewerId: sole, decision: "DEFERRED", reviewNotes: "n", reviewedAt: new Date() });
    expect(unknown.independence).toBe("UNKNOWN");
  });

  it("a rollback and its audit entry are atomic: if the audit write fails, no rollback event remains", async () => {
    const id = await rawCandidate(wsA, bizA1, "atomic");
    const failingAudit = new Proxy(db as object, {
      get(target, prop, recv) {
        if (prop === "$transaction") {
          return (fn: (tx: unknown) => Promise<unknown>) => (db as any).$transaction((tx: any) => fn(new Proxy(tx, { get(t, p, r) { return p === "controlledLearningCandidateAuditEntry" ? { create: async () => { throw new Error("audit store unavailable"); } } : Reflect.get(t, p, r); } })));
        }
        return Reflect.get(target, prop, recv);
      },
    });
    await expect(recordRollbackEvent(failingAudit as never, { workspaceId: wsA, candidateId: id, rolledBackBy: sole, rolledBackAt: new Date(), rollbackReason: "harm", rollbackCode: "HARM_DETECTED" })).rejects.toThrow(/audit store unavailable/);
    expect(await db.controlledLearningRollbackEvent.count({ where: { workspaceId: wsA, candidateId: id } })).toBe(0);
    const ok = await recordRollbackEvent(db as never, { workspaceId: wsA, candidateId: id, rolledBackBy: sole, rolledBackAt: new Date(), rollbackReason: "harm", rollbackCode: "HARM_DETECTED" });
    expect(ok.recorded).toBe(true);
    expect(await db.controlledLearningCandidateAuditEntry.count({ where: { workspaceId: wsA, candidateId: id, action: "ROLLBACK_HARM_DETECTED" } })).toBe(1);
  });

  it("rollback is authoritative: a rolled-back candidate cannot be admitted; an un-rolled-back one is not stopped by that guard", async () => {
    const rolled = await rawCandidate(wsA, bizA1, "rolled"); const clean = await rawCandidate(wsA, bizA1, "clean");
    await recordRollbackEvent(db as never, { workspaceId: wsA, candidateId: rolled, rolledBackBy: sole, rolledBackAt: new Date(), rollbackReason: "harm", rollbackCode: "POLICY_VIOLATION" });
    const input = (candidateId: string) => ({ workspaceId: wsA, candidateId, admittedBy: sole, admittedAt: new Date(), sourceLabel: "HUMAN_VERIFIED_CANDIDATE", evidenceOrigin: "owner_manual_entry", admissionNotes: "n" });
    const blocked = await admitCandidate(db as never, input(rolled) as never);
    expect(blocked.admitted).toBe(false);
    expect(blocked.violations?.join(" ")).toMatch(/rolled back/i);
    const other_ = await admitCandidate(db as never, input(clean) as never);
    expect(other_.violations?.join(" ") ?? "").not.toMatch(/rolled back/i);
  });
});
