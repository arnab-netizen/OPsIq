import { withCanonicalEnforcement, type CanonicalAuthContext } from "@/lib/canonical-route-enforcement";
import { canonicalJson } from "@/lib/canonical-json-response";
import { CAPABILITIES } from "@/domain/constants/capabilities";
import { parseOrThrow, parseRequestBody, uuidSchema } from "@/lib/validation";
import { businessScopeSchema, revokeMemberBusinessScope, scopeMemberToBusiness } from "@/services/workspace/location.service";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const NO_STORE = { "cache-control": "no-store" };

/** POST — assign an active member to a WHOLE business (idempotent). Same policy as scoping to a site: owner/admin with OWNER_MANAGE. */
export const POST = withCanonicalEnforcement(
  async (ctx: CanonicalAuthContext, params: Record<string, string>) => {
    const body = await parseRequestBody(ctx.request!, businessScopeSchema);
    return canonicalJson(await scopeMemberToBusiness(ctx.verifiedWorkspaceId, ctx.verifiedActorId, parseOrThrow(uuidSchema, params.businessId), body), { status: 200, headers: NO_STORE });
  },
  { requireWorkspace: true, requireCapabilities: [CAPABILITIES.OWNER_MANAGE] }
);

/** DELETE — revoke a whole-business assignment (audited, idempotent). Pending work re-checks authority live at its next execution boundary. */
export const DELETE = withCanonicalEnforcement(
  async (ctx: CanonicalAuthContext, params: Record<string, string>) => {
    const body = await parseRequestBody(ctx.request!, businessScopeSchema);
    return canonicalJson(await revokeMemberBusinessScope(ctx.verifiedWorkspaceId, ctx.verifiedActorId, parseOrThrow(uuidSchema, params.businessId), body), { status: 200, headers: NO_STORE });
  },
  { requireWorkspace: true, requireCapabilities: [CAPABILITIES.OWNER_MANAGE] }
);
