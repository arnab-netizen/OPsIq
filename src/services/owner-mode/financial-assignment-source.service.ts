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
import type { Prisma } from "@/generated/prisma/client";
import { ValidationError } from "@/infra/errors";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const isUuid = (v: string): boolean => UUID_RE.test(v);
const FINANCE_DOMAINS = new Set(["finance", "cashflow"]);
const BUDGET_DOMAINS = new Set(["budget"]);
const CLOSED = new Set(["completed", "cancelled"]);

export type FinancialSourceKind = "FINANCE" | "BUDGET";
export interface FinancialSource { kind: FinancialSourceKind; businessId: string; status: string; exposureCents: bigint | null }

interface Row { business_id: string; status: string; exposure_cents: bigint | null }

/** The authoritative finance/budget action under this id in this workspace, row-locked; null when the id names neither. */
export async function lockFinancialSource(tx: Prisma.TransactionClient, workspaceId: string, actionId: string): Promise<FinancialSource | null> {
  if (!UUID_RE.test(actionId)) return null;
  const fin = await tx.$queryRaw<Row[]>`SELECT business_id, status, exposure_cents FROM owner_finance_actions WHERE id = ${actionId}::uuid AND workspace_id = ${workspaceId}::uuid FOR UPDATE`;
  if (fin[0]) return { kind: "FINANCE", businessId: fin[0].business_id, status: fin[0].status, exposureCents: fin[0].exposure_cents };
  const bud = await tx.$queryRaw<Row[]>`SELECT business_id, status, exposure_cents FROM owner_budget_actions WHERE id = ${actionId}::uuid AND workspace_id = ${workspaceId}::uuid FOR UPDATE`;
  if (bud[0]) return { kind: "BUDGET", businessId: bud[0].business_id, status: bud[0].status, exposureCents: bud[0].exposure_cents };
  return null;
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
  if (UUID_RE.test(i.assignedTo)) {
    const member = await tx.workspaceMembership.findFirst({ where: { workspaceId: i.workspaceId, userId: i.assignedTo, isActive: true }, select: { id: true } });
    if (!member) throw new ValidationError("The assignee is not an active member of this workspace.");
  }
  const open = await tx.ownerActionAssignment.findFirst({ where: { workspaceId: i.workspaceId, actionId: i.actionId, status: { in: ["ASSIGNED", "STALLED"] }, idempotencyKey: { not: i.idempotencyKey } }, select: { id: true } });
  if (open) throw new ValidationError("This action already has an open assignment; reassign it instead of creating a second execution authority.");
  return source;
}
