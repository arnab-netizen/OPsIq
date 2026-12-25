/**
 * Bundle 3.7 — Approval Resolution and Evidence Chain service.
 *
 * Full lifecycle: create (idempotent) → submit evidence (append-only) →
 * decide (APPROVED | REJECTED | DEFERRED; immutable once APPROVED/REJECTED) →
 * appeal (new request linked via appealOfId).
 *
 * REJECTED decision triggers rescope signal (fire-and-forget seam).
 * All mutations emit audit events. Evidence credibility score is internal only.
 * Workspace-scoped throughout.
 */

import { lockFinancialSourceIfAny } from "@/services/owner-mode/financial-assignment-source.service";
import { db } from "@/lib/db";
import { emitAuditEvent } from "@/infra/audit";
import { toAuditActor } from "@/domain/owner-budget/system-actor";
import { randomUUID } from "crypto";
import { AUDIT_EVENTS } from "@/domain/constants/audit-events";
import { resolveApproverEligibility } from "@/services/owner-mode/approval-routing.service";
import type { Prisma } from "@/generated/prisma/client";
import { ConflictError, ForbiddenError, NotFoundError, ValidationError } from "@/infra/errors";
import { getBusiness } from "@/services/founder-recovery/business.service";
import { permittedFinancialTaskType } from "@/services/owner-mode/financial-task-type-authority.service";
import { assertWithinDelegatedAuthority } from "@/services/execution/task-assignment.service";

// ─── Status machine ──────────────────────────────────────────────────────────

type ApprovalStatus = "PENDING" | "APPROVED" | "REJECTED" | "DEFERRED";
type DecisionStatus = "APPROVED" | "REJECTED" | "DEFERRED";
type EvidenceType = "document" | "photo" | "data" | "testimony";

const DECISION_STATUSES: DecisionStatus[] = ["APPROVED", "REJECTED", "DEFERRED"];
const EVIDENCE_TYPES: EvidenceType[] = ["document", "photo", "data", "testimony"];

const TERMINAL_STATUSES: ApprovalStatus[] = ["APPROVED", "REJECTED"];
const MUTABLE_STATUSES: ApprovalStatus[] = ["PENDING", "DEFERRED"];

function assertDecisionStatus(s: string): asserts s is DecisionStatus {
  if (!DECISION_STATUSES.includes(s as DecisionStatus)) {
    throw new ValidationError(
      `Invalid decision: ${s}. Must be APPROVED | REJECTED | DEFERRED`
    );
  }
}

function assertEvidenceType(t: string): asserts t is EvidenceType {
  if (!EVIDENCE_TYPES.includes(t as EvidenceType)) {
    throw new ValidationError(
      `Invalid evidenceType: ${t}. Must be document | photo | data | testimony`
    );
  }
}

// ─── Public DTOs ─────────────────────────────────────────────────────────────

export interface PublicEvidenceDTO {
  id: string;
  workspaceId: string;
  approvalId: string;
  evidenceType: string;
  description: string;
  sourceUrl: string | null;
  submittedBy: string;
  createdAt: string;
}

export interface PublicApprovalDTO {
  id: string;
  workspaceId: string;
  businessId: string;
  actionId: string | null;
  actionDomain: string | null;
  /** Declared financial exposure in minor units; null when the requester declared none (owner-reserved). */
  amountCents: number | null;
  requestedBy: string;
  status: string;
  rationale: string | null;
  decidedAt: string | null;
  appealOfId: string | null;
  rescopeTriggered: boolean;
  createdAt: string;
  updatedAt: string;
  evidences: PublicEvidenceDTO[];
}

// ─── Row types ───────────────────────────────────────────────────────────────

type EvidenceRow = {
  id: string;
  workspaceId: string;
  approvalId: string;
  evidenceType: string;
  description: string;
  sourceUrl: string | null;
  credibilityScore: number | null;
  submittedBy: string;
  createdAt: Date;
};

type ApprovalRow = {
  id: string;
  workspaceId: string;
  idempotencyKey: string;
  businessId: string;
  actionId: string | null;
  actionDomain: string | null;
  requestedBy: string;
  status: string;
  rationale: string | null;
  decidedById: string | null;
  decidedAt: Date | null;
  appealOfId: string | null;
  rescopeTriggered: boolean;
  createdBy: string;
  updatedBy: string | null;
  createdAt: Date;
  updatedAt: Date;
  evidences: EvidenceRow[];
};

const evidenceSelect = {
  id: true,
  workspaceId: true,
  approvalId: true,
  evidenceType: true,
  description: true,
  sourceUrl: true,
  credibilityScore: true,
  submittedBy: true,
  createdAt: true,
};

const approvalSelect = {
  id: true,
  workspaceId: true,
  idempotencyKey: true,
  businessId: true,
  actionId: true,
  actionDomain: true,
  amountCents: true,
  requestedBy: true,
  status: true,
  rationale: true,
  decidedById: true,
  decidedAt: true,
  appealOfId: true,
  rescopeTriggered: true,
  createdBy: true,
  updatedBy: true,
  createdAt: true,
  updatedAt: true,
  evidences: { select: evidenceSelect },
};

function toPublicEvidenceDTO(row: EvidenceRow): PublicEvidenceDTO {
  return {
    id: row.id,
    workspaceId: row.workspaceId,
    approvalId: row.approvalId,
    evidenceType: row.evidenceType,
    description: row.description,
    sourceUrl: row.sourceUrl,
    submittedBy: row.submittedBy,
    createdAt: row.createdAt.toISOString(),
  };
}

function toPublicDTO(row: ApprovalRow): PublicApprovalDTO {
  return {
    id: row.id,
    workspaceId: row.workspaceId,
    businessId: row.businessId,
    actionId: row.actionId,
    actionDomain: row.actionDomain,
    amountCents: (row as { amountCents?: bigint | null }).amountCents == null ? null : Number((row as { amountCents?: bigint | null }).amountCents),
    requestedBy: row.requestedBy,
    status: row.status,
    rationale: row.rationale,
    decidedAt: row.decidedAt?.toISOString() ?? null,
    appealOfId: row.appealOfId,
    rescopeTriggered: row.rescopeTriggered,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
    evidences: row.evidences.map(toPublicEvidenceDTO),
  };
}

async function loadApproval(id: string, workspaceId: string): Promise<ApprovalRow> {
  const row = await db.ownerApprovalRequest.findFirst({
    where: { id, workspaceId },
    select: approvalSelect,
  });
  if (!row) throw new NotFoundError("OwnerApprovalRequest", id);
  return row as ApprovalRow;
}

// ─── Create ──────────────────────────────────────────────────────────────────

export interface CreateApprovalInput {
  workspaceId: string;
  actorId: string;
  idempotencyKey: string;
  businessId: string;
  actionId?: string;
  actionDomain?: string;
  /** Declared money exposure in minor units; bounds who may approve under a delegated grant. Omit when no money is involved. */
  amountCents?: number;
}

export async function createApproval(input: CreateApprovalInput): Promise<PublicApprovalDTO> {
  const { workspaceId, actorId, idempotencyKey, businessId, actionId } = input;

  // Idempotency is requester-specific: a replay by the same requester returns their own request; a key already used by a
  // different requester is a conflict and never reveals the other request.
  const replay = async (): Promise<PublicApprovalDTO | null> => {
    const existing = await db.ownerApprovalRequest.findFirst({ where: { workspaceId, idempotencyKey }, select: approvalSelect });
    if (!existing) return null;
    if ((existing as ApprovalRow).requestedBy !== actorId) throw new ConflictError("That idempotency key is already in use.");
    // A replay must be the SAME request. A reused key carrying a different business, action or amount is never answered with the
    // earlier (possibly already APPROVED) record: an approval cannot be re-presented for a different action or exposure.
    const dto = toPublicDTO(existing as ApprovalRow);
    // Fields the replay states must equal the stored ones; a field it omits is not a different request (it returns the same record).
    const amountDiffers = input.amountCents != null && (dto.amountCents ?? null) !== Number(input.amountCents);
    const actionDiffers = actionId != null && (dto.actionId ?? null) !== actionId;
    if (dto.businessId !== businessId || actionDiffers || amountDiffers) throw new ConflictError("That idempotency key is already in use.");
    return dto;
  };
  const first = await replay();
  if (first) return first;

  // Ownership check (workspace-boundary hardening): the UI's business selector is not authorization.
  await getBusiness(businessId, workspaceId);

  // The decision class is NOT caller-controlled. It comes from the owner-created assignment of this action (authoritative
  // fact); a non-owner may request only for an action assigned to them, and an action with no assignment is owner-reserved.
  const member = await db.workspaceMembership.findFirst({ where: { workspaceId, userId: actorId }, select: { role: true, isActive: true, suspendedAt: true, offboardedAt: true, authorityLimits: true, allowedTaskTypes: true } });
  if (!member || !member.isActive || member.suspendedAt || member.offboardedAt) throw new ForbiddenError("Not an active member of this workspace.");
  let actionDomain: string | null = null;
  if (actionId) {
    const assignment = await db.ownerActionAssignment.findFirst({ where: { workspaceId, businessId, actionId }, orderBy: { createdAt: "desc" }, select: { actionDomain: true, assignedTo: true } });
    if (assignment) {
      if (member.role !== "owner" && assignment.assignedTo !== actorId) throw new ForbiddenError("This action is not assigned to you.");
      actionDomain = assignment.actionDomain;
    } else if (member.role !== "owner") {
      throw new ForbiddenError("This action is not assigned to you.");
    }
  } else if (member.role !== "owner") {
    throw new ForbiddenError("An approval request must name the assigned action it concerns.");
  }
  if (input.actionDomain && actionDomain && input.actionDomain.toUpperCase() !== actionDomain.toUpperCase()) {
    throw new ValidationError("The decision class is set by the assigned action and cannot be overridden.");
  }

  // The declared exposure is bound to an authoritative fact: a requester can never declare money beyond their OWN delegated
  // authority (no recorded cap = no money). This is the MONEY limit only; the member's task-type restriction is applied below, in the
  // transaction, once the action's own classification is known (a request about a governed finance/budget action is financial authority).
  assertWithinDelegatedAuthority({ role: member.role, allowedTaskTypes: [], authorityLimits: member.authorityLimits }, null, input.amountCents ?? null);

  try {
    return await db.$transaction(async (tx: Prisma.TransactionClient) => {
      const financialSource = await lockFinancialSourceIfAny(tx, workspaceId, actionId ?? null); // serialise with an execution that relies on the latest approval
      if (financialSource) {
        // The intersection of controls: a task-type-restricted delegate cannot request approval for a financial action outside those types, and an
        // unrecognised classification fails closed. Owners and administrators are not task-type restricted. The ACTUAL restriction list is used.
        const taskType = permittedFinancialTaskType(member.allowedTaskTypes, financialSource.kind, financialSource.classificationCode);
        try { assertWithinDelegatedAuthority({ role: member.role, allowedTaskTypes: member.allowedTaskTypes ?? [], authorityLimits: null }, taskType, null); }
        catch { throw new ForbiddenError("This kind of financial action is outside your delegated task types."); }
      }
      const row = await tx.ownerApprovalRequest.create({
        data: {
          workspaceId, idempotencyKey, businessId,
          actionId: actionId ?? null,
          actionDomain,
          amountCents: input.amountCents ?? null,
          requestedBy: actorId, status: "PENDING", createdBy: actorId,
        },
        select: approvalSelect,
      });
      await emitAuditEvent({
        workspaceId, actorId, eventName: AUDIT_EVENTS.APPROVAL_CREATED, entityType: "OwnerApprovalRequest", entityId: row.id,
        payload: { businessId, actionId, actionDomain, idempotencyKey, amountDeclared: input.amountCents != null },
      }, tx as never);
      return toPublicDTO(row as ApprovalRow);
    });
  } catch (e) {
    if ((e as { code?: string })?.code === "P2002") { const again = await replay(); if (again) return again; }
    throw e;
  }
}

// ─── Submit Evidence ──────────────────────────────────────────────────────────

export interface SubmitEvidenceInput {
  workspaceId: string;
  actorId: string;
  approvalId: string;
  evidenceType: string;
  description: string;
  sourceUrl?: string;
  credibilityScore?: number;
}

/**
 * The requester, the owner, or an authorised supervisor may add evidence or appeal. Everyone else gets exactly the answer an
 * unknown approval id gets (NotFound), so existence, state, evidence and amounts are never disclosed to outsiders.
 */
async function assertApprovalParticipant(workspaceId: string, actorId: string, approval: { id: string; requestedBy: string; actionDomain: string | null; businessId: string; amountCents?: bigint | null; actionId?: string | null; createdAt?: Date | string | null }, client: Prisma.TransactionClient | typeof db = db): Promise<void> {
  if (approval.requestedBy === actorId) {
    const m = await client.workspaceMembership.findFirst({ where: { workspaceId, userId: actorId, isActive: true, suspendedAt: null, offboardedAt: null }, select: { id: true } });
    if (m) return;
    throw new ForbiddenError("Not an active member of this workspace.");
  }
  const v = await resolveApproverEligibility({ workspaceId, actorId, requesterId: approval.requestedBy, actionDomain: approval.actionDomain ?? null, businessId: approval.businessId, amountCents: approval.amountCents ?? null, actionId: approval.actionId ?? null, requestCreatedAt: approval.createdAt ?? null, lockMemberships: client !== db }, client as never);
  if (!v.eligible) throw new NotFoundError("OwnerApprovalRequest", approval.id);
}

export async function submitEvidence(input: SubmitEvidenceInput): Promise<PublicApprovalDTO> {
  const { workspaceId, actorId, approvalId, description, sourceUrl, credibilityScore } = input;

  assertEvidenceType(input.evidenceType);

  // One transaction: participant check, state guard, evidence row and audit event commit together or not at all.
  await db.$transaction(async (tx: Prisma.TransactionClient) => {
    const approval = await tx.ownerApprovalRequest.findFirst({ where: { id: approvalId, workspaceId }, select: approvalSelect });
    if (!approval) throw new NotFoundError("OwnerApprovalRequest", approvalId);
    await assertApprovalParticipant(workspaceId, actorId, approval as ApprovalRow, tx);
    if (TERMINAL_STATUSES.includes(approval.status as ApprovalStatus)) {
      throw new ValidationError(`Cannot submit evidence on a ${approval.status} approval. Only PENDING or DEFERRED approvals accept evidence.`);
    }
    // Guarded touch: serialises with a concurrent decision and refuses evidence on a decided approval.
    const guard = await tx.ownerApprovalRequest.updateMany({ where: { id: approvalId, workspaceId, status: { in: MUTABLE_STATUSES } }, data: { updatedBy: actorId } });
    if (guard.count !== 1) {
      throw new ValidationError(`Cannot submit evidence on a ${approval.status} approval. Only PENDING or DEFERRED approvals accept evidence.`);
    }
    await tx.ownerApprovalEvidence.create({
      data: { workspaceId, approvalId, evidenceType: input.evidenceType, description, sourceUrl: sourceUrl ?? null, credibilityScore: credibilityScore ?? null, submittedBy: actorId },
    });
    await emitAuditEvent({
      workspaceId, actorId, eventName: AUDIT_EVENTS.APPROVAL_EVIDENCE_SUBMITTED, entityType: "OwnerApprovalRequest", entityId: approvalId,
      payload: { evidenceType: input.evidenceType, approvalId },
    }, tx as never);
  });

  return toPublicDTO(await loadApproval(approvalId, workspaceId));
}

// ─── Make Decision ───────────────────────────────────────────────────────────

export interface MakeDecisionInput {
  workspaceId: string;
  actorId: string;
  approvalId: string;
  decision: string;
  rationale?: string;
  /** The caller's current session; when supplied, privileged step-up assurance is enforced (owner-controlled setting). */
  sessionId?: string;
}

export async function makeDecision(input: MakeDecisionInput): Promise<PublicApprovalDTO> {
  const { workspaceId, actorId, approvalId, rationale } = input;

  assertDecisionStatus(input.decision);
  const decision = input.decision as DecisionStatus;
  { const { assertPrivilegedAssurance } = await import("@/services/auth/privileged-mfa-policy"); await assertPrivilegedAssurance({ workspaceId, userId: actorId, sessionId: input.sessionId ?? null }); }

  // One transaction: state read, authority check (against the live membership), guarded update and audit commit together,
  // so a concurrent decision, a revoked grant or a failed audit write can never leave a half-recorded decision.
  const approval = await db.$transaction(async (tx: Prisma.TransactionClient) => {
    // The source action is read with a raw statement (not the model delegate), so it is not a second state read of the approval.
    if (typeof (tx as unknown as { $queryRaw?: unknown }).$queryRaw === "function" && /^[0-9a-f-]{36}$/i.test(approvalId) && /^[0-9a-f-]{36}$/i.test(workspaceId)) {
      const peek = await tx.$queryRaw<{ action_id: string | null }[]>`SELECT action_id FROM owner_approval_requests WHERE id = ${approvalId}::uuid AND workspace_id = ${workspaceId}::uuid`;
      await lockFinancialSourceIfAny(tx, workspaceId, peek[0]?.action_id ?? null); // lock order: source row, then approval row (the order an execution takes)
    }
    const current = await tx.ownerApprovalRequest.findFirst({ where: { id: approvalId, workspaceId }, select: approvalSelect });
    if (!current) throw new NotFoundError("OwnerApprovalRequest", approvalId);
    // Authority is decided BEFORE anything about the approval's state is revealed. Memberships are share-locked first so a
    // concurrent revoke / suspension / reporting-line change cannot commit between this check and the decision committing.
    const verdict = await resolveApproverEligibility({ workspaceId, actorId, requesterId: current.requestedBy, actionDomain: current.actionDomain ?? null, businessId: current.businessId ?? null, amountCents: (current as { amountCents?: bigint | null }).amountCents ?? null, actionId: current.actionId ?? null, requestCreatedAt: current.createdAt, lockMemberships: true }, tx);
    if (!verdict.eligible) {
      // The requester knows their own request exists and may be told why; any other refused caller gets the unknown-id answer.
      if (current.requestedBy === actorId) throw new ForbiddenError(verdict.reason);
      throw new NotFoundError("OwnerApprovalRequest", approvalId);
    }
    if (!MUTABLE_STATUSES.includes(current.status as ApprovalStatus)) {
      throw new ValidationError(
        `Cannot decide on approval in status ${current.status}. Only PENDING or DEFERRED approvals can be decided.`
      );
    }
    const upd = await tx.ownerApprovalRequest.updateMany({
      where: { id: approvalId, workspaceId, status: current.status },
      data: { status: decision, rationale: rationale ?? null, decidedById: actorId, decidedAt: new Date(), updatedBy: actorId },
    });
    if (upd.count !== 1) throw new ValidationError("This approval was decided by someone else; reload it.");
    await emitAuditEvent({
      workspaceId,
      actorId,
      eventName: AUDIT_EVENTS.APPROVAL_DECIDED,
      entityType: "OwnerApprovalRequest",
      entityId: approvalId,
      payload: { decision, actionId: current.actionId, actionDomain: current.actionDomain, authority: verdict.basis },
    }, tx as never);
    if (decision === "APPROVED" && current.actionId) await recordApprovalGranted(tx, workspaceId, actorId, approvalId, current.businessId, current.actionId);
    return current;
  });

  // Downstream signals run after the commit and are RECOVERABLE: rescopeTriggered is the durable marker and is set only once
  // the rescope signal has actually been delivered, so a REJECTED row with rescopeTriggered=false is re-driven by
  // recoverPendingApprovalSignals(). A failed signal never un-decides the committed decision.
  if (decision === "REJECTED") await deliverRescope(workspaceId, actorId, approvalId, approval.businessId, approval.actionId, approval.actionDomain);

  const reloaded = await loadApproval(approvalId, workspaceId);
  return toPublicDTO(reloaded);
}

async function deliverRescope(workspaceId: string, actorId: string, approvalId: string, businessId: string, actionId: string | null, actionDomain: string | null): Promise<boolean> {
  try {
    // ONE transaction: delivered-marker, the reassessment event it stands for, and the rescope audit commit together (exactly-once
    // effect). Any failure rolls all three back, the marker stays false and recovery re-drives it; a concurrent recovery that
    // finds the marker already set does nothing.
    await db.$transaction(async (tx: Prisma.TransactionClient) => {
      const m = await tx.ownerApprovalRequest.updateMany({ where: { id: approvalId, workspaceId, rescopeTriggered: false }, data: { rescopeTriggered: true } });
      if (m.count !== 1) return;
      const { createReassessmentEvent } = await import("@/services/owner-mode/reassessment-event.service");
      await createReassessmentEvent(
        { workspaceId, businessId, trigger: "external_event_invalidation", triggerDescription: `Approval ${approvalId} rejected — action rescoped, domain re-evaluation triggered`, actorId, actionId: actionId ?? null },
        { db: { ownerReassessmentEvent: tx.ownerReassessmentEvent, auditEvent: tx.auditEvent, $transaction: (fn: (t: never) => Promise<unknown>) => fn(tx as never) } as never, uuid: () => randomUUID(), now: () => new Date() },
      );
      await emitAuditEvent({ workspaceId, ...toAuditActor(actorId), eventName: AUDIT_EVENTS.APPROVAL_ACTION_RESCOPED, entityType: "OwnerApprovalRequest", entityId: approvalId, payload: { actionId, actionDomain } }, tx as never);
    });
    return true;
  } catch {
    return false; // marker stays false: recoverPendingApprovalSignals() re-drives it
  }
}

/** Re-drive rejection signals whose delivery did not complete (REJECTED, rescopeTriggered=false). Idempotent per approval. */
export async function recoverPendingApprovalSignals(workspaceId: string, actorId: string, limit = 25): Promise<number> {
  const rows = await db.ownerApprovalRequest.findMany({ where: { workspaceId, status: "REJECTED", rescopeTriggered: false }, select: { id: true, businessId: true, actionId: true, actionDomain: true }, take: limit });
  let n = 0;
  for (const r of rows) if (await deliverRescope(workspaceId, actorId, r.id, r.businessId, r.actionId, r.actionDomain)) n++;
  return n;
}

/** Runs INSIDE the decision transaction: the assignment touch and its audit event commit with the decision or not at all. */
async function recordApprovalGranted(tx: Prisma.TransactionClient, workspaceId: string, actorId: string, approvalId: string, businessId: string, actionId: string): Promise<void> {
  const assignment = await tx.ownerActionAssignment.findFirst({ where: { workspaceId, businessId, actionId }, orderBy: { createdAt: "desc" }, select: { id: true } });
  if (!assignment) return;
  await tx.ownerActionAssignment.update({ where: { id: assignment.id }, data: { updatedBy: actorId } });
  await emitAuditEvent({ workspaceId, actorId, eventName: AUDIT_EVENTS.OWNER_ACTION_APPROVAL_GRANTED, entityType: "OwnerActionAssignment", entityId: assignment.id, payload: { approvalId, actionId } }, tx as never);
}

// ─── Initiate Appeal ─────────────────────────────────────────────────────────

export interface InitiateAppealInput {
  workspaceId: string;
  actorId: string;
  idempotencyKey: string;
  priorApprovalId: string;
}

export async function initiateAppeal(input: InitiateAppealInput): Promise<PublicApprovalDTO> {
  const { workspaceId, actorId, idempotencyKey, priorApprovalId } = input;

  const prior = await loadApproval(priorApprovalId, workspaceId);
  await assertApprovalParticipant(workspaceId, actorId, prior);

  if (prior.status !== "REJECTED") {
    throw new ValidationError(
      `Appeals can only be initiated against REJECTED approvals. Current status: ${prior.status}`
    );
  }

  const replay = async (): Promise<PublicApprovalDTO | null> => {
    const existing = await db.ownerApprovalRequest.findFirst({ where: { workspaceId, idempotencyKey }, select: approvalSelect });
    if (!existing) return null;
    if ((existing as ApprovalRow).requestedBy !== actorId) throw new ConflictError("That idempotency key is already in use.");
    return toPublicDTO(existing as ApprovalRow);
  };
  const first = await replay();
  if (first) return first;

  try {
    return await db.$transaction(async (tx: Prisma.TransactionClient) => {
      await lockFinancialSourceIfAny(tx, workspaceId, prior.actionId ?? null);
      const row = await tx.ownerApprovalRequest.create({
        data: {
          workspaceId, idempotencyKey, businessId: prior.businessId, actionId: prior.actionId, actionDomain: prior.actionDomain,
          amountCents: (prior as { amountCents?: bigint | null }).amountCents ?? null,
          requestedBy: actorId, status: "PENDING", appealOfId: priorApprovalId, createdBy: actorId,
        },
        select: approvalSelect,
      });
      await emitAuditEvent({
        workspaceId, actorId, eventName: AUDIT_EVENTS.APPROVAL_APPEAL_INITIATED, entityType: "OwnerApprovalRequest", entityId: row.id,
        payload: { priorApprovalId, businessId: prior.businessId, actionId: prior.actionId },
      }, tx as never);
      return toPublicDTO(row as ApprovalRow);
    });
  } catch (e) {
    if ((e as { code?: string })?.code === "P2002") { const again = await replay(); if (again) return again; }
    throw e;
  }
}

// ─── List / Get ───────────────────────────────────────────────────────────────

export async function getApproval(input: {
  workspaceId: string;
  approvalId: string;
}): Promise<PublicApprovalDTO> {
  const row = await loadApproval(input.approvalId, input.workspaceId);
  return toPublicDTO(row);
}

export async function listApprovals(input: {
  workspaceId: string;
  businessId?: string;
  status?: string;
  actionId?: string;
  /** Required. Results are limited to what this member may see: owners see all; others only requests they raised or may decide (fail closed). */
  viewerId: string;
}): Promise<PublicApprovalDTO[]> {
  const { workspaceId, businessId, status, actionId, viewerId } = input;
  // Fail closed: an omitted viewer must never become an unrestricted listing.
  if (!viewerId) return [];

  const rows = await db.ownerApprovalRequest.findMany({
    where: {
      workspaceId,
      ...(businessId ? { businessId } : {}),
      ...(status ? { status } : {}),
      ...(actionId ? { actionId } : {}),
    },
    orderBy: { createdAt: "desc" },
    select: approvalSelect,
  });

  const viewer = await db.workspaceMembership.findFirst({ where: { workspaceId, userId: viewerId, isActive: true, suspendedAt: null, offboardedAt: null }, select: { role: true } });
  if (!viewer) return [];
  if (viewer.role === "owner") return (rows as ApprovalRow[]).map(toPublicDTO);
  const visible: ApprovalRow[] = [];
  for (const r of rows as ApprovalRow[]) {
    if (r.requestedBy === viewerId) { visible.push(r); continue; }
    const v = await resolveApproverEligibility({ workspaceId, actorId: viewerId, requesterId: r.requestedBy, actionDomain: r.actionDomain ?? null, businessId: r.businessId ?? null, amountCents: (r as { amountCents?: bigint | null }).amountCents ?? null, actionId: r.actionId ?? null, requestCreatedAt: r.createdAt });
    if (v.eligible) visible.push(r);
  }
  return visible.map(toPublicDTO);
}
