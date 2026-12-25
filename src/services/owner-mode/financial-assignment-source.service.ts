/**
 * Source validation for an owner action assignment whose actionId names an authoritative finance or budget action.
 *
 * The finance action (owner_finance_actions) and the budget action (owner_budget_actions) stay the single source of truth; an
 * OwnerActionAssignment is only the delegation record that points at them. Before this check an assignment accepted any actionId and
 * any domain, so one could be created against a finance/budget action of another business, under the wrong domain, against a closed
 * action, a second time next to an already-open assignment, or to a user who is not an active member.
 *
 * Scope: only an actionId that is a UUID AND resolves to a finance/budget record of THIS workspace. Any other actionId (a process-task
 * key, a role label) is untouched, so every established assignment path keeps working. The source row is locked FOR UPDATE inside the
 * caller's transaction, so concurrent assignments of the same action serialize and the open-assignment rule cannot be raced.
 */
import { Prisma } from "@/generated/prisma/client";
import { ValidationError } from "@/infra/errors";
import { assertWithinDelegatedAuthority } from "@/services/execution/task-assignment.service";
import { assertBusinessEligibility } from "@/services/execution/process-task-delegation.service";
import { permittedFinancialTaskType } from "@/services/owner-mode/financial-task-type-authority.service";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const isUuid = (v: string): boolean => UUID_RE.test(v);
const FINANCE_DOMAINS = new Set(["finance", "cashflow"]);
const BUDGET_DOMAINS = new Set(["budget"]);
const CLOSED = new Set(["completed", "cancelled"]);

export type FinancialSourceKind = "FINANCE" | "BUDGET";
export interface FinancialSource { kind: FinancialSourceKind; businessId: string; status: string; exposureCents: bigint | null; /** budget decisionType / finance recommendationCode: the action's own classification. */ classificationCode: string | null }

interface FinRow { business_id: string; status: string; exposure_cents: bigint | null; code: string | null }
interface BudRow { business_id: string; status: string; exposure_cents: bigint | null; code: string | null }

/** The authoritative finance/budget action under this id in this workspace, row-locked; null when the id names neither. */
export async function lockFinancialSource(tx: Prisma.TransactionClient, workspaceId: string, actionId: string): Promise<FinancialSource | null> {
  if (!UUID_RE.test(actionId)) return null;
  const fin = await tx.$queryRaw<FinRow[]>`SELECT business_id, status, exposure_cents, recommendation_code AS code FROM owner_finance_actions WHERE id = ${actionId}::uuid AND workspace_id = ${workspaceId}::uuid FOR UPDATE`;
  const bud = await tx.$queryRaw<BudRow[]>`SELECT business_id, status, exposure_cents, decision_type AS code FROM owner_budget_actions WHERE id = ${actionId}::uuid AND workspace_id = ${workspaceId}::uuid FOR UPDATE`;
  // The two tables share one id namespace by convention only (random UUIDs). An id present in BOTH is an ambiguous identity: refuse it
  // rather than silently choose the finance row (the financial work, approval and exposure are bound to exactly one source).
  if (fin[0] && bud[0]) throw new ValidationError("This action id is ambiguous (it names both a finance and a budget action); it cannot be used for governed financial work.");
  if (fin[0]) return { kind: "FINANCE", businessId: fin[0].business_id, status: fin[0].status, exposureCents: fin[0].exposure_cents, classificationCode: fin[0].code };
  if (bud[0]) return { kind: "BUDGET", businessId: bud[0].business_id, status: bud[0].status, exposureCents: bud[0].exposure_cents, classificationCode: bud[0].code };
  return null;
}

/**
 * For a writer that is not itself a financial execution but can change what an execution is allowed to rely on (an approval request that
 * names the action): take the action's own row lock first, the lock every execution transaction holds, so the two serialise in a fixed
 * order (source row, then approval rows). Not a financial action, or an ambiguous identity, is not an error here. Test doubles with no raw client are skipped.
 */
export async function lockFinancialSourceIfAny(tx: Prisma.TransactionClient, workspaceId: string, actionId: string | null | undefined): Promise<FinancialSource | null> {
  if (!actionId || !UUID_RE.test(actionId) || typeof (tx as unknown as { $queryRaw?: unknown }).$queryRaw !== "function") return null;
  try { return await lockFinancialSource(tx, workspaceId, actionId); } catch (e) { if (!(e instanceof ValidationError)) throw e; return null; }
}

export async function assertFinancialAssignmentSource(
  tx: Prisma.TransactionClient,
  i: { workspaceId: string; businessId: string; actionId: string; actionDomain: string; assignedTo: string; idempotencyKey: string },
): Promise<FinancialSource | null> {
  const source = await lockFinancialSource(tx, i.workspaceId, i.actionId);
  if (!source) {
    // A finance/budget action id of ANOTHER workspace must never be referenced from this one (cross-tenant reference).
    if (UUID_RE.test(i.actionId)) {
      const foreign = await tx.$queryRaw<{ n: number }[]>`SELECT (SELECT count(*) FROM owner_finance_actions WHERE id = ${i.actionId}::uuid)::int + (SELECT count(*) FROM owner_budget_actions WHERE id = ${i.actionId}::uuid)::int AS n`;
      if ((foreign[0]?.n ?? 0) > 0) throw new ValidationError("Action not found in this workspace.");
    }
    return null;
  }
  if (source.businessId !== i.businessId) throw new ValidationError("This finance/budget action belongs to a different business.");
  const domain = i.actionDomain.toLowerCase();
  const allowed = source.kind === "FINANCE" ? FINANCE_DOMAINS : BUDGET_DOMAINS;
  if (!allowed.has(domain)) throw new ValidationError(`A ${source.kind.toLowerCase()} action can only be assigned under the ${[...allowed].join(" or ")} domain.`);
  if (CLOSED.has(source.status)) throw new ValidationError(`This ${source.kind.toLowerCase()} action is ${source.status}; it can no longer be assigned.`);
  // Exposure is deliberately NOT required here: assignment is delegation of the work, not authority to spend. The authoritative exposure
  // is established and revalidated at approval and execution time (approval-routing / action-exposure), where a missing exposure refuses.
  await assertFinancialAssignee(tx, i.workspaceId, i.assignedTo, source);
  const open = await tx.ownerActionAssignment.findFirst({ where: { workspaceId: i.workspaceId, actionId: i.actionId, status: { in: ["ASSIGNED", "STALLED"] }, idempotencyKey: { not: i.idempotencyKey } }, select: { id: true } });
  if (open) throw new ValidationError("This action already has an open assignment; reassign it instead of creating a second execution authority.");
  return source;
}

/**
 * A finance/budget action is executed by a real user, so the assignee must be, RIGHT NOW (membership row share-locked until commit, so a concurrent
 * suspension or offboarding is ordered after this assignment, never between check and commit):
 *  - a current, active, not-suspended, not-offboarded member of this workspace (a role label cannot execute it);
 *  - eligible for the action's business under the combined business/site policy (the canonical rule execution applies: an owner/admin, an explicit
 *    whole-business assignment, or an active site of the business — a financial action has no site of its own);
 *  - not excluded by a task-type restriction: a restricted delegate must hold a task type derived from the action's recorded classification, and an
 *    unrecognised classification fails closed (see financialActionTaskTypes).
 * Assignment is delegation of the work, not authority to spend: monetary limits, approval and exposure are checked at approval and execution time.
 */
export async function assertFinancialAssignee(tx: Prisma.TransactionClient, workspaceId: string, assignedTo: string, source: Pick<FinancialSource, "kind" | "businessId" | "classificationCode">): Promise<void> {
  if (!UUID_RE.test(assignedTo)) throw new ValidationError("A finance or budget action must be assigned to a workspace member, not a role label.");
  const rows = typeof (tx as unknown as { $queryRaw?: unknown }).$queryRaw === "function"
    ? await tx.$queryRaw<Array<{ role: string; allowed: string[] | null }>>(Prisma.sql`SELECT role, allowed_task_types AS allowed FROM workspace_memberships WHERE workspace_id = ${workspaceId}::uuid AND user_id = ${assignedTo}::uuid AND is_active = true AND suspended_at IS NULL AND offboarded_at IS NULL FOR SHARE`)
    : [await tx.workspaceMembership.findFirst({ where: { workspaceId, userId: assignedTo, isActive: true, suspendedAt: null, offboardedAt: null }, select: { role: true, allowedTaskTypes: true } }).then((r: { role: string; allowedTaskTypes: string[] } | null) => r && { role: r.role, allowed: r.allowedTaskTypes })].filter(Boolean) as Array<{ role: string; allowed: string[] | null }>;
  const member = rows[0];
  if (!member) throw new ValidationError("The assignee is not an active member of this workspace.");
  try { await assertBusinessEligibility(tx as never, workspaceId, source.businessId, assignedTo, null); }
  catch { throw new ValidationError("The assignee is not eligible for this action's business."); }
  const taskType = permittedFinancialTaskType(member.allowed, source.kind, source.classificationCode);
  try { assertWithinDelegatedAuthority({ role: member.role, allowedTaskTypes: member.allowed ?? [], authorityLimits: null }, taskType, null); }
  catch { throw new ValidationError("This kind of financial action is outside the assignee's delegated task types."); }
}

/**
 * Keep the authoritative action's own assignee equal to its delegation record. Execution authority is read from the action
 * (assertDelegateMayExecute), so without this a reassigned delegation would leave the previous assignee able to execute and the
 * new one unable to. The source row is already locked by lockFinancialSource, so the status compare-and-set cannot lose.
 */
export async function syncFinancialSourceAssignee(tx: Prisma.TransactionClient, workspaceId: string, actionId: string, source: FinancialSource, assignedTo: string): Promise<void> {
  const where = { id: actionId, workspaceId, status: source.status };
  const res = source.kind === "FINANCE"
    ? await tx.ownerFinanceAction.updateMany({ where, data: { assignedTo } })
    : await tx.ownerBudgetAction.updateMany({ where, data: { assignedTo } });
  if (res.count !== 1) throw new ValidationError("The action changed while it was being assigned; reload and retry.");
}
