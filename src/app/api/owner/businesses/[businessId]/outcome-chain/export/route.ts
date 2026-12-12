/**
 * GET /api/owner/businesses/[businessId]/outcome-chain/export?candidateId=… | ?processTaskKey=… — signed, scoped, redacted evidence pack
 * for one decision-to-outcome chain (OWNER_VIEW, workspace-scoped). Verify offline with `node scripts/verify-evidence-pack.mjs`.
 */
import { z } from "zod/v4";
import { withCanonicalEnforcement, type CanonicalAuthContext } from "@/lib/canonical-route-enforcement";
import { canonicalJson } from "@/lib/canonical-json-response";
import { CAPABILITIES } from "@/domain/constants/capabilities";
import { ValidationError } from "@/infra/errors";
import { parseOrThrow, parseSearchParams, uuidSchema } from "@/lib/validation";
import type { OutcomeChainRef } from "@/services/owner-outcome/owner-outcome-chain.service";
import { exportOwnerOutcomeChainEvidencePack } from "@/services/evidence-pack/outcome-chain-evidence-pack.service";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const refSchema = z.object({
  candidateId: z.string().min(1).max(200).optional(),
  processTaskKey: z.string().min(1).max(300).optional(),
});

export const GET = withCanonicalEnforcement(
  async (ctx: CanonicalAuthContext, params: Record<string, string>) => {
    parseOrThrow(uuidSchema, params.businessId);
    const v = parseSearchParams(ctx.request!.url, refSchema);
    if ((v.candidateId === undefined) === (v.processTaskKey === undefined)) {
      throw new ValidationError("Provide exactly one of candidateId or processTaskKey.", {
        fieldErrors: [{ path: "candidateId", message: "Provide exactly one of candidateId or processTaskKey" }],
      });
    }
    const ref: OutcomeChainRef = v.candidateId !== undefined ? { candidateId: v.candidateId } : { processTaskKey: v.processTaskKey as string };
    const pack = await exportOwnerOutcomeChainEvidencePack(ctx.verifiedWorkspaceId, ctx.verifiedActorId, params.businessId, ref);
    return canonicalJson(pack, { status: 200, headers: { "cache-control": "no-store" } });
  },
  { requireCapabilities: [CAPABILITIES.OWNER_VIEW], requireWorkspace: true }
);
