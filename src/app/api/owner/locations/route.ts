import { withCanonicalEnforcement, type CanonicalAuthContext } from "@/lib/canonical-route-enforcement";
import { canonicalJson } from "@/lib/canonical-json-response";
import { CAPABILITIES } from "@/domain/constants/capabilities";
import { parseRequestBody } from "@/lib/validation";
import { createLocation, createLocationSchema, listLocations } from "@/services/workspace/location.service";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
const NO_STORE = { "cache-control": "no-store" };

export const GET = withCanonicalEnforcement(
  async (ctx: CanonicalAuthContext) => canonicalJson({ locations: await listLocations(ctx.verifiedWorkspaceId, ctx.verifiedActorId) }, { status: 200, headers: NO_STORE }),
  { requireWorkspace: true, requireCapabilities: [CAPABILITIES.OWNER_VIEW] }
);

export const POST = withCanonicalEnforcement(
  async (ctx: CanonicalAuthContext) => {
    const body = await parseRequestBody(ctx.request!, createLocationSchema);
    return canonicalJson({ location: await createLocation(ctx.verifiedWorkspaceId, ctx.verifiedActorId, body) }, { status: 201, headers: NO_STORE });
  },
  { requireWorkspace: true, requireCapabilities: [CAPABILITIES.OWNER_MANAGE] }
);
