/**
 * GET /api/owner/my-delegated-actions — the finance and budget actions delegated to the calling user (OWNER_EXECUTE_ASSIGNED).
 * Only the caller's own assignments, and only the fields needed to execute them (no exposure or other financial figures).
 */
import { withCanonicalEnforcement, type CanonicalAuthContext } from "@/lib/canonical-route-enforcement";
import { canonicalJson } from "@/lib/canonical-json-response";
import { CAPABILITIES } from "@/domain/constants/capabilities";
import { listMyDelegatedFinancialActions } from "@/services/owner-budget/action-link.service";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export const GET = withCanonicalEnforcement(
  async (ctx: CanonicalAuthContext) => canonicalJson({ actions: await listMyDelegatedFinancialActions(ctx.verifiedWorkspaceId, ctx.verifiedActorId) }, { status: 200 }),
  { requireCommercial: "governed_execution", requireCapabilities: [CAPABILITIES.OWNER_EXECUTE_ASSIGNED], requireWorkspace: true }
);
