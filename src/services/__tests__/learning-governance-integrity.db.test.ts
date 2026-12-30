import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { randomUUID } from "crypto";
import { db } from "@/lib/db";
import { SHOULD_RUN_DB_TESTS } from "@/__tests__/test-helpers/db-test-gate";
import { BusinessScopeError } from "@/services/owner-mode/business-scope";
import { listLearningCandidatesForWorkspace, createLearningCandidate, promoteLearningCandidate } from "@/services/controlled-learning-candidate.service";
import { createReview, listReviewsForCandidate } from "@/services/controlled-learning-review.service";
import { recordRollbackEvent } from "@/services/controlled-learning-rollback.service";
import { lockCandidateRow } from "@/services/controlled-learning-candidate.service";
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

  /** A client whose candidate-audit-entry writes fail, both on the plain client and inside any transaction it opens. */
  function auditUnavailable() {
    const boom = { create: async () => { throw new Error("audit store unavailable"); } };
    return new Proxy(db as object, {
      get(target, prop, recv) {
        if (prop === "$transaction") return (fn: (tx: unknown) => Promise<unknown>) => db.$transaction((tx) => fn(new Proxy(tx as object, { get(t, p, r) { return p === "controlledLearningCandidateAuditEntry" ? boom : Reflect.get(t, p, r); } })));
        if (prop === "controlledLearningCandidateAuditEntry") return boom;
        return Reflect.get(target, prop, recv);
      },
    });
  }

  it("REPRODUCTION: candidate creation and its audit entry commit together - an audit failure leaves no candidate behind", async () => {
    const marker = `atomic-create ${randomUUID()}`;
    await expect(createLearningCandidate(auditUnavailable() as never, { workspaceId: wsA, actorId: sole, businessId: bizA1, evidenceSummary: marker, classificationInput: classificationFor(wsA) })).rejects.toThrow(/audit store unavailable/);
    expect(await db.controlledLearningCandidate.count({ where: { workspaceId: wsA, evidenceSummary: marker } })).toBe(0);
  });

  it("control: creation with a working audit store writes the candidate and exactly one audit entry", async () => {
    const marker = `atomic-create-ok ${randomUUID()}`;
    const made = await createLearningCandidate(db as never, { workspaceId: wsA, actorId: sole, businessId: bizA1, evidenceSummary: marker, classificationInput: classificationFor(wsA) });
    expect(await db.controlledLearningCandidate.count({ where: { id: made.id, evidenceSummary: marker } })).toBe(1);
    expect(await db.controlledLearningCandidateAuditEntry.count({ where: { candidateId: made.id } })).toBe(1);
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
          return (fn: (tx: unknown) => Promise<unknown>) => db.$transaction((tx) => fn(new Proxy(tx as object, { get(t, p, r) { return p === "controlledLearningCandidateAuditEntry" ? { create: async () => { throw new Error("audit store unavailable"); } } : Reflect.get(t, p, r); } })));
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

  // ── admission versus rollback: serialised on the candidate, on real PostgreSQL ───────────────────────────────
  // The shared `db` pool is max:1 by design, so interleavings need independent connections (one client per concurrent actor).
  describe("admission and rollback are serialised on the candidate", () => {
    type Client = InstanceType<typeof import("@/generated/prisma/client").PrismaClient>;
    const clients: Client[] = [];
    async function client(): Promise<Client> {
      const { PrismaClient } = await import("@/generated/prisma/client");
      const { PrismaPg } = await import("@prisma/adapter-pg");
      const c = new PrismaClient({ adapter: new PrismaPg({ connectionString: process.env.DATABASE_URL }) });
      clients.push(c); return c;
    }
    afterAll(async () => { await Promise.all(clients.map((c) => c.$disconnect())); });

    const admitInput = (candidateId: string) => ({ workspaceId: wsA, candidateId, admittedBy: sole, admittedAt: new Date(), sourceLabel: "HUMAN_VERIFIED_CANDIDATE", evidenceOrigin: "owner_manual_entry", admissionNotes: "n" });
    const rollbackInput = (candidateId: string) => ({ workspaceId: wsA, candidateId, rolledBackBy: sole, rolledBackAt: new Date(), rollbackReason: "harm", rollbackCode: "POLICY_VIOLATION" as const });
    /** A candidate that passes every admission guard: outcome window elapsed and an APPROVED review. */
    async function ready(key: string): Promise<string> {
      const id = await rawCandidate(wsA, bizA1, key);
      await db.controlledLearningCandidate.update({ where: { id }, data: { outcomeRecordedAt: new Date(Date.now() - 120 * 86_400_000) } as never });
      const r = await createReview(db as never, { workspaceId: wsA, candidateId: id, reviewerId: other, decision: "APPROVED", reviewNotes: "ok", reviewedAt: new Date() });
      expect(r.violations ?? []).toEqual([]);
      return id;
    }
    const settled = async (p: Promise<unknown>, ms: number) => Promise.race([p.then(() => true, () => true), new Promise<boolean>((r) => setTimeout(() => r(false), ms))]);
    /** Holds the candidate row lock (and runs `inside`) in its own transaction until released. */
    async function holdLock(c: Client, id: string, inside?: (tx: never) => Promise<void>) {
      let release!: () => void; const gate = new Promise<void>((r) => { release = r; });
      let locked!: () => void; const lockedP = new Promise<void>((r) => { locked = r; });
      const done = c.$transaction(async (tx) => { await lockCandidateRow(tx as never, wsA, id); if (inside) await inside(tx as never); locked(); await gate; }, { timeout: 30_000 });
      await lockedP;
      return { release: async () => { release(); await done; } };
    }

    it("control: a ready candidate is admitted (the fixture reaches the commit step)", async () => {
      const id = await ready("ctl");
      const r = await admitCandidate(await client() as never, admitInput(id) as never);
      expect(r.violations).toEqual([]); expect(r.admitted).toBe(true);
    });

    it("an admission waits for a rollback that is in flight, then refuses (it never commits against uncommitted rollback state)", async () => {
      const id = await ready("adm-wait");
      const [h, a, probe] = [await client(), await client(), await client()];
      const holder = await holdLock(h, id, async (tx: never) => {
        await (tx as Client).controlledLearningRollbackEvent.create({ data: { workspaceId: wsA, candidateId: id, rolledBackBy: sole, rolledBackAt: new Date(), rollbackReason: "harm", rollbackCode: "POLICY_VIOLATION" } });
      });
      // Control: another connection is responsive while the lock is held, so a blocked admission is the lock, not starvation.
      expect(await settled(probe.controlledLearningCandidate.count({ where: { workspaceId: wsA } }), 2000)).toBe(true);
      const admission = admitCandidate(a as never, admitInput(id) as never);
      expect(await settled(admission, 700)).toBe(false);
      await holder.release();
      const r = await admission;
      expect(r.admitted).toBe(false); expect(r.violations?.join(" ")).toMatch(/rolled back/i);
      expect(await db.controlledLearningAdmission.count({ where: { candidateId: id } })).toBe(0);
    });

    it("a rollback waits for an admission that is in flight (rollback takes the same candidate lock)", async () => {
      const id = await ready("rb-wait");
      const [h, r, probe] = [await client(), await client(), await client()];
      const holder = await holdLock(h, id);
      expect(await settled(probe.controlledLearningCandidate.count({ where: { workspaceId: wsA } }), 2000)).toBe(true);
      const rollback = recordRollbackEvent(r as never, rollbackInput(id) as never);
      expect(await settled(rollback, 700)).toBe(false);
      await holder.release();
      expect((await rollback).recorded).toBe(true);
    });

    it("REPRODUCTION: eligibility demoted under the candidate lock after the admission's pre-lock read - an admission must not be written with the stale ELIGIBLE status", async () => {
      const id = await ready("stale-elig");
      const [h, a, probe] = [await client(), await client(), await client()];
      // The holder demotes eligibility inside the lock, exactly as a concurrent invalidation of the evidence would, and commits on release.
      const holder = await holdLock(h, id, async (tx: never) => {
        await (tx as Client).controlledLearningCandidate.update({ where: { id }, data: { eligibilityStatus: "LEARNING_INELIGIBLE_UNVERIFIED" } as never });
      });
      expect(await settled(probe.controlledLearningCandidate.count({ where: { workspaceId: wsA } }), 2000)).toBe(true);
      // The admission reads the candidate outside the lock (still ELIGIBLE: the demotion is uncommitted), passes the eligibility guard, then blocks on the lock.
      const admission = admitCandidate(a as never, admitInput(id) as never);
      expect(await settled(admission, 700)).toBe(false);
      await holder.release();
      const r = await admission;
      const stored = await db.controlledLearningCandidate.findUnique({ where: { id }, select: { eligibilityStatus: true } });
      expect(stored?.eligibilityStatus).toBe("LEARNING_INELIGIBLE_UNVERIFIED");
      // Correct behaviour: the demotion committed first, so the admission is refused and no admission row exists.
      expect({ admitted: r.admitted, rows: await db.controlledLearningAdmission.count({ where: { candidateId: id } }) }).toEqual({ admitted: false, rows: 0 });
    });

    it("REPRODUCTION: eligibility demoted under the candidate lock after the promotion's pre-lock read - a promotion must not lock a candidate that is no longer eligible", async () => {
      const id = await rawCandidate(wsA, bizA1, "promote-stale");
      const [h, p, probe] = [await client(), await client(), await client()];
      const holder = await holdLock(h, id, async (tx: never) => {
        await (tx as Client).controlledLearningCandidate.update({ where: { id }, data: { eligibilityStatus: "LEARNING_INELIGIBLE_UNVERIFIED" } as never });
      });
      expect(await settled(probe.controlledLearningCandidate.count({ where: { workspaceId: wsA } }), 2000)).toBe(true);
      // The promotion reads the candidate outside the lock (still ELIGIBLE: the demotion is uncommitted), passes its eligibility check, then blocks on the lock.
      const promotion = promoteLearningCandidate(p as never, wsA, id, { approvedBy: sole, approvedAt: new Date().toISOString(), sourceLabel: "HUMAN_VERIFIED_CANDIDATE" });
      expect(await settled(promotion, 700)).toBe(false);
      await holder.release();
      const r = await promotion;
      const stored = await db.controlledLearningCandidate.findUnique({ where: { id }, select: { eligibilityStatus: true, promotionLocked: true } });
      expect(stored?.eligibilityStatus).toBe("LEARNING_INELIGIBLE_UNVERIFIED");
      // Correct behaviour: the demotion committed first, so the promotion is refused and the candidate is not locked as promoted.
      expect({ promoted: r.promoted, locked: stored?.promotionLocked }).toEqual({ promoted: false, locked: false });
    });

    it("control: a still-eligible candidate is promoted under the same lock ordering (the fixture reaches the commit step)", async () => {
      const id = await rawCandidate(wsA, bizA1, "promote-ok");
      const [h, p] = [await client(), await client()];
      const holder = await holdLock(h, id);
      const promotion = promoteLearningCandidate(p as never, wsA, id, { approvedBy: sole, approvedAt: new Date().toISOString(), sourceLabel: "HUMAN_VERIFIED_CANDIDATE" });
      expect(await settled(promotion, 700)).toBe(false);
      await holder.release();
      expect((await promotion).promoted).toBe(true);
      expect((await db.controlledLearningCandidate.findUnique({ where: { id }, select: { promotionLocked: true } }))?.promotionLocked).toBe(true);
    });

    it("two concurrent admissions of one candidate: exactly one is admitted, the other is refused cleanly (no thrown unique violation)", async () => {
      const id = await ready("dup");
      const [a, b] = [await client(), await client()];
      const results = await Promise.allSettled([admitCandidate(a as never, admitInput(id) as never), admitCandidate(b as never, admitInput(id) as never)]);
      expect(results.map((x) => x.status)).toEqual(["fulfilled", "fulfilled"]);
      const outcomes = results.map((x) => (x as PromiseFulfilledResult<{ admitted: boolean }>).value.admitted);
      expect(outcomes.filter(Boolean)).toHaveLength(1);
      expect(await db.controlledLearningAdmission.count({ where: { candidateId: id } })).toBe(1);
    });

    it("an admission and its ADMISSION_CREATED audit entry commit together: if the audit write fails, no admission remains", async () => {
      const id = await ready("adm-audit");
      const failingAudit = new Proxy(db as object, {
        get(target, prop, recv) {
          if (prop === "$transaction") {
            return (fn: (tx: unknown) => Promise<unknown>) => db.$transaction((tx) => fn(new Proxy(tx as object, { get(t, p, r) { return p === "controlledLearningCandidateAuditEntry" ? { create: async () => { throw new Error("audit store unavailable"); } } : Reflect.get(t, p, r); } })));
          }
          if (prop === "controlledLearningCandidateAuditEntry") return { create: async () => { throw new Error("audit store unavailable"); } };
          return Reflect.get(target, prop, recv);
        },
      });
      await expect(admitCandidate(failingAudit as never, admitInput(id) as never)).rejects.toThrow(/audit store unavailable/);
      expect(await db.controlledLearningAdmission.count({ where: { candidateId: id } })).toBe(0);
      const ok = await admitCandidate(db as never, admitInput(id) as never);   // a retry succeeds and is audited
      expect(ok.admitted).toBe(true);
      expect(await db.controlledLearningCandidateAuditEntry.count({ where: { candidateId: id, action: "ADMISSION_CREATED" } })).toBe(1);
    });

    it("mixed concurrent admit and rollback on many candidates: every outcome is consistent with the stored state and nothing throws", async () => {
      const ids: string[] = []; for (let i = 0; i < 6; i++) ids.push(await ready(`mix${i}`));
      const [ca, cr] = [await client(), await client()];
      const pairs = await Promise.all(ids.map((id) => Promise.allSettled([admitCandidate(ca as never, admitInput(id) as never), recordRollbackEvent(cr as never, rollbackInput(id) as never)])));
      for (const [i, [a, r]] of pairs.entries()) {
        expect(a.status).toBe("fulfilled"); expect(r.status).toBe("fulfilled");
        const admitted = (a as PromiseFulfilledResult<{ admitted: boolean }>).value.admitted;
        expect(await db.controlledLearningAdmission.count({ where: { candidateId: ids[i] } })).toBe(admitted ? 1 : 0);
        expect(await db.controlledLearningRollbackEvent.count({ where: { candidateId: ids[i] } })).toBe(1);
      }
    });
  });
});
