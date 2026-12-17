import { z } from "zod";
import { withCanonicalEnforcement, type CanonicalAuthContext } from "@/lib/canonical-route-enforcement";
import { canonicalJson } from "@/lib/canonical-json-response";
import { CAPABILITIES } from "@/domain/constants/capabilities";
import { parseOrThrow, parseRequestBody, uuidSchema } from "@/lib/validation";
import { setOrgUnitMember } from "@/services/workspace/org-structure.service";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/** PUT — add a member to a unit (or change the lead flag). Idempotent. */
export const PUT = withCanonicalEnforcement(
  async (ctx: CanonicalAuthContext, params: Record<string, string>) => {
    const body = await parseRequestBody(ctx.request!, z.object({ userId: z.string().uuid(), isLead: z.boolean().optional() }));
    return canonicalJson(await setOrgUnitMember(ctx.verifiedWorkspaceId, ctx.verifiedActorId, parseOrThrow(uuidSchema, params.unitId), body.userId, body.isLead ?? false), { status: 200, headers: { "cache-control": "no-store" } });
  },
  { requireWorkspace: true, requireCapabilities: [CAPABILITIES.OWNER_MANAGE] }
);
