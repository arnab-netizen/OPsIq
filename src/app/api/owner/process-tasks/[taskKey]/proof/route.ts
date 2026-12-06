/**
 * POST /api/owner/process-tasks/[taskKey]/proof — owner links an existing proof to a process-execution task, giving the
 * learning gate a governed proof source. Workspace-scoped, OWNER_MANAGE, idempotent.
 */
import { withCanonicalEnforcement, type CanonicalAuthContext } from "@/lib/canonical-route-enforcement";
import { parseOrThrow } from "@/lib/validation";
import { CAPABILITIES } from "@/domain/constants/capabilities";
import { linkProofToProcessTask } from "@/services/owner-mode/process-learning-facts.service";
import { z } from "zod/v4";

const schema = z.object({ proofId: z.string().uuid() }).strict();

export const POST = withCanonicalEnforcement(
  async (ctx: CanonicalAuthContext, params: Record<string, string>) => {
    const body = parseOrThrow(schema, ctx.request ? await ctx.request.json() : {});
    return linkProofToProcessTask(ctx.verifiedWorkspaceId, ctx.verifiedActorId, body.proofId, decodeURIComponent(params.taskKey));
  },
  { requireWorkspace: true, requireCapabilities: [CAPABILITIES.OWNER_MANAGE] }
);
