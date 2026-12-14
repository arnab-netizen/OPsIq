/**
 * Supervisor work breakdown (TASK_ASSIGN, granted via an owner `gep:task_assign_*` permission — never OWNER_MANAGE).
 * GET  -> approved process work still open for delegation + active workspace members who can be assigned.
 * POST -> split one task into packages with assignees, amounts, dependencies and evidence requirements.
 * Reuses planProcessWorkBreakdown unchanged: type/amount/location/reporting-scope limits of the CALLER are enforced there; an
 * owner-controlled (approval-first / never-auto) task is refused by the claim. Finalising/completing stays with the owner.
 */
import { withCanonicalEnforcement, type CanonicalAuthContext } from "@/lib/canonical-route-enforcement";
import { canonicalJson } from "@/lib/canonical-json-response";
import { CAPABILITIES } from "@/domain/constants/capabilities";
import { parseRequestBody } from "@/lib/validation";
import { db } from "@/lib/db";
import { workBreakdownInputSchema } from "@/domain/execution/work-breakdown-input";
import { planProcessWorkBreakdown } from "@/services/execution/process-task-delegation.service";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export const GET = withCanonicalEnforcement(
  async (ctx: CanonicalAuthContext) => {
    const [tasks, members] = await Promise.all([
      db.processExecutionTask.findMany({
        where: { workspaceId: ctx.verifiedWorkspaceId, status: { in: ["PROPOSED", "IN_PROGRESS"] }, approvalLevel: { notIn: ["OWNER_APPROVAL_REQUIRED", "NEVER_AUTO"] }, executionRoute: { notIn: ["MONITOR_ONLY", "BLOCK_UNSAFE_ACTION"] } },
        orderBy: { priorityRank: "asc" }, take: 50,
        select: { taskKey: true, ownerVisibleSummary: true, status: true, severity: true, requiredEvidence: true, costEstimate: true },
      }),
      db.workspaceMembership.findMany({
        where: { workspaceId: ctx.verifiedWorkspaceId, isActive: true, suspendedAt: null, offboardedAt: null },
        select: { userId: true, role: true, user: { select: { name: true } } },
      }),
    ]);
    return canonicalJson({
      tasks: tasks.map((t: { taskKey: string; ownerVisibleSummary: string; status: string; severity: string; requiredEvidence: string[]; costEstimate: { toString(): string } | null }) => ({ ...t, costEstimate: t.costEstimate ? t.costEstimate.toString() : null })),
      members: members.filter((m: { role: string }) => m.role !== "owner").map((m: { userId: string; role: string; user: { name: string | null } }) => ({ userId: m.userId, role: m.role, name: m.user?.name ?? "Team member" })),
    }, { status: 200 });
  },
  { requireCommercial: "governed_execution", requireCapabilities: [CAPABILITIES.TASK_ASSIGN], requireWorkspace: true }
);

export const POST = withCanonicalEnforcement(
  async (ctx: CanonicalAuthContext) => {
    const input = await parseRequestBody(ctx.request!, workBreakdownInputSchema);
    const r = await planProcessWorkBreakdown({
      workspaceId: ctx.verifiedWorkspaceId, actorId: ctx.verifiedActorId, taskKey: input.taskKey,
      packages: input.packages.map((p) => ({ ...p, locationId: p.locationId ?? null, taskType: p.taskType ?? null, amountCents: p.amountCents ?? null })),
    });
    return canonicalJson(r, { status: r.packages.every((p) => p.alreadyDelegated) ? 200 : 201 });
  },
  { requireCommercial: "governed_execution", requireCapabilities: [CAPABILITIES.TASK_ASSIGN], requireWorkspace: true }
);
