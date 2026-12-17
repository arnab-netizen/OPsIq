import { withCanonicalEnforcement, type CanonicalAuthContext } from "@/lib/canonical-route-enforcement";
import { canonicalJson } from "@/lib/canonical-json-response";
import { requirePgRateLimit, VERIFY_REDEEM_RATE_LIMIT } from "@/infra/rate-limit";
import { beginEnrollment } from "@/services/auth/mfa.service";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
const NO_STORE = { "cache-control": "no-store" };

/** POST — start enrolment: returns the shared secret and otpauth URI ONCE (never stored in clear, never logged). Requires a session. */
export const POST = withCanonicalEnforcement(
  async (ctx: CanonicalAuthContext) => {
    await requirePgRateLimit(`mfa-enroll:${ctx.verifiedActorId}`, VERIFY_REDEEM_RATE_LIMIT);
    const label = ctx.session?.user.email ?? "account";
    return canonicalJson(await beginEnrollment(ctx.verifiedActorId, label), { status: 200, headers: NO_STORE });
  },
  { requireWorkspace: true }
);
