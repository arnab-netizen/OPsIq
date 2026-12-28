/**
 * GET  /api/owner/learning-rollback-events — list rollback events (OWNER_VIEW)
 * POST /api/owner/learning-rollback-events — record a rollback event (OWNER_MANAGE)
 */

import { z } from "zod";
import { withCanonicalEnforcement, type CanonicalAuthContext } from "@/lib/canonical-route-enforcement";
import { canonicalJson } from "@/lib/canonical-json-response";
import { CAPABILITIES } from "@/domain/constants/capabilities";
import { parseRequestBody } from "@/lib/validation";
import { db } from "@/lib/db";
import { assertActorMayAccessCandidate, filterByCandidateToActorScope } from "@/services/controlled-learning-actor-scope";
import type { PrismaClient } from "@/generated/prisma/client";
import {
  recordRollbackEvent,
  listRollbackEventsForWorkspace,
  listRollbackEventsForCandidate,
} from "@/services/controlled-learning-rollback.service";

// Actor and time are server-established (verified session, server clock); a client-supplied value is rejected (.strict()).
export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const rollbackEventSchema = z.object({
  candidateId: z.string().min(1),
  rollbackReason: z.string().min(1),
  rollbackCode: z.enum([
    "REGRESSION_DETECTED",
    "HARM_DETECTED",
    "MANUAL_OVERRIDE",
    "POLICY_VIOLATION",
  ]),
}).strict();

export const GET = withCanonicalEnforcement(
  async (ctx: CanonicalAuthContext) => {
    const url = new URL(ctx.request!.url);
    const candidateId = url.searchParams.get("candidateId");
    if (candidateId) await assertActorMayAccessCandidate(db, ctx.verifiedWorkspaceId, ctx.verifiedActorId, candidateId);
    const data = candidateId
      ? await listRollbackEventsForCandidate(db as unknown as PrismaClient, ctx.verifiedWorkspaceId, candidateId)
      : await filterByCandidateToActorScope(db, ctx.verifiedWorkspaceId, ctx.verifiedActorId, (await listRollbackEventsForWorkspace(db as unknown as PrismaClient, ctx.verifiedWorkspaceId)) as Array<{ candidateId: string }>);
    return canonicalJson(data, { status: 200 });
  },
  { requireCapabilities: [CAPABILITIES.OWNER_VIEW], requireWorkspace: true }
);

export const POST = withCanonicalEnforcement(
  async (ctx: CanonicalAuthContext) => {
    const body = await parseRequestBody(ctx.request!, rollbackEventSchema);
    await assertActorMayAccessCandidate(db, ctx.verifiedWorkspaceId, ctx.verifiedActorId, body.candidateId);
    const result = await recordRollbackEvent(db as unknown as PrismaClient, {
      workspaceId: ctx.verifiedWorkspaceId,
      candidateId: body.candidateId,
      rolledBackBy: ctx.verifiedActorId,
      rolledBackAt: new Date(),
      rollbackReason: body.rollbackReason,
      rollbackCode: body.rollbackCode,
    });
    if (!result.recorded) {
      return canonicalJson({ violations: result.violations }, { status: 422 });
    }
    return canonicalJson({ event: result.event }, { status: 201 });
  },
  { requireCapabilities: [CAPABILITIES.OWNER_MANAGE], requireWorkspace: true }
);
