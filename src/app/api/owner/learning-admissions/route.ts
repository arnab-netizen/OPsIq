import { z } from "zod";
import { withCanonicalEnforcement, type CanonicalAuthContext } from "@/lib/canonical-route-enforcement";
import { canonicalJson } from "@/lib/canonical-json-response";
import { CAPABILITIES } from "@/domain/constants/capabilities";
import { parseRequestBody } from "@/lib/validation";
import { db } from "@/lib/db";
import { assertActorMayAccessCandidate, filterByCandidateToActorScope } from "@/services/controlled-learning-actor-scope";
import type { PrismaClient } from "@/generated/prisma/client";
import {
  admitCandidate,
  listAdmissionsForWorkspace,
} from "@/services/controlled-learning-admission.service";

// Actor and time are server-established (verified session, server clock); a client-supplied value is rejected (.strict()).
export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const admitSchema = z.object({
  candidateId: z.string().min(1),
  sourceLabel: z.string().min(1),
  evidenceOrigin: z.string().min(1),
  // eligibilityStatus intentionally excluded — service reads it from DB, caller cannot supply it
  admissionNotes: z.string(),
}).strict();

export const GET = withCanonicalEnforcement(
  async (ctx: CanonicalAuthContext) => {
    const data = await filterByCandidateToActorScope(db, ctx.verifiedWorkspaceId, ctx.verifiedActorId, (await listAdmissionsForWorkspace(db as unknown as PrismaClient, ctx.verifiedWorkspaceId)) as Array<{ candidateId: string }>);
    return canonicalJson(data, { status: 200 });
  },
  { requireCapabilities: [CAPABILITIES.OWNER_VIEW], requireWorkspace: true }
);

export const POST = withCanonicalEnforcement(
  async (ctx: CanonicalAuthContext) => {
    const body = await parseRequestBody(ctx.request!, admitSchema);
    await assertActorMayAccessCandidate(db, ctx.verifiedWorkspaceId, ctx.verifiedActorId, body.candidateId);
    const result = await admitCandidate(db as unknown as PrismaClient, {
      workspaceId: ctx.verifiedWorkspaceId,
      candidateId: body.candidateId,
      admittedBy: ctx.verifiedActorId,
      admittedAt: new Date(),
      sourceLabel: body.sourceLabel,
      evidenceOrigin: body.evidenceOrigin,
      // eligibilityStatus not passed — service reads from DB
      admissionNotes: body.admissionNotes,
    });
    if (!result.admitted) {
      return canonicalJson({ violations: result.violations, ...(result.auditEvidence ? { auditEvidence: result.auditEvidence } : {}) }, { status: 422 });
    }
    return canonicalJson({ admission: result.admission }, { status: 201 });
  },
  { requireCapabilities: [CAPABILITIES.OWNER_MANAGE], requireWorkspace: true }
);
