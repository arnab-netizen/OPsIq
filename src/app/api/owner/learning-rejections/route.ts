import { z } from "zod";
import { withCanonicalEnforcement, type CanonicalAuthContext } from "@/lib/canonical-route-enforcement";
import { canonicalJson } from "@/lib/canonical-json-response";
import { CAPABILITIES } from "@/domain/constants/capabilities";
import { parseRequestBody } from "@/lib/validation";
import { db } from "@/lib/db";
import { assertActorMayAccessCandidate, filterByCandidateToActorScope } from "@/services/controlled-learning-actor-scope";
import type { PrismaClient } from "@/generated/prisma/client";
import {
  rejectCandidateFinal,
  listRejectionsForWorkspace,
} from "@/services/controlled-learning-rejection.service";

// Actor and time are server-established (verified session, server clock); a client-supplied value is rejected (.strict()).
export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const rejectSchema = z.object({
  candidateId: z.string().min(1),
  rejectionReason: z.string().min(1),
  rejectionCode: z.string().min(1),
}).strict();

export const GET = withCanonicalEnforcement(
  async (ctx: CanonicalAuthContext) => {
    const data = await filterByCandidateToActorScope(db, ctx.verifiedWorkspaceId, ctx.verifiedActorId, (await listRejectionsForWorkspace(db as unknown as PrismaClient, ctx.verifiedWorkspaceId)) as Array<{ candidateId: string }>);
    return canonicalJson(data, { status: 200 });
  },
  { requireCapabilities: [CAPABILITIES.OWNER_VIEW], requireWorkspace: true }
);

export const POST = withCanonicalEnforcement(
  async (ctx: CanonicalAuthContext) => {
    const body = await parseRequestBody(ctx.request!, rejectSchema);
    await assertActorMayAccessCandidate(db, ctx.verifiedWorkspaceId, ctx.verifiedActorId, body.candidateId);
    const result = await rejectCandidateFinal(db as unknown as PrismaClient, {
      workspaceId: ctx.verifiedWorkspaceId,
      candidateId: body.candidateId,
      rejectedBy: ctx.verifiedActorId,
      rejectedAt: new Date(),
      rejectionReason: body.rejectionReason,
      rejectionCode: body.rejectionCode,
    });
    if (!result.rejected) {
      return canonicalJson({ violations: result.violations }, { status: 422 });
    }
    return canonicalJson({ rejection: result.rejection }, { status: 201 });
  },
  { requireCapabilities: [CAPABILITIES.OWNER_MANAGE], requireWorkspace: true }
);
