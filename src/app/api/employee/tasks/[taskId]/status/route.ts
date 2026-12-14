/**
 * PATCH /api/employee/tasks/[taskId]/status — the assigned worker moves their own task through the
 * employee-drivable steps (acknowledge, start, blocked, mark done for review). Needs no OWNER_MANAGE: the task must
 * be assigned to the caller and the FSM (not this route) decides which transitions an assignee may make.
 */
import { z } from "zod/v4";
import { withCanonicalEnforcement, type CanonicalAuthContext } from "@/lib/canonical-route-enforcement";
import { canonicalJson } from "@/lib/canonical-json-response";
import { CAPABILITIES } from "@/domain/constants/capabilities";
import { ForbiddenError } from "@/infra/errors";
import { parseRequestBody, parseOrThrow, uuidSchema } from "@/lib/validation";
import { DelegatedTaskStatus } from "@/domain/execution/delegated-task";
import {
  transitionAssignedTaskStatus,
  TaskWorkflowNotFoundError,
  TaskTransitionNotAllowedError,
  TaskTransitionConflictError,
} from "@/services/execution/task-workflow.service";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const statusSchema = z.object({ to: z.nativeEnum(DelegatedTaskStatus) });

export const PATCH = withCanonicalEnforcement(
  async (ctx: CanonicalAuthContext, params: Record<string, string>) => {
    if (!ctx.verifiedCapabilities.has(CAPABILITIES.APPROVAL_REQUEST) && !ctx.verifiedCapabilities.has(CAPABILITIES.EVIDENCE_SUBMIT)) {
      throw new ForbiddenError("Missing required capability: approval:request or evidence:submit");
    }
    parseOrThrow(uuidSchema, params.taskId);
    const input = await parseRequestBody(ctx.request!, statusSchema);
    try {
      const status = await transitionAssignedTaskStatus({
        taskId: params.taskId,
        workspaceId: ctx.verifiedWorkspaceId,
        actorId: ctx.verifiedActorId,
        to: input.to,
      });
      return canonicalJson({ status }, { status: 200 });
    } catch (err) {
      if (err instanceof TaskWorkflowNotFoundError) throw new ForbiddenError("This task is not assigned to you.");
      if (err instanceof TaskTransitionNotAllowedError) {
        return canonicalJson({ error: "Transition not allowed for current task status." }, { status: 422 });
      }
      if (err instanceof TaskTransitionConflictError) {
        return canonicalJson({ error: "Concurrent update; retry." }, { status: 409 });
      }
      throw err;
    }
  },
  { requireWorkspace: true }
);
