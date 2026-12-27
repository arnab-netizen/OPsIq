/**
 * GET  /api/owner/learning-regression-results — list regression results (OWNER_VIEW)
 * POST /api/owner/learning-regression-results — record a regression test result (OWNER_MANAGE)
 */

import { z } from "zod";
import { withCanonicalEnforcement, type CanonicalAuthContext } from "@/lib/canonical-route-enforcement";
import { canonicalJson } from "@/lib/canonical-json-response";
import { CAPABILITIES } from "@/domain/constants/capabilities";
import { parseRequestBody } from "@/lib/validation";
import { db } from "@/lib/db";
import type { PrismaClient } from "@/generated/prisma/client";
import {
  recordRegressionResult,
  listRegressionResultsForWorkspace,
  listRegressionResultsForCandidate,
} from "@/services/controlled-learning-regression.service";

// Actor and time are server-established (verified session, server clock); a client-supplied value is rejected (.strict()).
export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const regressionResultSchema = z.object({
  candidateId: z.string().min(1),
  testRunId: z.string().min(1),
  testVerdict: z.enum(["PASS", "FAIL", "INCONCLUSIVE"]),
  regressionScore: z.number().min(0).max(1),
  testNotes: z.string(),
}).strict();

export const GET = withCanonicalEnforcement(
  async (ctx: CanonicalAuthContext) => {
    const url = new URL(ctx.request!.url);
    const candidateId = url.searchParams.get("candidateId");
    const data = candidateId
      ? await listRegressionResultsForCandidate(db as unknown as PrismaClient, ctx.verifiedWorkspaceId, candidateId)
      : await listRegressionResultsForWorkspace(db as unknown as PrismaClient, ctx.verifiedWorkspaceId);
    return canonicalJson(data, { status: 200 });
  },
  { requireCapabilities: [CAPABILITIES.OWNER_VIEW], requireWorkspace: true }
);

export const POST = withCanonicalEnforcement(
  async (ctx: CanonicalAuthContext) => {
    const body = await parseRequestBody(ctx.request!, regressionResultSchema);
    const result = await recordRegressionResult(db as unknown as PrismaClient, {
      workspaceId: ctx.verifiedWorkspaceId,
      candidateId: body.candidateId,
      testRunId: body.testRunId,
      testVerdict: body.testVerdict,
      regressionScore: body.regressionScore,
      testedBy: ctx.verifiedActorId,
      testedAt: new Date(),
      testNotes: body.testNotes,
    });
    if (!result.recorded) {
      return canonicalJson({ violations: result.violations }, { status: 422 });
    }
    return canonicalJson({ result: result.result }, { status: 201 });
  },
  { requireCapabilities: [CAPABILITIES.OWNER_MANAGE], requireWorkspace: true }
);
