import { withCanonicalEnforcement } from "@/lib/canonical-route-enforcement";
import { canonicalJson } from "@/lib/canonical-json-response";
import { CAPABILITIES } from "@/domain/constants/capabilities";
import { ForbiddenError } from "@/infra/errors";
import { db } from "@/lib/db";

/**
 * GET /api/employee/assigned-actions — the caller's OWN owner-made action assignments (the actions they may raise approval
 * requests for). Self-scoped (workspace + assignee = verified actor); read-only; no other member's assignments are ever returned.
 */
export const GET = withCanonicalEnforcement(async (ctx) => {
  if (!ctx.verifiedCapabilities.has(CAPABILITIES.APPROVAL_REQUEST) && !ctx.verifiedCapabilities.has(CAPABILITIES.EVIDENCE_SUBMIT)) {
    throw new ForbiddenError("Missing required capability: approval:request or evidence:submit");
  }
  const rows = await db.ownerActionAssignment.findMany({
    where: { workspaceId: ctx.verifiedWorkspaceId, assignedTo: ctx.verifiedActorId, status: { in: ["ASSIGNED", "IN_PROGRESS", "BLOCKED"] } },
    orderBy: { createdAt: "desc" },
    take: 100,
    select: { id: true, businessId: true, actionId: true, actionDomain: true, status: true, priority: true, dueAt: true },
  });
  return canonicalJson({ actions: rows.map((r: { id: string; businessId: string; actionId: string; actionDomain: string; status: string; priority: string; dueAt: Date | null }) => ({ ...r, dueAt: r.dueAt ? r.dueAt.toISOString() : null })) }, { status: 200 });
}, { requireWorkspace: true });
