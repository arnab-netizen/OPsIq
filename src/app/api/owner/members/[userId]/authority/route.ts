import { withCanonicalEnforcement, type CanonicalAuthContext } from "@/lib/canonical-route-enforcement";
import { canonicalJson } from "@/lib/canonical-json-response";
import { CAPABILITIES } from "@/domain/constants/capabilities";
import { parseOrThrow, parseRequestBody, uuidSchema } from "@/lib/validation";
import { memberAuthoritySchema, setMemberAuthority } from "@/services/workspace/member-authority.service";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/** PUT — set a member's delegated-authority limits (idempotent: same body, same state). */
export const PUT = withCanonicalEnforcement(
  async (ctx: CanonicalAuthContext, params: Record<string, string>) => {
    const body = await parseRequestBody(ctx.request!, memberAuthoritySchema);
    return canonicalJson(await setMemberAuthority(ctx.verifiedWorkspaceId, ctx.verifiedActorId, parseOrThrow(uuidSchema, params.userId), body, (ctx.session?.sessionId ?? "00000000-0000-0000-0000-000000000000")), { status: 200, headers: { "cache-control": "no-store" } });
  },
  { requireWorkspace: true, requireCapabilities: [CAPABILITIES.OWNER_MANAGE] }
);
