// @vitest-environment node
/**
 * Authoritative exposure and standing-instruction ceilings (real PostgreSQL, disposable database only):
 * finance/budget exposure is owner-recorded (never caller-declared); a ceiling is evaluated against it; a material change of exposure
 * lapses the decision; process-task execution re-applies the ceiling; absence of a record is unknown, never zero.
 */
import { describe, it, expect, beforeAll } from "vitest";
import { randomUUID } from "node:crypto";
import { db } from "@/lib/db";
import { SHOULD_RUN_DB_TESTS } from "@/__tests__/test-helpers/db-test-gate";
import { recordStandingInstruction, revokeStandingInstruction } from "@/services/owner-mode/owner-load.service";
import { resolveOwnerApproval, revalidateStandingAuthority, recordGovernedActionExposure } from "@/services/owner-mode/owner-approval-resolution.service";
import { createFinancialSnapshot } from "@/services/owner-finance/snapshot.service";
import { createCashflowSnapshot } from "@/services/owner-cashflow/snapshot.service";
import { runFinanceDiagnosis } from "@/services/owner-finance/diagnosis.service";
import { applyProcessExecutionAction } from "@/services/owner-mode/process-execution-bridge.service";

describe.skipIf(!SHOULD_RUN_DB_TESTS)("[db] authoritative exposure and ceilings", () => {
  const ws = randomUUID(), other = randomUUID(), owner = randomUUID(), staff = randomUUID(), biz = randomUUID();
  const hash = (n: string) => n.padEnd(64, "0");
  let cycleId = "";
  const base = { workspaceId: ws, actorId: owner, actorIsOwner: true, riskClass: "low" };

  const mkFinance = async (status = "assigned") => {
    const id = randomUUID();
    await db.ownerFinanceAction.create({ data: { id, workspaceId: ws, businessId: biz, cycleId, recommendationCode: "send_reminder", findingCode: "FC", title: "t", description: "d", ownerRole: "owner", status, priorityScore: 5, effortScore: 5, expectedImpactScore: 5, confidence: 0.7, verificationMetric: "cashReserve", verificationMethod: "m", expectedTimeframeDays: 7, updatedAt: new Date() } });
    return id;
  };
  const mkBudget = async () => {
    const id = randomUUID();
    await db.ownerBudgetAction.create({ data: { id, workspaceId: ws, businessId: biz, sourceKey: `k-${id}`, title: "t", decisionType: "reallocate", accountableRole: "owner", reviewInDays: 7, requiredProof: "p", expectedFinancialImpact: "x", verificationMethod: "m", escalationPath: "e", status: "proposed", createdBy: owner, updatedAt: new Date() } as never });
    return id;
  };
  const resolve = (id: string, scope: string, actionType: string) => resolveOwnerApproval({ workspaceId: ws, scope, contentHash: hash(id.replace(/-/g, "").slice(0, 8)), riskClass: "low", actionType, businessId: biz, subjectRef: id });

  beforeAll(async () => {
    for (const id of [ws, other]) await db.workspace.create({ data: { id, name: "ex", slug: `ex-${id.slice(0, 8)}` } });
    for (const u of [owner, staff]) await db.user.create({ data: { id: u, email: `${u}@example.com`, updatedAt: new Date() } });
    await db.workspaceMembership.createMany({ data: [{ userId: owner, workspaceId: ws, role: "owner" }, { userId: staff, workspaceId: ws, role: "submitter" }] });
    await db.ownerBusiness.create({ data: { id: biz, workspaceId: ws, name: "b", businessType: "generic_local_service", currency: "INR", version: 1, updatedAt: new Date() } });
    const end = new Date(Date.now() - 40 * 86_400_000); const iso = (d: Date) => d.toISOString().slice(0, 10);
    const per = { periodStart: iso(new Date(end.getTime() - 20 * 86_400_000)), periodEnd: iso(end), currency: "INR" };
    await createCashflowSnapshot(biz, { ...per, bankBalance: 0 } as never, owner, ws);
    const snap = await createFinancialSnapshot(biz, { ...per, revenue: 100000, fixedCosts: 40000, variableCosts: 40000, discountAmount: 15000, cashOnHand: 50000 } as never, owner, ws);
    cycleId = (await runFinanceDiagnosis(biz, snap.id, owner, ws)).id;
  });

  it("recording exposure is owner-only, workspace-scoped, range-checked, final-record-safe, idempotent and audited", async () => {
    const id = await mkFinance();
    await expect(recordGovernedActionExposure({ workspaceId: ws, actorId: staff, kind: "finance", actionId: id, exposureCents: 5000 })).rejects.toThrow(/owner/i);
    await expect(recordGovernedActionExposure({ workspaceId: other, actorId: owner, kind: "finance", actionId: id, exposureCents: 5000 })).rejects.toThrow(/owner|governed/i);
    await expect(recordGovernedActionExposure({ workspaceId: ws, actorId: owner, kind: "finance", actionId: id, exposureCents: -1 })).rejects.toThrow(/range/);
    await expect(recordGovernedActionExposure({ workspaceId: ws, actorId: owner, kind: "budget", actionId: id, exposureCents: 1 })).rejects.toThrow(/governed/); // wrong domain for this id
    expect(await recordGovernedActionExposure({ workspaceId: ws, actorId: owner, kind: "finance", actionId: id, exposureCents: 5000 })).toMatchObject({ changed: true });
    expect(await recordGovernedActionExposure({ workspaceId: ws, actorId: owner, kind: "finance", actionId: id, exposureCents: 5000 })).toMatchObject({ changed: false });
    expect(await db.auditEvent.count({ where: { workspaceId: ws, entityId: id, eventName: "owner.action_exposure_recorded" } })).toBe(1);
    const done = await mkFinance("completed");
    await expect(recordGovernedActionExposure({ workspaceId: ws, actorId: owner, kind: "finance", actionId: done, exposureCents: 1 })).rejects.toThrow(/final/);
  });

  it("a ceiling is evaluated against the AUTHORITATIVE exposure; unknown never passes; a material change lapses the decision (finance)", async () => {
    await recordStandingInstruction({ ...base, businessId: biz, scope: "finance.capped", allowedActionTypes: ["send_reminder"], forbiddenActionTypes: [], maxAmount: 100 });
    const unknown = await mkFinance();
    expect((await resolve(unknown, "finance.capped", "send_reminder")).outcome).toBe("needs_owner_approval"); // unknown exposure is not zero
    const ok = await mkFinance();
    await recordGovernedActionExposure({ workspaceId: ws, actorId: owner, kind: "finance", actionId: ok, exposureCents: 10000 }); // exactly 100.00
    expect((await resolve(ok, "finance.capped", "send_reminder")).outcome).toBe("auto_handled");
    expect(await revalidateStandingAuthority({ workspaceId: ws, subjectRef: ok })).toMatchObject({ status: "valid" });
    await recordGovernedActionExposure({ workspaceId: ws, actorId: owner, kind: "finance", actionId: ok, exposureCents: 9000 }); // materially changed (even lowered)
    expect(await revalidateStandingAuthority({ workspaceId: ws, subjectRef: ok })).toMatchObject({ status: "lapsed", reason: "needs_owner_approval" });
    const over = await mkFinance();
    await recordGovernedActionExposure({ workspaceId: ws, actorId: owner, kind: "finance", actionId: over, exposureCents: 10001 });
    expect((await resolve(over, "finance.capped", "send_reminder")).outcome).toBe("needs_owner_approval"); // one cent above the ceiling
  });

  it("budget actions bind the same way, in their own scope domain", async () => {
    await recordStandingInstruction({ ...base, businessId: biz, scope: "budget.capped", allowedActionTypes: ["reallocate"], forbiddenActionTypes: [], maxAmount: 50 });
    const b = await mkBudget();
    expect((await resolve(b, "budget.capped", "reallocate")).outcome).toBe("needs_owner_approval"); // unknown
    await recordGovernedActionExposure({ workspaceId: ws, actorId: owner, kind: "budget", actionId: b, exposureCents: 5000 });
    expect((await resolve(b, "budget.capped", "reallocate")).outcome).toBe("auto_handled");
    await expect(resolve(b, "finance.capped", "reallocate")).rejects.toThrow(/scope/); // a finance policy cannot cover a budget action
  });

  it("process-task execution re-applies the ceiling at execution time against the task's current recorded cost", async () => {
    await recordStandingInstruction({ ...base, businessId: biz, scope: "process.capped", allowedActionTypes: ["CREATE_CORRECTION_TASK"], forbiddenActionTypes: [], maxAmount: 100 });
    const mkTask = async (cost: number) => {
      const taskKey = `ex-${randomUUID()}`;
      await db.processExecutionTask.create({ data: { id: randomUUID(), workspaceId: ws, businessId: biz, taskKey, sourceFamily: "OPERATIONS", sourceFindingKey: "f", executionRoute: "CREATE_CORRECTION_TASK", actionOwner: "OWNER", approvalLevel: "NONE", status: "PROPOSED", requiredEvidence: ["n"], evidenceRefs: [], completionCriteria: "c", reassessmentTrigger: "r", riskIfIgnored: "x", ownerVisibleSummary: "s", severity: "LOW", priorityRank: 3, costEstimate: cost, updatedAt: new Date() } as never });
      return taskKey;
    };
    const start = (taskKey: string) => applyProcessExecutionAction({ workspaceId: ws, actorId: owner, actorRole: "owner", taskKey, action: "START" });
    const t1 = await mkTask(80);
    expect((await resolve(t1, "process.capped", "CREATE_CORRECTION_TASK")).outcome).toBe("auto_handled");
    await db.processExecutionTask.updateMany({ where: { workspaceId: ws, taskKey: t1 }, data: { costEstimate: 90 } }); // changed after the decision
    expect(await start(t1)).toMatchObject({ ok: false, code: "OWNER_APPROVAL_REQUIRED" });
    await db.processExecutionTask.updateMany({ where: { workspaceId: ws, taskKey: t1 }, data: { costEstimate: 80 } });
    expect(await start(t1)).toMatchObject({ ok: true, status: "IN_PROGRESS" }); // back to exactly what was decided
    const t2 = await mkTask(80);
    await resolve(t2, "process.capped", "CREATE_CORRECTION_TASK");
    const active = await db.ownerStandingInstruction.findFirstOrThrow({ where: { workspaceId: ws, scope: "process.capped", status: "active" } });
    await revokeStandingInstruction({ workspaceId: ws, actorId: owner, instructionId: active.id, actorIsOwner: true } as never);
    expect(await start(t2)).toMatchObject({ ok: false, code: "OWNER_APPROVAL_REQUIRED" }); // revoked instruction no longer authorises it
    const t3 = await mkTask(500);
    expect((await resolve(t3, "process.capped", "CREATE_CORRECTION_TASK")).outcome).toBe("needs_owner_approval");
  });
});
