import { withCanonicalEnforcement, type CanonicalAuthContext } from "@/lib/canonical-route-enforcement";
import { canonicalJson } from "@/lib/canonical-json-response";
import { z } from "zod/v4";
import { parseRequestBody } from "@/lib/validation";
import { requirePgRateLimit, VERIFY_REDEEM_RATE_LIMIT } from "@/infra/rate-limit";
import { disableMfa } from "@/services/auth/mfa.service";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
const NO_STORE = { "cache-control": "no-store" };

const schema = z.object({ code: z.string().trim().regex(/^\d{6}$/).optional(), recoveryCode: z.string().trim().max(32).optional() }).refine((v) => Boolean(v.code) !== Boolean(v.recoveryCode));
/** POST — turn the factor off; needs a current code or a recovery code. */
export const POST = withCanonicalEnforcement(
  async (ctx: CanonicalAuthContext) => {
    await requirePgRateLimit(`mfa-disable:${ctx.verifiedActorId}`, VERIFY_REDEEM_RATE_LIMIT);
    const body = await parseRequestBody(ctx.request!, schema);
    await disableMfa(ctx.verifiedActorId, body, ctx.verifiedWorkspaceId);
    return canonicalJson({ ok: true }, { status: 200, headers: NO_STORE });
  },
  { requireWorkspace: true }
);
