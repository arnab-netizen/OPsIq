import { withCanonicalEnforcement, type CanonicalAuthContext } from "@/lib/canonical-route-enforcement";
import { canonicalJson } from "@/lib/canonical-json-response";
import { CAPABILITIES } from "@/domain/constants/capabilities";
import { parseRequestBody } from "@/lib/validation";
import { createScimToken, createScimTokenSchema, listScimTokens } from "@/services/workspace/scim.service";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
const NO_STORE = { "cache-control": "no-store" };

export const GET = withCanonicalEnforcement(
  async (ctx: CanonicalAuthContext) => canonicalJson({ tokens: await listScimTokens(ctx.verifiedWorkspaceId, ctx.verifiedActorId) }, { status: 200, headers: NO_STORE }),
  { requireWorkspace: true, requireCapabilities: [CAPABILITIES.OWNER_MANAGE] }
);

/** POST — create a token; the raw value is returned ONCE and never stored. */
export const POST = withCanonicalEnforcement(
  async (ctx: CanonicalAuthContext) => canonicalJson(await createScimToken(ctx.verifiedWorkspaceId, ctx.verifiedActorId, await parseRequestBody(ctx.request!, createScimTokenSchema)), { status: 201, headers: NO_STORE }),
  { requireWorkspace: true, requireCapabilities: [CAPABILITIES.OWNER_MANAGE] }
);
