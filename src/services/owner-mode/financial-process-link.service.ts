/**
 * Durable relationship between a governed finance/budget action and its process-task work breakdown (no new engine, no migration).
 *
 * The finance/budget action stays the single authoritative record of the money at stake. When the owner wants it broken into delegated
 * work packages, the EXISTING process-task / work-package machinery is used: one ProcessExecutionTask is derived from the action with
 *   sourceFamily = FINANCIAL_ACTION, sourceFindingKey = <actionId>, taskKey = financial-action:<actionId>   (unique per workspace),
 *   costEstimate = the action's authoritative exposure, approvalLevel = MANAGER_APPROVAL_REQUIRED (delegable by the supervisor; the owner's act of planning an action whose exposure they established is the authority, and a recorded approval request must still cover it).
 * Consequences, all through existing mechanisms: the packages must add up to EXACTLY that cost estimate (aggregate exposure), the
 * owner's approval is bound to that exposure (approval-execution-binding), one task per action means one commitment per action
 * (unique key; concurrent expansions serialize on the locked source row), and the checks below make every material step of the task
 * re-read the authoritative action: it must still exist, be open, have an established exposure, and that exposure must equal the
 * task's commitment (an exposure raised or lowered after planning blocks start, delegation, planning and completion until the owner
 * re-plans). Cancelling the action cancels the task, its open packages and its work order, and raises a reassessment.
 */
import { randomUUID } from "crypto";
import { Prisma } from "@/generated/prisma/client";
import { db } from "@/lib/db";
import { emitAuditEvent } from "@/infra/audit";
import { AUDIT_EVENTS } from "@/domain/constants/audit-events";
import { ConflictError, ValidationError } from "@/infra/errors";
import { approvalBindingHash, evaluateApprovalBinding, exposureCentsFromCostEstimate } from "@/domain/owner-mode/approval-execution-binding";
import { approvalRefusal, lockLatestApproval } from "@/services/owner-mode/financial-execution-guard.service";
import { lockFinancialSource } from "@/services/owner-mode/financial-assignment-source.service";
import { createReassessmentEvent } from "@/services/owner-mode/reassessment-event.service";

export const FINANCIAL_TASK_FAMILY = "FINANCIAL_ACTION";
/** Only this service may create a task of this family or under this key prefix; every other task writer must refuse them (source impersonation). */
export const FINANCIAL_TASK_KEY_PREFIX = "financial-action:";
export const isFinancialLinkIdentity = (family: string, taskKey: string): boolean => family === FINANCIAL_TASK_FAMILY || taskKey.startsWith(FINANCIAL_TASK_KEY_PREFIX);
export const financialTaskKey = (actionId: string): string => `${FINANCIAL_TASK_KEY_PREFIX}${actionId}`;
/** ProcessExecutionTask.costEstimate is Decimal(14,2): the largest exposure it can carry exactly, in minor units. */
export const MAX_TASK_EXPOSURE_CENTS = BigInt("99999999999999");

export class FinancialLinkRefusedError extends ConflictError {
  constructor(readonly reason: string, message: string) { super(message, { codes: [reason] }); }
}

/** Bind the plan to the exposure and identity it was made under (reuses the process-task approval-binding columns; no migration). */
function bindingOf(exposureCents: bigint, t: { workspaceId: string; businessId: string | null; taskKey: string; executionRoute: string; approvalLevel: string; requiredEvidence: string[] }, actorId: string) {
  return { approvedExposureCents: exposureCents, approvedAt: new Date(), approvedByUserId: actorId, approvalBindingHash: approvalBindingHash({ ...t, costEstimate: null }, exposureCents) };
}
const centsToDecimal = (c: bigint): string => `${c / BigInt(100)}.${(c % BigInt(100)).toString().padStart(2, "0")}`;

export interface LinkedTaskFacts { workspaceId: string; sourceFamily: string; sourceFindingKey: string; businessId: string | null; costEstimate: { toString(): string } | null }
type Reader = { processExecutionTask: { findFirst(a: unknown): Promise<unknown> }; ownerFinanceAction: { findFirst(a: unknown): Promise<unknown> }; ownerBudgetAction: { findFirst(a: unknown): Promise<unknown> }; ownerApprovalRequest: { findFirst(a: unknown): Promise<unknown> } };

/** Null when the task is not financially linked or is current; otherwise the reason it must not proceed. Unknown exposure is never zero. */
/** `inTransaction`: the caller is inside the transaction whose write relies on this answer — the source and approval rows are then locked for its duration. */
export async function financialLinkRefusal(client: Reader, task: LinkedTaskFacts, opts: { inTransaction?: boolean } = {}): Promise<{ code: string; message: string } | null> {
  if (task.sourceFamily !== FINANCIAL_TASK_FAMILY) return null;
  // Inside a transaction the validation and the write that relies on it must be one serialisation point: take the authoritative source row
  // (exposure, status and cancellation all write it) and the latest approval row (a revocation or re-decision writes it) so a concurrent
  // change waits for this transaction and what is read below cannot go stale before the caller commits. Outside a transaction (the default) this is a plain read.
  const raw = client as unknown as { $queryRaw?: (q: unknown) => Promise<unknown> };
  if (opts.inTransaction && typeof raw.$queryRaw === "function") {
    // Only the ambiguous-identity refusal is reported below as a link refusal; any other failure (deadlock, lock timeout, connection) aborts the transaction and must surface.
    try { await lockFinancialSource(client as unknown as Prisma.TransactionClient, task.workspaceId, task.sourceFindingKey); } catch (e) { if (!(e instanceof ValidationError)) throw e; }
    await lockLatestApproval(client as unknown as Prisma.TransactionClient, task.workspaceId, task.sourceFindingKey);
  }
  const where = { id: task.sourceFindingKey, workspaceId: task.workspaceId };
  const sel = { select: { businessId: true, status: true, exposureCents: true } };
  const fin = (await client.ownerFinanceAction.findFirst({ where, ...sel })) as { businessId: string; status: string; exposureCents: bigint | null } | null;
  const bud = (await client.ownerBudgetAction.findFirst({ where, ...sel })) as { businessId: string; status: string; exposureCents: bigint | null } | null;
  if (fin && bud) return { code: "AMBIGUOUS_SOURCE", message: "This action id names both a finance and a budget action; the work cannot be bound to a single source." };
  const src = fin ?? bud;
  if (!src || (task.businessId !== null && src.businessId !== task.businessId)) return { code: "FINANCIAL_SOURCE_MISSING", message: "The finance/budget action this work belongs to no longer exists in this business." };
  if (src.status === "cancelled" || src.status === "completed") return { code: "FINANCIAL_SOURCE_CLOSED", message: `The finance/budget action this work belongs to is ${src.status}.` };
  if (src.exposureCents === null) return { code: "EXPOSURE_UNKNOWN", message: "The action's financial exposure is not established, so its work cannot proceed." };
  let committed: bigint | null;
  try { committed = exposureCentsFromCostEstimate(task.costEstimate); } catch { committed = null; }
  if (committed === null) return { code: "COMMITMENT_UNKNOWN", message: "This work's committed amount is not recorded." };
  if (committed !== src.exposureCents) return { code: "EXPOSURE_CHANGED", message: "The action's exposure changed after this work was planned; the owner must re-plan it." };
  // The task is bound, through the EXISTING approval-binding contract, to the exposure, route, level, evidence requirements, business and
  // source identity it was planned under: any later change to those invalidates the plan until the owner plans again.
  const row = (await client.processExecutionTask.findFirst({ where: { workspaceId: task.workspaceId, taskKey: financialTaskKey(task.sourceFindingKey) }, select: { workspaceId: true, businessId: true, taskKey: true, sourceFamily: true, sourceFindingKey: true, executionRoute: true, approvalLevel: true, requiredEvidence: true, costEstimate: true, approvedExposureCents: true, approvedAt: true, approvedByUserId: true, approvalBindingHash: true } })) as (Parameters<typeof evaluateApprovalBinding>[0] & Parameters<typeof evaluateApprovalBinding>[1] & { sourceFamily: string; sourceFindingKey: string }) | null;
  if (!row || row.sourceFamily !== FINANCIAL_TASK_FAMILY || row.sourceFindingKey !== task.sourceFindingKey) return { code: "FINANCIAL_SOURCE_MISSING", message: "The financial work is not bound to its source action." };
  const binding = evaluateApprovalBinding(row, row);
  if (!binding.ok) return { code: binding.code, message: binding.reason };
  return approvalRefusal(client, { workspaceId: task.workspaceId, actionId: task.sourceFindingKey, kind: fin ? "FINANCE" : "BUDGET", businessId: src.businessId, exposureCents: src.exposureCents });
}

export async function assertFinancialLinkCurrent(client: Reader, task: LinkedTaskFacts, opts: { inTransaction?: boolean } = {}): Promise<void> {
  const r = await financialLinkRefusal(client, task, opts);
  if (r) throw new FinancialLinkRefusedError(r.code, r.message);
}

/**
 * Owner-level: derive (or idempotently re-derive) the process task for a finance/budget action. Requires an established exposure.
 * An existing task is re-derived only while it is untouched (PROPOSED/ACKNOWLEDGED); once approved or started, a changed exposure must
 * go through cancel-and-replan, never a silent change of an approved commitment.
 */
export async function expandFinancialActionIntoProcessTask(input: { workspaceId: string; actorId: string; actionId: string }) {
  const { workspaceId, actorId, actionId } = input;
  return db.$transaction(async (tx: Prisma.TransactionClient) => {
    const source = await lockFinancialSource(tx, workspaceId, actionId);
    if (!source) throw new ValidationError("Action not found in this workspace.");
    if (source.status === "cancelled" || source.status === "completed") throw new ValidationError(`This action is ${source.status}; it cannot be planned.`);
    if (source.exposureCents === null) throw new ValidationError("Establish the action's financial exposure before breaking it into work packages.");
    if (source.exposureCents > MAX_TASK_EXPOSURE_CENTS) throw new ValidationError("This exposure exceeds the largest amount a work plan can carry exactly.");
    const a = source.kind === "FINANCE"
      ? await tx.ownerFinanceAction.findFirst({ where: { id: actionId, workspaceId }, select: { title: true, description: true, verificationMethod: true } })
      : await tx.ownerBudgetAction.findFirst({ where: { id: actionId, workspaceId }, select: { title: true, requiredProof: true, verificationMethod: true } });
    if (!a) throw new ValidationError("Action not found in this workspace.");
    const taskKey = financialTaskKey(actionId);
    const cost = centsToDecimal(source.exposureCents);
    const existing = await tx.processExecutionTask.findFirst({ where: { workspaceId, taskKey } });
    const evidence = [(a as { requiredProof?: string }).requiredProof ?? "Evidence that the action was carried out as approved", `Verification: ${a.verificationMethod}`];
    if (existing) {
      if (exposureCentsFromCostEstimate(existing.costEstimate) === source.exposureCents) return { taskId: existing.id, taskKey, created: false, resynced: false };
      if (!["PROPOSED", "ACKNOWLEDGED"].includes(existing.status)) throw new FinancialLinkRefusedError("PLAN_ALREADY_COMMITTED", `This plan is ${existing.status.toLowerCase()} at a different amount; cancel it and plan again rather than changing an approved commitment.`);
      await tx.processExecutionTask.updateMany({ where: { id: existing.id, workspaceId, status: existing.status }, data: { costEstimate: cost, ...bindingOf(source.exposureCents, existing, actorId), updatedAt: new Date() } });
      await emitAuditEvent({ workspaceId, actorId, eventName: AUDIT_EVENTS.OWNER_PROCESS_EXECUTION_TASK_UPSERTED, entityType: "process_execution_task", entityId: existing.id, payload: { taskKey, financialActionId: actionId, exposureCents: source.exposureCents.toString(), resynced: true }, visibility: "internal" }, tx);
      return { taskId: existing.id, taskKey, created: false, resynced: true };
    }
    const id = randomUUID();
    const identity = { workspaceId, businessId: source.businessId, taskKey, executionRoute: "CREATE_MANAGER_TASK", approvalLevel: "MANAGER_APPROVAL_REQUIRED", requiredEvidence: evidence };
    await tx.processExecutionTask.create({ data: {
      ...bindingOf(source.exposureCents, identity, actorId),
      id, workspaceId, businessId: source.businessId, taskKey, sourceFamily: FINANCIAL_TASK_FAMILY, sourceFindingKey: actionId,
      executionRoute: "CREATE_MANAGER_TASK", actionOwner: "MANAGER", approvalLevel: "MANAGER_APPROVAL_REQUIRED", status: "PROPOSED",
      requiredEvidence: evidence, evidenceRefs: [], completionCriteria: `${a.title}: carried out within the approved amount, with the evidence above.`,
      reassessmentTrigger: "The action's exposure changes, or it is cancelled.", riskIfIgnored: "The approved financial action is not carried out.",
      ownerVisibleSummary: a.title, severity: "MEDIUM", priorityRank: 50, costEstimate: cost, updatedAt: new Date(),
    } });
    await emitAuditEvent({ workspaceId, actorId, eventName: AUDIT_EVENTS.OWNER_PROCESS_EXECUTION_TASK_UPSERTED, entityType: "process_execution_task", entityId: id, payload: { taskKey, financialActionId: actionId, exposureCents: source.exposureCents.toString(), created: true }, visibility: "internal" }, tx);
    return { taskId: id, taskKey, created: true, resynced: false };
  });
}

/**
 * Start/resume of a delegated package of financial work: the linked task must still be bound to its source, and the packages that carry it
 * (excluding cancelled ones) must still add up to exactly the authoritative exposure — a package amount can never be left standing after the
 * commitment moved. Reuses the financial-link check; adds only the aggregate comparison.
 */
export async function assertFinancialPackageAuthority(tx: Prisma.TransactionClient, workspaceId: string, taskKey: string): Promise<void> {
  const task = await tx.processExecutionTask.findFirst({ where: { workspaceId, taskKey }, select: { sourceFamily: true, sourceFindingKey: true, businessId: true, costEstimate: true, status: true } });
  if (!task || task.sourceFamily !== FINANCIAL_TASK_FAMILY) throw new FinancialLinkRefusedError("FINANCIAL_SOURCE_MISSING", "The financial work is not bound to its source action.");
  if (["REJECTED", "CANCELLED"].includes(task.status)) throw new FinancialLinkRefusedError("FINANCIAL_PLAN_CLOSED", `This financial plan is ${task.status.toLowerCase()}; its packages cannot be executed.`);
  await assertFinancialLinkCurrent(tx as never, { workspaceId, ...task }, { inTransaction: true });
  const pkgs = await tx.delegatedTask.findMany({ where: { workspaceId, processExecutionTaskKey: taskKey, status: { notIn: ["CANCELLED", "EXPIRED"] } }, select: { amountCents: true } });
  const total = pkgs.reduce((a: bigint, p: { amountCents: bigint | null }) => a + (p.amountCents ?? BigInt(0)), BigInt(0));
  if (total !== exposureCentsFromCostEstimate(task.costEstimate)) throw new FinancialLinkRefusedError("PACKAGE_TOTAL_CHANGED", "The work packages no longer add up to the action's committed exposure; the owner must re-plan.");
}

/**
 * Delegated closure of financially linked work: the accepted package proofs feed the CANONICAL completion of the finance/budget action
 * (its own transition, guards, audit and — for a budget action — its delegate-reported, not-yet-verified outcome record); the linked task is
 * completed by that same transaction (completeLinkedWork). Idempotent: an action already completed is returned as such. The action must be
 * assigned (or in progress / blocked): a never-assigned proposal has no execution authority to close.
 */
const RETRY_BACKOFF_MS = [50, 150];
const isTransientLockFailure = (e: unknown): boolean => {
  const o = e as { code?: string; meta?: { code?: string }; cause?: unknown; message?: string } | null;
  return o?.code === "40P01" || o?.code === "40001" || o?.code === "P2034" || o?.meta?.code === "40P01" || o?.meta?.code === "40001" || (typeof o?.message === "string" && /deadlock detected|could not serialize access/i.test(o.message)) || (o?.cause !== undefined && o.cause !== e && isTransientLockFailure(o.cause));
};
/** Closure is idempotent (a completed action returns alreadyCompleted), so a deadlock victim or serialization failure is retried — at most twice, with a short fixed backoff; anything else, and a third failure, surfaces unchanged. */
export async function completeFinancialActionFromDelegatedWork(input: { workspaceId: string; actorId: string; actionId: string; evidenceRefs: string[]; notes: string }): Promise<{ alreadyCompleted: boolean }> {
  for (let attempt = 0; ; attempt++) {
    try { return await completeFinancialActionFromDelegatedWorkOnce(input); }
    catch (e) { if (attempt >= RETRY_BACKOFF_MS.length || !isTransientLockFailure(e)) throw e; await new Promise((r) => setTimeout(r, RETRY_BACKOFF_MS[attempt])); }
  }
}
async function completeFinancialActionFromDelegatedWorkOnce(input: { workspaceId: string; actorId: string; actionId: string; evidenceRefs: string[]; notes: string }): Promise<{ alreadyCompleted: boolean }> {
  const { workspaceId, actorId, actionId } = input;
  const [fin, bud] = await Promise.all([
    db.ownerFinanceAction.findFirst({ where: { id: actionId, workspaceId }, select: { status: true } }),
    db.ownerBudgetAction.findFirst({ where: { id: actionId, workspaceId }, select: { status: true } }),
  ]);
  if (fin && bud) throw new FinancialLinkRefusedError("AMBIGUOUS_SOURCE", "This action id names both a finance and a budget action; the work cannot be bound to a single source.");
  const src = fin ?? bud;
  if (!src) throw new FinancialLinkRefusedError("FINANCIAL_SOURCE_MISSING", "The finance/budget action this work belongs to no longer exists in this workspace.");
  if (src.status === "completed") return { alreadyCompleted: true };
  if (src.status === "cancelled") throw new FinancialLinkRefusedError("FINANCIAL_SOURCE_CLOSED", "The finance/budget action this work belongs to is cancelled.");
  if (src.status === "proposed") throw new FinancialLinkRefusedError("ACTION_NOT_ASSIGNED", "Assign the finance/budget action before its delegated work is closed.");
  const completion = { status: "completed" as const, completionNotes: input.notes, completionEvidence: input.evidenceRefs };
  if (fin) {
    const { updateFinanceAction } = await import("@/services/owner-finance/action.service");
    if (src.status !== "in_progress") await updateFinanceAction(actionId, { status: "in_progress" }, actorId, workspaceId);
    await updateFinanceAction(actionId, completion, actorId, workspaceId);
  } else {
    const { updateBudgetAction } = await import("@/services/owner-budget/action-link.service");
    if (src.status !== "in_progress") await updateBudgetAction(actionId, { status: "in_progress" }, actorId, workspaceId, { deliveredByDelegatedWork: true });
    await updateBudgetAction(actionId, completion, actorId, workspaceId, { deliveredByDelegatedWork: true });
  }
  return { alreadyCompleted: false };
}

/**
 * Everyone who took part in executing the action through its delegated work packages: each package's current assignee and whoever
 * started, blocked or submitted it. Independent verification must exclude all of them (the canonical completer is only the finaliser).
 */
export async function financialPackageParticipants(
  client: { delegatedTask: { findMany(a: unknown): Promise<unknown> }; auditEvent: { findMany(a: unknown): Promise<unknown> } },
  workspaceId: string,
  actionId: string,
): Promise<Set<string>> {
  const out = new Set<string>();
  const pkgs = (await client.delegatedTask.findMany({ where: { workspaceId, processExecutionTaskKey: financialTaskKey(actionId) }, select: { id: true, assignedUserId: true } })) as Array<{ id: string; assignedUserId: string | null }>;
  for (const p of pkgs) if (p.assignedUserId) out.add(p.assignedUserId);
  if (pkgs.length === 0) return out;
  const evts = (await client.auditEvent.findMany({ where: { workspaceId, entityType: "delegated_task", entityId: { in: pkgs.map((p) => p.id) }, eventName: AUDIT_EVENTS.TASK_STATUS_CHANGED }, select: { actorId: true, payload: true } })) as Array<{ actorId: string | null; payload: unknown }>;
  for (const e of evts) {
    const to = (e.payload as { toStatus?: string } | null)?.toStatus;
    if (e.actorId && (to === "IN_PROGRESS" || to === "BLOCKED" || to === "PROOF_SUBMITTED" || to === "COMPLETED_PENDING_REVIEW")) out.add(e.actorId);
  }
  return out;
}

/**
 * In the transaction that completes a finance/budget action: its linked process task (the work-plan projection) is completed with the
 * action, never separately. Where the work was broken into packages, every package must be approved-complete with an accepted proof, so
 * neither a delegate's direct completion nor a generic task completion can skip the required package proofs. Idempotent: a task that is
 * already completed (or later) is left untouched; a cancelled one cannot be completed.
 */
export async function completeLinkedWork(tx: Prisma.TransactionClient, input: { workspaceId: string; actorId: string; actionId: string; evidenceRefs: string[] }): Promise<boolean> {
  const taskKey = financialTaskKey(input.actionId);
  const task = await tx.processExecutionTask.findFirst({ where: { workspaceId: input.workspaceId, taskKey }, select: { id: true, status: true, evidenceRefs: true, costEstimate: true, businessId: true, requiredEvidence: true } });
  if (!task) return false;
  const hasPackages = (await tx.delegatedTask.count({ where: { workspaceId: input.workspaceId, processExecutionTaskKey: taskKey } })) > 0; // cancelled ones count: a plan whose packages were all cancelled is not "no plan"
  if (task.status === "REJECTED") return true;
  if (["COMPLETED", "OUTCOME_RECORDED", "OUTCOME_DISPUTED", "OUTCOME_VERIFIED"].includes(task.status)) return true;
  // Re-validate, inside the completing transaction and under the source row lock, what finalization read before it: the commitment the work
  // was planned under must still equal the authoritative exposure, and the packages that carry it must still add up to it.
  const source = await lockFinancialSource(tx, input.workspaceId, input.actionId);
  if (!source) throw new FinancialLinkRefusedError("FINANCIAL_SOURCE_MISSING", "The finance/budget action this work belongs to no longer exists in this workspace.");
  if (source.exposureCents === null) throw new FinancialLinkRefusedError("EXPOSURE_UNKNOWN", "The action's financial exposure is not established, so its work cannot be completed.");
  let committed: bigint | null; try { committed = exposureCentsFromCostEstimate(task.costEstimate); } catch { committed = null; }
  if (committed === null) throw new FinancialLinkRefusedError("COMMITMENT_UNKNOWN", "This work's committed amount is not recorded.");
  if (committed !== source.exposureCents) throw new FinancialLinkRefusedError("EXPOSURE_CHANGED", "The action's exposure changed after this work was planned; the owner must re-plan it.");
  // Everything finalization read before this transaction is read again here under the shared lock protocol (membership, sites, task, work order,
  // packages, proofs): see assertDelegatedClosureCurrent. The proof ids it returns are the accepted proofs the completion rests on.
  if (hasPackages) {
    const { assertDelegatedClosureCurrent } = await import("@/services/execution/process-task-delegation.service");
    await assertDelegatedClosureCurrent(tx, { workspaceId: input.workspaceId, taskKey, actorId: input.actorId, businessId: task.businessId, requiredEvidence: task.requiredEvidence ?? [], exposureCents: source.exposureCents });
  } else {
    const member = (await tx.$queryRaw<Array<{ ok: boolean }>>`SELECT (is_active AND suspended_at IS NULL AND offboarded_at IS NULL) AS ok FROM workspace_memberships WHERE workspace_id = ${input.workspaceId}::uuid AND user_id = ${input.actorId}::uuid FOR SHARE`)[0];
    if (!member?.ok) throw new FinancialLinkRefusedError("FINALIZER_NOT_ACTIVE", "The person completing this work is no longer an active member of the workspace.");
  }
  const refs = Array.from(new Set([...(task.evidenceRefs ?? []), ...input.evidenceRefs]));
  const now = new Date();
  const won = await tx.processExecutionTask.updateMany({ where: { id: task.id, workspaceId: input.workspaceId, status: task.status }, data: { status: "COMPLETED", evidenceRefs: refs, completedByUserId: input.actorId, completedAt: now, updatedAt: now } });
  if (won.count !== 1) throw new FinancialLinkRefusedError("WORK_CHANGED", "The linked work changed while the action was being completed; reload and retry.");
  await emitAuditEvent({ workspaceId: input.workspaceId, actorId: input.actorId, eventName: AUDIT_EVENTS.OWNER_PROCESS_EXECUTION_TASK_COMPLETED, entityType: "process_execution_task", entityId: task.id, payload: { taskKey, financialActionId: input.actionId, completedWithAction: true, evidenceCount: refs.length }, visibility: "internal" }, tx);
  return true;
}

/**
 * In the cancelling transaction of a finance/budget action: its process task is rejected, its open work packages cancelled and its work
 * orders closed, so no cancelled or superseded package can still be executed. Returns whether anything was linked (for reassessment).
 */
export async function cancelLinkedWork(tx: Prisma.TransactionClient, input: { workspaceId: string; actorId: string; actionId: string; businessId: string }): Promise<boolean> {
  const taskKey = financialTaskKey(input.actionId);
  const task = await tx.processExecutionTask.findFirst({ where: { workspaceId: input.workspaceId, taskKey }, select: { id: true, status: true } });
  if (!task) return false;
  const finished = ["COMPLETED", "OUTCOME_RECORDED", "OUTCOME_DISPUTED", "OUTCOME_VERIFIED", "REJECTED"];
  if (!finished.includes(task.status)) {
    await tx.processExecutionTask.updateMany({ where: { id: task.id, workspaceId: input.workspaceId, status: task.status }, data: { status: "REJECTED", notes: "The finance/budget action was cancelled.", updatedAt: new Date() } });
  }
  const pkgs = await tx.delegatedTask.findMany({ where: { workspaceId: input.workspaceId, processExecutionTaskKey: taskKey, status: { notIn: ["APPROVED_COMPLETE", "CANCELLED", "EXPIRED"] } }, select: { id: true, workOrderId: true } });
  if (pkgs.length > 0) await tx.delegatedTask.updateMany({ where: { id: { in: pkgs.map((p: { id: string }) => p.id) }, workspaceId: input.workspaceId }, data: { status: "CANCELLED" } });
  const orders = [...new Set(pkgs.map((p: { workOrderId: string | null }) => p.workOrderId).filter((x: string | null): x is string => !!x))] as string[];
  if (orders.length > 0) await tx.workOrder.updateMany({ where: { id: { in: orders }, workspaceId: input.workspaceId }, data: { status: "cancelled" } });
  await emitAuditEvent({ workspaceId: input.workspaceId, actorId: input.actorId, eventName: AUDIT_EVENTS.OWNER_PROCESS_EXECUTION_TASK_UPSERTED, entityType: "process_execution_task", entityId: task.id, payload: { taskKey, financialActionId: input.actionId, cancelledBySource: true, packagesCancelled: pkgs.length }, visibility: "internal" }, tx);
  return true;
}

/** Adaptive re-evaluation after a financial action is cancelled, written in the SAME transaction as the cancellation (no cancelled action without its reassessment). */
export async function reassessAfterFinancialCancellation(tx: Prisma.TransactionClient, i: { workspaceId: string; actorId: string; businessId: string; actionId: string }): Promise<void> {
  // The reassessment store references the workspace's client account. A workspace without one cannot hold a reassessment row (a foreign-key
  // violation would abort the whole cancellation), so that case is made visible in the audit trail instead of failing the owner's cancel.
  if (!(await tx.clientAccount.findFirst({ where: { id: i.workspaceId }, select: { id: true } }))) {
    await emitAuditEvent({ workspaceId: i.workspaceId, actorId: i.actorId, eventName: AUDIT_EVENTS.OWNER_PROCESS_EXECUTION_TASK_UPSERTED, entityType: "process_execution_task", entityId: i.actionId, payload: { financialActionId: i.actionId, reassessment: "NOT_RECORDED_NO_CLIENT_ACCOUNT" }, visibility: "internal" }, tx);
    return;
  }
  const deps = { db: { ownerReassessmentEvent: tx.ownerReassessmentEvent, auditEvent: tx.auditEvent, $transaction: <T,>(fn: (t: never) => Promise<T>) => fn(tx as never) }, uuid: () => randomUUID(), now: () => new Date() };
  await createReassessmentEvent({ workspaceId: i.workspaceId, businessId: i.businessId, trigger: "execution_invalidation", triggerDescription: "A governed finance/budget action was cancelled; dependent plans, priorities and review cadence must be re-evaluated.", actionId: i.actionId, actorId: i.actorId, invalidatedAssumptions: ["The cancelled action's expected effect"] }, deps as never);
}
