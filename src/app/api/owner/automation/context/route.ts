/** GET /api/owner/automation/context — the owner's activation context (OWNER_VIEW, workspace-scoped, read-only). */
import { withCanonicalEnforcement, type CanonicalAuthContext } from "@/lib/canonical-route-enforcement";
import { CAPABILITIES } from "@/domain/constants/capabilities";
import { getAutomationContext } from "@/services/owner-mode/automation-context.service";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export const GET = withCanonicalEnforcement(
  async (ctx: CanonicalAuthContext) => ({ ...(await getAutomationContext(ctx.verifiedWorkspaceId)) }),
  { requireCapabilities: [CAPABILITIES.OWNER_VIEW], requireWorkspace: true }
);
