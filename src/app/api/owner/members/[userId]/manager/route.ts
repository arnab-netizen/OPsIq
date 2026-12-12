import { z } from "zod";
import { withCanonicalEnforcement, type CanonicalAuthContext } from "@/lib/canonical-route-enforcement";
import { canonicalJson } from "@/lib/canonical-json-response";
import { CAPABILITIES } from "@/domain/constants/capabilities";
import { parseOrThrow, parseRequestBody, uuidSchema } from "@/lib/validation";
import { setMemberManager } from "@/services/workspace/member-authority.service";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const schema = z.object({ managerId: z.string().uuid().nullable() });

/** PUT — record (or clear, with null) a member's reporting line. Idempotent: same body, same state. Guards live in setMemberManager. */
export const PUT = withCanonicalEnforcement(
  async (ctx: CanonicalAuthContext, params: Record<string, string>) => {
    const body = await parseRequestBody(ctx.request!, schema);
    return canonicalJson(await setMemberManager(ctx.verifiedWorkspaceId, ctx.verifiedActorId, parseOrThrow(uuidSchema, params.userId), body.managerId), { status: 200, headers: { "cache-control": "no-store" } });
  },
  { requireWorkspace: true, requireCapabilities: [CAPABILITIES.OWNER_MANAGE] }
);
