/**
 * Execution-time authority for a finance or budget action (reuse of the existing authority records; nothing new is stored).
 *
 * A check made before a transaction does not carry to its commit, so every material execution boundary (start, complete) of the
 * authoritative finance/budget action re-validates, INSIDE the transition's transaction with the source row locked, that:
 *  - the delegate is still the action's assignee, holds an OPEN delegation for it and is still an active member of the workspace
 *    (membership row share-locked until commit: a concurrent removal is ordered after this execution, never between check and commit);
 *  - the action's authoritative exposure is within the delegate's CURRENT delegated authority (authorityLimits) — unknown exposure is
 *    never converted to zero: a delegate with a money cap cannot be shown within it by an unknown exposure;
 *  - the latest approval request raised for the action (if any) is APPROVED and its approved amount still covers the CURRENT exposure
 *    (an exposure raised after approval, or established after an approval that carried an amount, needs a new approval).
 * Standing-instruction authority keeps its own transactional revalidation (owner-approval-resolution.service).
 *
 * Also: process tasks and finance/budget actions share a free-text id namespace. A process-task key equal to a finance/budget action id
 * is refused on the generic path, so the canonical financial controls above can never be bypassed through process-task delegation.
 */
import { Prisma } from "@/generated/prisma/client";
import { emitAuditEvent } from "@/infra/audit";
import { AUDIT_EVENTS } from "@/domain/constants/audit-events";
import { ConflictError, ForbiddenError } from "@/infra/errors";
import { assertWithinDelegatedAuthority } from "@/services/execution/task-assignment.service";
import { assertBusinessEligibility } from "@/services/execution/process-task-delegation.service";
import { permittedFinancialTaskType } from "@/services/owner-mode/financial-task-type-authority.service";
import { classifyFinancialCommitment } from "@/domain/owner-mode/financial-action-commitment";
import { isUuid, lockFinancialSource } from "@/services/owner-mode/financial-assignment-source.service";

export const FINANCIAL_EXECUTION_MATERIAL_STATUSES: ReadonlySet<string> = new Set(["in_progress", "completed"]);

export class FinancialExecutionRefusedError extends ConflictError {
  constructor(readonly reason: string, message: string) { super(message, { codes: [reason] }); }
}

export interface FinancialExecutionInput {
  workspaceId: string;
  actionId: string;
  actorId: string;
  toStatus: string;
  /** Set when a restricted delegate (OWNER_EXECUTE_ASSIGNED) is executing; owner-level callers leave it unset. */
  delegateActorId?: string;
}

/** The latest approval request raised for the action must be about THIS action, business and domain, be APPROVED, and still cover the CURRENT exposure. Null = nothing refuses. */
/**
 * Share-lock the latest approval row of an action for the rest of the transaction (same ordering as approvalRefusal reads it: created_at DESC, id DESC).
 * A decision, amendment, revocation or expiry UPDATEs that row and so waits. A NEWER row is an INSERT and cannot be blocked by a row lock; every
 * writer that inserts an approval request naming a financial action therefore first takes the action's own row lock (lockFinancialSource, the lock
 * every execution transaction already holds) — see approval-resolution.service.ts. Lock order everywhere: source row, then approval row.
 */
export async function lockLatestApproval(tx: Prisma.TransactionClient, workspaceId: string, actionId: string): Promise<void> {
  const raw = tx as unknown as { $queryRaw?: (q: unknown) => Promise<unknown> };
  if (typeof raw.$queryRaw !== "function") return;
  await raw.$queryRaw(Prisma.sql`SELECT id FROM owner_approval_requests WHERE workspace_id = ${workspaceId}::uuid AND action_id = ${actionId} ORDER BY created_at DESC, id DESC LIMIT 1 FOR SHARE`);
}

export async function approvalRefusal(
  client: { ownerApprovalRequest: { findFirst(a: unknown): Promise<unknown> } },
  i: { workspaceId: string; actionId: string; kind: "FINANCE" | "BUDGET"; businessId: string; exposureCents: bigint | null },
): Promise<{ code: string; message: string } | null> {
  const latest = (await client.ownerApprovalRequest.findFirst({ where: { workspaceId: i.workspaceId, actionId: i.actionId }, orderBy: [{ createdAt: "desc" }, { id: "desc" }], select: { status: true, amountCents: true, businessId: true, actionDomain: true } })) as { status: string; amountCents: bigint | null; businessId: string; actionDomain: string | null } | null;
  if (!latest) return null;
  const domain = latest.actionDomain?.toLowerCase() ?? null;
  const domainOk = domain === null || (i.kind === "FINANCE" ? domain === "finance" || domain === "cashflow" : domain === "budget");
  if (latest.businessId !== i.businessId || !domainOk) return { code: "APPROVAL_SCOPE_MISMATCH", message: "The approval on record was not given for this action's business and domain." };
  if (latest.status !== "APPROVED") return { code: "APPROVAL_NOT_GRANTED", message: `The latest approval request for this action is ${latest.status.toLowerCase()}; it cannot proceed until approved.` };
  if (latest.amountCents !== null) {
    if (i.exposureCents === null) return { code: "EXPOSURE_UNKNOWN", message: "The approval carried an amount but the action's exposure is not established; it needs a new approval." };
    if (i.exposureCents > latest.amountCents) return { code: "EXPOSURE_EXCEEDS_APPROVAL", message: "The action's exposure now exceeds the approved amount; it needs a new approval." };
  }
  return null;
}

export async function assertFinancialExecutionAuthorised(tx: Prisma.TransactionClient, i: FinancialExecutionInput): Promise<void> {
  if (!FINANCIAL_EXECUTION_MATERIAL_STATUSES.has(i.toStatus)) return;
  const source = await lockFinancialSource(tx, i.workspaceId, i.actionId);
  if (!source) throw new FinancialExecutionRefusedError("FINANCIAL_SOURCE_MISSING", "The authoritative finance/budget action no longer exists in this workspace.");
  if (source.status === "cancelled") throw new FinancialExecutionRefusedError("FINANCIAL_SOURCE_CANCELLED", "This action was cancelled; it cannot be executed.");

  if (i.delegateActorId) {
    const d = i.delegateActorId;
    // The action's own assignee is the execution authority (held by the transition's compare-and-set). Where a delegation record exists
    // for the action it must still be OPEN and name this delegate: a cancelled, completed or reassigned delegation ends the authority.
    const records = await tx.ownerActionAssignment.findMany({ where: { workspaceId: i.workspaceId, actionId: i.actionId }, select: { assignedTo: true, status: true } });
    if (records.length > 0 && !records.some((r) => (r.status === "ASSIGNED" || r.status === "STALLED") && r.assignedTo === d)) throw new ForbiddenError("This action is not currently delegated to you.");
    const rows = await tx.$queryRaw<Array<{ role: string; allowed: string[] | null; limits: unknown }>>(Prisma.sql`SELECT role, allowed_task_types AS allowed, authority_limits AS limits FROM workspace_memberships WHERE workspace_id = ${i.workspaceId}::uuid AND user_id = ${d}::uuid AND is_active = true AND suspended_at IS NULL AND offboarded_at IS NULL FOR SHARE`);
    const m = rows[0];
    if (!m) throw new FinancialExecutionRefusedError("DELEGATE_NOT_ACTIVE_MEMBER", "You are no longer an active member of this workspace.");
    // The delegate must still be eligible for THIS action's business under the combined business/site policy (the same canonical rule the assignment
    // path applies): an owner/admin, an explicit whole-business assignment, or an active site of the business. Re-read here, under the membership lock
    // above, so a withdrawn assignment cannot be raced past by a stale delegation.
    try { await assertBusinessEligibility(tx as never, i.workspaceId, source.businessId, d, null); }
    catch { throw new FinancialExecutionRefusedError("DELEGATE_NOT_ELIGIBLE_FOR_BUSINESS", "You are no longer assigned to this business, so you cannot carry out its financial actions."); }
    if (m.role !== "owner" && source.exposureCents === null && classifyFinancialCommitment(source.kind, source.classificationCode) !== "NON_COMMITTING") {
      // An unknown exposure on an action that is not authoritatively classified as non-committing is an unknown financial commitment: a
      // delegate's authority cannot be shown to cover it (unknown is never zero, and the absence of a spending limit is not a classification).
      throw new FinancialExecutionRefusedError("EXPOSURE_UNKNOWN", "This action's financial exposure has not been established and it is not classified as non-spending, so it cannot be shown to be within your delegated authority.");
    }
    // Financial authority is the INTERSECTION of every applicable control: the member's ACTUAL task-type restriction (never replaced by an empty list)
    // applies before, and independently of, the monetary limit. An unrecognised or unmapped action yields no task type and fails closed for a restricted delegate.
    const allowedTypes = m.allowed ?? [];
    const taskType = permittedFinancialTaskType(allowedTypes, source.kind, source.classificationCode);
    try { assertWithinDelegatedAuthority({ role: m.role, allowedTaskTypes: allowedTypes, authorityLimits: null }, taskType, null); }
    catch { throw new FinancialExecutionRefusedError("TASK_TYPE_NOT_PERMITTED", "This kind of financial action is outside your current delegated authority."); }
    try { assertWithinDelegatedAuthority({ role: m.role, allowedTaskTypes: allowedTypes, authorityLimits: m.limits }, taskType, source.exposureCents); }
    catch { throw new FinancialExecutionRefusedError("EXPOSURE_EXCEEDS_DELEGATED_AUTHORITY", "This action's exposure is outside your current delegated authority."); }
  }

  await lockLatestApproval(tx, i.workspaceId, i.actionId);
  const refusal = await approvalRefusal(tx as never, { workspaceId: i.workspaceId, actionId: i.actionId, kind: source.kind, businessId: source.businessId, exposureCents: source.exposureCents });
  if (refusal) throw new FinancialExecutionRefusedError(refusal.code, refusal.message);

  // An unknown exposure is not zero. It reaches here only for (a) an action authoritatively classified NON_COMMITTING, or (b) the owner's own decision;
  // both are recorded as such. Work that commits money must first establish its exposure — see expandFinancialActionIntoProcessTask, which requires it.
  await emitAuditEvent({ workspaceId: i.workspaceId, actorId: i.actorId, eventName: AUDIT_EVENTS.OWNER_FINANCIAL_EXECUTION_AUTHORISED, entityType: source.kind === "FINANCE" ? "OwnerFinanceAction" : "OwnerBudgetAction", entityId: i.actionId, payload: { toStatus: i.toStatus, delegate: i.delegateActorId ?? null, exposureBasis: source.exposureCents !== null ? "KNOWN" : classifyFinancialCommitment(source.kind, source.classificationCode) === "NON_COMMITTING" ? "UNKNOWN_CLASSIFIED_NON_COMMITTING" : "UNKNOWN_OWNER_DECISION", exposureCents: source.exposureCents === null ? null : source.exposureCents.toString() } }, tx);
}

/** Refuse a generic process-task path whose key names a governed finance/budget action (the id namespaces are shared). */
export async function assertTaskKeyNotFinancialSource(
  client: { ownerFinanceAction: { findFirst(a: unknown): Promise<unknown> }; ownerBudgetAction: { findFirst(a: unknown): Promise<unknown> } },
  workspaceId: string,
  taskKey: string,
): Promise<void> {
  if (!isUuid(taskKey)) return;
  const [f, b] = await Promise.all([
    client.ownerFinanceAction.findFirst({ where: { id: taskKey, workspaceId }, select: { id: true } }),
    client.ownerBudgetAction.findFirst({ where: { id: taskKey, workspaceId }, select: { id: true } }),
  ]);
  if (f || b) throw new FinancialExecutionRefusedError("FINANCIAL_ACTION_NOT_A_PROCESS_TASK", "This id is a governed finance/budget action; it is executed only through its canonical approval, assignment and execution path.");
}
