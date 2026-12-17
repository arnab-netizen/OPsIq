import { withCanonicalEnforcement, type CanonicalAuthContext } from "@/lib/canonical-route-enforcement";
import { canonicalJson } from "@/lib/canonical-json-response";
import { CAPABILITIES } from "@/domain/constants/capabilities";
import { getSsoConfig, saveSsoConfig } from "@/services/auth/sso.service";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
const NO_STORE = { "cache-control": "no-store" };

/** The client secret is never returned. */
export const GET = withCanonicalEnforcement(
  async (ctx: CanonicalAuthContext) => canonicalJson({ sso: await getSsoConfig(ctx.verifiedWorkspaceId, ctx.verifiedActorId) }, { status: 200, headers: NO_STORE }),
  { requireWorkspace: true, requireCapabilities: [CAPABILITIES.OWNER_MANAGE] }
);

export const PUT = withCanonicalEnforcement(
  async (ctx: CanonicalAuthContext) => canonicalJson({ sso: await saveSsoConfig(ctx.verifiedWorkspaceId, ctx.verifiedActorId, await ctx.request!.json().catch(() => ({}))) }, { status: 200, headers: NO_STORE }),
  { requireWorkspace: true, requireCapabilities: [CAPABILITIES.OWNER_MANAGE] }
);
