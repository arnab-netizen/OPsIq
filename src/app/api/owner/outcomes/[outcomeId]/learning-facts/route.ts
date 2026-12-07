/**
 * POST /api/owner/outcomes/[outcomeId]/learning-facts — a human attests one positive learning-gate fact (quality,
 * attribution or profit confidence) for an outcome of this workspace. Append-only; a correction supersedes the head.
 * Provenance (independent vs self-attested) is derived server-side, never supplied.
 */
import { withCanonicalEnforcement, type CanonicalAuthContext } from "@/lib/canonical-route-enforcement";
import { parseOrThrow } from "@/lib/validation";
import { CAPABILITIES } from "@/domain/constants/capabilities";
import { attestOutcomeFact, attestOutcomeFactSchema } from "@/services/owner-mode/outcome-learning-fact.service";

export const POST = withCanonicalEnforcement(
  async (ctx: CanonicalAuthContext, params: Record<string, string>) => {
    const body = parseOrThrow(attestOutcomeFactSchema, ctx.request ? await ctx.request.json() : {});
    return attestOutcomeFact(ctx.verifiedWorkspaceId, ctx.verifiedActorId, decodeURIComponent(params.outcomeId), body);
  },
  { requireWorkspace: true, requireCapabilities: [CAPABILITIES.LEARNING_ATTEST_OUTCOME_FACT] }
);
