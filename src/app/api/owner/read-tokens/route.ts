import { withCanonicalEnforcement, type CanonicalAuthContext } from "@/lib/canonical-route-enforcement";
import { canonicalJson } from "@/lib/canonical-json-response";
import { CAPABILITIES } from "@/domain/constants/capabilities";
import { parseRequestBody } from "@/lib/validation";
import { createOwnerReadToken, createOwnerReadTokenSchema, listOwnerReadTokens } from "@/services/owner-mode/owner-read-token.service";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
const NO_STORE = { "cache-control": "no-store" };

/** GET — list this workspace's active agent read tokens (never the token values). */
export const GET = withCanonicalEnforcement(
  async (ctx: CanonicalAuthContext) => canonicalJson({ tokens: await listOwnerReadTokens(ctx.verifiedWorkspaceId, ctx.verifiedActorId) }, { status: 200, headers: NO_STORE }),
  { requireWorkspace: true, requireCapabilities: [CAPABILITIES.OWNER_MANAGE] }
);

/** POST — mint a read-only, expiring agent token; the raw value is returned ONCE and never stored. */
export const POST = withCanonicalEnforcement(
  async (ctx: CanonicalAuthContext) => canonicalJson(await createOwnerReadToken(ctx.verifiedWorkspaceId, ctx.verifiedActorId, await parseRequestBody(ctx.request!, createOwnerReadTokenSchema)), { status: 201, headers: NO_STORE }),
  { requireWorkspace: true, requireCapabilities: [CAPABILITIES.OWNER_MANAGE] }
);
