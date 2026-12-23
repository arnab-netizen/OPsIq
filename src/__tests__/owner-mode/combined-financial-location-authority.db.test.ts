// @vitest-environment node
/**
 * Integration acceptance for the COMBINED financial-delegation and business/location-scope policy (finance-first baseline + A-06/A-08).
 * One delegated financial-origin task is submitted for assignees with every combination of financial authority (amount cap, task type)
 * and business/site assignment. A refused submission must leave NO delegated task, work order, proof requirement, audit event or
 * source-task claim; a repeated accepted submission is idempotent. Disposable local database only (SHOULD_RUN_DB_TESTS gate).
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { randomUUID } from "node:crypto";
import { db } from "@/lib/db";
import { SHOULD_RUN_DB_TESTS } from "@/__tests__/test-helpers/db-test-gate";
import { setMemberAuthority } from "@/services/workspace/member-authority.service";
import { createLocation, scopeMemberToLocation, scopeMemberToBusiness, revokeMemberBusinessScope, archiveLocation } from "@/services/workspace/location.service";
import { delegateProcessTask, planProcessWorkBreakdown, assertDelegatedClosureCurrent } from "@/services/execution/process-task-delegation.service";
import { DelegatedTaskStatus } from "@/domain/execution/delegated-task";
import { ProofStatus } from "@/domain/execution/proof";

describe.skipIf(!SHOULD_RUN_DB_TESTS)("[db] combined financial authority x business/location scope", () => {
  const [owner, sup, whole, siteOnly, plain, capped, wrongType, outsider] = Array.from({ length: 8 }, () => randomUUID());
  const ws = randomUUID(), otherWs = randomUUID();
  let bizA = "", bizNoSite = "", bizB = "", siteA1 = "", siteA2 = "", siteB1 = "";

  const seed = (businessId: string, over: Record<string, unknown> = {}) => {
    const taskKey = `cmb_${randomUUID().slice(0, 8)}`;
    return db.processExecutionTask.create({ data: {
      id: randomUUID(), workspaceId: ws, businessId, taskKey, sourceFamily: "CASH_PROFIT", sourceFindingKey: "margin-leak",
      executionRoute: "CREATE_CORRECTION_TASK", actionOwner: "OWNER", approvalLevel: "NONE", status: "PROPOSED",
      requiredEvidence: ["invoice matched"], evidenceRefs: [], completionCriteria: "Matched before payment.", reassessmentTrigger: "next cycle",
      riskIfIgnored: "leak", ownerVisibleSummary: "Match invoices", severity: "HIGH", priorityRank: 1, costEstimate: "400.00", updatedAt: new Date(), ...over } as never }).then(() => taskKey);
  };
  /** every durable side effect a refused submission must NOT leave */
  const footprint = async (taskKey: string) => ({
    tasks: await db.delegatedTask.count({ where: { workspaceId: ws, processExecutionTaskKey: taskKey } }),
    orders: await db.workOrder.count({ where: { workspaceId: ws } }),
    proofReqs: await db.proofRequirement.count({ where: { workspaceId: ws } }),
    audits: await db.auditEvent.count({ where: { workspaceId: ws, eventName: { in: ["task.assigned"] as never } } }),
    source: (await db.processExecutionTask.findFirstOrThrow({ where: { workspaceId: ws, taskKey } })).status,
  });
  const refused = async (taskKey: string, run: () => Promise<unknown>, msg: RegExp) => {
    const before = await footprint(taskKey);
    await expect(run()).rejects.toThrow(msg);
    expect(await footprint(taskKey), "a refused submission leaves no task, work order, proof requirement, assignment audit or source claim").toEqual(before);
  };

  beforeAll(async () => {
    for (const [u, n] of [[owner, "own"], [sup, "sup"], [whole, "whole"], [siteOnly, "site"], [plain, "plain"], [capped, "cap"], [wrongType, "type"], [outsider, "out"]] as const)
      await db.user.create({ data: { id: u, email: `cmb-${n}-${u}@test.local`, name: n, isActive: true, hashedPassword: "x", updatedAt: new Date() } });
    for (const id of [ws, otherWs]) {
      await db.workspace.create({ data: { id, name: "Cmb", slug: `cmb-${id.slice(0, 8)}` } });
      await db.clientAccount.create({ data: { id, name: `Cmb ${id}`, status: "active", visibility: "internal", updatedAt: new Date() } });
    }
    await db.workspaceMembership.createMany({ data: [
      { userId: owner, workspaceId: ws, role: "owner" }, { userId: sup, workspaceId: ws, role: "admin", authorityLimits: { maxAmountCents: 500_000 } },
      ...[whole, siteOnly, plain, capped, wrongType].map((u) => ({ userId: u, workspaceId: ws, role: "member" })),
      { userId: outsider, workspaceId: otherWs, role: "member" },
    ] as never });
    const mk = async (name: string) => (await db.ownerBusiness.create({ data: { id: randomUUID(), workspaceId: ws, name, businessType: "generic_local_service", createdBy: owner } })).id;
    [bizA, bizNoSite, bizB] = [await mk("A"), await mk("NoSite"), await mk("B")];
    siteA1 = (await createLocation(ws, owner, { name: "A till 1", businessId: bizA } as never)).id;
    siteA2 = (await createLocation(ws, owner, { name: "A till 2", businessId: bizA } as never)).id;
    siteB1 = (await createLocation(ws, owner, { name: "B till", businessId: bizB } as never)).id;
    await scopeMemberToBusiness(ws, owner, bizA, { userId: whole });
    await scopeMemberToBusiness(ws, owner, bizNoSite, { userId: whole });
    await scopeMemberToBusiness(ws, owner, bizNoSite, { userId: capped });
    await scopeMemberToBusiness(ws, owner, bizNoSite, { userId: wrongType });
    await scopeMemberToLocation(ws, owner, siteA1, { userId: siteOnly });
    await setMemberAuthority(ws, owner, whole, { allowedTaskTypes: ["process_correction"], maxAmountCents: 100_000 });
    await setMemberAuthority(ws, owner, siteOnly, { allowedTaskTypes: ["process_correction"], maxAmountCents: 100_000 });
    await setMemberAuthority(ws, owner, plain, { allowedTaskTypes: ["process_correction"], maxAmountCents: 100_000 });
    await setMemberAuthority(ws, owner, capped, { allowedTaskTypes: ["process_correction"], maxAmountCents: 100 }); // 400.00 task exceeds a 1.00 cap
    await setMemberAuthority(ws, owner, wrongType, { allowedTaskTypes: ["other_type"], maxAmountCents: 100_000 });
  });
  afterAll(async () => {
    await db.proof.deleteMany({ where: { workspaceId: ws } });
    await db.delegatedTask.deleteMany({ where: { workspaceId: ws } });
    await db.workOrder.deleteMany({ where: { workspaceId: ws } });
    await db.processExecutionTask.deleteMany({ where: { workspaceId: ws } });
    await db.proofRequirement.deleteMany({ where: { workspaceId: ws } });
    await db.membershipBusinessScope.deleteMany({ where: { workspaceId: ws } });
    await db.membershipLocationScope.deleteMany({ where: { workspaceId: ws } });
  });

  it("whole-business assignment: eligible for every site of the business and for a business without sites; never for another business", async () => {
    const k1 = await seed(bizA); const r1 = await delegateProcessTask({ workspaceId: ws, actorId: sup, taskKey: k1, assignedUserId: whole, locationId: siteA2 });
    expect(r1.alreadyDelegated).toBe(false);
    const k2 = await seed(bizNoSite); expect((await delegateProcessTask({ workspaceId: ws, actorId: sup, taskKey: k2, assignedUserId: whole })).taskId).toBeTruthy();
    const k3 = await seed(bizB); await refused(k3, () => delegateProcessTask({ workspaceId: ws, actorId: sup, taskKey: k3, assignedUserId: whole, locationId: siteB1 }), /not eligible|not available|different business|not assigned to this location/i);
  });

  it("site-only assignment never widens: its own site is allowed, a sibling site and the business without sites are refused", async () => {
    const k1 = await seed(bizA); expect((await delegateProcessTask({ workspaceId: ws, actorId: sup, taskKey: k1, assignedUserId: siteOnly, locationId: siteA1 })).taskId).toBeTruthy();
    const k2 = await seed(bizA); await refused(k2, () => delegateProcessTask({ workspaceId: ws, actorId: sup, taskKey: k2, assignedUserId: siteOnly, locationId: siteA2 }), /not eligible|not available|not assigned to this location|location/i);
    const k3 = await seed(bizNoSite); await refused(k3, () => delegateProcessTask({ workspaceId: ws, actorId: sup, taskKey: k3, assignedUserId: siteOnly }), /not eligible/i);
  });

  it("a plain member with no assignment at all is refused, on a business with sites and on one without", async () => {
    const k1 = await seed(bizA); await refused(k1, () => delegateProcessTask({ workspaceId: ws, actorId: sup, taskKey: k1, assignedUserId: plain }), /not eligible/i);
    const k2 = await seed(bizNoSite); await refused(k2, () => delegateProcessTask({ workspaceId: ws, actorId: sup, taskKey: k2, assignedUserId: plain }), /not eligible/i);
  });

  it("business scope is not financial authority: a correctly scoped member over the amount cap, or without the task type, is refused", async () => {
    const k1 = await seed(bizNoSite); await refused(k1, () => delegateProcessTask({ workspaceId: ws, actorId: sup, taskKey: k1, assignedUserId: capped }), /amount is outside/i);
    const k2 = await seed(bizNoSite); await refused(k2, () => delegateProcessTask({ workspaceId: ws, actorId: sup, taskKey: k2, assignedUserId: wrongType }), /task type is outside/i);
  });

  it("the delegating actor is bound by the amount cap too; an assignee from another workspace and a foreign workspace id are refused", async () => {
    const k1 = await seed(bizNoSite); await refused(k1, () => delegateProcessTask({ workspaceId: ws, actorId: capped, taskKey: k1, assignedUserId: whole }), /amount is outside|not authorised to delegate/i);
    const k2 = await seed(bizNoSite); await refused(k2, () => delegateProcessTask({ workspaceId: ws, actorId: sup, taskKey: k2, assignedUserId: outsider }), /./);
    const k3 = await seed(bizNoSite); await refused(k3, () => delegateProcessTask({ workspaceId: otherWs, actorId: sup, taskKey: k3, assignedUserId: whole }), /not found/i);
  });

  it("revocation takes effect at once: after the whole-business assignment is revoked the same assignee is refused", async () => {
    const extra = randomUUID(); await db.user.create({ data: { id: extra, email: `cmb-x-${extra}@test.local`, name: "x", isActive: true, hashedPassword: "x", updatedAt: new Date() } });
    await db.workspaceMembership.create({ data: { userId: extra, workspaceId: ws, role: "member" } });
    await setMemberAuthority(ws, owner, extra, { allowedTaskTypes: ["process_correction"], maxAmountCents: 100_000 });
    await scopeMemberToBusiness(ws, owner, bizNoSite, { userId: extra });
    const k1 = await seed(bizNoSite); expect((await delegateProcessTask({ workspaceId: ws, actorId: sup, taskKey: k1, assignedUserId: extra })).taskId).toBeTruthy();
    expect((await revokeMemberBusinessScope(ws, owner, bizNoSite, { userId: extra })).revoked).toBe(true);
    const k2 = await seed(bizNoSite); await refused(k2, () => delegateProcessTask({ workspaceId: ws, actorId: sup, taskKey: k2, assignedUserId: extra }), /not eligible/i);
    // suspended membership: refused whatever the assignments say
    await scopeMemberToBusiness(ws, owner, bizNoSite, { userId: extra });
    await db.workspaceMembership.updateMany({ where: { workspaceId: ws, userId: extra }, data: { suspendedAt: new Date() } });
    const k3 = await seed(bizNoSite); await refused(k3, () => delegateProcessTask({ workspaceId: ws, actorId: sup, taskKey: k3, assignedUserId: extra }), /./);
  });

  it("an archived site or an archived business grants nothing", async () => {
    const site = (await createLocation(ws, owner, { name: `tmp-${randomUUID().slice(0, 5)}`, businessId: bizA } as never)).id;
    await archiveLocation(ws, owner, site);
    const k1 = await seed(bizA); await refused(k1, () => delegateProcessTask({ workspaceId: ws, actorId: sup, taskKey: k1, assignedUserId: whole, locationId: site }), /no longer active|not available/i);
    const arch = (await db.ownerBusiness.create({ data: { id: randomUUID(), workspaceId: ws, name: "Gone", businessType: "generic_local_service", createdBy: owner, isActive: false } as never })).id;
    await db.membershipBusinessScope.create({ data: { id: randomUUID(), workspaceId: ws, userId: whole, businessId: arch, createdById: owner } }).catch(() => undefined);
    const k2 = await seed(arch); await refused(k2, () => delegateProcessTask({ workspaceId: ws, actorId: sup, taskKey: k2, assignedUserId: whole }), /./);
  });

  it("repeated identical submissions are idempotent; a changed payload is refused without a second task", async () => {
    const k = await seed(bizNoSite);
    const a = await delegateProcessTask({ workspaceId: ws, actorId: sup, taskKey: k, assignedUserId: whole });
    const b = await delegateProcessTask({ workspaceId: ws, actorId: sup, taskKey: k, assignedUserId: whole });
    expect(b.taskId).toBe(a.taskId); expect(b.alreadyDelegated).toBe(true);
    expect(await db.delegatedTask.count({ where: { workspaceId: ws, processExecutionTaskKey: k } })).toBe(1);
    await expect(delegateProcessTask({ workspaceId: ws, actorId: sup, taskKey: k, assignedUserId: capped })).rejects.toThrow(/already delegated/i);
    expect(await db.delegatedTask.count({ where: { workspaceId: ws, processExecutionTaskKey: k } })).toBe(1);
  });

  it("a multi-package plan is all-or-nothing: one ineligible package rolls the whole submission back (no work order, no task, no proof requirement)", async () => {
    const k = await seed(bizNoSite, { costEstimate: "0.10" });
    const before = await footprint(k);
    await expect(planProcessWorkBreakdown({ workspaceId: ws, actorId: sup, taskKey: k, packages: [
      { key: "p1", title: "ok", assignedUserId: whole, amountCents: 5, evidenceFor: ["invoice matched"] },
      { key: "p2", title: "bad", assignedUserId: plain, amountCents: 5 },
    ] as never })).rejects.toThrow(/not eligible/i);
    expect(await footprint(k)).toEqual(before);
    expect(await db.workOrder.count({ where: { workspaceId: ws, title: { contains: "Match invoices" }, status: { in: ["PLANNING", "ACTIVE"] as never } } })).toBe(before.orders);
  });

  describe("financial closure: the finalizer's site access is the canonical rule (site scope OR whole-business scope; an archived site grants nothing)", () => {
    /** a source task whose single delegated package at `locationId` is approved complete with an accepted proof (exposure 400.00 = 40000 minor units) */
    const closable = async (businessId: string, locationId: string, assignee: string) => {
      const taskKey = await seed(businessId);
      const id = randomUUID();
      await db.delegatedTask.create({ data: { id, workspaceId: ws, title: "t", status: DelegatedTaskStatus.APPROVED_COMPLETE, processExecutionTaskKey: taskKey, workPackageKey: "", assignedUserId: assignee, locationId, amountCents: BigInt(40_000), taskType: "process_correction", updatedAt: new Date() } as never });
      await db.proof.create({ data: { id: randomUUID(), workspaceId: ws, taskId: id, proofType: "document", status: ProofStatus.ACCEPTED, duplicateFlagged: false, tamperSuspected: false, updatedAt: new Date() } as never });
      return taskKey;
    };
    const closure = (taskKey: string, businessId: string, actorId: string) => db.$transaction((tx) => assertDelegatedClosureCurrent(tx as never, { workspaceId: ws, taskKey, actorId, businessId, requiredEvidence: [], exposureCents: BigInt(40_000) }));
    const refusedCode = async (p: Promise<unknown>) => { try { await p; return null; } catch (e) { return (e as { reason?: string }).reason ?? String(e); } };

    it("a whole-business finalizer may close work at ANY site of its business; a site-only finalizer only at its own site", async () => {
      const closer = whole; // whole-business assignment on bizA (set up above), plain member
      const k1 = await closable(bizA, siteA2, siteOnly); expect((await closure(k1, bizA, closer)).size).toBe(1);
      const k2 = await closable(bizA, siteA1, whole); expect((await closure(k2, bizA, siteOnly)).size, "the site-scoped finalizer closes work at its own site (assignee is someone else)").toBe(1);
      const k3 = await closable(bizA, siteA2, whole);
      expect(await refusedCode(closure(k3, bizA, siteOnly)), "a site-only scope never widens to a sibling site").toBe("OUT_OF_SCOPE");
    });

    it("an archived site, a revoked whole-business assignment and a changed reporting line each refuse the same closure", async () => {
      const site = (await createLocation(ws, owner, { name: `cl-${randomUUID().slice(0, 5)}`, businessId: bizA } as never)).id;
      const k1 = await closable(bizA, site, siteOnly);
      expect((await closure(k1, bizA, whole)).size).toBe(1);
      await archiveLocation(ws, owner, site);
      expect(await refusedCode(closure(k1, bizA, whole)), "an archived site grants nothing").toBe("OUT_OF_SCOPE");
      const k2 = await closable(bizA, siteA2, siteOnly);
      const extra = randomUUID(); await db.user.create({ data: { id: extra, email: `cmb-c-${extra}@test.local`, name: "c", isActive: true, hashedPassword: "x", updatedAt: new Date() } });
      await db.workspaceMembership.create({ data: { userId: extra, workspaceId: ws, role: "member" } });
      await scopeMemberToBusiness(ws, owner, bizA, { userId: extra });
      expect((await closure(k2, bizA, extra)).size).toBe(1);
      await revokeMemberBusinessScope(ws, owner, bizA, { userId: extra });
      expect(await refusedCode(closure(k2, bizA, extra))).toBe("OUT_OF_SCOPE");
      // reporting line: once any line exists, a non-owner finalizer may only close work done by their own reports
      await scopeMemberToBusiness(ws, owner, bizA, { userId: extra });
      await db.workspaceMembership.updateMany({ where: { workspaceId: ws, userId: siteOnly }, data: { managerId: sup } });
      expect(await refusedCode(closure(k2, bizA, extra)), "the assignee no longer reports (directly or indirectly) to the finalizer").toBe("OUT_OF_SCOPE");
      await db.workspaceMembership.updateMany({ where: { workspaceId: ws, userId: siteOnly }, data: { managerId: extra } });
      expect((await closure(k2, bizA, extra)).size).toBe(1);
      await db.workspaceMembership.updateMany({ where: { workspaceId: ws, userId: siteOnly }, data: { managerId: null } });
    });

    it("separation of duties: the person who did the packaged work cannot close it", async () => {
      const k = await closable(bizA, siteA1, whole);
      expect(await refusedCode(closure(k, bizA, whole))).toBe("SEPARATION_OF_DUTY");
    });
  });
});
