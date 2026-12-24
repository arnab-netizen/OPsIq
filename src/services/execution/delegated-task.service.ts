/**
 * Delegated task transition service (Slice 7, IO).
 *
 * Applies a backend-enforced, authorized status transition atomically: the status
 * write and its audit event are written in ONE transaction, so a failed audit
 * write rolls back the state change (no silent state mutation). The update is
 * guarded on the expected current status + workspaceId (concurrency safety +
 * workspace isolation). Authorization is the pure FSM
 * `@/domain/execution/delegated-task`.
 *
 * The Prisma `DelegatedTask` model and its migrations exist; this service takes an
 * injected task/audit store (unit-proven via DI fakes, DB-proven through the process-task
 * delegation services). Routes must call this service (no transition logic in routes/UI).
 */

import { AUDIT_EVENTS } from "@/domain/constants/audit-events";
import { emitAuditEvent, type AuditClient, type Visibility } from "@/infra/audit";
import type { AuditEventName } from "@/domain/constants/audit-events";
import {
  DelegatedTask,
  DelegatedTaskStatus,
  TaskActor,
  planTaskTransition,
} from "@/domain/execution/delegated-task";

interface QueryArgs {
  where: Record<string, unknown>;
  data?: Record<string, unknown>;
}
interface TaskDelegate {
  updateMany(args: QueryArgs): Promise<{ count: number }>;
}
export interface TaskTx {
  delegatedTask: TaskDelegate;
  auditEvent: AuditClient["auditEvent"];
}
export interface TaskDb extends TaskTx {
  $transaction<T>(fn: (tx: TaskTx) => Promise<T>): Promise<T>;
}
export interface TaskDeps {
  db: TaskDb;
  now: () => Date;
  /**
   * Execution-boundary authority re-check, run INSIDE the transaction when the assignee starts or resumes work.
   * Recording evidence is NOT gated by it (a worker whose authority changed can still report what happened);
   * performing further work is. Absent in DI-fake unit tests; always supplied by the default deps.
   */
  reassess?: (tx: TaskTx, task: DelegatedTask) => Promise<void>;
}

async function resolveDefaultDeps(): Promise<TaskDeps> {
  const { db } = await import("@/lib/db");
  const { assertAssigneeStillAuthorised } = await import("@/services/execution/task-assignment.service");
  const reassess = async (tx: TaskTx, task: DelegatedTask) => {
    const row = (await (tx as unknown as { delegatedTask: { findFirst(a: unknown): Promise<unknown> } }).delegatedTask.findFirst({ where: { id: task.taskId, workspaceId: task.workspaceId }, select: { workspaceId: true, assignedUserId: true, taskType: true, amountCents: true, locationId: true, processExecutionTaskKey: true, dependsOnPackageKeys: true } })) as { workspaceId: string; assignedUserId: string | null; taskType: string | null; amountCents: bigint | null; locationId: string | null; processExecutionTaskKey: string | null; dependsOnPackageKeys: string[] } | null;
    if (!row) return;
    await assertAssigneeStillAuthorised(tx as never, row);
    if (row.processExecutionTaskKey) {
      const { assertTaskBusinessEligibility, assertWorkPlanActive } = await import("@/services/execution/process-task-delegation.service");
      await assertWorkPlanActive(tx as never, row.workspaceId, row.processExecutionTaskKey, task.workOrderId ?? null);
      if (row.assignedUserId) await assertTaskBusinessEligibility(tx as never, row.workspaceId, row.processExecutionTaskKey, row.assignedUserId, row.locationId);
    }
    // Financially linked work: further execution needs the authoritative source, its exposure, the approval and its binding, the plan
    // commitment and the packages' own total to still agree, read under the source/approval row locks in THIS transaction. Recording
    // evidence is deliberately not gated (this runs only on start/resume).
    if (row.processExecutionTaskKey) {
      const fin = await import("@/services/owner-mode/financial-process-link.service");
      if (row.processExecutionTaskKey.startsWith(fin.FINANCIAL_TASK_KEY_PREFIX)) {
        await fin.assertFinancialPackageAuthority(tx as never, row.workspaceId, row.processExecutionTaskKey);
      }
    }
    // Work packages: a package cannot start until the packages it depends on are approved complete.
    if (row.processExecutionTaskKey && row.dependsOnPackageKeys.length > 0) {
      const done = await (tx as unknown as { delegatedTask: { count(a: unknown): Promise<number> } }).delegatedTask.count({ where: { workspaceId: row.workspaceId, processExecutionTaskKey: row.processExecutionTaskKey, workPackageKey: { in: row.dependsOnPackageKeys }, status: "APPROVED_COMPLETE" } });
      if (done !== row.dependsOnPackageKeys.length) throw new TaskTransitionNotAllowedError("Prerequisite work packages are not complete yet.");
    }
  };
  return { db: db as unknown as TaskDb, now: () => new Date(), reassess };
}

export class TaskTransitionNotAllowedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "TaskTransitionNotAllowedError";
  }
}
export class TaskTransitionConflictError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "TaskTransitionConflictError";
  }
}

export interface TaskTransitionCommand {
  task: DelegatedTask;
  to: DelegatedTaskStatus;
  actor: TaskActor;
  /** The acting user id (for audit + Slice 3 separation-of-duty). */
  actorId: string;
  /** Slice 3 — proof-to-completion gate inputs (supplied when known). */
  proofRequired?: boolean;
  proofCleared?: boolean;
  /** Explicit, audited owner emergency override of the Slice 3 anti-gaming gates. */
  ownerOverride?: boolean;
  /**
   * Additional audit events to write INSIDE the same transaction as the state change
   * (EH-28). Lets callers record completion/override markers atomically so a completion
   * can never be left un-audited if the process dies after commit.
   */
  extraAuditEvents?: Array<{
    eventName: AuditEventName;
    payload?: Record<string, unknown>;
    visibility?: Visibility;
  }>;
}

/**
 * Authorize + apply a task status transition atomically.
 * @throws TaskTransitionNotAllowedError when the FSM denies the transition
 * @throws TaskTransitionConflictError when the guarded update matched 0 rows
 *         (concurrent change, wrong workspace, or stale status) — fail closed.
 */
export async function applyTaskTransition(
  command: TaskTransitionCommand,
  injected?: TaskDeps
): Promise<DelegatedTaskStatus> {
  const deps = injected ?? (await resolveDefaultDeps());
  const { task, to, actor, actorId } = command;

  const decision = planTaskTransition(task.status, to, actor, {
    actorUserId: actorId,
    performerUserId: task.assignedUserId,
    proofRequired: command.proofRequired,
    proofCleared: command.proofCleared,
    ownerOverride: command.ownerOverride,
  });
  if (!decision.allowed) {
    throw new TaskTransitionNotAllowedError(decision.reason);
  }

  const now = deps.now();
  // Server-trusted work-start: stamp workStartedAt only on the FIRST start edge (ASSIGNED/ACKNOWLEDGED →
  // IN_PROGRESS). A resume from BLOCKED → IN_PROGRESS must NOT overwrite the original start, so it is
  // excluded. Never fabricated: a task that never starts leaves workStartedAt null (→ TIMING_MISSING).
  const startsWork =
    to === DelegatedTaskStatus.IN_PROGRESS &&
    (task.status === DelegatedTaskStatus.ASSIGNED || task.status === DelegatedTaskStatus.ACKNOWLEDGED);
  // Start/resume by the assignee is "further work": re-verify their CURRENT authority (status, type, amount, location).
  const resumesWork = to === DelegatedTaskStatus.IN_PROGRESS && actorId === task.assignedUserId;
  await deps.db.$transaction(async (tx) => {
    if (resumesWork && deps.reassess) await deps.reassess(tx, task);
    const updated = await tx.delegatedTask.updateMany({
      // guard on id + workspace (isolation) + expected status (concurrency)
      where: {
        id: task.taskId,
        workspaceId: task.workspaceId,
        status: task.status,
      },
      data: { status: to, updatedAt: now, ...(startsWork ? { workStartedAt: now } : {}) },
    });
    if (updated.count !== 1) {
      throw new TaskTransitionConflictError(
        `Task ${task.taskId} was not in expected state ${task.status} (workspace ${task.workspaceId}); no transition applied.`
      );
    }
    // Audit INSIDE the transaction: a failed audit write rolls back the status
    // change, so state never mutates without its audit record (Slice 7 rule 4).
    await emitAuditEvent({ workspaceId: task.workspaceId, eventName: AUDIT_EVENTS.TASK_STATUS_CHANGED, actorId, actorType: "user", entityType: "delegated_task", entityId: task.taskId, payload: {
          fromStatus: task.status,
          toStatus: to,
          actorRole: actor.role,
        }, visibility: "internal" }, tx);
    // EH-28 — caller-supplied completion/override markers, atomic with the state change.
    for (const ev of command.extraAuditEvents ?? []) {
      await emitAuditEvent({ workspaceId: task.workspaceId, eventName: ev.eventName, actorId, actorType: "user", entityType: "delegated_task", entityId: task.taskId, payload: ev.payload ?? {}, visibility: ev.visibility ?? "internal" }, tx);
    }
  });

  return to;
}
