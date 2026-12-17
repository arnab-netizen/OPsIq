/**
 * Jarvis 360 Slice 6 — staff training surface.
 * POST /api/owner/staff-training — record an observed-gap training recommendation
 *      (rejected server-side if no evidence). OWNER_MANAGE, workspace-scoped.
 */
import { z } from "zod";
import { withCanonicalEnforcement, type CanonicalAuthContext } from "@/lib/canonical-route-enforcement";
import { canonicalJson } from "@/lib/canonical-json-response";
import { CAPABILITIES } from "@/domain/constants/capabilities";
import { parseRequestBody } from "@/lib/validation";
import { OBSERVED_GAP_CODES } from "@/domain/owner-mode/staff-training";
import { recordObservedTrainingNeed, completeTraining, listTraining } from "@/services/owner-mode/staff-training.service";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const schema = z.object({
  staffRef: z.string().trim().min(1),
  processAffected: z.string().trim().min(1),
  metric: z.string().trim().min(1),
  expectedImprovement: z.string().trim().min(1),
  recheckDate: z.string().datetime().optional(),
  evidence: z
    .array(z.object({ code: z.enum(OBSERVED_GAP_CODES), occurrences: z.number().int().min(0), evidenceRef: z.string().optional() }))
    .default([]),
});

export const POST = withCanonicalEnforcement(
  async (ctx: CanonicalAuthContext) => {
    const input = await parseRequestBody(ctx.request!, schema);
    const id = await recordObservedTrainingNeed({
      workspaceId: ctx.verifiedWorkspaceId,
      actorId: ctx.verifiedActorId,
      staffRef: input.staffRef,
      evidence: input.evidence,
      processAffected: input.processAffected,
      metric: input.metric,
      expectedImprovement: input.expectedImprovement,
      recheckDate: input.recheckDate ? new Date(input.recheckDate) : undefined,
    });
    return canonicalJson({ id }, { status: 201 });
  },
  { requireCommercial: "continuation_action", requireCapabilities: [CAPABILITIES.OWNER_MANAGE], requireWorkspace: true }
);

export const GET = withCanonicalEnforcement(
  async (ctx: CanonicalAuthContext) => {
    const staffRef = new URL(ctx.request!.url).searchParams.get("staffRef") ?? undefined;
    return canonicalJson(await listTraining(ctx.verifiedWorkspaceId, { staffRef }), { status: 200 });
  },
  { requireCapabilities: [CAPABILITIES.OWNER_VIEW], requireWorkspace: true }
);

const completeSchema = z.object({ recommendationId: z.string().uuid(), proofOfCompletion: z.string().trim().min(1).max(2000), recheckDate: z.string().datetime() });

/** PATCH — record completion with proof and the date effectiveness is rechecked. Workspace-scoped and audited in completeTraining. */
export const PATCH = withCanonicalEnforcement(
  async (ctx: CanonicalAuthContext) => {
    const input = await parseRequestBody(ctx.request!, completeSchema);
    await completeTraining(input.recommendationId, { workspaceId: ctx.verifiedWorkspaceId, actorId: ctx.verifiedActorId, proofOfCompletion: input.proofOfCompletion, recheckDate: new Date(input.recheckDate) });
    return canonicalJson({ ok: true }, { status: 200 });
  },
  { requireCommercial: "continuation_action", requireCapabilities: [CAPABILITIES.OWNER_MANAGE], requireWorkspace: true }
);
