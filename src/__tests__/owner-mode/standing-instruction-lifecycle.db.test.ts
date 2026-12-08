/**
 * Standing-instruction lifecycle on real PostgreSQL: supersession, revocation, expiry, business scope, and queued-work
 * authority revalidation — forbidden is distinct from needs-approval, history is audited and never deleted.
 * Run: TEST_WITH_DB=true npx vitest run src/__tests__/owner-mode/standing-instruction-lifecycle.db.test.ts
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { randomUUID } from "crypto";
import { db } from "@/lib/db";
import { SHOULD_RUN_DB_TESTS } from "@/__tests__/test-helpers/db-test-gate";
import { recordStandingInstruction, revokeStandingInstruction } from "@/services/owner-mode/owner-load.service";
import { resolveOwnerApproval, revalidateStandingAuthority } from "@/services/owner-mode/owner-approval-resolution.service";
import { createFinancialSnapshot } from "@/services/owner-finance/snapshot.service";
import { createCashflowSnapshot } from "@/services/owner-cashflow/snapshot.service";
import { runFinanceDiagnosis } from "@/services/owner-finance/diagnosis.service";

describe.skipIf(!SHOULD_RUN_DB_TESTS)("[db] standing-instruction lifecycle", () => {
  const ws = randomUUID(); const other = randomUUID(); const owner = randomUUID(); const bizA = randomUUID(); const bizB = randomUUID();
  const base = { workspaceId: ws, actorId: owner, actorIsOwner: true, riskClass: "low" };
  const hash = (n: string) => n.padEnd(64, "0");
  // Subjects are real governed Finance actions: authority is bound to the action's own business and type, never to a caller's description.
  let cycleId = ""; const subj: Record<string, string> = {};
  const mk = async (key: string, businessId = bizA) => {
    const id = randomUUID(); subj[key] = id;
    await db.ownerFinanceAction.create({ data: { id, workspaceId: ws, businessId, cycleId, recommendationCode: "send_reminder", findingCode: "FC", title: "t", description: "d", ownerRole: "owner", status: "assigned", priorityScore: 5, effortScore: 5, expectedImpactScore: 5, confidence: 0.7, verificationMetric: "cashReserve", verificationMethod: "m", expectedTimeframeDays: 7, updatedAt: new Date() } });
  };
  const resolve = (key: string, o: Partial<Parameters<typeof resolveOwnerApproval>[0]> = {}) =>
    resolveOwnerApproval({ workspaceId: ws, scope: "finance.routine", contentHash: hash(subj[key].replace(/-/g, "").slice(0, 8)), riskClass: "low", actionType: "send_reminder", businessId: bizA, subjectRef: subj[key], ...o });
  const reval = (key: string) => revalidateStandingAuthority({ workspaceId: ws, subjectRef: subj[key] });
  const rows = () => db.ownerStandingInstruction.findMany({ where: { workspaceId: ws }, orderBy: { createdAt: "asc" } });

  beforeAll(async () => {
    for (const id of [ws, other]) await db.workspace.create({ data: { id, name: "si", slug: `si-${id.slice(0, 8)}` } });
    await db.user.create({ data: { id: owner, email: `${owner}@example.com`, updatedAt: new Date() } });
    for (const [id, w] of [[bizA, ws], [bizB, ws]] as const) await db.ownerBusiness.create({ data: { id, workspaceId: w, name: "b", businessType: "generic_local_service", currency: "INR", version: 1, updatedAt: new Date() } });
    const end = new Date(Date.now() - 40 * 86_400_000); const iso = (d: Date) => d.toISOString().slice(0, 10);
    const per = { periodStart: iso(new Date(end.getTime() - 20 * 86_400_000)), periodEnd: iso(end), currency: "INR" };
    await createCashflowSnapshot(bizA, { ...per, bankBalance: 0 } as never, owner, ws);
    const snap = await createFinancialSnapshot(bizA, { ...per, revenue: 100000, fixedCosts: 40000, variableCosts: 40000, discountAmount: 15000, cashOnHand: 50000 } as never, owner, ws);
    cycleId = (await runFinanceDiagnosis(bizA, snap.id, owner, ws)).id;
    for (const k of ["s1", "s2", "s3", "s4", "s6"]) await mk(k);
    await mk("s5", bizB);
  });
  afterAll(async () => {
    for (const m of ["ownerFinanceAction", "ownerFinanceFinding", "ownerFinanceCycle", "ownerFinancialSnapshot", "ownerCashflowSnapshot", "ownerAttentionEvent", "ownerStandingInstruction", "ownerBusiness", "auditEvent"]) await (db as unknown as Record<string, { deleteMany(a: unknown): Promise<unknown> }>)[m].deleteMany({ where: { workspaceId: { in: [ws, other] } } }).catch(() => undefined);
    await db.workspace.deleteMany({ where: { id: { in: [ws, other] } } });
    await db.user.deleteMany({ where: { id: owner } });
  });

  it("supersession is explicit and audited; the old instruction stops authorising queued work", async () => {
    await recordStandingInstruction({ ...base, businessId: bizA, scope: "finance.routine", allowedActionTypes: ["send_reminder"], forbiddenActionTypes: [] });
    expect((await resolve("s1")).outcome).toBe("auto_handled");
    expect(await reval("s1")).toMatchObject({ status: "valid" });

    await recordStandingInstruction({ ...base, businessId: bizA, scope: "finance.routine", allowedActionTypes: [], forbiddenActionTypes: ["send_reminder"] });
    const all = await rows();
    expect(all.map((r: { status: string }) => r.status)).toEqual(["superseded", "active"]); // history kept, exactly one active
    expect(await db.auditEvent.count({ where: { workspaceId: ws, eventName: "owner.standing_instruction_superseded" } })).toBe(1);
    // the narrowed policy now FORBIDS the action: queued work is refused, not merely re-asked
    expect(await reval("s1")).toMatchObject({ status: "lapsed", reason: "forbidden" });
  });

  it("revocation keeps the row and its audit, is idempotent, owner-only and workspace-scoped; lapsed work returns to the owner", async () => {
    const active = (await rows()).find((r: { status: string }) => r.status === "active")!;
    await expect(revokeStandingInstruction({ workspaceId: ws, instructionId: active.id, actorId: owner, actorIsOwner: false })).rejects.toThrow();
    expect((await revokeStandingInstruction({ workspaceId: other, instructionId: active.id, actorId: owner, actorIsOwner: true })).revoked).toBe(false); // another tenant cannot revoke it
    expect((await revokeStandingInstruction({ workspaceId: ws, instructionId: active.id, actorId: owner, actorIsOwner: true, reason: "policy withdrawn" })).revoked).toBe(true);
    expect((await revokeStandingInstruction({ workspaceId: ws, instructionId: active.id, actorId: owner, actorIsOwner: true })).revoked).toBe(false);
    expect((await rows()).map((r: { status: string }) => r.status)).toEqual(["superseded", "revoked"]);
    expect(await db.auditEvent.count({ where: { workspaceId: ws, eventName: "owner.standing_instruction_revoked", entityId: active.id } })).toBe(1);

    // With nothing active, a new request needs the owner (not forbidden), and earlier standing-authorised work lapses to the owner
    expect((await resolve("s2")).outcome).toBe("needs_owner_approval");
    await recordStandingInstruction({ ...base, businessId: bizA, scope: "finance.routine", allowedActionTypes: ["send_reminder"], forbiddenActionTypes: [] });
    expect((await resolve("s3")).outcome).toBe("auto_handled");
    await revokeStandingInstruction({ workspaceId: ws, instructionId: (await rows()).find((r: { status: string }) => r.status === "active")!.id, actorId: owner, actorIsOwner: true });
    expect(await reval("s3")).toMatchObject({ status: "lapsed", reason: "needs_owner_approval" });
    expect(await revalidateStandingAuthority({ workspaceId: ws, subjectRef: "never-authorised-by-policy" })).toEqual({ status: "not_applicable" });
  });

  it("expiry ends authority at validUntil; an instruction for one business never authorises another", async () => {
    await recordStandingInstruction({ ...base, businessId: bizA, scope: "finance.expiring", allowedActionTypes: ["send_reminder"], forbiddenActionTypes: [], validUntil: new Date(Date.now() + 1500) });
    const call = (s: string, businessId: string) => resolve(s, { scope: "finance.expiring", businessId });
    expect((await call("s4", bizA)).outcome).toBe("auto_handled");
    expect((await call("s5", bizB)).outcome).toBe("needs_owner_approval"); // business-scoped
    await new Promise((r) => setTimeout(r, 1700));
    expect(await reval("s4")).toMatchObject({ status: "lapsed", reason: "needs_owner_approval" });
    expect((await call("s6", bizA)).outcome).toBe("needs_owner_approval");
  });
});
