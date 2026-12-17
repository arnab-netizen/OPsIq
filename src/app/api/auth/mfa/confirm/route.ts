import { withCanonicalEnforcement, type CanonicalAuthContext } from "@/lib/canonical-route-enforcement";
import { canonicalJson } from "@/lib/canonical-json-response";
import { z } from "zod/v4";
import { parseRequestBody } from "@/lib/validation";
import { requirePgRateLimit, VERIFY_REDEEM_RATE_LIMIT } from "@/infra/rate-limit";
import { confirmEnrollment } from "@/services/auth/mfa.service";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
const NO_STORE = { "cache-control": "no-store" };

const schema = z.object({ code: z.string().trim().regex(/^\d{6}$/) });
/** POST — prove possession with the first code; returns the recovery codes ONCE. */
export const POST = withCanonicalEnforcement(
  async (ctx: CanonicalAuthContext) => {
    await requirePgRateLimit(`mfa-confirm:${ctx.verifiedActorId}`, VERIFY_REDEEM_RATE_LIMIT);
    const body = await parseRequestBody(ctx.request!, schema);
    return canonicalJson(await confirmEnrollment(ctx.verifiedActorId, body.code, ctx.verifiedWorkspaceId), { status: 200, headers: NO_STORE });
  },
  { requireWorkspace: true }
);
