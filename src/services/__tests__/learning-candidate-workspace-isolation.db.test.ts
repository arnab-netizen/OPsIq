import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { randomUUID } from "crypto";
import { db } from "@/lib/db";
import { SHOULD_RUN_DB_TESTS } from "@/__tests__/test-helpers/db-test-gate";
import {
  listLearningCandidatesForWorkspace,
  getLearningCandidate,
  rejectLearningCandidate,
  promoteLearningCandidate,
} from "@/services/controlled-learning-candidate.service";

/**
 * A-08 engineering evidence: governed-learning candidates are tenant-isolated on a REAL database with two tenants.
 *
 * Scope of the claim (stated, not widened): this proves WORKSPACE isolation of list/get/reject/promote on a disposable
 * loopback Postgres. It also pins the CURRENT list semantics -- the service returns every business's candidates inside
 * the caller's workspace (it does not filter by a selected business). Whether the Learning page should narrow to the
 * selected business is a product decision recorded in the ledger, not asserted here. It is not hosted or production
 * evidence, and says nothing about candidate content quality.
 */
describe.skipIf(!SHOULD_RUN_DB_TESTS)("[db] learning candidates — two-tenant isolation (A-08)", () => {
  const stamp = randomUUID();
  const wsA = randomUUID();
  const wsB = randomUUID();
  const bizA1 = randomUUID();
  const bizA2 = randomUUID();
  const bizB1 = randomUUID();
  const ids: Record<string, string> = {};

  async function candidate(workspaceId: string, businessId: string, key: string): Promise<string> {
    const row = await db.controlledLearningCandidate.create({
      data: {
        workspaceId, businessId,
        sourceOwnerDecisionId: randomUUID(), sourceActionId: randomUUID(), sourceOutcomeId: randomUUID(),
        eligibilityStatus: "LEARNING_ELIGIBLE_VERIFIED_OUTCOME",
        rejectionReasons: "[]", evidenceSourceType: "owner_manual_entry",
        evidenceSummary: `isolation ${key} ${stamp}`,
        auditFingerprint: `fp-${key}-${stamp}`, metadata: "{}", updatedAt: new Date(),
      },
      select: { id: true },
    });
    return row.id;
  }

  beforeAll(async () => {
    await db.clientAccount.create({ data: { id: wsA, name: `Iso A ${stamp}`, updatedAt: new Date() } });
    await db.clientAccount.create({ data: { id: wsB, name: `Iso B ${stamp}`, updatedAt: new Date() } });
    ids.a1 = await candidate(wsA, bizA1, "a1");
    ids.a2 = await candidate(wsA, bizA2, "a2");
    ids.b1 = await candidate(wsB, bizB1, "b1");
  });

  afterAll(async () => {
    const ws = [wsA, wsB];
    await db.controlledLearningCandidateAuditEntry.deleteMany({ where: { workspaceId: { in: ws } } });
    await db.controlledLearningAdmission.deleteMany({ where: { workspaceId: { in: ws } } });
    await db.controlledLearningCandidate.deleteMany({ where: { workspaceId: { in: ws } } });
    await db.clientAccount.deleteMany({ where: { id: { in: ws } } });
  });

  it("list returns only the caller's workspace, never the other tenant's candidates", async () => {
    const a = (await listLearningCandidatesForWorkspace(db as never, wsA)) as Array<{ id: string; workspaceId: string }>;
    const b = (await listLearningCandidatesForWorkspace(db as never, wsB)) as Array<{ id: string; workspaceId: string }>;
    expect(a.map((c) => c.id).sort()).toEqual([ids.a1, ids.a2].sort());
    expect(a.every((c) => c.workspaceId === wsA)).toBe(true);
    expect(b.map((c) => c.id)).toEqual([ids.b1]);
  });

  it("pins current semantics: within one workspace the list spans every business (no selected-business filter)", async () => {
    const a = (await listLearningCandidatesForWorkspace(db as never, wsA)) as Array<{ businessId: string }>;
    expect(new Set(a.map((c) => c.businessId))).toEqual(new Set([bizA1, bizA2]));
  });

  it("get across tenants returns null for the other tenant's id and the row for the owner's", async () => {
    expect(await getLearningCandidate(db as never, wsA, ids.b1)).toBeNull();
    expect(await getLearningCandidate(db as never, wsB, ids.a1)).toBeNull();
    expect(((await getLearningCandidate(db as never, wsA, ids.a1)) as { id: string }).id).toBe(ids.a1);
  });

  it("reject across tenants is refused and leaves no audit entry in either workspace", async () => {
    const out = await rejectLearningCandidate(db as never, wsA, ids.b1, "actor-a", "cross-tenant attempt");
    expect(out.rejected).toBe(false);
    expect(out.violations.join(" ")).toMatch(/not found or wrong workspace/i);
    const audits = await db.controlledLearningCandidateAuditEntry.count({ where: { candidateId: ids.b1 } });
    expect(audits).toBe(0);
  });

  it("promote across tenants is refused and does not lock or alter the other tenant's candidate", async () => {
    const out = await promoteLearningCandidate(db as never, wsA, ids.b1, {
      approvedBy: "actor-a", approvedAt: new Date().toISOString(), sourceLabel: "HUMAN_VERIFIED_CANDIDATE",
    } as never);
    expect(out.promoted).toBe(false);
    expect(out.violations.join(" ")).toMatch(/not found or wrong workspace/i);
    const row = await db.controlledLearningCandidate.findUniqueOrThrow({ where: { id: ids.b1 } });
    expect(row.promotionLocked).toBe(false);
    expect(row.promotedAt).toBeNull();
    expect(await db.controlledLearningAdmission.count({ where: { candidateId: ids.b1 } })).toBe(0);
  });

  it("fails closed on an empty workspace id (no unscoped query)", async () => {
    await expect(listLearningCandidatesForWorkspace(db as never, "")).rejects.toThrow();
  });
});
