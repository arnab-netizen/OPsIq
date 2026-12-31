/**
 * Blocked-admission audit integrity, through the REAL admission route (authenticated session) on a disposable loopback database,
 * with genuine audit-store failures injected at the database (temporary triggers on the TEST database only). Invariants:
 *  - a blocked admission is ALWAYS refused (fail-closed), whether or not its audit entry can be written;
 *  - when the candidate audit entry cannot be written, explicit operational fault evidence is written to the workspace audit
 *    trail (the existing AuditEvent mechanism) and the response says the audit entry was NOT recorded - it never implies a
 *    durable audit record that does not exist;
 *  - when the fault evidence cannot be written either, the refusal still holds and the response still says NOT_RECORDED.
 * Engineering evidence only: not hosted, not production.
 * Run: TEST_WITH_DB=true npx vitest run --maxWorkers 1 src/__tests__/isolation/learning-blocked-admission-fault-evidence.db.test.ts
 */
import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import { randomUUID } from "node:crypto";
vi.mock("next/headers", async () => {
  const { cookieHolder } = await import("./two-workspace-fixture");
  return { cookies: async () => ({ get: (n: string) => (n === "opsiq_session" && cookieHolder.token ? { value: cookieHolder.token } : undefined) }) };
});
import { db } from "@/lib/db";
import { SHOULD_RUN_DB_TESTS } from "@/__tests__/test-helpers/db-test-gate";
import { buildFixture, callRoute, type Fixture } from "./two-workspace-fixture";

const ADM = "@/app/api/owner/learning-admissions/route";
const FAULT = "controlled_learning.audit_write_failed";
const DAY = 86_400_000;

type Path = { key: string; action: string; seed: (id: string) => Promise<void>; opts: { outcome: Date | null; status: string; metadata?: string } };

describe.skipIf(!SHOULD_RUN_DB_TESTS)("[db] blocked-admission audit integrity and operational fault evidence", () => {
  let f: Fixture; let madeAccount = false; const seeded: string[] = [];
  const reviewer = randomUUID();

  async function candidate(key: string, o: { outcome: Date | null; status: string; metadata?: string }): Promise<string> {
    const row = await db.controlledLearningCandidate.create({
      data: { workspaceId: f.w1, businessId: f.bizA, sourceOwnerDecisionId: randomUUID(), sourceActionId: randomUUID(), sourceOutcomeId: randomUUID(),
        eligibilityStatus: o.status, rejectionReasons: "[]", evidenceSourceType: "owner_manual_entry", evidenceSummary: `blocked ${key} ${f.tag}`,
        auditFingerprint: `fp-${key}-${randomUUID()}`, metadata: o.metadata ?? "{}", outcomeRecordedAt: o.outcome, updatedAt: new Date() } as never,
      select: { id: true },
    });
    seeded.push(row.id); return row.id;
  }
  const approve = (id: string) => db.controlledLearningReview.create({ data: { workspaceId: f.w1, candidateId: id, reviewerId: reviewer, decision: "APPROVED", reviewNotes: "ok", reviewedAt: new Date() } as never });
  const OLD = () => new Date(Date.now() - 120 * DAY);
  const ELIG = "LEARNING_ELIGIBLE_VERIFIED_OUTCOME";

  const paths: Path[] = [
    // Sixth audited refusal: a finance-domain candidate whose live server evidence (no verification exists) no longer establishes eligibility.
    { key: "evidence-not-current", action: "ADMISSION_BLOCKED_EVIDENCE_NOT_CURRENT", opts: { outcome: OLD(), status: ELIG, metadata: JSON.stringify({ domain: "finance" }) }, seed: async () => {} },
    { key: "no-outcome-timestamp", action: "ADMISSION_BLOCKED_NO_OUTCOME_TIMESTAMP", opts: { outcome: null, status: ELIG }, seed: async () => {} },
    { key: "window-not-elapsed", action: "ADMISSION_BLOCKED_OUTCOME_WINDOW_NOT_ELAPSED", opts: { outcome: new Date(Date.now() - DAY), status: ELIG }, seed: async () => {} },
    { key: "ineligible", action: "ADMISSION_BLOCKED_INELIGIBLE", opts: { outcome: OLD(), status: "LEARNING_INELIGIBLE_UNVERIFIED" }, seed: async () => {} },
    { key: "no-approved-review", action: "ADMISSION_BLOCKED_NO_APPROVED_REVIEW", opts: { outcome: OLD(), status: ELIG }, seed: async () => {} },
    { key: "critical-harm", action: "ADMISSION_BLOCKED_CRITICAL_HARM", opts: { outcome: OLD(), status: ELIG },
      seed: async (id) => { await approve(id); await db.controlledLearningHarmEvent.create({ data: { workspaceId: f.w1, candidateId: id, harmType: "DECISION_ERROR", severity: "CRITICAL", detectedBy: reviewer, detectedAt: new Date(), harmDescription: "h", mitigated: false } as never }); } },
  ];
  const admit = (id: string) => callRoute(ADM, "POST", f.owner1, { path: "/api/owner/learning-admissions", body: { candidateId: id, sourceLabel: "HUMAN_VERIFIED_CANDIDATE", evidenceOrigin: "owner_manual_entry", admissionNotes: "n" } });
  const state = async (id: string, action: string) => ({
    admissions: await db.controlledLearningAdmission.count({ where: { candidateId: id } }),
    blockedAudits: await db.controlledLearningCandidateAuditEntry.count({ where: { candidateId: id, action } }),
    faults: await db.auditEvent.findMany({ where: { eventName: FAULT, entityId: id }, select: { workspaceId: true, entityType: true, payload: true, visibility: true } }),
  });

  async function failAudit(table: "controlled_learning_candidate_audit_entries" | "audit_events", column: "action" | "event_name", pattern: string) {
    const fn = `zz_fail_${table}`;
    await db.$executeRawUnsafe(`CREATE OR REPLACE FUNCTION ${fn}() RETURNS trigger AS $$ BEGIN IF NEW.${column} LIKE '${pattern}' THEN RAISE EXCEPTION 'audit store unavailable'; END IF; RETURN NEW; END $$ LANGUAGE plpgsql`);
    await db.$executeRawUnsafe(`CREATE TRIGGER ${fn} BEFORE INSERT ON ${table} FOR EACH ROW EXECUTE FUNCTION ${fn}()`);
    return async () => { await db.$executeRawUnsafe(`DROP TRIGGER IF EXISTS ${fn} ON ${table}`); };
  }

  beforeAll(async () => {
    f = await buildFixture();
    if (!(await db.clientAccount.findFirst({ where: { id: f.w1 }, select: { id: true } }))) { await db.clientAccount.create({ data: { id: f.w1, name: `BlockedAdm ${f.tag}`, updatedAt: new Date() } as never }); madeAccount = true; }
  }, 180_000);
  afterAll(async () => {
    for (const [t, fn] of [["controlled_learning_candidate_audit_entries", "zz_fail_controlled_learning_candidate_audit_entries"], ["audit_events", "zz_fail_audit_events"]]) {
      await db.$executeRawUnsafe(`DROP TRIGGER IF EXISTS ${fn} ON ${t}`); await db.$executeRawUnsafe(`DROP FUNCTION IF EXISTS ${fn}()`);
    }
    if (f) {
      const w = { workspaceId: f.w1 };
      await db.controlledLearningHarmEvent.deleteMany({ where: w }); await db.controlledLearningReview.deleteMany({ where: w });
      await db.controlledLearningAdmission.deleteMany({ where: w }); await db.controlledLearningCandidateAuditEntry.deleteMany({ where: w });
      await db.controlledLearningCandidate.deleteMany({ where: { id: { in: seeded } } });
      if (madeAccount) await db.clientAccount.deleteMany({ where: { id: f.w1 } });
    }
  }, 120_000);

  for (const p of paths) {
    it(`control (${p.key}): with a working audit store the refusal is audited, no fault evidence is written, and no audit-evidence flag is returned`, async () => {
      const id = await candidate(p.key + "-ok", p.opts); await p.seed(id);
      const r = await admit(id);
      expect(r.status).toBe(422);
      expect(r.json).not.toHaveProperty("auditEvidence");
      expect(await state(id, p.action)).toMatchObject({ admissions: 0, blockedAudits: 1, faults: [] });
    });

    it(`REPRODUCTION (${p.key}): the candidate audit store is down -> still refused, fault evidence written to the workspace audit trail, response says NOT_RECORDED`, async () => {
      const id = await candidate(p.key + "-down", p.opts); await p.seed(id);
      const restore = await failAudit("controlled_learning_candidate_audit_entries", "action", "ADMISSION_BLOCKED%");
      let r; try { r = await admit(id); } finally { await restore(); }
      expect(r.status).toBe(422);                                   // fail-closed regardless of audit-store availability
      expect(r.json?.auditEvidence).toBe("NOT_RECORDED");           // never implies a durable audit record that does not exist
      const s = await state(id, p.action);
      expect(s).toMatchObject({ admissions: 0, blockedAudits: 0 });
      expect(s.faults).toHaveLength(1);                             // explicit operational fault evidence
      expect(s.faults[0]).toMatchObject({ workspaceId: f.w1, entityType: "controlled_learning_candidate", visibility: "internal" });
      expect(JSON.stringify(s.faults[0].payload)).toContain(p.action);
    });
  }

  for (const p of paths) {
    it(`both the candidate audit store AND the fault-evidence store are down (${p.key}): still refused (fail-closed), still NOT_RECORDED, no exception escapes`, async () => {
      const id = await candidate(p.key + "-both-down", p.opts); await p.seed(id);
      const r1 = await failAudit("controlled_learning_candidate_audit_entries", "action", "ADMISSION_BLOCKED%");
      const r2 = await failAudit("audit_events", "event_name", FAULT);
      let r; try { r = await admit(id); } finally { await r1(); await r2(); }
      expect(r.status).toBe(422);
      expect(r.json?.auditEvidence).toBe("NOT_RECORDED");
      expect(await state(id, p.action)).toMatchObject({ admissions: 0, blockedAudits: 0, faults: [] });
    });
  }

  it("a successful admission is unaffected and carries no audit-evidence flag", async () => {
    const id = await candidate("success", { outcome: OLD(), status: ELIG }); await approve(id);
    const r = await admit(id);
    expect(r.status).toBe(201); expect(r.json).not.toHaveProperty("auditEvidence");
  });
});
