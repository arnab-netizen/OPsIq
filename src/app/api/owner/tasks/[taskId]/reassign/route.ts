/**
 * POST /api/owner/tasks/[taskId]/reassign — hand not-yet-started work to another authorised member (OWNER_MANAGE).
 * Authority, status and concurrency rules live in reassignDelegatedTask; nothing is decided here.
 */
import { z } from "zod";
import { withCanonicalEnforcement, type CanonicalAuthContext } from "@/lib/canonical-route-enforcement";
import { canonicalJson } from "@/lib/canonical-json-response";
import { CAPABILITIES } from "@/domain/constants/capabilities";
import { parseRequestBody, parseOrThrow, uuidSchema } from "@/lib/validation";
import { reassignDelegatedTask } from "@/services/execution/task-assignment.service";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const schema = z.object({ newAssigneeId: z.string().uuid(), reason: z.string().trim().min(1).max(500) });

export const POST = withCanonicalEnforcement(
  async (ctx: CanonicalAuthContext, params: Record<string, string>) => {
    parseOrThrow(uuidSchema, params.taskId);
    const input = await parseRequestBody(ctx.request!, schema);
    const r = await reassignDelegatedTask({ workspaceId: ctx.verifiedWorkspaceId, actorId: ctx.verifiedActorId, taskId: params.taskId, newAssigneeId: input.newAssigneeId, reason: input.reason });
    return canonicalJson(r, { status: 200 });
  },
  { requireCommercial: "governed_execution", requireCapabilities: [CAPABILITIES.OWNER_MANAGE], requireWorkspace: true }
);
