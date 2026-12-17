/**
 * /api/owner/approval authorisation matrix through the REAL canonical enforcement and REAL policy resolution
 * (only the authenticated session identity is supplied by the test). Real PostgreSQL, loopback only.
 *
 * Run: TEST_WITH_DB=true npx vitest run src/__tests__/api/owner/approval/approval-route-matrix.db.test.ts
 */
import { describe, it, expect, vi, beforeAll, afterAll } from "vitest";
import { randomUUID } from "crypto";
import { NextRequest } from "next/server";
import { db } from "@/lib/db";
import { SHOULD_RUN_DB_TESTS } from "@/__tests__/test-helpers/db-test-gate";
import { seedProcessTask } from "@/__tests__/test-helpers/process-task-seed";
import { seedPlanEntitlement } from "@/__tests__/test-helpers/plan-entitlement";
import { setApprovalGrant } from "@/services/owner-mode/approval-routing.service";

let currentUser: string | null = null;
const currentSessionId = randomUUID();
const session = () => ({ user: { id: currentUser!, email: "x@example.com", name: "X", isActive: true }, sessionId: currentSessionId, expiresAt: new Date(Date.now() + 86400000) });
vi.mock("@/services/auth", async (orig) => {
  const actual = await orig<typeof import("@/services/auth")>();
  return {
    ...actual,
    getSessionFact: vi.fn(async () => (currentUser ? { valid: true, session: session() } : { valid: false, reason: "NO_SESSION" })),
    getSession: vi.fn(async () => (currentUser ? session() : null)),
    // Real policy resolution (membership + role assignments read from the database) for the authenticated test identity.
    getPolicyContextFact: vi.fn(async (workspaceId?: string) => {
      const policy = currentUser ? await actual.runPolicyContextReads(db, session() as never, workspaceId) : null;
      return policy ? { valid: true, policy } : { valid: false, reason: "not_found" };
    }),
  };
});

type Method = "GET" | "POST" | "PATCH";
async function call(user: string | null, method: Method, body?: unknown, query = "") {
  currentUser = user;
  const mod = await import("@/app/api/owner/approval/route");
  const req = new NextRequest(`http://localhost/api/owner/approval${query}`, { method, ...(body !== undefined ? { body: typeof body === "string" ? body : JSON.stringify(body), headers: { "content-type": "application/json" } } : {}) });
  const res = await mod[method](req, { params: Promise.resolve({}) });
  const text = await res.text();
  let json: unknown = null;
  try { json = JSON.parse(text); } catch { /* non-JSON error body */ }
  return { status: res.status, json: json as Record<string, unknown> | null, text };
}

describe.skipIf(!SHOULD_RUN_DB_TESTS)("[db] /api/owner/approval authorisation matrix", () => {
  const id = () => randomUUID();
  const u = { owner: id(), sup: id(), worker: id(), peer: id(), stranger: id(), expired: id(), otherBiz: id(), lowCeiling: id(), suspended: id(), offboarded: id(), foreign: id() };
  const ws = id(); const wsForeign = id();
  let bizA = ""; let bizB = ""; let planFx: Awaited<ReturnType<typeof seedPlanEntitlement>> | null = null;
  const future = () => new Date(Date.now() + 86_400_000);

  const mkApproval = async (over: Record<string, unknown> = {}) => (await db.ownerApprovalRequest.create({ data: { id: id(), workspaceId: ws, idempotencyKey: id(), businessId: bizA, actionId: "act-1", actionDomain: "OPERATIONS", amountCents: BigInt(0), requestedBy: u.worker, createdBy: u.worker, updatedAt: new Date(), ...over } as never })).id;

  beforeAll(async () => {
    for (const [k, v] of Object.entries(u)) await db.user.create({ data: { id: v, email: `rm-${k}-${v}@test.local`, name: k, isActive: true, hashedPassword: "x", updatedAt: new Date() } });
    for (const [wid, tag] of [[ws, "a"], [wsForeign, "f"]] as const) await db.workspace.create({ data: { id: wid, name: `RM ${tag}`, slug: `rm-${tag}-${wid.slice(0, 8)}` } });
    await db.workspaceMembership.createMany({ data: [
      { userId: u.owner, workspaceId: ws, role: "owner" }, { userId: u.sup, workspaceId: ws, role: "admin" },
      { userId: u.worker, workspaceId: ws, role: "submitter", managerId: u.sup, authorityLimits: { maxAmountCents: 500 } }, { userId: u.peer, workspaceId: ws, role: "admin" },
      { userId: u.stranger, workspaceId: ws, role: "submitter" }, { userId: u.expired, workspaceId: ws, role: "admin" }, { userId: u.otherBiz, workspaceId: ws, role: "admin" },
      { userId: u.lowCeiling, workspaceId: ws, role: "admin" },
      { userId: u.suspended, workspaceId: ws, role: "admin", suspendedAt: new Date() }, { userId: u.offboarded, workspaceId: ws, role: "admin", isActive: false, offboardedAt: new Date() },
      { userId: u.foreign, workspaceId: wsForeign, role: "owner" },
    ] });
    for (const k of ["owner", "sup", "peer", "expired", "otherBiz", "suspended", "offboarded", "foreign"] as const)
      await db.userRoleAssignment.create({ data: { id: id(), userId: u[k], role: "admin_or_portfolio_manager", scope: "workspace", scopeId: k === "foreign" ? wsForeign : ws } });
    // supervisors in the worker's reporting line (expired / otherBiz / lowCeiling report to sup's subtree via worker chain)
    await db.workspaceMembership.updateMany({ where: { workspaceId: ws, userId: { in: [u.expired, u.otherBiz, u.lowCeiling, u.suspended, u.offboarded] } }, data: {} });
    bizA = (await db.ownerBusiness.create({ data: { id: id(), workspaceId: ws, name: "A", businessType: "generic_local_service", createdBy: u.owner } })).id;
    bizB = (await db.ownerBusiness.create({ data: { id: id(), workspaceId: ws, name: "B", businessType: "generic_local_service", createdBy: u.owner } })).id;
    await db.ownerActionAssignment.create({ data: { id: id(), workspaceId: ws, businessId: bizA, idempotencyKey: id(), actionId: "act-1", actionDomain: "OPERATIONS", assignedTo: u.worker, assignedById: u.owner, createdBy: u.owner, updatedAt: new Date() } as never });
    await seedProcessTask({ workspaceId: ws, businessId: bizA, taskKey: "act-1" });
    // reporting chain: worker -> sup -> {expired, otherBiz, lowCeiling, suspended, offboarded} (all above the worker through sup)
    for (const k of ["expired", "otherBiz", "suspended", "offboarded"] as const) await db.workspaceMembership.updateMany({ where: { workspaceId: ws, userId: u.sup }, data: { managerId: u[k] } }); // last write wins; chain rebuilt below
    await db.workspaceMembership.updateMany({ where: { workspaceId: ws, userId: u.sup }, data: { managerId: u.expired } });
    await db.workspaceMembership.updateMany({ where: { workspaceId: ws, userId: u.expired }, data: { managerId: u.otherBiz } });
    await db.workspaceMembership.updateMany({ where: { workspaceId: ws, userId: u.otherBiz }, data: { managerId: u.lowCeiling } });
    await db.workspaceMembership.updateMany({ where: { workspaceId: ws, userId: u.lowCeiling }, data: { managerId: u.suspended } });
    await db.workspaceMembership.updateMany({ where: { workspaceId: ws, userId: u.suspended }, data: { managerId: u.offboarded } });
    await setApprovalGrant(ws, u.owner, u.sup, { domains: ["OPERATIONS"], businessId: bizA, expiresAt: future(), maxAmountCents: 1000 });
    await setApprovalGrant(ws, u.owner, u.expired, { domains: ["OPERATIONS"], expiresAt: future(), maxAmountCents: 1000 });
    await db.workspaceMembership.updateMany({ where: { workspaceId: ws, userId: u.expired }, data: { authorityLimits: { approvalGrant: { domains: ["OPERATIONS"], businessId: null, expiresAt: new Date(Date.now() - 1000).toISOString(), maxAmountCents: 1000 } } } });
    await setApprovalGrant(ws, u.owner, u.otherBiz, { domains: ["OPERATIONS"], businessId: bizB, expiresAt: future(), maxAmountCents: 1000 });
    await setApprovalGrant(ws, u.owner, u.lowCeiling, { domains: ["OPERATIONS"], expiresAt: future(), maxAmountCents: 10 });
    planFx = await seedPlanEntitlement([ws, wsForeign], ["approval_resolution"]).catch(() => null);
  }, 60_000);

  afterAll(async () => { currentUser = null; });

  it("POST: only an active member assigned to the action may request; money is bounded by the requester's own authority; input is validated", async () => {
    const body = (extra: Record<string, unknown> = {}) => ({ idempotencyKey: id(), businessId: bizA, actionId: "act-1", amountCents: 100, ...extra });
    expect((await call(u.worker, "POST", body())).status).toBe(201);
    // The owner decides directly (PATCH) and does not raise requests: APPROVAL_REQUEST is a delegate capability, not in the owner-scoped set.
    expect((await call(u.owner, "POST", body())).status).toBe(403);
    expect((await call(u.stranger, "POST", body())).status).toBe(403); // not assigned
    expect((await call(u.suspended, "POST", body())).status).toBeGreaterThanOrEqual(401);
    expect((await call(u.offboarded, "POST", body())).status).toBeGreaterThanOrEqual(401);
    expect((await call(u.foreign, "POST", body())).status).toBeGreaterThanOrEqual(403); // other workspace owner: no access here
    expect((await call(u.worker, "POST", body({ amountCents: 501 }))).status).toBe(400); // beyond own delegated authority
    expect((await call(u.worker, "POST", body({ amountCents: -1 }))).status).toBe(400);
    expect((await call(u.worker, "POST", "{not json")).status).toBe(400);
    expect((await call(null, "POST", body())).status).toBe(401);
  });

  it("GET: each member sees only what they raised or may decide; outsiders and inactive members see nothing", async () => {
    const mine = await mkApproval();
    const reserved = await mkApproval({ actionDomain: "FINANCE" });
    const idsFor = async (user: string) => { const r = await call(user, "GET"); return { status: r.status, ids: ((r.json?.approvals as Array<{ id: string }>) ?? []).map((a) => a.id) }; };
    const owner = await idsFor(u.owner); expect(owner.ids).toEqual(expect.arrayContaining([mine, reserved]));
    const sup = await idsFor(u.sup); expect(sup.ids).toContain(mine); expect(sup.ids).not.toContain(reserved);
    const worker = await idsFor(u.worker); expect(worker.ids).toEqual(expect.arrayContaining([mine, reserved]));
    for (const k of ["peer", "stranger", "expired", "otherBiz"] as const) { const r = await idsFor(u[k]); expect(r.ids).not.toContain(mine); expect(r.ids).not.toContain(reserved); }
    for (const k of ["suspended", "offboarded", "foreign"] as const) { const r = await idsFor(u[k]); expect(r.ids).toEqual([]); }
    expect((await call(null, "GET")).status).toBe(401);
  });

  it("PATCH decide: authority is owner, or a live in-scope grant on a zero-exposure bound request (ceilings are not honoured); everyone else is refused without disclosure", async () => {
    const decide = (user: string | null, approvalId: string, decision = "APPROVED") => call(user, "PATCH", { action: "decide", approvalId, decision });
    const unknown = (await decide(u.stranger, id())).status;
    for (const k of ["peer", "stranger", "expired", "otherBiz", "suspended", "offboarded"] as const) {
      const a = await mkApproval();
      const r = await decide(u[k], a);
      expect([unknown, 401, 403]).toContain(r.status); // never a distinguishable "exists" answer
      expect((await db.ownerApprovalRequest.findFirstOrThrow({ where: { id: a } })).status).toBe("PENDING");
    }
    const self = await mkApproval(); expect((await decide(u.worker, self)).status).toBe(403); // separation of duties (requester knows it exists)
    const reservedA = await mkApproval({ actionDomain: "FINANCE" }); expect((await decide(u.sup, reservedA)).status).toBe(unknown); // owner-reserved
    const big = await mkApproval({ amountCents: BigInt(1001) }); expect((await decide(u.sup, big)).status).toBe(unknown); // above the ceiling
    const withinCeiling = await mkApproval({ amountCents: BigInt(100) }); expect((await decide(u.sup, withinCeiling)).status).toBe(unknown); // declared exposure is never trusted: owner-reserved even inside the grant ceiling
    const undeclared = await mkApproval({ amountCents: null }); expect((await decide(u.sup, undeclared)).status).toBe(unknown); // undeclared exposure
    const ok = await mkApproval(); expect((await decide(u.sup, ok)).status).toBe(200);
    expect((await decide(u.owner, ok, "REJECTED")).status).toBe(400); // stale / already decided
    for (const a of [reservedA, big, withinCeiling, undeclared]) expect((await decide(u.owner, a)).status).toBe(200); // the owner can always operate their business
    expect((await call(u.owner, "PATCH", { action: "decide", approvalId: "not-a-uuid", decision: "APPROVED" })).status).toBe(400);
    expect((await call(u.owner, "PATCH", { action: "decide", approvalId: id(), decision: "MAYBE" })).status).toBe(400);
    expect((await call(null, "PATCH", { action: "decide", approvalId: ok, decision: "APPROVED" })).status).toBe(401);
  });

  it("PATCH submit_evidence / initiate_appeal: participants only, state-guarded, outsiders get the unknown-id answer", async () => {
    const ev = (user: string, approvalId: string) => call(user, "PATCH", { action: "submit_evidence", approvalId, evidenceType: "data", description: "proof" });
    const a = await mkApproval();
    const unknown = (await ev(u.stranger, id())).status;
    expect((await ev(u.stranger, a)).status).toBe(unknown);
    expect((await ev(u.peer, a)).status).toBe(unknown);
    expect((await ev(u.worker, a)).status).toBe(200);
    expect((await ev(u.sup, a)).status).toBe(200);
    expect((await ev(u.owner, a)).status).toBe(200);
    expect((await call(u.owner, "PATCH", { action: "decide", approvalId: a, decision: "REJECTED" })).status).toBe(200);
    expect((await ev(u.worker, a)).status).toBe(400); // decided approvals accept no evidence
    const appeal = (user: string, priorApprovalId: string) => call(user, "PATCH", { action: "initiate_appeal", idempotencyKey: id(), priorApprovalId });
    expect((await appeal(u.stranger, a)).status).toBe(unknown);
    expect((await appeal(u.worker, a)).status).toBe(201);
    const pending = await mkApproval(); expect((await appeal(u.worker, pending)).status).toBe(400); // only REJECTED approvals can be appealed
    expect((await appeal(u.worker, id())).status).toBe(unknown);
  });

  it("PATCH decide: privileged step-up is enforced for elevated approvers when the owner enables it", async () => {
    const prev = process.env.PRIVILEGED_MFA_ENFORCE;
    process.env.PRIVILEGED_MFA_ENFORCE = "1";
    try {
      const a = await mkApproval();
      const r = await call(u.owner, "PATCH", { action: "decide", approvalId: a, decision: "APPROVED" });
      expect(r.status).toBe(403); // no assured session / enrolled factor
      expect((await db.ownerApprovalRequest.findFirstOrThrow({ where: { id: a } })).status).toBe("PENDING");
    } finally { if (prev === undefined) delete process.env.PRIVILEGED_MFA_ENFORCE; else process.env.PRIVILEGED_MFA_ENFORCE = prev; }
  });

  it("commercial entitlement: a workspace without the approval_resolution capability cannot resolve approvals", async () => {
    const unpaid = id(); const unpaidOwner = id();
    await db.user.create({ data: { id: unpaidOwner, email: `rm-unpaid-${unpaidOwner}@test.local`, name: "unpaid", isActive: true, hashedPassword: "x", updatedAt: new Date() } });
    await db.workspace.create({ data: { id: unpaid, name: "RM unpaid", slug: `rm-u-${unpaid.slice(0, 8)}` } });
    await db.workspaceMembership.create({ data: { userId: unpaidOwner, workspaceId: unpaid, role: "owner" } });
    await db.userRoleAssignment.create({ data: { id: id(), userId: unpaidOwner, role: "admin_or_portfolio_manager", scope: "workspace", scopeId: unpaid } });
    const biz = await db.ownerBusiness.create({ data: { id: id(), workspaceId: unpaid, name: "U", businessType: "generic_local_service", createdBy: unpaidOwner } });
    const approval = await db.ownerApprovalRequest.create({ data: { id: id(), workspaceId: unpaid, idempotencyKey: id(), businessId: biz.id, actionDomain: "OPERATIONS", amountCents: BigInt(0), requestedBy: unpaidOwner, createdBy: unpaidOwner, updatedAt: new Date() } as never });
    const prev = process.env.BILLING_PAYWALL_ENFORCEMENT;
    process.env.BILLING_PAYWALL_ENFORCEMENT = "on"; // the owner-controlled paywall switch
    try {
      const r = await call(unpaidOwner, "PATCH", { action: "decide", approvalId: approval.id, decision: "APPROVED" });
      expect(r.status).toBe(402);
      expect((await db.ownerApprovalRequest.findFirstOrThrow({ where: { id: approval.id } })).status).toBe("PENDING");
      const paid = await mkApproval(); // the entitled workspace still resolves approvals under the same switch
      expect((await call(u.owner, "PATCH", { action: "decide", approvalId: paid, decision: "APPROVED" })).status).toBe(200);
    } finally { if (prev === undefined) delete process.env.BILLING_PAYWALL_ENFORCEMENT; else process.env.BILLING_PAYWALL_ENFORCEMENT = prev; }
    expect(planFx).not.toBeNull(); // the paid workspaces above ran through a real seeded entitlement
  });
});
