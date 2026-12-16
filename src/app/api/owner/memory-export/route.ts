/**
 * GET /api/owner/memory-export — read-only download of the workspace's remembered approvals and operating memory (OWNER_MANAGE, audited).
 */
import { withCanonicalEnforcement, type CanonicalAuthContext } from "@/lib/canonical-route-enforcement";
import { canonicalJson } from "@/lib/canonical-json-response";
import { CAPABILITIES } from "@/domain/constants/capabilities";
import { exportOwnerMemory } from "@/services/owner-mode/owner-memory-export.service";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export const GET = withCanonicalEnforcement(
  async (ctx: CanonicalAuthContext) => {
    const data = await exportOwnerMemory({ workspaceId: ctx.verifiedWorkspaceId, actorId: ctx.verifiedActorId });
    return canonicalJson(data, { status: 200, headers: { "Content-Disposition": 'attachment; filename="opsiq-memory-export.json"' } });
  },
  { requireCapabilities: [CAPABILITIES.OWNER_MANAGE], requireWorkspace: true },
);
