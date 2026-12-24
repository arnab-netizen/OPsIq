/**
 * POST /api/owner/budget/actions/[actionId]/verify-outcome — independently verify a delegate-reported budget outcome (OWNER_MANAGE).
 *      body: { actualImpact, expectedImpact? }  (the verifier's measured impact and, if the delegate gave none, the expected impact). A participant of the execution is refused while an independent
 *      verifier exists; a sole-operator confirmation is recorded SELF_ATTESTED, never as independent verification.
 */
import { z } from "zod";
import { withCanonicalEnforcement, type CanonicalAuthContext } from "@/lib/canonical-route-enforcement";
import { canonicalJson } from "@/lib/canonical-json-response";
import { CAPABILITIES } from "@/domain/constants/capabilities";
import { parseRequestBody, parseOrThrow, uuidSchema } from "@/lib/validation";
import { verifyBudgetOutcome } from "@/services/owner-budget/action-link.service";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const bodySchema = z.object({ actualImpact: z.number().finite(), expectedImpact: z.number().finite().optional() }).strict();

export const POST = withCanonicalEnforcement(
  async (ctx: CanonicalAuthContext, params: Record<string, string>) => {
    const actionId = parseOrThrow(uuidSchema, params.actionId);
    const input = await parseRequestBody(ctx.request!, bodySchema);
    return canonicalJson(await verifyBudgetOutcome(actionId, input, ctx.verifiedActorId, ctx.verifiedWorkspaceId), { status: 200 });
  },
  { requireCommercial: "governed_execution", requireCapabilities: [CAPABILITIES.OWNER_MANAGE], requireWorkspace: true }
);
