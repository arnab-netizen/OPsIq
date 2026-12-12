import { withCanonicalEnforcement, type CanonicalAuthContext } from "@/lib/canonical-route-enforcement";
import { canonicalJson } from "@/lib/canonical-json-response";
import { requirePgRateLimit, VERIFY_REDEEM_RATE_LIMIT } from "@/infra/rate-limit";
import { beginRegistration } from "@/services/auth/passkey.service";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/** POST — WebAuthn registration options for the signed-in user (single-use challenge stored server-side). */
export const POST = withCanonicalEnforcement(
  async (ctx: CanonicalAuthContext) => {
    await requirePgRateLimit(`passkey-register:${ctx.verifiedActorId}`, VERIFY_REDEEM_RATE_LIMIT);
    return canonicalJson(await beginRegistration(ctx.verifiedActorId, ctx.session?.user.email ?? "account"), { status: 200, headers: { "cache-control": "no-store" } });
  },
  { requireWorkspace: true }
);
