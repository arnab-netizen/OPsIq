/**
 * Financial exposure of a governed action (finance action, budget action or process task).
 *
 * GET  /api/owner/action-exposure?actionId=…   — exposure, its source and currency, applicable delegated and standing ceilings,
 *      approval state and any blocked-execution reason with its resolution (OWNER_VIEW, workspace-scoped).
 * POST /api/owner/action-exposure              — owner records or corrects the exposure of a finance/budget action
 *      { kind, actionId, exposure: "1250.50" } (OWNER_MANAGE; owner-only in the service; privileged assurance; idempotent; audited).
 *      Process tasks take their exposure from their recorded cost estimate and are not set here.
 */
import { z } from "zod";
import { withCanonicalEnforcement, type CanonicalAuthContext } from "@/lib/canonical-route-enforcement";
import { canonicalJson } from "@/lib/canonical-json-response";
import { CAPABILITIES } from "@/domain/constants/capabilities";
import { parseRequestBody } from "@/lib/validation";
import { ValidationError } from "@/infra/errors";
import { exposureCentsFromCostEstimate } from "@/domain/owner-mode/approval-execution-binding";
import { recordGovernedActionExposure } from "@/services/owner-mode/owner-approval-resolution.service";
import { getGovernedActionExposureView } from "@/services/owner-mode/action-exposure-view.service";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const recordSchema = z.object({
  kind: z.enum(["finance", "budget"]),
  actionId: z.string().uuid(),
  /** Decimal amount in the business's currency, e.g. "1250.50" (never a float). */
  exposure: z.string().trim().regex(/^\d{1,13}(\.\d{1,2})?$/, "Enter a non-negative amount with at most two decimals."),
});

export const GET = withCanonicalEnforcement(
  async (ctx: CanonicalAuthContext) => {
    const actionId = new URL(ctx.request!.url).searchParams.get("actionId");
    if (!actionId || actionId.length > 128) throw new ValidationError("actionId is required.");
    return canonicalJson(await getGovernedActionExposureView({ workspaceId: ctx.verifiedWorkspaceId, actionId }), { status: 200 });
  },
  { requireCapabilities: [CAPABILITIES.OWNER_VIEW], requireWorkspace: true }
);

export const POST = withCanonicalEnforcement(
  async (ctx: CanonicalAuthContext) => {
    const input = await parseRequestBody(ctx.request!, recordSchema);
    const cents = exposureCentsFromCostEstimate(input.exposure);
    if (cents === null) throw new ValidationError("An exposure amount is required.");
    const result = await recordGovernedActionExposure({ workspaceId: ctx.verifiedWorkspaceId, actorId: ctx.verifiedActorId, kind: input.kind, actionId: input.actionId, exposureCents: cents, sessionId: ctx.session?.sessionId ?? null });
    return canonicalJson({ changed: result.changed, exposureCents: result.exposureCents.toString(), view: await getGovernedActionExposureView({ workspaceId: ctx.verifiedWorkspaceId, actionId: input.actionId }) }, { status: 200 });
  },
  { requireCommercial: "governed_execution", requireCapabilities: [CAPABILITIES.OWNER_MANAGE], requireWorkspace: true }
);
