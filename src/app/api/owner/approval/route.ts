/**
 * Bundle 3.7 — Approval Resolution and Evidence Chain surface.
 *
 * POST  /api/owner/approval  — create approval request (idempotent via idempotencyKey).
 * GET   /api/owner/approval  — list approvals (?businessId=&status=&actionId=).
 * PATCH /api/owner/approval  — submit_evidence | decide | initiate_appeal.
 *
 * Auth: POST needs APPROVAL_REQUEST (a request carries no decision authority); GET/PATCH are authorised per member server-side
 * (resolveApproverEligibility). The decision class and requester entitlement come from the owner-made assignment, never the caller.
 * Workspace-scoped.
 */
import { z } from "zod";
import { withCanonicalEnforcement, type CanonicalAuthContext } from "@/lib/canonical-route-enforcement";
import { canonicalJson } from "@/lib/canonical-json-response";
import { CAPABILITIES } from "@/domain/constants/capabilities";
import { parseRequestBody } from "@/lib/validation";
import {
  createApproval,
  submitEvidence,
  makeDecision,
  initiateAppeal,
  listApprovals,
} from "@/services/owner-mode/approval-resolution.service";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const EVIDENCE_TYPES = ["document", "photo", "data", "testimony"] as const;
const DECISION_STATUSES = ["APPROVED", "REJECTED", "DEFERRED"] as const;

const createSchema = z.object({
  idempotencyKey: z.string().min(1).max(128),
  businessId: z.string().uuid(),
  actionId: z.string().min(1).max(128).optional(),
  actionDomain: z.string().trim().min(1).optional(),
  amountCents: z.number().int().min(0).max(1_000_000_000_00).optional(),
});

const patchSchema = z.discriminatedUnion("action", [
  z.object({
    action: z.literal("submit_evidence"),
    approvalId: z.string().uuid(),
    evidenceType: z.enum(EVIDENCE_TYPES),
    description: z.string().trim().min(1),
    sourceUrl: z.string().url().optional(),
    credibilityScore: z.number().min(0).max(1).optional(),
  }),
  z.object({
    action: z.literal("decide"),
    approvalId: z.string().uuid(),
    decision: z.enum(DECISION_STATUSES),
    rationale: z.string().trim().min(1).optional(),
  }),
  z.object({
    action: z.literal("initiate_appeal"),
    idempotencyKey: z.string().min(1).max(128),
    priorApprovalId: z.string().uuid(),
  }),
]);

export const POST = withCanonicalEnforcement(
  async (ctx: CanonicalAuthContext) => {
    const input = await parseRequestBody(ctx.request!, createSchema);
    const dto = await createApproval({
      ...input,
      workspaceId: ctx.verifiedWorkspaceId,
      actorId: ctx.verifiedActorId,
    });
    return canonicalJson(dto, { status: 201 });
  },
  { requireCommercial: "approval_resolution", requireCapabilities: [CAPABILITIES.APPROVAL_REQUEST], requireWorkspace: true }
);

export const GET = withCanonicalEnforcement(
  async (ctx: CanonicalAuthContext) => {
    const url = new URL(ctx.request!.url);
    const businessId = url.searchParams.get("businessId") ?? undefined;
    const status = url.searchParams.get("status") ?? undefined;
    const actionId = url.searchParams.get("actionId") ?? undefined;

    const approvals = await listApprovals({
      workspaceId: ctx.verifiedWorkspaceId,
      businessId,
      status,
      actionId,
      viewerId: ctx.verifiedActorId,
    });
    return canonicalJson({ approvals }, { status: 200 });
  },
  // Visibility is decided server-side per member in listApprovals (owner: all; others: own requests + ones they may decide).
  { requireWorkspace: true }
);

export const PATCH = withCanonicalEnforcement(
  async (ctx: CanonicalAuthContext) => {
    const input = await parseRequestBody(ctx.request!, patchSchema);
    const ws = ctx.verifiedWorkspaceId;
    const actorId = ctx.verifiedActorId;

    if (input.action === "submit_evidence") {
      const dto = await submitEvidence({ ...input, workspaceId: ws, actorId });
      return canonicalJson(dto, { status: 200 });
    }

    if (input.action === "decide") {
      const dto = await makeDecision({ ...input, workspaceId: ws, actorId, sessionId: (ctx.session?.sessionId ?? "00000000-0000-0000-0000-000000000000") });
      return canonicalJson(dto, { status: 200 });
    }

    const dto = await initiateAppeal({ ...input, workspaceId: ws, actorId });
    return canonicalJson(dto, { status: 201 });
  },
  // No platform-capability gate: an owner-issued approval grant must be usable without handing the supervisor unrelated owner
  // capabilities. The decision itself is authorised server-side (resolveApproverEligibility: owner, or granted + above the requester).
  { requireCommercial: "approval_resolution", requireWorkspace: true }
);
