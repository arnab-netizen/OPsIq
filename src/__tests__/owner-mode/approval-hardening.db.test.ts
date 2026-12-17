// @vitest-environment node
/**
 * Approval lifecycle hardening (real PostgreSQL): requester money cap, authorisation-before-disclosure, atomic evidence + audit,
 * concurrent grant revocation, fail-closed listing, same-business downstream binding.
 */
import { describe, it, expect } from "vitest";
import { randomUUID } from "node:crypto";
import { db } from "@/lib/db";
import { SHOULD_RUN_DB_TESTS } from "@/__tests__/test-helpers/db-test-gate";
import { createApproval, makeDecision, submitEvidence, initiateAppeal, listApprovals, recoverPendingApprovalSignals } from "@/services/owner-mode/approval-resolution.service";
import { seedProcessTask } from "@/__tests__/test-helpers/process-task-seed";
import { setApprovalGrant } from "@/services/owner-mode/approval-routing.service";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function fixture() {
  const [owner, sup, worker, stranger] = [randomUUID(), randomUUID(), randomUUID(), randomUUID()];
  const ws = randomUUID();
  for (const [u, n] of [[owner, "o"], [sup, "s"], [worker, "w"], [stranger, "x"]] as const)
    await db.user.create({ data: { id: u, email: `ah-${n}-${u}@test.local`, name: n, isActive: true, hashedPassword: "x", updatedAt: new Date() } });
  await db.workspace.create({ data: { id: ws, name: "AH", slug: `ah-${ws.slice(0, 8)}` } });
  await db.clientAccount.create({ data: { id: ws, name: `AH ${ws}`, status: "active", visibility: "internal", updatedAt: new Date() } }); // reassessment events reference the client account
  await db.workspaceMembership.createMany({ data: [
    { userId: owner, workspaceId: ws, role: "owner" }, { userId: sup, workspaceId: ws, role: "admin" },
    { userId: worker, workspaceId: ws, role: "submitter", managerId: sup }, { userId: stranger, workspaceId: ws, role: "submitter" },
  ] });
  const bizA = await db.ownerBusiness.create({ data: { id: randomUUID(), workspaceId: ws, name: "A", businessType: "generic_local_service", createdBy: owner } });
  const bizB = await db.ownerBusiness.create({ data: { id: randomUUID(), workspaceId: ws, name: "B", businessType: "generic_local_service", createdBy: owner } });
  const assign = (businessId: string) => db.ownerActionAssignment.create({ data: { id: randomUUID(), workspaceId: ws, businessId, idempotencyKey: randomUUID(), actionId: "act-1", actionDomain: "OPERATIONS", assignedTo: worker, assignedById: owner, createdBy: owner, updatedAt: new Date() } as never });
  await seedProcessTask({ workspaceId: ws, businessId: bizA.id, taskKey: "act-1" });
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

  const AUTHORITY_CHANGES: ReadonlyArray<[string, string]> = [
    ["grant revoked", "UPDATE workspace_memberships SET authority_limits = NULL WHERE workspace_id = $1::uuid AND user_id = $2::uuid"],
    ["grant expired", "UPDATE workspace_memberships SET authority_limits = jsonb_set(authority_limits, '{approvalGrant,expiresAt}', to_jsonb((now() - interval '1 minute')::text)) WHERE workspace_id = $1::uuid AND user_id = $2::uuid"],
    ["approver suspended", "UPDATE workspace_memberships SET suspended_at = now() WHERE workspace_id = $1::uuid AND user_id = $2::uuid"],
    ["approver offboarded", "UPDATE workspace_memberships SET offboarded_at = now(), is_active = false WHERE workspace_id = $1::uuid AND user_id = $2::uuid"],
  ];
  for (const [label, changeSql] of AUTHORITY_CHANGES)
  it(`${label} while a decision is in flight cannot be outrun: the change waits for the decision, never overtakes it`, async () => {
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
        await revoker.query(changeSql, [f.ws, f.sup]);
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
    // after the change has committed, a new decision is refused
    const b = await f.mkApproval();
    await expect(makeDecision({ workspaceId: f.ws, actorId: f.sup, approvalId: b.id, decision: "APPROVED" })).rejects.toThrow();
  }, 60_000);

  it("a reporting-line change while a decision is in flight cannot be outrun", async () => {
    const { Client } = await import("pg");
    const url = process.env.DATABASE_URL!;
    expect(new URL(url).hostname).toMatch(/^(127\.0\.0\.1|localhost)$/);
    const f = await fixture();
    const a = await f.mkApproval();
    const holder = new Client({ connectionString: url });
    const mover = new Client({ connectionString: url });
    await Promise.all([holder.connect(), mover.connect()]);
    try {
      await holder.query("BEGIN");
      await holder.query("SELECT id FROM owner_approval_requests WHERE id = $1::uuid FOR UPDATE", [a.id]);
      const decision = makeDecision({ workspaceId: f.ws, actorId: f.sup, approvalId: a.id, decision: "APPROVED" });
      await sleep(700);
      let movedAt = 0;
      const move = (async () => { await mover.query("UPDATE workspace_memberships SET manager_id = NULL WHERE workspace_id = $1::uuid AND user_id = $2::uuid", [f.ws, f.worker]); movedAt = Date.now(); })();
      await sleep(700);
      expect(movedAt).toBe(0); // the requester's reporting line cannot change under an in-flight decision
      await holder.query("COMMIT");
      await Promise.all([decision, move]);
      expect((await db.ownerApprovalRequest.findFirstOrThrow({ where: { id: a.id } })).status).toBe("APPROVED");
    } finally { await holder.end().catch(() => undefined); await mover.end().catch(() => undefined); }
    const b = await f.mkApproval(); // line now broken: the former supervisor can no longer decide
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

  /** Inject an audit failure for one event name in one workspace (disposable test DB only), run `fn`, always clean up. */
  async function withAuditFailure<T>(ws: string, eventName: string, fn: () => Promise<T>): Promise<T> {
    const name = `ah_f_${randomUUID().replace(/-/g, "").slice(0, 12)}`;
    await db.$executeRawUnsafe(`CREATE FUNCTION ${name}() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.event_name = '${eventName}' AND NEW.workspace_id = '${ws}' THEN RAISE EXCEPTION 'injected audit failure'; END IF; RETURN NEW; END $$`);
    await db.$executeRawUnsafe(`CREATE TRIGGER ${name} BEFORE INSERT ON audit_events FOR EACH ROW EXECUTE FUNCTION ${name}()`);
    try { return await fn(); } finally {
      await db.$executeRawUnsafe(`DROP TRIGGER ${name} ON audit_events`);
      await db.$executeRawUnsafe(`DROP FUNCTION ${name}()`);
    }
  }

  it("the approval-granted signal commits with the decision: a failed audit leaves the approval undecided and nothing is silently lost", async () => {
    const f = await fixture();
    const a = await f.mkApproval();
    await withAuditFailure(f.ws, "owner.action_approval_granted", async () => {
      await expect(makeDecision({ workspaceId: f.ws, actorId: f.owner, approvalId: a.id, decision: "APPROVED" })).rejects.toThrow();
    });
    expect((await db.ownerApprovalRequest.findFirstOrThrow({ where: { id: a.id } })).status).toBe("PENDING");
    await makeDecision({ workspaceId: f.ws, actorId: f.owner, approvalId: a.id, decision: "APPROVED" }); // idempotent recovery: retry succeeds
    expect(await db.auditEvent.count({ where: { workspaceId: f.ws, entityId: f.assignA.id, eventName: "owner.action_approval_granted" } })).toBe(1);
    expect(await db.auditEvent.count({ where: { workspaceId: f.ws, entityId: f.assignB.id, eventName: "owner.action_approval_granted" } })).toBe(0);
  });

  it("a rejection signal whose audit fails after the decision committed is re-driven by recovery, exactly once", async () => {
    const f = await fixture();
    const a = await f.mkApproval();
    await withAuditFailure(f.ws, "approval.action_rescoped", async () => {
      await makeDecision({ workspaceId: f.ws, actorId: f.owner, approvalId: a.id, decision: "REJECTED" }); // decision is durable; the signal is recoverable
    });
    const after = await db.ownerApprovalRequest.findFirstOrThrow({ where: { id: a.id } });
    expect(after.status).toBe("REJECTED");
    expect(after.rescopeTriggered).toBe(false); // marker and audit are one unit: neither committed
    expect(await db.auditEvent.count({ where: { workspaceId: f.ws, entityId: a.id, eventName: "approval.action_rescoped" } })).toBe(0);
    expect(await recoverPendingApprovalSignals(f.ws, f.owner)).toBe(1);
    expect(await recoverPendingApprovalSignals(f.ws, f.owner)).toBe(0); // idempotent
    expect((await db.ownerApprovalRequest.findFirstOrThrow({ where: { id: a.id } })).rescopeTriggered).toBe(true);
    expect(await db.auditEvent.count({ where: { workspaceId: f.ws, entityId: a.id, eventName: "approval.action_rescoped" } })).toBe(1);
    expect(await db.ownerReassessmentEvent.count({ where: { workspaceId: f.ws, businessId: f.bizA.id, trigger: "external_event_invalidation" } })).toBe(1); // exactly-once effect, not a duplicate per attempt
  }, 60_000);

  it("a delegated approver cannot decide once the action identity changed or vanished; the owner still can", async () => {
    const f = await fixture();
    const a = await f.mkApproval();
    await db.ownerActionAssignment.update({ where: { id: f.assignA.id }, data: { actionDomain: "FINANCE" } }); // identity/risk class changed after the request
    await expect(makeDecision({ workspaceId: f.ws, actorId: f.sup, approvalId: a.id, decision: "APPROVED" })).rejects.toThrow(/not found/i);
    expect((await db.ownerApprovalRequest.findFirstOrThrow({ where: { id: a.id } })).status).toBe("PENDING");
    await db.ownerActionAssignment.update({ where: { id: f.assignA.id }, data: { actionDomain: "OPERATIONS" } });
    // restored, but the assignment was modified after the request: the delegated approver stays locked out; the owner decides
    await expect(makeDecision({ workspaceId: f.ws, actorId: f.sup, approvalId: a.id, decision: "APPROVED" })).rejects.toThrow(/not found/i);
    await expect(makeDecision({ workspaceId: f.ws, actorId: f.owner, approvalId: a.id, decision: "APPROVED" })).resolves.toBeTruthy();
    const fresh = await f.mkApproval(); // a request made after the change is bound to the current, unchanged assignment
    await expect(makeDecision({ workspaceId: f.ws, actorId: f.sup, approvalId: fresh.id, decision: "APPROVED" })).resolves.toBeTruthy();
    const b = await f.mkApproval();
    await db.ownerActionAssignment.deleteMany({ where: { workspaceId: f.ws, businessId: f.bizA.id } }); // action vanished
    await expect(makeDecision({ workspaceId: f.ws, actorId: f.sup, approvalId: b.id, decision: "APPROVED" })).rejects.toThrow(/not found/i);
    await expect(makeDecision({ workspaceId: f.ws, actorId: f.owner, approvalId: b.id, decision: "APPROVED" })).resolves.toBeTruthy();
  });

  it("the scheduler path drives recovery: producer enqueues the workspace once per day and the registered handler delivers the signal", async () => {
    const { enqueueDueApprovalSignalRecoveryTasks } = await import("@/services/scheduler/scheduler-producers");
    const { getProductionTaskHandlers, TASK_NAME_APPROVAL_SIGNAL_RECOVERY } = await import("@/infra/scheduler-handlers");
    const f = await fixture();
    const a = await f.mkApproval();
    await withAuditFailure(f.ws, "approval.action_rescoped", async () => { await makeDecision({ workspaceId: f.ws, actorId: f.owner, approvalId: a.id, decision: "REJECTED" }); });
    const first = await enqueueDueApprovalSignalRecoveryTasks();
    expect(first.candidatesFound).toBeGreaterThanOrEqual(1);
    const second = await enqueueDueApprovalSignalRecoveryTasks(); // same day bucket: scheduler dedupes on the idempotency key
    expect(second.candidatesFound).toBeGreaterThanOrEqual(1);
    expect(await db.scheduledTask.count({ where: { workspaceId: f.ws, taskName: TASK_NAME_APPROVAL_SIGNAL_RECOVERY } })).toBe(1);
    const handler = getProductionTaskHandlers().get(TASK_NAME_APPROVAL_SIGNAL_RECOVERY)!;
    const res = await handler({}, { workspaceId: f.ws } as never);
    expect(res).toMatchObject({ status: "SUCCESS" });
    expect((await db.ownerApprovalRequest.findFirstOrThrow({ where: { id: a.id } })).rescopeTriggered).toBe(true);
  }, 60_000);

  it("an approval cannot be re-presented for a different action, business or amount, and its declared fields are immutable", async () => {
    const f = await fixture();
    await db.workspaceMembership.updateMany({ where: { workspaceId: f.ws, userId: f.worker }, data: { authorityLimits: { maxAmountCents: 500 } } });
    const first = await createApproval({ workspaceId: f.ws, actorId: f.worker, idempotencyKey: "reuse-1", businessId: f.bizA.id, actionId: "act-1", amountCents: 0 });
    expect((await createApproval({ workspaceId: f.ws, actorId: f.worker, idempotencyKey: "reuse-1", businessId: f.bizA.id, actionId: "act-1", amountCents: 0 })).id).toBe(first.id); // true replay
    await makeDecision({ workspaceId: f.ws, actorId: f.owner, approvalId: first.id, decision: "APPROVED" });
    for (const other of [{ amountCents: 400 }, { businessId: f.bizB.id }, { actionId: "act-2" }])
      await expect(createApproval({ workspaceId: f.ws, actorId: f.worker, idempotencyKey: "reuse-1", businessId: f.bizA.id, actionId: "act-1", amountCents: 0, ...other })).rejects.toThrow(/idempotency key/);
    // no code path updates the declared amount, action, business or domain of an existing request
    const { readFileSync } = await import("fs");
    const src = readFileSync("src/services/owner-mode/approval-resolution.service.ts", "utf8");
    const updates = [...src.matchAll(/ownerApprovalRequest\.update(?:Many)?\(\{[\s\S]*?\}\)/g)].map((m) => m[0]);
    expect(updates.length).toBeGreaterThan(0);
    for (const u of updates) expect(u).not.toMatch(/amountCents|actionId|actionDomain|businessId:\s*[a-z]+\s*[,}]\s*\}|requestedBy/);
  });

  it("an assignment change while a delegated decision is in flight cannot be outrun; afterwards the next decision is owner-only", async () => {
    const { Client } = await import("pg");
    const url = process.env.DATABASE_URL!;
    expect(new URL(url).hostname).toMatch(/^(127\.0\.0\.1|localhost)$/);
    const f = await fixture();
    const a = await f.mkApproval();
    const holder = new Client({ connectionString: url });
    const changer = new Client({ connectionString: url });
    await Promise.all([holder.connect(), changer.connect()]);
    try {
      await holder.query("BEGIN");
      await holder.query("SELECT id FROM owner_approval_requests WHERE id = $1::uuid FOR UPDATE", [a.id]);
      const decision = makeDecision({ workspaceId: f.ws, actorId: f.sup, approvalId: a.id, decision: "APPROVED" });
      await sleep(700);
      let changedAt = 0;
      const change = (async () => { await changer.query("UPDATE owner_action_assignments SET action_domain = 'FINANCE' WHERE id = $1::uuid", [f.assignA.id]); changedAt = Date.now(); })();
      await sleep(700);
      expect(changedAt).toBe(0); // the assignment change waits for the in-flight decision
      await holder.query("COMMIT");
      await Promise.all([decision, change]);
      expect((await db.ownerApprovalRequest.findFirstOrThrow({ where: { id: a.id } })).status).toBe("APPROVED");
    } finally { await holder.end().catch(() => undefined); await changer.end().catch(() => undefined); }
    const b = await f.mkApproval();
    await expect(makeDecision({ workspaceId: f.ws, actorId: f.sup, approvalId: b.id, decision: "APPROVED" })).rejects.toThrow(/not found/i);
  }, 60_000);

  it("a task-fact change (cost or approval level) while a delegated decision is in flight cannot be outrun; afterwards the next decision is owner-only", async () => {
    const { Client } = await import("pg");
    const url = process.env.DATABASE_URL!;
    expect(new URL(url).hostname).toMatch(/^(127\.0\.0\.1|localhost)$/);
    for (const change of ["approval_level = 'OWNER_APPROVAL_REQUIRED'", "cost_estimate = 250"]) {
      const f = await fixture();
      const a = await f.mkApproval();
      const holder = new Client({ connectionString: url });
      const changer = new Client({ connectionString: url });
      await Promise.all([holder.connect(), changer.connect()]);
      try {
        await holder.query("BEGIN");
        await holder.query("SELECT id FROM owner_approval_requests WHERE id = $1::uuid FOR UPDATE", [a.id]);
        const decision = makeDecision({ workspaceId: f.ws, actorId: f.sup, approvalId: a.id, decision: "APPROVED" });
        await sleep(700);
        let changedAt = 0;
        const run = (async () => { await changer.query(`UPDATE process_execution_tasks SET ${change} WHERE workspace_id = $1::uuid AND task_key = 'act-1'`, [f.ws]); changedAt = Date.now(); })();
        await sleep(700);
        expect(changedAt, change).toBe(0); // the fact change waits for the in-flight decision that relied on it
        await holder.query("COMMIT");
        await Promise.all([decision, run]);
        expect((await db.ownerApprovalRequest.findFirstOrThrow({ where: { id: a.id } })).status).toBe("APPROVED");
      } finally { await holder.end().catch(() => undefined); await changer.end().catch(() => undefined); }
      const b = await f.mkApproval(); // raised after the change: the delegated approver no longer qualifies
      await expect(makeDecision({ workspaceId: f.ws, actorId: f.sup, approvalId: b.id, decision: "APPROVED" })).rejects.toThrow(/not found/i);
      expect((await makeDecision({ workspaceId: f.ws, actorId: f.owner, approvalId: b.id, decision: "APPROVED" })).status).toBe("APPROVED"); // the owner is unaffected
    }
  }, 90_000);

  it("evidence submission and a terminal decision racing: exactly one consistent ordering, never evidence on a decided approval", async () => {
    const { Client } = await import("pg");
    const url = process.env.DATABASE_URL!;
    expect(new URL(url).hostname).toMatch(/^(127\.0\.0\.1|localhost)$/);
    const f = await fixture();
    // ordering 1: the decision committed first -> evidence is refused
    const first = await f.mkApproval();
    await makeDecision({ workspaceId: f.ws, actorId: f.owner, approvalId: first.id, decision: "APPROVED" });
    await expect(submitEvidence({ workspaceId: f.ws, actorId: f.worker, approvalId: first.id, evidenceType: "data", description: "late" })).rejects.toThrow();
    expect(await db.ownerApprovalEvidence.count({ where: { approvalId: first.id } })).toBe(0);
    // ordering 2: evidence and decision contend for the same row; whichever wins, the end state is consistent
    const second = await f.mkApproval();
    const holder = new Client({ connectionString: url });
    await holder.connect();
    try {
      await holder.query("BEGIN");
      await holder.query("SELECT id FROM owner_approval_requests WHERE id = $1::uuid FOR UPDATE", [second.id]);
      const ev = submitEvidence({ workspaceId: f.ws, actorId: f.worker, approvalId: second.id, evidenceType: "data", description: "racing" }).then(() => "ok", () => "refused");
      const dec = makeDecision({ workspaceId: f.ws, actorId: f.owner, approvalId: second.id, decision: "REJECTED" }).then(() => "ok", () => "refused");
      await sleep(800);
      await holder.query("COMMIT");
      const [e, d] = await Promise.all([ev, dec]);
      expect(d).toBe("ok");
      const row = await db.ownerApprovalRequest.findFirstOrThrow({ where: { id: second.id } });
      expect(row.status).toBe("REJECTED");
      const evidence = await db.ownerApprovalEvidence.findMany({ where: { approvalId: second.id } });
      expect(evidence.length).toBe(e === "ok" ? 1 : 0);
      if (evidence.length === 1) expect(evidence[0].createdAt.getTime()).toBeLessThanOrEqual(row.decidedAt!.getTime() + 1); // evidence only ever precedes the decision
    } finally { await holder.end().catch(() => undefined); }
  }, 60_000);
});
