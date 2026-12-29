/**
 * GET  /api/owner/learning-candidates — list candidates for authenticated workspace (OWNER_VIEW)
 * POST /api/owner/learning-candidates — create/classify a learning candidate (OWNER_MANAGE)
 *
 * SEC-005: four deterministic records required for POST.
 * All responses are workspace-scoped; cross-tenant access throws at service layer.
 * No learning admission occurs here — this is candidate intake only. A request names a decision, an action and an outcome but cannot
 * assert what they establish or carry human approval: eligibility facts and the outcome time come from server records (see
 * controlled-learning-server-record-facts.service); an API-created candidate is held awaiting verification until independently verified.
 */

import { z } from "zod";
import { withCanonicalEnforcement, type CanonicalAuthContext } from "@/lib/canonical-route-enforcement";
import { canonicalJson } from "@/lib/canonical-json-response";
import { CAPABILITIES } from "@/domain/constants/capabilities";
import { parseRequestBody } from "@/lib/validation";
import { db } from "@/lib/db";
import { assertActorMayAccessBusiness, filterCandidatesToActorScope } from "@/services/controlled-learning-actor-scope";
import type { PrismaClient } from "@/generated/prisma/client";
import { BusinessScopeError } from "@/services/owner-mode/business-scope";
import { NotFoundError } from "@/infra/errors";
import { clientCandidateMetadataSchema } from "@/services/controlled-learning-client-metadata";
import {
  createLearningCandidate,
  listLearningCandidatesForWorkspace,
} from "@/services/controlled-learning-candidate.service";
import { resolveServerRecordFacts } from "@/services/controlled-learning-server-record-facts.service";
import { ELIGIBILITY_ALLOWS_PROMOTION, type ControlledLearningEligibilityStatus } from "@/domain/owner-mode/controlled-learning";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

// ─── Request Schema ───────────────────────────────────────────────────────────

const candidateRecordSchema = z.object({
  ownerDecisionId: z.string().min(1),
  ownerDecisionVerdict: z.enum(["approved", "rejected", "deferred"]),
  ownerDecisionWorkspaceId: z.string().min(1),
  actionId: z.string().min(1),
  actionWasTaken: z.boolean(),
  actionWorkspaceId: z.string().min(1),
  outcomeId: z.string().min(1),
  outcomeWindowElapsed: z.boolean(),
  outcomeWorkspaceId: z.string().min(1),
  humanApprovedBy: z.string().nullable(),
  humanApprovedAt: z.string().nullable(),
  humanReviewWorkspaceId: z.string().min(1),
});

const createCandidateSchema = z.object({
  businessId: z.string().min(1),
  sourceRecommendationId: z.string().optional(),
  evidenceSummary: z.string().min(1),
  // Provenance keys are written only by the server bridges; a request body may not carry them at any depth.
  metadata: clientCandidateMetadataSchema,
  classificationInput: z.object({
    sourceLabel: z.enum([
      "SYNTHETIC_ONLY_CANDIDATE",
      "HUMAN_VERIFIED_CANDIDATE",
      "REAL_SOURCE_BACKED_CANDIDATE",
    ]),
    evidenceOrigin: z.enum([
      "owner_manual_entry",
      "owner_file_upload",
      "owner_csv",
      "owner_pdf",
      "system_computed",
      "ai_generated",
      "synthetic_benchmark",
      "search_snippet_only",
    ]),
    publicSourceFullTextVerified: z.boolean(),
    originatingWorkspaceId: z.string().min(1),
    involvesSafetyRelatedFailure: z.boolean(),
    hasConflictingEvidence: z.boolean(),
    candidateRecord: candidateRecordSchema,
  }),
});

// ─── GET /api/owner/learning-candidates ──────────────────────────────────────

export const GET = withCanonicalEnforcement(
  async (ctx: CanonicalAuthContext) => {
    // ?businessId=<id> = the selected business (the page's default); no businessId = every business in this workspace.
    const businessId = new URL(ctx.request!.url).searchParams.get("businessId") ?? undefined;
    try {
      if (businessId) await assertActorMayAccessBusiness(db, ctx.verifiedWorkspaceId, ctx.verifiedActorId, businessId);
      const candidates = await listLearningCandidatesForWorkspace(db as unknown as PrismaClient, ctx.verifiedWorkspaceId, { businessId });
      return canonicalJson(await filterCandidatesToActorScope(db, ctx.verifiedWorkspaceId, ctx.verifiedActorId, candidates as Array<{ businessId: string }>), { status: 200 });
    } catch (e) {
      if (e instanceof BusinessScopeError) throw new NotFoundError("Business", businessId ?? "");
      throw e;
    }
  },
  { requireCapabilities: [CAPABILITIES.OWNER_VIEW], requireWorkspace: true }
);

// ─── POST /api/owner/learning-candidates ─────────────────────────────────────

export const POST = withCanonicalEnforcement(
  async (ctx: CanonicalAuthContext) => {
    const body = await parseRequestBody(ctx.request!, createCandidateSchema);

    // Server authority: the request NAMES a decision, an action and an outcome but cannot ASSERT what they establish, and it can
    // never carry human approval. The facts come from the server's own records (scoped to this workspace and business); an
    // unestablished reference leaves a legitimate submission as an unverified candidate until it is independently verified.
    const claimed = body.classificationInput.candidateRecord;
    let result: { id: string; eligibilityStatus: string; eligible: boolean };
    try {
      await assertActorMayAccessBusiness(db, ctx.verifiedWorkspaceId, ctx.verifiedActorId, body.businessId);
      const facts = await resolveServerRecordFacts(db, {
        workspaceId: ctx.verifiedWorkspaceId,
        businessId: body.businessId,
        ownerDecisionId: claimed.ownerDecisionId,
        actionId: claimed.actionId,
        outcomeId: claimed.outcomeId,
      });
      const input = {
        workspaceId: ctx.verifiedWorkspaceId,
        actorId: ctx.verifiedActorId,
        businessId: body.businessId,
        sourceRecommendationId: body.sourceRecommendationId,
        evidenceSummary: body.evidenceSummary,
        metadata: body.metadata,
        outcomeRecordedAt: facts.outcomeRecordedAt ?? undefined,
        referencesVerified: facts.referencesVerified,
        classificationInput: {
          workspaceId: ctx.verifiedWorkspaceId,
          ...body.classificationInput,
          candidateRecord: {
            ...claimed,
            ownerDecisionVerdict: facts.ownerDecisionApproved ? ("approved" as const) : ("deferred" as const),
            actionWasTaken: facts.actionTaken,
            outcomeWindowElapsed: facts.outcomeRecorded,
            humanApprovedBy: null,
            humanApprovedAt: null,
          },
        },
      };
      try {
        result = await createLearningCandidate(db as unknown as PrismaClient, input);
      } catch (e) {
        // The same decision, action and outcome were already submitted (workspace-unique fingerprint): answer with the existing
        // candidate instead of a server error. Nothing is created or changed.
        if ((e as { code?: string })?.code !== "P2002") throw e;
        const existing = await db.controlledLearningCandidate.findFirst({
          where: { workspaceId: ctx.verifiedWorkspaceId, sourceOwnerDecisionId: claimed.ownerDecisionId, sourceActionId: claimed.actionId, sourceOutcomeId: claimed.outcomeId },
          select: { id: true, eligibilityStatus: true },
        });
        if (!existing) throw e;
        return canonicalJson(
          {
            candidateId: existing.id,
            eligibilityStatus: existing.eligibilityStatus,
            eligible: ELIGIBILITY_ALLOWS_PROMOTION[existing.eligibilityStatus as ControlledLearningEligibilityStatus] === true,
            duplicate: true,
          },
          { status: 200 }
        );
      }
    } catch (e) {
      if (e instanceof BusinessScopeError) throw new NotFoundError("Business", body.businessId);
      throw e;
    }

    return canonicalJson(
      {
        candidateId: result.id,
        eligibilityStatus: result.eligibilityStatus,
        eligible: result.eligible,
      },
      { status: 201 }
    );
  },
  { requireCapabilities: [CAPABILITIES.OWNER_MANAGE], requireWorkspace: true }
);
