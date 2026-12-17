import { z } from "zod";
import { withCanonicalEnforcement, type CanonicalAuthContext } from "@/lib/canonical-route-enforcement";
import { canonicalJson } from "@/lib/canonical-json-response";
import { CAPABILITIES } from "@/domain/constants/capabilities";
import { parseOrThrow, parseRequestBody, uuidSchema } from "@/lib/validation";
import { setApprovalGrant } from "@/services/owner-mode/approval-routing.service";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const schema = z.object({
  grant: z.object({ domains: z.array(z.string().trim().min(1).max(60)).min(1).max(10), businessId: z.string().uuid().nullable().optional(), expiresAt: z.coerce.date(), maxAmountCents: z.number().int().min(0).max(1_000_000_000_00).optional() }).nullable(),
});

/** PUT — owner issues (or revokes, with null) a bounded approval grant. Idempotent. Guards (owner-only, no self, domain/expiry limits) live in setApprovalGrant. */
export const PUT = withCanonicalEnforcement(
  async (ctx: CanonicalAuthContext, params: Record<string, string>) => {
    const body = await parseRequestBody(ctx.request!, schema);
    return canonicalJson({ approvalGrant: await setApprovalGrant(ctx.verifiedWorkspaceId, ctx.verifiedActorId, parseOrThrow(uuidSchema, params.userId), body.grant, (ctx.session?.sessionId ?? "00000000-0000-0000-0000-000000000000")) }, { status: 200, headers: { "cache-control": "no-store" } });
  },
  { requireWorkspace: true, requireCapabilities: [CAPABILITIES.OWNER_MANAGE] }
);
