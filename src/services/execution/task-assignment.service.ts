/**
 * Delegated-task assignment (P1-A runtime-readiness: closes blocker B5's inert proof loop).
 *
 * Nothing in production previously CREATED a delegated task or a proof requirement, so `proofRequirementId` was never
 * set and the completion gate (`completeTask`) could never demand proof — staff could mark any task "done" with zero
 * evidence, and `POST /api/proof/submit` returned "Task not found" for every real user. This service is the missing
 * create path: an owner/manager assigns a task and, when proof is required, it creates the ProofRequirement + an
 * initial PENDING_SUBMISSION Proof row and wires `proofRequirementId` onto the task, so the EXISTING, proven FSM
 * (submitProof → reviewProof → completeTask) actually enforces proof. No FSM or gate change; workspace-scoped;
 * audited; the requirement+proof+task wiring is written in one transaction.
 */
import { randomUUID } from "crypto";
import type { Prisma } from "@/generated/prisma/client";
import { db } from "@/lib/db";
import { emitAuditEvent } from "@/infra/audit";
import { AUDIT_EVENTS } from "@/domain/constants/audit-events";
import { BadRequestError } from "@/infra/errors";
import { assertAssigneeAtLocation } from "@/services/workspace/location.service";
import { DelegatedTaskStatus } from "@/domain/execution/delegated-task";
import { ProofStatus, ProofRiskLevel, type ProofType } from "@/domain/execution/proof";

export interface AssignTaskProofRequirement {
  proofType: ProofType;
  requiredFields?: string[];
  riskLevel?: ProofRiskLevel;
  reviewerRole?: string | null;
  ownerOverrideAllowed?: boolean;
}

export interface AssignTaskInput {
  workspaceId: string;
  actorId: string;
  title: string;
  description?: string | null;
  assignedUserId?: string | null;
  assignedRole?: string | null;
  /** Optional location (WorkspaceLocation of THIS workspace); the assignee must be an owner/admin or scoped to it. */
  locationId?: string | null;
  /** Optional task type / amount, checked against the assignee's membership allowedTaskTypes / authorityLimits.maxAmountCents. */
  taskType?: string | null;
  amountCents?: number | null;
  dueAt?: Date | null;
  /** When present, the task is created PROOF_REQUIRED with a wired ProofRequirement + PENDING_SUBMISSION Proof. */
  requireProof?: AssignTaskProofRequirement | null;
  /** Governed link to the ProcessExecutionTask (taskKey) this work executes; unique per workspace. */
  processExecutionTaskKey?: string | null;
  /** Work package within that source task ('' = undivided), its WorkOrder, and prerequisite package keys. */
  workPackageKey?: string;
  workOrderId?: string | null;
  dependsOnPackageKeys?: string[];
  /** Runs INSIDE the creation transaction before the task is written (source-task validation / state flip). */
  inTx?: (tx: unknown) => Promise<void>;
}

interface MemberAuthority { role: string; allowedTaskTypes: string[] | null; authorityLimits: unknown }

/**
 * Delegated-authority policy (fail-closed on money). The owner is unrestricted. Admins skip the task-type list only.
 * For everyone except the owner, authorityLimits.maxAmountCents caps the task amount; a member (admin included) with NO cap
 * may only be given or take work with no money attached (task eligibility is never financial authority). For other members an
 * empty allowedTaskTypes means "no type restriction" on ordinary work; a non-empty list must contain the task's type
 * (a typed list never admits an untyped task). Amounts are workspace-currency minor units (the workspace has one
 * reporting currency; there is no per-task currency).
 */
export function assertWithinDelegatedAuthority(m: MemberAuthority, taskType: string | null, amountCents: number | bigint | null): void {
  if (m.role === "owner") return;
  const privileged = m.role === "admin";
  const allowed = m.allowedTaskTypes ?? [];
  if (!privileged && allowed.length > 0 && (!taskType || !allowed.includes(taskType))) throw new BadRequestError("That task type is outside this person's delegated authority.");
  const rawCap = (m.authorityLimits as { maxAmountCents?: unknown } | null)?.maxAmountCents;
  const cap = typeof rawCap === "number" && Number.isSafeInteger(rawCap) && rawCap >= 0 ? BigInt(rawCap) : null;
  const amount = amountCents === null ? null : BigInt(amountCents);
  if (cap !== null) {
    if (amount !== null && amount > cap) throw new BadRequestError("That amount is outside this person's delegated authority.");
  } else if (amount !== null && amount > BigInt(0)) {
    throw new BadRequestError("That amount is outside this person's delegated authority.");
  }
}

/**
 * Reporting-line scope (WorkspaceMembership.managerId). Once a workspace has recorded ANY reporting line, a non-owner
 * may only give work to someone in their own reporting subtree (direct or indirect reports) — the owner is unrestricted.
 * A workspace with no recorded hierarchy keeps the flat behaviour (truthfully: nothing to scope by).
 */
type ScopeClient = { workspaceMembership: { findFirst(a: unknown): Promise<unknown>; findMany(a: unknown): Promise<unknown> } };

/**
 * The people an actor may give work to under the reporting-line rule: null = unrestricted (owner, or a workspace with no
 * recorded hierarchy), otherwise the actor's direct and indirect reports. The single source for assignment AND listing.
 */
export async function reportingScopeUserIds(client: ScopeClient, workspaceId: string, actor: { id: string; role: string }): Promise<Set<string> | null> {
  if (actor.role === "owner") return null;
  const anyLine = await client.workspaceMembership.findFirst({ where: { workspaceId, managerId: { not: null }, isActive: true }, select: { id: true } });
  if (!anyLine) return null;
  const rows = (await client.workspaceMembership.findMany({ where: { workspaceId, isActive: true, managerId: { not: null } }, select: { userId: true, managerId: true } })) as Array<{ userId: string; managerId: string }>;
  const mgr = new Map(rows.map((r) => [r.userId, r.managerId]));
  const out = new Set<string>();
  for (const r of rows) {
    let cur: string | undefined = r.managerId;
    for (let depth = 0; cur && depth < 20; depth++) { // depth cap also bounds a corrupt cycle
      if (cur === actor.id) { out.add(r.userId); break; }
      cur = mgr.get(cur);
    }
  }
  return out;
}

export async function assertAssigneeInReportingScope(
  client: ScopeClient,
  workspaceId: string, actor: { id: string; role: string }, assigneeId: string,
): Promise<void> {
  if (actor.id === assigneeId) return;
  const scope = await reportingScopeUserIds(client, workspaceId, actor);
  if (scope === null || scope.has(assigneeId)) return;
  throw new BadRequestError("That person is outside your reporting line.");
}

/**
 * Execution-boundary re-check: the person doing the work must STILL be an active, non-suspended member, still within
 * the task's type/amount authority and still scoped to its location. Reuses the assignment-time policies unchanged so a
 * later authority change, suspension, offboarding or revoked location scope stops execution of already-assigned work.
 */
export async function assertAssigneeStillAuthorised(
  client: { workspaceMembership: { findFirst(a: unknown): Promise<unknown> }; workspaceLocation: { findFirst(a: unknown): Promise<unknown> }; membershipLocationScope: { findUnique(a: unknown): Promise<unknown> }; membershipBusinessScope: { count(a: unknown): Promise<number> } },
  task: { workspaceId: string; assignedUserId: string | null; taskType: string | null; amountCents: bigint | number | null; locationId: string | null },
): Promise<void> {
  if (!task.assignedUserId) return;
  const member = (await client.workspaceMembership.findFirst({ where: { workspaceId: task.workspaceId, userId: task.assignedUserId, isActive: true, suspendedAt: null, offboardedAt: null }, select: { id: true, role: true, allowedTaskTypes: true, authorityLimits: true } })) as MemberAuthority | null;
  if (!member) throw new BadRequestError("This person's access to this workspace has ended.");
  assertWithinDelegatedAuthority(member, task.taskType, task.amountCents);
  if (task.locationId) await assertAssigneeAtLocation(client as never, task.workspaceId, task.assignedUserId, task.locationId);
}

export interface AssignedTask {
  taskId: string;
  workspaceId: string;
  status: DelegatedTaskStatus;
  proofRequirementId: string | null;
  proofId: string | null;
}

interface AssignTx {
  workspaceLocation: { findFirst(a: unknown): Promise<unknown> };
  membershipLocationScope: { findUnique(a: unknown): Promise<unknown> };
  membershipBusinessScope: { count(a: unknown): Promise<number> };
  workspaceMembership: { findFirst(a: unknown): Promise<unknown> };
  delegatedTask: { create(a: unknown): Promise<unknown>; update(a: unknown): Promise<unknown> };
  proofRequirement: { create(a: unknown): Promise<unknown> };
  proof: { create(a: unknown): Promise<unknown> };
}
export interface AssignTaskDeps {
  db: { $transaction<T>(fn: (tx: AssignTx) => Promise<T>, opts?: { maxWait?: number; timeout?: number }): Promise<T> };
  uuid: () => string;
  now: () => Date;
  /** Audit emitter; runs INSIDE the creation transaction so a failed audit rolls the task back. */
  emit?: typeof emitAuditEvent;
}

async function resolveDeps(): Promise<AssignTaskDeps> {
  return { db: db as unknown as AssignTaskDeps["db"], uuid: () => randomUUID(), now: () => new Date() };
}

/** Create + assign a delegated task, wiring a proof requirement when proof is demanded. Workspace-scoped; audited. */
export async function assignDelegatedTask(input: AssignTaskInput, injected?: AssignTaskDeps): Promise<AssignedTask> {
  const deps = injected ?? (await resolveDeps());
  const now = deps.now();
  const taskId = deps.uuid();
  const rp = input.requireProof ?? null;

  const wired = await deps.db.$transaction(async (tx) => {
    // Delegated authority only ever reaches an ACTIVE, non-suspended member of THIS workspace: an id from another
    // workspace, an offboarded or suspended member, or a non-member is refused (same message for each — no probing).
    // The ASSIGNER is bound by the same authority: a non-owner cannot delegate money or work beyond their own limits.
    if (input.actorId && (input.amountCents ?? 0) > 0) {
      const actorMember = (await tx.workspaceMembership.findFirst({ where: { workspaceId: input.workspaceId, userId: input.actorId, isActive: true, suspendedAt: null, offboardedAt: null }, select: { id: true, role: true, allowedTaskTypes: true, authorityLimits: true } })) as MemberAuthority | null;
      if (!actorMember) throw new BadRequestError("You are not authorised to delegate this amount.");
      assertWithinDelegatedAuthority(actorMember, input.taskType ?? null, input.amountCents ?? null);
    }
    if (input.assignedUserId && input.actorId) {
      const a = (await tx.workspaceMembership.findFirst({ where: { workspaceId: input.workspaceId, userId: input.actorId, isActive: true }, select: { role: true } })) as { role: string } | null;
      if (a) await assertAssigneeInReportingScope(tx as never, input.workspaceId, { id: input.actorId, role: a.role }, input.assignedUserId);
    }
    if (input.assignedUserId) {
      const member = (await tx.workspaceMembership.findFirst({ where: { workspaceId: input.workspaceId, userId: input.assignedUserId, isActive: true, suspendedAt: null, offboardedAt: null }, select: { id: true, role: true, allowedTaskTypes: true, authorityLimits: true } })) as MemberAuthority | null;
      if (!member) throw new BadRequestError("That person cannot be assigned work in this workspace.");
      assertWithinDelegatedAuthority(member, input.taskType ?? null, input.amountCents ?? null);
    }
    if (input.locationId) {
      if (!input.assignedUserId) throw new BadRequestError("Location-bound work needs a named assignee.");
      await assertAssigneeAtLocation(tx, input.workspaceId, input.assignedUserId, input.locationId);
    }
    if (input.inTx) await input.inTx(tx);
    await tx.delegatedTask.create({
      data: {
        processExecutionTaskKey: input.processExecutionTaskKey ?? null,
        workPackageKey: input.workPackageKey ?? "",
        workOrderId: input.workOrderId ?? null,
        dependsOnPackageKeys: input.dependsOnPackageKeys ?? [],
        id: taskId,
        workspaceId: input.workspaceId,
        title: input.title,
        description: input.description ?? null,
        status: rp ? DelegatedTaskStatus.PROOF_REQUIRED : DelegatedTaskStatus.ASSIGNED,
        assignedUserId: input.assignedUserId ?? null,
        assignedRole: input.assignedRole ?? null,
        locationId: input.locationId ?? null,
        taskType: input.taskType ?? null,
        amountCents: input.amountCents == null ? null : BigInt(input.amountCents),
        dueAt: input.dueAt ?? null,
        createdByUserId: input.actorId,
        updatedAt: now,
      },
    });

    const emit = deps.emit ?? emitAuditEvent;
    const finish = async (r: { proofRequirementId: string | null; proofId: string | null }) => {
      await emit({
        eventName: AUDIT_EVENTS.TASK_ASSIGNED,
        actorId: input.actorId,
        workspaceId: input.workspaceId,
        entityType: "delegated_task",
        entityId: taskId,
        payload: { processExecutionTaskKey: input.processExecutionTaskKey ?? null, title: input.title, proofRequired: rp != null, assignedUserId: input.assignedUserId ?? null, proofRequirementId: r.proofRequirementId },
      }, tx as never);
      return r;
    };

    if (!rp) return finish({ proofRequirementId: null, proofId: null });

    const proofRequirementId = deps.uuid();
    const proofId = deps.uuid();
    await tx.proofRequirement.create({
      data: {
        id: proofRequirementId,
        workspaceId: input.workspaceId,
        taskId,
        proofType: rp.proofType,
        requiredFields: rp.requiredFields ?? [],
        riskLevel: rp.riskLevel ?? ProofRiskLevel.LOW,
        reviewerRole: rp.reviewerRole ?? null,
        ownerOverrideAllowed: rp.ownerOverrideAllowed ?? false,
      },
    });
    await tx.proof.create({
      data: {
        id: proofId,
        workspaceId: input.workspaceId,
        taskId,
        proofRequirementId,
        proofType: rp.proofType,
        status: ProofStatus.PENDING_SUBMISSION,
        updatedAt: now,
      },
    });
    // Wire the requirement onto the task so completeTask's gate (proofRequirementId != null) fires.
    await tx.delegatedTask.update({ where: { id: taskId }, data: { proofRequirementId, updatedAt: now } });
    return finish({ proofRequirementId, proofId });
  }, { maxWait: 30000, timeout: 60000 });

  return {
    taskId,
    workspaceId: input.workspaceId,
    status: rp ? DelegatedTaskStatus.PROOF_REQUIRED : DelegatedTaskStatus.ASSIGNED,
    proofRequirementId: wired.proofRequirementId,
    proofId: wired.proofId,
  };
}

const REASSIGNABLE = [DelegatedTaskStatus.ASSIGNED, DelegatedTaskStatus.ACKNOWLEDGED, DelegatedTaskStatus.PROOF_REQUIRED];

/**
 * Move NOT-YET-STARTED work to another person. Same authority contract as assignment: the actor (unless owner) must hold
 * the amount authority, the new assignee must be an active member within type/amount/location authority. Started,
 * blocked, submitted or finished work is refused (those need an explicit owner decision, not a silent hand-over).
 * Guarded on the expected current assignee + status, audited in the same transaction.
 */
export async function reassignDelegatedTask(input: { workspaceId: string; actorId: string; taskId: string; newAssigneeId: string; reason: string }): Promise<{ taskId: string; assignedUserId: string }> {
  if (!input.reason.trim()) throw new BadRequestError("A reason is required to reassign work.");
  return db.$transaction(async (tx: Prisma.TransactionClient) => {
    const t = await tx.delegatedTask.findFirst({ where: { id: input.taskId, workspaceId: input.workspaceId }, select: { status: true, assignedUserId: true, taskType: true, amountCents: true, locationId: true, workStartedAt: true, processExecutionTaskKey: true } });
    if (!t) throw new BadRequestError("Task not found in this workspace.");
    if (!REASSIGNABLE.includes(t.status as DelegatedTaskStatus) || t.workStartedAt) throw new BadRequestError("Only work that has not started can be reassigned.");
    if (t.assignedUserId === input.newAssigneeId) throw new BadRequestError("That person already has this task.");
    const sel = { id: true, role: true, allowedTaskTypes: true, authorityLimits: true } as const;
    const active = { workspaceId: input.workspaceId, isActive: true, suspendedAt: null, offboardedAt: null };
    if ((t.amountCents ?? BigInt(0)) > BigInt(0)) {
      const actor = (await tx.workspaceMembership.findFirst({ where: { ...active, userId: input.actorId }, select: sel })) as MemberAuthority | null;
      if (!actor) throw new BadRequestError("You are not authorised to reassign this amount.");
      assertWithinDelegatedAuthority(actor, t.taskType, t.amountCents);
    }
    const me = (await tx.workspaceMembership.findFirst({ where: { workspaceId: input.workspaceId, userId: input.actorId, isActive: true }, select: { role: true } })) as { role: string } | null;
    if (me) await assertAssigneeInReportingScope(tx as never, input.workspaceId, { id: input.actorId, role: me.role }, input.newAssigneeId);
    const next = (await tx.workspaceMembership.findFirst({ where: { ...active, userId: input.newAssigneeId }, select: sel })) as MemberAuthority | null;
    if (!next) throw new BadRequestError("That person cannot be assigned work in this workspace.");
    assertWithinDelegatedAuthority(next, t.taskType, t.amountCents);
    if (t.locationId) await assertAssigneeAtLocation(tx as never, input.workspaceId, input.newAssigneeId, t.locationId);
    if (t.processExecutionTaskKey) { const { assertTaskBusinessEligibility } = await import("@/services/execution/process-task-delegation.service"); await assertTaskBusinessEligibility(tx as never, input.workspaceId, t.processExecutionTaskKey, input.newAssigneeId, t.locationId); }
    const r = await tx.delegatedTask.updateMany({ where: { id: input.taskId, workspaceId: input.workspaceId, status: t.status, assignedUserId: t.assignedUserId, workStartedAt: null }, data: { assignedUserId: input.newAssigneeId, assignedRole: null, updatedAt: new Date() } });
    if (r.count !== 1) throw new BadRequestError("The task changed while it was being reassigned; reload and retry.");
    await emitAuditEvent({ eventName: AUDIT_EVENTS.TASK_REASSIGNED, actorId: input.actorId, workspaceId: input.workspaceId, entityType: "delegated_task", entityId: input.taskId, payload: { fromUserId: t.assignedUserId, toUserId: input.newAssigneeId, reason: input.reason.trim() } }, tx as never);
    return { taskId: input.taskId, assignedUserId: input.newAssigneeId };
  }, { maxWait: 30000, timeout: 60000 });
}
