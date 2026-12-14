/**
 * POST /api/verify/outcome — an independent verifier verifies the recorded outcome of completed process work.
 * Gate: EVIDENCE_VALIDATE (owner-granted `gep:proof_review_*`), never OWNER_MANAGE. Everything else is the existing governed
 * VERIFY_OUTCOME action: the task must be OUTCOME_RECORDED/DISPUTED, the observation window and evidence rules apply, and
 * separation of duty is enforced by verifyOwnerActionOutcome (a verifier who completed the work is refused unless they are the
 * sole eligible operator, which is flagged selfVerified). Reassessment and learning side effects follow as for the owner action.
 */
import { z } from "zod/v4";
import { withCanonicalEnforcement, type CanonicalAuthContext } from "@/lib/canonical-route-enforcement";
import { canonicalJson } from "@/lib/canonical-json-response";
import { CAPABILITIES } from "@/domain/constants/capabilities";
import { parseRequestBody } from "@/lib/validation";
import { db } from "@/lib/db";
import { NotFoundError } from "@/infra/errors";
import { applyProcessExecutionAction } from "@/services/owner-mode/process-execution-bridge.service";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const bodySchema = z.object({ taskKey: z.string().trim().min(1).max(400), notes: z.string().trim().max(2000).optional() });

export const POST = withCanonicalEnforcement(
  async (ctx: CanonicalAuthContext) => {
    const input = await parseRequestBody(ctx.request!, bodySchema);
    const task = await db.processExecutionTask.findFirst({ where: { workspaceId: ctx.verifiedWorkspaceId, taskKey: input.taskKey }, select: { businessId: true } });
    if (!task) throw new NotFoundError("ProcessExecutionTask", input.taskKey);
    const r = await applyProcessExecutionAction({
      workspaceId: ctx.verifiedWorkspaceId, businessId: task.businessId, actorId: ctx.verifiedActorId, actorRole: "verifier",
      taskKey: input.taskKey, action: "VERIFY_OUTCOME", reason: input.notes ?? null,
    });
    return canonicalJson(r, { status: r.ok ? 200 : r.code === "UNAUTHORIZED" ? 403 : 409 });
  },
  { requireCommercial: "governed_execution", requireCapabilities: [CAPABILITIES.EVIDENCE_VALIDATE], requireWorkspace: true }
);
