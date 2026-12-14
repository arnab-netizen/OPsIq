/**
 * GET  /api/admin/commercial-baseline -- genuine-external commercial baseline (default-deny: only operator-verified
 *       EXTERNAL_CONFIRMED accounts count) plus every account's recorded provenance.
 * POST /api/admin/commercial-baseline -- record verified provenance for one account (append-only, idempotent).
 * Gated on CUSTOMER_ACCESS_MANAGE.
 */
import { withCanonicalEnforcement, type CanonicalAuthContext } from "@/lib/canonical-route-enforcement";
import { canonicalJson } from "@/lib/canonical-json-response";
import { CAPABILITIES } from "@/domain/constants/capabilities";
import { parseRequestBody } from "@/lib/validation";
import { classifyAccountInputSchema } from "@/domain/admin/commercial-baseline";
import { classifyAccountProvenance, getCommercialBaselineView } from "@/services/admin/commercial-baseline.service";

export const GET = withCanonicalEnforcement(
  async () => getCommercialBaselineView(),
  { requireCapabilities: [CAPABILITIES.CUSTOMER_ACCESS_MANAGE] },
);

export const POST = withCanonicalEnforcement(
  async (ctx: CanonicalAuthContext) => {
    const input = await parseRequestBody(ctx.request!, classifyAccountInputSchema);
    const result = await classifyAccountProvenance(input, ctx.verifiedActorId!);
    return canonicalJson({ ok: true, replayed: result.replayed }, { status: 200 });
  },
  { requireCapabilities: [CAPABILITIES.CUSTOMER_ACCESS_MANAGE] },
);
