// @vitest-environment node
/** Hierarchical approval routing: supervisors decide routine requests of their reports; owner-reserved, self, sideways and inactive paths are refused. */
import { seedProcessTask } from "../test-helpers/process-task-seed";
import { describe, it, expect } from "vitest";
import { randomUUID } from "node:crypto";
import { db } from "@/lib/db";
import { SHOULD_RUN_DB_TESTS } from "@/__tests__/test-helpers/db-test-gate";
import { makeDecision, listApprovals } from "@/services/owner-mode/approval-resolution.service";
import { resolveApproverEligibility, setApprovalGrant } from "@/services/owner-mode/approval-routing.service";

describe.skipIf(!SHOULD_RUN_DB_TESTS)("[db] approval routing", () => {
  it("routes by reporting line with absence escalation, reserved domains and separation of duties", async () => {
    const [owner, top, mid, worker, peer] = [randomUUID(), randomUUID(), randomUUID(), randomUUID(), randomUUID()];
    const ws = randomUUID();
    for (const [u, n] of [[owner, "o"], [top, "t"], [mid, "m"], [worker, "w"], [peer, "p"]] as const)
      await db.user.create({ data: { id: u, email: `ar-${n}-${u}@test.local`, name: n, isActive: true, hashedPassword: "x", updatedAt: new Date() } });
    await db.workspace.create({ data: { id: ws, name: "AR", slug: `ar-${ws.slice(0, 8)}` } });
    await db.workspaceMembership.createMany({ data: [
      { userId: owner, workspaceId: ws, role: "owner" }, { userId: top, workspaceId: ws, role: "admin" },
      { userId: mid, workspaceId: ws, role: "admin", managerId: top }, { userId: worker, workspaceId: ws, role: "submitter", managerId: mid },
      { userId: peer, workspaceId: ws, role: "admin" },
    ] });
    const future = new Date(Date.now() + 86_400_000);
    const biz0 = await db.ownerBusiness.create({ data: { id: randomUUID(), workspaceId: ws, name: "B0", businessType: "generic_local_service", createdBy: owner } });
    await db.ownerActionAssignment.create({ data: { id: randomUUID(), workspaceId: ws, businessId: biz0.id, idempotencyKey: randomUUID(), actionId: "act-unit", actionDomain: "OPERATIONS", assignedTo: worker, assignedById: owner, createdBy: owner, updatedAt: new Date() } as never });
    await seedProcessTask({ workspaceId: ws, businessId: biz0.id, taskKey: "act-unit" });
    const facts = { businessId: biz0.id, actionId: "act-unit", requestCreatedAt: new Date(Date.now() + 60_000) };
    const q = (actorId: string, actionDomain: string | null = "OPERATIONS") => resolveApproverEligibility({ workspaceId: ws, actorId, requesterId: worker, actionDomain, amountCents: 0, ...facts });
    expect(await q(owner, "FINANCE")).toMatchObject({ eligible: true, basis: "owner" });
    expect(await q(randomUUID())).toMatchObject({ eligible: false }); // non-member fails closed
    expect(await q(mid)).toMatchObject({ eligible: false }); // reporting line alone grants nothing
    await expect(setApprovalGrant(ws, mid, mid, { domains: ["OPERATIONS"], expiresAt: future })).rejects.toThrow(/owner/); // non-owner cannot grant
    await expect(setApprovalGrant(ws, owner, mid, { domains: ["FINANCE"], expiresAt: future })).rejects.toThrow(/routine/); // reserved domain
    await setApprovalGrant(ws, owner, mid, { domains: ["OPERATIONS"], expiresAt: future });
    await setApprovalGrant(ws, owner, top, { domains: ["OPERATIONS"], expiresAt: future });
    expect(await q(mid)).toMatchObject({ eligible: true, basis: "granted_supervisor" });
    expect(await q(top)).toMatchObject({ eligible: true }); // skip-level
    expect(await resolveApproverEligibility({ workspaceId: ws, actorId: mid, requesterId: worker, actionDomain: "OPERATIONS", businessId: null })).toMatchObject({ eligible: false, reason: expect.stringMatching(/exposure/) }); // undeclared exposure is owner-reserved
    await db.workspaceMembership.updateMany({ where: { workspaceId: ws, userId: mid }, data: { authorityLimits: { approvalGrant: { domains: ["OPERATIONS"], businessId: null, expiresAt: "not-a-date", maxAmountCents: 100 } } } });
    expect(await q(mid)).toMatchObject({ eligible: false }); // an unparseable expiry fails closed, never "never expires"
    await setApprovalGrant(ws, owner, mid, { domains: ["OPERATIONS"], expiresAt: future });
    await expect(setApprovalGrant(ws, owner, mid, { domains: ["OPERATIONS"], expiresAt: new Date("invalid") })).rejects.toThrow(/future expiry/);
    expect(await q(peer)).toMatchObject({ eligible: false }); // sideways, no grant
    expect(await q(worker)).toMatchObject({ eligible: false }); // self
    const amt = (n: number | null, actor = mid) => resolveApproverEligibility({ workspaceId: ws, actorId: actor, requesterId: worker, actionDomain: "OPERATIONS", amountCents: n, ...facts });
    expect(await amt(null)).toMatchObject({ eligible: false }); // no declared exposure is owner-reserved (fail closed)
    expect(await amt(0)).toMatchObject({ eligible: true }); // declared zero exposure
    expect(await amt(1)).toMatchObject({ eligible: false }); // default ceiling is 0: any money is owner-reserved
    await setApprovalGrant(ws, owner, mid, { domains: ["OPERATIONS"], expiresAt: future, maxAmountCents: 5000 });
    // The declared amount must equal the task's authoritative recorded exposure (act-unit: zero), so a declared figure alone never confers money authority.
    expect(await amt(1)).toMatchObject({ eligible: false });
    expect(await amt(5000)).toMatchObject({ eligible: false });
    expect(await amt(0)).toMatchObject({ eligible: true });
    await expect(setApprovalGrant(ws, owner, mid, { domains: ["OPERATIONS"], expiresAt: future, maxAmountCents: -1 })).rejects.toThrow(/ceiling/);
    expect(await q(mid, "FINANCE")).toMatchObject({ eligible: false }); // owner-reserved
    expect(await q(mid, null)).toMatchObject({ eligible: false });
    expect(await resolveApproverEligibility({ workspaceId: ws, actorId: mid, requesterId: worker, actionDomain: "OPERATIONS", amountCents: 0, ...facts, now: new Date(Date.now() + 2 * 86_400_000) })).toMatchObject({ eligible: false }); // expired
    await db.workspaceMembership.updateMany({ where: { workspaceId: ws, userId: mid }, data: { suspendedAt: new Date() } }); // absence
    expect(await q(mid)).toMatchObject({ eligible: false });
    expect(await q(top)).toMatchObject({ eligible: true }); // escalates past the absent manager
    await setApprovalGrant(ws, owner, top, null); // revocation
    expect(await q(top)).toMatchObject({ eligible: false });
    await db.workspaceMembership.updateMany({ where: { workspaceId: ws, userId: top }, data: { isActive: false } });
    expect(await q(top)).toMatchObject({ eligible: false }); // inactive
  });

  it("makeDecision: granted supervisor decides a routine request; unauthorised, reserved and concurrent contradictory decisions fail closed", async () => {
    const [owner, sup, worker, stranger] = [randomUUID(), randomUUID(), randomUUID(), randomUUID()];
    const ws = randomUUID();
    for (const [u, n] of [[owner, "o"], [sup, "s"], [worker, "w"], [stranger, "x"]] as const)
      await db.user.create({ data: { id: u, email: `ad-${n}-${u}@test.local`, name: n, isActive: true, hashedPassword: "x", updatedAt: new Date() } });
    await db.workspace.create({ data: { id: ws, name: "AD", slug: `ad-${ws.slice(0, 8)}` } });
    await db.workspaceMembership.createMany({ data: [
      { userId: owner, workspaceId: ws, role: "owner" }, { userId: sup, workspaceId: ws, role: "admin" }, { userId: worker, workspaceId: ws, role: "submitter", managerId: sup },
    ] });
    const biz = await db.ownerBusiness.create({ data: { id: randomUUID(), workspaceId: ws, name: "B", businessType: "generic_local_service", createdBy: owner } });
    // Delegated approval is bound to a live assignment for the same action (server-held domain); it must predate the request.
    await db.ownerActionAssignment.create({ data: { id: randomUUID(), workspaceId: ws, businessId: biz.id, idempotencyKey: randomUUID(), actionId: "act-routine", actionDomain: "OPERATIONS", assignedTo: worker, assignedById: owner, createdBy: owner, updatedAt: new Date() } as never });
    await seedProcessTask({ workspaceId: ws, businessId: biz.id, taskKey: "act-routine" });
    await new Promise((r) => setTimeout(r, 20));
    const mk = (domain: string) => db.ownerApprovalRequest.create({ data: { id: randomUUID(), workspaceId: ws, idempotencyKey: randomUUID(), businessId: biz.id, actionId: domain === "OPERATIONS" ? "act-routine" : null, actionDomain: domain, amountCents: BigInt(0), requestedBy: worker, createdBy: worker, updatedAt: new Date() } as never });
    const routine = await mk("OPERATIONS"), reserved = await mk("FINANCE");
    await expect(makeDecision({ workspaceId: ws, actorId: sup, approvalId: routine.id, decision: "APPROVED" })).rejects.toThrow(/not found/); // reporting line alone grants nothing; an unauthorised caller gets the unknown-id answer
    await setApprovalGrant(ws, owner, sup, { domains: ["OPERATIONS"], businessId: biz.id, expiresAt: new Date(Date.now() + 86_400_000) });
    await expect(makeDecision({ workspaceId: ws, actorId: stranger, approvalId: routine.id, decision: "APPROVED" })).rejects.toThrow(/not found/); // a non-eligible caller learns nothing about the request
    await expect(makeDecision({ workspaceId: ws, actorId: sup, approvalId: reserved.id, decision: "APPROVED" })).rejects.toThrow(/not found/); // owner-reserved: indistinguishable from unknown
    // visibility: owner sees all; granted supervisor sees only what they may decide; requester sees own; stranger sees nothing
    const ids = async (viewerId: string) => (await listApprovals({ workspaceId: ws, viewerId })).map((d) => d.id).sort();
    expect(await ids(owner)).toEqual([routine.id, reserved.id].sort());
    expect(await ids(sup)).toEqual([routine.id]);
    expect(await ids(worker)).toEqual([routine.id, reserved.id].sort());
    expect(await ids(stranger)).toEqual([]);
    // amount ceiling through the real decision path: money above the grant stays owner-reserved
    const big = await db.ownerApprovalRequest.create({ data: { id: randomUUID(), workspaceId: ws, idempotencyKey: randomUUID(), businessId: biz.id, actionDomain: "OPERATIONS", amountCents: BigInt(1), requestedBy: worker, createdBy: worker, updatedAt: new Date() } as never });
    await expect(makeDecision({ workspaceId: ws, actorId: sup, approvalId: big.id, decision: "APPROVED" })).rejects.toThrow(/not found/); // above the grant ceiling: owner-only, not disclosed
    const results = await Promise.allSettled([
      makeDecision({ workspaceId: ws, actorId: sup, approvalId: routine.id, decision: "APPROVED" }),
      makeDecision({ workspaceId: ws, actorId: owner, approvalId: routine.id, decision: "REJECTED" }),
    ]);
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1); // never two contradictory decisions
    const final = await db.ownerApprovalRequest.findFirstOrThrow({ where: { id: routine.id } });
    expect(["APPROVED", "REJECTED"]).toContain(final.status);
    expect(await db.auditEvent.count({ where: { workspaceId: ws, entityId: routine.id, eventName: "approval.decided" } })).toBe(1);
    // revoked authority is evaluated against the LIVE membership: after revocation the supervisor can no longer decide a new request.
    await setApprovalGrant(ws, owner, sup, null);
    const later = await mk("OPERATIONS");
    await expect(makeDecision({ workspaceId: ws, actorId: sup, approvalId: later.id, decision: "APPROVED" })).rejects.toThrow(/not found/); // a revoked supervisor is an outsider: the unknown-id answer
  });
  it("delegated eligibility needs trusted server facts: a declared zero alone, unknown/non-zero cost, owner-required levels, missing task or a finance/budget record keep the decision with the owner", async () => {
    const ws = randomUUID(), owner = randomUUID(), worker = randomUUID(), mid = randomUUID();
    for (const [u, n] of [[owner, "o"], [worker, "w"], [mid, "m"]] as const)
      await db.user.create({ data: { id: u, email: `ar2-${n}-${u}@test.local`, name: n, isActive: true, hashedPassword: "x", updatedAt: new Date() } });
    await db.workspace.create({ data: { id: ws, name: "AR2", slug: `ar2-${ws.slice(0, 8)}` } });
    await db.workspaceMembership.createMany({ data: [
      { userId: owner, workspaceId: ws, role: "owner" }, { userId: mid, workspaceId: ws, role: "admin" }, { userId: worker, workspaceId: ws, role: "submitter", managerId: mid },
    ] });
    const biz = await db.ownerBusiness.create({ data: { id: randomUUID(), workspaceId: ws, name: "B", businessType: "generic_local_service", createdBy: owner } });
    await setApprovalGrant(ws, owner, mid, { domains: ["OPERATIONS"], expiresAt: new Date(Date.now() + 86_400_000) });
    const assign = (actionId: string) => db.ownerActionAssignment.create({ data: { id: randomUUID(), workspaceId: ws, businessId: biz.id, idempotencyKey: randomUUID(), actionId, actionDomain: "OPERATIONS", assignedTo: worker, assignedById: owner, createdBy: owner, updatedAt: new Date() } as never });
    const at = new Date(Date.now() + 60_000);
    const elig = (actionId: string | undefined) => resolveApproverEligibility({ workspaceId: ws, actorId: mid, requesterId: worker, actionDomain: "OPERATIONS", businessId: biz.id, amountCents: 0, actionId, requestCreatedAt: at });
    // missing process task: declared zero confers nothing
    await assign("act-none");
    expect(await elig("act-none")).toMatchObject({ eligible: false });
    expect(await elig(undefined)).toMatchObject({ eligible: false });
    // unknown (null) and non-zero recorded cost
    await assign("act-null"); await seedProcessTask({ workspaceId: ws, businessId: biz.id, taskKey: "act-null", costEstimate: null });
    await assign("act-cost"); await seedProcessTask({ workspaceId: ws, businessId: biz.id, taskKey: "act-cost", costEstimate: 500 });
    expect(await elig("act-null")).toMatchObject({ eligible: false });
    expect(await elig("act-cost")).toMatchObject({ eligible: false });
    // the recorded cost IS the authoritative exposure: the owner-issued ceiling is honoured against it, never against a declared figure
    const at2 = (declared: number) => resolveApproverEligibility({ workspaceId: ws, actorId: mid, requesterId: worker, actionDomain: "OPERATIONS", businessId: biz.id, amountCents: declared, actionId: "act-cost", requestCreatedAt: at });
    expect(await at2(50000)).toMatchObject({ eligible: false, reason: expect.stringMatching(/ceiling/) }); // default ceiling 0
    await setApprovalGrant(ws, owner, mid, { domains: ["OPERATIONS"], expiresAt: new Date(Date.now() + 86_400_000), maxAmountCents: 49999 });
    expect(await at2(50000)).toMatchObject({ eligible: false, reason: expect.stringMatching(/ceiling/) }); // one cent above the ceiling
    await setApprovalGrant(ws, owner, mid, { domains: ["OPERATIONS"], expiresAt: new Date(Date.now() + 86_400_000), maxAmountCents: 50000 });
    expect(await at2(50000)).toMatchObject({ eligible: true, basis: "granted_supervisor" }); // exactly at the ceiling
    // currency: an all-business ceiling is a bare number, so it is comparable only while every active business reports in one currency
    const usd = await db.ownerBusiness.create({ data: { id: randomUUID(), workspaceId: ws, name: "B-USD", businessType: "generic_local_service", currency: "USD", createdBy: owner } });
    expect(await at2(50000)).toMatchObject({ eligible: false, reason: expect.stringMatching(/different currencies/) }); // mixed currencies: owner decides
    await setApprovalGrant(ws, owner, mid, { domains: ["OPERATIONS"], businessId: biz.id, expiresAt: new Date(Date.now() + 86_400_000), maxAmountCents: 50000 });
    expect(await at2(50000)).toMatchObject({ eligible: true, basis: "granted_supervisor" }); // a business-scoped ceiling has one unambiguous currency
    await db.ownerBusiness.update({ where: { id: usd.id }, data: { isActive: false } });
    await setApprovalGrant(ws, owner, mid, { domains: ["OPERATIONS"], expiresAt: new Date(Date.now() + 86_400_000), maxAmountCents: 50000 });
    expect(await at2(50000)).toMatchObject({ eligible: true, basis: "granted_supervisor" }); // single active currency again
    expect(await at2(0)).toMatchObject({ eligible: false, reason: expect.stringMatching(/does not match/) }); // understated declaration
    expect(await at2(100)).toMatchObject({ eligible: false, reason: expect.stringMatching(/does not match/) });
    await db.processExecutionTask.updateMany({ where: { workspaceId: ws, taskKey: "act-cost" }, data: { costEstimate: 501 } });
    expect(await at2(50000)).toMatchObject({ eligible: false }); // exposure raised after the request: stale declaration refused
    await setApprovalGrant(ws, owner, mid, { domains: ["OPERATIONS"], expiresAt: new Date(Date.now() + 86_400_000) });
    // owner-required / never-auto approval levels
    await assign("act-own"); await seedProcessTask({ workspaceId: ws, businessId: biz.id, taskKey: "act-own", approvalLevel: "OWNER_APPROVAL_REQUIRED" });
    await assign("act-never"); await seedProcessTask({ workspaceId: ws, businessId: biz.id, taskKey: "act-never", approvalLevel: "NEVER_AUTO" });
    expect(await elig("act-own")).toMatchObject({ eligible: false });
    expect(await elig("act-never")).toMatchObject({ eligible: false });
    // a finance record under the same id makes the action financial
    const fid = randomUUID();
    await assign(fid); await seedProcessTask({ workspaceId: ws, businessId: biz.id, taskKey: fid });
    expect(await elig(fid)).toMatchObject({ eligible: true });
    await db.ownerBudgetAction.create({ data: { id: fid, workspaceId: ws, businessId: biz.id, sourceKey: "k", title: "t", decisionType: "spend", accountableRole: "owner", reviewInDays: 7, requiredProof: "p", expectedFinancialImpact: "x", verificationMethod: "m", escalationPath: "e", updatedAt: new Date() } as never });
    expect(await elig(fid)).toMatchObject({ eligible: false });
    // assignment changed after the request was raised: not bound
    await assign("act-late"); await seedProcessTask({ workspaceId: ws, businessId: biz.id, taskKey: "act-late" });
    expect(await resolveApproverEligibility({ workspaceId: ws, actorId: mid, requesterId: worker, actionDomain: "OPERATIONS", businessId: biz.id, amountCents: 0, actionId: "act-late", requestCreatedAt: new Date(Date.now() - 3_600_000) })).toMatchObject({ eligible: false });
    // the owner is unaffected
    expect(await resolveApproverEligibility({ workspaceId: ws, actorId: owner, requesterId: worker, actionDomain: "OPERATIONS", businessId: biz.id, amountCents: 500, actionId: "act-cost", requestCreatedAt: at })).toMatchObject({ eligible: true, basis: "owner" });
  });
});
