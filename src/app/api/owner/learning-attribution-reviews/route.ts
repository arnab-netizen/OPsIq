/**
 * GET  /api/owner/learning-attribution-reviews — list attribution reviews (OWNER_VIEW)
 * POST /api/owner/learning-attribution-reviews — record an attribution review (OWNER_MANAGE)
 */

import { z } from "zod";
import { withCanonicalEnforcement, type CanonicalAuthContext } from "@/lib/canonical-route-enforcement";
import { canonicalJson } from "@/lib/canonical-json-response";
import { CAPABILITIES } from "@/domain/constants/capabilities";
import { parseRequestBody } from "@/lib/validation";
import { db } from "@/lib/db";
import type { PrismaClient } from "@/generated/prisma/client";
import {
  recordAttributionReview,
  listAttributionReviewsForHarmEvent,
  listAttributionReviewsForCandidate,
} from "@/services/controlled-learning-attribution.service";

// Actor and time are server-established (verified session, server clock); a client-supplied value is rejected (.strict()).
export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const attributionReviewSchema = z.object({
  candidateId: z.string().min(1),
  harmEventId: z.string().min(1),
  verdict: z.enum(["ATTRIBUTED", "NOT_ATTRIBUTED", "PARTIAL", "INCONCLUSIVE"]),
  confidenceScore: z.number().min(0).max(1),
  reviewNotes: z.string(),
}).strict();

export const GET = withCanonicalEnforcement(
  async (ctx: CanonicalAuthContext) => {
    const url = new URL(ctx.request!.url);
    const harmEventId = url.searchParams.get("harmEventId");
    const candidateId = url.searchParams.get("candidateId");
    let data: object[];
    if (harmEventId) {
      data = await listAttributionReviewsForHarmEvent(db as unknown as PrismaClient, ctx.verifiedWorkspaceId, harmEventId);
    } else if (candidateId) {
      data = await listAttributionReviewsForCandidate(db as unknown as PrismaClient, ctx.verifiedWorkspaceId, candidateId);
    } else {
      data = [];
    }
    return canonicalJson(data, { status: 200 });
  },
  { requireCapabilities: [CAPABILITIES.OWNER_VIEW], requireWorkspace: true }
);

export const POST = withCanonicalEnforcement(
  async (ctx: CanonicalAuthContext) => {
    const body = await parseRequestBody(ctx.request!, attributionReviewSchema);
    const result = await recordAttributionReview(db as unknown as PrismaClient, {
      workspaceId: ctx.verifiedWorkspaceId,
      candidateId: body.candidateId,
      harmEventId: body.harmEventId,
      reviewedBy: ctx.verifiedActorId,
      reviewedAt: new Date(),
      verdict: body.verdict,
      confidenceScore: body.confidenceScore,
      reviewNotes: body.reviewNotes,
    });
    if (!result.recorded) {
      return canonicalJson({ violations: result.violations }, { status: 422 });
    }
    return canonicalJson({ review: result.review }, { status: 201 });
  },
  { requireCapabilities: [CAPABILITIES.OWNER_MANAGE], requireWorkspace: true }
);
