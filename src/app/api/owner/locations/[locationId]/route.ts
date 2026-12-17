import { withCanonicalEnforcement, type CanonicalAuthContext } from "@/lib/canonical-route-enforcement";
import { canonicalJson } from "@/lib/canonical-json-response";
import { CAPABILITIES } from "@/domain/constants/capabilities";
import { parseOrThrow, uuidSchema } from "@/lib/validation";
import { archiveLocation } from "@/services/workspace/location.service";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/** DELETE — archive (never delete) a location; idempotent. */
export const DELETE = withCanonicalEnforcement(
  async (ctx: CanonicalAuthContext, params: Record<string, string>) =>
    canonicalJson(await archiveLocation(ctx.verifiedWorkspaceId, ctx.verifiedActorId, parseOrThrow(uuidSchema, params.locationId)), { status: 200, headers: { "cache-control": "no-store" } }),
  { requireWorkspace: true, requireCapabilities: [CAPABILITIES.OWNER_MANAGE] }
);
