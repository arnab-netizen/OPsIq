/**
 * Finance/process correction -> delegated worker.
 * POST /api/owner/process-execution/delegate
 *   { action: "delegate", taskKey, assignedUserId, locationId?, taskType?, amountCents? }
 *   { action: "breakdown", taskKey, packages:[{key, assignedUserId, amountCents?, dependsOn?, ...}] }
 *   { action: "finalize", delegatedTaskId }
 * No gate logic here: authority, ownership, evidence and closure rules live in process-task-delegation.service.
 */
import { z } from "zod";
import { withCanonicalEnforcement, type CanonicalAuthContext } from "@/lib/canonical-route-enforcement";
import { canonicalJson } from "@/lib/canonical-json-response";
import { CAPABILITIES } from "@/domain/constants/capabilities";
import { parseRequestBody } from "@/lib/validation";
import { delegateProcessTask, planProcessWorkBreakdown, finalizeDelegatedProcessTask } from "@/services/execution/process-task-delegation.service";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const bodySchema = z.discriminatedUnion("action", [
  z.object({
    action: z.literal("delegate"),
    taskKey: z.string().trim().min(1).max(300),
    assignedUserId: z.string().uuid(),
    locationId: z.string().uuid().optional(),
    taskType: z.string().trim().min(1).max(80).optional(),
    amountCents: z.number().int().min(0).max(1_000_000_000_00).optional(),
  }),
  z.object({
    action: z.literal("breakdown"),
    taskKey: z.string().trim().min(1).max(300),
    packages: z.array(z.object({
      key: z.string().trim().min(1).max(40),
      title: z.string().trim().min(1).max(200).optional(),
      assignedUserId: z.string().uuid(),
      locationId: z.string().uuid().optional(),
      taskType: z.string().trim().min(1).max(80).optional(),
      amountCents: z.number().int().min(0).max(1_000_000_000_00).optional(),
      dependsOn: z.array(z.string().trim().min(1).max(40)).max(19).optional(),
      requiredFields: z.array(z.string().trim().min(1).max(60)).max(10).optional(),
      evidenceFor: z.array(z.string().trim().min(1).max(200)).max(20).optional(),
    })).min(2).max(20),
  }),
  z.object({ action: z.literal("finalize"), delegatedTaskId: z.string().uuid() }),
]);

export const POST = withCanonicalEnforcement(
  async (ctx: CanonicalAuthContext) => {
    const input = await parseRequestBody(ctx.request!, bodySchema);
    if (input.action === "delegate") {
      const r = await delegateProcessTask({ workspaceId: ctx.verifiedWorkspaceId, actorId: ctx.verifiedActorId, taskKey: input.taskKey, assignedUserId: input.assignedUserId, locationId: input.locationId ?? null, taskType: input.taskType ?? null, amountCents: input.amountCents ?? null });
      return canonicalJson(r, { status: r.alreadyDelegated ? 200 : 201 });
    }
    if (input.action === "breakdown") {
      const r = await planProcessWorkBreakdown({ workspaceId: ctx.verifiedWorkspaceId, actorId: ctx.verifiedActorId, taskKey: input.taskKey, packages: input.packages.map((p) => ({ ...p, locationId: p.locationId ?? null, taskType: p.taskType ?? null, amountCents: p.amountCents ?? null })) });
      return canonicalJson(r, { status: r.packages.every((p) => p.alreadyDelegated) ? 200 : 201 });
    }
    const r = await finalizeDelegatedProcessTask({ workspaceId: ctx.verifiedWorkspaceId, delegatedTaskId: input.delegatedTaskId, actorId: ctx.verifiedActorId, actorRole: "manager" });
    return canonicalJson(r, { status: r.ok ? 200 : 409 });
  },
  { requireCommercial: "governed_execution", requireCapabilities: [CAPABILITIES.OWNER_MANAGE], requireWorkspace: true }
);
