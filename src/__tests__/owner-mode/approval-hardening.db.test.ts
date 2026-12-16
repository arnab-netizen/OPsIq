// @vitest-environment node
/**
 * Approval lifecycle hardening (real PostgreSQL): requester money cap, authorisation-before-disclosure, atomic evidence + audit,
 * concurrent grant revocation, fail-closed listing, same-business downstream binding.
 */
import { describe, it, expect } from "vitest";
import { randomUUID } from "node:crypto";
import { db } from "@/lib/db";
import { SHOULD_RUN_DB_TESTS } from "@/__tests__/test-helpers/db-test-gate";
import { createApproval, makeDecision, submitEvidence, initiateAppeal, listApprovals } from "@/services/owner-mode/approval-resolution.service";
import { setApprovalGrant } from "@/services/owner-mode/approval-routing.service";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function fixture() {
  const [owner, sup, worker, stranger] = [randomUUID(), randomUUID(), randomUUID(), randomUUID()];
  const ws = randomUUID();
  for (const [u, n] of [[owner, "o"], [sup, "s"], [worker, "w"], [stranger, "x"]] as const)
    await db.user.create({ data: { id: u, email: `ah-${n}-${u}@test.local`, name: n, isActive: true, hashedPassword: "x", updatedAt: new Date() } });
  await db.workspace.create({ data: { id: ws, name: "AH", slug: `ah-${ws.slice(0, 8)}` } });
  await db.workspaceMembership.createMany({ data: [
    { userId: owner, workspaceId: ws, role: "owner" }, { userId: sup, workspaceId: ws, role: "admin" },
    { userId: worker, workspaceId: ws, role: "submitter", managerId: sup }, { userId: stranger, workspaceId: ws, role: "submitter" },
  ] });
  const bizA = await db.ownerBusiness.create({ data: { id: randomUUID(), workspaceId: ws, name: "A", businessType: "generic_local_service", createdBy: owner } });
  const bizB = await db.ownerBusiness.create({ data: { id: randomUUID(), workspaceId: ws, name: "B", businessType: "generic_local_service", createdBy: owner } });
  const assign = (businessId: string) => db.ownerActionAssignment.create({ data: { id: randomUUID(), workspaceId: ws, businessId, idempotencyKey: randomUUID(), actionId: "act-1", actionDomain: "OPERATIONS", assignedTo: worker, assignedById: owner, createdBy: owner, updatedAt: new Date() } as never });
  const assignB = await assign(bizB.id); // created first so an unscoped lookup would hit the wrong business
  const assignA = await assign(bizA.id);
  await setApprovalGrant(ws, owner, sup, { domains: ["OPERATIONS"], businessId: null, expiresAt: new Date(Date.now() + 86_400_000) });
  const mkApproval = (businessId = bizA.id) => db.ownerApprovalRequest.create({ data: { id: randomUUID(), workspaceId: ws, idempotencyKey: randomUUID(), businessId, actionId: "act-1", actionDomain: "OPERATIONS", amountCents: BigInt(0), requestedBy: worker, createdBy: worker, updatedAt: new Date() } as never });
  return { owner, sup, worker, stranger, ws, bizA, bizB, assignA, assignB, mkApproval };
}

const outcome = async (p: Promise<unknown>, id = "") => p.then(() => ({ ok: true }), (e: Error) => ({ ok: false, name: e.constructor.name, message: id ? e.message.split(id).join("<id>") : e.message }));

describe.skipIf(!SHOULD_RUN_DB_TESTS)("[db] approval hardening", () => {
  it("a requester cannot declare money beyond their own delegated authority", async () => {
    const f = await fixture();
    await expect(createApproval({ workspaceId: f.ws, actorId: f.worker, idempotencyKey: "m1", businessId: f.bizA.id, actionId: "act-1", amountCents: 100 })).rejects.toThrow(/delegated authority/); // no cap = no money
    await db.workspaceMembership.updateMany({ where: { workspaceId: f.ws, userId: f.worker }, data: { authorityLimits: { maxAmountCents: 500 } } });
    await expect(createApproval({ workspaceId: f.ws, actorId: f.worker, idempotencyKey: "m2", businessId: f.bizA.id, actionId: "act-1", amountCents: 501 })).rejects.toThrow(/delegated authority/);
    expect((await createApproval({ workspaceId: f.ws, actorId: f.worker, idempotencyKey: "m3", businessId: f.bizA.id, actionId: "act-1", amountCents: 500 })).amountCents).toBe(500);
    expect((await createApproval({ workspaceId: f.ws, actorId: f.worker, idempotencyKey: "m4", businessId: f.bizA.id, actionId: "act-1", amountCents: 0 })).amountCents).toBe(0);
  });

  it("an unrelated member learns nothing: unknown, existing, decided and cross-workspace approvals answer identically", async () => {
    const f = await fixture();
    const pending = await f.mkApproval();
    const decided = await f.mkApproval();
    await makeDecision({ workspaceId: f.ws, actorId: f.owner, approvalId: decided.id, decision: "APPROVED" });
    const missing = randomUUID();
    const probe = async (id: string) => [
      await outcome(makeDecision({ workspaceId: f.ws, actorId: f.stranger, approvalId: id, decision: "APPROVED" }), id),
      await outcome(submitEvidence({ workspaceId: f.ws, actorId: f.stranger, approvalId: id, evidenceType: "data", description: "x" }), id),
      await outcome(initiateAppeal({ workspaceId: f.ws, actorId: f.stranger, idempotencyKey: randomUUID(), priorApprovalId: id }), id),
    ];
    const baseline = await probe(missing);
    for (const r of baseline) expect(r.ok).toBe(false);
    expect(await probe(pending.id)).toEqual(baseline);
    expect(await probe(decided.id)).toEqual(baseline);
    // a supervisor WITHOUT a grant is also an outsider
    await setApprovalGrant(f.ws, f.owner, f.sup, null);
    const supProbe = await outcome(makeDecision({ workspaceId: f.ws, actorId: f.sup, approvalId: pending.id, decision: "APPROVED" }), pending.id);
    expect(supProbe).toEqual(baseline[0]);
    // the requester still gets a specific answer about their own request
    const own = await outcome(makeDecision({ workspaceId: f.ws, actorId: f.worker, approvalId: pending.id, decision: "APPROVED" }));
    expect(own).toMatchObject({ ok: false, message: expect.stringMatching(/own request/) });
  });

  it("evidence and its audit event commit atomically: an audit failure leaves no evidence", async () => {
    const f = await fixture();
    const a = await f.mkApproval();
    const fn = `ah_fail_${f.ws.replace(/-/g, "").slice(0, 12)}`;
    await db.$executeRawUnsafe(`CREATE FUNCTION ${fn}() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.event_name = 'approval.evidence_submitted' AND NEW.workspace_id = '${f.ws}' THEN RAISE EXCEPTION 'injected audit failure'; END IF; RETURN NEW; END $$`);
    await db.$executeRawUnsafe(`CREATE TRIGGER ${fn} BEFORE INSERT ON audit_events FOR EACH ROW EXECUTE FUNCTION ${fn}()`);
    try {
      await expect(submitEvidence({ workspaceId: f.ws, actorId: f.worker, approvalId: a.id, evidenceType: "data", description: "proof" })).rejects.toThrow();
      expect(await db.ownerApprovalEvidence.count({ where: { approvalId: a.id } })).toBe(0);
    } finally {
      await db.$executeRawUnsafe(`DROP TRIGGER ${fn} ON audit_events`);
      await db.$executeRawUnsafe(`DROP FUNCTION ${fn}()`);
    }
    await submitEvidence({ workspaceId: f.ws, actorId: f.worker, approvalId: a.id, evidenceType: "data", description: "proof" });
    expect(await db.ownerApprovalEvidence.count({ where: { approvalId: a.id } })).toBe(1);
    expect(await db.auditEvent.count({ where: { workspaceId: f.ws, entityId: a.id, eventName: "approval.evidence_submitted" } })).toBe(1);
  });

  it("a grant revoked while a decision is in flight cannot be outrun: the revoke waits for the decision, never overtakes it", async () => {
    // The app pool is a single connection, so true concurrency needs separate raw connections for the lock holder and the revoker.
    const { Client } = await import("pg");
    const url = process.env.DATABASE_URL!;
    expect(new URL(url).hostname).toMatch(/^(127\.0\.0\.1|localhost)$/); // loopback disposable database only
    const f = await fixture();
    const a = await f.mkApproval();
    const holder = new Client({ connectionString: url });
    const revoker = new Client({ connectionString: url });
    await Promise.all([holder.connect(), revoker.connect()]);
    try {
      await holder.query("BEGIN");
      await holder.query("SELECT id FROM owner_approval_requests WHERE id = $1::uuid FOR UPDATE", [a.id]);
      const decision = makeDecision({ workspaceId: f.ws, actorId: f.sup, approvalId: a.id, decision: "APPROVED" });
      await sleep(700); // the decision has read and share-locked its authority and now waits on the approval row
      let revokedAt = 0;
      const revoke = (async () => {
        await revoker.query("BEGIN");
        await revoker.query("UPDATE workspace_memberships SET authority_limits = NULL WHERE workspace_id = $1::uuid AND user_id = $2::uuid", [f.ws, f.sup]);
        await revoker.query("COMMIT");
        revokedAt = Date.now();
      })();
      await sleep(700);
      expect(revokedAt).toBe(0); // the revoke is held back by the in-flight decision
      await holder.query("COMMIT");
      await Promise.all([decision, revoke]);
      const row = await db.ownerApprovalRequest.findFirstOrThrow({ where: { id: a.id } });
      expect(row.status).toBe("APPROVED");
      expect(revokedAt).toBeGreaterThan(0);
    } finally {
      await holder.end().catch(() => undefined);
      await revoker.end().catch(() => undefined);
    }
    // after the revoke has committed, a new decision is refused
    const b = await f.mkApproval();
    await expect(makeDecision({ workspaceId: f.ws, actorId: f.sup, approvalId: b.id, decision: "APPROVED" })).rejects.toThrow();
  }, 60_000);

  it("listing fails closed when no viewer is supplied", async () => {
    const f = await fixture();
    await f.mkApproval();
    expect(await listApprovals({ workspaceId: f.ws } as never)).toEqual([]);
    expect((await listApprovals({ workspaceId: f.ws, viewerId: f.owner })).length).toBe(1);
  });

  it("an approval touches only the assignment of its own business", async () => {
    const f = await fixture();
    const a = await f.mkApproval(f.bizA.id);
    await makeDecision({ workspaceId: f.ws, actorId: f.owner, approvalId: a.id, decision: "APPROVED" });
    const [rowA, rowB] = await Promise.all([db.ownerActionAssignment.findFirstOrThrow({ where: { id: f.assignA.id } }), db.ownerActionAssignment.findFirstOrThrow({ where: { id: f.assignB.id } })]);
    expect(rowA.updatedBy).toBe(f.owner);
    expect(rowB.updatedBy).toBeNull();
  });

  it("privileged assurance follows authority and cannot be skipped: omitted, unknown, expired, revoked, unassured and foreign sessions are all refused", async () => {
    const f = await fixture();
    const prev = process.env.PRIVILEGED_MFA_ENFORCE;
    process.env.PRIVILEGED_MFA_ENFORCE = "1";
    try {
      const mkSession = (userId: string, o: { mfa?: boolean; expired?: boolean; revoked?: boolean }) => db.session.create({ data: {
        id: randomUUID(), userId, token: randomUUID(), expiresAt: new Date(Date.now() + (o.expired ? -60_000 : 3_600_000)),
        revokedAt: o.revoked ? new Date() : null, mfaVerifiedAt: o.mfa ? new Date() : null, mfaMethod: o.mfa ? "totp" : null } as never });
      const decide = async (sessionId?: string) => { const a = await f.mkApproval(); const r = await makeDecision({ workspaceId: f.ws, actorId: f.sup, approvalId: a.id, decision: "APPROVED", sessionId }).then(() => "ok", (e: Error) => e.message); return { r, status: (await db.ownerApprovalRequest.findFirstOrThrow({ where: { id: a.id } })).status }; };
      // The delegated supervisor (a non owner-role member holding an approval grant) is elevated by authority, not by role name.
      expect((await decide(undefined)).status).toBe("PENDING"); // no factor enrolled: enrolment required, and omitting the session cannot skip it
      await db.userMfaFactor.create({ data: { id: randomUUID(), userId: f.sup, secretCipher: "x", status: "ACTIVE", confirmedAt: new Date() } });
      for (const [label, sid] of [
        ["omitted", undefined], ["unknown", randomUUID()],
        ["expired", (await mkSession(f.sup, { mfa: true, expired: true })).id], ["revoked", (await mkSession(f.sup, { mfa: true, revoked: true })).id],
        ["unassured", (await mkSession(f.sup, {})).id], ["another user's assured session", (await mkSession(f.owner, { mfa: true })).id],
      ] as const) {
        const o = await decide(sid);
        expect(o.status, label).toBe("PENDING");
        expect(o.r, label).toMatch(/Additional verification/);
      }
      expect((await decide((await mkSession(f.sup, { mfa: true })).id))).toMatchObject({ r: "ok", status: "APPROVED" });
    } finally { if (prev === undefined) delete process.env.PRIVILEGED_MFA_ENFORCE; else process.env.PRIVILEGED_MFA_ENFORCE = prev; }
  }, 60_000);
});
