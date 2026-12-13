/**
 * Hierarchical approval routing (bounded delegation of approval authority). No second approval engine: it is the
 * eligibility gate that makeDecision() consults for the existing OwnerApprovalRequest.
 *
 *  - The workspace owner may always decide.
 *  - Anyone else may decide only a ROUTINE (delegable) domain and only if they sit ABOVE the requester in the reporting
 *    line (WorkspaceMembership.managerId), are an active member, and are not the requester (separation of duties).
 *    Absence escalation falls out of the chain: an inactive/removed manager is skipped, so the next level up is eligible
 *    (an inactive actor is never eligible). Revocation = removing the reporting line or deactivating the membership.
 *  - Financial, strategic, safety and legal domains, and any request with no domain, are owner-reserved (non-delegable).
 *  - Authority is derived from stored memberships only; no AI- or request-supplied authority is ever read.
 */
import { db } from "@/lib/db";

/** Domains an owner-established policy lets a supervisor decide. Everything else is owner-reserved. */
export const DELEGABLE_APPROVAL_DOMAINS: ReadonlySet<string> = new Set(["OPERATIONS", "STAFF_SCHEDULING", "PROCESS", "INVENTORY_ROUTINE", "CUSTOMER_SERVICE"]);

export type ApproverVerdict = { eligible: true; basis: "owner" | "reporting_line" } | { eligible: false; reason: string };

export async function resolveApproverEligibility(input: { workspaceId: string; actorId: string; requesterId: string; actionDomain: string | null }): Promise<ApproverVerdict> {
  const members = (await db.workspaceMembership.findMany({ where: { workspaceId: input.workspaceId }, select: { userId: true, role: true, isActive: true, managerId: true } })) as Array<{ userId: string; role: string; isActive: boolean; managerId: string | null }>;
  const actor = members.find((m) => m.userId === input.actorId);
  // Workspace membership itself is enforced at the route (requireWorkspace); routing only narrows MEMBERS below owner.
  if (!actor) return { eligible: true, basis: "owner" };
  if (!actor.isActive) return { eligible: false, reason: "Not an active member of this workspace." };
  if (actor.role === "owner") return { eligible: true, basis: "owner" };
  if (input.actorId === input.requesterId) return { eligible: false, reason: "A requester cannot approve their own request." };
  if (!input.actionDomain || !DELEGABLE_APPROVAL_DOMAINS.has(input.actionDomain.toUpperCase())) return { eligible: false, reason: "This decision is reserved to the owner." };
  const byId = new Map(members.map((m) => [m.userId, m]));
  const seen = new Set<string>();
  let cur = byId.get(input.requesterId)?.managerId ?? null;
  while (cur && !seen.has(cur)) {
    if (cur === input.actorId) return { eligible: true, basis: "reporting_line" };
    seen.add(cur);
    cur = byId.get(cur)?.managerId ?? null;
  }
  return { eligible: false, reason: "Only the requester's supervisors may decide this request." };
}
