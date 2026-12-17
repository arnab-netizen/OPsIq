import { withCanonicalEnforcement, type CanonicalAuthContext } from "@/lib/canonical-route-enforcement";
import { canonicalJson } from "@/lib/canonical-json-response";
import { listPasskeys } from "@/services/auth/passkey.service";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/** GET — the signed-in user's own active passkeys (names and dates only; never key material). */
export const GET = withCanonicalEnforcement(
  async (ctx: CanonicalAuthContext) => canonicalJson({ passkeys: await listPasskeys(ctx.verifiedActorId) }, { status: 200, headers: { "cache-control": "no-store" } }),
  { requireWorkspace: true }
);
