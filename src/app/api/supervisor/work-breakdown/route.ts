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
import { planProcessWorkBreakdown, assertBusinessEligibility, assertActorMayPlanTask } from "@/services/execution/process-task-delegation.service";
import { reportingScopeUserIds } from "@/services/execution/task-assignment.service";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export const GET = withCanonicalEnforcement(
  async (ctx: CanonicalAuthContext) => {
    const ws = ctx.verifiedWorkspaceId;
    const me = await db.workspaceMembership.findFirst({ where: { workspaceId: ws, userId: ctx.verifiedActorId, isActive: true }, select: { role: true } });
    const actor = { id: ctx.verifiedActorId, role: me?.role ?? "" };
    // Same scoping as assignment: reporting line (people) and business/location eligibility (work). A caller sees only what they could act on.
    const [scope, tasks, members] = await Promise.all([
      reportingScopeUserIds(db, ws, actor),
      db.processExecutionTask.findMany({
        where: { workspaceId: ws, status: { in: ["PROPOSED", "IN_PROGRESS"] }, approvalLevel: { notIn: ["OWNER_APPROVAL_REQUIRED", "NEVER_AUTO"] }, executionRoute: { notIn: ["MONITOR_ONLY", "BLOCK_UNSAFE_ACTION"] } },
        orderBy: { priorityRank: "asc" }, take: 100,
        select: { taskKey: true, businessId: true, ownerVisibleSummary: true, status: true, severity: true, requiredEvidence: true, costEstimate: true },
      }),
      db.workspaceMembership.findMany({
        where: { workspaceId: ws, isActive: true, suspendedAt: null, offboardedAt: null },
        select: { userId: true, role: true, user: { select: { name: true } } },
      }),
    ]);
    type T = { taskKey: string; businessId: string | null; ownerVisibleSummary: string; status: string; severity: string; requiredEvidence: string[]; costEstimate: { toString(): string } | null };
    const visible: T[] = [];
    for (const t of tasks as T[]) {
      try { await assertBusinessEligibility(db as never, ws, t.businessId, ctx.verifiedActorId, null); visible.push(t); } catch { /* outside the caller's business/location scope */ }
    }
    return canonicalJson({
      tasks: visible.slice(0, 50).map(({ businessId: _b, ...t }) => ({ ...t, costEstimate: t.costEstimate ? t.costEstimate.toString() : null })),
      members: (members as Array<{ userId: string; role: string; user: { name: string | null } }>)
        .filter((m) => m.role !== "owner" && m.userId !== ctx.verifiedActorId && (scope === null || scope.has(m.userId)))
        .map((m) => ({ userId: m.userId, role: m.role, name: m.user?.name ?? "Team member" })),
    }, { status: 200 });
  },
  { requireCommercial: "governed_execution", requireCapabilities: [CAPABILITIES.TASK_ASSIGN], requireWorkspace: true }
);

export const POST = withCanonicalEnforcement(
  async (ctx: CanonicalAuthContext) => {
    const input = await parseRequestBody(ctx.request!, workBreakdownInputSchema);
    await assertActorMayPlanTask(ctx.verifiedWorkspaceId, ctx.verifiedActorId, input.taskKey, input.packages.map((p) => p.locationId));
    const r = await planProcessWorkBreakdown({
      workspaceId: ctx.verifiedWorkspaceId, actorId: ctx.verifiedActorId, taskKey: input.taskKey,
      packages: input.packages.map((p) => ({ ...p, locationId: p.locationId ?? null, taskType: p.taskType ?? null, amountCents: p.amountCents ?? null })),
    });
    return canonicalJson(r, { status: r.packages.every((p) => p.alreadyDelegated) ? 200 : 201 });
  },
  { requireCommercial: "governed_execution", requireCapabilities: [CAPABILITIES.TASK_ASSIGN], requireWorkspace: true }
);
