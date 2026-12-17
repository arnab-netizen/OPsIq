/**
 * GET /api/owner/businesses/[businessId]/facts-assessment — data-quality, contradiction and diagnosis-permission
 * assessment over the business's owner-confirmed non-Finance intakes. Read-only, workspace-scoped, OWNER_VIEW.
 * Finance keeps its own conflict gate and is not assessed here.
 */
import { withCanonicalEnforcement, type CanonicalAuthContext } from "@/lib/canonical-route-enforcement";
import { CAPABILITIES } from "@/domain/constants/capabilities";
import { assessBusinessFacts } from "@/services/owner-mode/business-facts-assessment.service";

export const GET = withCanonicalEnforcement(
  async (ctx: CanonicalAuthContext, params: Record<string, string>) => assessBusinessFacts(ctx.verifiedWorkspaceId, params.businessId),
  { requireWorkspace: true, requireCapabilities: [CAPABILITIES.OWNER_VIEW] }
);
