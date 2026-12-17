import { z } from "zod/v4";
import { randomUUID } from "crypto";
import { withCanonicalEnforcement } from "@/lib/canonical-route-enforcement";
import { canonicalJson } from "@/lib/canonical-json-response";
import { CAPABILITIES } from "@/domain/constants/capabilities";
import { ForbiddenError } from "@/infra/errors";
import { parseRequestBody } from "@/lib/validation";
import { db } from "@/lib/db";
import { BlockerType } from "@/domain/execution/escalation";
import { raiseEscalationHandler } from "@/services/routes/guided-execution-handlers";

/**
 * POST /api/employee/escalations — a worker raises a blocker on a task assigned to THEM. Narrow by design: it needs no
 * ACTION_UPDATE (which is not a worker capability); the task must be the caller's own, the blocker is an enumerated
 * category, and routing, persistence and audit stay in the existing raiseEscalationHandler / raiseBlocker.
 */
const bodySchema = z.object({ taskId: z.string().uuid(), blocker: z.nativeEnum(BlockerType), escalationId: z.string().uuid().optional() });

export const POST = withCanonicalEnforcement(async (ctx) => {
  if (!ctx.verifiedCapabilities.has(CAPABILITIES.APPROVAL_REQUEST) && !ctx.verifiedCapabilities.has(CAPABILITIES.EVIDENCE_SUBMIT)) {
    throw new ForbiddenError("Missing required capability: approval:request or evidence:submit");
  }
  const input = await parseRequestBody(ctx.request!, bodySchema);
  const task = await db.delegatedTask.findFirst({ where: { id: input.taskId, workspaceId: ctx.verifiedWorkspaceId, assignedUserId: ctx.verifiedActorId }, select: { id: true } });
  if (!task) throw new ForbiddenError("This task is not assigned to you.");
  const result = await raiseEscalationHandler({
    workspaceId: ctx.verifiedWorkspaceId,
    actorId: ctx.verifiedActorId,
    command: { escalationId: input.escalationId ?? randomUUID(), workspaceId: ctx.verifiedWorkspaceId, taskId: task.id, blocker: input.blocker, createdByUserId: ctx.verifiedActorId },
  });
  return canonicalJson(result, { status: 200 });
}, { requireWorkspace: true });
