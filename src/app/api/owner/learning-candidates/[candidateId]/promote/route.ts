/**
 * POST /api/owner/learning-candidates/[candidateId]/promote
 *
 * Promote an eligible learning candidate. SEC-005: human approvedBy + approvedAt required.
 * Promoted candidates are locked (immutable). No AI actor may call this endpoint.
 */

import { z } from "zod";
import { withCanonicalEnforcement, type CanonicalAuthContext } from "@/lib/canonical-route-enforcement";
import { canonicalJson } from "@/lib/canonical-json-response";
import { CAPABILITIES } from "@/domain/constants/capabilities";
import { parseRequestBody } from "@/lib/validation";
import { db } from "@/lib/db";
import { assertActorMayAccessCandidate } from "@/services/controlled-learning-actor-scope";
import type { PrismaClient } from "@/generated/prisma/client";
import { promoteLearningCandidate } from "@/services/controlled-learning-candidate.service";

// Actor and time are server-established (verified session, server clock); a client-supplied value is rejected (.strict()).
export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const promoteSchema = z.object({
  sourceLabel: z.enum([
    "SYNTHETIC_ONLY_CANDIDATE",
    "HUMAN_VERIFIED_CANDIDATE",
    "REAL_SOURCE_BACKED_CANDIDATE",
  ]),
}).strict();

export const POST = withCanonicalEnforcement(
  async (ctx: CanonicalAuthContext, params: Record<string, string>) => {
    const candidateId = params.candidateId;
    if (!candidateId) {
      return canonicalJson({ error: "candidateId is required" }, { status: 400 });

    }

    const body = await parseRequestBody(ctx.request!, promoteSchema);
    await assertActorMayAccessCandidate(db, ctx.verifiedWorkspaceId, ctx.verifiedActorId, candidateId);

    const result = await promoteLearningCandidate(db as unknown as PrismaClient, ctx.verifiedWorkspaceId, candidateId, {
      approvedBy: ctx.verifiedActorId,
      approvedAt: new Date().toISOString(),
      sourceLabel: body.sourceLabel,
    });

    if (!result.promoted) {
      return canonicalJson({ promoted: false, violations: result.violations }, { status: 422 });
    }

    return canonicalJson({ promoted: true, violations: [] }, { status: 200 });
  },
  { requireCapabilities: [CAPABILITIES.OWNER_MANAGE], requireWorkspace: true }
);
