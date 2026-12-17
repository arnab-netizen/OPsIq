/**
 * Wave 2 (REAL_OWNER_RUNTIME_LOOP) — S2 DB proof: proof-submit contract is server-authoritative.
 *
 * POST /api/proof/submit previously forwarded the client-supplied proof contract (requirement,
 * proofId, fromStatus, existingHashes, actor) straight into submitProof, so a caller could
 * self-certify a permissive requirement and duplicate detection was inert. `intakeProofSubmission`
 * now loads the task, the latest submittable Proof + its ProofRequirement, and the workspace's
 * existing file hashes from the DB, and derives the actor from the session. These tests prove:
 * a valid submission transitions the real proof to SUBMITTED; a submission missing a DB-required
 * field is rejected even though the client sends no/permissive requirement; a reused file hash is
 * flagged; a foreign-workspace task is not found; and a non-assignee is denied.
 *
 * Run: TEST_WITH_DB=true npx vitest run src/__tests__/services/execution/proof-intake.service.db.test.ts
 */
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { randomUUID } from "crypto";
import { db } from "@/lib/db";
import { assignDelegatedTask } from "@/services/execution/task-assignment.service";
import { applyTaskTransition } from "@/services/execution/delegated-task.service";
import { DelegatedTaskStatus, TaskActorRole } from "@/domain/execution/delegated-task";
import { intakeProofSubmission } from "@/services/execution/proof-intake.service";
import { ProofType, ProofRiskLevel, ProofStatus } from "@/domain/execution/proof";
import { AiProofPrecheckOutcome } from "@/domain/execution/proof-precheck";
import { SHOULD_RUN_DB_TESTS } from "@/__tests__/test-helpers/db-test-gate";

/** A well-formed sha256 hex digest (what the real upload pipeline produces). */
const GOOD_HASH_A = "a".repeat(64);
const GOOD_HASH_B = "b".repeat(64);

interface WS { ownerId: string; empId: string; otherEmpId: string; workspaceId: string; }

async function seedWorkspace(tag: string): Promise<WS> {
  const ownerId = randomUUID(), empId = randomUUID(), otherEmpId = randomUUID(), workspaceId = randomUUID();
  await db.workspace.create({ data: { id: workspaceId, name: `WS ${tag}`, slug: `pi-${workspaceId.substring(0, 8)}` } });
  for (const [uid, role] of [[ownerId, "owner"], [empId, "member"], [otherEmpId, "member"]] as const) {
    await db.user.create({ data: { id: uid, email: `pi-${tag}-${uid}@example.com`, isActive: true, updatedAt: new Date() } });
    await db.workspaceMembership.create({ data: { userId: uid, workspaceId, role, isActive: true } });
  }
  return { ownerId, empId, otherEmpId, workspaceId };
}

async function cleanup(ws: WS) {
  await db.proof.deleteMany({ where: { workspaceId: ws.workspaceId } }).catch(() => undefined);
  await db.proofRequirement.deleteMany({ where: { workspaceId: ws.workspaceId } }).catch(() => undefined);
  await db.delegatedTask.deleteMany({ where: { workspaceId: ws.workspaceId } }).catch(() => undefined);
  await db.auditEvent.deleteMany({ where: { workspaceId: ws.workspaceId } }).catch(() => undefined);
  await db.membershipLocationScope.deleteMany({ where: { workspaceId: ws.workspaceId } }).catch(() => undefined);
  await db.workspaceLocation.deleteMany({ where: { workspaceId: ws.workspaceId } }).catch(() => undefined);
  await db.workspaceMembership.deleteMany({ where: { workspaceId: ws.workspaceId } }).catch(() => undefined);
  for (const uid of [ws.ownerId, ws.empId, ws.otherEmpId]) await db.user.delete({ where: { id: uid } }).catch(() => undefined);
  await db.workspace.delete({ where: { id: ws.workspaceId } }).catch(() => undefined);
}

/** Assign a task to `empId` requiring a PHOTO proof with a required "note" field. */
async function assignWithProof(ws: WS) {
  return assignDelegatedTask({
    workspaceId: ws.workspaceId, actorId: ws.ownerId, title: "Clean machine", assignedUserId: ws.empId,
    requireProof: { proofType: ProofType.PHOTO, requiredFields: ["note"], riskLevel: ProofRiskLevel.LOW },
  });
}

describe.skipIf(!SHOULD_RUN_DB_TESTS)("[db] Wave 2 S2 — proof-submit contract is server-authoritative", () => {
  let A: WS, B: WS;
  beforeEach(async () => { A = await seedWorkspace("A"); B = await seedWorkspace("B"); });
  afterEach(async () => { await cleanup(A); await cleanup(B); });

  it("[db] a clean low-risk submission is submitted then AI-prechecked to AI_PRECHECK_PASSED (never ACCEPTED)", async () => {
    const t = await assignWithProof(A);
    const res = await intakeProofSubmission({
      workspaceId: A.workspaceId, actorId: A.empId, taskId: t.taskId,
      submission: { proofType: ProofType.PHOTO, fields: { note: "done" }, fileHash: GOOD_HASH_A },
    });
    expect(res.ok).toBe(true);
    if (res.ok) {
      // EVID-01: the returned status is the SCREENED status — the precheck advanced the
      // submitted proof. Low-risk, well-formed, non-duplicate ⇒ PASS_PRELIMINARY.
      expect(res.precheckOutcome).toBe(AiProofPrecheckOutcome.PASS_PRELIMINARY);
      expect(res.status).toBe(ProofStatus.AI_PRECHECK_PASSED);
      // The precheck can NEVER final-accept — a human reviewer is still required.
      expect(res.status).not.toBe(ProofStatus.ACCEPTED);
    }
    const proof = await db.proof.findUnique({ where: { id: t.proofId! }, select: { status: true } });
    expect(proof?.status).toBe(ProofStatus.AI_PRECHECK_PASSED);
  });

  it("[db] EVID-01: a malformed (forged) file hash is tamper-routed to NEEDS_HUMAN_REVIEW, not passed", async () => {
    const t = await assignWithProof(A);
    const res = await intakeProofSubmission({
      workspaceId: A.workspaceId, actorId: A.empId, taskId: t.taskId,
      submission: { proofType: ProofType.PHOTO, fields: { note: "done" }, fileHash: "not-a-real-digest" },
    });
    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.precheckOutcome).toBe(AiProofPrecheckOutcome.POSSIBLE_TAMPER_RISK);
      expect(res.status).toBe(ProofStatus.NEEDS_HUMAN_REVIEW);
    }
    const proof = await db.proof.findUnique({ where: { id: t.proofId! }, select: { status: true } });
    expect(proof?.status).toBe(ProofStatus.NEEDS_HUMAN_REVIEW);
  });

  it("[db] the DB requirement is authoritative — a missing required field is rejected regardless of client input", async () => {
    const t = await assignWithProof(A);
    // Client omits the DB-required "note" field (and could previously self-certify a permissive requirement).
    const res = await intakeProofSubmission({
      workspaceId: A.workspaceId, actorId: A.empId, taskId: t.taskId,
      submission: { proofType: ProofType.PHOTO, fields: {}, fileHash: "hash-x" },
    });
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.issues?.some((i) => i.includes("MISSING_FIELD"))).toBe(true);
    // The proof stays submittable — the rejection did not advance state.
    const proof = await db.proof.findUnique({ where: { id: t.proofId! }, select: { status: true } });
    expect(proof?.status).toBe(ProofStatus.PENDING_SUBMISSION);
  });

  it("[db] a reused file hash is duplicate-flagged AND precheck-routed to NEEDS_HUMAN_REVIEW (REUSED)", async () => {
    // Seed an existing proof in the same workspace carrying the (well-formed) hash we will reuse.
    await db.proof.create({
      data: { id: randomUUID(), workspaceId: A.workspaceId, taskId: null, proofType: ProofType.PHOTO,
        status: ProofStatus.ACCEPTED, fileHash: GOOD_HASH_B, updatedAt: new Date() },
    });
    const t = await assignWithProof(A);
    const res = await intakeProofSubmission({
      workspaceId: A.workspaceId, actorId: A.empId, taskId: t.taskId,
      submission: { proofType: ProofType.PHOTO, fields: { note: "done" }, fileHash: GOOD_HASH_B },
    });
    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.duplicateFlagged).toBe(true);
      // EVID-01: a reused artifact is screened to human review, never auto-passed.
      expect(res.precheckOutcome).toBe(AiProofPrecheckOutcome.POSSIBLE_DUPLICATE);
      expect(res.status).toBe(ProofStatus.NEEDS_HUMAN_REVIEW);
    }
  });

  it("[db] a task in another workspace is not found (isolation)", async () => {
    const t = await assignWithProof(A);
    const res = await intakeProofSubmission({
      workspaceId: B.workspaceId, actorId: B.empId, taskId: t.taskId,
      submission: { proofType: ProofType.PHOTO, fields: { note: "x" }, fileHash: "h" },
    });
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.reason).toContain("not found");
  });

  it("[db] a missing taskId is rejected (never becomes an unfiltered task match)", async () => {
    await assignWithProof(A);
    const res = await intakeProofSubmission({
      workspaceId: A.workspaceId, actorId: A.empId, taskId: "",
      submission: { proofType: ProofType.PHOTO, fields: { note: "x" }, fileHash: "h" },
    });
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.reason).toContain("taskId is required");
  });

  it("[db] a non-assignee employee is denied task access", async () => {
    const t = await assignWithProof(A);
    await expect(
      intakeProofSubmission({
        workspaceId: A.workspaceId, actorId: A.otherEmpId, taskId: t.taskId,
        submission: { proofType: ProofType.PHOTO, fields: { note: "x" }, fileHash: "h" },
      })
    ).rejects.toThrow();
  });

  it("[db] changed authority stops FURTHER WORK (start) but never blocks recording evidence; ended membership still blocks both", async () => {
    const loc = await db.workspaceLocation.create({ data: { id: randomUUID(), workspaceId: A.workspaceId, name: "Site 1", status: "ACTIVE" } });
    await db.membershipLocationScope.create({ data: { id: randomUUID(), workspaceId: A.workspaceId, userId: A.empId, locationId: loc.id } });
    const setCap = (n: number) => db.workspaceMembership.updateMany({ where: { workspaceId: A.workspaceId, userId: A.empId }, data: { authorityLimits: { maxAmountCents: n } } });
    await setCap(5000);
    const submit = (taskId: string) => intakeProofSubmission({ workspaceId: A.workspaceId, actorId: A.empId, taskId, submission: { proofType: ProofType.PHOTO, fields: { note: "done" }, fileHash: randomUUID().replace(/-/g, "").repeat(2) } });
    const mk = (title: string, requireProof = true) => assignDelegatedTask({ workspaceId: A.workspaceId, actorId: A.ownerId, title, assignedUserId: A.empId, locationId: loc.id, amountCents: 4000, ...(requireProof ? { requireProof: { proofType: ProofType.PHOTO, requiredFields: ["note"], riskLevel: ProofRiskLevel.LOW } } : {}) });
    const step = async (taskId: string, to: DelegatedTaskStatus) => {
      const row = await db.delegatedTask.findFirstOrThrow({ where: { id: taskId } });
      return applyTaskTransition({ task: { taskId, workspaceId: A.workspaceId, workOrderId: null, assignedUserId: A.empId, assignedRole: null, status: row.status as DelegatedTaskStatus, approvedBoundaryId: null, approvedBoundaryVersion: null, boundaryContentHash: null }, to, actor: { role: TaskActorRole.EMPLOYEE, isAssignee: true, canApproveCompletion: false, canReviewProof: false, canAssign: false }, actorId: A.empId });
    };
    const start = async (taskId: string) => {
      const row = await db.delegatedTask.findFirstOrThrow({ where: { id: taskId } });
      if (row.status === DelegatedTaskStatus.ASSIGNED) await step(taskId, DelegatedTaskStatus.ACKNOWLEDGED);
      return step(taskId, DelegatedTaskStatus.IN_PROGRESS);
    };
    // (1) authority lowered below the task amount: starting is refused, recording evidence is not.
    const t1 = await mk("t1");
    const t0 = await mk("t0", false);
    await setCap(1000);
    await expect(start(t0.taskId)).rejects.toThrow(/amount is outside/);
    expect((await db.delegatedTask.findFirstOrThrow({ where: { id: t0.taskId } })).status).not.toBe(DelegatedTaskStatus.IN_PROGRESS);
    expect((await submit(t1.taskId)).ok).toBe(true);
    await setCap(5000);
    // (2) location scope revoked: starting is refused.
    await db.membershipLocationScope.deleteMany({ where: { userId: A.empId, locationId: loc.id } });
    await expect(start(t0.taskId)).rejects.toThrow(/not assigned to this location/);
    await db.membershipLocationScope.create({ data: { id: randomUUID(), workspaceId: A.workspaceId, userId: A.empId, locationId: loc.id } });
    await expect(start(t0.taskId)).resolves.toBe(DelegatedTaskStatus.IN_PROGRESS);
    // (3) suspended: both start and evidence are refused.
    const t2 = await mk("t2");
    const t3 = await mk("t3", false);
    await db.workspaceMembership.updateMany({ where: { workspaceId: A.workspaceId, userId: A.empId }, data: { isActive: false, suspendedAt: new Date() } });
    await expect(submit(t2.taskId)).rejects.toThrow(/SUSPENDED/);
    await expect(start(t3.taskId)).rejects.toThrow(/access to this workspace has ended/);
  });
});
