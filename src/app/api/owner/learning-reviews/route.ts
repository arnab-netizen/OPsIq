import { z } from "zod";
import { withCanonicalEnforcement, type CanonicalAuthContext } from "@/lib/canonical-route-enforcement";
import { canonicalJson } from "@/lib/canonical-json-response";
import { CAPABILITIES } from "@/domain/constants/capabilities";
import { parseRequestBody } from "@/lib/validation";
import { db } from "@/lib/db";
import type { PrismaClient } from "@/generated/prisma/client";
import {
  createReview,
  listReviewsForWorkspace,
  listReviewsForCandidate,
} from "@/services/controlled-learning-review.service";

// Actor and time are server-established (verified session, server clock); a client-supplied value is rejected (.strict()).
export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const createReviewSchema = z.object({
  candidateId: z.string().min(1),
  decision: z.enum(["APPROVED", "REJECTED", "DEFERRED"]),
  reviewNotes: z.string(),
}).strict();

export const GET = withCanonicalEnforcement(
  async (ctx: CanonicalAuthContext) => {
    const url = new URL(ctx.request!.url);
    const candidateId = url.searchParams.get("candidateId");
    const data = candidateId
      ? await listReviewsForCandidate(db as unknown as PrismaClient, ctx.verifiedWorkspaceId, candidateId)
      : await listReviewsForWorkspace(db as unknown as PrismaClient, ctx.verifiedWorkspaceId);
    return canonicalJson(data, { status: 200 });
  },
  { requireCapabilities: [CAPABILITIES.OWNER_VIEW], requireWorkspace: true }
);

export const POST = withCanonicalEnforcement(
  async (ctx: CanonicalAuthContext) => {
    const body = await parseRequestBody(ctx.request!, createReviewSchema);
    const result = await createReview(db as unknown as PrismaClient, {
      workspaceId: ctx.verifiedWorkspaceId,
      candidateId: body.candidateId,
      reviewerId: ctx.verifiedActorId,
      decision: body.decision,
      reviewNotes: body.reviewNotes,
      reviewedAt: new Date(),
    });
    if (result.violations?.length) {
      return canonicalJson({ violations: result.violations }, { status: 422 });
    }
    return canonicalJson({ reviewId: result.id, review: result }, { status: 201 });
  },
  { requireCapabilities: [CAPABILITIES.OWNER_MANAGE], requireWorkspace: true }
);
