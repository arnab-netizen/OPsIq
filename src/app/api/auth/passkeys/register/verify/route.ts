import { z } from "zod/v4";
import { withCanonicalEnforcement, type CanonicalAuthContext } from "@/lib/canonical-route-enforcement";
import { canonicalJson } from "@/lib/canonical-json-response";
import { parseRequestBody } from "@/lib/validation";
import { requirePgRateLimit, VERIFY_REDEEM_RATE_LIMIT } from "@/infra/rate-limit";
import { finishRegistration, passkeyNameSchema, webauthnResponseSchema } from "@/services/auth/passkey.service";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
const schema = z.object({ name: passkeyNameSchema, response: webauthnResponseSchema });

/** POST — verify the attestation and store the public key. */
export const POST = withCanonicalEnforcement(
  async (ctx: CanonicalAuthContext) => {
    await requirePgRateLimit(`passkey-register:${ctx.verifiedActorId}`, VERIFY_REDEEM_RATE_LIMIT);
    const body = await parseRequestBody(ctx.request!, schema);
    return canonicalJson(await finishRegistration(ctx.verifiedActorId, body.response, body.name, ctx.verifiedWorkspaceId), { status: 201, headers: { "cache-control": "no-store" } });
  },
  { requireWorkspace: true }
);
