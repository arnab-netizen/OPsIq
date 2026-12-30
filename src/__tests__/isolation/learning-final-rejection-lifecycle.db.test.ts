/**
 * Final-rejection lifecycle consistency, through the REAL route handlers (authenticated session) and independent database
 * clients for the lock orderings, on a disposable loopback database. A final rejection, a promotion and an admission of the
 * same candidate must never all stand: whichever commits first under the candidate lock decides, and the others are refused
 * cleanly. The final rejection and its durable audit record commit together or not at all (a failed audit write is reported
 * as a failure and leaves no rejection, so a retry is safe). An already-admitted candidate is reversed by the established
 * rollback mechanism, never by rewriting history. Engineering evidence only: not hosted, not production.
 * Run: TEST_WITH_DB=true npx vitest run --maxWorkers 1 src/__tests__/isolation/learning-final-rejection-lifecycle.db.test.ts
 */
import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import { randomUUID } from "node:crypto";
vi.mock("next/headers", async () => {
  const { cookieHolder } = await import("./two-workspace-fixture");
  return { cookies: async () => ({ get: (n: string) => (n === "opsiq_session" && cookieHolder.token ? { value: cookieHolder.token } : undefined) }) };
});
import { PrismaClient } from "@/generated/prisma/client";
import { PrismaPg } from "@prisma/adapter-pg";
import { db } from "@/lib/db";
import { SHOULD_RUN_DB_TESTS } from "@/__tests__/test-helpers/db-test-gate";
import { buildFixture, callRoute, type Fixture } from "./two-workspace-fixture";
import { lockCandidateRow, promoteLearningCandidate } from "@/services/controlled-learning-candidate.service";
import { admitCandidate } from "@/services/controlled-learning-admission.service";
import { rejectCandidateFinal } from "@/services/controlled-learning-rejection.service";

const REJ = "@/app/api/owner/learning-rejections/route";
const ADM = "@/app/api/owner/learning-admissions/route";
const PRO = "@/app/api/owner/learning-candidates/[candidateId]/promote/route";
const RBK = "@/app/api/owner/learning-rollback-events/route";

type Client = PrismaClient;
const clients: Client[] = [];
async function client(): Promise<Client> { const c = new PrismaClient({ adapter: new PrismaPg({ connectionString: process.env.DATABASE_URL }) }); await c.$connect(); clients.push(c); return c; }
const settled = (p: Promise<unknown>, ms: number) => Promise.race([p.then(() => true, () => true), new Promise<boolean>((r) => setTimeout(() => r(false), ms))]);

describe.skipIf(!SHOULD_RUN_DB_TESTS)("[db] final rejection / promotion / admission lifecycle", () => {
  let f: Fixture; let madeAccount = false; const seeded: string[] = [];
  const reviewer = randomUUID();

  /** An eligible, admittable candidate: outcome window elapsed and an APPROVED review. */
  async function ready(key: string): Promise<string> {
    const row = await db.controlledLearningCandidate.create({
      data: { workspaceId: f.w1, businessId: f.bizA, sourceOwnerDecisionId: randomUUID(), sourceActionId: randomUUID(), sourceOutcomeId: randomUUID(),
        eligibilityStatus: "LEARNING_ELIGIBLE_VERIFIED_OUTCOME", rejectionReasons: "[]", evidenceSourceType: "owner_manual_entry", evidenceSummary: `lifecycle ${key} ${f.tag}`,
        auditFingerprint: `fp-${key}-${f.tag}`, metadata: "{}", outcomeRecordedAt: new Date(Date.now() - 120 * 86_400_000), updatedAt: new Date() } as never,
      select: { id: true },
    });
    await db.controlledLearningReview.create({ data: { workspaceId: f.w1, candidateId: row.id, reviewerId: reviewer, decision: "APPROVED", reviewNotes: "ok", reviewedAt: new Date() } as never });
    seeded.push(row.id); return row.id;
  }
  const reject = (id: string) => callRoute(REJ, "POST", f.owner1, { path: "/api/owner/learning-rejections", body: { candidateId: id, rejectionReason: "not usable", rejectionCode: "NOT_USABLE" } });
  const admit = (id: string) => callRoute(ADM, "POST", f.owner1, { path: "/api/owner/learning-admissions", body: { candidateId: id, sourceLabel: "HUMAN_VERIFIED_CANDIDATE", evidenceOrigin: "owner_manual_entry", admissionNotes: "n" } });
  const promote = (id: string) => callRoute(PRO, "POST", f.owner1, { path: `/api/owner/learning-candidates/${id}/promote`, body: { sourceLabel: "HUMAN_VERIFIED_CANDIDATE" }, params: { candidateId: id } });
  const counts = async (id: string) => ({
    rejections: await db.controlledLearningRejection.count({ where: { candidateId: id } }),
    admissions: await db.controlledLearningAdmission.count({ where: { candidateId: id } }),
    locked: (await db.controlledLearningCandidate.findUnique({ where: { id }, select: { promotionLocked: true } }))?.promotionLocked as boolean,
    rejectionAudits: await db.controlledLearningCandidateAuditEntry.count({ where: { candidateId: id, action: "REJECTION_CREATED" } }),
  });

  beforeAll(async () => {
    f = await buildFixture();
    if (!(await db.clientAccount.findFirst({ where: { id: f.w1 }, select: { id: true } }))) { await db.clientAccount.create({ data: { id: f.w1, name: `Lifecycle ${f.tag}`, updatedAt: new Date() } as never }); madeAccount = true; }
  }, 180_000);
  afterAll(async () => {
    await db.$executeRawUnsafe(`DROP TRIGGER IF EXISTS zz_fail_rejection_audit ON controlled_learning_candidate_audit_entries`);
    await db.$executeRawUnsafe(`DROP FUNCTION IF EXISTS zz_fail_rejection_audit()`);
    if (f) {
      const w = { workspaceId: f.w1 };
      await db.controlledLearningRollbackEvent.deleteMany({ where: w }); await db.controlledLearningReview.deleteMany({ where: w }); await db.controlledLearningRejection.deleteMany({ where: w });
      await db.controlledLearningAdmission.deleteMany({ where: w }); await db.controlledLearningCandidateAuditEntry.deleteMany({ where: w });
      await db.controlledLearningCandidate.deleteMany({ where: { id: { in: seeded } } });
      if (madeAccount) await db.clientAccount.deleteMany({ where: { id: f.w1 } });
    }
    await Promise.all(clients.map((c) => c.$disconnect()));
  }, 120_000);

  it("control: with no rejection, a ready candidate is admitted and a second ready candidate is promoted (the fixtures reach both writes)", async () => {
    const a = await ready("ctl-a"); const b = await ready("ctl-b");
    expect((await admit(a)).status).toBe(201);
    expect((await promote(b)).status).toBe(200);
  });

  it("control: a rejection of an un-admitted, un-promoted candidate succeeds with exactly one rejection and one audit record", async () => {
    const id = await ready("ctl-rej");
    expect((await reject(id)).status).toBe(201);
    expect(await counts(id)).toMatchObject({ rejections: 1, admissions: 0, rejectionAudits: 1 });
  });

  it("final rejection THEN promotion: the promotion is refused and the candidate is not promotion-locked", async () => {
    const id = await ready("rej-then-pro");
    expect((await reject(id)).status).toBe(201);
    const p = await promote(id);
    expect(p.status).toBe(422);
    expect(await counts(id)).toMatchObject({ rejections: 1, locked: false });
  });

  it("final rejection THEN admission: the admission is refused and no admission exists", async () => {
    const id = await ready("rej-then-adm");
    expect((await reject(id)).status).toBe(201);
    const a = await admit(id);
    expect(a.status).toBe(422);
    expect(await counts(id)).toMatchObject({ rejections: 1, admissions: 0 });
  });

  it("admission THEN final rejection: the rejection is refused (an admitted candidate is reversed by rollback, not rejected)", async () => {
    const id = await ready("adm-then-rej");
    expect((await admit(id)).status).toBe(201);
    const r = await reject(id);
    expect(r.status).toBe(422);
    expect(await counts(id)).toMatchObject({ rejections: 0, admissions: 1 });
  });

  it("promotion THEN final rejection: the rejection is refused (a promotion-locked candidate cannot be finally rejected)", async () => {
    const id = await ready("pro-then-rej");
    expect((await promote(id)).status).toBe(200);
    const r = await reject(id);
    expect(r.status).toBe(422);
    expect(await counts(id)).toMatchObject({ rejections: 0, locked: true });
  });

  it("duplicate rejection (sequential): the second is refused cleanly and exactly one rejection and one audit record exist", async () => {
    const id = await ready("dup-seq");
    expect((await reject(id)).status).toBe(201);
    expect((await reject(id)).status).toBe(422);
    expect(await counts(id)).toMatchObject({ rejections: 1, rejectionAudits: 1 });
  });

  it("duplicate rejection (concurrent, independent connections): exactly one succeeds, the other is refused cleanly (no thrown unique violation)", async () => {
    const id = await ready("dup-conc");
    const [a, b] = [await client(), await client()];
    const input = { workspaceId: f.w1, candidateId: id, rejectedBy: reviewer, rejectedAt: new Date(), rejectionReason: "x", rejectionCode: "X" };
    const res = await Promise.allSettled([rejectCandidateFinal(a as never, input), rejectCandidateFinal(b as never, { ...input })]);
    expect(res.map((r) => r.status)).toEqual(["fulfilled", "fulfilled"]);
    expect(res.map((r) => (r as PromiseFulfilledResult<{ rejected: boolean }>).value.rejected).filter(Boolean)).toHaveLength(1);
    expect(await counts(id)).toMatchObject({ rejections: 1, rejectionAudits: 1 });
  });

  async function holdLock(c: Client, id: string, inside?: (tx: Client) => Promise<void>) {
    let release!: () => void; const gate = new Promise<void>((r) => { release = r; });
    let locked!: () => void; const lockedP = new Promise<void>((r) => { locked = r; });
    const done = c.$transaction(async (tx) => { await lockCandidateRow(tx as never, f.w1, id); if (inside) await inside(tx as unknown as Client); locked(); await gate; }, { timeout: 30_000 });
    await lockedP; return { release: async () => { release(); await done; } };
  }
  const admitInput = (id: string) => ({ workspaceId: f.w1, candidateId: id, admittedBy: reviewer, admittedAt: new Date(), sourceLabel: "HUMAN_VERIFIED_CANDIDATE", evidenceOrigin: "owner_manual_entry", admissionNotes: "n" });
  const rejectInput = (id: string) => ({ workspaceId: f.w1, candidateId: id, rejectedBy: reviewer, rejectedAt: new Date(), rejectionReason: "x", rejectionCode: "X" });

  it("ordering 1 - rejection commits first under the lock, a concurrent admission (which read the candidate before) must then be refused", async () => {
    const id = await ready("ord-1");
    const [h, a] = [await client(), await client()];
    const holder = await holdLock(h, id, async (tx) => { await tx.controlledLearningRejection.create({ data: { workspaceId: f.w1, candidateId: id, rejectedBy: reviewer, rejectedAt: new Date(), rejectionReason: "x", rejectionCode: "X" } as never }); });
    const admission = admitCandidate(a as never, admitInput(id) as never);
    expect(await settled(admission, 700)).toBe(false);          // blocked on the candidate lock, not starved
    await holder.release();
    const r = await admission;
    expect({ admitted: r.admitted, admissions: (await counts(id)).admissions }).toEqual({ admitted: false, admissions: 0 });
  });

  it("ordering 1b - rejection commits first under the lock, a concurrent promotion must then be refused", async () => {
    const id = await ready("ord-1b");
    const [h, p] = [await client(), await client()];
    const holder = await holdLock(h, id, async (tx) => { await tx.controlledLearningRejection.create({ data: { workspaceId: f.w1, candidateId: id, rejectedBy: reviewer, rejectedAt: new Date(), rejectionReason: "x", rejectionCode: "X" } as never }); });
    const promotion = promoteLearningCandidate(p as never, f.w1, id, { approvedBy: reviewer, approvedAt: new Date().toISOString(), sourceLabel: "HUMAN_VERIFIED_CANDIDATE" });
    expect(await settled(promotion, 700)).toBe(false);
    await holder.release();
    const r = await promotion;
    expect({ promoted: r.promoted, locked: (await counts(id)).locked }).toEqual({ promoted: false, locked: false });
  });

  it("ordering 2 - admission commits first under the lock, a concurrent final rejection must wait for the lock and then be refused", async () => {
    const id = await ready("ord-2");
    const [h, r] = [await client(), await client()];
    const holder = await holdLock(h, id, async (tx) => { await tx.controlledLearningAdmission.create({ data: { workspaceId: f.w1, candidateId: id, admittedBy: reviewer, admittedAt: new Date(), sourceLabel: "HUMAN_VERIFIED_CANDIDATE", evidenceOrigin: "owner_manual_entry", eligibilityStatus: "LEARNING_ELIGIBLE_VERIFIED_OUTCOME", admissionNotes: "n" } as never }); });
    const rejection = rejectCandidateFinal(r as never, rejectInput(id));
    expect(await settled(rejection, 700)).toBe(false);          // the rejection takes the SAME candidate lock
    await holder.release();
    const res = await rejection;
    expect({ rejected: res.rejected, ...(({ rejections, admissions }) => ({ rejections, admissions }))(await counts(id)) }).toEqual({ rejected: false, rejections: 0, admissions: 1 });
  });

  it("ordering 2b - promotion commits first under the lock, a concurrent final rejection must wait and then be refused", async () => {
    const id = await ready("ord-2b");
    const [h, r] = [await client(), await client()];
    const holder = await holdLock(h, id, async (tx) => { await tx.controlledLearningCandidate.update({ where: { id }, data: { promotionLocked: true } as never }); });
    const rejection = rejectCandidateFinal(r as never, rejectInput(id));
    expect(await settled(rejection, 700)).toBe(false);
    await holder.release();
    const res = await rejection;
    expect({ rejected: res.rejected, rejections: (await counts(id)).rejections }).toEqual({ rejected: false, rejections: 0 });
  });

  it("audit-store failure during final rejection: reported as a failure (not success), nothing committed, and a retry then succeeds exactly once", async () => {
    const id = await ready("audit-fail");
    await db.$executeRawUnsafe(`CREATE OR REPLACE FUNCTION zz_fail_rejection_audit() RETURNS trigger AS $$ BEGIN IF NEW.action = 'REJECTION_CREATED' THEN RAISE EXCEPTION 'audit store unavailable'; END IF; RETURN NEW; END $$ LANGUAGE plpgsql`);
    await db.$executeRawUnsafe(`CREATE TRIGGER zz_fail_rejection_audit BEFORE INSERT ON controlled_learning_candidate_audit_entries FOR EACH ROW EXECUTE FUNCTION zz_fail_rejection_audit()`);
    let failed;
    try { failed = await reject(id); } finally {
      await db.$executeRawUnsafe(`DROP TRIGGER IF EXISTS zz_fail_rejection_audit ON controlled_learning_candidate_audit_entries`);
    }
    expect(failed.status).toBeGreaterThanOrEqual(500);
    expect(failed.json).not.toHaveProperty("rejection");
    expect(await counts(id)).toMatchObject({ rejections: 0, rejectionAudits: 0 });   // no rejection without its audit record
    expect((await reject(id)).status).toBe(201);                                      // retry is safe
    expect(await counts(id)).toMatchObject({ rejections: 1, rejectionAudits: 1 });
  });

  it("admitted-then-reversed: an admitted candidate is reversed by the established rollback mechanism, which leaves the admission record intact", async () => {
    const id = await ready("rollback");
    expect((await admit(id)).status).toBe(201);
    const rb = await callRoute(RBK, "POST", f.owner1, { path: "/api/owner/learning-rollback-events", body: { candidateId: id, rollbackReason: "harm", rollbackCode: "HARM_DETECTED" } });
    expect(rb.status).toBe(201);
    expect((await counts(id)).admissions).toBe(1);       // history is not rewritten
    expect((await admit(id)).status).toBe(422);          // and it cannot be re-admitted
  });
});
